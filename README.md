# Marokko 2027 – reisapp (PWA)

Eén plek voor de planning, de kosten en de voorbereiding van de rondreis door Marokko. Werkt in de browser en als app op het beginscherm van de iPhone, ook offline.

## Wat erin staat

Na het inloggen bevat de app de route met verblijven en boekingslinks, rijtijden, het dagprogramma, alle boekingen als uitgaven (betaald of nog te betalen) en de to-do's. Die gegevens staan versleuteld in `gegevens.enc.json` (zie "Wachtwoord en privacy").

De route op de kaart volgt de echte wegen via de gratis routeplanner **OSRM** (router.project-osrm.org). Elke rit wordt één keer opgehaald en bewaard. Lukt het niet, dan toont de kaart een rechte stippellijn.

Live vluchtstatus gebruikt **AeroDataBox** (gratis Basic-plan via RapidAPI). Zonder sleutel toont de app de geplande tijden. Weer komt van **Open-Meteo** (gratis, geen sleutel), met een verwachting tot 16 dagen vooruit. Daarvoor toont de app "verwachting volgt" plus het maandgemiddelde.

## Bestanden

| Bestand | Wat het doet |
|---|---|
| `index.html` | Pagina, tabbalk, dialoogvenster en de SVG-iconen |
| `styles.css` | Bento-ontwerp, mobile-first |
| `app.js` | Datamodel, opslag, schermen, weer, vluchten, back-up |
| `config.js` | API-sleutel en testdatum |
| `gegevens.enc.json` | De reisgegevens, versleuteld met het wachtwoord |
| `gedeeld.js` | Delen met reisgenoten via Supabase (versleuteld) |
| `tools/versleutel.mjs` | Script om de gegevens (opnieuw) te versleutelen |
| `tools/supabase.sql` | Eenmalige opzet van de gedeelde opslag in Supabase |
| `supabase/functions/praat/index.ts` | Serverfunctie voor *Praten met AI* (roept Claude aan) |
| `manifest.json` | App-naam, iconen en kleuren voor het beginscherm |
| `sw.js` | Service worker: app offline openen |
| `icons/` | App-iconen (180, 192, 512 px) |

## Wachtwoord en privacy

De repo is openbaar, maar je reisgegevens niet. Route, verblijven, boekingslinks, bedragen en to-do's staan alleen versleuteld in `gegevens.enc.json` (AES-256-GCM, sleutel afgeleid van het wachtwoord met PBKDF2, 600.000 rondes). Zonder wachtwoord is dat bestand onleesbaar.

- Na het inloggen onthoudt het apparaat de sleutel, zodat de app daarna direct en ook offline opent.
- **Face ID** (Instellingen → Face ID aanzetten, iOS 18 of nieuwer): de app maakt een passkey voor deze site en vraagt daarna bij het openen om Face ID. De reisgegevens op het toestel staan dan versleuteld; de sleutel gaat alleen open met Face ID (via de PRF-uitbreiding van WebAuthn) of met het wachtwoord als reserve. Bijlagen (foto's/pdf's van bevestigingen) staan onversleuteld op het toestel zelf; de gedeelde kopie is wel versleuteld.
- **Instellingen → Uitloggen** wist alles van dat apparaat. De passkey zelf verwijder je in de app Wachtwoorden.
- Wat je in de app toevoegt (uitjes, reserveringen, uitgaven, lijsten, notities en bijlagen) wordt versleuteld gedeeld met iedereen die het reiswachtwoord heeft (zie *Delen met reisgenoten*). Zonder die koppeling blijft het alleen op je eigen telefoon.
- Wie de app en het wachtwoord heeft, kan de gegevens lezen. Deel het wachtwoord dus alleen met je reisgenoot.

**Wachtwoord wijzigen of startgegevens aanpassen**

De leesbare versie, `gegevens.json`, staat niet in de repo. Bewaar hem veilig.

```bash
node tools/versleutel.mjs pad/naar/gegevens.json   # vraagt twee keer om het wachtwoord
git add gegevens.enc.json && git commit -m "Gegevens bijgewerkt" && git push
```

Met een nieuw wachtwoord moet elk apparaat één keer opnieuw inloggen. Verhoog `versie` in `gegevens.json` als de telefoons de nieuwe startgegevens moeten overnemen. Let op: dat vervangt de gegevens op het toestel.

## Delen met reisgenoten (Supabase)

