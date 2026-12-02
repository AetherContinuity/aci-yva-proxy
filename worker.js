// aci-yva-proxy
//
// YVA-hankkeet (ympäristövaikutusten arviointi) ymparisto.fi:stä.
// Julkaisija: Suomen ympäristökeskus (Syke) ja Lupa- ja valvontavirasto.
//
// ── MIKSI TÄMÄ ON OLEMASSA ──────────────────────────────────────────
//
// OGAS3 ei näe YVA-prosessia lainkaan. Se on ERI KANAVA kuin
// Hankeikkuna: YVA on hankekohtaista ympäristöarviointia, Hankeikkuna
// on säädösvalmistelua. Lausunnot ja mielipiteet menevät
// yhteysviranomaiselle, EIVÄT Lausuntopalveluun.
//
// MITTAUSAUKKO KVANTIFIOITU 2026-09-09:
//   Hankeikkuna, teksti=datakeskus          2 osumaa
//   YVA-hakemisto, pelkkä A–N-osio         12 datakeskushanketta
//
// Kuusinkertainen ero, eikä se ole hakuvirhe. Datakeskus ei tarvitse
// lakia — se tarvitsee ympäristöluvan. Sama koskee Fingridin 5,2 mrd
// investointiohjelmaa: kymmeniä voimajohtohankkeita, joista yksikään
// ei näy Hankeikkunassa.
//
// ── MIKSI HTML-JÄSENNIN EIKÄ RAJAPINTA ──────────────────────────────
//
// Sivusto on Drupal 11. `/jsonapi` kokeiltiin 2026-09-09 — EI VASTAA.
// Sisäinen haku on Elastic App Search (`filters[0][field]=type&
// filters[0][values][0]=yva_project`), mutta sen päätepistettä ei ole
// julkaistu.
//
// Jäljelle jää kaksi lyhytosoitesivua, jotka listaavat KAIKKI
// YVA-hankkeet pysyvillä osoitteilla. Ne ovat enumeroitavissa, ja se
// on parempi kuin hakusuodattimet: hakemisto on täydellinen eikä
// riipu suodattimien semantiikasta.

const BASE = 'https://www.ymparisto.fi';
const INDEX = {
  'A-N': '/fi/yva-hankkeiden-n-lyhytosoitteet-ymparistofissa',
  'O-Ö': '/fi/yva-hankkeiden-o-o-lyhytosoitteet-ymparistofissa',
};
const UA = 'ACI-yva-proxy/1.0 (aethercontinuity.org)';

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
};

// Hakemisto muuttuu harvoin (päivitetty 4.9.2026, julkaistu 5.9.2025).
const CACHE = 'public, max-age=86400';

// ── TURVAKYNNYS ─────────────────────────────────────────────────────
//
// HTML-jäsennin on hauraampi kuin JSON: jos Drupal-teema muuttuu,
// jäsennin hajoaa HILJAA — se palauttaa tyhjän listan eikä virhettä.
// Se on täsmälleen se vikaluokka jota tässä järjestelmässä on jahdattu
// (DS 105:n vakionolla, tyhjä 404 joka luettiin havainnoksi).
//
// Kynnys on MITATTU, ei arvattu: A–N-sivulla oli 2026-09-09 useita
// satoja hanketta. Alle sadan tulos tarkoittaa että jäsennin on
// rikki, ei että hankkeita olisi vähän.
const MIN_PROJECTS = 100;

// ── KUORMANHALLINTA (lisätty 2026-12-02) ────────────────────────────
// ymparisto.fi näkee kaikki istunnot yhtenä lähteenä: tämän Workerin.
// 2.12.2026 neljä istuntoa haki samaan aikaan, ja O–Ö-hakemisto palautti
// HTTP 406 joka kerta (nginx, kaikilla otsakkeilla). Otsakkeiden vaihto ei
// auttanut, joten se poistettiin: jokainen ylimääräinen yritys on lisää kuormaa.
//
// 1. VÄLIMUISTI: onnistunut HTML tallennetaan Cache API:in 24 h:ksi. Saman
//    sivun toinen hakija (toinen istunto, uusintayritys) ei kuormita lähdettä.
//    Virheitä ei tallenneta. ?fresh=1 ohittaa välimuistin lukemisen.
// 2. HARVENNUS: saman pyynnön sisällä lähdehaut vähintään 1 s välein
//    (index=all, filter). Istuntojen välistä tahtia Worker ei näe ilman
//    Durable Objectia; sen hoitaa välimuisti.
// 3. 406 VÄLITETÄÄN 406:NA (aiemmin 502). Kutsuja erottaa näin eston
//    palvelinvirheestä eikä yritä uudelleen turhaan.
const HEADERS = { 'User-Agent': UA, Accept: 'text/html' };
const HTML_TTL_S = 86400;
const MIN_GAP_MS = 1000;
let lastUpstream = 0;

