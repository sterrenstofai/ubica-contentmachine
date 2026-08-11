/**
 * Sterrenstof Trendradar — /api/drafts
 *
 * HTTP-laag om de contentitems. De opslag zelf staat in api/_store.js, zodat
 * de autonome worker (/api/cron) dezelfde code gebruikt.
 *
 * Waarom een eigen tabel en niet /api/state: die bewaart alles als één
 * JSONB-blob met een 4MB-limiet. Eén artikel is acht tot twaalf kilobyte; bij
 * twintig per dag zit die blob binnen twee weken vol en dan mislukt het opslaan
 * van ALLE radar-data, ook de insights.
 *
 * GET    /api/drafts?client=c123&status=concept&slim=1  → lijst
 * GET    /api/drafts?id=d123                           → één item, volledig
 * POST   /api/drafts   { draft }                        → nieuw of overschrijven
 * PATCH  /api/drafts   { id, status?, data? }           → bijwerken
 * DELETE /api/drafts?id=d123                           → verwijderen
 *
 * Statussen: gepland, concept, goedgekeurd, afgewezen, gepubliceerd.
 * "gepland" is de backlog: een onderbouwde briefing zonder tekst.
 *
 * Benodigde tabel — eenmalig aanmaken via de Supabase SQL Editor:
 *
 *   create table if not exists radar_content (
 *     id          text primary key,
 *     client_id   text not null,
 *     status      text not null default 'concept',
 *     type        text not null default 'kennisbank',
 *     titel       text,
 *     created_at  timestamptz default now(),
 *     updated_at  timestamptz default now(),
 *     data        jsonb not null
 *   );
 *   create index if not exists radar_content_client_idx
 *     on radar_content (client_id, status, created_at desc);
 *   alter table radar_content enable row level security;
 */

const S = require("./_store");

/* Is deze omgeving aan één klant gekoppeld, dan wordt die klant afgedwongen en
   wordt een clientId uit het verzoek genegeerd. Zonder deze klem zou een losse
   klantomgeving met de beheercode alsnog de content van een andere klant kunnen
   opvragen, omdat dit endpoint een clientId in de aanvraag accepteert. */
const SCOPE = String(process.env.ENKELE_KLANT || "").trim();

function binnenScope(item) {
  if (!SCOPE) return true;
  return !!item && item.clientId === SCOPE;
}

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");

  if (!process.env.ACCESS_KEY) {
    return res.status(500).json({ error: "ACCESS_KEY ontbreekt in de Vercel environment variables" });
  }
  if (String(req.headers["x-access-key"] || "").trim() !== String(process.env.ACCESS_KEY).trim()) {
    return res.status(401).json({ error: "Ongeldige toegangscode" });
  }

  try {
    if (req.method === "GET") {
      const q = req.query || {};
      const id = str(q.id);
      if (id) {
        const item = await S.eenItem(id);
        if (!item || !binnenScope(item)) return res.status(404).json({ error: "Item niet gevonden" });
        return res.status(200).json({ draft: item });
      }
      const drafts = await S.lijst({
        clientId: SCOPE || str(q.client),
        status: str(q.status),
        slim: str(q.slim) === "1",
        limit: q.limit,
      });
      return res.status(200).json({ drafts, slim: str(q.slim) === "1" });
    }

    if (req.method === "POST") {
      const body = parseBody(req);
      if (!body.draft || typeof body.draft !== "object") {
        return res.status(400).json({ error: "Geen geldig item meegegeven" });
      }
      if (SCOPE) body.draft.clientId = SCOPE;
      const bewaard = await S.bewaarItem(body.draft);
      return res.status(200).json({ ok: true, draft: bewaard });
    }

    if (req.method === "PATCH") {
      const body = parseBody(req);
      const id = str(body.id);
      if (!id) return res.status(400).json({ error: "Geen id meegegeven" });
      if (SCOPE) {
        const bestaand = await S.eenItem(id);
        if (!binnenScope(bestaand)) return res.status(404).json({ error: "Item niet gevonden" });
      }
      const bijgewerkt = await S.pasAan(id, body);
      if (!bijgewerkt) return res.status(404).json({ error: "Item niet gevonden" });
      return res.status(200).json({ ok: true, draft: bijgewerkt });
    }

    if (req.method === "DELETE") {
      const id = str((req.query || {}).id);
      if (!id) return res.status(400).json({ error: "Geen id meegegeven" });
      if (SCOPE) {
        const bestaand = await S.eenItem(id);
        if (!binnenScope(bestaand)) return res.status(404).json({ error: "Item niet gevonden" });
      }
      await S.verwijder(id);
      return res.status(200).json({ ok: true });
    }

    return res.status(405).json({ error: "Alleen GET, POST, PATCH of DELETE toegestaan" });
  } catch (err) {
    return res.status(err.status || 500).json({ error: err.message || "Onbekende serverfout" });
  }
};

const str = (v) => String(v == null ? "" : v).trim();

function parseBody(req) {
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  return b || {};
}
