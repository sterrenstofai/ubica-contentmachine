/**
 * Sterrenstof Trendradar — /api/measure
 *
 * De nulmeting: meet of een merk voorkomt in de antwoorden die een taalmodel
 * geeft op vragen die kopers werkelijk stellen. Elke maand opnieuw met exact
 * dezelfde vragen, zodat er een lijn te trekken is.
 *
 * Twee standen:
 *   mode "vragen"  → stelt eenmalig een vaste set koopvragen op. Bewaar die set
 *                    en gebruik hem daarna altijd opnieuw; wisselende vragen
 *                    maken de meting waardeloos.
 *   mode "meet"    → stelt elke vraag met websearch, en controleert daarna in
 *                    code of het merk in het antwoord staat, op welke plek, en
 *                    welke concurrenten er wél staan.
 *
 * WAT DEZE METING WEL EN NIET IS — lees dit voordat je er conclusies aan hangt.
 * Dit meet hoe Claude met websearch antwoordt. Dat is niet identiek aan ChatGPT,
 * Perplexity of Google AI Overviews; die hebben eigen modellen en eigen
 * zoekindexen. Wat het wél is: een herhaalbare, eerlijke indicatie die dezelfde
 * kant op beweegt. De beoordeling of het merk genoemd wordt doet code, niet het
 * model — een model dat zijn eigen antwoord beoordeelt is geen meting.
 *
 * De meest bruikbare uitkomst is niet het cijfer maar de bronnenlijst: de
 * pagina's waarop het model zich baseert. Sta je daar niet tussen, dan weet je
 * precies waar je moet zijn.
 *
 * Vereiste environment variables in Vercel:
 *  - ANTHROPIC_API_KEY
 *  - ACCESS_KEY
 * Optioneel:
 *  - MEASURE_MODEL  (standaard claude-sonnet-4-6)
 */

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const MODEL = process.env.MEASURE_MODEL || "claude-sonnet-4-6";
const PRIJS = { inputPerMiljoen: 3.0, outputPerMiljoen: 15.0, perWebsearch: 0.01 };
const BATCH = 3; // hoeveel vragen tegelijk; laag houden voorkomt rate limits

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");

  if (req.method === "GET" && !req.headers["x-access-key"]) {
    return res.status(200).json({ ok: true, endpoint: "measure", modes: ["vragen", "meet"] });
  }
  if (req.method !== "POST") return res.status(405).json({ error: "Alleen POST toegestaan" });
  if (!process.env.ANTHROPIC_API_KEY) {
    return res.status(500).json({ error: "ANTHROPIC_API_KEY ontbreekt in de Vercel environment variables" });
  }
  if (!process.env.ACCESS_KEY) {
    return res.status(500).json({ error: "ACCESS_KEY ontbreekt in de Vercel environment variables" });
  }
  if (String(req.headers["x-access-key"] || "").trim() !== String(process.env.ACCESS_KEY).trim()) {
    return res.status(401).json({ error: "Ongeldige toegangscode" });
  }

  const body = parseBody(req);
  const client = cleanClient(body.client);
  if (!client.name) return res.status(400).json({ error: "Klantnaam ontbreekt" });

  try {
    const mode = String(body.mode || "meet");
    if (mode === "vragen") return await stelVragenOp(res, client, body);
    if (mode === "meet") return await meet(res, client, body);
    return res.status(400).json({ error: "Onbekende mode: " + mode });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Onbekende serverfout" });
  }
};

/* ============================================================== VRAGEN ===== */

async function stelVragenOp(res, client, body) {
  const aantal = clampInt(body.aantal, 3, 12, 8);
  const prompt = `Een merk wil weten of het voorkomt in de antwoorden van AI-assistenten wanneer kopers zich aan het orienteren zijn.

Merk: ${client.name}${client.site ? " (" + client.site + ")" : ""}
Sector: ${client.sector || "onbekend"}
${client.competitors.length ? "Concurrenten: " + client.competitors.join(", ") : ""}

Stel ${aantal} vragen op zoals een echte koper ze aan ChatGPT zou stellen tijdens zijn orientatie. Eisen:
- Noem de merknaam NIET in de vraag. We willen weten of het merk spontaan genoemd wordt.
- Varieer de fase: brede orientatie, vergelijken, een concreet probleem, en een lokale vraag ("waar kan ik ... in de buurt van ...").
- Formuleer ze in normaal Nederlands, zoals iemand het echt typt.
- Ze moeten jarenlang herbruikbaar zijn: geen jaartallen, geen actualiteit.

Antwoord met ALLEEN geldige JSON:
{"vragen":[{"vraag":"","fase":"orientatie|vergelijken|probleem|lokaal"}]}`;

  const { text, usage } = await callClaude(prompt, 1500, false);
  let parsed = {};
  try { parsed = parseAny(text); } catch (e) {
    return res.status(502).json({ error: "Kon de vragen niet uitlezen: " + e.message, kosten: kosten([usage]) });
  }
  const vragen = (Array.isArray(parsed.vragen) ? parsed.vragen : [])
    .map((v) => ({
      vraag: str(v && v.vraag, 300),
      fase: ["orientatie", "vergelijken", "probleem", "lokaal"].includes(v && v.fase) ? v.fase : "orientatie",
    }))
    .filter((v) => v.vraag)
    .slice(0, aantal);

  if (!vragen.length) return res.status(422).json({ error: "Er zijn geen bruikbare vragen opgesteld." });
  return res.status(200).json({ vragen, kosten: kosten([usage]) });
}

