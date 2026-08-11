/**
 * Integratietest voor api/cron.js — de autonome worker.
 *
 * Bootst Supabase (PostgREST-subset) en de Anthropic API na, zodat de echte
 * worker-logica draait zonder sleutels en zonder kosten. Draaien met:
 *   node test-cron.js
 */

process.env.ACCESS_KEY = "testcode";
process.env.CRON_SECRET = "cronsecret";
process.env.ANTHROPIC_API_KEY = "testkey";
process.env.SUPABASE_URL = "https://nep.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "nepkey";
process.env.CRON_MAX_PER_RUN = "2";

/* ------------------------------------------------------- nagebootste opslag */
const db = { content: {}, state: {} };

let anthropicGedrag = "normaal"; // normaal | geen-bronnen | kapot | plan-leeg
let anthropicCalls = { plan: 0, draft: 0 };

function jsonRes(obj, status) {
  return {
    ok: (status || 200) < 300,
    status: status || 200,
    json: async () => obj,
    text: async () => JSON.stringify(obj),
  };
}

global.fetch = async (url, opts) => {
  const u = new URL(url);
  const o = opts || {};
  const method = (o.method || "GET").toUpperCase();

  /* ---------------- Anthropic ---------------- */
  if (u.hostname === "api.anthropic.com") {
    const body = JSON.parse(o.body);
    const prompt = body.messages[0].content;
    const isPlan = prompt.includes("Stel ") && prompt.includes("contentbriefings op");
    if (isPlan) anthropicCalls.plan++; else anthropicCalls.draft++;

    if (anthropicGedrag === "kapot") return jsonRes({ error: { message: "overloaded" } });

    if (isPlan) {
      if (anthropicGedrag === "plan-leeg") {
        return jsonRes({ content: [{ type: "text", text: '{"briefings":[]}' }], usage: { input_tokens: 500, output_tokens: 50 } });
      }
      const n = 4;
      const briefings = Array.from({ length: n }, (_, i) => ({
        type: "kennisbank",
        onderwerp: "Onderwerp " + (anthropicCalls.plan * 10 + i),
        zoekvraag: "Vraag " + (anthropicCalls.plan * 10 + i) + "?",
        invalshoek: "eigen vakkennis",
        zoekintentie: "informatief",
        anker: { kind: "zoekvraag", label: "bewijs", bron: "Consumentenbond", url: "https://consumentenbond.nl/x" },
        prioriteit: "hoog",
      }));
      return jsonRes({
        content: [{ type: "text", text: JSON.stringify({ briefings }) }],
        usage: { input_tokens: 8000, output_tokens: 900, server_tool_use: { web_search_requests: 3 } },
      });
    }

    // concept
    const bronnen = anthropicGedrag === "geen-bronnen" ? [] : [{ titel: "Bron", url: "https://consumentenbond.nl/x" }];
    const concept = {
      titel: "Geschreven stuk " + anthropicCalls.draft,
      slug: "geschreven-stuk-" + anthropicCalls.draft,
      metaTitle: "Titel",
      metaDescription: "Beschrijving",
      directAntwoord: "Antwoord ".repeat(45),
      body: "## Kop\n\n" + "inhoud ".repeat(400),
      faq: [{ vraag: "V?", antwoord: "A" }],
      interneLinks: [],
      social: { instagram: "", linkedin: "" },
      bronnen,
      kernwoorden: ["a"],
    };
    return jsonRes({
      content: [{ type: "text", text: JSON.stringify(concept) }],
      usage: { input_tokens: 15000, output_tokens: 2500, server_tool_use: { web_search_requests: 4 } },
    });
  }

  /* ---------------- Supabase ---------------- */
  const tabel = u.pathname.replace("/rest/v1/", "");
  const p = u.searchParams;

  if (tabel === "radar_state") {
    if (method === "GET") {
      const id = (p.get("id") || "").replace("eq.", "");
      const rij = db.state[id];
      return jsonRes(rij ? [{ data: rij, updated_at: new Date().toISOString() }] : []);
    }
    if (method === "POST") {
      const b = JSON.parse(o.body);
      db.state[b.id] = b.data;
      return jsonRes([{ id: b.id }]);
    }
  }

  if (tabel === "radar_content") {
    if (method === "GET") {
      const idEq = p.get("id");
      if (idEq) {
        const id = idEq.replace("eq.", "");
        return jsonRes(db.content[id] ? [db.content[id]] : []);
      }
      let rows = Object.values(db.content);
      const cl = p.get("client_id");
      if (cl) rows = rows.filter((r) => r.client_id === cl.replace("eq.", ""));
      const st = p.get("status");
      if (st) {
        if (st.startsWith("neq.")) rows = rows.filter((r) => r.status !== st.replace("neq.", ""));
        else rows = rows.filter((r) => r.status === st.replace("eq.", ""));
      }
      const van = p.get("created_at");
      if (van && van.startsWith("gte.")) {
        const grens = new Date(decodeURIComponent(van.replace("gte.", ""))).getTime();
        rows = rows.filter((r) => new Date(r.created_at).getTime() >= grens);
      }
      const order = p.get("order") || "";
      rows.sort((a, b) => (order.includes("asc")
        ? new Date(a.created_at) - new Date(b.created_at)
        : new Date(b.created_at) - new Date(a.created_at)));
      const lim = parseInt(p.get("limit") || "200", 10);
      return jsonRes(rows.slice(0, lim));
    }
    if (method === "POST") {
      const b = JSON.parse(o.body);
      const bestaand = db.content[b.id];
      db.content[b.id] = {
        ...b,
        created_at: bestaand ? bestaand.created_at : new Date().toISOString(),
      };
      return jsonRes([db.content[b.id]]);
    }
    if (method === "PATCH") {
      const id = (p.get("id") || "").replace("eq.", "");
      const b = JSON.parse(o.body);
      if (!db.content[id]) return jsonRes([]);
      db.content[id] = { ...db.content[id], ...b };
      return jsonRes([db.content[id]]);
    }
    if (method === "DELETE") {
      delete db.content[(p.get("id") || "").replace("eq.", "")];
      return jsonRes([]);
    }
  }

  return jsonRes({ error: "onbekende nep-route " + url }, 404);
};

