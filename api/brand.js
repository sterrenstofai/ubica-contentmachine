/**
 * Contentmachine — /api/brand
 *
 * Het merkprofiel, de instellingen en de metingen van ÉÉN klant.
 *
 * WAAROM DIT BESTAAT
 * De radar-data staat in Supabase als één JSONB-blob met alle klanten erin
 * (radar_state, rij "main"). Zou een zelfstandige klantomgeving die blob via
 * /api/state ophalen, dan komen álle klanten in de browser van die klant
 * terecht — ook als de interface er maar één toont. Dit endpoint geeft daarom
 * uitsluitend de slice van de eigen klant terug, en schrijft ook alleen die
 * slice weg.
 *
 * De klant-id komt uit de SERVERconfiguratie (ENKELE_KLANT) en niet uit het
 * verzoek. Er is dus geen aanvraag denkbaar waarmee je een andere klant leest.
 *
 * GET   /api/brand              → { merk, instellingen, metingen }
 * PATCH /api/brand  { merk?, instellingen?, meting? }
 *                               → werkt bij; "meting" wordt vooraan toegevoegd
 *
 * Environment variables:
 *   ACCESS_KEY     beheercode van deze omgeving
 *   ENKELE_KLANT   het klant-id waaraan deze omgeving vastzit
 *   SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 */

const S = require("./_store");

const MERK_VELDEN = ["name", "sector", "site", "competitors", "keywords", "expertise", "tone", "doelgroep"];
const INSTEL_VELDEN = ["autopilot", "dagplafond", "vensterVan", "vensterTot", "planVoorraad", "types", "vragen"];
const MAX_METINGEN = 24;

const STANDAARD_INSTELLINGEN = {
  autopilot: false,
  dagplafond: 20,
  vensterVan: 7,
  vensterTot: 19,
  planVoorraad: 10,
  types: ["kennisbank", "kennisbank", "kennisbank", "insight", "merk"],
  vragen: [],
};

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");

  if (!process.env.ACCESS_KEY) {
    return res.status(500).json({ error: "ACCESS_KEY ontbreekt in de environment variables" });
  }
  if (String(req.headers["x-access-key"] || "").trim() !== String(process.env.ACCESS_KEY).trim()) {
    return res.status(401).json({ error: "Ongeldige toegangscode" });
  }
  const scope = String(process.env.ENKELE_KLANT || "").trim();
  if (!scope) {
    return res.status(500).json({ error: "ENKELE_KLANT ontbreekt: deze omgeving is niet aan een klant gekoppeld" });
  }

  try {
    if (req.method === "GET") return await lees(res, scope);
    if (req.method === "PATCH") return await werkBij(req, res, scope);
    return res.status(405).json({ error: "Alleen GET of PATCH toegestaan" });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || "Onbekende serverfout" });
  }
};

async function lees(res, scope) {
  const st = await S.leesState();
  const klant = (Array.isArray(st.clients) ? st.clients : []).find((c) => c && c.id === scope);
  if (!klant) {
    return res.status(404).json({
      error: `Er is geen klant met id "${scope}" in de gedeelde opslag. Controleer ENKELE_KLANT.`,
    });
  }
  return res.status(200).json({
    merk: schoonMerk(klant),
    instellingen: { ...STANDAARD_INSTELLINGEN, ...((st.settings || {})[scope] || {}) },
    metingen: ((st.metingen || {})[scope] || []).slice(0, MAX_METINGEN),
  });
}

async function werkBij(req, res, scope) {
  const body = parseBody(req);

  /* Lezen, aanpassen, wegschrijven — zo kort na elkaar als mogelijk. De blob
     wordt ook door andere omgevingen geschreven (last-write-wins), dus we
     pakken hem vlak voor het opslaan opnieuw op en raken alleen de eigen
     klant aan. */
  const st = await S.leesState();
  if (!Array.isArray(st.clients)) st.clients = [];
  if (!st.settings) st.settings = {};
  if (!st.metingen) st.metingen = {};

  const i = st.clients.findIndex((c) => c && c.id === scope);
  if (i === -1) {
    return res.status(404).json({ error: `Er is geen klant met id "${scope}" in de gedeelde opslag.` });
  }

  let iets = false;

  if (body.merk && typeof body.merk === "object") {
    MERK_VELDEN.forEach((veld) => {
      if (body.merk[veld] === undefined) return;
      if (veld === "competitors" || veld === "keywords") {
        st.clients[i][veld] = (Array.isArray(body.merk[veld]) ? body.merk[veld] : [])
          .slice(0, veld === "competitors" ? 4 : 8)
          .map((v) => String(v || "").slice(0, 80).trim()).filter(Boolean);
      } else {
        st.clients[i][veld] = String(body.merk[veld] == null ? "" : body.merk[veld]).slice(0, 1600).trim();
      }
    });
    iets = true;
  }

  if (body.instellingen && typeof body.instellingen === "object") {
    const huidig = { ...STANDAARD_INSTELLINGEN, ...(st.settings[scope] || {}) };
    INSTEL_VELDEN.forEach((veld) => {
      const w = body.instellingen[veld];
      if (w === undefined) return;
      if (veld === "autopilot") huidig.autopilot = !!w;
      else if (veld === "types") huidig.types = (Array.isArray(w) ? w : []).slice(0, 10).map((s) => String(s).slice(0, 30));
      else if (veld === "vragen") {
        huidig.vragen = (Array.isArray(w) ? w : []).slice(0, 12).map((v) => ({
          vraag: String((v && v.vraag) || "").slice(0, 300).trim(),
          fase: String((v && v.fase) || "orientatie").slice(0, 20),
        })).filter((v) => v.vraag);
      } else {
        const n = parseInt(w, 10);
        if (!isNaN(n)) huidig[veld] = grens(veld, n);
      }
    });
    st.settings[scope] = huidig;
    iets = true;
  }

  if (body.meting && typeof body.meting === "object") {
    if (!Array.isArray(st.metingen[scope])) st.metingen[scope] = [];
    st.metingen[scope].unshift(body.meting);
    st.metingen[scope] = st.metingen[scope].slice(0, MAX_METINGEN);
    iets = true;
  }

  if (!iets) return res.status(400).json({ error: "Niets om bij te werken" });

  await S.schrijfState(st);

  return res.status(200).json({
    ok: true,
    merk: schoonMerk(st.clients[i]),
    instellingen: { ...STANDAARD_INSTELLINGEN, ...(st.settings[scope] || {}) },
    metingen: (st.metingen[scope] || []).slice(0, MAX_METINGEN),
  });
}

/* Alleen de velden die deze omgeving nodig heeft. Wat er verder in het
   klantobject staat blijft in de database, maar verlaat de server niet. */
function schoonMerk(c) {
  const uit = { id: c.id };
  MERK_VELDEN.forEach((veld) => {
    if (veld === "competitors" || veld === "keywords") uit[veld] = Array.isArray(c[veld]) ? c[veld] : [];
    else uit[veld] = c[veld] || "";
  });
  return uit;
}

function grens(veld, n) {
  if (veld === "dagplafond") return Math.max(0, Math.min(60, n));
  if (veld === "vensterVan") return Math.max(0, Math.min(23, n));
  if (veld === "vensterTot") return Math.max(1, Math.min(24, n));
  if (veld === "planVoorraad") return Math.max(2, Math.min(40, n));
  return n;
}

function parseBody(req) {
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  return b || {};
}
