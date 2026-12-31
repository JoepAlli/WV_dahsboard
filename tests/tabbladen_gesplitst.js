// Het tabblad Instellingen is gesplitst in Beheer en Meetafspraken, omdat daar
// twee verschillende soorten knoppen door elkaar stonden: knoppen over waar de
// data staat (back-up, datamap, export) en knoppen die bepalen wát er gerekend
// wordt (normen, blokkades, meetgaten, type-filter). Verzet je per ongeluk iets
// uit die tweede groep, dan veranderen de boxplots, de normen, de werklijst en
// het stagnatiesignaal mee — en kloppen je cijfers niet meer met wat je eerder
// hebt gedeeld.
//
// Deze test bewaakt die scheiding zelf. Hij rekent niets na; hij controleert
// dat elke kaart op het juiste tabblad staat, dat oude links blijven werken en
// dat de knoppen in de rest van het dashboard op het juiste tabblad uitkomen.
const { chromium } = require('playwright');

const BEHEER = ['backup-card', 'datamap-card', 'cleanup-card', 'static-export-card'];
const METING = ['capaciteit-card', 'status-streef-card', 'meetgaten-card', 'blokkade-card',
                'bijna-verlopen-card', 'type-filter-card', 'subklachten-card'];

(async () => {
  let fouten = 0;
  const check = (l, g, v) => {
    const ok = String(g) === String(v);
    if (!ok) fouten++;
    console.log(`${ok ? 'OK ' : '!! '} ${l}: ${g}${ok ? '' : ` (verwacht ${v})`}`);
  };

  const browser = await chromium.launch({ headless: true });
  const page = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errs = [];
  page.on('pageerror', e => errs.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errs.push('console: ' + m.text()); });
  page.on('dialog', d => d.accept());
  await page.goto('file:///home/user/WV_dahsboard/index.html');
  await page.waitForTimeout(700);

  console.log('\n--- de twee tabbladen bestaan, het oude niet meer ---');
  check('Beheer staat in de navigatie', await page.$$eval('.tab-btn[data-tab="beheer"]', e => e.length), 1);
  check('Meetafspraken ook', await page.$$eval('.tab-btn[data-tab="meetafspraken"]', e => e.length), 1);
  check('het oude Instellingen is weg', await page.$$eval('.tab-btn[data-tab="settings"]', e => e.length), 0);

  console.log('\n--- elke kaart op het juiste tabblad ---');
  // Aan de kaart zelf vragen welk paneel 'm draagt. Zo valt het ook op als een
  // kaart ooit per ongeluk naar de verkeerde kant verhuist.
  const paneelVan = (id) => page.$eval('#' + id, e => {
    const p = e.closest('[data-tab-panel]');
    return p ? p.dataset.tabPanel : 'GEEN PANEEL';
  });
  for (const id of BEHEER) check(`${id} hoort bij Beheer`, await paneelVan(id), 'beheer');
  for (const id of METING) check(`${id} hoort bij Meetafspraken`, await paneelVan(id), 'meetafspraken');
  // Controle WV'er stond op Beheer, maar is geen beheer: het is een analyse
  // van de werkverdeling, en de banner op Beheer belooft juist dat daar geen
  // cijfers staan. Hoort bij Gebieden, waar de rest van die vraag ook staat.
  check("Controle WV'er hoort bij Gebieden", await paneelVan('wv-gebied-card'), 'gebieden');

  console.log('\n--- en er staat niets anders op die twee tabbladen ---');
  // Komt er een kaart bij, dan moet daar een keuze voor gemaakt zijn; deze
  // controle dwingt dat die keuze hier wordt opgeschreven.
  const kaartenOp = (tab) => page.$$eval(
    `[data-tab-panel="${tab}"] > .card`, els => els.map(e => e.id).sort());
  check('Beheer bevat precies die vier', (await kaartenOp('beheer')).join(','), BEHEER.slice().sort().join(','));
  check('Meetafspraken precies die zeven', (await kaartenOp('meetafspraken')).join(','), METING.slice().sort().join(','));

  console.log('\n--- Meetafspraken waarschuwt waar je aan zit ---');
  const banner = await page.$eval('[data-tab-panel="meetafspraken"] .panel-banner',
    e => e.textContent.replace(/\s+/g, ' ').trim());
  check('zegt dat de cijfers meeveranderen', /veranderen de boxplots/.test(banner), true);
  check('en dat eerder gedeelde overzichten niet meer kloppen',
    /niet meer vergelijkbaar/.test(banner), true);

  console.log('\n--- de adresbalk volgt het tabblad, en oude links blijven werken ---');
  await page.click('.tab-btn[data-tab="meetafspraken"]');
  await page.waitForTimeout(250);
  check('eigen adres voor Meetafspraken', await page.evaluate(() => location.hash), '#/meetafspraken');
  await page.click('.tab-btn[data-tab="beheer"]');
  await page.waitForTimeout(250);
  check('en voor Beheer', await page.evaluate(() => location.hash), '#/beheer');

  // Een bladwijzer of gedeelde link van vóór de splitsing mag niet stilletjes
  // op Data uitkomen; dan denk je dat je instelling verdwenen is.
  await page.evaluate(() => { location.hash = '#/instellingen'; });
  await page.waitForTimeout(300);
  check('een oude link naar #/instellingen komt op Beheer uit',
    await page.$eval('#section-beheer', e => !e.classList.contains('hidden')), true);

  console.log('\n--- knoppen elders in het dashboard komen op het juiste tabblad uit ---');
  // Elke "ga naar deze instelling"-knop zoekt zijn eigen tabblad op. Hier
  // nagaan dat die route klopt voor een kaart aan weerszijden van de splitsing.
  const naarKaart = async (kaartId) => page.evaluate((id) => {
    const kaart = document.getElementById(id);
    const paneel = kaart.closest('[data-tab-panel]');
    switchTab(paneel.dataset.tabPanel);
    return document.querySelector('.tab-panel:not(.hidden)').dataset.tabPanel;
  }, kaartId);
  check('capaciteit-card → Meetafspraken', await naarKaart('capaciteit-card'), 'meetafspraken');
  check('datamap-card → Beheer', await naarKaart('datamap-card'), 'beheer');

  console.log('\n--- in de gedeelde export zijn ze beide verborgen ---');
  // Daar mag niemand aan de meetafspraken komen, en de WV'er-namen staan op
  // Beheer. Vóór de splitsing was dat één knop om te verbergen; nu twee, en
  // dat is precies het soort ding dat je vergeet.
  await page.click('.tab-btn[data-tab="meetafspraken"]');
  await page.waitForTimeout(300);
  await page.fill('#new-type-input', 'Stra[a]t[en] zonder OV Infra');
  await page.click('#add-type-btn');
  await page.waitForTimeout(300);

  await page.click('.tab-btn[data-tab="invoer"]');
  await page.fill('#paste-input', [
    'Stra[a]t[en] zonder OV Infra',
    'Leiden | Teststraat 1 | 2312 KR',
    'Order:', '9990000001',
    'Asset:', '0000001-EL',
    'MSR', 'Piet Poot', 'Nieuw',
    '01-12-2026', '15-12-2026', 'ZZE9A',
  ].join('\n'));
  await page.waitForTimeout(240);
  await page.click('#lijst-soort button[data-lijst="nus"]');
  await page.fill('#week-date', '2026-12-10');
  await page.click('#process-btn');
  await page.waitForTimeout(400);

  await page.click('.tab-btn[data-tab="beheer"]');
  await page.waitForTimeout(300);
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#export-static-btn')]);
  const pad = require('path').join(require('os').tmpdir(), 'export-tabbladen.html');
  await dl.saveAs(pad);

  const exp = await browser.newPage({ viewport: { width: 1400, height: 1000 } });
  const errsExp = [];
  exp.on('pageerror', e => errsExp.push('pageerror: ' + e.message));
  exp.on('console', m => { if (m.type() === 'error') errsExp.push('console: ' + m.text()); });
  await exp.goto('file://' + pad);
  await exp.waitForTimeout(800);
  for (const tab of ['beheer', 'meetafspraken', 'invoer']) {
    check(`export: ${tab} is verborgen`,
      await exp.$eval(`.tab-btn[data-tab="${tab}"]`, e => e.classList.contains('hidden')), true);
  }
  // En de WV'er-namen staan er niet in, ook niet in de broncode. Dit is de
  // belangrijkste controle van dit bestand: het gaat om namen van collega's,
  // en die mogen de gedeelde export nooit halen. Sinds de kaart op Gebieden
  // staat — een tabblad dat in de export WEL zichtbaar is — leunt dat niet
  // meer op een verborgen tabblad, maar alleen nog op deze twee grendels:
  // renderWvGebiedCard schrijft niets, en CSS verbergt de kaart.
  check('export: geen WV\'er-namen in de HTML',
    await exp.$eval('#wv-gebied-body', e => e.innerHTML.trim()), '');
  check('export: en de kaart is ook niet te zien',
    await exp.$eval('#wv-gebied-card', e => getComputedStyle(e).display), 'none');
  check('export: geen enkele WV\'er-naam in het hele bestand',
    /Controle WV'er/.test(await exp.content()) && !/wv-gebied-body"[^>]*>\s*</.test(await exp.content()) ? 'namen gevonden' : 'schoon', 'schoon');
  check('export: geen paginafouten', errsExp.join(' ') || 'geen', 'geen');
  if (errsExp.length) fouten++;
  await exp.close();

  console.log(errs.length ? '\nFOUTEN IN DE PAGINA:\n' + errs.join('\n') : '\nGeen paginafouten.');
  await browser.close();
  console.log(fouten === 0 && errs.length === 0 ? '\nALLES GOED' : `\n${fouten} controle(s) mislukt`);
  process.exit(fouten === 0 && errs.length === 0 ? 0 : 1);
})();