class UpstreamError extends Error {
  constructor(msg, status) { super(msg); this.status = status; }
}

async function pace() {
  const wait = lastUpstream + MIN_GAP_MS - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastUpstream = Date.now();
}

async function fetchHtml(path, { fresh = false, ctx = null } = {}) {
  const url = `${BASE}${path}`;
  const key = new Request(`https://yva-cache.invalid${path}`);
  const cache = caches.default;
  if (!fresh) {
    const hit = await cache.match(key);
    if (hit) return { html: await hit.text(), url, cached: true };
  }
  await pace();
  const r = await fetch(url, { headers: HEADERS });
  if (!r.ok) throw new UpstreamError(`ymparisto.fi ${path}: HTTP ${r.status}`, r.status);
  const html = await r.text();
  const put = cache.put(key, new Response(html, {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': `max-age=${HTML_TTL_S}` } }));
  if (ctx) ctx.waitUntil(put); else await put;
  return { html, url, cached: false };
}

// ?diag=A-N|O-Ö: hakemistosivun HTTP-tila ja vastausotsakkeet jokaisella
// otsakesarjalla sekä rungon alku. Vain INDEX-sivuille — ei avoin välitys.
async function diag(section) {
  const path = INDEX[section];
  if (!path) throw new Error(`?diag: tuntematon osio ${section}`);
  await pace();
  const r = await fetch(`${BASE}${path}`, { headers: HEADERS, redirect: 'manual' });
  const body = await r.text();
  return { section, url: BASE + path, status: r.status,
    headers: Object.fromEntries([...r.headers].filter(([k]) =>
      /^(content-type|location|server|vary|cf-|x-|retry-after|content-length)/i.test(k))),
    body_head: body.slice(0, 500), n_links: parseIndex(body).length,
    index_links: [...new Set([...body.matchAll(/href="([^"]*(?:lyhytosoit|yva-hankkeet)[^"]*)"/gi)].map(m => m[1]))].slice(0, 20) };
}

// Hankelinkit ovat muodossa
//   <a href="/fi/osallistu-ja-vaikuta/ymparistovaikutusten-arviointi/SLUG"
//      title="NIMI">ymparisto.fi/LYHYTOSOITE</a>
// Poimitaan href, title ja lyhytosoite. `title` on hankkeen nimi;
// linkkiteksti on lyhytosoite eikä nimi.
const LINK = /<a\s+href="(\/fi\/osallistu-ja-vaikuta\/ymparistovaikutusten-arviointi\/[^"]+)"[^>]*?title="([^"]*)"[^>]*>([^<]*)<\/a>/gi;

function parseIndex(html) {
  const out = [];
  const seen = new Set();
  let m;
  while ((m = LINK.exec(html)) !== null) {
    const path = m[1];
    if (seen.has(path)) continue;      // sama hanke voi olla kahdesti
    seen.add(path);
    out.push({
      name: m[2].trim(),
      slug: path.split('/').pop(),
      path,
      url: BASE + path,
      shortcut: (m[3] || '').trim() || null,
    });
  }
  LINK.lastIndex = 0;
  return out;
}


// ── Hankesivun jäsennys (lisätty 2026-09-29) ─────────────────────
// Aiempi jäsennin etsi vain href="...pdf" -linkkejä ja palautti 0
// asiakirjaa myös hankkeille, joilla niitä on kymmeniä (Pyhäjoen
// datakeskus: 19). Drupal ei päätä asiakirjalinkkejä tiedostopäätteeseen.
// Linkkiteksti sen sijaan kertoo muodon: "Arviointiohjelma (pdf, 15.74 Mt)".
//
// Päivämäärät ja tila luetaan TEKSTISTÄ, ei HTML-rakenteesta: sivupohja
// voi muuttua, mutta sivun näkyvä teksti ("Tila: Vireillä",
// "Arviointiselostus nähtävillä 19.3.-8.5.2026") on se mitä
// yhteysviranomainen julkaisee. Jäsennin palauttaa aina myös raakarivit,
// jotta tulkinnan voi tarkistaa.

function textify(html) {
  const main = (html.match(/<main[\s\S]*?<\/main>/i) || [html])[0];
  return main
    .replace(/<(script|style|noscript)[\s\S]*?<\/\1>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h[1-6]|div|dt|dd|tr|section|article|summary)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&quot;/g, '"')
    .replace(/&#0?39;|&apos;/g, "'").replace(/&ndash;/g, '–').replace(/&mdash;/g, '—')
    .split('\n').map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
}

// "28.8.2025" -> "2025-08-28". Alkupäivästä voi puuttua vuosi ("28.8.-26.9.2025").
function isoDate(d, m, y) {
  return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}
const DATE = /(\d{1,2})\.(\d{1,2})\.(\d{4})?/g;
function datesIn(line) {
  const raw = [...line.matchAll(DATE)].map(m => ({ d: +m[1], m: +m[2], y: m[3] ? +m[3] : null }));
  // vuoden täydennys seuraavasta päivästä; jos kuukausi on suurempi, edellinen vuosi
  for (let i = raw.length - 1; i >= 0; i--) {
    if (raw[i].y == null && i + 1 < raw.length && raw[i + 1].y != null)
      raw[i].y = raw[i].m > raw[i + 1].m ? raw[i + 1].y - 1 : raw[i + 1].y;
  }
  return raw.filter(x => x.y && x.m >= 1 && x.m <= 12 && x.d >= 1 && x.d <= 31)
            .map(x => isoDate(x.d, x.m, x.y));
}

// Vaiheet avainsanoista. Ensimmäinen osuma voittaa, joten järjestys on
// tarkimmasta yleisimpään (ei menettelyn järjestys).
//
// 2026-10-01 (OGAS3:n 1. täysi ajo, 32 tunnistamatonta riviä):
//  - "kuultavana" ja "kuulutus" ovat "nähtävillä"-synonyymejä
//    ("YVA-selostus oli kuultavana 3.8.-2.10.2023")
//  - täydennyspyyntö: "Puutteellisen YVA-selostuksen täydennyspyyntö",
//    "ilmoitus ... täydentämistarpeesta" — viivästyssignaali
//  - selostus_lausunto: yhteysviranomaisen lausunto selostuksesta = vanhan
//    YVA-lain (ennen 16.5.2017) loppuvaihe. EI perusteltu_paatelma: eri
//    oikeudellinen instrumentti, vaikka sama paikka menettelyssä.
//  - yleisötilaisuus tunnistetaan, jotta se ei näy tunnistamattomana; se
//    ei ole menettelyn vaihe. Vain jos rivillä ei ole nähtävilläoloa —
//    "selostus nähtävillä ..., yleisötilaisuus 5.5." on selostusrivi.
//  - pelkkä "Yhteysviranomaisen lausunto 20.10.2023" ratkaistaan
//    jälkikäteen kontekstista (resolveLausunnot), koska teksti ei kerro,
//    koskeeko se ohjelmaa vai selostusta.
const NAHTAVILLA = '(?:nähtävillä|kuultavana|kuulutu)';
const VAIHEET = [
  ['perusteltu_paatelma',  /perustel\S*\s+päätelm/i],
  ['taydennyspyynto',      /täydennyspyyn|täydentämistarpee/i],
  ['ohjelma_lausunto',     /lausun\S*[^.]{0,60}?(yva-|arviointi)?ohjelmasta|ohjelmasta\s+on\s+annettu/i],
  ['selostus_lausunto',    /lausun\S*[^.]{0,60}?(yva-|arviointi)selostuksesta/i],
  ['yleisotilaisuus',      new RegExp(`^(?!.*${NAHTAVILLA}).*yleisötilaisuu`, 'i')],
  ['ohjelma_nahtavilla',   new RegExp(`(arviointi|yva-)ohjelm\\S*[^.]{0,40}?${NAHTAVILLA}`, 'i')],
  ['selostus_nahtavilla',  new RegExp(`(arviointi|yva-)selostu\\S*[^.]{0,40}?${NAHTAVILLA}`, 'i')],
];
const PELKKA_LAUSUNTO = /yhteysviranomai\S*\s+lausun/i;

// Kontekstiton lausunto: viimeisin sitä edeltävä (tai samana päivänä alkanut)
// nähtävilläolo ratkaisee. Ei edeltävää -> jää tunnistamattomaksi.
function resolveLausunnot(aikataulu) {
  for (const a of aikataulu) {
    if (a.vaihe || !PELKKA_LAUSUNTO.test(a.text)) continue;
    const prev = aikataulu
      .filter(b => (b.vaihe === 'ohjelma_nahtavilla' || b.vaihe === 'selostus_nahtavilla') && b.alku <= a.alku)
      .sort((x, y) => x.alku.localeCompare(y.alku)).at(-1);
    if (prev) {
      a.vaihe = prev.vaihe === 'ohjelma_nahtavilla' ? 'ohjelma_lausunto' : 'selostus_lausunto';
      a.vaihe_paatelty = 'konteksti: edeltävä ' + prev.vaihe;
    }
  }
  return aikataulu;
}

function parseProject(html) {
  const lines = textify(html);
  // Arvo on joko samalla rivillä ("Tila: Vireillä") tai seuraavalla
  // ("Tila:" / "Vireillä") — elävä sivu käyttää jälkimmäistä.
  const field = (label) => {
    const re = new RegExp(`^${label}:\\s*(.*)$`, 'i');
    for (let i = 0; i < lines.length; i++) {
      const m = lines[i].match(re);
      if (m) return (m[1].trim() || lines[i + 1] || '').trim() || null;
    }
    return null;
  };
  // Aikataulu: rivit otsikon "aikataulu" jälkeen, joissa on päivämäärä,
  // kunnes tulee rivi ilman päivämäärää ja ilman vaiheavainsanaa.
  const start = lines.findIndex(l => /menettelyn aikataulu/i.test(l));
  const aikataulu = [];
  if (start >= 0) {
    for (const l of lines.slice(start + 1, start + 25)) {
      const ds = datesIn(l);
      const vaihe = (VAIHEET.find(([, re]) => re.test(l)) || [null])[0];
      if (!ds.length && !vaihe) { if (aikataulu.length) break; else continue; }
      if (ds.length) aikataulu.push({ text: l, vaihe, alku: ds[0], loppu: ds.length > 1 ? ds[ds.length - 1] : null });
    }
    resolveLausunnot(aikataulu);
  }
  // "Julkaistu 19.3.2026" ja "/ Päivitetty 17.6.2026" voivat olla eri riveillä.
  const joined = lines.map((l, i) => /^Julkaistu/i.test(l) && /^\/?\s*Päivitetty/i.test(lines[i + 1] || '')
    ? `${l} ${lines[i + 1].replace(/^\//, '/ ')}` : l);
  const pub = joined.map(l => l.match(/Julkaistu\s+(\d{1,2}\.\d{1,2}\.\d{4})(?:\s*\/\s*Päivitetty\s+(\d{1,2}\.\d{1,2}\.\d{4}))?/i)).find(Boolean);
  const julkaisijaI = lines.findIndex(l => /^Julkaisija$/i.test(l));
  return {
    tila: field('Tila'),
    alueet: field('Alueet'),
    aihealue: field('Aihealue'),
    aikataulu,
    julkaistu: pub ? datesIn(pub[1])[0] || null : null,
    paivitetty: pub && pub[2] ? datesIn(pub[2])[0] || null : null,
    julkaisija: julkaisijaI >= 0 ? lines[julkaisijaI + 1] || null : null,
    // Diaarinumero (esim. LVV-U/53982/2026) julkaisutietojen yläpuolella.
    asianumero: (lines.find(l => /^[A-ZÄÖ]{2,6}(-[A-ZÄÖ]{1,4})?\/\d+\/\d{4}$/.test(l)) || null),
    lyhytosoite: (lines.map(l => l.match(/lyhytosoite on:?\s*(\S+)/i)).find(Boolean) || [])[1] || null,
  };
}

// Asiakirjat: linkki jonka teksti kertoo muodon "(pdf, 15.74 Mt)" TAI
// jonka osoite päättyy tiedostopäätteeseen.
function parseDocuments(html, base) {
  const docs = [];
  const A = /<a\s[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi;
  let d;
  while ((d = A.exec(html)) !== null) {
    const text = d[2].replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
    const fmt = text.match(/\((pdf|docx?|xlsx?|zip)\s*,\s*([\d.,]+\s*[kMG]?t)\)/i);
    const ext = d[1].match(/\.(pdf|docx?|xlsx?|zip)(\?|$)/i);
    if (!fmt && !ext) continue;
    docs.push({
      url: d[1].startsWith('http') ? d[1] : base + d[1],
      text: text.replace(/\s*\((pdf|docx?|xlsx?|zip)\s*,[^)]*\)\s*$/i, ''),
      format: (fmt ? fmt[1] : ext[1]).toLowerCase(),
      size: fmt ? fmt[2] : null,
      dates: datesIn(text),
    });
  }
  return docs;
}

export default {
  async fetch(req, env, ctx) {
    if (req.method === 'OPTIONS') return new Response(null, { headers: CORS });
    const u = new URL(req.url);
    const p = u.searchParams;

    const ok = (data) => Response.json({
      source: 'ymparisto.fi — YVA-hankkeet',
      publisher: 'Suomen ympäristökeskus (Syke) / Lupa- ja valvontavirasto',
      data_class: 'authoritative (lakisääteinen YVA-menettely)',
      _channel_note: 'ERI KANAVA kuin Hankeikkuna. YVA-lausunnot menevät '
                   + 'yhteysviranomaiselle, EIVÄT Lausuntopalveluun. '
                   + 'OGAS3:n L-tapahtumat eivät kata tätä.',
      fetched: new Date().toISOString(),
      ...data,
    }, { headers: { ...CORS, 'Cache-Control': CACHE } });

    try {
      const fresh = p.get('fresh') === '1';
      const dg = p.get('diag');
      if (dg) return Response.json(await diag(dg), { headers: { ...CORS, 'Cache-Control': 'no-store' } });

      // ── Hakemisto ──────────────────────────────────────────────
      const idx = p.get('index');
      if (idx) {
        const keys = idx === 'all' ? Object.keys(INDEX) : [idx];
        const all = [];
        const trace = [];
        for (const k of keys) {
          if (!INDEX[k]) throw new Error(`tuntematon osio ${k}, sallitut ${Object.keys(INDEX)} tai 'all'`);
          const r0 = await fetchHtml(INDEX[k], { fresh, ctx });
          const { html, url } = r0;
          const rows = parseIndex(html);
          trace.push({ section: k, url, n: rows.length, cached: r0.cached });
          all.push(...rows.map(r => ({ ...r, section: k })));
        }
        // TURVAKYNNYS — ks. perustelu yllä.
        if (all.length < MIN_PROJECTS)
          throw new Error(
            `JÄSENNIN RIKKI: hakemistosta löytyi vain ${all.length} hanketta, `
            + `kynnys ${MIN_PROJECTS}. Sivun rakenne on todennäköisesti `
            + `muuttunut. Tyhjä tai lyhyt lista EI ole tulos — se on virhe. `
            + `Osiot: ${JSON.stringify(trace)}`);
        return ok({ route: 'index', sections: trace, n: all.length, data: all });
      }

      // ── Suodatus nimestä ───────────────────────────────────────
      // Suodattaa VAIN hankkeen nimestä. Ei päättele aihetta eikä
      // luokittele — se olisi Extractorin työtä.
      const filter = p.get('filter');
      if (filter) {
        const needle = filter.toLowerCase();
        const all = [];
        for (const [k, path] of Object.entries(INDEX)) {
          const { html } = await fetchHtml(path, { fresh, ctx });
          all.push(...parseIndex(html).map(r => ({ ...r, section: k })));
        }
        if (all.length < MIN_PROJECTS)
          throw new Error(`JÄSENNIN RIKKI: ${all.length} hanketta, kynnys ${MIN_PROJECTS}`);
        const hits = all.filter(r =>
          r.name.toLowerCase().includes(needle) ||
          r.slug.toLowerCase().includes(needle));
        return ok({
          route: 'filter', filter, n_total: all.length, n: hits.length,
          _note: 'Suodatus hankkeen NIMESTÄ. Ei aiheluokitusta.',
          data: hits,
        });
      }

      // ── Yksi hankesivu ─────────────────────────────────────────
      const proj = p.get('project');
      if (proj) {
        const path = proj.startsWith('http')
          ? new URL(proj).pathname
          : (proj.startsWith('/') ? proj : `/fi/osallistu-ja-vaikuta/ymparistovaikutusten-arviointi/${proj}`);
        if (!path.includes('/ymparistovaikutusten-arviointi/'))
          throw new Error('?project: polku ei ole YVA-hankesivu');
        const { html, url, cached } = await fetchHtml(path, { fresh, ctx });
        const title = (html.match(/<h1[^>]*>([\s\S]*?)<\/h1>/i) || [])[1];
        // ?raw=1: näkyvä teksti riveinä jäsentimen tarkistamiseen. Ei
        // HTML:ää eikä avointa välitystä — vain YVA-hankesivujen teksti.
        if (p.get('raw') === '1')
          return ok({ route: 'project', url, raw_lines: textify(html).slice(0, 400) });
        const docs = parseDocuments(html, BASE);
        const meta = parseProject(html);
        return ok({
          route: 'project', url, cached,
          title: title ? title.replace(/<[^>]+>/g, '').trim() : null,
          ...meta,
          _aikataulu_note: 'Luettu sivun tekstistä rivi kerrallaan. vaihe = avainsanatunnistus; '
                         + 'null = rivillä on päivämäärä mutta vaihetta ei tunnistettu (tarkista text). '
                         + 'Aikataulu täydentyy menettelyn edetessä.',
          n_documents: docs.length,
          _documents_note: 'Linkit joiden teksti kertoo muodon "(pdf, 15.74 Mt)" tai osoite päättyy '
                         + 'tiedostopäätteeseen. Tyhjä lista voi tarkoittaa ettei asiakirjoja ole '
                         + 'vielä julkaistu.',
          documents: docs,
        });
      }

      return Response.json({
        service: 'aci-yva-proxy',
        principle: 'Hakemisto on enumeroitava. Kaksi lyhytosoitesivua '
                 + 'listaavat KAIKKI YVA-hankkeet pysyvillä osoitteilla.',
        routes: {
          index:   "?index=A-N | O-Ö | all",
          filter:  "?filter=datakeskus",
          project: "?project=<slug|polku|url>   — tila, aihealue, aikataulu, asiakirjat",
          raw:     "?project=<slug>&raw=1   — sivun näkyvä teksti riveinä (jäsentimen tarkistus)",
          diag:    "?diag=A-N | O-Ö   — hakemistosivun HTTP-tila ja otsakkeet (yksi pyyntö, ei välimuistia)",
          fresh:   "&fresh=1   — ohita välimuistin luku (HTML-välimuisti 24 h)",
        },
        traps: [
          'HTML-jäsennin, ei rajapinta. Drupal 11 /jsonapi kokeiltiin '
          + '2026-09-09 — ei vastaa.',
          `TURVAKYNNYS ${MIN_PROJECTS} hanketta: lyhyt lista on JÄSENTIMEN VIKA, `
          + 'ei tulos. Kynnys on mitattu (A–N-sivulla satoja hankkeita), ei arvattu.',
          'Viranomainen vaihtui: ELY-keskusten YVA-toimivalta siirtyi '
          + 'Lupa- ja valvontavirastolle 1.1.2026. Ennen sitä vireille tulleilla '
          + 'hankkeilla lukee vanha nimi. EI ole kirjoitusasuero vaan '
          + 'organisaatiomuutos — alias-taulukko ei saa yhdistää niitä.',
          'YVA-lausunnot EIVÄT ole Lausuntopalvelussa eivätkä Hankeikkunassa. '
          + 'Ne menevät yhteysviranomaiselle.',
        ],
        terms: 'https://www.ymparisto.fi/fi/osallistu-ja-vaikuta/ymparistovaikutusten-arviointi/hankkeiden-ymparistovaikutusten-arviointimenettely-yva/yva-hankkeet',
      }, { status: 200, headers: CORS });

    } catch (e) {
      const status = e.status === 406 ? 406 : 502;
      return Response.json({ error: e.message, upstream_status: e.status ?? null },
                           { status, headers: CORS });
    }
  },
};