Wat iemand in de app toevoegt (uitjes, reserveringsinfo, uitgaven, to-do's, paklijst, dagnotities, pdf's en foto's) komt bij iedereen die het reiswachtwoord heeft. Alles wordt op het toestel versleuteld met een sleutel uit het reiswachtwoord; Supabase bewaart alleen onleesbare tekst. Per item wint de laatste wijziging. De app werkt elke minuut bij, en meteen na een wijziging.

Eenmalig instellen:

1. Maak een gratis account op supabase.com en een nieuw project, regio **Central EU (Frankfurt)**.
2. **SQL Editor → New query**: plak de inhoud van `tools/supabase.sql` en klik **Run**.
3. **Authentication → Users → Add user → Create new user**: e-mail `reizigers@marokko-reisapp.nl` (zie `config.js`), het afgeleide wachtwoord (krijg je van de beheerder; het volgt uit het reiswachtwoord), vink **Auto Confirm User** aan.
4. **Authentication → Sign In / Providers**: zet **Allow new users to sign up** uit, zodat niemand anders een account kan maken.
5. **Project Settings → API** (of de knop Connect): kopieer de **Project URL** en de publieke sleutel (anon / publishable) naar `gedeeld.url` en `gedeeld.sleutel` in `config.js`.

Het gratis plan pauzeert een project na een week zonder gebruik; zet het dan in het Supabase-dashboard weer aan. Verander je het reiswachtwoord, dan verandert ook het afgeleide wachtwoord van het account.

## Praten met AI (optioneel)

De knop **AI** rechtsboven (zichtbaar zodra *Delen met reisgenoten* aan staat) opent een chat. Je vraag gaat samen met de reisgegevens naar de Supabase-functie `praat`, die Claude (Anthropic) aanroept. Claude stelt wijzigingen voor (uitjes, programma per dag, to-do's, paklijst, uitgaven, verblijfsgegevens); de app laat ze eerst zien en voert ze pas uit na **Toepassen**.

1. Maak een API-sleutel in de Claude Console (platform.claude.com → API keys) en zet er tegoed op. Kosten zijn per gebruik.
2. Supabase-dashboard → **Edge Functions** → **Deploy a new function** → **Via Editor**. Naam: `praat`. Plak de inhoud van `supabase/functions/praat/index.ts` en klik **Deploy**.
3. **Edge Functions → Secrets**: voeg `ANTHROPIC_API_KEY` toe met je sleutel. De sleutel staat dus alleen bij Supabase, nooit in deze (openbare) repo.

Let op: voor deze vragen gaan de reisgegevens leesbaar naar Anthropic.

## Lokaal testen

De app werkt niet als los bestand (`file://`): inloggen, de kaart en de service worker hebben een webadres nodig. Start daarom een kleine webserver in deze map:

```bash
cd marokko-app
python3 -m http.server 8000
```

Open daarna http://localhost:8000 in je browser. Op een Mac kan dit zonder iets te installeren.

**Tip:** zet in `config.js` bijvoorbeeld `testDatum: "2027-03-10"` (een datum tijdens de reis) om te zien hoe de app er tijdens de reis uitziet ("Jij bent hier", het NU-label). Zet het daarna terug op `null`.

## Live vluchtstatus aanzetten (optioneel)

1. Maak een gratis account op [rapidapi.com](https://rapidapi.com).
2. Zoek **AeroDataBox** en abonneer je op het gratis **Basic**-plan.
3. Kopieer je `X-RapidAPI-Key` naar `vluchtApi.sleutel` in `config.js`.

De app haalt de status pas op vanaf 2 dagen voor de vlucht en bewaart elk antwoord 15 minuten, zodat je ruim binnen het gratis aantal aanvragen blijft. Let op: op een openbare website kan iedereen de sleutel in `config.js` lezen. Gebruik daarom alleen een gratis sleutel zonder betaalgegevens.

## Gratis online zetten met GitHub Pages

1. Zet alle bestanden in een GitHub-repository (bijv. `marokko-app`).
2. GitHub Pages is gratis voor **openbare** repositories. Je reisgegevens staan daarin alleen versleuteld.
3. Ga naar *Settings → Pages*, kies bij **Source** "Deploy from a branch", branch `main`, map `/ (root)` en klik **Save**.
4. Na een minuut staat de app op `https://<gebruikersnaam>.github.io/marokko-app/`.

## Installeren op de iPhone

1. Open de GitHub Pages-link in **Safari**.
2. Tik op de **Deel**-knop (vierkant met pijl omhoog).
3. Kies **Zet op beginscherm** en tik op **Voeg toe**.
4. Open de app één keer met internet, dan werkt hij daarna ook offline met de laatst opgeslagen gegevens.

## Back-up

Je gegevens staan in de browser van je telefoon (localStorage). Dat zijn je uitgaven, lijsten en route. Maak af en toe een back-up via **Instellingen → Exporteer JSON** en zet die terug met **Importeer JSON**. Zo zet je de gegevens ook over naar een ander apparaat. Let op: Safari in de browser en de app op het beginscherm hebben elk hun eigen opslag.

## Na een wijziging in de bestanden

Verhoog `VERSIE` in `sw.js` (bijv. `marokko-v3`). Dan halen telefoons de nieuwe versie op bij de volgende keer openen.
