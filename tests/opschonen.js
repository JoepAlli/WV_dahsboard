// Beheer → Opschonen gooit blokkade-redenen weg van orders die niet meer in de
// actuele lijst staan. Dat is nuttig, want anders groeit dat mapje eindeloos
// door met aantekeningen bij storingen die allang zijn afgesloten.
//
// Maar het keek naar de laatste PLAKACTIE in plaats van naar de laatste DAG.
// De dagelijkse routine is twee plakacties per dag — NUS-storingen en
// klantaanvragen — en de laatste daarvan bevat maar één van die twee lijsten.
// Wie dan opschoonde, gooide de blokkade-redenen weg van élke storing uit de
// andere lijst, terwijl die gewoon openstonden. Eén klik, geen melding, weg.
//
// Deze test bewaakt allebei de kanten: wat nog leeft blijft staan, en wat weg
// is verdwijnt ook echt.
const { chromium } = require('playwright');

const OV = 'Stra[a]t[en] zonder OV Infra';
const LEEFT_A = '9930000001';
const LEEFT_B = '9930000002';
const WEG = '9930000003'; // staat er op dag 1 wel en op dag 2 niet meer

const blok = (o) => `${OV}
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

const AANVRAAG = `1 Nieuwe klantaanvragen
Schakelen t.b.v. werkzaamheden
Leiden | Aanvraag 1 | 2300 ZZ
Order:
9930000099
Asset:
9930000-EL
MSR
Aa Bb
Cc Dd
Nog 300 dagen
Datum uitvoering onbekend`;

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
  page.on('dialog', d => d.accept());
  await page.goto('file:///home/user/WV_dahsboard/index.html');
  await page.waitForTimeout(700);

  await page.click('.tab-btn[data-tab="meetafspraken"]');
  await page.fill('#new-type-input', OV);
  await page.click('#add-type-btn');
  await page.waitForTimeout(200);

  const plak = async (tekst, datum, soort) => {
    await page.click('.tab-btn[data-tab="invoer"]');
    await page.fill('#paste-input', tekst);
    await page.waitForTimeout(300);
    await page.click(`#lijst-soort button[data-lijst="${soort}"]`);
    await page.fill('#week-date', datum);
    await page.click('#process-btn');
    await page.waitForTimeout(300);
  };

  console.log('--- dag 1: drie storingen, alledrie met een blokkade-reden ---');
  await plak('Nieuw\n' + [LEEFT_A, LEEFT_B, WEG].map(blok).join('\n'), '2026-12-15', 'nus');
  await page.evaluate(async (orders) => {
    orders.forEach(o => setOvBlockReason(o, 'aanleg'));
    await saveOvBlockStatusMap(state.ovBlockStatus);
  }, [LEEFT_A, LEEFT_B, WEG]);
  check('drie aantekeningen', await page.evaluate(() => Object.keys(state.ovBlockStatus).length), 3);

  console.log('\n--- dag 2: er is er één opgelost, en de klantaanvragen worden als laatste geplakt ---');
  await plak('Nieuw\n' + [LEEFT_A, LEEFT_B].map(blok).join('\n'), '2026-12-16', 'nus');
  await plak(AANVRAAG, '2026-12-16', 'klantaanvraag');
  // Dit is de situatie waarin het misging: de laatste plakactie van de dag
  // bevat alleen de klantaanvraag, dus daarin "bestaat" geen enkele NUS-order.
  const laatstePlak = await page.evaluate(() =>
    state.snapshots.slice().sort((a, b) => a.week.localeCompare(b.week) || a.savedAt.localeCompare(b.savedAt)).pop().storingen.length);
  check('de laatste plakactie bevat maar één storing', laatstePlak, 1);

  console.log('\n--- opschonen ---');
  const uit = await page.evaluate(() => {
    const r = cleanupOldStatusData();
    return { verwijderd: r.blockRemoved.slice().sort(), over: Object.keys(state.ovBlockStatus).sort() };
  });
  console.log('    verwijderd:', JSON.stringify(uit.verwijderd));
  console.log('    over:      ', JSON.stringify(uit.over));
  check('alleen de opgeloste storing is opgeruimd', uit.verwijderd.join(','), WEG);
  check('en de twee die nog openstaan houden hun reden', uit.over.join(','), `${LEEFT_A},${LEEFT_B}`);

  console.log('\n--- een leeg dashboard gooit niets weg ---');
  // Zonder deze grens zou een dashboard zonder data elke aantekening als
  // verouderd zien en in één klik alles wissen.
  const leeg = await page.evaluate(() => {
    const bewaard = state.snapshots;
    state.snapshots = [];
    const r = cleanupOldStatusData();
    state.snapshots = bewaard;
    return { verwijderd: r.blockRemoved.length, over: Object.keys(state.ovBlockStatus).length };
  });
  check('niets verwijderd', leeg.verwijderd, 0);
  check('en de aantekeningen staan er nog', leeg.over, 2);

  check('zonder paginafouten', errs.join(' ') || 'geen', 'geen');
  await browser.close();
  console.log(fouten === 0 ? '\nALLES GOED' : `\n${fouten} controle(s) mislukt`);
  process.exit(fouten === 0 ? 0 : 1);
})();
