# NUS-dashboard — overdracht

Dit document is bedoeld voor degene die dit dashboard overneemt. Lees het één
keer helemaal door voordat je iets doet; vooral het hoofdstuk over de data, want
daar kun je onherstelbare schade aanrichten.

---

## 1. Wat is dit

Een hulpmiddel voor het sturen van de NUS-bak (niet-urgente storingen) in de
regio's Leiden en Haarlem. Het leest geen systemen uit: je plakt er twee keer
per dag een lijst in uit de Instandhoudingsapp, en het dashboard bewaart die
momentopname. Door die momentopnamen met elkaar te vergelijken ontstaat
informatie die **in geen enkel ander systeem bestaat**:

- hoe lang een storing in elke processtap blijft staan
- hoeveel werk er per week bij komt en af gaat
- welke storingen blijven liggen terwijl jongere worden afgehandeld
- hoeveel werk er stilstaat op iets buiten het team (aannemerij, Aanleg)

De Instandhoudingsapp weet alleen wat de stand van *nu* is. Dat een storing elf
dagen in "In onderzoek" stond, weet alleen dit dashboard — omdat het het
verschil tussen de dagen bewaart. **Dat is de reden dat de historie waardevol
is, en dat je 'm niet moet kwijtraken.**

---

## 2. Hoe je het start

Er zijn twee manieren, en voor een overdracht is de eerste de makkelijkste.

**`nus-dashboard.html` — het hele dashboard in één bestand.** Dubbelklikken en
klaar. Geen map, geen bestanden ernaast, niets dat kan ontbreken. Dit is wat je
doorgeeft aan een opvolger of een collega die meewerkt. Koppel er daarna de
datamap aan (Beheer → *Datamap*) en alle historie komt mee.

**`index.html` — de losse bestanden.** Dit is de werkmap waarin wijzigingen
worden gemaakt. Werkt alleen met `style.css`, `app.js` en `export-template.js`
ernaast. Na elke wijziging moet `node scripts/build-export-template.js` draaien;
dat werkt zowel de teamexport als `nus-dashboard.html` bij.

Gebruik **Chrome of Edge**. In Firefox en Safari werkt een deel niet.

**Welke versie heb je open?** Onderaan de zijbalk staat het. In
`nus-dashboard.html` staat daar de bouwdatum; in `index.html` staat
"werkversie". Loopt de kopie in de gedeelde map achter op die in Git, dan zie
je dat daaraan — anders merk je het pas als iemand iets mist dat er allang in
zit.

**Een nieuwe versie naar de gedeelde map brengen:** in Git `git pull`, en dan
`nus-dashboard.html` kopiëren naar de gedeelde map, overschrijven. Dat bestand
staat kant-en-klaar in Git; je hoeft niets te bouwen en Node is er niet voor
nodig. Verandert er niets aan de code, dan hoef je dit ook niet te doen.

**In de gedeelde map horen maar vier dingen:** `nus-dashboard.html`,
`nus-data.json`, `nus-instellingen.json` en dit document. De rest hoort in Git
en niet daar — `index.html` al helemaal niet, want dat is het bestand waar
iemand op klikt en dat zonder zijn buurbestanden niet werkt. Die twee
JSON-bestanden zijn je historie en staan níét in Git: dat is het enige in die
map dat niet terug te halen is.

> **Let op bij delen.** Een HTML-bestand uit een SharePoint-bibliotheek wordt
> gedownload, niet als pagina geopend; en wie alleen `index.html` downloadt
> houdt een kale pagina over die nergens op reageert. Het dashboard zegt dat
> tegenwoordig zelf, met het adres erbij waar het de opmaak zocht. Deel daarom
> `nus-dashboard.html` (meewerken) of de teamexport (alleen kijken) — die
> hebben allebei geen buurbestanden nodig.

> De data hangt aan de browser én aan de plek waar je het bestand vandaan
> opent. Gebruik steeds dezelfde browser op dezelfde computer, of koppel een
> datamap. Zie hoofdstuk 4.

## 3. De dagelijkse routine

Twee keer per dag, uit de Instandhoudingsapp:

