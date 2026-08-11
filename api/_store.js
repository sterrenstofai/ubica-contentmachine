/**
 * Sterrenstof Trendradar — api/_store.js
 *
 * Gedeelde Supabase-toegang voor de contentmotor en de autonome worker.
 * Twee tabellen: radar_state (de radar-blob, ongewijzigd) en radar_content
 * (de contentitems, één per rij).
 *
 * Statusverloop van een contentitem:
 *   gepland → concept → goedgekeurd → gepubliceerd
 *                    ↘ afgewezen
 *
 * "gepland" is de backlog: een onderbouwde briefing zonder tekst. De cron
 * pikt de oudste geplande op, schrijft die, en zet hem op "concept".
 */

const TABLE_CONTENT = "radar_content";
const TABLE_STATE = "radar_state";
const STATE_ROW = "main";
/* De cron houdt zijn eigen boekhouding in een APARTE rij. Reden: het dashboard
   schrijft de hele state-blob terug bij elke wijziging (last-write-wins). Zou
   de cron in dezelfde rij bijschrijven, dan gooit de eerstvolgende save van een
   openstaand dashboard die cijfers weg. Een eigen rij kan niet botsen. */
const CRON_ROW = "cron";
const STATUSSEN = ["gepland", "concept", "goedgekeurd", "afgewezen", "gepubliceerd"];
const MAX_ROW_BYTES = 400 * 1024;
const MAX_STATE_BYTES = 4 * 1024 * 1024;

function config() {
  const SUPA = process.env.SUPABASE_URL;
  const KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!SUPA || !KEY) {
    const e = new Error("SUPABASE_URL of SUPABASE_SERVICE_ROLE_KEY ontbreekt in de Vercel environment variables");
    e.status = 500;
    throw e;
  }
  return {
    base: `${SUPA}/rest/v1`,
    headers: { apikey: KEY, Authorization: `Bearer ${KEY}`, "Content-Type": "application/json" },
  };
}

/* ------------------------------------------------------------- contentrijen -- */

async function lijst(opts) {
  const { base, headers } = config();
  const o = opts || {};
  const slim = !!o.slim;
  const select = slim
    ? "id,client_id,status,type,titel,created_at,updated_at"
    : "*";
  const params = [`select=${select}`, `limit=${clamp(o.limit, 1, 1000, 200)}`];
  params.push(o.oudsteEerst ? "order=created_at.asc" : "order=created_at.desc");
  if (o.clientId) params.push(`client_id=eq.${encodeURIComponent(o.clientId)}`);
  if (o.status && STATUSSEN.includes(o.status)) params.push(`status=eq.${encodeURIComponent(o.status)}`);
  if (o.vanaf) params.push(`created_at=gte.${encodeURIComponent(o.vanaf)}`);

  const r = await fetch(`${base}/${TABLE_CONTENT}?${params.join("&")}`, { headers });
  const rows = await lees(r, "ophalen");
  return rows.map((row) => (slim ? naarSamenvatting(row) : naarItem(row)));
}

async function eenItem(id) {
  const { base, headers } = config();
  const r = await fetch(`${base}/${TABLE_CONTENT}?id=eq.${encodeURIComponent(id)}&select=*`, { headers });
  const rows = await lees(r, "ophalen");
  return rows.length ? naarItem(rows[0]) : null;
}

/* Hoeveel items zijn er vandaag voor deze klant aangemaakt? Bepaalt of het
   dagplafond is bereikt. Alleen daadwerkelijk geschreven stukken tellen mee —
   geplande items uit de backlog zijn nog geen productie. */
async function aantalVandaag(clientId, dagStartISO) {
  const { base, headers } = config();
  const params = [
    "select=id",
    `client_id=eq.${encodeURIComponent(clientId)}`,
    `created_at=gte.${encodeURIComponent(dagStartISO)}`,
    "status=neq.gepland",
    "limit=200",
  ];
  const r = await fetch(`${base}/${TABLE_CONTENT}?${params.join("&")}`, { headers });
  const rows = await lees(r, "tellen");
  return rows.length;
}

async function bewaarItem(item) {
  const { base, headers } = config();
  if (!item || !item.id) throw fout("Item mist een id", 400);
  if (!item.clientId) throw fout("Item mist een clientId", 400);
  const status = STATUSSEN.includes(item.status) ? item.status : "concept";
  const rij = {
    id: String(item.id),
    client_id: String(item.clientId),
    status,
    type: String(item.type || "kennisbank"),
    titel: String(item.titel || "").slice(0, 300),
    updated_at: new Date().toISOString(),
    data: item,
  };
  const payload = JSON.stringify(rij);
  if (payload.length > MAX_ROW_BYTES) throw fout("Item is onwaarschijnlijk groot en is niet opgeslagen", 413);

  const r = await fetch(`${base}/${TABLE_CONTENT}`, {
    method: "POST",
    headers: { ...headers, Prefer: "resolution=merge-duplicates,return=representation" },
    body: payload,
  });
  const rows = await lees(r, "opslaan");
  return rows.length ? naarItem(rows[0]) : item;
}

