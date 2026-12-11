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

const out = `// Automatisch gegenereerd door scripts/build-export-template.js — niet handmatig bewerken.
// Bron: app.js, style.css, index.html. Regenereren met: node scripts/build-export-template.js
window.__EXPORT_CSS__ = ${JSON.stringify(css)};
window.__EXPORT_APPJS__ = ${JSON.stringify(appJs)};
window.__EXPORT_HTML_SHELL__ = ${JSON.stringify(shell)};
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
${shell}
<script>${esc(out, 'script')}</script>
<script>${esc(appJs, 'script')}</script>
</body>
</html>
`;
fs.writeFileSync(path.join(rootDir, 'nus-dashboard.html'), losBestand);
console.log('nus-dashboard.html geregenereerd (' + Math.round(losBestand.length / 1024) + ' KB) — één bestand, geen buren nodig.');
