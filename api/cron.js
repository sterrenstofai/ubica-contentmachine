/**
 * Sterrenstof Trendradar — /api/cron
 *
 * De autonome laag. Dit is wat de contentmotor een machine maakt: zonder dat
 * iemand op een knop drukt, schrijft dit endpoint stukken uit de backlog.
 *
 * WAAROM ÉÉN OF TWEE PER RUN EN NIET TWINTIG IN ÉÉN KEER
 * Een serverless functie op Vercel Pro mag maximaal 300 seconden draaien. Eén
 * artikel met websearch kost zestig tot negentig seconden. Twintig stukken in
 * één run halen die limiet dus nooit; de functie wordt afgekapt en je verliest
 * het werk. Daarom: de cron gaat elk half uur af en schrijft er per run een
 * paar, binnen een tijdbudget dat ruim onder de limiet blijft. Bij een venster
 * van 07:00 tot 19:00 zijn dat vierentwintig runs per dag — genoeg capaciteit
 * voor twintig stukken met marge voor mislukkingen.
 *
 * WAT ER PER RUN GEBEURT
 * 1. Tijdvenster controleren, in Nederlandse tijd. Buiten het venster: niets.
 * 2. Per klant met autopilot aan: hoeveel is er vandaag al gemaakt?
 * 3. De klant kiezen die vandaag het verst achterloopt op zijn plafond.
 * 4. Is de backlog leeg of te klein, dan eerst onderwerpen plannen.
 * 5. Het oudste geplande item uitwerken tot concept.
 * 6. Doorgaan tot het tijdbudget of het maximum per run bereikt is.
 * 7. Kosten en een logregel wegschrijven in een eigen Supabase-rij.
 *
 * De ankerregel blijft gelden. Een concept dat zonder bronnen terugkomt wordt
 * niet opgeslagen; het geplande item blijft staan zodat het opnieuw geprobeerd
 * kan worden, en de weigering komt in het logboek.
 *
 * AANROEPEN
 *   GET  met  Authorization: Bearer <CRON_SECRET>   → draait (zo doet Vercel Cron het)
 *   GET  met  x-access-key                          → alleen status en logboek
 *   GET  met  x-access-key en ?run=1                → draait, handmatig
 *   POST met  x-access-key                          → draait, handmatig
 *
 * Environment variables:
 *   ANTHROPIC_API_KEY, ACCESS_KEY, SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY
 *   CRON_SECRET        aanbevolen: zonder deze waarde weigert de cron-route
 *                      een aanroep zonder toegangscode
 *   CRON_MAX_PER_RUN   optioneel, standaard 2
 *   CRON_TIJDBUDGET_MS optioneel, standaard 210000 (3,5 minuut)
 */

const E = require("./_engine");
const S = require("./_store");

const MAX_PER_RUN = intOf(process.env.CRON_MAX_PER_RUN, 2, 1, 6);

/* Twee Vercel-projecten delen dezelfde vercel.json en dus dezelfde cron-regel.
   Zonder deze schakelaar zouden beide projecten voor dezelfde klant schrijven
   en betaal je alles dubbel. Zet CRON_ENABLED=0 in de omgeving waar de
   autopilot niet hoort te draaien. ENKELE_KLANT begrenst daarnaast voor welke
   klant deze omgeving mag werken. */
const CRON_AAN = String(process.env.CRON_ENABLED || "1").trim() !== "0" &&
                 String(process.env.CRON_ENABLED || "1").trim().toLowerCase() !== "false";
const SCOPE = String(process.env.ENKELE_KLANT || "").trim();
const TIJDBUDGET = intOf(process.env.CRON_TIJDBUDGET_MS, 210000, 30000, 280000);
const LOG_MAX = 200;

/* Standaardinstellingen per klant. De autopilot staat expres UIT: hij begint
   pas te draaien als iemand hem in het dashboard aanzet. */
