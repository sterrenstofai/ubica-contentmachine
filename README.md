# Contentmachine

Een zelfstandige contentmachine voor één merk. Vindt onderbouwde onderwerpen, schrijft er publicatieklare stukken van, en legt maandelijks vast of het merk voorkomt in de antwoorden van AI-assistenten. Met een menselijke goedkeuring voordat er iets naar buiten gaat.

Dit is een eigen project met een eigen GitHub-repository en een eigen Vercel-omgeving. Het staat los van andere tools.

## Wat er in zit

**Backlog** — een voorraad onderwerpen die blijft staan. Elk onderwerp heeft een anker: de reden dat het stuk mag bestaan. Een aantoonbare zoekvraag met bewijs, eigen data, of vakkennis uit het merkprofiel.

**Autopilot** — een cron die elk half uur afgaat en stukken uit die backlog schrijft, binnen een tijdvenster en een dagplafond die je zelf instelt. Hij vult de backlog aan als die leegloopt en logt elke run met de kosten erbij.

**Redactiewachtrij** — concepten beoordelen met een zelfcontrole erbij, los of in batch goedkeuren of afwijzen. Titel, meta, het directe antwoord, de tekst en de FAQ zijn allemaal aanpasbaar.

**Goedkeuringspagina voor de klant** — een aparte pagina op `/review.html` met een eigen toegangscode, waar de klant alleen zijn eigen concepten ziet.

**Zichtbaarheidsmeting** — een vaste set koopvragen zonder de merknaam erin, en per meting of het merk spontaan genoemd wordt, welke concurrenten wel, en op welke pagina's het model zijn antwoord baseerde. Met een verloop over de maanden.

## De ankerregel

Een concept kan niet bestaan zonder verifieerbaar anker. Komt het zonder bronnen terug, of is het korter dan honderdvijftig woorden, dan wordt het niet opgeslagen. Het onderwerp blijft in de backlog staan en wordt opnieuw geprobeerd; na drie mislukte pogingen wordt het afgevoerd zodat de backlog niet vastloopt.

Dit is met opzet streng. Google heeft een expliciet beleid tegen scaled content abuse, en dat kijkt niet of AI het schreef maar of pagina's massaal geproduceerd zijn zonder eigen waarde. Bij twintig stukken per dag is deze regel de reden dat het volume verdedigbaar blijft.

De motor mag ook nooit iets over het merk beweren dat niet in het merkprofiel of in een gevonden bron staat. Vul dat profiel daarom serieus in.

## Installeren

### 1. Database

Een Supabase-project met twee tabellen. Voer dit uit in de SQL Editor:

```sql
create table if not exists radar_state (
  id text primary key,
  data jsonb,
  updated_at timestamptz default now()
);
alter table radar_state enable row level security;

create table if not exists radar_content (
  id          text primary key,
  client_id   text not null,
  status      text not null default 'concept',
  type        text not null default 'kennisbank',
  titel       text,
  created_at  timestamptz default now(),
  updated_at  timestamptz default now(),
  data        jsonb not null
);
create index if not exists radar_content_client_idx
  on radar_content (client_id, status, created_at desc);
alter table radar_content enable row level security;
```

Row level security aan zonder policies betekent dicht voor de buitenwereld; de service_role key mag er wel bij.

Bestaat `radar_state` al omdat je een andere tool op dezelfde database draait, dan sla je dat eerste blok over.

### 2. Het merk aanmaken

De machine werkt voor één merk, en dat merk moet in `radar_state` staan. Voer dit uit in de SQL Editor en pas de waarden aan:

```sql
insert into radar_state (id, data)
values ('main', jsonb_build_object(
  'clients', jsonb_build_array(jsonb_build_object(
    'id',          'cUbica',
    'name',        'Ubica',
    'sector',      'beddenfabrikant, Nederland',
    'site',        'ubica.nl',
    'competitors', jsonb_build_array('Auping','Beter Bed','Swiss Sense'),
    'keywords',    jsonb_build_array('boxspring','matras','slaapcomfort'),
    'expertise',   'Beddenmaker sinds 1926, eigen fabriek in Nederland, jubileummodel Festen',
    'tone',        'rustig, vakkundig, geen superlatieven',
    'doelgroep',   '45+, kwaliteitsbewust'
  )),
  'settings', '{}'::jsonb,
  'metingen', '{}'::jsonb
))
on conflict (id) do nothing;
```

