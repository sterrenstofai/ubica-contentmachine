/**
 * Sterrenstof Trendradar — api/_engine.js
 *
 * De contentmotor als losse module, zodat het endpoint (/api/content) en de
 * autonome worker (/api/cron) exact dezelfde code gebruiken. Bestandsnamen die
 * met een underscore beginnen worden door Vercel niet als route behandeld.
 *
 * DE ANKERREGEL zit hier, niet in de HTTP-laag. Een concept kan niet bestaan
 * zonder verifieerbaar anker: een gecureerd radarsignaal met bron, een
 * aantoonbare zoekvraag, feitelijke data die is aangeleverd, of vakkennis die
 * in het klantprofiel staat. Levert het model geen bron op waar dat wel nodig
 * is, dan gooit deze module een AnkerFout en is er geen concept. Bedoeld
 * gedrag: ongefundeerd volume raakt Google's beleid rond scaled content abuse
 * en maakt een merk in AI-antwoorden juist onbetrouwbaar.
 */

const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";
const MODEL = process.env.CONTENT_MODEL || "claude-sonnet-4-6";

/* Tarieven voor de kostenteller. Schattingen — pas ze aan als Anthropic's
   prijzen wijzigen; ze staan hier zodat het dashboard een echt bedrag toont
   in plaats van een gevoel. */
const PRIJS = {
  inputPerMiljoen: 3.0,
  outputPerMiljoen: 15.0,
  perWebsearch: 0.01,
};

const TYPES = {
  kennisbank: {
    label: "Kennisbank",
    doel: "een vraag die mensen echt stellen zo compleet beantwoorden dat dit hét antwoord is",
    woorden: "700 tot 1100",
  },
  dealer: {
    label: "Verkooppunt",
    doel: "een specifiek verkooppunt vindbaar maken voor mensen die in die regio zoeken",
    woorden: "300 tot 500",
  },
  merk: {
    label: "Merk",
    doel: "vastleggen wie dit merk is, in feiten die een taalmodel kan overnemen",
    woorden: "500 tot 800",
  },
  insight: {
    label: "Inhaker",
    doel: "aansluiten op een actuele aanleiding, met een eigen invalshoek",
    woorden: "400 tot 700",
  },
};

const TYPE_UITLEG = `Wat de soorten betekenen:
- kennisbank: beantwoordt een concrete vraag. Dit is de werkpaardsoort, hier gaat het volume in. Blijft jaren relevant.
- merk: legt vast wie dit merk is in overneembare feiten. Weinig van nodig, maar onmisbaar: zonder dit kan een taalmodel niets over het merk zeggen.
- dealer: één verkooppunt of locatie, voor lokale zoekvragen. Alleen zinvol met echte data.
- insight: haakt aan op een actuele aanleiding. Kortstondig waardevol, minder duurzaam.`;

/* Fout met een HTTP-status erbij, zodat zowel het endpoint als de cron
   onderscheid kan maken tussen "de ankerregel greep in" (422, normaal) en
   een echte storing (500). */
class MotorFout extends Error {
  constructor(message, status) {
    super(message);
    this.name = "MotorFout";
    this.status = status || 500;
  }
}

/* ============================================================ BRIEFINGS ==== */