const STANDAARD = {
  autopilot: false,
  dagplafond: 20,
  vensterVan: 7,
  vensterTot: 19,
  planVoorraad: 10,
  types: ["kennisbank", "kennisbank", "kennisbank", "insight", "merk"],
};

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");

  const cronSecret = String(process.env.CRON_SECRET || "").trim();
  const auth = String(req.headers.authorization || "").trim();
  const viaCron = !!cronSecret && auth === `Bearer ${cronSecret}`;
  const viaMens = !!process.env.ACCESS_KEY &&
    String(req.headers["x-access-key"] || "").trim() === String(process.env.ACCESS_KEY).trim();

  if (!viaCron && !viaMens) {
    return res.status(401).json({ error: "Geen geldige cron-sleutel of toegangscode" });
  }

  const wilDraaien = viaCron || req.method === "POST" || String((req.query || {}).run || "") === "1";

  try {
    if (!wilDraaien) {
      const cron = await S.leesState(S.CRON_ROW);
      return res.status(200).json({
        status: "gereed",
        laatsteRun: cron.laatsteRun || null,
        vandaag: (cron.usage || {})[S.datumAmsterdam()] || null,
        log: (cron.log || []).slice(0, 40),
        instellingen: {
          maxPerRun: MAX_PER_RUN, tijdbudgetMs: TIJDBUDGET,
          cronSecretGezet: !!cronSecret, autopilotAan: CRON_AAN,
          klantScope: SCOPE || null,
        },
      });
    }
    const uitkomst = await draai(viaCron ? "cron" : "handmatig");
    return res.status(200).json(uitkomst);
  } catch (err) {
    // Ook een mislukte run loggen; anders zie je in het dashboard niets gebeuren.
    try { await logRun({ start: new Date().toISOString(), fout: err.message || String(err), geschreven: 0, gepland: 0 }); }
    catch (e) { /* logboek is bijzaak */ }
    return res.status(err.status || 500).json({ error: err.message || "Onbekende serverfout" });
  }
};

/* ================================================================ DE RUN ==== */