De waarde bij `id` is straks je `ENKELE_KLANT`. Na de eerste deploy kun je alles behalve dat id ook via de knop Merkprofiel bijwerken.

Draait er al een andere tool op deze database, dan bestaat de rij `main` al. Voeg het merk dan toe aan de bestaande `clients`-array in plaats van deze insert te gebruiken, en gebruik het id dat die tool aan het merk heeft gegeven.

### 3. Environment variables in Vercel

| Key | Waarde |
|---|---|
| `SUPABASE_URL` | de URL van je Supabase-project |
| `SUPABASE_SERVICE_ROLE_KEY` | de service_role key (Supabase → Settings → API) |
| `ANTHROPIC_API_KEY` | je Anthropic API-key |
| `ACCESS_KEY` | de beheercode, zelf te kiezen |
| `MERK_NAAM` | `Ubica Contentmachine` |
| `MERK_TAG` | `CONTENT` |
| `ENKELE_KLANT` | het klant-id uit stap 2, bijvoorbeeld `cUbica` |
| `CRON_SECRET` | zelf te kiezen; zonder deze waarde draait de autopilot niet |
| `REVIEW_KEY` | de code die de klant krijgt. Neem een ándere dan `ACCESS_KEY` |
| `REVIEW_CLIENT` | hetzelfde klant-id als bij `ENKELE_KLANT` |

Optioneel: `CONTENT_MODEL` en `MEASURE_MODEL` om een ander model te kiezen dan `claude-sonnet-4-6`, `CRON_MAX_PER_RUN` (standaard 2), `CRON_TIJDBUDGET_MS` (standaard 210000), en `CRON_ENABLED=0` om de autopilot in deze omgeving uit te zetten.

Een gewijzigde environment variable geldt pas voor een nieuwe deployment. Na het aanpassen dus: Deployments → bovenste → drie puntjes → Redeploy.

### 4. Tijdslimieten en cron

`vercel.json` zet de zware functies op 300 seconden en de cron op elk half uur. Beide vragen een Vercel Pro-plan. Op Hobby worden functies na 60 seconden afgekapt en mag cron maar twee taken van één keer per dag; daarmee haal je geen volume.

Het cron-schema loopt in UTC, maar het tijdvenster wordt in de code in Nederlandse tijd bepaald. De cron draait dus de klok rond en beslist zelf of hij binnen het venster zit. Dat gaat automatisch goed over zomer- en wintertijd.

### 5. Controleren

Open de URL en zet er `/api/config` achter. Je hoort te zien:

```json
{"naam":"Ubica Contentmachine","tag":"CONTENT","enkeleKlant":"cUbica","reviewActief":true,"autopilotAan":true}
```

Staat `reviewActief` op `false`, dan is `REVIEW_KEY` niet aangekomen. Is `enkeleKlant` leeg, dan `ENKELE_KLANT`.

### 6. Eerst kijken, dan aanzetten

Open de URL, voer de `ACCESS_KEY` in en werk in deze volgorde.

Controleer het **Merkprofiel** en vul de vakkennis aan. Ga naar **Content** en klik op **Backlog aanvullen**; na ongeveer een minuut staan er onderwerpen klaar met per stuk een link naar het bewijs. Klik bij één onderwerp op **Schrijf nu** en lees het resultaat helemaal — vooral het blok met het directe antwoord bovenaan. Bevalt het, zet dan de **Autopilot** aan met *Per dag* op 5 en klik op **Nu draaien**. Draait dat een dag goed, zet *Per dag* dan naar 20.

## Het directe antwoord

Elk concept heeft een veld *direct antwoord* van veertig tot zestig woorden. Dat hoort bovenaan de pagina te staan, direct onder de titel, vóór de rest.

Dat blok is wat een taalmodel eruit licht wanneer iemand die vraag stelt, en wat Google in een AI Overview kan overnemen. Een pagina die zijn antwoord pas in alinea vier geeft, wordt niet geciteerd. Als je bij het beoordelen één ding goed doet, doe dan dit blok goed.