async function maakBriefings(client, opts) {
  const o = opts || {};
  const aantal = clampInt(o.aantal, 1, 30, 5);
  const gewensteTypes = Array.isArray(o.types) && o.types.length
    ? o.types.filter((t) => TYPES[t])
    : ["kennisbank", "kennisbank", "insight", "merk"];

  const signalen = (Array.isArray(o.signalen) ? o.signalen : []).slice(0, 10).map((s) => ({
    titel: str(s.titel, 200),
    samenvatting: str(s.samenvatting, 300),
    bron: str(s.bron, 120),
    url: str(s.url, 400),
    invalshoek: str(s.invalshoek, 300),
  })).filter((s) => s.titel);

  const eerder = (Array.isArray(o.bestaandeTitels) ? o.bestaandeTitels : [])
    .slice(0, 150).map((t) => str(t, 160)).filter(Boolean);

  const prompt = `${clientBlok(client)}

OPDRACHT
Stel ${aantal} contentbriefings op voor dit merk. Elke briefing wordt straks één publicatie op de eigen website. Het doel is vindbaarheid in Google én in de antwoorden van taalmodellen zoals ChatGPT en Perplexity.

Verdeel over deze soorten: ${gewensteTypes.join(", ")}.
${TYPE_UITLEG}

${signalen.length ? `GECUREERDE SIGNALEN uit de Trendradar — gebruik deze waar ze zich lenen voor een inhaker:
${signalen.map((s, i) => `${i + 1}. ${s.titel}${s.bron ? " — " + s.bron : ""}${s.url ? " (" + s.url + ")" : ""}${s.invalshoek ? "\n   invalshoek: " + s.invalshoek : ""}`).join("\n")}` : "Er zijn geen gecureerde signalen meegegeven; werk voor inhakers alleen met wat je zelf in websearch vindt."}

${eerder.length ? `AL GEPUBLICEERD, IN DE WACHTRIJ OF AL GEPLAND — kies hier géén variant op, verzin echt nieuwe onderwerpen:
${eerder.map((t) => "- " + t).join("\n")}` : ""}

WERKWIJZE
1. Doe websearches. Zoek voor de kennisbank-briefings naar vragen die mensen in deze markt daadwerkelijk stellen: kijk in forums, in "mensen vragen ook"-achtige resultaten, in vergelijkingsartikelen en in de vragen die concurrenten al beantwoorden.
2. Kies onderwerpen waar dit merk iets te zeggen heeft dat anderen niet hebben. Een onderwerp waarover al twintig identieke artikelen bestaan is alleen goed als dit merk er een eigen invalshoek, eigen data of eigen vakkennis aan toevoegt — schrijf die invalshoek dan op.
3. Geef per briefing een anker. Het anker is de reden dat dit stuk mag bestaan:
   - kind "zoekvraag": mensen zoeken hier echt op. Geef minstens één URL waaruit dat blijkt.
   - kind "signaal": een van de gecureerde signalen hierboven. Neem bron en URL over.
   - kind "expertise": specifieke vakkennis van dit merk. Beschrijf welke.
   - kind "eigen-data": feitelijke data van het merk zelf (winkels, producten, geschiedenis).
4. Verzin NOOIT een bron of URL. Kun je een onderwerp niet onderbouwen, laat het weg en lever minder briefings.

Antwoord met ALLEEN geldige JSON, geen andere tekst:
{"briefings":[{
  "type":"kennisbank|dealer|merk|insight",
  "onderwerp":"waar het stuk over gaat, één regel",
  "zoekvraag":"de vraag zoals een mens die intypt of stelt",
  "invalshoek":"wat dit merk hier eigen aan toevoegt, max 25 woorden",
  "zoekintentie":"informatief|vergelijkend|commercieel|lokaal",
  "anker":{"kind":"zoekvraag|signaal|expertise|eigen-data","label":"","bron":"","url":""},
  "prioriteit":"hoog|middel|laag"
}]}`;

  const { text, usage } = await callClaude(prompt, Math.min(8000, 1200 + aantal * 260), true);
  let parsed;
  try { parsed = parseAny(text); }
  catch (e) { throw new MotorFout("Kon de briefings niet uitlezen: " + e.message, 502); }

  const briefings = (Array.isArray(parsed.briefings) ? parsed.briefings : [])
    .map(schoonBriefing)
    .filter(Boolean)
    .slice(0, aantal);

  if (!briefings.length) {
    throw new MotorFout("Geen enkele briefing kon worden onderbouwd. Er is niets aangemaakt.", 422);
  }
  return { briefings, usage };
}