1. Open het tabblad **Invoer**.
2. Plak de **gebiedsweergave** (de lijst met gebiedscodes ZZE…). Kies de datum
   van vandaag en klik op verwerken.
3. Plak de **statusweergave** (dezelfde storingen, gegroepeerd op OV-status).
   Zelfde datum, nogmaals verwerken.

De twee weergaven vullen elkaar aan: de gebiedslijst mist de status, de
statuslijst mist de gebiedscode. Het dashboard voegt ze samen op ordernummer.

**Klantaanvragen** plak je apart, met de knop "Klantaanvragen" boven het
plakveld. Die tellen bewust niet mee in de storingscijfers: hun termijn loopt
over maanden en zou elk getal scheeftrekken.

### De regel die alles draagt

**Verdwenen uit de lijst = opgelost.** Het dashboard krijgt nooit te horen dat
een storing is afgehandeld; het concludeert dat uit het feit dat een ordernummer
er de ene dag wel in staat en de volgende keer niet meer.

Daar volgt één ding uit dat je moet weten: **als je een keer vergeet te plakken,
gaat er niets kapot, maar als je een onvolledige lijst plakt, lijken alle
ontbrekende storingen opgelost.** Plak dus altijd de hele lijst, nooit een
gefilterd deel.

Dat is de enige vergissing in dit dashboard die data beschadigt in plaats van
alleen een scherm, want die nep-afsluitingen gaan meteen mee in de
doorlooptijden, de boxplot en de lichtingen. Er staan daarom twee vangnetten
onder:

- **Een waarschuwing bij het verwerken** als de lijst een kwart of meer korter
  is dan de vorige keer. Die noemt beide aantallen, zodat je kunt zien of het
  klopt. Lees hem; hij gaat zelden af.
- **Een terugknop onder het plakvak**, die de laatste plakactie ongedaan maakt.
  Alleen de laatste, en alleen tot je opnieuw plakt — merk je het pas twee
  dagen later, dan is een back-up terugzetten via Beheer de enige weg.

---

## 4. De data — lees dit

### Waar het staat

Altijd in de IndexedDB van je browser, onder de naam `nusdash`. Dat is lokale
opslag die bij jouw browserprofiel op deze computer hoort.

**Daarnaast kun je een datamap koppelen** (Beheer → *Datamap*). Dan
schrijft het dashboard zijn data óók naar een gewone map op schijf. Staat die
map in OneDrive, Teams of SharePoint, dan wordt je historie door Alliander
geback-upt en is overdragen een kwestie van je opvolger diezelfde map laten
kiezen. **Dit is sterk aan te raden.**

In de map komen twee bestanden:

| Bestand | Inhoud | Verandert |
|---|---|---|
| `nusdash-data.json` | de momentopnamen | bij elke plakactie (2× per dag) |
| `nusdash-instellingen.json` | normen, markeringen, blokkades, type-filter | bij elke wijziging |

Ze staan apart omdat het databestand met ongeveer 28 MB per jaar groeit; zou
alles in één bestand staan, dan zou elke markering tientallen MB's
herschrijven en opnieuw laten uploaden door OneDrive.

De browser blijft altijd meeschrijven. Is de map even niet bereikbaar, dan
werkt alles gewoon door en krijg je dat te zien op de kaart — een dashboard dat
stukgaat omdat OneDrive hapert is onbruikbaar.

**Bij het openen wint de kant met de nieuwste momentopname,** en de instellingen
reizen mee met de data waar ze bij horen. Wat er gekozen is, staat op de kaart.
Werk je op twee plekken tegelijk, dan kan er dus iets verloren gaan — spreek af
dat één iemand plakt.

> Na het opstarten van de browser kan het zijn dat je de map opnieuw moet
> vrijgeven. Dat is één klik op de knop die dan op de kaart verschijnt. Tot die
> tijd schrijft het dashboard alleen naar de browser; er gaat niets verloren.

**Zonder gekoppelde map** staat alles alleen in je browserprofiel. Het staat dan
niet in de projectmap, niet op een netwerkschijf en niet in de cloud.

Dat betekent dat de volledige historie verdwijnt bij:

- "Browsergegevens wissen" in Chrome/Edge
- een nieuw browserprofiel of een nieuwe gebruiker op de computer
- een herinstallatie of vervanging van de laptop door IT
- opschoning door de browser als de schijf vol raakt

### Wat je daartegen doet

**Maak regelmatig een back-up en bewaar die in een map die door Alliander wordt
geback-upt** (OneDrive, Teams, SharePoint — een map die synchroniseert).

Beheer → Back-up → *Exporteer back-up*. Dat levert één JSON-bestand met
alles erin: alle momentopnamen, alle instellingen, alle markeringen.

Het dashboard houdt zelf bij hoeveel plakacties er nog niet in een back-up
zitten en waarschuwt vanaf vier. Vanaf twintig wordt die waarschuwing rood.
**Negeer die niet** — er is geen tweede kopie.

### Terugzetten

Beheer → Back-up → *Importeer back-up…*

Voordat er iets gebeurt, krijg je te zien hoeveel opgeslagen updates je nu hebt
en hoeveel er in het bestand zitten. Staat er **LET OP: dit bestand is ouder of
kleiner**, stop dan en denk na: je staat op het punt historie weg te gooien die
je niet terugkrijgt. Maak eerst een back-up van de huidige stand.

### Hoe groot wordt het

Ongeveer 28 MB per jaar bij 150 storingen en twee plakacties per werkdag. De
momentopnamen worden nooit automatisch opgeruimd, en dat is met opzet: de
historie ís de waarde.

---

## 5. De overdracht zelf

### Iemand anders laten kijken of meewerken

Er is één regel die alles eenvoudig houdt: **geef `nus-dashboard.html` door, en
nooit `index.html`.** Dat ene bestand draagt alles in zich. `index.html` werkt
alleen met `style.css`, `app.js` en `export-template.js` ernaast, en is precies
het bestand waar iemand instinctief op klikt — met een kale, half werkende
pagina als resultaat. Het dashboard legt dat tegenwoordig zelf uit, maar het is
beter om het niet te laten gebeuren.

| | Geef door | Wat die persoon kan |
|---|---|---|
| **Alleen kijken** | De teamexport: Beheer → *Delen met je team* | Filteren, sorteren, lijsten bekijken. Geen WV'er-namen. Bevriest op de dag van de export. |
| **Meewerken** | `nus-dashboard.html` + toegang tot de datamap | Alles, inclusief plakken. Ziet wél de WV'er-vergelijking. |

Drie dingen die misgaan als je ze niet zegt:

1. **Laat het bestand downloaden en lokaal openen.** Niet openen vanuit de
   webweergave van SharePoint of OneDrive. Het rendert daar wel, maar wat
   iemand daar plakt wordt opgeslagen onder `alliander.sharepoint.com` — een
   compleet andere opslag dan de lokale kopie. Die plaksels komen dus nooit bij
   de rest terecht.
2. **Eerst de datamap koppelen, dan pas plakken.** Bij het opstarten wint de
   kant met de nieuwste momentopname. Heeft iemand eerst iets geplakt, dan is
   díé browser de nieuwste — en schrijft het dashboard dat ene plakje over de
   hele historie in de map heen.
3. **Spreek af dat één iemand plakt.** Zijn er twee gekoppeld en plakken ze
   allebei, dan overschrijft de laatste de ander. Er wordt niets samengevoegd.

Gebruik **Chrome of Edge**. In Firefox en Safari bestaat de map-koppeling niet.

### De overdracht aan een opvolger

**Als er een datamap gekoppeld is** (de makkelijke weg):

1. Zorg dat de opvolger bij dezelfde datamap kan (OneDrive/Teams-rechten).
2. Geef `nus-dashboard.html` door, of wijs de gedeelde map aan waar het staat.
3. Laat de opvolger het bestand downloaden, openen, naar Beheer → *Datamap*
   gaan en diezelfde map kiezen. De hele historie en alle instellingen komen
   mee.
4. Loop samen één keer de dagelijkse routine door.

**Zonder datamap:**

