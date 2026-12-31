// Het type-filter is stil. Staat een subklacht er niet in, dan telt hij
// nergens mee, en de melding op de Data-pagina kijkt alleen naar je láátste
// plaksel. Een subklacht die in week één langskwam en daarna verdween, is dus
// ongemerkt buiten elk getal gebleven — en als niemand die dag keek, weet je
// het nooit.
//
// De kaart "Alle subklachten die je ooit hebt geplakt" dicht dat gat. Deze
// test bewaakt precies dat: dat een verdwenen subklacht er wél in staat.
//
// De fixture is zo gebouwd dat de uitkomst vooraf vaststaat:
//   OV-type (telt mee)        : 2 orders, 09-12 t/m 10-12
//   Tweede type (telt mee)    : 1 order,  alleen 09-12
//   Vergeten type (telt NIET) : 1 order,  alleen 09-12  <- de verdwenen subklacht
//   Veel type (telt NIET)     : 3 orders, alleen 10-12
// Dus: 2 subklachten buiten het filter, samen 4 orders.
const { chromium } = require('playwright');

const OV = 'Stra[a]t[en] zonder OV Infra';
const TWEEDE = 'OV Mof';
const VERGETEN = 'Vergeten subklacht';
const VEEL = 'Veel voorkomend maar niet gefilterd';

const blok = (type, o) => `${type}
Leiden | Teststraat ${o.slice(-2)} | 2312 KR
Order:
${o}
Asset:
${o.slice(-7)}-EL
MSR
Piet Poot
Marc van Veen
Nog 20 dagen
Datum uitvoering onbekend`;

const DAGEN = [
  ['2026-12-09', { 'Nieuw': [
    [OV, '9920000001'], [OV, '9920000002'],
    [TWEEDE, '9920000003'],
    [VERGETEN, '9920000004'],
  ] }],
  // Het vergeten type is weg; wat erbij komt valt óók buiten het filter.
  ['2026-12-10', { 'Nieuw': [
    [OV, '9920000001'], [OV, '9920000002'],
    [VEEL, '9920000005'], [VEEL, '9920000006'], [VEEL, '9920000007'],
  ] }],
];

