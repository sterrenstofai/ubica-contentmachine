/**
 * Sterrenstof Trendradar — /api/review
 *
 * Het afgeschermde goedkeuringsendpoint. Hiermee kan een klant zijn eigen
 * concepten beoordelen zonder iets van de radar, de kosten, de instellingen of
 * andere klanten te kunnen zien of raken.
 *
 * WAAROM EEN EIGEN ENDPOINT EN NIET /api/drafts MET EEN TWEEDE SLEUTEL
 * /api/drafts accepteert een clientId in de aanroep. Zou een klant daar met een
 * eigen sleutel bij mogen, dan kan hij die clientId veranderen en de content van
 * een andere klant opvragen. Hier zit de klant-id in de SERVER-configuratie
 * (REVIEW_CLIENT) en komt hij niet uit het verzoek. Een klant kan dus per
 * constructie niet buiten zijn eigen content komen, wat hij ook meestuurt.
 *
 * Wat wel mag: concepten lezen, tekst bijschaven, goedkeuren of afwijzen.
 * Wat niet kan: verwijderen, content laten genereren, de backlog zien, de
 * autopilot aanraken, kosten inzien, of bij radar-data en andere klanten komen.
 *
 * ENDPOINTS
 *   GET  /api/review                → klantnaam, aantallen, lijst met concepten
 *   GET  /api/review?id=d123        → één concept, volledig
 *   PATCH /api/review  { id, status?, data? }
 *                                   → status naar goedgekeurd of afgewezen,
 *                                     of tekstwijzigingen opslaan
 *
 * Environment variables (in de KLANT-omgeving, niet in die van het bureau):
 *   REVIEW_KEY     de toegangscode die de klant krijgt. Kies een andere dan ACCESS_KEY.
 *   REVIEW_CLIENT  het klant-id waaraan deze omgeving is vastgeklonken, bijv. cUbica
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 */

const S = require("./_store");

/* Statussen die een klant zelf mag zetten. 'gepubliceerd' hoort bij het bureau,
   want dat is een uitspraak over werk buiten dit systeem. */
const TOEGESTAAN = ["goedgekeurd", "afgewezen", "concept"];

/* Velden die een klant mag bijschaven. Alles wat de motor over herkomst en
   onderbouwing heeft vastgelegd blijft buiten bereik, zodat een goedgekeurd
   stuk altijd naar zijn eigen bronnen en anker blijft verwijzen. */
const BEWERKBAAR = ["titel", "slug", "metaTitle", "metaDescription", "directAntwoord", "body", "faq"];

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");

  const key = String(process.env.REVIEW_KEY || "").trim();
  const scope = String(process.env.REVIEW_CLIENT || "").trim();

  if (!key || !scope) {
    return res.status(500).json({
      error: "Deze omgeving is niet ingericht voor goedkeuring: REVIEW_KEY of REVIEW_CLIENT ontbreekt.",
    });
  }
  if (String(req.headers["x-review-key"] || "").trim() !== key) {
    return res.status(401).json({ error: "Ongeldige toegangscode" });
  }

  try {
    if (req.method === "GET") return await lees(req, res, scope);
    if (req.method === "PATCH") return await werkBij(req, res, scope);
    return res.status(405).json({ error: "Alleen GET of PATCH toegestaan" });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || "Onbekende serverfout" });
  }
};

/* ---------------------------------------------------------------- lezen ---- */

async function lees(req, res, scope) {
  const id = String((req.query || {}).id || "").trim();

  if (id) {
    const item = await S.eenItem(id);
    if (!item || item.clientId !== scope) return res.status(404).json({ error: "Niet gevonden" });
    if (item.status === "gepland") return res.status(404).json({ error: "Niet gevonden" });
    return res.status(200).json({ concept: schoon(item) });
  }

  const status = String((req.query || {}).status || "concept").trim();
  const zichtbaar = ["concept", "goedgekeurd", "afgewezen"];
  const gekozen = zichtbaar.includes(status) ? status : "concept";

  const [lijst, alles] = await Promise.all([
    S.lijst({ clientId: scope, status: gekozen, limit: 200 }),
    S.lijst({ clientId: scope, slim: true, limit: 500 }),
  ]);

  const aantallen = {};
  zichtbaar.forEach((st) => { aantallen[st] = alles.filter((d) => d.status === st).length; });

  return res.status(200).json({
    klant: await klantNaam(scope),
    status: gekozen,
    aantallen,
    concepten: lijst.map(schoon),
  });
}