async function draai(bron) {
  const t0 = Date.now();
  const nu = new Date();
  const uur = S.uurAmsterdam(nu);
  const dagStart = S.dagStartAmsterdam(nu);
  const datum = S.datumAmsterdam(nu);

  if (!CRON_AAN) {
    const run = { start: nieuwISO(nu), bron, duurMs: Date.now() - t0, geschreven: 0, gepland: 0, uur,
      regels: ["autopilot staat uit in deze omgeving (CRON_ENABLED=0)"] };
    return { ok: true, ...run, note: "Deze omgeving draait de autopilot niet." };
  }

  const state = await S.leesState();
  const alleClients = Array.isArray(state.clients) ? state.clients : [];
  const clients = SCOPE ? alleClients.filter((c) => c && c.id === SCOPE) : alleClients;
  const settings = state.settings && typeof state.settings === "object" ? state.settings : {};

  const regels = [];
  const usages = [];
  let geschreven = 0, geplandTotaal = 0;

  /* --- wie komt in aanmerking? --- */
  const kandidaten = [];
  for (const c of clients) {
    const s = { ...STANDAARD, ...(settings[c.id] || {}) };
    if (!s.autopilot) { regels.push(`${c.name}: autopilot uit`); continue; }
    if (uur < s.vensterVan || uur >= s.vensterTot) {
      regels.push(`${c.name}: buiten venster (${s.vensterVan}:00-${s.vensterTot}:00, nu ${uur}:00)`);
      continue;
    }
    const gemaakt = await S.aantalVandaag(c.id, dagStart);
    if (gemaakt >= s.dagplafond) {
      regels.push(`${c.name}: dagplafond bereikt (${gemaakt}/${s.dagplafond})`);
      continue;
    }
    kandidaten.push({ client: c, s, gemaakt, ruimte: s.dagplafond - gemaakt });
  }

  if (!kandidaten.length) {
    const run = { start: nieuwISO(nu), bron, duurMs: Date.now() - t0, geschreven: 0, gepland: 0, uur, regels };
    await logRun(run);
    return { ok: true, ...run, note: "Niets te doen deze run." };
  }

  // Wie loopt het verst achter op zijn plafond gaat voor.
  kandidaten.sort((a, b) => b.ruimte - a.ruimte);

  /* --- werken tot het tijdbudget of het maximum bereikt is --- */
  let planCallsGedaan = 0;

  for (const k of kandidaten) {
    if (geschreven >= MAX_PER_RUN) break;
    if (Date.now() - t0 > TIJDBUDGET) { regels.push("tijdbudget bereikt"); break; }

    const client = E.cleanClient(k.client);
    let backlog = await S.lijst({ clientId: k.client.id, status: "gepland", oudsteEerst: true, limit: 50 });

    /* Backlog aanvullen — maar niet elke run. De voorraad wordt bijgevuld zodra
       hij onder de HELFT van de gewenste voorraad zakt. Zou hij bijvullen bij
       elke run waarin de voorraad niet vol is, dan volgt er na elke twee
       geschreven stukken weer een planningscall en betaal je die onnodig vaak. */
    const voorraad = k.s.planVoorraad || STANDAARD.planVoorraad;
    const bijvuldrempel = Math.max(2, Math.ceil(voorraad / 2));
    const teKlein = backlog.length < bijvuldrempel;
    if (teKlein && planCallsGedaan === 0) {
      try {
        const alBekend = await titelsVanKlant(k.client.id);
        const hoeveel = Math.min(10, Math.max(3, voorraad - backlog.length));
        const { briefings, usage } = await E.maakBriefings(client, {
          aantal: hoeveel,
          types: k.s.types,
          signalen: gecureerdeSignalen(state, k.client.id),
          bestaandeTitels: alBekend,
        });
        usages.push(usage);
        for (const brief of briefings) {
          await S.bewaarItem({
            id: nieuwId(),
            clientId: k.client.id,
            status: "gepland",
            type: brief.type,
            titel: brief.zoekvraag || brief.onderwerp,
            brief,
            geplandOp: nieuwISO(),
            geplandDoor: "autopilot",
          });
        }
        geplandTotaal += briefings.length;
        regels.push(`${k.client.name}: ${briefings.length} onderwerpen gepland`);
        backlog = await S.lijst({ clientId: k.client.id, status: "gepland", oudsteEerst: true, limit: 50 });
      } catch (err) {
        usages.push(err.usage);
        regels.push(`${k.client.name}: plannen mislukt — ${kort(err.message)}`);
      }
      planCallsGedaan++;
    }

    if (!backlog.length) {
      regels.push(`${k.client.name}: backlog leeg, niets te schrijven`);
      continue;
    }

    /* --- schrijven ---
       Belangrijk: we begrenzen niet alleen het aantal GESLAAGDE stukken maar
       ook het aantal POGINGEN. Zonder die tweede rem zou één systemische fout
       (model levert structureel geen bronnen op) in één run de hele backlog
       aflopen en evenveel API-calls kosten als een geslaagde dag. */
    let ruimte = k.ruimte;
    let pogingenDezeRun = 0;
    const maxPogingen = MAX_PER_RUN + 1;
    for (const item of backlog) {
      if (geschreven >= MAX_PER_RUN || ruimte <= 0) break;
      if (pogingenDezeRun >= maxPogingen) { regels.push(`${k.client.name}: pogingenlimiet voor deze run bereikt`); break; }
      if (Date.now() - t0 > TIJDBUDGET) { regels.push("tijdbudget bereikt"); break; }
      pogingenDezeRun++;

      try {
        const { concept, usage } = await E.maakConcept(client, item.brief, item.eigenData);
        usages.push(usage);
        await S.bewaarItem({
          ...concept,
          id: item.id,                 // dezelfde rij bijwerken: geen dubbel item
          clientId: k.client.id,
          status: "concept",
          geschrevenDoor: "autopilot",
          geschrevenOp: nieuwISO(),
        });
        geschreven++; ruimte--;
        regels.push(`${k.client.name}: geschreven — ${kort(concept.titel, 70)}`);
      } catch (err) {
        usages.push(err.usage);
        const isAnker = err.status === 422;
        /* Bij een ankerweigering laten we het geplande item staan, maar we
           houden bij hoe vaak het faalde. Drie keer mislukt is een onderwerp
           dat niet te onderbouwen is; die zetten we op afgewezen zodat de
           backlog niet vastloopt op één slecht onderwerp. */
        const pogingen = (item.pogingen || 0) + 1;
        if (isAnker && pogingen >= 3) {
          await S.pasAan(item.id, {
            status: "afgewezen",
            data: { ...item, pogingen, afwijsreden: err.message, afgewezenDoor: "autopilot" },
          });
          regels.push(`${k.client.name}: onderwerp afgevoerd na 3 pogingen — ${kort(item.titel, 50)}`);
        } else {
          await S.pasAan(item.id, { data: { ...item, pogingen, laatsteFout: err.message } });
          regels.push(`${k.client.name}: ${isAnker ? "ankerregel greep in" : "fout"} — ${kort(err.message)}`);
        }
      }
    }
  }

  const kosten = E.kosten(usages.filter(Boolean));
  const run = {
    start: nieuwISO(nu),
    bron,
    duurMs: Date.now() - t0,
    uur,
    geschreven,
    gepland: geplandTotaal,
    kosten,
    regels,
  };
  await logRun(run, datum, kosten);
  return { ok: true, ...run };
}