## Wat het kost

Reken op vijftien tot dertig dollarcent per stuk. Bij twintig per dag is dat ongeveer negentig tot honderdtachtig dollar per maand. Planningscalls zijn verwaarloosbaar en een maandelijkse meting kost ongeveer een dollar.

De teller in de app rekent met het werkelijke tokengebruik dat de API teruggeeft. De tarieven staan bovenaan `api/_engine.js`; wijzigen de prijzen van Anthropic, dan pas je die constanten aan. Wat de autopilot verbruikte komt uit het cron-logboek en is voor iedereen gelijk; wat je zelf met de knoppen doet wordt per browser bijgehouden.

## De klant toegang geven

Stuur de klant naar `jouw-url/review.html` met de `REVIEW_KEY`. Daar kan hij concepten lezen, tekst bijschaven en goedkeuren of afwijzen. Verder niets.

Dat is een eigen endpoint en geen tweede sleutel op het beheer-endpoint, en dat verschil is wezenlijk. Het klant-id staat in de serverconfiguratie en komt niet uit het verzoek, dus een klant kan per constructie niet buiten zijn eigen content komen, wat hij ook meestuurt. Bronnen, anker en zelfcontrole blijven bij een klantwijziging staan, zodat een goedgekeurd stuk altijd naar zijn eigen onderbouwing blijft verwijzen.

Wil je een net adres: Vercel → Settings → Domains → voeg bijvoorbeeld `content.ubica.nl` toe. Dan wordt het `content.ubica.nl/review.html`.

## De meting, en wat hij wel en niet is

De meting stelt een vaste set vragen die kopers echt stellen, zonder de merknaam erin, en kijkt of het merk spontaan genoemd wordt. Of het merk voorkomt bepaalt code, niet het model: een model dat zijn eigen antwoord beoordeelt is geen meting.

Wees eerlijk over de grens hiervan. Dit meet hoe Claude met websearch antwoordt. Dat is niet letterlijk ChatGPT, Perplexity of Google AI Overviews, want die hebben eigen modellen en eigen zoekindexen. Wat het wel is: een herhaalbare meting die dezelfde kant op beweegt. Gebruik hem als lijn over de maanden en vervang de vragenset nooit halverwege.

Het nuttigste onderdeel is niet het cijfer maar de lijst *waar het model zich op baseerde*. Sta je daar niet tussen, dan weet je precies waar je aanwezig moet worden.

## Wat er nog niet in zit

Publiceren gaat via het klembord: een goedgekeurd stuk levert titel, slug, meta, het directe antwoord, de tekst, de FAQ, de bronnen en het JSON-LD-blok in één keer op. Een directe koppeling met Webflow zit er nog niet in, en bij twintig stukken per dag wordt dat het volgende knelpunt.

De klant krijgt geen melding als er concepten klaarstaan. Een dagelijkse digest-mail is de logische volgende stap.

Afbeeldingen worden niet gegenereerd of gekozen.

## Testen zonder sleutels

```
node test-brand.js     # afscherming van het merkprofiel: komt er niets van andere merken uit?
node test-review.js    # afscherming van de klantpagina, 25 controles
node test-cron.js      # de autopilot, 14 scenario's tegen een nagebootste database en API
```

Deze tests draaien tegen een nagebootste Supabase en Anthropic, dus zonder sleutels en zonder kosten. Draai ze na elke wijziging aan de motor, de worker of de endpoints.

## Bestanden

`index.html` is de beheeromgeving, `review.html` de pagina voor de klant.

In `api/` staat de rest. `_engine.js` is de motor die onderwerpen bedenkt en stukken schrijft, met de ankerregel erin. `_store.js` is de databaselaag. `content.js` is de HTTP-laag om de motor, `cron.js` de autopilot, `drafts.js` de content, `brand.js` het merkprofiel, `measure.js` de zichtbaarheidsmeting, `review.js` het afgeschermde endpoint voor de klant en `config.js` vertelt de pagina hoe de omgeving heet.

Bestanden die met een underscore beginnen worden door Vercel niet als route behandeld; dat zijn de gedeelde modules.