function schoonBriefing(b) {
  if (!b || typeof b !== "object") return null;
  const type = TYPES[b.type] ? b.type : "kennisbank";
  const onderwerp = str(b.onderwerp, 220);
  if (!onderwerp) return null;
  const a = b.anker && typeof b.anker === "object" ? b.anker : {};
  const kind = ["zoekvraag", "signaal", "expertise", "eigen-data"].includes(a.kind) ? a.kind : "";
  if (!kind) return null;
  const anker = { kind, label: str(a.label, 220), bron: str(a.bron, 140), url: str(a.url, 500) };
  // Een zoekvraag- of signaal-anker zonder bewijs is geen anker.
  if ((kind === "zoekvraag" || kind === "signaal") && !anker.url && !anker.bron) return null;
  if (!anker.label) anker.label = onderwerp;
  return {
    type,
    onderwerp,
    zoekvraag: str(b.zoekvraag, 220),
    invalshoek: str(b.invalshoek, 300),
    zoekintentie: ["informatief", "vergelijkend", "commercieel", "lokaal"].includes(b.zoekintentie) ? b.zoekintentie : "informatief",
    anker,
    prioriteit: ["hoog", "middel", "laag"].includes(b.prioriteit) ? b.prioriteit : "middel",
  };
}

/* =============================================================== CONCEPT ==== */

