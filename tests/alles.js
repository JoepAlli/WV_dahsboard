// Draait alle tests in deze map achter elkaar en vat samen wat er goed en
// mis is gegaan. Eén commando, zodat er na een wijziging geen test wordt
// overgeslagen:
//
//     NODE_PATH=/opt/node22/lib/node_modules node tests/alles.js
//
// De uitvoer van een geslaagde test wordt niet getoond — alleen bij een
// mislukte test komt alles in beeld, want dan wil je het juist zien.

const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const map = __dirname;
const bestanden = fs.readdirSync(map)
  .filter(n => n.endsWith('.js') && n !== 'alles.js')
  .sort();

const mislukt = [];
const start = Date.now();

for (const naam of bestanden) {
  process.stdout.write(naam.padEnd(34));
  let uitvoer = '';
  let goed = false;
  try {
    uitvoer = execFileSync(process.execPath, [path.join(map, naam)], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      timeout: 5 * 60 * 1000,
    });
    goed = /ALLES GOED/.test(uitvoer);
  } catch (e) {
    uitvoer = `${e.stdout || ''}${e.stderr || ''}${e.message || ''}`;
    goed = false;
  }
  console.log(goed ? 'GOED' : 'MISLUKT');
  if (!goed) mislukt.push({ naam, uitvoer });
}

const seconden = Math.round((Date.now() - start) / 1000);

for (const m of mislukt) {
  console.log(`\n${'='.repeat(70)}\n${m.naam}\n${'='.repeat(70)}\n${m.uitvoer.trim()}`);
}

console.log(
  `\n${bestanden.length - mislukt.length} van ${bestanden.length} tests goed` +
  ` (${seconden} seconden).`
);
if (mislukt.length) {
  console.log(`Mislukt: ${mislukt.map(m => m.naam).join(', ')}`);
}
process.exit(mislukt.length ? 1 : 0);
