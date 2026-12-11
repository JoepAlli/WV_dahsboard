#!/usr/bin/env node
// Regenereert export-template.js vanuit app.js, style.css en de <body>-structuur
// van index.html. Draai dit opnieuw na elke wijziging aan een van die drie
// bestanden, zodat "Exporteer interactief dashboard" (in Instellingen) altijd
// een actuele, werkende kopie van het dashboard genereert.
//
// Waarom dit nodig is: een file://-pagina mag geen fetch() doen op buurbestanden
// (de browser blokkeert dat), dus kan de export-knop de inhoud van app.js/style.css
// niet ophalen op het moment van klikken. In plaats daarvan wordt die inhoud hier,
// tijdens het bouwen, al ingebakken als losse JS-stringconstanten die normaal
// gewoon via <script src="export-template.js"> worden meegeladen.
const fs = require('fs');
const path = require('path');

const rootDir = path.join(__dirname, '..');
const appJs = fs.readFileSync(path.join(rootDir, 'app.js'), 'utf8');
const css = fs.readFileSync(path.join(rootDir, 'style.css'), 'utf8');
const html = fs.readFileSync(path.join(rootDir, 'index.html'), 'utf8');

const bodyMatch = html.match(/<body>([\s\S]*)<\/body>/);
if (!bodyMatch) throw new Error('Kon <body>...</body> niet vinden in index.html');
const shell = bodyMatch[1].replace(/<script[^>]*\ssrc=["'][^"']*["'][^>]*><\/script>\s*/gi, '');

// Het bouwstempel. Zonder dit kan niemand zien of de kopie in de gedeelde map
// nog de laatste is — en dat merk je pas als iemand iets mist dat er allang in
// zit. index.html houdt zijn eigen tekst ("werkversie"), zodat ook meteen
// duidelijk is of je naar de bron of naar een gebouwd bestand kijkt.
//
// De commit erbij, want datum en tijd alleen zeggen niets als je wilt weten
// wélke code er precies in zit. Staat er nog iets open, dan wordt dat erbij
// gezet: een stempel dat doet alsof het een vastgelegde versie is terwijl er
// nog wijzigingen rondslingeren, is erger dan geen stempel.
const MAANDEN = ['jan', 'feb', 'mrt', 'apr', 'mei', 'jun', 'jul', 'aug', 'sep', 'okt', 'nov', 'dec'];
function bouwStempel() {
  const nu = new Date();
  const twee = (n) => String(n).padStart(2, '0');
  const datum = `${nu.getDate()} ${MAANDEN[nu.getMonth()]} ${nu.getFullYear()} om ${twee(nu.getHours())}:${twee(nu.getMinutes())}`;
  let commit = '';
  try {
    const { execSync } = require('child_process');
    const stil = { cwd: rootDir, stdio: ['ignore', 'pipe', 'ignore'] };
    const hash = execSync('git rev-parse --short HEAD', stil).toString().trim();
    const vuil = execSync('git status --porcelain', stil).toString().trim();
    commit = ` · ${hash}${vuil ? ' + niet-vastgelegde wijzigingen' : ''}`;
  } catch (e) { /* geen git beschikbaar: dan is de datum genoeg */ }
  return `gebouwd op ${datum}${commit}`;
}

// De volgorde is onvermijdelijk: je bouwt vóórdat je vastlegt, dus het stempel
// van die bouw kent de nieuwe commit nog niet en zegt "niet-vastgelegde
// wijzigingen". Leg je dat zo in Git, dan draagt het bestand dat je naar de
// gedeelde map kopieert een stempel dat niet te herleiden is. Daarom zegt het
// script het hier hardop: leg vast en bouw dan nog één keer.
function waarschuwBijVuileBoom(stempel) {
  if (!stempel.includes('niet-vastgelegde')) return;
  console.log('');
  console.log('LET OP: er staan nog niet-vastgelegde wijzigingen, en dat staat nu in het stempel.');
  console.log('        Leg je werk vast en draai dit script daarna nog één keer, anders kopieer je');
  console.log('        straks een nus-dashboard.html naar de gedeelde map waarvan niemand kan');
  console.log('        nagaan welke code erin zit.');
}

// Hetzelfde stempel in de shell, zodat zowel nus-dashboard.html als elke
// teamexport die eruit komt het draagt.
const stempel = bouwStempel();
const shellMetStempel = shell.replace(
  /(<div class="bouwstempel" id="bouwstempel"[^>]*>)[\s\S]*?(<\/div>)/,
  `$1${stempel}$2`);
if (shellMetStempel === shell) {
  throw new Error('bouwstempel niet gevonden in index.html — is het element hernoemd?');
}

const out = `// Automatisch gegenereerd door scripts/build-export-template.js — niet handmatig bewerken.
// Bron: app.js, style.css, index.html. Regenereren met: node scripts/build-export-template.js
window.__EXPORT_CSS__ = ${JSON.stringify(css)};
window.__EXPORT_APPJS__ = ${JSON.stringify(appJs)};
window.__EXPORT_HTML_SHELL__ = ${JSON.stringify(shellMetStempel)};
`;
fs.writeFileSync(path.join(rootDir, 'export-template.js'), out);
console.log('export-template.js geregenereerd (' + out.length + ' bytes).');

// ---------------------------------------------------------------------------
// Tweede uitvoer: nus-dashboard.html, het hele dashboard in één bestand.
//
// index.html haalt style.css en app.js naast zich op. Dat is prettig om in te
// werken, maar een ramp om te delen: krijgt iemand alleen dat ene bestand, of
// pakt hij de map niet goed uit, dan ziet hij een kale pagina die nergens op
// reageert. Dat is in de praktijk precies wat er misging.
//
// Dit bestand heeft geen buren nodig. Het is géén bekijk-alleen momentopname
// (daarvoor is de knop "Delen met je team"): er wordt geen __DASHBOARD_DATA__
// gezet, dus het start als een volwaardig dashboard met een eigen opslag, en
// kan dus plakken, markeren, exporteren en aan een datamap gekoppeld worden.
//
// De inhoud van export-template.js gaat mee, zodat ook dit bestand zelf weer
// een teamexport kan maken. Dat kost ruimte — de code zit er dan twee keer in
// — maar een dashboard waarmee je niets kunt delen is voor een opvolger een
// halve tool.
const esc = (str, tag) => str.replace(new RegExp('</(' + tag + ')', 'gi'), '<\\/$1');
const headMatch = html.match(/<title>([\s\S]*?)<\/title>/);
const titel = headMatch ? headMatch[1] : 'NUS Dashboard';
const iconMatch = html.match(/<link rel="icon"[^>]*>/);

const losBestand = `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${titel}</title>
${iconMatch ? iconMatch[0] : ''}
<style>${esc(css, 'style')}</style>
</head>
<body>
${shellMetStempel}
<script>${esc(out, 'script')}</script>
<script>${esc(appJs, 'script')}</script>
</body>
</html>
`;
fs.writeFileSync(path.join(rootDir, 'nus-dashboard.html'), losBestand);
console.log('nus-dashboard.html geregenereerd (' + Math.round(losBestand.length / 1024) + ' KB) — één bestand, geen buren nodig.');
waarschuwBijVuileBoom(stempel);