async function maakConcept(client, briefRaw, eigenDataRaw) {
  const brief = schoonBriefing(briefRaw);
  if (!brief) {
    throw new MotorFout("Geen geldige briefing met anker. Zonder anker wordt er geen concept gemaakt.", 400);
  }
  const t = TYPES[brief.type];
  /* Een 'eigen-data'-anker betekent: dit stuk rust op feiten van het merk zelf.
     Die feiten staan in het merkprofiel, in 'Eigen vakkennis en bijzonderheden'.
     Wordt er niets expliciet meegegeven, dan is dat veld de bron — anders zou
     de planner onderwerpen kunnen aandragen die niemand ooit kan schrijven,
     ook de autopilot niet, want die heeft geen invulveld. */
  const eigenData = str(eigenDataRaw, 4000) || str(client && client.expertise, 4000);

  if (brief.anker.kind === "eigen-data" && !eigenData) {
    throw new MotorFout(
      "Dit onderwerp rust op eigen gegevens van het merk, maar het veld 'Eigen vakkennis en bijzonderheden' in het merkprofiel is leeg. Vul dat veld en probeer opnieuw, of verwijder dit onderwerp.",
      400
    );
  }

  const prompt = `${clientBlok(client)}

OPDRACHT — schrijf één publicatieklaar stuk voor de eigen website van dit merk.

Soort: ${t.label} — ${t.doel}
Onderwerp: ${brief.onderwerp}
${brief.zoekvraag ? `De vraag zoals een mens die stelt: ${brief.zoekvraag}` : ""}
${brief.invalshoek ? `Eigen invalshoek: ${brief.invalshoek}` : ""}
Zoekintentie: ${brief.zoekintentie}
Anker: ${brief.anker.kind} — ${brief.anker.label}${brief.anker.bron ? " (" + brief.anker.bron + ")" : ""}${brief.anker.url ? " " + brief.anker.url : ""}
Lengte body: ${t.woorden} woorden.

${eigenData ? `EIGEN DATA VAN HET MERK — dit zijn de feiten, gebruik ze exact zo en verzin er niets bij:
${eigenData}` : ""}

WERKWIJZE
${brief.anker.kind === "eigen-data"
    ? "Werk met de aangeleverde data. Doe alleen websearch als je iets moet controleren."
    : "Doe eerst websearches om de feiten te controleren en te onderbouwen. Elk cijfer, elke bewering over de markt en elke verwijzing naar onderzoek moet uit een bron komen die je daadwerkelijk hebt gevonden."}

HARDE EISEN
- Verzin niets. Geen cijfers, percentages, onderzoeken, jaartallen of citaten zonder bron. Weet je iets niet, laat het weg.
- Schrijf geen enkele claim over dit merk die je niet in de context hierboven of in een gevonden bron terugziet. Bij twijfel: weglaten.
- Het veld "directAntwoord" is het belangrijkste van het hele stuk. Dat is wat een taalmodel eruit licht als iemand deze vraag stelt. Veertig tot zestig woorden, volledig zelfstandig te begrijpen, direct antwoord in de eerste zin, geen aanloop.
- Begin de body NIET met een aanloop. Geen "In de wereld van", geen "Steeds meer mensen", geen "In dit artikel bespreken we". Eerste zin is inhoud.
- Geen leeg superlatieven-Nederlands. Geen "ultieme", "onmisbare", "in het huidige landschap". Concreet en rustig.
- Kop- en tussenkoppen zijn vragen of concrete uitspraken, geen losse zelfstandige naamwoorden.
- Body in markdown met ## en ### tussenkoppen. Geen H1 in de body; de titel staat apart.
- Schrijf in het Nederlands, in de u/jij-vorm die bij dit merk past${client.tone ? ` (tone of voice: ${client.tone})` : ""}.

Antwoord met ALLEEN geldige JSON, geen andere tekst:
{
 "titel":"de titel zoals hij op de pagina komt, bij voorkeur de zoekvraag zelf",
 "slug":"url-vriendelijk-en-kort",
 "metaTitle":"max 60 tekens",
 "metaDescription":"max 155 tekens, met de belofte van het antwoord erin",
 "directAntwoord":"40-60 woorden, zelfstandig leesbaar antwoord",
 "body":"markdown, ${t.woorden} woorden, met ## tussenkoppen",
 "faq":[{"vraag":"","antwoord":"max 50 woorden"}],
 "interneLinks":[{"anker":"tekst om op te linken","doel":"welke pagina van dit merk"}],
 "social":{"instagram":"max 300 tekens","linkedin":"max 500 tekens"},
 "bronnen":[{"titel":"","url":""}],
 "kernwoorden":["", ""]
}`;

  const { text, usage } = await callClaude(prompt, 6000, true);
  let parsed;
  try { parsed = parseAny(text); }
  catch (e) { throw new MotorFout("Kon het concept niet uitlezen: " + e.message, 502, usage); }

  const concept = schoonConcept(parsed, brief);

  /* --- de ankerregel afdwingen, na generatie --- */
  const heeftEigenGrond = brief.anker.kind === "eigen-data" || brief.anker.kind === "expertise";
  if (!heeftEigenGrond && !concept.bronnen.length) {
    throw metUsage(new MotorFout("Het concept kwam zonder bronnen terug. Volgens de ankerregel is er geen concept aangemaakt.", 422), usage);
  }
  if (!concept.titel || !concept.body) {
    throw metUsage(new MotorFout("Het concept was onvolledig (titel of body ontbrak) en is niet aangemaakt.", 422), usage);
  }
  const woorden = concept.body.split(/\s+/).filter(Boolean).length;
  if (woorden < 150) {
    throw metUsage(new MotorFout(`Het concept was te kort (${woorden} woorden) en is niet aangemaakt.`, 422), usage);
  }

  concept.jsonld = bouwJsonLd(concept, client, brief);
  concept.controle = controleer(concept, woorden);
  return { concept, usage };
}

function metUsage(err, usage) { err.usage = usage; return err; }

function schoonConcept(p, brief) {
  const arr = (x) => (Array.isArray(x) ? x : []);
  const titel = str(p.titel, 240) || brief.zoekvraag || brief.onderwerp;
  return {
    type: brief.type,
    brief,
    titel,
    slug: slugify(str(p.slug, 120) || titel),
    metaTitle: str(p.metaTitle, 70),
    metaDescription: str(p.metaDescription, 180),
    directAntwoord: str(p.directAntwoord, 700),
    body: String(p.body == null ? "" : p.body).trim(),
    faq: arr(p.faq).slice(0, 6).map((f) => ({
      vraag: str(f && f.vraag, 200),
      antwoord: str(f && f.antwoord, 500),
    })).filter((f) => f.vraag && f.antwoord),
    interneLinks: arr(p.interneLinks).slice(0, 8).map((l) => ({
      anker: str(l && l.anker, 120),
      doel: str(l && l.doel, 200),
    })).filter((l) => l.anker),
    social: {
      instagram: str(p.social && p.social.instagram, 400),
      linkedin: str(p.social && p.social.linkedin, 700),
    },
    bronnen: arr(p.bronnen).map((b) => ({
      titel: str(b && b.titel, 200),
      url: str(b && b.url, 500),
    })).filter((b) => b.url || b.titel).slice(0, 12),
    kernwoorden: arr(p.kernwoorden).slice(0, 10).map((k) => str(k, 60)).filter(Boolean),
  };
}