1. Maak een verse back-up (Beheer → *Exporteer back-up*).
2. Zet die in de gedeelde map van het team, met de datum in de naam.
3. Geef `nus-dashboard.html` door.
4. Laat de opvolger dat openen en de back-up importeren via Beheer → Back-up.
5. Loop samen één keer de dagelijkse routine door.

**Gaat de opvolger ook aan de code werken**, dan is daarnaast de map uit Git
nodig — met `index.html`, `app.js`, `style.css`, `scripts/` en `tests/`.
Dat is een losse stap en niet nodig om het dashboard te gebruiken. Zie
hoofdstuk 7 voor wat er in die map staat.

Die laatste stap — samen één keer de routine doorlopen — is in beide gevallen
het belangrijkste, en belangrijker dan dit document: de valkuil zit in het
plakken, niet in de techniek.

> **Privacy:** de data bevat namen van collega's en adressen van klanten. Die
> hoort binnen Alliander te blijven. OneDrive, Teams en SharePoint zijn prima;
> een privé-clouddienst, een externe host of een publieke repository niet — ook
> niet tijdelijk.

---

## 6. Beslissingen die niet vanzelf spreken

Dit zijn de keuzes waar iemand anders anders over kan denken. Ze staan hier
zodat je weet dát ze gemaakt zijn, en waarom.

**De parser leest een blok op vorm, niet op volgorde.** Dat ziet er omslachtiger
uit dan nodig, en dat is het niet. De Instandhoudingsapp schuift zijn velden
door elkaar als het scherm smaller is: op een breed scherm staan de dagen-regel
en de uitvoeringsdatum achteraan een blok, op een laptop staan ze vooraan.
Zelfde selectie, zelfde weergave, andere tekst op het klembord. Een parser die
strikt op volgorde las, struikelde daardoor over élk blok — een collega kreeg
"385 van de 385 blokken kon niet worden herkend" en er was niets mis met zijn
data.

Twee dingen liggen nog wel vast, want dat is de kop van de kaart en die
verschuift niet: het type staat direct boven de adresregel, en de adresregel is
de enige regel met twee pijpen erin. Die regel is daarmee het ankerpunt waarop
de blokgrenzen worden bepaald. Gaat er ooit iets mis met het inlezen, kijk daar
dan eerst. `tests/parser_volgorde.js` legt dit allemaal vast.

**Beheer en Meetafspraken zijn twee aparte tabbladen, en dat is niet voor de
sier.** Ze waren één tabblad "Instellingen". Daar stonden knoppen over je data
(back-up, datamap, export) tussen knoppen die bepalen wát er gerekend wordt
(normen, blokkades, meetgaten, type-filter) — als gelijkwaardige blokjes, alsof
ze hetzelfde gewicht hadden. Dat zijn ze niet. Zet je bij *Blokkades en meten*
één vinkje uit, dan veranderen de boxplots, de normen, de werklijst én het
stagnatiesignaal mee. Vergelijk je dan volgende week met een overzicht dat je
vorige maand hebt gedeeld, dan kloppen die twee niet meer met elkaar, en niets
op het scherm vertelt je waarom.

Alles op **Meetafspraken** verandert de cijfers; alles op **Beheer** niet.
Verzet je iets bij Meetafspraken, schrijf dan op wanneer en waarom — dat is het
enige dat later nog uitlegt waarom een reeks ergens een knik heeft.

**Geblokkeerde storingen tellen niet mee in de gemeten doorlooptijd.** Een
storing die wacht op Aanleg of de aannemerij staat stil om een reden buiten het
team. Die wachttijd telt wel in kalenderdagen maar zegt niets over het eigen
tempo. Erger: de gemeten mediaan is ook de terugvalnorm als je geen streefwaarde
invult, dus blokkades maakten de norm juist soepeler bij de stappen waar ze het
meest voorkomen. Welke blokkade-redenen meetellen stel je in bij
Meetafspraken → *Blokkades en meten*.

**"Onderzoek loopt" is een twijfelgeval.** Dat is het eigen proces; dat
uitsluiten poetst echte stilstand in het onderzoek weg. Kijk of de instelling
nog past bij hoe jij wilt sturen.

