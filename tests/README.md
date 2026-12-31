# Tests

Playwright-tests die het dashboard in een echte browser openen, data plakken en
de getallen narekenen. Ze horen in de repo en niet in een tijdelijke map: een
eerdere suite stond buiten de repo en is verloren gegaan bij het opschonen van
de werkmap.

Alles draaien (doe dit na elke wijziging, samen met
`node scripts/build-export-template.js`):

    NODE_PATH=/opt/node22/lib/node_modules node tests/alles.js

Dat duurt zo'n drie minuten en eindigt met `22 van 22 tests goed`. Alleen van
een mislukte test komt de uitvoer in beeld. Eén test los draaien:

    NODE_PATH=/opt/node22/lib/node_modules node tests/<bestand>.js

Playwright zoekt Chromium zelf op via `PLAYWRIGHT_BROWSERS_PATH`; leg dat pad
niet vast in een test, want het versienummer verandert bij elke update van de
omgeving en dan is de hele suite in één klap stuk. Elke
test opent `file:///home/user/WV_dahsboard/index.html`, werkt met een eigen
IndexedDB en sluit af met `ALLES GOED` of het aantal mislukte controles.

| Bestand | Wat het bewaakt |
|---|---|
| `smoke.js` | Elk tabblad tekent zonder fouten, met data erin |
| `maand_tempo.js` | Instroom per maand en de betrouwbaarheid van het benodigd tempo |
| `tempo_twee_tekorten.js` | Dat de gemeten achterstand en het tekort op capaciteit als twee verschillende dingen worden gepresenteerd |
| `zelfde_adres_en_ritlijst.js` | De melding bij meerdere orders op één adres, en de printklare ritlijst |
| `boxplot_staart.js` | Dat de staart-conclusie boven de boxplot de juiste status kiest en zwijgt bij te weinig of vlakke metingen |
| `blokkade_uitsluiten.js` | Dat geblokkeerde storingen buiten de gemeten doorlooptijd blijven, dat weggelaten metingen gemeld worden, en dat de periodekaart ook blokkades meeneemt die inmiddels zijn opgeheven |
| `liggenblijvers.js` | Dat voorbijgestreefde storingen, de lichtingen per instroommaand en de wachtrij-discipline kloppen — inclusief gelijke instroomdatums, waar een mediaanvergelijking de mist in gaat |
| `opvolging.js` | Dat markeringen de werklijsten korter maken, en vooral dat ze vanzelf vervallen bij een verlopen parkeertijd of een statuswissel |
| `werklijst.js` | Dat de vier samengevoegde bronnen één regel per storing opleveren, met alle redenen erbij en gesorteerd op de zwaarste |
| `backup_vangnet.js` | Dat de back-upherinnering onbewaarde plakacties telt, en dat het terugzetten van een oudere back-up vooraf zegt hoeveel historie je kwijtraakt |
| `datamap.js` | Dat bij het koppelen van een datamap altijd de nieuwste kant wint, dat een opvolger met een lege browser alles uit de map overneemt, en dat zonder toestemming niets kapotgaat |
| `dubbele_meldingen.js` | Dat alleen storingen die tegelijk openstonden als dubbele melding tellen, en herhaling op dezelfde plek juist niet |
| `meetgaten.js` | Dat de duur per processtap in werkdagen wordt gerekend (het weekend telt niet mee) en dat metingen over een meetgat worden weggelaten in plaats van als stagnatie te verschijnen |
| `overgangen.js` | Dat terugstappen in het proces als zodanig worden herkend, inclusief overgangen die stappen overslaan, en dat de richting per overgang klopt |
| `opstart_robuust.js` | Dat een trage of onbereikbare datamap het dashboard niet blokkeert, en dat bij een laadfout de tabbladen blijven werken met een zichtbare melding |
| `losse_pagina.js` | Dat index.html zonder de bestanden ernaast uitlegt wat er mist, in plaats van als kale half-werkende pagina te verschijnen |
| `los_bestand.js` | Dat nus-dashboard.html in zijn eentje een volwaardig dashboard is: plakken, datamap koppelen en zelf een teamexport maken, zonder buurbestanden |
| `plakcontrole.js` | Dat een plaksel waarin een kwart of meer ontbreekt een waarschuwing geeft, dat weigeren niets opslaat, en dat de laatste plakactie terug te draaien is |
| `opschonen.js` | Dat Beheer → Opschonen alleen blokkade-redenen van opgeloste storingen weggooit, en niet die van de lijst die als laatste niet geplakt was |
| `subklachten.js` | De kaart "Welke subklachten tellen mee": dat een subklacht die ooit even in een plaksel stond en daarna verdween nog steeds terug te vinden is, dat een subklacht die wel in het filter staat maar nooit is gezien ook zichtbaar en verwijderbaar blijft, en dat de knoppen niet in de gedeelde export belanden |
| `parser_volgorde.js` | Dat een blok ook gelezen wordt als de Instandhoudingsapp de velden in een andere volgorde zet — wat gebeurt op een smaller scherm — en dat de blokgrenzen dan nog steeds kloppen |
| `tabbladen_gesplitst.js` | Dat elke instellingenkaart op het juiste van de twee tabbladen staat, dat oude links naar `#/instellingen` blijven werken en dat beide tabbladen in de teamexport verborgen zijn |
| `alles.js` | Geen test, maar de loper die alle bovenstaande tests achter elkaar draait |

Schermafdrukken die een test maakt gaan naar de tijdelijke map van het systeem
(`os.tmpdir()`), nooit naar de projectmap. Een eerdere test schreef er wel een
in de projectmap, en die afbeelding van ruim een halve MB stond daarna een
half jaar in Git.