/* JSON-LD bouwen we zelf, niet het model. Zo staat er nooit een half of
   verzonnen schema in de uitvoer en blijven de velden voorspelbaar. */
function bouwJsonLd(c, client, brief) {
  const site = client.site ? (client.site.startsWith("http") ? client.site : "https://" + client.site) : "";
  const org = { "@type": "Organization", name: client.name };
  if (site) org.url = site;

  const blokken = [{
    "@context": "https://schema.org",
    "@type": "Article",
    headline: c.titel.slice(0, 110),
    description: c.metaDescription || c.directAntwoord.slice(0, 155),
    author: org,
    publisher: org,
    inLanguage: "nl-NL",
    about: brief.onderwerp,
  }];
  if (c.faq.length) {
    blokken.push({
      "@context": "https://schema.org",
      "@type": "FAQPage",
      mainEntity: c.faq.map((f) => ({
        "@type": "Question",
        name: f.vraag,
        acceptedAnswer: { "@type": "Answer", text: f.antwoord },
      })),
    });
  }
  return blokken;
}

/* Een eerlijke zelfcontrole die in de wachtrij zichtbaar wordt, zodat de
   eindredacteur ziet waar hij naar moet kijken in plaats van alles te lezen.
   Bij autonoom draaien is dit het enige signaal dat een mens vooraf krijgt. */
function controleer(c, woorden) {
  const punten = [];
  const daw = c.directAntwoord.split(/\s+/).filter(Boolean).length;
  if (daw < 35 || daw > 75) punten.push(`Direct antwoord is ${daw} woorden — mik op 40 tot 60.`);
  if (!c.bronnen.length) punten.push("Geen bronnen opgenomen.");
  if (!c.faq.length) punten.push("Geen FAQ — dat kost een kans op FAQ-schema.");
  if (c.metaTitle.length > 60) punten.push(`Metatitel is ${c.metaTitle.length} tekens — Google kapt rond de 60.`);
  if (c.metaDescription.length > 155) punten.push(`Metabeschrijving is ${c.metaDescription.length} tekens — kap op 155.`);
  if (/^(in de wereld van|steeds meer|in dit artikel|tegenwoordig)/i.test(c.body)) punten.push("Body begint met een aanloop.");
  const holle = ["ultieme", "onmisbare", "in het huidige landschap", "niet meer weg te denken", "game changer"];
  const gevonden = holle.filter((h) => c.body.toLowerCase().includes(h));
  if (gevonden.length) punten.push("Holle formulering: " + gevonden.join(", ") + ".");
  const cijfers = (c.body.match(/\b\d+([.,]\d+)?\s?%/g) || []).length;
  if (cijfers && !c.bronnen.length) punten.push("Percentages in de tekst zonder bron.");
  return { woorden, directAntwoordWoorden: daw, aandachtspunten: punten };
}

/* ================================================================ HULP ===== */

function clientBlok(c) {
  const vandaag = new Date().toLocaleDateString("nl-NL", {
    day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Amsterdam",
  });
  return `Je schrijft voor een contentmachine die publiceert op de eigen website van een merk. Vandaag is ${vandaag}.

MERK
- Naam: ${c.name}${c.site ? " (" + c.site + ")" : ""}
- Sector: ${c.sector || "onbekend"}
${(c.competitors || []).length ? "- Concurrenten: " + c.competitors.join(", ") : ""}
${(c.keywords || []).length ? "- Thema's: " + c.keywords.join(", ") : ""}
${c.expertise ? "- Eigen vakkennis en bijzonderheden: " + c.expertise : ""}
${c.tone ? "- Tone of voice: " + c.tone : ""}
${c.doelgroep ? "- Doelgroep: " + c.doelgroep : ""}`;
}