(async () => {
  const errs = [];
  let fouten = 0;
  const check = (l, g, v) => {
    const ok = String(g) === String(v);
    if (!ok) fouten++;
    console.log(`${ok ? 'OK ' : '!! '} ${l}: ${g}${ok ? '' : ` (verwacht ${v})`}`);
  };

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto('file:///home/user/WV_dahsboard/index.html');
  await page.waitForTimeout(700);

  await page.click('.tab-btn[data-tab="meetafspraken"]');
  // Het dashboard begint met zes standaard-subklachten in het filter. Die
  // horen er in het echt thuis, maar maken deze fixture onnavolgbaar: ze
  // leveren allemaal een regel op met streepjes ("staat in je filter, nooit
  // gezien"). Hier eerst leeghalen, zodat de getallen hieronder precies de
  // vier zijn die de fixture plakt.
  await page.evaluate(async () => { state.typeWhitelist = []; await saveTypeWhitelist([]); });
  for (const t of [OV, TWEEDE]) {
    await page.fill('#new-type-input', t);
    await page.click('#add-type-btn');
    await page.waitForTimeout(150);
  }

  for (const [datum, groepen] of DAGEN) {
    const tekst = Object.entries(groepen)
      .map(([status, rijen]) => status + '\n' + rijen.map(([t, o]) => blok(t, o)).join('\n'))
      .join('\n');
    await page.click('.tab-btn[data-tab="invoer"]');
    await page.fill('#paste-input', tekst);
    await page.waitForTimeout(300);
    await page.fill('#week-date', datum);
    await page.click('#process-btn');
    await page.waitForTimeout(260);
  }

  console.log('--- de telling, tegen de handberekening ---');
  const o = await page.evaluate(() => {
    const r = buildSubklachten();
    return { aantal: r.rijen.length, buiten: r.buiten.length, ordersBuiten: r.ordersBuiten,
             rijen: r.rijen.map(x => `${x.type}|${x.orders}|${x.eerst}|${x.laatst}|${x.telt ? 'ja' : 'nee'}`) };
  });
  o.rijen.forEach(r => console.log('   ', r));
  check('vier subklachten gezien', o.aantal, 4);
  check('waarvan twee buiten het filter', o.buiten, 2);
  check('samen vier orders die nergens meetelden', o.ordersBuiten, 4);

  console.log('\n--- de verdwenen subklacht, waar het allemaal om begon ---');
  const vergeten = o.rijen.find(r => r.startsWith('Vergeten subklacht|'));
  check('staat er nog steeds in, al is hij weg uit de lijst', !!vergeten, true);
  check('met de dag waarop hij voor het laatst te zien was', vergeten, 'Vergeten subklacht|1|2026-12-09|2026-12-09|nee');

  const ovRij = o.rijen.find(r => r.startsWith(OV + '|'));
  check('een subklacht over twee dagen telt zijn orders één keer', ovRij, `${OV}|2|2026-12-09|2026-12-10|ja`);

  console.log('\n--- wat buiten het filter valt staat bovenaan ---');
  await page.click('.tab-btn[data-tab="meetafspraken"]');
  await page.waitForTimeout(400);
  const volgorde = await page.$$eval('#type-filter-body tbody tr', els =>
    els.map(e => ({ type: e.children[0].textContent.trim(), buiten: e.classList.contains('subklacht-buiten') })));
  check('vier regels op het scherm', volgorde.length, 4);
  check('de eerste twee vallen buiten het filter', volgorde.slice(0, 2).every(r => r.buiten), true);
  check('en de laatste twee niet', volgorde.slice(2).some(r => r.buiten), false);
  check('het drukste buiten-filter type staat vooraan', volgorde[0].type, VEEL);

  const kop = await page.$eval('#type-filter-body .prognose-headline', e => e.textContent.replace(/\s+/g, ' ').trim());
  console.log('   ', kop);
  check('de kop noemt hoeveel er buiten vallen', /2 van de 4/.test(kop), true);
  check('en hoeveel orders dat zijn', /4 orders/.test(kop), true);

  console.log('\n--- één klik haalt een subklacht binnen ---');
  await page.click(`#type-filter-body .add-subklacht[data-type="${VEEL}"]`);
  await page.waitForTimeout(600);
  const na = await page.evaluate(() => {
    const r = buildSubklachten();
    return { buiten: r.buiten.length, ordersBuiten: r.ordersBuiten,
             inFilter: state.typeWhitelist.includes('Veel voorkomend maar niet gefilterd') };
  });
  check('staat nu in het type-filter', na.inFilter, true);
  check('dus nog één subklacht buiten', na.buiten, 1);
  check('en nog één order die niet meetelt', na.ordersBuiten, 1);

  console.log('\n--- en één klik haalt er ook weer een uit ---');
  // Deze knop zat vroeger op de losse chips-kaart. Nu die twee kaarten zijn
  // samengevoegd moet hij hier staan, anders is wat meetelt niet meer af te
  // zetten zonder de opslag te bewerken.
  await page.click(`#type-filter-body .verwijder-subklacht[data-type="${VEEL}"]`);
  await page.waitForTimeout(600);
  check('staat weer buiten het filter',
    await page.evaluate(() => state.typeWhitelist.includes('Veel voorkomend maar niet gefilterd')), false);
  check('en de rij staat er nog steeds', await page.$$eval('#type-filter-body tbody tr', e => e.length), 4);

  console.log('\n--- een subklacht die in het filter staat maar nooit is gezien ---');
  // Handmatig toegevoegd, of uit een tijd van vóór je eerste plaksel. Zonder
  // deze regel is hij nergens te zien en dus ook niet meer te verwijderen.
  await page.fill('#new-type-input', 'Nooit voorgekomen subklacht');
  await page.click('#add-type-btn');
  await page.waitForTimeout(600);
  const spook = await page.$$eval('#type-filter-body tbody tr', els => {
    const r = els.find(e => e.children[0].textContent.trim() === 'Nooit voorgekomen subklacht');
    return r ? { orders: r.children[2].textContent.trim(), eerst: r.children[3].textContent.trim(),
                 knop: !!r.querySelector('.verwijder-subklacht') } : null;
  });
  check('staat in de lijst', !!spook, true);
  check('met nul orders', spook && spook.orders, '0');
  check('en een streepje in plaats van een datum', spook && spook.eerst, '—');
  check('en is gewoon te verwijderen', spook && spook.knop, true);
  await page.click('#type-filter-body .verwijder-subklacht[data-type="Nooit voorgekomen subklacht"]');
  await page.waitForTimeout(600);
  check('weg uit het filter',
    await page.evaluate(() => state.typeWhitelist.includes('Nooit voorgekomen subklacht')), false);
  check('en weg uit de lijst', await page.$$eval('#type-filter-body tbody tr', e => e.length), 4);

  console.log('\n--- klantaanvragen horen er niet bij ---');
  // Die vallen met opzet buiten het type-filter; ze hier als "telt niet mee"
  // tonen zou een probleem suggereren dat er niet is.
  await page.click('.tab-btn[data-tab="invoer"]');
  await page.fill('#paste-input', `2 Nieuwe klantaanvragen
Schakelen t.b.v. werkzaamheden
Leiden | Aanvraagstraat 1 | 2300 ZZ
Order:
9920000099
Asset:
9920000-EL
MSR
Aa Bb
Cc Dd
Nog 300 dagen
Datum uitvoering onbekend`);
  await page.waitForTimeout(300);
  await page.fill('#week-date', '2026-12-11');
  await page.click('#process-btn');
  await page.waitForTimeout(400);
  const metAanvraag = await page.evaluate(() => buildSubklachten().rijen.map(r => r.type));
  check('de klantaanvraag staat er niet tussen', metAanvraag.some(t => /^Schakelen/.test(t)), false);
  check('en de rest staat er nog', metAanvraag.length, 4);

  console.log('\n--- in de gedeelde export geen knoppen ---');
  await page.click('.tab-btn[data-tab="beheer"]');
  await page.waitForTimeout(400);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#export-static-btn')]);
  const pad = require('path').join(require('os').tmpdir(), 'export-subklachten.html');
  await dl.saveAs(pad);
  const exp = await browser.newPage({ viewport: { width: 1500, height: 1100 } });
  const errsExp = [];
  exp.on('pageerror', e => errsExp.push('pageerror: ' + e.message));
  exp.on('console', m => { if (m.type() === 'error') errsExp.push('console: ' + m.text()); });
  await exp.goto('file://' + pad);
  await exp.waitForTimeout(800);
  check('export: dezelfde telling', await exp.evaluate(() => buildSubklachten().rijen.length), 4);
  check('export: maar niets om op te klikken', await exp.$$eval('#type-filter-body .add-subklacht', e => e.length), 0);
  check('export: ook niets om uit te zetten', await exp.$$eval('#type-filter-body .verwijder-subklacht', e => e.length), 0);
  check('export: geen paginafouten', errsExp.join(' ') || 'geen', 'geen');
  if (errsExp.length) fouten++;
  await exp.close();

  console.log(errs.length ? '\nFOUTEN IN DE PAGINA:\n' + errs.join('\n') : '\nGeen paginafouten.');
  await browser.close();
  console.log(fouten === 0 && errs.length === 0 ? '\nALLES GOED' : `\n${fouten} controle(s) mislukt`);
  process.exit(fouten === 0 && errs.length === 0 ? 0 : 1);
})();