/* -------------------------------------------------------------- bijwerken -- */

async function werkBij(req, res, scope) {
  const body = parseBody(req);
  const id = String(body.id || "").trim();
  if (!id) return res.status(400).json({ error: "Geen id meegegeven" });

  const bestaand = await S.eenItem(id);
  if (!bestaand || bestaand.clientId !== scope) return res.status(404).json({ error: "Niet gevonden" });
  if (bestaand.status === "gepland") return res.status(404).json({ error: "Niet gevonden" });

  const patch = {};

  if (body.status !== undefined) {
    if (!TOEGESTAAN.includes(body.status)) {
      return res.status(403).json({ error: "Deze status mag hier niet gezet worden" });
    }
    patch.status = body.status;
  }

  if (body.data !== undefined) {
    if (!body.data || typeof body.data !== "object") {
      return res.status(400).json({ error: "data moet een object zijn" });
    }
    /* Alleen de toegestane velden overnemen. De rest van het item blijft
       staan zoals de motor het heeft vastgelegd. */
    const nieuw = { ...bestaand };
    BEWERKBAAR.forEach((veld) => {
      if (body.data[veld] === undefined) return;
      if (veld === "faq") {
        nieuw.faq = (Array.isArray(body.data.faq) ? body.data.faq : []).slice(0, 8).map((f) => ({
          vraag: String((f && f.vraag) || "").slice(0, 300).trim(),
          antwoord: String((f && f.antwoord) || "").slice(0, 800).trim(),
        })).filter((f) => f.vraag && f.antwoord);
      } else {
        nieuw[veld] = String(body.data[veld] == null ? "" : body.data[veld]).slice(0, veld === "body" ? 40000 : 800);
      }
    });
    nieuw.aangepastDoorKlant = true;
    nieuw.aangepastOp = new Date().toISOString();
    patch.data = nieuw;
  }

  if (!Object.keys(patch).length) return res.status(400).json({ error: "Niets om bij te werken" });

  const bij = await S.pasAan(id, patch);
  if (!bij) return res.status(404).json({ error: "Niet gevonden" });
  return res.status(200).json({ ok: true, concept: schoon(bij) });
}

/* ----------------------------------------------------------------- hulp ---- */

/* Alleen de naam van de eigen klant uit de gedeelde opslag halen. De rest van
   die blob — andere klanten, insights, kosten, instellingen — verlaat deze
   functie niet. */
async function klantNaam(scope) {
  try {
    const st = await S.leesState();
    const c = (Array.isArray(st.clients) ? st.clients : []).find((x) => x && x.id === scope);
    return c ? String(c.name || "") : "";
  } catch (e) {
    return "";
  }
}

/* Wat de klant van een concept te zien krijgt. Bewust zonder kosten, zonder
   het volledige briefing-object en zonder wie of wat het geschreven heeft;
   het anker en de bronnen blijven wel zichtbaar, want daarop beoordeel je. */
function schoon(d) {
  const anker = d.brief && d.brief.anker ? d.brief.anker : null;
  return {
    id: d.id,
    status: d.status,
    type: d.type,
    titel: d.titel || "",
    slug: d.slug || "",
    metaTitle: d.metaTitle || "",
    metaDescription: d.metaDescription || "",
    directAntwoord: d.directAntwoord || "",
    body: d.body || "",
    faq: Array.isArray(d.faq) ? d.faq : [],
    bronnen: Array.isArray(d.bronnen) ? d.bronnen : [],
    interneLinks: Array.isArray(d.interneLinks) ? d.interneLinks : [],
    social: d.social || {},
    anker: anker ? { kind: anker.kind, bron: anker.bron, url: anker.url } : null,
    onderwerp: d.brief ? d.brief.onderwerp || "" : "",
    aandachtspunten: (d.controle && d.controle.aandachtspunten) || [],
    woorden: (d.controle && d.controle.woorden) || null,
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
    aangepastDoorKlant: !!d.aangepastDoorKlant,
  };
}

function parseBody(req) {
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  return b || {};
}
