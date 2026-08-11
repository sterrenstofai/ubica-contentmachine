# Opzetten — stap voor stap

Negen stappen. Bij elke stap staat hoeveel tijd hij kost en wat je hoort te zien als het goed is gegaan.

**Zelf bezig: ongeveer 35 minuten. Inclusief wachten op deploys en op de eerste stukken: ongeveer een uur.** Daarna nog één dag meekijken voordat je het volume opschroeft.

Wat je nodig hebt: toegang tot GitHub, Vercel en Supabase, en de uitgepakte zip.

Je raakt je bestaande Trendradar in geen enkele stap aan. Dit wordt een eigen repository en een eigen Vercel-project. Alleen de database wordt gedeeld, en daar voegen we alleen aan toe.

---

## Stap 1 — Nieuwe repository aanmaken · 2 minuten

1. Ga naar **github.com/sterrenstofai** en klik op **Repositories** → groene knop **New**.
2. **Repository name:** `ubica-contentmachine`
3. Zet hem op **Private**.
4. Vink niets aan bij *Add a README file* — de zip heeft er al een.
5. Klik op **Create repository**.

**Je ziet nu:** een lege repository met de tekst *Quick setup — if you've done this kind of thing before*.

---

## Stap 2 — Bestanden uploaden · 5 minuten

1. Pak de zip uit. Je krijgt losse bestanden plus een map `api`.
2. Klik op de nieuwe, lege repositorypagina op de link **uploading an existing file**.
3. Open de uitgepakte map. Selecteer **alles wat erin zit** — de losse bestanden én de map `api` — en sleep dat in het GitHub-venster.
4. Wacht tot de lijst gevuld is. Je hoort **zeventien** bestanden te zien, waarvan negen beginnen met `api/`.
5. Scroll naar beneden, typ als bericht `eerste versie`, en klik op **Commit changes**.

**Let op:** sleep de bestanden zelf, niet de map waarin ze zitten. Zie je in de lijst iets als `ubica-contentmachine/index.html` met een map ervoor, dan klik je op het kruisje bij die bestanden en sleep je opnieuw, nu de inhoud.

**Je ziet nu:** de bestandenlijst met `index.html`, `review.html`, `README.md`, `vercel.json`, drie test-bestanden en de map `api`.

---

## Stap 3 — De contenttabel aanmaken in Supabase · 3 minuten

We gebruiken je bestaande Supabase-project. Er komt één tabel bij; er wordt niets gewijzigd of verwijderd.

1. Ga naar **supabase.com** en open je bestaande project.
2. Links op **SQL Editor** → **New query**.
3. Plak dit:

```sql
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

4. Klik op **Run**.

**Je ziet nu:** `Success. No rows returned`. Klik links op **Table Editor**: `radar_content` staat naast `radar_state`.

De tabel `radar_state`, met al je klanten en insights erin, is niet aangeraakt.

---

## Stap 4 — Het klant-id van Ubica opzoeken · 3 minuten

Ubica staat al in je database, want hij zit in de Trendradar. We hebben zijn interne id nodig.

1. Supabase → **Table Editor** → tabel **radar_state**.
2. Je ziet één rij met `id` = `main`. Klik in die rij op de cel in de kolom **data** om de inhoud te openen.
3. Bovenaan staat `"clients": [ … ]`. Zoek daarin het blokje met `"name": "Ubica"`.
4. Direct daarboven of daaronder staat `"id": "…"`. Die waarde heb je nodig. Hij ziet uit als `c1751234567890`.

Schrijf hem over. Je gebruikt hem twee keer in stap 6.

**Tip:** staat er veel tekst en zie je het bos niet meer, gebruik dan Cmd+F in dat venster en zoek op `Ubica`.

---

## Stap 5 — De drie sleutels ophalen · 5 minuten

Drie waarden neem je letterlijk over uit je bestaande Trendradar-project, zodat beide op dezelfde database en dezelfde Anthropic-account werken.

1. Ga naar **vercel.com** en open je bestaande Trendradar-project.
2. **Settings** → **Environment Variables**.
3. Klik bij elk van deze drie op het oogje om de waarde te zien, en kopieer ze naar een kladblok:
   - `SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`
   - `ANTHROPIC_API_KEY`

Bedenk daarnaast alvast drie eigen wachtwoorden en schrijf ze op:
- een **beheercode** voor jou en Marton, bijvoorbeeld `ubica-beheer-4kd9`
- een **cron-wachtwoord**, bijvoorbeeld `ubica-cron-7m2x`
- een **klantcode** voor Ubica, bijvoorbeeld `ubica-content-2026`

Neem voor de klantcode iets anders dan de beheercode. Die geef je namelijk aan Ubica.

---

## Stap 6 — Het Vercel-project aanmaken · 10 minuten

1. Vercel → rechtsboven **Add New** → **Project**.
2. In de lijst *Import Git Repository* staat nu `ubica-contentmachine`. Klik op **Import**.

   Staat hij er niet, klik dan op **Adjust GitHub App Permissions** en geef Vercel toegang tot de nieuwe repository.
3. **Project Name** mag `ubica-contentmachine` blijven.
4. Klap **Environment Variables** open en voer deze elf regels in. Per regel: Key invullen, Value invullen, **Add** klikken.

| Key | Value |
|---|---|
| `SUPABASE_URL` | uit stap 5 |
| `SUPABASE_SERVICE_ROLE_KEY` | uit stap 5 |
| `ANTHROPIC_API_KEY` | uit stap 5 |
| `ACCESS_KEY` | je beheercode |
| `MERK_NAAM` | `Ubica Contentmachine` |
| `MERK_TAG` | `CONTENT` |
| `ENKELE_KLANT` | het klant-id uit stap 4 |
| `CRON_SECRET` | je cron-wachtwoord |
| `CRON_ENABLED` | `1` |
| `REVIEW_KEY` | je klantcode |
| `REVIEW_CLIENT` | hetzelfde klant-id als bij `ENKELE_KLANT` |

5. Klik op **Deploy**.

**Je ziet nu:** een deploy die ongeveer een minuut duurt en daarna groen wordt met confetti.

---

## Stap 7 — Controleren dat alles is aangekomen · 5 minuten

1. Klik op **Continue to Dashboard** en dan op **Visit** om de URL te openen. Kopieer die URL, je hebt hem nog nodig.
2. Zet achter de URL `/api/config` en open dat. Je hoort te zien:

```json
{"naam":"Ubica Contentmachine","tag":"CONTENT","enkeleKlant":"c…","reviewActief":true,"autopilotAan":true}
```

Klopt er iets niet, dan is die variabele niet aangekomen:

| Wat je ziet | Wat je doet |
|---|---|
| `"naam":null` | `MERK_NAAM` toevoegen |
| `"enkeleKlant":""` | `ENKELE_KLANT` toevoegen |
| `"reviewActief":false` | `REVIEW_KEY` toevoegen |
| `"autopilotAan":false` | `CRON_ENABLED` op `1` zetten |

3. Ga terug naar de hoofd-URL. Je krijgt een vraag om een toegangscode: vul je **beheercode** in.

**Je ziet nu:** de koptekst *Ubica Contentmachine*, twee tabbladen **Content** en **Zichtbaarheid**, en rechtsboven **Merkprofiel**.

**Belangrijk:** verander je later een environment variable, dan geldt dat pas voor een nieuwe deployment. Dus: **Deployments** → bovenste → drie puntjes → **Redeploy**.

---

## Stap 8 — Het merkprofiel en het eerste stuk · 15 minuten

Hiervan is ongeveer tien minuten wachten. Doe het in deze volgorde.

1. Klik op **Merkprofiel**. De gegevens uit de Trendradar staan er al in. Vul het veld **Eigen vakkennis en bijzonderheden** goed aan, bijvoorbeeld: *beddenmaker sinds 1926, alles uit eigen fabriek in Nederland, jubileummodel Festen, drie collecties*. Vul ook **Tone of voice** en **Doelgroep** in. **Opslaan**.

   Doe dit serieus. Dit is de enige plek waaruit de motor feiten over Ubica mag halen; wat hier niet staat en niet in een gevonden bron zit, schrijft hij niet op.

2. Ga naar **Content** en klik op **Backlog aanvullen**. Dit duurt ongeveer een minuut. Daarna staan er onderwerpen in de backlog, elk met een link naar het bewijs waarop het rust.

3. Kies één onderwerp en klik op **Schrijf nu**. Dit duurt ongeveer anderhalve minuut.

4. Klik op **Openen en beoordelen** en lees het stuk helemaal. Kijk vooral naar het groene blok met het **directe antwoord** bovenaan — dat is wat Google en de AI-assistenten als antwoord overnemen. Klopt dat blok, dan klopt het belangrijkste.

5. Bevalt het niet? Pas het merkprofiel aan, gooi het concept weg en schrijf een nieuw stuk. Twee of drie rondjes op het profiel maakt meer verschil dan wat dan ook.

**Je ziet nu:** één concept in de wachtrij met een zelfcontrole eronder, en tellers die aangeven hoeveel er vandaag is geschreven en wat het kostte.

---

## Stap 9 — De autopilot aanzetten · 2 minuten

1. Zet in de bovenste balk de schakelaar **Autopilot** aan.
2. Zet **Per dag** eerst op `5`. Nog niet op 20.
3. Laat **Venster** op 7 tot 19 staan.
4. Klik op **Nu draaien** om te zien of hij zelf schrijft.
5. Klap onderaan **Logboek autopilot** open. Daar staat wat hij deed, wat het kostte, en wat hij eventueel weigerde.

**Vanaf nu draait hij zelf**, elk half uur tussen zeven en zeven.

---

## Daarna

**Morgen:** kijk of er ongeveer vijf stukken staan en lees ze. Klopt de kwaliteit, zet **Per dag** dan op 20. Klopt hij niet, dan zit de winst in het merkprofiel, niet in de knoppen.

**Ubica toegang geven:** stuur ze `jouw-url/review.html` plus de **klantcode** uit stap 5. Ze zien daar alleen hun eigen concepten en kunnen lezen, tekst bijschaven en goedkeuren of afwijzen.

**Een net adres:** Vercel → het project → **Settings** → **Domains** → voeg `content.ubica.nl` toe en volg de DNS-instructies. Dan wordt het `content.ubica.nl/review.html`.

---

## Als iets niet werkt

**"Failed to fetch" of geen verbinding.** Kijk in de adresbalk: staat er `file://`, dan open je een bestand van je schijf in plaats van de website. Gebruik de Vercel-URL.

