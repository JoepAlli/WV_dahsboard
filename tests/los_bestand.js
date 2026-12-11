// nus-dashboard.html is het hele dashboard in één bestand. Bedoeld om door te
// geven: geen map, geen buurbestanden, niets dat kan ontbreken. Dat is de
// route voor de overdracht en voor een collega die meewerkt.
//
// Het is nadrukkelijk GEEN bekijk-alleen export (daarvoor is "Delen met je
// team"). Deze test bewaakt dat het verschil ook echt zo werkt: een
// volwaardig dashboard met eigen opslag, dat kan plakken, markeren, aan een
// datamap gekoppeld worden, én zelf weer een teamexport kan maken. Dat
// laatste is geen luxe: een opvolger die niets kan delen heeft een halve tool.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const MAP = '/tmp/claude-0/los-bestand';
const OV = 'Stra[a]t[en] zonder OV Infra';
const blok = (o) => `${OV}
Leiden | Teststraat ${o.slice(-2)} | 2312 KR
Order:
${o}
Asset:
${o.slice(-7)}-EL
MSR
Piet Poot
Marc van Veen
Nog 90 dagen
Datum uitvoering onbekend`;

(async () => {
  let fouten = 0;
  const check = (l, g, v) => {
    const ok = String(g) === String(v);
    if (!ok) fouten++;
    console.log(`${ok ? 'OK ' : '!! '} ${l}: ${g}${ok ? '' : ` (verwacht ${v})`}`);
  };

  // In een eigen lege map zetten: zo staat vast dat er niets uit de
  // projectmap wordt meegeleend.
  fs.rmSync(MAP, { recursive: true, force: true });
  fs.mkdirSync(MAP, { recursive: true });
  fs.copyFileSync('/home/user/WV_dahsboard/nus-dashboard.html', path.join(MAP, 'nus-dashboard.html'));
  console.log('map bevat:', fs.readdirSync(MAP).join(', '));

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1500, height: 1000 }, acceptDownloads: true });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto('file://' + path.join(MAP, 'nus-dashboard.html'));
  await page.waitForTimeout(900);

  console.log('\n--- het opent als een volwaardig dashboard ---');
  check('geen melding over ontbrekende bestanden',
    /Dit dashboard mist bestanden/.test(await page.$eval('body', e => e.textContent)), false);
  check('de opmaak is geladen',
    await page.evaluate(() => !!getComputedStyle(document.documentElement).getPropertyValue('--surface-1').trim()), true);
  check('en de code ook', await page.evaluate(() => !!window.__NUSDASH_APP__), true);
  // Dit is het verschil met de teamexport: daar staat isStaticExport aan en
  // zijn Invoer en Instellingen verborgen.
  check('het is geen bekijk-alleen export', await page.evaluate(() => isStaticExport), false);
  check('dus het tabblad Invoer is er', await page.$eval('.tab-btn[data-tab="invoer"]', e => !e.classList.contains('hidden')), true);
  check('en Instellingen ook', await page.$eval('.tab-btn[data-tab="settings"]', e => !e.classList.contains('hidden')), true);

  console.log('\n--- het stempel zegt welke versie dit is ---');
  // Zonder dit kan niemand zien of de kopie in de gedeelde map nog de laatste
  // is; dat merk je dan pas als iemand iets mist dat er allang in zit.
  const stempel = await page.$eval('#bouwstempel', e => e.textContent.trim());
  console.log('   ', stempel);
  check('het losse bestand draagt een bouwdatum', /^gebouwd op \d{1,2} \w{3} \d{4} om \d{2}:\d{2}/.test(stempel), true);
  check('en is niet als werkversie gemerkt', /werkversie/.test(stempel), false);

  console.log('\n--- en je kunt er gewoon mee werken ---');
  await page.click('.tab-btn[data-tab="settings"]');
  await page.fill('#new-type-input', OV);
  await page.click('#add-type-btn');
  await page.waitForTimeout(250);
  for (const datum of ['2026-12-09', '2026-12-10']) {
    await page.click('.tab-btn[data-tab="invoer"]');
    await page.fill('#paste-input', 'ZZE5A\n' + ['9830000001', '9830000002'].map(blok).join('\n'));
    await page.waitForTimeout(300);
    await page.fill('#week-date', datum);
    await page.click('#process-btn');
    await page.waitForTimeout(280);
  }
  check('plakken werkt', await page.evaluate(() => state.snapshots.length), 2);
  await page.click('.tab-btn[data-tab="data"]');
  await page.waitForTimeout(600);
  check('en de data staat op het scherm', await page.$$eval('#table-all tbody tr', e => e.length), 2);
  check('de tabbladen werken', await (async () => {
    await page.click('.tab-btn[data-tab="prognose"]');
    await page.waitForTimeout(350);
    return page.$eval('#section-prognose', e => !e.classList.contains('hidden'));
  })(), true);

  console.log('\n--- de datamap is er ook, dat is de route voor de overdracht ---');
  await page.click('.tab-btn[data-tab="settings"]');
  await page.waitForTimeout(400);
  check('de kaart Datamap staat er', await page.$eval('#datamap-card', e => !e.classList.contains('hidden')), true);
  check('met een knop om een map te kiezen', await page.$$eval('#datamap-koppel-btn', e => e.length), 1);

  console.log('\n--- en het kan zelf een teamexport maken ---');
  // Zonder dit zou een opvolger niets kunnen delen met de werkvoorbereiders.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#export-static-btn')]);
  const expPad = path.join(MAP, 'gedeeld.html');
  await dl.saveAs(expPad);
  const grootte = Math.round(fs.statSync(expPad).size / 1024);
  console.log('    export is', grootte, 'KB');
  check('er komt een bestand uit', grootte > 100, true);

  const exp = await browser.newPage({ viewport: { width: 1500, height: 1000 } });
  const errsExp = [];
  exp.on('pageerror', e => errsExp.push('pageerror: ' + e.message));
  exp.on('console', m => { if (m.type() === 'error') errsExp.push('console: ' + m.text()); });
  await exp.goto('file://' + expPad);
  await exp.waitForTimeout(700);
  check('export: de data zit erin', await exp.$eval('[data-stat-key="totaal"] .value', e => +e.textContent.trim()), 2);
  check('export: en die is wél bekijk-alleen', await exp.evaluate(() => isStaticExport), true);
  check('export: geen paginafouten', errsExp.join(' ') || 'geen', 'geen');
  if (errsExp.length) fouten++;
  await exp.close();

  console.log('\n--- overstappen vanaf index.html kost geen data ---');
  // Belangrijk voor de overdracht: een file://-pagina deelt zijn opslag met
  // andere lokale bestanden in hetzelfde browserprofiel. Wie op zijn eigen
  // laptop van index.html naar nus-dashboard.html gaat, vindt zijn historie
  // dus gewoon terug en hoeft niets te importeren.
  const ctx = await browser.newContext();
  const een = await ctx.newPage();
  een.on('dialog', d => d.accept());
  await een.goto('file:///home/user/WV_dahsboard/index.html');
  await een.waitForTimeout(700);
  await een.click('.tab-btn[data-tab="settings"]');
  await een.fill('#new-type-input', OV);
  await een.click('#add-type-btn');
  await een.waitForTimeout(250);
  await een.click('.tab-btn[data-tab="invoer"]');
  await een.fill('#paste-input', 'ZZE5A\n' + ['9840000001', '9840000002', '9840000003'].map(blok).join('\n'));
  await een.waitForTimeout(350);
  await een.fill('#week-date', '2026-12-10');
  await een.click('#process-btn');
  await een.waitForTimeout(400);
  const viaIndex = await een.evaluate(() => state.snapshots.length);

  await een.goto('file://' + path.join(MAP, 'nus-dashboard.html'));
  await een.waitForTimeout(900);
  check('dezelfde opgeslagen updates na de overstap', await een.evaluate(() => state.snapshots.length), viaIndex);
  check('en hetzelfde type-filter',
    await een.evaluate(() => state.typeWhitelist.includes('Stra[a]t[en] zonder OV Infra')), true);
  await ctx.close();

  console.log('\n--- blijft werken na herladen ---');
  await page.reload();
  await page.waitForTimeout(900);
  check('de data staat er nog', await page.evaluate(() => state.snapshots.length), 2);
  check('zonder paginafouten', errs.join(' ') || 'geen', 'geen');
  if (errs.length) fouten++;

  await page.close();
  await browser.close();
  console.log(fouten === 0 ? '\nALLES GOED' : `\n${fouten} controle(s) mislukt`);
  process.exit(fouten === 0 ? 0 : 1);
})();