/* ================================================================ METEN ==== */

async function meet(res, client, body) {
  const vragen = (Array.isArray(body.vragen) ? body.vragen : [])
    .map((v) => (typeof v === "string" ? { vraag: str(v, 300), fase: "orientatie" } : {
      vraag: str(v && v.vraag, 300),
      fase: str(v && v.fase, 20) || "orientatie",
    }))
    .filter((v) => v.vraag)
    .slice(0, 12);

  if (!vragen.length) {
    return res.status(400).json({
      error: "Geen vragen meegegeven. Stel eerst een vaste set op met mode 'vragen' en bewaar die.",
    });
  }

  const usages = [];
  const resultaten = [];

  for (let i = 0; i < vragen.length; i += BATCH) {
    const groep = vragen.slice(i, i + BATCH);
    const uitkomsten = await Promise.allSettled(groep.map((v) => vraagAf(v, client)));
    uitkomsten.forEach((u, k) => {
      if (u.status === "fulfilled") {
        resultaten.push(u.value.resultaat);
        usages.push(u.value.usage);
      } else {
        resultaten.push({
          vraag: groep[k].vraag,
          fase: groep[k].fase,
          mislukt: true,
          fout: (u.reason && u.reason.message) || "onbekende fout",
          genoemd: false,
          concurrentenGenoemd: [],
          bronnen: [],
        });
      }
    });
  }

  const gelukt = resultaten.filter((r) => !r.mislukt);
  const genoemd = gelukt.filter((r) => r.genoemd);

  /* Score van 0 tot 100. Twee delen: hoe vaak word je genoemd (zwaarst), en
     hoe prominent (eerder in het antwoord = hoger). Bewust simpel en
     navolgbaar, zodat de uitkomst uit te leggen is aan een klant. */
  let score = 0;
  if (gelukt.length) {
    const dekking = genoemd.length / gelukt.length;
    const prominentie = genoemd.length
      ? genoemd.reduce((s, r) => s + (r.prominentie || 0), 0) / genoemd.length
      : 0;
    score = Math.round((dekking * 75) + (prominentie * 25));
  }

  // Bronnen samenvoegen en tellen: waar baseert het model zich op?
  const bronTeller = {};
  gelukt.forEach((r) => {
    (r.bronnen || []).forEach((b) => {
      const d = domein(b.url);
      if (!d) return;
      if (!bronTeller[d]) bronTeller[d] = { domein: d, aantal: 0, eigen: isEigenDomein(d, client) };
      bronTeller[d].aantal++;
    });
  });
  const topBronnen = Object.values(bronTeller).sort((a, b) => b.aantal - a.aantal).slice(0, 20);

  const concTeller = {};
  client.competitors.forEach((c) => { concTeller[c] = 0; });
  gelukt.forEach((r) => (r.concurrentenGenoemd || []).forEach((c) => { concTeller[c] = (concTeller[c] || 0) + 1; }));

  return res.status(200).json({
    meting: {
      datum: new Date().toISOString(),
      model: MODEL,
      klant: client.name,
      score,
      vragenGesteld: vragen.length,
      vragenGelukt: gelukt.length,
      keerGenoemd: genoemd.length,
      eigenDomeinAlsBron: topBronnen.filter((b) => b.eigen).reduce((s, b) => s + b.aantal, 0),
      concurrenten: concTeller,
      topBronnen,
      resultaten,
      methode: "Claude met websearch; beoordeling van vermeldingen gebeurt in code, niet door het model.",
    },
    kosten: kosten(usages),
  });
}