/* --------------------------------------------------------------- test-hulp */
const cron = require("./api/cron.js");

function nepReq(opts) {
  return {
    method: (opts && opts.method) || "GET",
    headers: (opts && opts.headers) || {},
    query: (opts && opts.query) || {},
    body: (opts && opts.body) || {},
  };
}
function nepRes() {
  const r = { _status: 200, _json: null };
  r.setHeader = () => {};
  r.status = (s) => { r._status = s; return r; };
  r.json = (j) => { r._json = j; return r; };
  return r;
}
async function run(opts) {
  const res = nepRes();
  await cron(nepReq(opts), res);
  return { status: res._status, body: res._json };
}
const alsCron = { method: "GET", headers: { authorization: "Bearer cronsecret" } };
const alsMens = (q) => ({ method: "GET", headers: { "x-access-key": "testcode" }, query: q || {} });

function zetState(settings) {
  db.state.main = {
    clients: [{ id: "cUbica", name: "Ubica", sector: "bedden", site: "ubica.nl", competitors: ["Auping"], keywords: [], expertise: "sinds 1926" }],
    settings: { cUbica: settings },
    insights: {}, curation: {},
  };
}
const backlogAantal = () => Object.values(db.content).filter((r) => r.status === "gepland").length;
const conceptAantal = () => Object.values(db.content).filter((r) => r.status === "concept").length;
const afgewezenAantal = () => Object.values(db.content).filter((r) => r.status === "afgewezen").length;
function leegDb() { db.content = {}; db.state = {}; anthropicCalls = { plan: 0, draft: 0 }; }

let mislukt = 0;
function check(naam, voorwaarde, extra) {
  const ok = !!voorwaarde;
  if (!ok) mislukt++;
  console.log(`${ok ? "  ok  " : "  FOUT"} ${naam}${extra ? "  → " + extra : ""}`);
}

