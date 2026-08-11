/**
 * Beveiligingstest voor api/brand.js.
 * De vraag: kan deze omgeving iets zien of wijzigen van een andere klant?
 * Draaien met: node test-brand.js
 */
process.env.ACCESS_KEY = "beheer";
process.env.ENKELE_KLANT = "cUbica";
process.env.SUPABASE_URL = "https://nep.supabase.co";
process.env.SUPABASE_SERVICE_ROLE_KEY = "nepkey";

const db = { state: {} };
const jsonRes = (o,s)=>({ ok:(s||200)<300, status:s||200, json:async()=>o, text:async()=>JSON.stringify(o) });
global.fetch = async (url, opts) => {
  const u = new URL(url), o = opts||{}, m = (o.method||"GET").toUpperCase();
  if (u.pathname.endsWith("/radar_state")) {
    if (m === "GET") { const id=(u.searchParams.get("id")||"").replace("eq.",""); return jsonRes(db.state[id]?[{data:db.state[id]}]:[]); }
    if (m === "POST") { const b=JSON.parse(o.body); db.state[b.id]=b.data; return jsonRes([{}]); }
  }
  return jsonRes({error:"onbekend"},404);
};
const brand = require("./api/brand.js");
const nepRes=()=>{const r={_s:200,_j:null};r.setHeader=()=>{};r.status=s=>{r._s=s;return r};r.json=j=>{r._j=j;return r};return r};
async function call(o){ const res=nepRes(); await brand({method:(o&&o.method)||"GET",headers:(o&&o.headers)||{},query:{},body:(o&&o.body)||{}},res); return {status:res._s,body:res._j}; }
const met = e => ({ headers:{"x-access-key":"beheer"}, ...(e||{}) });

db.state.main = {
  clients: [
    { id:"cUbica", name:"Ubica", sector:"bedden", site:"ubica.nl", expertise:"sinds 1926", geheimVeld:"niet delen" },
    { id:"cLooping", name:"Looping", sector:"reizen", expertise:"vertrouwelijk van Looping" },
  ],
  settings: { cUbica:{ dagplafond:20, autopilot:false }, cLooping:{ dagplafond:99, autopilot:true } },
  metingen: { cUbica:[{score:34,datum:"2026-08-01"}], cLooping:[{score:88,datum:"2026-08-01"}] },
  insights: { cLooping:{ "2026-08-11":{ samenvatting:"geheime radar-data" } } },
  curation: { "cLooping|x":"saved" },
  usage: { "2026-08-11":{ usd:42.42 } },
};

let mis = 0;
const check=(n,ok,x)=>{ if(!ok) mis++; console.log(`${ok?"  ok  ":"  FOUT"} ${n}${x?"  → "+x:""}`); };

(async()=>{
  console.log("Toegang");
  let r = await call({});
  check("zonder code geweigerd", r.status===401);
  r = await call(met());
  check("met code toegelaten", r.status===200);

  console.log("\nWat er wel en niet uitkomt");
  const s = JSON.stringify(r.body);
  check("eigen merk komt terug", r.body.merk && r.body.merk.name==="Ubica", r.body.merk && r.body.merk.name);
  check("eigen instellingen komen terug", r.body.instellingen && r.body.instellingen.dagplafond===20);
  check("eigen metingen komen terug", (r.body.metingen||[]).length===1);
  check("GEEN Looping", !s.includes("Looping"));
  check("GEEN radar-data", !s.includes("geheime radar-data"));
  check("GEEN kosten van het bureau", !s.includes("42.42"));
  check("GEEN curatie", !s.includes("saved"));
  check("GEEN onbekende velden uit het klantobject", !s.includes("niet delen"));

  console.log("\nWijzigen raakt alleen de eigen klant");
  r = await call({ method:"PATCH", headers:{"x-access-key":"beheer"}, body:{
    merk:{ expertise:"sinds 1926, eigen fabriek", name:"Ubica" },
    instellingen:{ autopilot:true, dagplafond:5 },
  }});
  check("verzoek slaagt", r.status===200);
  check("eigen expertise bijgewerkt", db.state.main.clients[0].expertise==="sinds 1926, eigen fabriek");
  check("Looping ongewijzigd", db.state.main.clients[1].expertise==="vertrouwelijk van Looping");
  check("eigen instelling bijgewerkt", db.state.main.settings.cUbica.autopilot===true && db.state.main.settings.cUbica.dagplafond===5);
  check("instellingen van Looping ongewijzigd", db.state.main.settings.cLooping.dagplafond===99);
  check("radar-data blijft staan", !!db.state.main.insights.cLooping);
  check("kosten van het bureau blijven staan", db.state.main.usage["2026-08-11"].usd===42.42);
  check("onbekend veld blijft in de database staan", db.state.main.clients[0].geheimVeld==="niet delen");

  console.log("\nGrenzen");
  r = await call({ method:"PATCH", headers:{"x-access-key":"beheer"}, body:{ instellingen:{ dagplafond:9999, vensterVan:-5 } }});
  check("dagplafond wordt begrensd", db.state.main.settings.cUbica.dagplafond===60, "="+db.state.main.settings.cUbica.dagplafond);
  check("venster wordt begrensd", db.state.main.settings.cUbica.vensterVan===0, "="+db.state.main.settings.cUbica.vensterVan);
  r = await call({ method:"PATCH", headers:{"x-access-key":"beheer"}, body:{ merk:{ id:"cLooping" } }});
  check("id kan niet worden overschreven", db.state.main.clients[0].id==="cUbica");
  r = await call({ method:"POST", headers:{"x-access-key":"beheer"} });
  check("POST bestaat niet", r.status===405, "status="+r.status);

  console.log("\nMeting toevoegen");
  r = await call({ method:"PATCH", headers:{"x-access-key":"beheer"}, body:{ meting:{ score:41, datum:"2026-09-01" } }});
  check("meting vooraan toegevoegd", db.state.main.metingen.cUbica[0].score===41);
  check("oude meting bewaard", db.state.main.metingen.cUbica.length===2);
  check("metingen van Looping ongemoeid", db.state.main.metingen.cLooping[0].score===88);

  console.log("\nVerkeerd ingericht");
  const b = process.env.ENKELE_KLANT; process.env.ENKELE_KLANT = "cBestaatNiet";
  delete require.cache[require.resolve("./api/brand.js")];
  const brand2 = require("./api/brand.js");
  const res2 = nepRes(); await brand2({method:"GET",headers:{"x-access-key":"beheer"},query:{},body:{}}, res2);
  check("onbekend klant-id geeft nette 404", res2._s===404, "status="+res2._s);
  process.env.ENKELE_KLANT = b;

  console.log(`\n${mis===0?"Alle controles geslaagd.":mis+" controle(s) MISLUKT."}`);
  process.exit(mis===0?0:1);
})();