function cleanClient(raw) {
  const r = raw && typeof raw === "object" ? raw : {};
  const list = (v, n, len) => (Array.isArray(v) ? v : []).slice(0, n).map((s) => str(s, len)).filter(Boolean);
  return {
    name: str(r.name, 120),
    sector: str(r.sector, 200),
    site: str(r.site, 200),
    competitors: list(r.competitors, 4, 80),
    keywords: list(r.keywords, 8, 60),
    expertise: str(r.expertise, 1500),
    tone: str(r.tone, 300),
    doelgroep: str(r.doelgroep, 300),
  };
}

function kosten(u) {
  const one = (x) => ({
    inp: (x && x.input_tokens) || 0,
    out: (x && x.output_tokens) || 0,
    zoek: (x && x.server_tool_use && x.server_tool_use.web_search_requests) || 0,
  });
  const lijst = Array.isArray(u) ? u.map(one) : [one(u)];
  const inp = lijst.reduce((s, x) => s + x.inp, 0);
  const out = lijst.reduce((s, x) => s + x.out, 0);
  const zoek = lijst.reduce((s, x) => s + x.zoek, 0);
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

async function callClaude(prompt, maxTokens, metWebsearch) {
  if (!process.env.ANTHROPIC_API_KEY) throw new MotorFout("ANTHROPIC_API_KEY ontbreekt", 500);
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
  if (data.error) throw new MotorFout(data.error.message || "Anthropic API-fout", 502);
  const text = (data.content || []).filter((b) => b.type === "text").map((b) => b.text).join("\n");
  return { text, usage: data.usage || {} };
}

function slugify(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
}

const str = (v, max) => String(v == null ? "" : v).replace(/[`]/g, "'").slice(0, max || 200).trim();

function clampInt(v, min, max, fallback) {
  const n = parseInt(v, 10);
  if (isNaN(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

/* Haalt JSON uit het antwoord en repareert een afgebroken staart. Een lang
   artikel loopt sneller tegen max_tokens aan, dus dit is hier geen luxe. */
function parseAny(text) {
  let clean = String(text).replace(/```json/gi, "").replace(/```/g, "").trim();
  const start = clean.indexOf("{");
  if (start === -1) throw new Error("geen leesbaar antwoord ontvangen");
  const end = clean.lastIndexOf("}");
  try {
    return JSON.parse(clean.slice(start, end + 1));
  } catch (e) {
    return repairJson(clean.slice(start));
  }
}

function repairJson(raw) {
  let inStr = false, escp = false, stack = [], candidates = [];
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (inStr) {
      if (escp) escp = false;
      else if (ch === "\\") escp = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === "{" || ch === "[") stack.push(ch);
    else if (ch === "}" || ch === "]") { stack.pop(); candidates.push(i); }
  }
  for (let k = candidates.length - 1; k >= 0; k--) {
    const part = raw.slice(0, candidates[k] + 1);
    let st = [], ins = false, e2 = false;
    for (const ch of part) {
      if (ins) {
        if (e2) e2 = false;
        else if (ch === "\\") e2 = true;
        else if (ch === '"') ins = false;
        continue;
      }
      if (ch === '"') { ins = true; continue; }
      if (ch === "{" || ch === "[") st.push(ch);
      else if (ch === "}" || ch === "]") st.pop();
    }
    const closers = st.reverse().map((c) => (c === "{" ? "}" : "]")).join("");
    try { return JSON.parse(part + closers); } catch (e) { /* volgende kandidaat */ }
  }
  throw new Error("antwoord was onvolledig en kon niet worden hersteld");
}

module.exports = {
  MotorFout, TYPES, TYPE_UITLEG, PRIJS, MODEL,
  maakBriefings, maakConcept, schoonBriefing,
  cleanClient, kosten, slugify, str, clampInt, parseAny,
};