/* ------------------------------------------------------------------ tests */
(async () => {
  const uur = require("./api/_store").uurAmsterdam();
  console.log(`Huidig uur in Amsterdam: ${uur}\n`);

  console.log("1. Autopilot uit");
  leegDb(); zetState({ autopilot: false });
  let r = await run(alsCron);
  check("run slaagt", r.status === 200);
  check("niets geschreven", r.body.geschreven === 0);
  check("meldt autopilot uit", (r.body.regels || []).some((x) => /autopilot uit/.test(x)), (r.body.regels || [])[0]);

  console.log("\n2. Buiten het tijdvenster");
  leegDb(); zetState({ autopilot: true, vensterVan: (uur + 2) % 24, vensterTot: (uur + 3) % 24 });
  r = await run(alsCron);
  check("niets geschreven", r.body.geschreven === 0);
  check("meldt buiten venster", (r.body.regels || []).some((x) => /buiten venster/.test(x)), (r.body.regels || [])[0]);

  console.log("\n3. Lege backlog vult zichzelf en schrijft");
  leegDb(); zetState({ autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 20, planVoorraad: 4 });
  r = await run(alsCron);
  check("plant onderwerpen", r.body.gepland === 4, "gepland=" + r.body.gepland);
  check("schrijft maximaal 2 per run", r.body.geschreven === 2, "geschreven=" + r.body.geschreven);
  check("2 concepten in de database", conceptAantal() === 2);
  check("2 in de backlog over", backlogAantal() === 2, "backlog=" + backlogAantal());
  check("kosten geteld", r.body.kosten && r.body.kosten.geschatBedrag > 0, "$" + (r.body.kosten || {}).geschatBedrag);
  check("websearches geteld", (r.body.kosten || {}).websearches === 11, "zoekacties=" + (r.body.kosten || {}).websearches);

  console.log("\n4. Tweede run gebruikt de bestaande backlog, plant niet opnieuw");
  const planVoor = anthropicCalls.plan;
  r = await run(alsCron);
  check("geen nieuwe planningscall", anthropicCalls.plan === planVoor, "plancalls=" + anthropicCalls.plan);
  check("nog 2 geschreven", r.body.geschreven === 2);
  check("backlog nu leeg", backlogAantal() === 0);
  check("4 concepten totaal", conceptAantal() === 4);

  console.log("\n5. Dagplafond stopt de machine");
  leegDb(); zetState({ autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 3, planVoorraad: 4 });
  await run(alsCron);
  await run(alsCron);
  r = await run(alsCron);
  check("niet meer dan het plafond", conceptAantal() <= 3, "concepten=" + conceptAantal());
  check("meldt plafond bereikt", (r.body.regels || []).some((x) => /dagplafond bereikt/.test(x)), (r.body.regels || [])[0]);

  console.log("\n6. Ankerregel: concept zonder bronnen wordt niet opgeslagen");
  leegDb(); zetState({ autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 20, planVoorraad: 4 });
  anthropicGedrag = "geen-bronnen";
  r = await run(alsCron);
  check("geen concepten aangemaakt", conceptAantal() === 0, "concepten=" + conceptAantal());
  check("backlog blijft staan", backlogAantal() === 4, "backlog=" + backlogAantal());
  check("meldt ankerregel", (r.body.regels || []).some((x) => /ankerregel greep in/.test(x)), (r.body.regels || []).find((x) => /anker/.test(x)));
  const eerste = Object.values(db.content).find((c) => c.status === "gepland");
  check("poging geregistreerd", eerste && eerste.data.pogingen >= 1, "pogingen=" + (eerste && eerste.data.pogingen));

  console.log("\n7. Na drie mislukte pogingen wordt een onderwerp afgevoerd");
  await run(alsCron);
  await run(alsCron);
  await run(alsCron);
  check("minstens één afgevoerd", afgewezenAantal() >= 1, "afgewezen=" + afgewezenAantal());
  const vastlopers = Object.values(db.content).filter((c) => c.status === "gepland" && (c.data.pogingen || 0) >= 3);
  check("geen onderwerp blijft na 3 pogingen in de backlog hangen", vastlopers.length === 0, "vastlopers=" + vastlopers.length);
  anthropicGedrag = "normaal";

  console.log("\n8. Planner levert niets bruikbaars op");
  leegDb(); zetState({ autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 20, planVoorraad: 4 });
  anthropicGedrag = "plan-leeg";
  r = await run(alsCron);
  check("run valt niet om", r.status === 200);
  check("niets geschreven", r.body.geschreven === 0);
  check("meldt dat plannen mislukte", (r.body.regels || []).some((x) => /plannen mislukt/.test(x)), (r.body.regels || [])[0]);
  anthropicGedrag = "normaal";

  console.log("\n9. Anthropic ligt eruit");
  leegDb(); zetState({ autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 20, planVoorraad: 4 });
  anthropicGedrag = "kapot";
  r = await run(alsCron);
  check("geeft geen 500 terug maar een nette run", r.status === 200, "status=" + r.status);
  check("fout staat in het logboek", (r.body.regels || []).some((x) => /mislukt|fout/.test(x)), (r.body.regels || [])[0]);
  anthropicGedrag = "normaal";

  console.log("\n10. Beveiliging");
  r = await run({ method: "GET", headers: {} });
  check("zonder sleutel geweigerd", r.status === 401);
  r = await run({ method: "GET", headers: { authorization: "Bearer fout" } });
  check("verkeerde cron-sleutel geweigerd", r.status === 401);
  r = await run(alsMens());
  check("mens met toegangscode krijgt status, geen run", r.status === 200 && r.body.status === "gereed", JSON.stringify(Object.keys(r.body)));

  console.log("\n11. Logboek en dagtotalen");
  leegDb(); zetState({ autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 20, planVoorraad: 4 });
  await run(alsCron);
  await run(alsCron);
  r = await run(alsMens());
  const vandaag = r.body.vandaag || {};
  check("logboek gevuld", (r.body.log || []).length >= 2, "regels=" + (r.body.log || []).length);
  check("dagtotaal geschreven klopt", vandaag.geschreven === 4, "geschreven=" + vandaag.geschreven);
  check("dagtotaal runs klopt", vandaag.runs >= 2, "runs=" + vandaag.runs);
  check("dagtotaal kosten opgeteld", vandaag.usd > 0, "$" + (vandaag.usd || 0).toFixed(3));
  check("cron-boekhouding staat in een eigen rij", !!db.state.cron && !db.state.main.cron);

  console.log("\n12. Handmatig draaien vanuit het dashboard");
  leegDb(); zetState({ autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 20, planVoorraad: 4 });
  r = await run(alsMens({ run: "1" }));
  check("draait met ?run=1", r.body.geschreven === 2, "geschreven=" + r.body.geschreven);
  check("bron is handmatig", r.body.bron === "handmatig", r.body.bron);

  /* CRON_AAN en SCOPE worden bij het laden van de module gelezen, dus voor deze
     twee scenario's laden we cron.js opnieuw met andere omgevingswaarden. */
  const herlaad = ()=>{ delete require.cache[require.resolve("./api/cron.js")]; return require("./api/cron.js"); };
  async function runMet(env, opts){
    Object.entries(env).forEach(([k,v])=>{ if(v===null) delete process.env[k]; else process.env[k]=v; });
    const mod = herlaad();
    const res = nepRes();
    await mod(nepReq(opts), res);
    return { status: res._status, body: res._json };
  }

  console.log("\n13. Autopilot uitgezet voor deze omgeving (CRON_ENABLED=0)");
  leegDb(); zetState({ autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 20, planVoorraad: 4 });
  r = await runMet({ CRON_ENABLED: "0" }, alsCron);
  check("run slaagt", r.status === 200);
  check("niets geschreven", r.body.geschreven === 0);
  check("niets gepland", conceptAantal() === 0 && backlogAantal() === 0);
  check("meldt dat deze omgeving niet draait", (r.body.regels || []).some((x) => /CRON_ENABLED=0/.test(x)), (r.body.regels || [])[0]);

  console.log("\n14. Omgeving vastgeklonken aan één klant (ENKELE_KLANT)");
  leegDb();
  db.state.main = {
    clients: [
      { id: "cUbica", name: "Ubica", sector: "bedden", site: "ubica.nl", competitors: [], keywords: [], expertise: "sinds 1926" },
      { id: "cLooping", name: "Looping", sector: "reizen", competitors: [], keywords: [] },
    ],
    settings: {
      cUbica: { autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 20, planVoorraad: 4 },
      cLooping: { autopilot: true, vensterVan: 0, vensterTot: 24, dagplafond: 20, planVoorraad: 4 },
    },
    insights: {}, curation: {},
  };
  r = await runMet({ CRON_ENABLED: "1", ENKELE_KLANT: "cUbica" }, alsCron);
  const voorUbica = Object.values(db.content).filter((x) => x.client_id === "cUbica").length;
  const voorLooping = Object.values(db.content).filter((x) => x.client_id === "cLooping").length;
  check("werkt voor Ubica", voorUbica > 0, "items=" + voorUbica);
  check("raakt Looping NIET aan", voorLooping === 0, "items=" + voorLooping);
  check("Looping komt niet in het logboek", !(r.body.regels || []).some((x) => /Looping/.test(x)), (r.body.regels || []).join(" · ").slice(0, 80));
  r = await runMet({ ENKELE_KLANT: null }, alsMens());
  check("status meldt de scope", r.body.instellingen && r.body.instellingen.klantScope === null, JSON.stringify(r.body.instellingen));

  console.log(`\n${mislukt === 0 ? "Alle controles geslaagd." : mislukt + " controle(s) MISLUKT."}`);
  process.exit(mislukt === 0 ? 0 : 1);
})();
