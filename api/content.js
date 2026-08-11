/**
 * Sterrenstof Trendradar — /api/content
 *
 * HTTP-laag om de contentmotor. De logica zelf staat in api/_engine.js, zodat
 * de autonome worker (/api/cron) exact dezelfde code gebruikt.
 *
 * Standen:
 *   "briefs"  → stel onderwerpen voor, geef ze terug zonder op te slaan.
 *               Voor de interactieve stroom: jij kiest wat geschreven mag worden.
 *   "plan"    → stel onderwerpen voor en zet ze meteen in de backlog als
 *               'gepland'. Dit is waar de autopilot uit werkt.
 *   "draft"   → schrijf één concept. Ofwel uit een meegegeven briefing, ofwel
 *               uit een gepland item in de backlog (planId).
 *
 * Vereiste environment variables:
 *   ANTHROPIC_API_KEY, ACCESS_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 * Optioneel:
 *   CONTENT_MODEL  (standaard claude-sonnet-4-6)
 */

const E = require("./_engine");
const S = require("./_store");

/* Zelfde klem als in /api/drafts: is deze omgeving aan één klant gekoppeld,
   dan negeren we een clientId uit het verzoek. */
const SCOPE = String(process.env.ENKELE_KLANT || "").trim();

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");

  if (req.method === "GET" && !req.headers["x-access-key"]) {
    return res.status(200).json({ ok: true, endpoint: "content", modes: ["briefs", "plan", "draft"] });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Alleen POST toegestaan" });
  if (!process.env.ACCESS_KEY) {
    return res.status(500).json({ error: "ACCESS_KEY ontbreekt in de Vercel environment variables" });
  }
  if (String(req.headers["x-access-key"] || "").trim() !== String(process.env.ACCESS_KEY).trim()) {
    return res.status(401).json({ error: "Ongeldige toegangscode" });
  }

  const body = parseBody(req);
  const client = E.cleanClient(body.client);
  if (!client.name) return res.status(400).json({ error: "Klantnaam ontbreekt" });

  try {
    const mode = String(body.mode || "briefs");
    if (mode === "briefs") return await stelVoor(res, client, body, false);
    if (mode === "plan") return await stelVoor(res, client, body, true);
    if (mode === "draft") return await schrijf(res, client, body);
    return res.status(400).json({ error: "Onbekende mode: " + mode });
  } catch (err) {
    const status = err.status || 500;
    const uit = { error: err.message || "Onbekende serverfout" };
    if (err.usage) uit.kosten = E.kosten(err.usage);
    return res.status(status).json(uit);
  }
};

async function stelVoor(res, client, body, opslaan) {
  const { briefings, usage } = await E.maakBriefings(client, {
    aantal: body.aantal,
    types: body.types,
    signalen: body.signalen,
    bestaandeTitels: body.bestaandeTitels,
  });

  if (!opslaan) {
    return res.status(200).json({ briefings, kosten: E.kosten(usage) });
  }

  const clientId = SCOPE || String(body.clientId || "").trim();
  if (!clientId) return res.status(400).json({ error: "clientId ontbreekt; nodig om de backlog te vullen" });

  const bewaard = [];
  for (const brief of briefings) {
    const item = {
      id: nieuwId(),
      clientId,
      status: "gepland",
      type: brief.type,
      titel: brief.zoekvraag || brief.onderwerp,
      brief,
      gepandOp: new Date().toISOString(),
    };
    bewaard.push(await S.bewaarItem(item));
  }
  return res.status(200).json({ gepland: bewaard, aantal: bewaard.length, kosten: E.kosten(usage) });
}

async function schrijf(res, client, body) {
  let brief = body.brief;
  let planItem = null;

  const planId = String(body.planId || "").trim();
  if (planId) {
    planItem = await S.eenItem(planId);
    if (!planItem) return res.status(404).json({ error: "Gepland item niet gevonden" });
    if (SCOPE && planItem.clientId !== SCOPE) return res.status(404).json({ error: "Gepland item niet gevonden" });
    if (planItem.status !== "gepland") {
      return res.status(409).json({ error: "Dit item is al uitgewerkt (status: " + planItem.status + ")" });
    }
    brief = planItem.brief;
  }

  const { concept, usage } = await E.maakConcept(client, brief, body.eigenData);

  // Bij een gepland item schrijven we de bestaande rij bij, zodat de backlog
  // niet dubbel in de lijst komt te staan.
  const item = {
    ...concept,
    id: planItem ? planItem.id : nieuwId(),
    clientId: planItem ? planItem.clientId : (SCOPE || String(body.clientId || "").trim()),
    status: "concept",
  };
  if (!item.clientId) {
    // Geen clientId meegegeven: teruggeven zonder op te slaan, zoals de oude
    // versie deed. De UI slaat dan zelf op.
    return res.status(200).json({ concept, kosten: E.kosten(usage) });
  }
  const bewaard = await S.bewaarItem(item);
  return res.status(200).json({ concept: bewaard, kosten: E.kosten(usage) });
}

function nieuwId() {
  return "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}

function parseBody(req) {
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  return b || {};
}
