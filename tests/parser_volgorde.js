// De Instandhoudingsapp schuift zijn velden door elkaar als het scherm smaller
// is. Op een breed scherm staan de dagen-regel en de uitvoeringsdatum achteraan
// het blok, op een laptop staan ze vooraan — zelfde selectie, zelfde weergave,
// andere volgorde in de gekopieerde tekst.
//
// De parser las strikt op volgorde en struikelde daardoor over élk blok:
// "385 van de 385 blokken kon niet worden herkend." Je kunt niemand vragen om
// een breder scherm te kopen, dus leest de parser nu op vorm in plaats van op
// positie. Deze test legt vast dat dat zo blijft.
const { chromium } = require('playwright');

// Eén en dezelfde storing, in vier volgordes. Wat eruit komt hoort op geen
// enkel veld te verschillen.
const BREED = `Stra[a]t[en] zonder OV Infra
Amstelveen | William Boothlaan 81 | 1185 NN
Order:
8100675443
Asset:
3003736-EL
MSR
Patricia Winkels
Ibrahim Hafidi
Nog 12 dagen
Datum uitvoering onbekend`;

// Zoals het er op een laptop uit komt: dagen en datum vóór het ordernummer.
const LAPTOP = `Stra[a]t[en] zonder OV Infra
Amstelveen | William Boothlaan 81 | 1185 NN
Nog 12 dagen
Datum uitvoering onbekend
Order:
8100675443
Asset:
3003736-EL
MSR
Patricia Winkels
Ibrahim Hafidi`;

// Asset vóór order, namen tussendoor: geen volgorde die we gezien hebben, maar
// als de app morgen weer iets verschuift hoort dat ook gewoon te lezen.
const DOOREEN = `Stra[a]t[en] zonder OV Infra
Amstelveen | William Boothlaan 81 | 1185 NN
Asset:
3003736-EL
MSR
Patricia Winkels
Datum uitvoering onbekend
Ibrahim Hafidi
Order:
8100675443
Nog 12 dagen`;

const DATUM_ACHTERAAN = `Stra[a]t[en] zonder OV Infra
Amstelveen | William Boothlaan 81 | 1185 NN
Order:
8100675443
Asset:
3003736-EL
MSR
Patricia Winkels
Ibrahim Hafidi
Nog 12 dagen
20 nov. 2026 08:00`;

// Twee blokken in laptopvolgorde achter elkaar: de blokgrens moet kloppen,
// anders lekken de velden van de een in de ander.
const TWEE_LAPTOP = `Stra[a]t[en] zonder OV Infra
Amstelveen | William Boothlaan 81 | 1185 NN
Nog 12 dagen
Datum uitvoering onbekend
Order:
8100675443
Asset:
3003736-EL
MSR
Mast geen spanning Infra
Haarlem | Leonard Springerlaan 1 | 2033 TA
120 dagen verlopen
20 nov. 2026 08:00
Order:
8100630251
Asset:
3010105-EL
MSRG
BKW
Patricia Winkels
Ibrahim Hafidi`;

// Eén kapot blok mag de rest van de plaktekst niet opeten, ook niet in
// laptopvolgorde — en het hoort één foutmelding op te leveren, niet een reeks
// vervolgfouten waar niemand wijs uit wordt.
const KAPOT_DAN_GOED = `Stra[a]t[en] zonder OV Infra
Leiden | Zeven 7 | 2300 AE
Nog 4 dagen
Order:
KAPOT
Asset:
3000011-EL
MSR
OV Mof
Leiden | Acht 8 | 2300 AF
Nog 6 dagen
Order:
8100000012
Asset:
3000012-EL
MSR
Yy Zz
Ab Cd`;

(async () => {
  let fouten = 0;
  const check = (l, g, v) => {
    const ok = String(g) === String(v);
    if (!ok) fouten++;
    console.log(`${ok ? 'OK ' : '!! '} ${l}: ${g}${ok ? '' : ` (verwacht ${v})`}`);
  };

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  await page.goto('file:///home/user/WV_dahsboard/index.html');
  await page.waitForTimeout(700);

  const parse = (t) => page.evaluate(x => JSON.stringify(parseText(x)), t);

  console.log('--- dezelfde storing, andere volgorde, zelfde uitkomst ---');
  const breed = await parse(BREED);
  for (const [naam, tekst] of [['laptopvolgorde', LAPTOP], ['velden door elkaar', DOOREEN]]) {
    check(`${naam} geeft exact hetzelfde als de brede weergave`, await parse(tekst), breed);
  }

  const s = JSON.parse(breed).storingen[0];
  console.log('    gelezen:', s.order, '|', s.city, '|', s.daysLeft, 'dagen |', s.wvNaam);
  check('en er is er precies één gelezen', JSON.parse(breed).storingen.length, 1);
  check('zonder fouten', JSON.parse(breed).errors.length, 0);

  console.log('\n--- een uitvoeringsdatum als laatste regel van het blok ---');
  // De blokgrens wordt gezocht op "wat hoort niet meer bij dit blok". Een datum
  // als "20 nov. 2026 08:00" lijkt op een tellingregel ("24 Te controleren
  // onderzoeken"); wie die twee niet uit elkaar houdt, knipt het blok af vóór
  // de datum en verliest 'm zonder melding.
  const metDatum = JSON.parse(await parse(DATUM_ACHTERAAN)).storingen[0];
  check('de datum blijft behouden', metDatum.executionDateRaw, '20 nov. 2026 08:00');
  check('en wordt ook echt gelezen', String(metDatum.executionDate).slice(0, 10), '2026-11-20');

  console.log('\n--- twee blokken in laptopvolgorde ---');
  const twee = JSON.parse(await parse(TWEE_LAPTOP));
  check('allebei gelezen', twee.storingen.length, 2);
  check('zonder fouten', twee.errors.length, 0);
  check('het eerste houdt zijn eigen order', twee.storingen[0].order, '8100675443');
  check('en het tweede de zijne', twee.storingen[1].order, '8100630251');
  check('de plaats lekt niet door', twee.storingen[1].city, 'Haarlem');
  check('de vlaggen blijven bij het juiste blok', twee.storingen[0].flags.length, 0);
  check('en staan bij het blok waar ze horen', twee.storingen[1].flags.join(''), 'BKW');
  check('de dagen blijven gescheiden', `${twee.storingen[0].daysLeft}/${twee.storingen[1].daysLeft}`, '12/-120');

  console.log('\n--- een kapot blok eet de rest niet op ---');
  const herstel = JSON.parse(await parse(KAPOT_DAN_GOED));
  check('het goede blok is er gewoon', herstel.storingen.length, 1);
  check('en het is de juiste', herstel.storingen[0].order, '8100000012');
  check('met één foutmelding, niet een reeks', herstel.errors.length, 1);
  check('die zegt wat er mis is', /Ordernummer onherkenbaar/.test(herstel.errors[0].message), true);

  check('zonder paginafouten', errs.join(' ') || 'geen', 'geen');
  await browser.close();
  console.log(fouten === 0 ? '\nALLES GOED' : `\n${fouten} controle(s) mislukt`);
  process.exit(fouten === 0 ? 0 : 1);
})();
