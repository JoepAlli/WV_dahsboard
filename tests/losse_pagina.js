// index.html werkt alleen samen met style.css, app.js en export-template.js
// ernaast. Krijgt iemand alleen dat ene bestand doorgestuurd, of opent hij het
// in de webweergave van SharePoint of OneDrive — die alleen die ene pagina
// serveert — dan laadt de rest niet.
//
// Wat je dan ziet is erger dan een foutmelding: een pagina die er half
// uitziet, waarin alle tabbladen onder elkaar staan en niets werkt. Dan ga je
// zoeken naar een storing in het dashboard terwijl er simpelweg bestanden
// ontbreken. Deze test bewaakt dat die situatie zichzelf uitlegt.
const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const MAP = '/tmp/claude-0/losse-pagina';

(async () => {
  let fouten = 0;
  const check = (l, g, v) => {
    const ok = String(g) === String(v);
    if (!ok) fouten++;
    console.log(`${ok ? 'OK ' : '!! '} ${l}: ${g}${ok ? '' : ` (verwacht ${v})`}`);
  };

  // Een map met uitsluitend index.html erin: precies wat iemand krijgt die
  // alleen dat bestand doorgestuurd krijgt.
  fs.rmSync(MAP, { recursive: true, force: true });
  fs.mkdirSync(MAP, { recursive: true });
  fs.copyFileSync('/home/user/WV_dahsboard/index.html', path.join(MAP, 'index.html'));
  console.log('losse map bevat:', fs.readdirSync(MAP).join(', '));

  const browser = await chromium.launch({ headless: true });

  console.log('\n--- index.html zonder de bestanden ernaast ---');
  const los = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errsLos = [];
  los.on('pageerror', e => errsLos.push(e.message));
  await los.goto('file://' + path.join(MAP, 'index.html'));
  await los.waitForTimeout(600);

  const tekst = await los.$eval('body', e => e.textContent.replace(/\s+/g, ' ').trim());
  console.log('   ', tekst.slice(0, 150));
  check('er staat een duidelijke kop', /Dit dashboard mist bestanden/.test(tekst), true);
  check('met de ontbrekende bestanden erbij', /style\.css/.test(tekst) && /app\.js/.test(tekst), true);
  check('en wat je moet doen om alleen te kijken', /Vraag om het gedeelde dashboardbestand/.test(tekst), true);
  check('en wat je moet doen om ermee te werken', /Je hebt de hele map nodig/.test(tekst), true);
  check('met de SharePoint-valkuil erbij', /SharePoint of OneDrive/.test(tekst), true);

  // Zonder deze twee adressen blijft het gissen tussen "iemand heeft alleen
  // dit bestand" en "de hele map staat er, maar een webweergave zoekt de
  // buurbestanden ergens anders". Met de adressen erbij is dat in één
  // oogopslag te zien, ook op een doorgestuurde schermafbeelding.
  check('het adres van de pagina staat erbij', /Deze pagina:/.test(tekst), true);
  check('en waar de opmaak is gezocht', /Zocht de opmaak op:/.test(tekst), true);
  const adressen = await los.$eval('body', e => e.textContent);
  check('dat adres wijst naar style.css naast de pagina', /losse-pagina\/style\.css/.test(adressen), true);

  // De halve pagina eronder is weg: die is toch onbruikbaar en leidt alleen af.
  check('de kale tabbladen staan er niet meer', await los.$$eval('.tab-btn', e => e.length), 0);
  check('en het plakveld ook niet', await los.$$eval('#paste-input', e => e.length), 0);
  check('zonder paginafouten', errsLos.join(' ') || 'geen', 'geen');
  if (errsLos.length) fouten++;
  await los.close();

  console.log('\n--- en met alle bestanden erbij verandert er niets ---');
  const heel = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errsHeel = [];
  heel.on('pageerror', e => errsHeel.push(e.message));
  await heel.goto('file:///home/user/WV_dahsboard/index.html');
  await heel.waitForTimeout(800);
  const tekstHeel = await heel.$eval('body', e => e.textContent);
  check('geen melding', /Dit dashboard mist bestanden/.test(tekstHeel), false);
  check('de tabbladen staan er gewoon', await heel.$$eval('.tab-btn', e => e.length > 5), true);
  const stempelBron = await heel.$eval('#bouwstempel', e => e.textContent.trim());
  console.log('    stempel in index.html:', stempelBron);
  check('index.html noemt zich de werkversie', /werkversie/.test(stempelBron), true);
  check('en draagt geen bouwdatum', /gebouwd op/.test(stempelBron), false);
  check('en app.js heeft zich gemeld', await heel.evaluate(() => !!window.__NUSDASH_APP__), true);
  check('zonder paginafouten', errsHeel.join(' ') || 'geen', 'geen');
  if (errsHeel.length) fouten++;
  await heel.close();

  console.log('\n--- en de gedeelde export draagt alles in zich ---');
  // Die bestaat juist om los rondgestuurd te worden; daar mag de melding dus
  // nooit verschijnen, ook niet als 'ie in zijn eentje ergens staat.
  const maker = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  maker.on('dialog', d => d.accept());
  await maker.goto('file:///home/user/WV_dahsboard/index.html');
  await maker.waitForTimeout(600);
  await maker.click('.tab-btn[data-tab="settings"]');
  await maker.waitForTimeout(400);
  const [dl] = await Promise.all([maker.waitForEvent('download'), maker.click('#export-static-btn')]);
  const expPad = path.join(MAP, 'gedeeld-dashboard.html');
  await dl.saveAs(expPad);
  await maker.close();

  const exp = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  const errsExp = [];
  exp.on('pageerror', e => errsExp.push(e.message));
  await exp.goto('file://' + expPad);
  await exp.waitForTimeout(800);
  const tekstExp = await exp.$eval('body', e => e.textContent);
  check('geen melding in de export', /Dit dashboard mist bestanden/.test(tekstExp), false);
  check('de tabbladen werken daar ook', await exp.$$eval('.tab-btn', e => e.length > 5), true);
  check('zonder paginafouten', errsExp.join(' ') || 'geen', 'geen');
  if (errsExp.length) fouten++;
  await exp.close();

  await browser.close();
  console.log(fouten === 0 ? '\nALLES GOED' : `\n${fouten} controle(s) mislukt`);
  process.exit(fouten === 0 ? 0 : 1);
})();