**De duur per processtap wordt in werkdagen gerekend, het hele traject in
kalenderdagen.** Dat is geen slordigheid maar een keuze. Een processtap meet
hoe snel dit team werkt, en in het weekend werkt er niemand: met kalenderdagen
zou een stap die één werkdag duurt als drie meten zodra 'ie toevallig op
vrijdag valt, en dat raakt juist de stappen met een norm van één dag. Het hele
traject meet hoe lang een klant in het donker staat, en die merkt het weekend
wel degelijk.

**Metingen die over een meetgat lopen tellen standaard niet mee.** Sla je een
werkdag over, dan ziet het dashboard de statuswissels van die dag pas later en
krijgt de vorige status er al die tijd bij. Een week vakantie levert zo
metingen van negen dagen op die niets met stagnatie te maken hebben maar wel
bovenaan in de boxplot komen. Bij Meetafspraken → *Meetgaten en werkdagen* zie
je je eigen gaten en de dekking, en kun je de uitsluiting uitzetten.

**De norm is 12 dagen voor het hele traject** (10 werkdagen), verdeeld over de
zes statussen. Die verdeling telt op tot 12: blijft elke stap binnen zijn deel,
dan haalt het traject het vanzelf. Aan te passen bij
Meetafspraken → *Doorlooptijd-normen*.

**Regio-indeling:** ZZE9A/B en ZZE10A/B zijn Haarlem, ZZE5 t/m ZZE8 zijn Leiden,
de rest is Overig.

**Het type-filter bepaalt wat meetelt.** Alleen subklachten die in
Meetafspraken → *Welke subklachten tellen mee* zijn aangevinkt, tellen mee in
de cijfers. De rest blijft overal buiten — geen tegel, geen boxplot, geen
werklijst — en daar krijg je verder geen signaal over. Die kaart laat daarom
elke subklacht zien die ooit in een plaksel heeft gestaan, wat niet meetelt
bovenaan, met het aantal orders dat je daarmee bent misgelopen. Eén klik haalt
'm alsnog binnen.

Kijk daar dus even wanneer je een kwartaal- of jaaroverzicht maakt. De
subklacht komt in de Instandhoudingsapp uit een keuzemenu, dus er zitten geen
tikfouten tussen: duikt er een onbekende op, dan is er een keuze aan dat menu
toegevoegd, en dan is het aan jou of dat werk meetelt.

**De werklijst is de voordeur.** Alles wat om actie vraagt staat op Data in één
lijst, met de reden erbij. Wat je hebt afgehandeld markeer je daar als gezien,
opgepakt of geparkeerd; dan verdwijnt het uit de lijst. Een parkering loopt
altijd af, en een markering vervalt automatisch als de storing van status
verandert — je kunt dus niets per ongeluk voorgoed wegstoppen.

---

## 7. Als je iets wilt veranderen

De code is gewoon JavaScript, HTML en CSS. Geen framework, geen buildstap, geen
pakketten. Je kunt een bestand openen, iets aanpassen en de pagina verversen.

**Welk bestand is wat:**

| Bestand | Wat het is |
|---|---|
| `index.html` | Het casco: de zeven tabbladen en alle kaarten als lege bakjes. Hier staat geen logica. |
| `app.js` | Alles wat rekent en tekent. Eén bestand, met secties die beginnen met `/* ---------- Naam ---------- */`. |
| `style.css` | De opmaak. |
| `export-template.js` | **Gegenereerd — niet met de hand aanpassen.** Bevat index.html, style.css en app.js als tekst, voor de knop *Delen met je team*. |
| `nus-dashboard.html` | **Gegenereerd — niet met de hand aanpassen.** Het hele dashboard in één bestand; dit is wat je doorgeeft. |
| `scripts/build-export-template.js` | Maakt die twee bestanden. Draai dit na elke wijziging. |
| `tests/` | De Playwright-tests, met een eigen README. |
| `tools/maptest.html` | Losse testpagina voor de maptoegang (zie hoofdstuk 8). |

