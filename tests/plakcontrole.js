// Alles wat niet in een plaksel staat, geldt als opgelost. Dat is de hele
// meetmethode, en het is ook de zwakke plek: plak je per ongeluk een halve
// lijst, dan boekt het dashboard de ontbrekende helft als afgehandeld, en dat
// zit meteen in de doorlooptijden, de boxplot en de lichtingen.
//
// Er zat al een controle op, maar pas onder de 40% — je moest dus bijna
// tweederde kwijt zijn voordat er iets gebeurde, en een plaksel waarin de
// hélft ontbrak ging er geruisloos doorheen. Nu 25%, en er is een terugknop
// voor het geval je de waarschuwing wegklikt of het pas later merkt.
//
// Deze test bewaakt allebei: waar de grens precies ligt, en dat terugdraaien
// echt de oude stand teruggeeft.
const { chromium } = require('playwright');

const OV = 'Stra[a]t[en] zonder OV Infra';
const blok = (o) => `${OV}
Leiden | Teststraat ${String(o).slice(-2)} | 2312 KR
Order:
${o}
Asset:
${String(o).slice(-7)}-EL
MSR
Piet Poot
Marc van Veen
Nog 20 dagen
Datum uitvoering onbekend`;
const lijst = (n) => 'Nieuw\n' + Array.from({ length: n }, (_, i) => blok(9940000000 + i)).join('\n');

(async () => {
  const errs = [];
  let fouten = 0;
  const check = (l, g, v) => {
    const ok = String(g) === String(v);
    if (!ok) fouten++;
    console.log(`${ok ? 'OK ' : '!! '} ${l}: ${g}${ok ? '' : ` (verwacht ${v})`}`);
  };

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });

  // De waarschuwing is een echte confirm(). Hem opvangen in plaats van blind
  // accepteren is het halve punt van deze test: een vorige versie van dit
  // onderzoek klikte hem weg en concludeerde dat er geen controle wás.
  let dialoog = null;
  let antwoord = true;
  page.on('dialog', async d => { dialoog = d.message(); antwoord ? await d.accept() : await d.dismiss(); });

  await page.goto('file:///home/user/WV_dahsboard/index.html');
  await page.waitForTimeout(700);
  await page.click('.tab-btn[data-tab="meetafspraken"]');
  await page.fill('#new-type-input', OV);
  await page.click('#add-type-btn');
  await page.waitForTimeout(200);

  const plak = async (n, datum) => {
    dialoog = null;
    await page.click('.tab-btn[data-tab="invoer"]');
    await page.fill('#paste-input', lijst(n));
    await page.waitForTimeout(300);
    await page.fill('#week-date', datum);
    await page.click('#process-btn');
    await page.waitForTimeout(400);
    return dialoog;
  };
  const terugNaarTwee = () => page.evaluate(async () => {
    const s = await loadSnapshots();
    while (s.length > 2) s.pop();
    await saveSnapshots(s); state.snapshots = s;
  });

  console.log('--- twee gewone dagen van 40 ---');
  check('geen waarschuwing bij de eerste', await plak(40, '2026-12-07') ? 'wel' : 'geen', 'geen');
  check('en niet bij de tweede', await plak(40, '2026-12-08') ? 'wel' : 'geen', 'geen');

  console.log('\n--- waar ligt de grens? ---');
  for (const [n, verwacht] of [[36, 'geen'], [31, 'geen'], [30, 'waarschuwing'], [20, 'waarschuwing'], [6, 'waarschuwing']]) {
    await terugNaarTwee();
    const d = await plak(n, '2026-12-09');
    check(`${n} van 40 (${Math.round((1 - n / 40) * 100)}% weg)`, d ? 'waarschuwing' : 'geen', verwacht);
  }

  console.log('\n--- een kleine lijst levert geen gezeur op ---');
  // Onder de vijf orders verschil zegt een percentage niets.
  await page.evaluate(() => idbDelete('nusdash_snapshots_v1'));
  await page.reload(); await page.waitForTimeout(800);
  await plak(6, '2026-12-07');
  check('van 6 naar 3 geeft geen waarschuwing', await plak(3, '2026-12-08') ? 'wel' : 'geen', 'geen');

  console.log('\n--- weigeren slaat niets op ---');
  await page.evaluate(() => idbDelete('nusdash_snapshots_v1'));
  await page.reload(); await page.waitForTimeout(800);
  await plak(40, '2026-12-07');
  antwoord = false;
  await plak(10, '2026-12-08');
  antwoord = true;
  check('nog steeds één plakactie opgeslagen', await page.evaluate(() => state.snapshots.length), 1);
  check('en die heeft nog zijn 40 regels', await page.evaluate(() => state.snapshots[0].storingen.length), 40);

  console.log('\n--- en anders draai je hem terug ---');
  await plak(10, '2026-12-08');
  check('het foute plaksel staat erin', await page.evaluate(() => state.snapshots.length), 2);
  const regel = await page.$eval('#laatste-plakactie', e => e.textContent.replace(/\s+/g, ' ').trim());
  console.log('    ' + regel);
  check('de terugknop noemt het aantal regels', /10/.test(regel), true);
  await page.click('#plakactie-terug');
  await page.waitForTimeout(700);
  check('de plakactie is weg', await page.evaluate(() => state.snapshots.length), 1);
  check('de oude stand staat er weer', await page.evaluate(() => state.snapshots[0].storingen.length), 40);
  check('en dat is ook echt opgeslagen',
    await page.evaluate(async () => (await loadSnapshots()).length), 1);

  console.log('\n--- de allerlaatste terugdraaien geeft een leeg dashboard ---');
  await page.click('#plakactie-terug');
  await page.waitForTimeout(700);
  check('niets meer opgeslagen', await page.evaluate(() => state.snapshots.length), 0);
  check('en het lege scherm staat er', await page.$eval('#dashboard-empty', e => !e.classList.contains('hidden')), true);
  check('de terugknop is verdwenen', await page.$$eval('#plakactie-terug', e => e.length), 0);

  console.log('\n--- in de gedeelde export bestaat die knop niet ---');
  await plak(40, '2026-12-07');
  await page.click('.tab-btn[data-tab="beheer"]');
  await page.waitForTimeout(400);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#export-static-btn')]);
  const pad = require('path').join(require('os').tmpdir(), 'export-plakcontrole.html');
  await dl.saveAs(pad);
  const exp = await browser.newPage();
  await exp.goto('file://' + pad);
  await exp.waitForTimeout(800);
  check('export: geen terugknop', await exp.$$eval('#plakactie-terug', e => e.length), 0);
  check('export: en geen regel erover', await exp.$eval('#laatste-plakactie', e => e.textContent.trim()), '');
  await exp.close();

  check('zonder paginafouten', errs.join(' ') || 'geen', 'geen');
  await browser.close();
  console.log(fouten === 0 ? '\nALLES GOED' : `\n${fouten} controle(s) mislukt`);
  process.exit(fouten === 0 ? 0 : 1);
})();