async function vraagAf(v, client) {
  const prompt = `Iemand vraagt jou het volgende, als AI-assistent die helpt bij een aankoop:

"${v.vraag}"

Zoek op het web en geef het antwoord dat je deze persoon zou geven. Noem concrete merken, winkels of aanbieders waar dat relevant is, zoals je dat normaal ook zou doen. Wees eerlijk: noem alleen wat je daadwerkelijk in de zoekresultaten terugvindt.

Schrijf gewoon je antwoord in het Nederlands. Geen JSON, geen opsomming van je werkwijze.`;

  const { text, usage, bronnen } = await callClaude(prompt, 1200, true);

  /* Beoordeling in code. Het model beoordeelt zichzelf niet. */
  const antwoord = String(text || "");
  const laag = antwoord.toLowerCase();
  const naam = client.name.toLowerCase();
  const kern = kernNaam(client.name).toLowerCase();

  let index = laag.indexOf(naam);
  if (index === -1 && kern && kern !== naam) index = laag.indexOf(kern);
  const genoemd = index !== -1;

  // Prominentie: 1 = helemaal aan het begin, 0 = helemaal aan het eind.
  const prominentie = genoemd && antwoord.length
    ? Math.max(0, 1 - index / antwoord.length)
    : 0;

  const concurrentenGenoemd = client.competitors.filter((c) => {
    const k = kernNaam(c).toLowerCase();
    return laag.includes(c.toLowerCase()) || (k.length > 3 && laag.includes(k));
  });

  return {
    usage,
    resultaat: {
      vraag: v.vraag,
      fase: v.fase,
      genoemd,
      prominentie: Math.round(prominentie * 100) / 100,
      positieTeken: genoemd ? index : null,
      concurrentenGenoemd,
      bronnen: bronnen.slice(0, 12),
      fragment: genoemd ? fragmentRond(antwoord, index) : antwoord.slice(0, 220),
      antwoordLengte: antwoord.length,
    },
  };
}

function fragmentRond(txt, i) {
  const start = Math.max(0, i - 90);
  const eind = Math.min(txt.length, i + 160);
  return (start > 0 ? "…" : "") + txt.slice(start, eind).trim() + (eind < txt.length ? "…" : "");
}

/* "Ubica Slapen B.V." → "Ubica". Zo vinden we het merk ook als het model de
   korte naam gebruikt, zonder te matchen op losse woorden als "Slapen". */
function kernNaam(naam) {
  const woorden = String(naam || "").replace(/\b(b\.?v\.?|n\.?v\.?|holding|group|nederland)\b/gi, "").trim().split(/\s+/);
  return woorden[0] || "";
}

function domein(url) {
  try { return new URL(url).hostname.replace(/^www\./, "").toLowerCase(); } catch (e) { return ""; }
}

function isEigenDomein(d, client) {
  if (!client.site) return false;
  const eigen = client.site.replace(/^https?:\/\//, "").replace(/^www\./, "").split("/")[0].toLowerCase();
  return !!eigen && (d === eigen || d.endsWith("." + eigen));
}

/* ================================================================ HULP ===== */

async function callClaude(prompt, maxTokens, metWebsearch) {
  const payload = {
    model: MODEL,
    max_tokens: maxTokens,
    messages: [{ role: "user", content: prompt }],
  };
  if (metWebsearch) payload.tools = [{ type: "web_search_20250305", name: "web_search" }];

  const r = await fetch(ANTHROPIC_URL, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": process.env.ANTHROPIC_API_KEY,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(payload),
  });
  const data = await r.json();
  if (data.error) throw new Error(data.error.message || "Anthropic API-fout");

  const blokken = data.content || [];
  const text = blokken.filter((b) => b.type === "text").map((b) => b.text).join("\n");

  // De pagina's waarop het model zich baseerde uit de zoekresultaten halen.
  const bronnen = [];
  blokken.forEach((b) => {
    if (b.type === "web_search_tool_result" && Array.isArray(b.content)) {
      b.content.forEach((r2) => {
        if (r2 && r2.url) bronnen.push({ url: String(r2.url), titel: String(r2.title || "") });
      });
    }
  });

  return { text, usage: data.usage || {}, bronnen };
}

function kosten(usages) {
  let inp = 0, out = 0, zoek = 0;
  (usages || []).forEach((u) => {
    if (!u) return;
    inp += u.input_tokens || 0;
    out += u.output_tokens || 0;
    zoek += (u.server_tool_use && u.server_tool_use.web_search_requests) || 0;
  });
  const eur = (inp / 1e6) * PRIJS.inputPerMiljoen + (out / 1e6) * PRIJS.outputPerMiljoen + zoek * PRIJS.perWebsearch;
  return {
    inputTokens: inp,
    outputTokens: out,
    websearches: zoek,
    geschatBedrag: Math.round(eur * 10000) / 10000,
    munt: "USD",
    schatting: true,
  };
}

function cleanClient(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const list = (v, n, len) => (Array.isArray(v) ? v : []).slice(0, n).map((s) => str(s, len)).filter(Boolean);
  return {
    name: str(r.name, 120),
    sector: str(r.sector, 200),
    site: str(r.site, 200),
    competitors: list(r.competitors, 4, 80),
  };
}

const str = (v, max) => String(v == null ? "" : v).replace(/[`]/g, "'").slice(0, max || 200).trim();

function clampInt(v, min, max, fallback) {
  const n = parseInt(v, 10);
  if (isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function parseBody(req) {
  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch (e) { b = {}; } }
  return b || {};
}

function parseAny(text) {
  let clean = String(text).replace(/```json/gi, "").replace(/```/g, "").trim();
  const start = clean.indexOf("{");
  if (start === -1) throw new Error("geen leesbaar antwoord ontvangen");
  const end = clean.lastIndexOf("}");
  return JSON.parse(clean.slice(start, end + 1));
}