**"Kon het merkprofiel niet ophalen" met iets over een klant-id.** Het id bij `ENKELE_KLANT` bestaat niet in de database. Controleer stap 4, let op hoofdletters, en redeploy na het aanpassen.

**"Supabase-fout" met iets over `radar_content`.** Stap 3 is niet gelukt. Kijk in Table Editor of de tabel bestaat.

**Een instelling lijkt niets te doen.** Na het toevoegen of wijzigen van een environment variable moet je opnieuw deployen.

**De autopilot doet niets.** Kijk in het logboek. *Autopilot uit* betekent: schakelaar aanzetten. *Buiten venster* betekent: het is nu buiten de ingestelde uren. *Backlog leeg* betekent: eerst de backlog aanvullen. Staat er niets in het logboek en meldt hij dat `CRON_SECRET` niet gezet is, voeg die dan toe en redeploy.

**Functies stoppen na 60 seconden.** Dan draait dit project op een Vercel Hobby-plan. De contentmotor heeft 300 seconden nodig en de cron mag op Hobby maar twee keer per dag. Voor dit volume is Pro nodig.

---

## Eén ding om te weten over de gedeelde database

Beide omgevingen schrijven naar dezelfde `radar_state`, en die tabel bewaart alles als één blok. Werkt iemand in de Trendradar en slaat daar iets op terwijl jij in de contentmachine het merkprofiel wijzigt, dan kan de laatste opslag de eerste overschrijven.

In de praktijk gebeurt dat vrijwel nooit, want je hoeft het merkprofiel maar zelden aan te passen. Maar het is goed om te weten: doe grote profielwijzigingen niet op hetzelfde moment dat iemand anders in de Trendradar aan het werk is. De concepten en de backlog hebben dit probleem niet, die staan in eigen rijen.
