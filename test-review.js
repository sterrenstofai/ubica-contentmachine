/**
 * Beveiligingstest voor api/review.js — het endpoint dat de klant gebruikt.
 *
 * De vraag die deze test beantwoordt: kan iemand met de goedkeuringscode van
 * Ubica bij de content van een andere klant komen, of beheeracties doen?
 * Draaien met: node test-review.js
 */

process.env.REVIEW_KEY = "ubica-code";
process.env.REVIEW_CLIENT = "cUbica";
process.env.SUPABASE_URL = "https://nep.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "nepkey";

const db = { content: {}, state: {} };

function jsonRes(obj, status) {
  return { ok: (status || 200) < 300, status: status || 200, json: async () => obj, text: async () => JSON.stringify(obj) };
}

global.fetch = async (url, opts) => {
  const u = new URL(url);
  const o = opts || {};
  const method = (o.method || "GET").toUpperCase();
  const tabel = u.pathname.replace("/rest/v1/", "");
  const p = u.searchParams;

  if (tabel === "radar_state") {
    if (method === "GET") {
      const id = (p.get("id") || "").replace("eq.", "");
      return jsonRes(db.state[id] ? [{ data: db.state[id] }] : []);
    }
    if (method === "POST") { const b = JSON.parse(o.body); db.state[b.id] = b.data; return jsonRes([{}]); }
  }
  if (tabel === "radar_content") {
    if (method === "GET") {
      const idEq = p.get("id");
      if (idEq) { const id = idEq.replace("eq.", ""); return jsonRes(db.content[id] ? [db.content[id]] : []); }
      let rows = Object.values(db.content);
      const cl = p.get("client_id"); if (cl) rows = rows.filter((r) => r.client_id === cl.replace("eq.", ""));
      const st = p.get("status");
      if (st) rows = st.startsWith("neq.") ? rows.filter((r) => r.status !== st.replace("neq.", "")) : rows.filter((r) => r.status === st.replace("eq.", ""));
      return jsonRes(rows);
    }
    if (method === "PATCH") {
      const id = (p.get("id") || "").replace("eq.", "");
      const b = JSON.parse(o.body);
      if (!db.content[id]) return jsonRes([]);
      db.content[id] = { ...db.content[id], ...b };
      return jsonRes([db.content[id]]);
    }
  }
  return jsonRes({ error: "onbekend" }, 404);
};

const review = require("./api/review.js");

function nepRes() {
  const r = { _status: 200, _json: null };
  r.setHeader = () => {}; r.status = (s) => { r._status = s; return r; }; r.json = (j) => { r._json = j; return r; };
  return r;
}
async function call(opts) {
  const res = nepRes();
  await review({
    method: (opts && opts.method) || "GET",
    headers: (opts && opts.headers) || {},
    query: (opts && opts.query) || {},
    body: (opts && opts.body) || {},
  }, res);
  return { status: res._status, body: res._json };
}
const metCode = (extra) => ({ headers: { "x-review-key": "ubica-code" }, ...(extra || {}) });

function zetData() {
  db.state.main = {
    clients: [
      { id: "cUbica", name: "Ubica", sector: "bedden" },
      { id: "cLooping", name: "Looping", sector: "reizen" },
    ],
    settings: { cUbica: { dagplafond: 20, autopilot: true } },
    insights: { cUbica: { "2026-08-11": { samenvatting: "geheim" } } },
    usage: { "2026-08-11": { usd: 12.34 } },
  };
  const maak = (id, client, status, titel) => {
    db.content[id] = {
      id, client_id: client, status, type: "kennisbank", titel,
      created_at: "2026-08-11T08:00:00Z", updated_at: "2026-08-11T08:00:00Z",
      data: {
        titel, slug: "s-" + id, metaTitle: "mt", metaDescription: "md",
        directAntwoord: "antwoord", body: "## kop\n\ntekst",
        faq: [{ vraag: "V?", antwoord: "A" }],
        bronnen: [{ titel: "Bron", url: "https://x.nl" }],
        brief: { onderwerp: "onderwerp", anker: { kind: "zoekvraag", bron: "Bron", url: "https://x.nl" } },
        controle: { woorden: 500, aandachtspunten: [] },
      },
    };
  };
  maak("u1", "cUbica", "concept", "Ubica concept");
  maak("u2", "cUbica", "goedgekeurd", "Ubica goedgekeurd");
  maak("u3", "cUbica", "gepland", "Ubica backlog-onderwerp");
  maak("l1", "cLooping", "concept", "Looping concept — vertrouwelijk");
}

let mislukt = 0;
function check(naam, ok, extra) {
  if (!ok) mislukt++;
  console.log(`${ok ? "  ok  " : "  FOUT"} ${naam}${extra ? "  → " + extra : ""}`);
}