async function pasAan(id, velden) {
  const { base, headers } = config();
  const patch = { updated_at: new Date().toISOString() };
  if (velden.status !== undefined) {
    if (!STATUSSEN.includes(velden.status)) throw fout("Onbekende status: " + velden.status, 400);
    patch.status = velden.status;
  }
  if (velden.data !== undefined) {
    if (!velden.data || typeof velden.data !== "object") throw fout("data moet een object zijn", 400);
    patch.data = velden.data;
    if (velden.data.titel) patch.titel = String(velden.data.titel).slice(0, 300);
    if (patch.status) velden.data.status = patch.status;
  }
  if (Object.keys(patch).length === 1) throw fout("Niets om bij te werken", 400);

  const r = await fetch(`${base}/${TABLE_CONTENT}?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    headers: { ...headers, Prefer: "return=representation" },
    body: JSON.stringify(patch),
  });
  const rows = await lees(r, "bijwerken");
  return rows.length ? naarItem(rows[0]) : null;
}

async function verwijder(id) {
  const { base, headers } = config();
  const r = await fetch(`${base}/${TABLE_CONTENT}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE", headers });
  if (!r.ok) {
    const t = await r.text();
    throw fout("Supabase-fout bij verwijderen: " + t.slice(0, 200), 502);
  }
  return true;
}

/* ------------------------------------------------------------------- state -- */

async function leesState(rowId) {
  const { base, headers } = config();
  const id = rowId || STATE_ROW;
  const r = await fetch(`${base}/${TABLE_STATE}?id=eq.${encodeURIComponent(id)}&select=data,updated_at`, { headers });
  const rows = await lees(r, "state ophalen");
  return rows[0] ? rows[0].data || {} : {};
}

async function schrijfState(st, rowId) {
  const { base, headers } = config();
  const payload = JSON.stringify({ id: rowId || STATE_ROW, data: st, updated_at: new Date().toISOString() });
  if (payload.length > MAX_STATE_BYTES) throw fout("State te groot voor opslag", 413);
  const r = await fetch(`${base}/${TABLE_STATE}`, {
    method: "POST",
    headers: { ...headers, Prefer: "resolution=merge-duplicates" },
    body: payload,
  });
  if (!r.ok) {
    const t = await r.text();
    throw fout("Supabase-fout bij state opslaan: " + t.slice(0, 200), 502);
  }
  return true;
}

/* -------------------------------------------------------------------- hulp -- */

function naarItem(row) {
  const d = row.data && typeof row.data === "object" ? row.data : {};
  return {
    ...d,
    id: row.id,
    clientId: row.client_id,
    status: row.status,
    type: row.type,
    titel: d.titel || row.titel || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function naarSamenvatting(row) {
  return {
    id: row.id,
    clientId: row.client_id,
    status: row.status,
    type: row.type,
    titel: row.titel || "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    _slim: true,
  };
}

async function lees(r, wat) {
  if (!r.ok) {
    const t = await r.text();
    throw fout(`Supabase-fout bij ${wat}: ${t.slice(0, 200)}`, 502);
  }
  const out = await r.json().catch(() => []);
  return Array.isArray(out) ? out : [out];
}

function fout(msg, status) {
  const e = new Error(msg);
  e.status = status || 500;
  return e;
}

function clamp(v, min, max, fallback) {
  const n = parseInt(v, 10);
  if (isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/* Begin van vandaag in Europe/Amsterdam, als ISO-tijdstip. De cron draait in
   UTC; het dagplafond hoort op Nederlandse dagen te lopen, anders schuift het
   plafond 's nachts een dag op. */
function dagStartAmsterdam(nu) {
  const d = nu || new Date();
  const datum = d.toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" }); // YYYY-MM-DD
  const offsetMin = amsterdamOffsetMinuten(d);
  const teken = offsetMin >= 0 ? "+" : "-";
  const abs = Math.abs(offsetMin);
  const hh = String(Math.floor(abs / 60)).padStart(2, "0");
  const mm = String(abs % 60).padStart(2, "0");
  return `${datum}T00:00:00${teken}${hh}:${mm}`;
}

function uurAmsterdam(nu) {
  const d = nu || new Date();
  return parseInt(d.toLocaleString("en-GB", { hour: "2-digit", hour12: false, timeZone: "Europe/Amsterdam" }), 10);
}

function datumAmsterdam(nu) {
  return (nu || new Date()).toLocaleDateString("en-CA", { timeZone: "Europe/Amsterdam" });
}

/* Zomertijd of wintertijd bepalen zonder externe bibliotheek: vergelijk de
   lokale weergave met UTC. */
function amsterdamOffsetMinuten(d) {
  const utc = new Date(d.toLocaleString("en-US", { timeZone: "UTC" }));
  const ams = new Date(d.toLocaleString("en-US", { timeZone: "Europe/Amsterdam" }));
  return Math.round((ams - utc) / 60000);
}

module.exports = {
  STATUSSEN, CRON_ROW,
  lijst, eenItem, aantalVandaag, bewaarItem, pasAan, verwijder,
  leesState, schrijfState,
  dagStartAmsterdam, uurAmsterdam, datumAmsterdam,
};