Dat de twee gegenereerde bestanden in Git staan is een keuze: daardoor levert
`git pull` meteen een werkend `nus-dashboard.html` op, zonder Node. Ze zijn
samen ruim anderhalve MB; dat is de prijs.

**Twee dingen die je niet mag vergeten:**

1. **Na elke wijziging aan `index.html`, `style.css` of `app.js`:**
   ```
   node scripts/build-export-template.js
   ```
   Zonder die stap werkt de export voor de werkvoorbereiders nog met de oude
   versie. Dat merk je niet totdat iemand iets mist.

2. **Draai de tests.**
   ```
   node tests/alles.js
   ```
   Dat duurt zo'n drie minuten en eindigt met `22 van 22 tests goed`. Ze openen
   het dashboard in een echte browser, plakken data en rekenen de uitkomsten na
   met de hand. Verschillende echte fouten zijn hierdoor gevonden en niet door
   te lezen — ook fouten die er bij het lezen volkomen onschuldig uitzagen.

De code bevat ongebruikelijk veel commentaar, en dat is met opzet: het legt
steeds uit *waarom* iets zo is, niet wat de regel doet. Bij twijfel is dat
commentaar meestal het antwoord.

---

## 8. Open punten

Dingen die bekend zijn en nog niet opgelost:

- **De team-export groeit mee met de historie.** Het gedeelde HTML-bestand bakt
  alle momentopnamen in. Na een jaar is dat tientallen MB's. Op termijn moet de
  export beperkt worden tot een recent venster.
- **Of de maptoegang een herstart van de browser overleeft is nog niet
  vastgesteld.** Zo niet, dan kost het één klik per keer dat je de browser
  opstart. `tools/maptest.html` is de losse testpagina waarmee je dat op een
  werkplek kunt nagaan: doe stap 2, sluit de browser helemaal af (alle
  vensters), open opnieuw en doe stap 3.
---

## 9. Wat er eerder is geprobeerd

**SharePoint-synchronisatie heeft bestaan en is verwijderd.** Een eerdere versie
kon blokkade-redenen delen via een JSON-bestand in een SharePoint-bibliotheek:
lezen en schrijven via de REST API met `credentials: 'same-origin'`, inclusief
het form digest-token dat SharePoint bij schrijfacties eist, en per order
bijwerken zodat twee mensen elkaar niet overschreven.

Het is er in augustus 2026 uitgehaald (commit `5473995`), en de reden is
belangrijk als je ooit over delen nadenkt: **het kon niet werken zolang het
dashboard via `file://` wordt geopend.** Een `fetch()` naar een https-site
vanaf een lokaal bestand wordt door de browser geblokkeerd. De code zette
zichzelf daarom uit, en stond dus altijd uit.

Dat is iets anders dan "het werkte niet". Het is nooit geprobeerd. Wordt het
dashboard ooit *vanaf* de SharePoint-site geopend in plaats van als lokaal
bestand, dan vervalt dat bezwaar: dan klopt de oorsprong, stuurt de browser de
bestaande Alliander-aanmelding mee, en is er geen enkele inlogcode nodig.

**Rechtstreeks uit de ISH lezen is uitgezocht.** De vraag "kan dat plakwerk
niet automatisch?" krijg je vroeg of laat. Hij is uitgezocht: er is onderzoek
gedaan naar de OData-service achter de Instandhoudingsapp, met een werkend
prototype (een Tampermonkey-script en een bookmarklet) dat die service
daadwerkelijk uitleest, en met gemeten uitkomsten over wat de browser wel en
niet toestaat.

Het is in december 2026 uit de map gehaald omdat het geen onderdeel van het
dashboard was en de overdracht alleen rommelig maakte. Het is niet verloren:
begin bij de README in die map als de vraag opnieuw gesteld wordt.

```
git show 059d1e6:tools/ish-koppeling/README.md
git checkout 059d1e6 -- tools/ish-koppeling/
```

De oude code van de SharePoint-synchronisatie is terug te vinden met:

```
git show 5473995^:app.js
```

Daar zitten de functies `spGetDigest`, `spGetFileContent`, `spUpdateSharedFile`
en de instellingenkaart die erbij hoorde.