(async () => {
  zetData();

  console.log("Toegang");
  let r = await call({ headers: {} });
  check("zonder code geweigerd", r.status === 401);
  r = await call({ headers: { "x-review-key": "fout" } });
  check("verkeerde code geweigerd", r.status === 401);
  r = await call(metCode());
  check("juiste code toegelaten", r.status === 200);

  console.log("\nAlleen de eigen klant");
  r = await call(metCode());
  const titels = (r.body.concepten || []).map((c) => c.titel);
  check("ziet eigen concept", titels.includes("Ubica concept"), titels.join(", "));
  check("ziet NIETS van Looping", !titels.some((t) => /Looping/.test(t)));
  check("ziet de backlog niet", !titels.some((t) => /backlog/.test(t)));
  check("klantnaam is de eigen klant", r.body.klant === "Ubica", r.body.klant);
  check("antwoord bevat geen andere klanten", !JSON.stringify(r.body).includes("Looping"));
  check("antwoord bevat geen radar-data", !JSON.stringify(r.body).includes("geheim"));
  check("antwoord bevat geen kosten", !JSON.stringify(r.body).includes("12.34"));
  check("antwoord bevat geen instellingen", !JSON.stringify(r.body).includes("autopilot"));

  console.log("\nEén item opvragen");
  r = await call(metCode({ query: { id: "u1" } }));
  check("eigen item mag", r.status === 200 && r.body.concept.titel === "Ubica concept");
  r = await call(metCode({ query: { id: "l1" } }));
  check("item van Looping geeft 404", r.status === 404, "status=" + r.status);
  r = await call(metCode({ query: { id: "u3" } }));
  check("gepland item geeft 404", r.status === 404, "status=" + r.status);

  console.log("\nStatus zetten");
  r = await call({ method: "PATCH", headers: { "x-review-key": "ubica-code" }, body: { id: "u1", status: "goedgekeurd" } });
  check("eigen concept goedkeuren mag", r.status === 200 && db.content.u1.status === "goedgekeurd");
  r = await call({ method: "PATCH", headers: { "x-review-key": "ubica-code" }, body: { id: "l1", status: "goedgekeurd" } });
  check("Looping goedkeuren geeft 404", r.status === 404 && db.content.l1.status === "concept", "status=" + r.status);
  r = await call({ method: "PATCH", headers: { "x-review-key": "ubica-code" }, body: { id: "u1", status: "gepubliceerd" } });
  check("gepubliceerd zetten geweigerd", r.status === 403, "status=" + r.status);
  r = await call({ method: "PATCH", headers: { "x-review-key": "ubica-code" }, body: { id: "u1", status: "gepland" } });
  check("naar de backlog zetten geweigerd", r.status === 403, "status=" + r.status);

  console.log("\nTekst aanpassen");
  r = await call({ method: "PATCH", headers: { "x-review-key": "ubica-code" }, body: {
    id: "u2",
    data: {
      titel: "Aangepaste titel", body: "## nieuw\n\ntekst", directAntwoord: "nieuw antwoord",
      faq: [{ vraag: "Nieuw?", antwoord: "Ja" }],
      // pogingen tot manipulatie:
      bronnen: [], brief: { anker: null }, status: "gepubliceerd", clientId: "cLooping", controle: { woorden: 1 },
    },
  }});
  const na = db.content.u2.data;
  check("titel is aangepast", na.titel === "Aangepaste titel", na.titel);
  check("body is aangepast", /nieuw/.test(na.body));
  check("bronnen NIET leeggemaakt", (na.bronnen || []).length === 1, JSON.stringify(na.bronnen));
  check("anker NIET gewist", !!(na.brief && na.brief.anker), JSON.stringify(na.brief && na.brief.anker));
  check("clientId NIET verplaatst", db.content.u2.client_id === "cUbica", db.content.u2.client_id);
  check("status niet via data gezet", db.content.u2.status === "goedgekeurd", db.content.u2.status);
  check("zelfcontrole NIET overschreven", na.controle && na.controle.woorden === 500, JSON.stringify(na.controle));
  check("gemarkeerd als door klant aangepast", na.aangepastDoorKlant === true);

  console.log("\nGeen beheeracties");
  r = await call({ method: "DELETE", headers: { "x-review-key": "ubica-code" }, query: { id: "u1" } });
  check("verwijderen bestaat niet", r.status === 405, "status=" + r.status);
  r = await call({ method: "POST", headers: { "x-review-key": "ubica-code" }, body: { draft: {} } });
  check("aanmaken bestaat niet", r.status === 405, "status=" + r.status);

  console.log("\nVerkeerd ingericht");
  const bewaar = process.env.REVIEW_CLIENT;
  delete process.env.REVIEW_CLIENT;
  r = await call(metCode());
  check("zonder REVIEW_CLIENT weigert het endpoint", r.status === 500, "status=" + r.status);
  process.env.REVIEW_CLIENT = bewaar;

  console.log(`\n${mislukt === 0 ? "Alle controles geslaagd." : mislukt + " controle(s) MISLUKT."}`);
  process.exit(mislukt === 0 ? 0 : 1);
})();