/* ============================================================ BOEKHOUDING == */

async function logRun(run, datum, kosten) {
  const cron = await S.leesState(S.CRON_ROW);
  if (!cron.log) cron.log = [];
  if (!cron.usage) cron.usage = {};

  cron.log.unshift(run);
  cron.log = cron.log.slice(0, LOG_MAX);
  cron.laatsteRun = run;

  const d = datum || S.datumAmsterdam();
  if (!cron.usage[d]) cron.usage[d] = { runs: 0, geschreven: 0, gepland: 0, usd: 0, websearches: 0 };
  cron.usage[d].runs += 1;
  cron.usage[d].geschreven += run.geschreven || 0;
  cron.usage[d].gepland += run.gepland || 0;
  if (kosten) {
    cron.usage[d].usd += Number(kosten.geschatBedrag || 0);
    cron.usage[d].websearches += Number(kosten.websearches || 0);
  }
  // 90 dagen kostenhistorie is genoeg en houdt de rij klein
  const dagen = Object.keys(cron.usage).sort().reverse().slice(0, 90);
  const nieuw = {};
  dagen.forEach((k) => { nieuw[k] = cron.usage[k]; });
  cron.usage = nieuw;

  await S.schrijfState(cron, S.CRON_ROW);
}

/* ================================================================== HULP === */

/* Alle titels die deze klant al heeft, in welke status ook. Gaat mee naar de
   planner zodat hij geen varianten op bestaande stukken bedenkt — de
   belangrijkste rem op duplicaten bij hoog volume. */
async function titelsVanKlant(clientId) {
  const alles = await S.lijst({ clientId, slim: true, limit: 400 });
  return alles.map((d) => d.titel).filter(Boolean).slice(0, 150);
}

/* Alleen wat een mens in de radar heeft bewaard gaat als aanleiding mee. Zo
   blijft curatie de poort naar publicatie, ook als de machine zelf draait. */
function gecureerdeSignalen(state, clientId) {
  const out = [];
  const cur = state.curation || {};
  const byDate = (state.insights || {})[clientId] || {};
  Object.keys(byDate).sort().reverse().slice(0, 5).forEach((date) => {
    const rep = byDate[date] || {};
    [["nieuws", rep.nieuws], ["markt", rep.markt], ["inhakers", rep.inhakers], ["concurrentie", rep.concurrentie]]
      .forEach(([cat, arr]) => {
        (arr || []).forEach((it) => {
          if (cur[`${clientId}|${date}|${cat}|${it.titel || ""}`] !== "saved") return;
          out.push({ titel: it.titel, samenvatting: it.samenvatting, bron: it.bron, url: it.url, invalshoek: it.invalshoek });
        });
      });
  });
  return out.slice(0, 10);
}

function nieuwId() {
  return "d" + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
}
function nieuwISO(d) { return (d || new Date()).toISOString(); }
function kort(s, n) { return String(s || "").slice(0, n || 120); }
function intOf(v, fallback, min, max) {
  const n = parseInt(v, 10);
  if (isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}
