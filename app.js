'use strict';

// Een geëxporteerd "interactief dashboard" (zie buildStandaloneExport) bakt de
// data van dat moment in als window.__DASHBOARD_DATA__ i.p.v. dat er uit
// IndexedDB gelezen wordt. In die modus is het dashboard bekijk-alleen: geen
// nieuwe week verwerken, geen instellingen, geen blokkade-reden bewerken —
// dat blijft voorbehouden aan het originele dashboard waar de data vandaan komt.
const STATIC_DATA = window.__DASHBOARD_DATA__ || null;
window.__NUSDASH_APP__ = true;
const isStaticExport = !!STATIC_DATA;

/* ---------- Parsing ---------- */

const MONTHS = { jan:0, feb:1, mrt:2, apr:3, mei:4, jun:5, jul:6, aug:7, sep:8, okt:9, nov:10, dec:11 };
const FLAG_CODES = ['LS', 'B', 'K', 'W'];
const FLAG_LABELS = { B: 'Bodemonderzoek', K: 'KLIC-melding', W: 'WOW-melding', LS: 'Werkplan LS' };

function parseDutchDate(str) {
  const m = str.match(/(\d{1,2})\s+([a-z]{3})\.?\s+(\d{4})\s+(\d{1,2}):(\d{2})/i);
  if (!m) return null;
  const month = MONTHS[m[2].toLowerCase()];
  if (month === undefined) return null;
  return new Date(parseInt(m[3], 10), month, parseInt(m[1], 10), parseInt(m[4], 10), parseInt(m[5], 10)).toISOString();
}

function decodeFlags(line) {
  const found = [];
  let i = 0;
  while (i < line.length) {
    let matched = false;
    for (const code of FLAG_CODES) {
      if (line.startsWith(code, i)) {
        if (!found.includes(code)) found.push(code);
        i += code.length;
        matched = true;
        break;
      }
    }
    if (!matched) i++;
  }
  return found;
}

const ON_TIME_RE = /^Nog\s+(\d+)\s+dagen$/i;
const OVERDUE_RE = /^(\d+)\s+dagen\s+verlopen$/i;
const TODAY_RE = /^Verloopt\s+vandaag$/i;
const ORDER_LABEL_RE = /^order:?$/i;
const ASSET_LABEL_RE = /^asset:?$/i;
const COORDS_LABEL_RE = /^coords:?$/i;
const MAX_MIDDLE_LINES = 12; // veiligheidsgrens tegen een ontbrekende "Nog X dagen"-regel

// Een gebiedscode-regel (bv. "ZZE10A") staat los vóór een reeks storingen en geldt
// voor alle storingen erna, tot de volgende gebiedscode-regel verschijnt. Herkenning:
// alleen hoofdletters/cijfers, geen spaties — dat onderscheidt hem van een type-regel
// (die altijd kleine letters/spaties bevat).
const GEBIEDSCODE_RE = /^[A-Z]+[0-9]+[A-Z]*$/;

// De Instandhoudingsapp heeft ook een "status"-weergave die, op precies dezelfde
// plek als de gebiedscode, één van deze 5 stadia toont i.p.v. het gebied — nooit
// allebei tegelijk. Om toch beide te kennen wordt de andere waarde bij het
// verwerken teruggehaald uit de vorige keer dat 'm wél bekend was (zie
// enrichWithCarriedForwardFields), zodat je gebied en status bij elkaar ziet ook
// al kwamen ze uit twee losse plakacties.
const OV_STATUS_ORDER = ['Nieuw', 'In onderzoek', 'Onderzoek controleren', 'In voorbereiding', 'Planning', 'In uitvoering'];
// Case-insensitief: de Instandhoudingsapp schrijft dit soms met net andere
// hoofdletters (bv. "In Uitvoering" i.p.v. "In uitvoering"). Herkenning mag
// daar niet op struikelen — normalizeOvStatus hieronder zet elke match terug
// naar de canonieke schrijfwijze uit OV_STATUS_ORDER, zodat kleuren/tegels/
// filters (die exact op die schrijfwijze vergelijken) altijd blijven werken.
const OV_STATUS_RE = /^(Nieuw|In onderzoek|Onderzoek controleren|In voorbereiding|Planning|In uitvoering)$/i;
function normalizeOvStatus(raw) {
  return OV_STATUS_ORDER.find(s => s.toLowerCase() === raw.toLowerCase()) || raw;
}

// Titel-/tellingregels zoals "24 Te controleren onderzoeken" bovenaan een paste:
// beginnen met een getal + spatie + tekst. Ordernummers zijn puur cijfers (geen
// spatie), dus dit kan nooit een ordernummer raken.
const COUNT_HEADER_RE = /^\d+\s+\S.*$/;

// Klantaanvragen (schakelverzoeken) staan in de Instandhoudingsapp onder hun
// eigen kopregel — "3 Nieuwe klantaanvragen", waarbij het getal per keer
// verschilt — en zijn verder identiek opgebouwd aan een storing: type,
// locatie, order, asset, dagen, gewenste datum. Ze horen niet bij de
// NUS-werkvoorraad (een aanvraag met nog 361 dagen zou elk cijfer scheeftrekken)
// maar moeten wel worden ingepland, dus ze worden apart bijgehouden.
//
// Twee onafhankelijke signalen, want een plakactie hoeft de kopregel niet mee
// te nemen: de kopregel zet alles erna op klantaanvraag, en een type dat met
// "Schakelen" begint is er altijd een — ook los geplakt.
const KLANTAANVRAAG_HEADER_RE = /klantaanvra/i;
const KLANTAANVRAAG_TYPE_RE = /^schakelen\b/i;

// Een losse regel "1" achter de naam van de uitvoerder komt in de bron voor,
// maar wordt niet betrouwbaar ingevuld — er is dus niets zinnigs uit af te
// leiden en er hangt nergens meer een telling aan. De regel wordt hier alleen
// nog overgeslagen bij het uitlezen van de namen: zonder dat zou bij een
// storing met alleen een uitvoerder die "1" als WV'er worden gelezen.
const LOSSE_EEN_RE = /^1$/;

// De locatieregel: "Plaats | Straat 12 | 1234 AB". Dit is de enige regel in een
// plaksel met twee pijpen erin, en dat maakt 'm het ankerpunt van een blok:
// erboven staat het type, eronder de rest. Nagekeken tegen alle testfixtures en
// tegen echte plaksels — geen andere regelsoort haalt twee pijpen.
const LOCATIE_RE = /^[^|]*\|[^|]*\|[^|]*$/;

const ASSET_TYPE_RE = /^(MSR|MSRG|LSKN|LSKOV)$/i;
const FLAG_LINE_RE = /^[A-Z]+$/;
const ORDER_NUMMER_RE = /^\d{6,12}$/;

function isDagenRegel(l) { return ON_TIME_RE.test(l) || OVERDUE_RE.test(l) || TODAY_RE.test(l); }
function isDatumRegel(l) { return /onbekend/i.test(l) || !!parseDutchDate(l); }

// Een regel die tussen blokken staat en dus het einde van het huidige blok
// markeert: een gebiedscode, een OV-status of een titel-/tellingregel.
//
// Let op de volgorde. COUNT_HEADER_RE ("24 Te controleren onderzoeken") is
// "getal, spatie, tekst", en daar vallen twee regels ónder die midden in een
// blok horen te staan: "120 dagen verlopen" en een uitvoeringsdatum als
// "20 nov. 2026 08:00". Zonder deze twee uitzonderingen knipt het blok daar af
// en raakt de uitvoeringsdatum stilletjes kwijt — precies wat de vergelijking
// met de oude parser aan het licht bracht.
function isSectieRegel(l) {
  if (isDagenRegel(l) || isDatumRegel(l)) return false;
  return GEBIEDSCODE_RE.test(l) || OV_STATUS_RE.test(l) || COUNT_HEADER_RE.test(l);
}

// Waar houdt het blok op dat bij de locatieregel op `locIdx` hoort? Bij de
// volgende sectieregel, of één regel vóór de volgende locatieregel — want díé
// regel is het type van het blok daarna.
function blokEinde(lines, locIdx) {
  for (let j = locIdx + 1; j < lines.length; j++) {
    if (isSectieRegel(lines[j])) return j;
    if (LOCATIE_RE.test(lines[j])) return j - 1;
  }
  return lines.length;
}

// Parseert precies één storing vanaf lines[start] en geeft { storing, next } terug,
// waarbij `next` de regel-index is waar de volgende storing begint. Er wordt geen
// lege regel tussen storingen verondersteld: veel paste-bronnen plakken alles
// direct achter elkaar, dus we lopen de regels aan één stuk door.
//
// Binnen een blok wordt NIET op volgorde gelezen maar op vorm. Dat is geen
// nettigheid: de Instandhoudingsapp schuift zijn velden door elkaar als het
// scherm smaller is. Op een breed scherm staan de dagen-regel en de
// uitvoeringsdatum achteraan, op een laptop staan ze vooraan — en met een
// parser die strikt op volgorde las, struikelde die laatste over élk blok
// ("385 van de 385 blokken kon niet worden herkend"). Je kunt niemand vragen
// om een breder scherm te kopen, dus leest de parser nu wat hij ziet in plaats
// van wat hij verwacht.
//
// Twee dingen staan wél vast, want die vormen de kop van de kaart en die
// verschuift niet: het type staat direct boven de locatieregel, en elke andere
// regel hoort bij het blok eronder.
function parseOneEntry(lines, start) {
  const type = lines[start];
  if (type === undefined) throw new Error('Onverwacht einde van de tekst');

  const locLine = lines[start + 1];
  if (!locLine) throw new Error('Locatieregel ontbreekt na: ' + type);
  if (!LOCATIE_RE.test(locLine)) throw new Error('Locatieregel kon niet worden gesplitst op "|": ' + locLine);
  const [city, street, postcode] = locLine.split('|').map(s => s.trim());

  const einde = blokEinde(lines, start + 1);
  if (einde - (start + 2) > MAX_MIDDLE_LINES + 4) {
    throw new Error(`Blok na ${type} is onwaarschijnlijk lang (${einde - start} regels) — ontbreekt er een locatieregel?`);
  }

  let order = null, asset = null, assetType = null;
  let daysLeft = null, overdue = false;
  let executionDate = null, executionDateRaw = null;
  const flagLines = [];
  const nameLines = [];

  for (let i = start + 2; i < einde; i++) {
    const l = lines[i];

    if (ORDER_LABEL_RE.test(l)) {
      const waarde = lines[i + 1];
      if (!waarde || !ORDER_NUMMER_RE.test(waarde)) throw new Error('Ordernummer onherkenbaar: ' + waarde);
      order = waarde;
      i++;
      continue;
    }

    // Meestal "Asset:" + assetnummer (+ evt. MSR/LSKN/LSKOV op de regel erna).
    // Is het assetnummer onbekend, dan staat er in plaats daarvan "Coords:" met
    // de coördinaten als waarde — zonder MSR/LSKN/LSKOV-regel erna.
    if (ASSET_LABEL_RE.test(l)) {
      asset = lines[i + 1];
      if (!asset) throw new Error('Assetnummer ontbreekt');
      i++;
      if (lines[i + 1] && ASSET_TYPE_RE.test(lines[i + 1])) assetType = lines[++i].toUpperCase();
      continue;
    }
    if (COORDS_LABEL_RE.test(l)) {
      asset = lines[i + 1];
      if (!asset) throw new Error('Coördinaten ontbreken na "Coords:"');
      i++;
      continue;
    }

    if (isDagenRegel(l)) {
      const mOn = l.match(ON_TIME_RE);
      if (mOn) { daysLeft = parseInt(mOn[1], 10); overdue = false; }
      else if (TODAY_RE.test(l)) { daysLeft = 0; overdue = false; }
      else { daysLeft = -parseInt(l.match(OVERDUE_RE)[1], 10); overdue = true; }
      continue;
    }

    if (executionDateRaw === null && isDatumRegel(l)) {
      executionDateRaw = l;
      if (!/onbekend/i.test(l)) executionDate = parseDutchDate(l);
      continue;
    }

    // Een losgeraakte MSR/MSRG-regel is het assettype, geen vlag: zonder deze
    // uitzondering zou 'ie als vlagregel worden gelezen en het assettype leeg
    // blijven zodra de app de velden anders neerzet.
    if (assetType === null && ASSET_TYPE_RE.test(l)) { assetType = l.toUpperCase(); continue; }

    if (FLAG_LINE_RE.test(l)) { flagLines.push(l); continue; }
    if (!LOSSE_EEN_RE.test(l)) nameLines.push(l);
  }

  if (order === null) throw new Error('Verwachtte een "Order:"-regel in het blok na: ' + type);
  if (asset === null) throw new Error('Verwachtte "Asset:" of "Coords:" in het blok na order ' + order);
  if (daysLeft === null) throw new Error(`Geen dagen-regel gevonden voor order ${order}`);

  let wvNaam = null;
  if (nameLines.length >= 2) wvNaam = nameLines[0]; // 1e naam = WV'er; 2e = uitvoerder (genegeerd)

  let flags = [];
  flagLines.forEach(fl => { flags = flags.concat(decodeFlags(fl)); });
  flags = [...new Set(flags)];

  const storing = {
    type, city, street, postcode, order, asset, assetType,
    wvNaam, names: nameLines, flags, daysLeft, overdue, executionDate, executionDateRaw,
  };
  return { storing, next: einde };
}

// Herstelpunt na een onleesbaar blok: de eerstvolgende locatieregel. Die ligt
// vast, waar de losse velden binnen een blok dat niet doen — dus is dit het
// enige houvast dat niet meeschuift met de schermbreedte.
function findNextLocatieRegel(lines, from) {
  for (let j = from; j < lines.length; j++) {
    if (LOCATIE_RE.test(lines[j])) return j;
  }
  return -1;
}

function parseText(raw) {
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(l => l.length > 0);
  const storingen = [];
  const errors = [];
  let i = 0;
  let currentGebiedscode = null;
  let currentOvStatus = null;
  let currentSoort = 'storing';
  while (i < lines.length) {
    // Combineer alle skip-checks in één lus: een gebiedscode/status kan vlak na
    // een titel-/tellingregel staan (of andersom), dus we blijven controleren tot
    // geen van de patronen meer matcht. Gebiedscode en status staan nooit
    // tegelijk in dezelfde paste (zie OV_STATUS_RE hierboven), maar allebei
    // blijven ook los van elkaar "sticky" gelden tot de volgende regel van dat
    // type verschijnt.
    while (i < lines.length && (GEBIEDSCODE_RE.test(lines[i]) || OV_STATUS_RE.test(lines[i]) || COUNT_HEADER_RE.test(lines[i]))) {
      if (GEBIEDSCODE_RE.test(lines[i])) { currentGebiedscode = lines[i]; currentSoort = 'storing'; }
      else if (OV_STATUS_RE.test(lines[i])) { currentOvStatus = normalizeOvStatus(lines[i]); currentSoort = 'storing'; }
      // Een gebiedscode of status komt alleen in de storingenlijst voor, dus
      // die zetten de soort terug; een tellingregel bepaalt welk blok volgt.
      else currentSoort = KLANTAANVRAAG_HEADER_RE.test(lines[i]) ? 'klantaanvraag' : 'storing';
      i++;
    }
    if (i >= lines.length) break;
    const start = i;
    try {
      const { storing, next } = parseOneEntry(lines, i);
      const aanvraag = currentSoort === 'klantaanvraag' || KLANTAANVRAAG_TYPE_RE.test(storing.type);
      storing.soort = aanvraag ? 'klantaanvraag' : 'storing';
      // Een klantaanvraag heeft geen OV-status en geen gebiedscode; die van de
      // storingen ervoor mogen er niet aan blijven plakken.
      storing.gebiedscode = aanvraag ? null : currentGebiedscode;
      storing.ovStatus = aanvraag ? null : currentOvStatus;
      storingen.push(storing);
      i = next;
    } catch (e) {
      errors.push({ message: e.message, raw: lines.slice(start, start + 8).join('\n') });
      // Herstel: zoek de eerstvolgende locatieregel en begin één regel daarvoor
      // (het type) opnieuw, zodat één kapot blok niet de rest van de plak-tekst
      // laat verdwijnen.
      const nextLoc = findNextLocatieRegel(lines, start + 2);
      if (nextLoc === -1) break;
      i = Math.max(nextLoc - 1, start + 1);
    }
  }
  return { storingen, errors };
}

/* ---------- Storage (IndexedDB) ----------
   Alles staat lokaal in IndexedDB — geen server, niets wordt verzonden.
   IndexedDB heeft een veel hoger opslagplafond dan localStorage (waar de
   eerdere versie van dit dashboard gebruik van maakte), belangrijk omdat
   er over tijd makkelijk 500+ storingen per week bij kunnen komen. */

const DB_NAME = 'nusdash';
const DB_VERSION = 1;
const STORE_NAME = 'kv';

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => { req.result.createObjectStore(STORE_NAME); };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
function idbGet(key) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readonly');
    const req = tx.objectStore(STORE_NAME).get(key);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
}
function idbSet(key, value) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}
function idbDelete(key) {
  return openDb().then(db => new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_NAME, 'readwrite');
    tx.objectStore(STORE_NAME).delete(key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  }));
}

// Eenmalige migratie: data die nog in localStorage stond van vóór de
// overstap naar IndexedDB wordt automatisch overgenomen zodra er nog geen
// IndexedDB-waarde voor die sleutel bestaat. De oude localStorage-waarde
// blijft ongemoeid staan (geen dataverlies als dit twee keer draait).
async function migrateLegacyKey(key) {
  try {
    const existing = await idbGet(key);
    if (existing !== undefined) return;
    const legacyRaw = localStorage.getItem(key);
    if (!legacyRaw) return;
    await idbSet(key, JSON.parse(legacyRaw));
  } catch (e) { console.error('Migratie mislukt voor', key, e); }
}

const STORAGE_KEY = 'nusdash_snapshots_v1';
const TYPE_WHITELIST_KEY = 'nusdash_type_whitelist_v1';

const DEFAULT_TYPE_WHITELIST = [
  'Stra[a]t[en] zonder OV Infra',
  'OV aansluitkabel',
  'Onveilige situatie/gehele wijk',
  'Mast geen spanning Infra',
  'OV Mof',
  'Branden overdag Infra',
];

// "LS storing/schade" stond hier alleen om de saneringen binnen te halen: het
// type telde mee, maar de regels zonder de markering "1" werden er daarna weer
// uitgefilterd. Nu die markering is vervallen zou het type in één klap volledig
// gaan meetellen — een stille sprong in de werkvoorraad met regels waarvan je
// eerder hebt gezegd dat ze er niet in horen.
//
// Daarom wordt hij één keer uit een bestaand type-filter gehaald. Dat is geen
// verstopte aftrek: het type verschijnt daarna bovenaan de Data-pagina in de
// melding "telt niet mee", mét het aantal en een plusknop om het alsnog te
// laten meetellen. De keuze ligt dus zichtbaar bij jou. De vlag zorgt dat het
// bij één keer blijft — zet je het type terug, dan blijft het staan.
const LS_TYPE = 'LS storing/schade';
const LS_TYPE_OPGERUIMD_KEY = 'nusdash_ls_type_opgeruimd_v1';
async function ruimLsTypeEenmaligOp(lijst) {
  try {
    if (await idbGet(LS_TYPE_OPGERUIMD_KEY)) return lijst;
    await idbSet(LS_TYPE_OPGERUIMD_KEY, true);
    if (!lijst.includes(LS_TYPE)) return lijst;
    const zonder = lijst.filter(t => t !== LS_TYPE);
    await idbSet(TYPE_WHITELIST_KEY, zonder);
    return zonder;
  } catch (e) { console.error(e); return lijst; }
}

async function loadSnapshots() {
  await migrateLegacyKey(STORAGE_KEY);
  try { return (await idbGet(STORAGE_KEY)) || []; }
  catch (e) { console.error(e); return []; }
}
async function saveSnapshots(snaps) {
  planMapSchrijf('data');
  snaps.sort((a, b) => a.week.localeCompare(b.week));
  try { await idbSet(STORAGE_KEY, snaps); }
  catch (e) { showErrorToast('Opslaan is mislukt: ' + e.message); throw new Error('Opslaan is mislukt: ' + e.message); }
}
async function clearSnapshots() { await idbDelete(STORAGE_KEY); }

async function loadTypeWhitelist() {
  await migrateLegacyKey(TYPE_WHITELIST_KEY);
  try {
    const v = await idbGet(TYPE_WHITELIST_KEY);
    if (!v) return DEFAULT_TYPE_WHITELIST.slice();
    return await ruimLsTypeEenmaligOp(v);
  }
  catch (e) { console.error(e); return DEFAULT_TYPE_WHITELIST.slice(); }
}
async function saveTypeWhitelist(list) {
  planMapSchrijf('instellingen');
  try { await idbSet(TYPE_WHITELIST_KEY, list); }
  catch (e) { showErrorToast('Opslaan van het type-filter is mislukt: ' + e.message); throw e; }
}

const BIJNA_VERLOPEN_THRESHOLD_KEY = 'nusdash_bijna_verlopen_threshold_v1';
const DEFAULT_BIJNA_VERLOPEN_THRESHOLD = 2;
async function loadBijnaVerlopenThreshold() {
  try { const v = await idbGet(BIJNA_VERLOPEN_THRESHOLD_KEY); return Number.isFinite(v) && v > 0 ? v : DEFAULT_BIJNA_VERLOPEN_THRESHOLD; }
  catch (e) { console.error(e); return DEFAULT_BIJNA_VERLOPEN_THRESHOLD; }
}
async function saveBijnaVerlopenThreshold(n) {
  planMapSchrijf('instellingen');
  try { await idbSet(BIJNA_VERLOPEN_THRESHOLD_KEY, n); }
  catch (e) { showErrorToast('Opslaan van de drempel is mislukt: ' + e.message); throw e; }
}

// Handmatige blokkade-reden voor OV NUSsen-storingen die open moeten blijven
// maar waar wij niets mee kunnen (bv. "Aannemerij" of "Naar Aanleg").
// Ook op ordernummer bijgehouden, zodat je een lang openstaande storing niet
// elke week opnieuw hoeft te beoordelen — eenmaal gezet blijft de reden staan
// en verdwijnt de "actie nodig"-markering voor die storing.
// Wanneer er voor het laatst een back-up is gedownload. Nieuwe, losstaande
// sleutel in dezelfde kv-store: geen versiewijziging, geen migratie, en oudere
// versies van de app negeren 'm gewoon. Ontbreekt de sleutel, dan gedraagt de
// app zich alsof er nog nooit een back-up is gemaakt — precies wat je wilt.
// Beschikbare capaciteit, om het benodigd tempo tegen af te kunnen zetten.
// Losstaande sleutel, net als de back-updatum: geen versiewijziging, en zonder
// ingevulde waarden gedraagt het dashboard zich precies als voorheen.
const CAPACITEIT_KEY = 'nusdash_capaciteit_v1';
const LEGE_CAPACITEIT = { meetdienst: 0, mio: 0 };
async function loadCapaciteit() {
  try {
    const v = await idbGet(CAPACITEIT_KEY);
    if (!v || typeof v !== 'object') return Object.assign({}, LEGE_CAPACITEIT);
    return {
      meetdienst: Number.isFinite(v.meetdienst) && v.meetdienst >= 0 ? v.meetdienst : 0,
      mio: Number.isFinite(v.mio) && v.mio >= 0 ? v.mio : 0,
    };
  } catch (e) { console.error(e); return Object.assign({}, LEGE_CAPACITEIT); }
}
async function saveCapaciteit(cap) {
  planMapSchrijf('instellingen');
  try { await idbSet(CAPACITEIT_KEY, cap); }
  catch (e) { showErrorToast('Opslaan van de capaciteit is mislukt: ' + e.message); }
}

// Streefwaarde per status: hoe lang een storing daar hóórt te staan.
//
// Waarom niet gewoon de gemeten mediaan als maatstaf? Omdat die meebeweegt met
// hoe het gaat. Duurt "Onderzoek controleren" structureel vier dagen, dan wordt
// vier dagen "normaal" en valt er niets meer op — precies de statussen waar je
// scherp op wilt zijn, meten zichzelf dan goed. Een streefwaarde is een norm
// die je zelf zet en die niet meeschuift.
//
// Alleen de twee statussen waarvoor de norm bekend is (binnen één dag door)
// staan er standaard in; voor de rest wordt teruggevallen op de gemeten
// mediaan tot er zelf een waarde is ingevuld. Losstaande sleutel in dezelfde
// kv-store: geen schemawijziging, en zonder de sleutel gedraagt alles zich
// zoals voorheen.
// Het uitgangspunt: een NUS doorloopt het héle traject in maximaal 12 dagen
// (10 werkdagen). Dat is de norm waar alles aan hangt — de streefwaarden per
// status hieronder zijn niets anders dan die 12 dagen verdeeld over de zes
// stappen. Vandaar dat ze standaard optellen tot precies 12: als elke stap
// binnen zijn deel blijft, haalt het traject het vanzelf.
const DOORLOOPTIJD_NORM_KEY = 'nusdash_doorlooptijd_norm_v1';
const DEFAULT_DOORLOOPTIJD_NORM = 12;
async function loadDoorlooptijdNorm() {
  try { const v = await idbGet(DOORLOOPTIJD_NORM_KEY); return Number.isFinite(v) && v > 0 ? v : DEFAULT_DOORLOOPTIJD_NORM; }
  catch (e) { console.error(e); return DEFAULT_DOORLOOPTIJD_NORM; }
}
async function saveDoorlooptijdNorm(n) {
  planMapSchrijf('instellingen');
  try { await idbSet(DOORLOOPTIJD_NORM_KEY, n); }
  catch (e) { showErrorToast('Opslaan van de doorlooptijd-norm is mislukt: ' + e.message); }
}

// Een geblokkeerde storing staat stil om een reden die buiten dit team ligt:
// de aannemerij heeft geen materiaal, het wacht op Aanleg, de uitvoerder is
// nog niet geweest. Die wachttijd telt wél mee in de kalenderdagen, maar zegt
// niets over hoe snel dít team werkt — en trekt de gemeten duur zo ver omhoog
// dat de verdeling onbruikbaar wordt.
//
// Erger nog: die gemeten mediaan is óók de terugvalnorm als er geen
// streefwaarde is ingevuld (zie statusNormVan), en de drempel voor "te lang"
// is twee keer die mediaan. Blokkades maakten de norm dus soepeler, precies
// bij de statussen waar ze het meest voorkomen. Een blokkade verborg
// stilstand daarmee twee keer.
//
// Welke redenen uitgesloten worden is een keuze: Aannemerij, Naar Aanleg en
// Uitvoerder liggen bij anderen, maar "Onderzoek loopt" is het eigen proces —
// dat uitsluiten zou echte stilstand in het onderzoek wegpoetsen. Vandaar een
// instelling in plaats van een vaste lijst.
const BLOKKADE_UITSLUITEN_KEY = 'nusdash_blokkade_uitsluiten_v1';
const DEFAULT_BLOKKADE_UITSLUITEN = ['rezap', 'aanleg', 'uitvoerder', 'onderzoek'];
async function loadBlokkadeUitsluiten() {
  try {
    const v = await idbGet(BLOKKADE_UITSLUITEN_KEY);
    if (!Array.isArray(v)) return DEFAULT_BLOKKADE_UITSLUITEN.slice();
    return v.filter(r => r in OV_BLOCK_REASON_LABELS);
  } catch (e) { console.error(e); return DEFAULT_BLOKKADE_UITSLUITEN.slice(); }
}
async function saveBlokkadeUitsluiten(lijst) {
  planMapSchrijf('instellingen');
  try { await idbSet(BLOKKADE_UITSLUITEN_KEY, lijst); }
  catch (e) { showErrorToast('Opslaan van de blokkade-instelling is mislukt: ' + e.message); }
}
// Telt deze blokkade-reden mee als "niet meten"? Een lege reden is geen
// blokkade.
function blokkadeSluitUit(reden) {
  return !!reden && (state.blokkadeUitsluiten || []).includes(reden);
}
// Overal waar metingen zijn weggelaten hoort te staan wáárom, met een weg naar
// de knop die het bepaalt. Anders is een stiller geworden verdeling niet te
// onderscheiden van een fout.
function blokkadeUitlegLink() {
  if (isStaticExport) return 'Welke blokkade-redenen niet meetellen is een instelling bij degene die dit gedeeld heeft.';
  return `<button type="button" class="btn-link" data-goto-instelling="blokkade-card">Welke blokkades niet meetellen</button>`;
}
// Eén regel onder een lijst waaruit geblokkeerde storingen zijn weggelaten.
// Een lijst die korter is dan verwacht moet zelf vertellen waarom, anders ga je
// zoeken naar een fout die er niet is.
function blokkadeOvergeslagenHtml(aantal) {
  if (!aantal) return '';
  return `<p class="muted small">${aantal === 1 ? '1 storing staat' : `${aantal} storingen staan`} geblokkeerd en ${aantal === 1 ? 'is' : 'zijn'} hier weggelaten — daar kan hier niemand iets aan doen, dus ${aantal === 1 ? 'die telt' : 'die tellen'} hier niet mee. ${blokkadeUitlegLink()}</p>`;
}
// Verwijzing naar de plek waar je de meetgaten kunt zien en de instelling
// kunt omzetten. Een melding dat er metingen ontbreken zonder weg erheen is
// een mededeling waar je niets mee kunt.
function meetGatLink() {
  if (isStaticExport) return 'Welke metingen meetellen is een instelling bij degene die dit gedeeld heeft.';
  return `<button type="button" class="btn-link" data-goto-instelling="meetgaten-card">Bekijk de meetgaten</button>`;
}

// De redenen die nu uitgesloten zijn, als leesbare opsomming.
function blokkadeUitgeslotenTekst() {
  const namen = (state.blokkadeUitsluiten || []).map(r => OV_BLOCK_REASON_LABELS[r]).filter(Boolean);
  if (namen.length === 0) return 'geen';
  if (namen.length === 1) return namen[0];
  return namen.slice(0, -1).join(', ') + ' en ' + namen[namen.length - 1];
}
// Dezelfde vraag voor een storing zoals die nu is (live blokkade, nog niet in
// een momentopname) én zoals die in een momentopname stond.
function meetBlokkadeUit(s, inMomentopname) {
  if (inMomentopname) return blokkadeSluitUit(s.blokkadeReden);
  return blokkadeSluitUit((ovBlockStatusOf(s.order) || {}).reason);
}

// Metingen die over een meetgat lopen standaard weglaten. Dat is de eerlijke
// keuze: je wéét niet hoe lang die stap duurde, je weet alleen dat het hooguit
// zoveel was. Zo'n bovengrens in een boxplot zetten maakt van een vakantie een
// uitschieter die op stagnatie lijkt.
//
// Toch instelbaar, want bij weinig data kan het schelen of je er tien
// metingen bij hebt of niet — als je maar weet wat je dan bekijkt.
const GATEN_UITSLUITEN_KEY = 'nusdash_gaten_uitsluiten_v1';
async function loadGatenUitsluiten() {
  try {
    const v = await idbGet(GATEN_UITSLUITEN_KEY);
    return v === undefined || v === null ? true : !!v;
  } catch (e) { console.error(e); return true; }
}
async function saveGatenUitsluiten(aan) {
  try { await idbSet(GATEN_UITSLUITEN_KEY, !!aan); }
  catch (e) { showErrorToast('Opslaan van de meetgat-instelling is mislukt: ' + e.message); }
}

// Alle meetgaten in de hele periode, zodat je ziet wanneer er niet gemeten is
// en hoeveel dat er samen zijn. Zonder dit overzicht is "er zijn metingen
// weggelaten" een mededeling waar je niets mee kunt.
function buildMeetGaten() {
  const snaps = chronoSnapshots();
  if (snaps.length < 2) return { gemeten: false, gaten: [], meetdagen: snaps.length, werkdagenGemist: 0 };
  const gaten = [];
  for (let i = 1; i < snaps.length; i++) {
    const van = snaps[i - 1].week, tot = snaps[i].week;
    if (!isMeetGat(van, tot)) continue;
    gaten.push({ van, tot, gemist: werkdagenTussen(van, tot) - 1, kalenderdagen: dagenTussen(van, tot) });
  }
  return {
    gemeten: true,
    gaten,
    meetdagen: snaps.length,
    van: snaps[0].week,
    tot: snaps[snaps.length - 1].week,
    werkdagenGemist: gaten.reduce((n, g) => n + g.gemist, 0),
    werkdagenTotaal: werkdagenTussen(snaps[0].week, snaps[snaps.length - 1].week),
  };
}

const STATUS_STREEF_KEY = 'nusdash_status_streef_v1';
// Samen 12. "Nieuw" en "Onderzoek controleren" zijn doorgeefstappen — daar
// hoort niets te blijven liggen, dus één dag. De ruimte zit in het onderzoek
// zelf; de rest krijgt twee dagen om te schakelen.
const DEFAULT_STATUS_STREEF = {
  'Nieuw': 1,
  'In onderzoek': 4,
  'Onderzoek controleren': 1,
  'In voorbereiding': 2,
  'Planning': 2,
  'In uitvoering': 2,
};
function schoonStatusStreef(v) {
  const uit = {};
  if (!v || typeof v !== 'object') return uit;
  OV_STATUS_ORDER.forEach(status => {
    const n = v[status];
    if (Number.isFinite(n) && n >= 0) uit[status] = n;
  });
  return uit;
}
async function loadStatusStreef() {
  try {
    const v = await idbGet(STATUS_STREEF_KEY);
    // Nooit opgeslagen = de standaardnorm. Wél opgeslagen maar leeg betekent
    // dat alles bewust is leeggemaakt; dat moet blijven staan.
    if (v === undefined || v === null) return Object.assign({}, DEFAULT_STATUS_STREEF);
    return schoonStatusStreef(v);
  } catch (e) { console.error(e); return Object.assign({}, DEFAULT_STATUS_STREEF); }
}
async function saveStatusStreef(streef) {
  planMapSchrijf('instellingen');
  try { await idbSet(STATUS_STREEF_KEY, streef); }
  catch (e) { showErrorToast('Opslaan van de streefwaarden is mislukt: ' + e.message); }
}

const LAST_BACKUP_KEY = 'nusdash_last_backup_at_v1';
// Niet in dagen maar in plakacties: twee per werkdag, dus vier is ongeveer
// twee dagen werk dat nergens anders staat. Vanaf twintig (twee weken) is het
// geen herinnering meer maar een waarschuwing.
const BACKUP_HERINNERING_UPDATES = 4;
const BACKUP_DRINGEND_UPDATES = 20;
// Hoeveel opgeslagen updates zijn er bijgekomen ná de laatste back-up? Elke
// momentopname draagt zijn eigen savedAt, dus daar is geen extra administratie
// voor nodig.
function onbewaardeUpdates() {
  const snaps = state.snapshots || [];
  if (!state.lastBackupAt) return snaps.length;
  return snaps.filter(sn => sn.savedAt && sn.savedAt > state.lastBackupAt).length;
}
async function loadLastBackupAt() {
  try { return (await idbGet(LAST_BACKUP_KEY)) || null; }
  catch (e) { console.error(e); return null; }
}
async function saveLastBackupAt(iso) {
  try { await idbSet(LAST_BACKUP_KEY, iso); }
  catch (e) { console.error(e); }
}

// ---------- Datamap: de data los van dit browserprofiel ----------
//
// Alle data stond in IndexedDB, en dus in één browserprofiel op één laptop.
// Eén keer "browsergegevens wissen" of een herinstallatie door IT en de hele
// meethistorie is weg — precies de data die nergens anders wordt verzameld.
// En overdragen aan een opvolger kon alleen via een los back-upbestand dat
// iemand moest onthouden te maken.
//
// Met een gekoppelde map schrijft het dashboard zijn data ook naar een gewone
// map op schijf. Staat die map in OneDrive, Teams of SharePoint, dan wordt de
// data door Alliander geback-upt en is overdragen een kwestie van je opvolger
// diezelfde map laten kiezen.
//
// Twee bestanden in plaats van één, met opzet:
//   nusdash-data.json         de momentopnamen. Groeit met ~28 MB per jaar en
//                             verandert alleen bij het plakken (2x per dag).
//   nusdash-instellingen.json normen, markeringen, blokkades. Klein, maar
//                             verandert bij elke muisklik.
// Eén bestand zou betekenen dat elke markering tientallen MB's herschrijft, en
// bij OneDrive ook opnieuw uploadt.
//
// IndexedDB blijft altijd meeschrijven. De map is de bron bij het opstarten,
// maar als 'ie onbereikbaar is werkt alles gewoon door op de lokale kopie —
// een dashboard dat stukgaat omdat OneDrive even hapert is onbruikbaar.
const MAP_HANDLE_KEY = 'nusdash_datamap_handle_v1';
const MAP_DATA_BESTAND = 'nusdash-data.json';
const MAP_INSTELLINGEN_BESTAND = 'nusdash-instellingen.json';

// De mapverwijzing is geen pad maar een object dat de browser beheert; het mag
// rechtstreeks in IndexedDB en is niet als tekst op te slaan.
async function loadMapHandle() {
  try { return (await idbGet(MAP_HANDLE_KEY)) || null; }
  catch (e) { console.error(e); return null; }
}
async function saveMapHandle(handle) {
  try { await idbSet(MAP_HANDLE_KEY, handle); }
  catch (e) { showErrorToast('Onthouden van de datamap is mislukt: ' + e.message); }
}
async function vergeetMapHandle() {
  try { await idbDelete(MAP_HANDLE_KEY); } catch (e) { console.error(e); }
}

function mapOndersteund() { return typeof window.showDirectoryPicker === 'function' && !isStaticExport; }
function mapGekoppeld() { return !!state.dataMap.handle; }

// Mag er nu geschreven worden? Zonder vragen, zodat dit bij elke opslag
// gecontroleerd kan worden zonder de gebruiker lastig te vallen.
async function mapToegangStand() {
  if (!state.dataMap.handle) return 'geen';
  try { return await state.dataMap.handle.queryPermission({ mode: 'readwrite' }); }
  catch (e) { return 'fout'; }
}

async function mapLeesBestand(naam) {
  const handle = state.dataMap.handle;
  if (!handle) return null;
  try {
    const bestand = await handle.getFileHandle(naam);
    const tekst = await (await bestand.getFile()).text();
    return JSON.parse(tekst);
  } catch (e) {
    // Een bestand dat er nog niet is, is geen fout: zo begint een lege map.
    if (e && (e.name === 'NotFoundError' || e.name === 'TypeMismatchError')) return null;
    throw e;
  }
}

async function mapSchrijfBestand(naam, inhoud) {
  const handle = state.dataMap.handle;
  if (!handle) return;
  const bestand = await handle.getFileHandle(naam, { create: true });
  const schrijver = await bestand.createWritable();
  await schrijver.write(JSON.stringify(inhoud));
  await schrijver.close();
}

// De twee bestanden samenstellen uit de huidige stand. Dezelfde velden als de
// back-up, zodat een datamapbestand en een back-upbestand uitwisselbaar zijn.
function mapDataPayload() {
  return { versie: 1, geschrevenOp: new Date().toISOString(), ovSnapshots: state.snapshots };
}
function mapInstellingenPayload() {
  return {
    versie: 1,
    geschrevenOp: new Date().toISOString(),
    typeWhitelist: state.typeWhitelist,
    ovBlockStatus: state.ovBlockStatus,
    bijnaVerlopenThreshold: state.bijnaVerlopenThreshold,
    capaciteit: state.capaciteit,
    statusStreef: state.statusStreef,
    doorlooptijdNorm: state.doorlooptijdNorm,
    blokkadeUitsluiten: state.blokkadeUitsluiten,
    gatenUitsluiten: state.gatenUitsluiten,
    opvolging: state.opvolging,
  };
}

// Wegschrijven naar de map. Faalt dit, dan is dat géén reden om de bewerking
// te laten mislukken: lokaal is het al opgeslagen. Wel zichtbaar melden, want
// stil falen zou betekenen dat je denkt dat je een kopie hebt terwijl dat niet
// zo is — en dat is erger dan geen kopie.
async function mapSchrijf(wat) {
  if (!mapGekoppeld()) return;
  if ((await mapToegangStand()) !== 'granted') {
    state.dataMap.fout = 'geen toegang';
    renderDataMapCard();
    return;
  }
  try {
    if (wat === 'data' || wat === 'alles') await mapSchrijfBestand(MAP_DATA_BESTAND, mapDataPayload());
    if (wat === 'instellingen' || wat === 'alles') await mapSchrijfBestand(MAP_INSTELLINGEN_BESTAND, mapInstellingenPayload());
    state.dataMap.fout = null;
    state.dataMap.laatstGeschreven = new Date().toISOString();
  } catch (e) {
    state.dataMap.fout = e.message || String(e);
  }
  renderDataMapCard();
}

// Niet bij elke toetsaanslag wegschrijven. Een notitie typen is tien keer
// opslaan; die vallen zo samen tot één schrijfactie. De momentopnamen krijgen
// een kortere vertraging: dat is een bewuste handeling (plakken) en daar wil
// je snel bevestigd zien dat het veilig staat.
let mapSchrijfTimer = { data: null, instellingen: null };
function planMapSchrijf(wat) {
  if (!mapGekoppeld()) return;
  // Tijdens het overnemen van een nieuwere stand schrijft pasBackupToe naar
  // IndexedDB, wat hier een schrijfactie zou inplannen. Die zou de net
  // overgenomen inhoud overschrijven met de state van vóór de overname.
  if (state.dataMap.bezig) return;
  const vertraging = wat === 'data' ? 200 : 800;
  clearTimeout(mapSchrijfTimer[wat]);
  mapSchrijfTimer[wat] = setTimeout(() => { mapSchrijf(wat); }, vertraging);
}

// Bij het opstarten: welke kant is de nieuwste? De map of deze browser?
//
// De regel is bewust simpel en in één zin uit te leggen: DE NIEUWSTE
// MOMENTOPNAME WINT, en de instellingen reizen mee met de data waar ze bij
// horen. Een slimmere regel (per onderdeel kijken wat het nieuwst is) zou in
// de randgevallen onvoorspelbaar worden, en dit is de plek waar je je historie
// kunt kwijtraken — daar hoort geen slimmigheid maar voorspelbaarheid.
//
// De drie gevallen die er in de praktijk zijn:
//   - zelfde laptop, alles in sync      -> gelijkspel, niets te doen
//   - nieuwe laptop of opvolger         -> map is voller, map wint
//   - net gekoppeld, map nog leeg       -> lokaal wint, map wordt gevuld
function nieuwsteSavedAt(snaps) {
  return (snaps || []).reduce((max, sn) => (sn.savedAt && sn.savedAt > max ? sn.savedAt : max), '');
}

async function mapSynchroniseerBijStart() {
  if (!mapGekoppeld()) return null;
  const stand = await mapToegangStand();
  if (stand !== 'granted') {
    state.dataMap.fout = 'geen toegang';
    return { uitkomst: 'geen-toegang' };
  }
  let mapData, mapInstellingen;
  try {
    mapData = await mapLeesBestand(MAP_DATA_BESTAND);
    mapInstellingen = await mapLeesBestand(MAP_INSTELLINGEN_BESTAND);
  } catch (e) {
    state.dataMap.fout = e.message || String(e);
    return { uitkomst: 'leesfout' };
  }

  const mapSnaps = (mapData && Array.isArray(mapData.ovSnapshots)) ? mapData.ovSnapshots : null;
  const lokaalNieuwste = nieuwsteSavedAt(state.snapshots);
  const mapNieuwste = nieuwsteSavedAt(mapSnaps);

  // Map is leeg of ouder: de lokale stand is de waarheid en vult de map.
  if (!mapSnaps || mapNieuwste < lokaalNieuwste) {
    await mapSchrijf('alles');
    return { uitkomst: mapSnaps ? 'lokaal-nieuwer' : 'map-gevuld', lokaal: state.snapshots.length, map: mapSnaps ? mapSnaps.length : 0 };
  }
  // Gelijk: niets doen, maar wel de instellingen gelijktrekken als de map die
  // nog niet heeft (bijvoorbeeld vlak na het koppelen).
  if (mapNieuwste === lokaalNieuwste) {
    if (!mapInstellingen) await mapSchrijf('instellingen');
    return { uitkomst: 'gelijk', lokaal: state.snapshots.length, map: mapSnaps.length };
  }

  // Map is nieuwer: overnemen, en meteen lokaal vastleggen zodat deze browser
  // weer een volwaardige reservekopie heeft als de map straks wegvalt.
  const vorigAantal = state.snapshots.length;
  state.dataMap.bezig = true;
  try {
    state.snapshots = mapSnaps;
    await idbSet(STORAGE_KEY, mapSnaps);
    if (mapInstellingen) {
      await pasBackupToe(Object.assign({ ovSnapshots: mapSnaps }, mapInstellingen));
      await laadInstellingenInState();
    }
  } finally {
    state.dataMap.bezig = false;
  }
  return { uitkomst: 'map-nieuwer', lokaal: vorigAantal, map: mapSnaps.length };
}

function renderDataMapCard() {
  const kaart = document.getElementById('datamap-card');
  const el = document.getElementById('datamap-body');
  if (!kaart || !el) return;
  // In de gedeelde export heeft de lezer niets te koppelen.
  if (isStaticExport) { kaart.classList.add('hidden'); return; }
  if (!mapOndersteund()) {
    el.innerHTML = `<p class="empty-note">Deze browser kan geen map koppelen. Het werkt in Chrome en Edge; in Firefox en Safari niet. Zolang dat zo is blijft de back-upknop hierboven je enige kopie.</p>`;
    return;
  }

  if (!mapGekoppeld()) {
    el.innerHTML = `<div class="input-row">
        <button id="datamap-koppel-btn" class="btn-primary">Map kiezen…</button>
        <span class="muted small">Nog geen map gekoppeld — je data staat alleen in deze browser.</span>
      </div>`;
    bindDataMapKnoppen();
    return;
  }

  const m = state.dataMap;
  const regels = [];
  if (m.fout === 'geen toegang') {
    // Dit is het dagelijkse geval: de browser is opnieuw opgestart en vraagt
    // opnieuw toestemming. Eén knop, bovenaan, zonder omhaal.
    regels.push(`<p class="warning-box"><strong>De map is nog niet vrijgegeven.</strong> Je browser vraagt na het opstarten opnieuw om toestemming. Tot die tijd schrijft het dashboard alleen naar deze browser.
      <button type="button" id="datamap-herstel-btn" class="btn-primary btn-inline">Map weer vrijgeven</button></p>`);
  } else if (m.fout) {
    regels.push(`<p class="warning-box"><strong>Schrijven naar de map is mislukt.</strong> ${esc(m.fout)} Je data is wél lokaal opgeslagen, dus er is niets kwijt — maar er staat even geen kopie in de map.
      <button type="button" id="datamap-herstel-btn" class="btn-primary btn-inline">Opnieuw proberen</button></p>`);
  }
  const bron = {
    'map-nieuwer': 'De map was nieuwer dan deze browser; die versie is overgenomen.',
    'lokaal-nieuwer': 'Deze browser was nieuwer dan de map; de map is bijgewerkt.',
    'map-gevuld': 'De map was nog leeg en is gevuld met wat er in deze browser stond.',
    'gelijk': 'Map en browser waren gelijk.',
    'geen-toegang': 'Bij het openen was de map nog niet vrijgegeven.',
    'leesfout': 'De map kon bij het openen niet gelezen worden.',
  }[m.bronBijStart] || null;

  el.innerHTML = regels.join('') + `
    <div class="input-row">
      <span class="status-pill ${m.fout ? 'warning' : 'good'}">📁 ${esc(m.naam || 'gekoppeld')}</span>
      <button id="datamap-ontkoppel-btn" class="btn-link">Ontkoppelen</button>
    </div>
    <div class="muted small">
      ${m.laatstGeschreven ? `Laatst weggeschreven: ${esc(fmtDate(m.laatstGeschreven))}.` : 'Nog niets weggeschreven sinds het openen.'}
      ${bron ? ' ' + esc(bron) : ''}
    </div>
    <div class="muted small">Bestanden in de map: <code>${MAP_DATA_BESTAND}</code> (de momentopnamen) en <code>${MAP_INSTELLINGEN_BESTAND}</code> (normen, markeringen, blokkades).</div>`;
  bindDataMapKnoppen();
}

function bindDataMapKnoppen() {
  const koppel = document.getElementById('datamap-koppel-btn');
  if (koppel) koppel.addEventListener('click', koppelDataMap);
  const herstel = document.getElementById('datamap-herstel-btn');
  if (herstel) herstel.addEventListener('click', herstelDataMapToegang);
  const ontkoppel = document.getElementById('datamap-ontkoppel-btn');
  if (ontkoppel) ontkoppel.addEventListener('click', ontkoppelDataMap);
}

async function koppelDataMap() {
  let handle;
  try {
    handle = await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (e) {
    if (e && e.name === 'AbortError') return;
    showErrorToast('Een map kiezen lukte niet: ' + (e.message || e.name));
    return;
  }
  try {
    if ((await handle.requestPermission({ mode: 'readwrite' })) !== 'granted') {
      showErrorToast('Zonder schrijfrechten op de map kan het dashboard er niets in kwijt.');
      return;
    }
  } catch (e) {
    showErrorToast('Toestemming vragen lukte niet: ' + (e.message || e.name));
    return;
  }
  state.dataMap.handle = handle;
  state.dataMap.naam = handle.name;
  state.dataMap.fout = null;
  await saveMapHandle(handle);
  // Meteen synchroniseren: staat er al data van een voorganger in die map, dan
  // wil je die nú zien en niet pas na een herstart.
  const uitkomst = await mapSynchroniseerBijStart();
  state.dataMap.bronBijStart = uitkomst ? uitkomst.uitkomst : null;
  renderDashboardFromState();
  renderDataMapCard();
}

async function herstelDataMapToegang() {
  if (!state.dataMap.handle) return;
  try {
    const stand = await state.dataMap.handle.requestPermission({ mode: 'readwrite' });
    if (stand !== 'granted') { showErrorToast('De map is niet vrijgegeven.'); return; }
  } catch (e) {
    showErrorToast('Vrijgeven lukte niet: ' + (e.message || e.name));
    return;
  }
  state.dataMap.fout = null;
  const uitkomst = await mapSynchroniseerBijStart();
  state.dataMap.bronBijStart = uitkomst ? uitkomst.uitkomst : null;
  renderDashboardFromState();
  renderDataMapCard();
}

async function ontkoppelDataMap() {
  if (!confirm('De koppeling met de map wordt verbroken. De bestanden in de map blijven staan en je data blijft in deze browser. Doorgaan?')) return;
  state.dataMap = { handle: null, naam: '', fout: null, laatstGeschreven: null, bronBijStart: null, bezig: false };
  await vergeetMapHandle();
  renderDataMapCard();
}

// ---------- Opvolging: het geheugen van je eigen beslissingen ----------
//
// Het dashboard kon alles zien behalve wat JIJ er al mee gedaan had. Daardoor
// meldde het elke week dezelfde storingen en moest je telkens opnieuw uit je
// hoofd filteren wat je al wist. Dat is het verschil tussen een overzicht en
// een hulpmiddel: een lijst die niet korter wordt van werken, wordt genegeerd.
//
// Drie markeringen, bewust niet meer:
//   gezien     - ik heb ernaar gekeken, er hoeft nu niets
//   opgepakt   - ligt bij iemand, laat me niet opnieuw porren
//   geparkeerd - bewust uitgesteld tot een datum
//
// Twee dingen maken dit veilig genoeg om echt te gebruiken, en zonder die twee
// zou ik het niet bouwen:
//
//  1. Parkeren loopt AF. Op de parkeerdatum komt de storing vanzelf terug in
//     de lijsten, met de melding dat de parkeertijd om is. Je kunt dus iets
//     wegzetten zonder het kwijt te raken.
//  2. Een markering VERVALT BIJ VERANDERING. Verandert de status van een
//     storing nadat je 'm hebt gemarkeerd, dan klopt je beslissing niet meer
//     met de werkelijkheid en wordt de markering als verouderd gemeld. Anders
//     park je iets dat daarna gaat schuiven en merk je dat nooit.
const OPVOLGING_KEY = 'nusdash_opvolging_v1';
const OPVOLGING_SOORTEN = {
  gezien: { label: 'Gezien', uitleg: 'bekeken, er hoeft nu niets', icon: '👁️' },
  opgepakt: { label: 'Opgepakt', uitleg: 'ligt bij iemand', icon: '🔧' },
  geparkeerd: { label: 'Geparkeerd', uitleg: 'bewust uitgesteld tot een datum', icon: '🅿️' },
};
// Zonder einddatum is parkeren hetzelfde als vergeten. Kies je er geen, dan
// valt het hierop terug.
const OPVOLGING_PARKEER_DAGEN = 14;

async function loadOpvolging() {
  try { return (await idbGet(OPVOLGING_KEY)) || {}; }
  catch (e) { console.error(e); return {}; }
}
async function saveOpvolging(map) {
  planMapSchrijf('instellingen');
  try { await idbSet(OPVOLGING_KEY, map); }
  catch (e) { showErrorToast('Opslaan van de markering is mislukt: ' + e.message); throw e; }
}
function opvolgingVan(order) { return (state.opvolging || {})[order] || null; }

// Zet of wist een markering. De status van dat moment gaat mee, zodat later te
// zien is of de storing sindsdien is opgeschoven.
function setOpvolging(order, soort, opts) {
  opts = opts || {};
  const map = Object.assign({}, state.opvolging);
  if (!soort) { delete map[order]; state.opvolging = map; return; }
  const bestaand = map[order] || {};
  map[order] = {
    soort,
    sinds: bestaand.soort === soort ? (bestaand.sinds || new Date().toISOString()) : new Date().toISOString(),
    tot: soort === 'geparkeerd' ? (opts.tot || dagPlus(vandaagIso(), OPVOLGING_PARKEER_DAGEN)) : undefined,
    notitie: opts.notitie !== undefined ? opts.notitie : (bestaand.notitie || ''),
    bijStatus: opts.bijStatus !== undefined ? opts.bijStatus : (opts.storing ? opts.storing.ovStatus : bestaand.bijStatus),
  };
  state.opvolging = map;
}
function vandaagIso() { return new Date().toISOString().slice(0, 10); }

// De markering zoals die er NU voor staat, afgezet tegen de werkelijkheid.
// Geeft terug of 'ie nog geldt, en zo nee waarom niet — dat laatste is wat de
// gebruiker moet zien.
function opvolgingStand(s, peilDag) {
  const m = opvolgingVan(s.order);
  if (!m || !OPVOLGING_SOORTEN[m.soort]) return null;
  const vandaag = peilDag || vandaagIso();
  const verlopen = m.soort === 'geparkeerd' && m.tot && m.tot <= vandaag;
  // Alleen een échte statuswissel telt als verandering. Een storing zonder
  // status aan beide kanten, of een markering van voor we de status
  // meeschreven, is geen signaal.
  const verschoven = !!m.bijStatus && !!s.ovStatus && m.bijStatus !== s.ovStatus;
  return {
    soort: m.soort,
    label: OPVOLGING_SOORTEN[m.soort].label,
    icon: OPVOLGING_SOORTEN[m.soort].icon,
    sinds: m.sinds || null,
    tot: m.tot || null,
    notitie: m.notitie || '',
    bijStatus: m.bijStatus || null,
    verlopen,
    verschoven,
    // Verbergen mag alleen zolang de markering nog ergens op slaat.
    actief: !verlopen && !verschoven,
    dagenTot: m.tot ? dagenTussen(vandaag, m.tot) : null,
  };
}
// Eén regel onder een lijst die korter is geworden doordat jij er al iets mee
// hebt gedaan. Een lijst die stilletjes inkrimpt is niet te vertrouwen; deze
// regel maakt het verschil tussen "er is niets" en "ik heb het weggezet".
function opvolgingVerborgenHtml(aantal) {
  if (!aantal) return '';
  return `<p class="muted small">${aantal === 1 ? '1 storing is' : `${aantal} storingen zijn`} hier weggelaten omdat ${aantal === 1 ? 'die' : 'die'} als gezien, opgepakt of geparkeerd ${aantal === 1 ? 'staat' : 'staan'}. ${aantal === 1 ? 'Die komt' : 'Die komen'} vanzelf terug zodra de parkeertijd om is of de status verandert.${isStaticExport ? '' : ' Je ziet en wijzigt de markering in de volledige lijst, kolom Opvolging.'}</p>`;
}
// Mag deze storing uit een "hier moet iets gebeuren"-lijst worden gelaten?
function opvolgingVerbergt(s, peilDag) {
  const st = opvolgingStand(s, peilDag);
  return !!st && st.actief;
}

const OV_BLOCK_STATUS_KEY = 'nusdash_ov_block_status_v1';
async function loadOvBlockStatusMap() {
  try { return (await idbGet(OV_BLOCK_STATUS_KEY)) || {}; }
  catch (e) { console.error(e); return {}; }
}
async function saveOvBlockStatusMap(map) {
  planMapSchrijf('instellingen');
  try { await idbSet(OV_BLOCK_STATUS_KEY, map); }
  catch (e) { showErrorToast('Opslaan van de blokkade-reden is mislukt: ' + e.message); throw e; }
}

async function getStorageEstimate() {
  if (navigator.storage && navigator.storage.estimate) {
    try { return await navigator.storage.estimate(); }
    catch (e) { return null; }
  }
  return null;
}

// Back-up: alle weken (beide bakken) en instellingen (types/namenlijsten) in
// één downloadbaar JSON-bestand, los van de browseropslag.
async function exportBackup() {
  const backup = {
    exportedAt: new Date().toISOString(),
    version: 1,
    ovSnapshots: await loadSnapshots(),
    typeWhitelist: await loadTypeWhitelist(),
    ovBlockStatus: await loadOvBlockStatusMap(),
    bijnaVerlopenThreshold: await loadBijnaVerlopenThreshold(),
    capaciteit: await loadCapaciteit(),
    statusStreef: await loadStatusStreef(),
    doorlooptijdNorm: await loadDoorlooptijdNorm(),
    blokkadeUitsluiten: await loadBlokkadeUitsluiten(),
    gatenUitsluiten: await loadGatenUitsluiten(),
    opvolging: await loadOpvolging(),
  };
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `nus-dashboard-backup-${new Date().toISOString().slice(0, 10)}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  await saveLastBackupAt(new Date().toISOString());
  state.lastBackupAt = await loadLastBackupAt();
  renderBackupReminder();
  renderBackupStatus();
}

// Voorkomt dat de HTML-parser een ingebedde </script> of </style> als een
// vroegtijdig einde van de omringende tag interpreteert. Nodig omdat de
// ingebakken app.js-broncode zélf de tekst "</script>" bevat (in deze functie).
function escapeForInlineTag(str, tag) {
  const re = new RegExp('</(' + tag + ')', 'gi');
  return str.replace(re, '<\\/$1');
}

// Bouwt één zelfstandig .html-bestand met de huidige data erin gebakken:
// bekijk-alleen, maar met dezelfde tabbladen/filters/sortering/klikbare
// tegels als het echte dashboard. Bedoeld om in een gedeelde werkmap te
// zetten zodat teamleden 'm gewoon kunnen dubbelklikken.
function buildStandaloneExport() {
  if (!window.__EXPORT_CSS__ || !window.__EXPORT_APPJS__ || !window.__EXPORT_HTML_SHELL__) {
    throw new Error('export-template.js ontbreekt of is niet meegeladen — kan geen zelfstandig bestand genereren.');
  }
  const data = {
    ovSnapshots: state.snapshots,
    typeWhitelist: state.typeWhitelist,
    ovBlockStatus: state.ovBlockStatus,
    bijnaVerlopenThreshold: state.bijnaVerlopenThreshold,
    statusStreef: state.statusStreef,
    doorlooptijdNorm: state.doorlooptijdNorm,
    blokkadeUitsluiten: state.blokkadeUitsluiten,
    gatenUitsluiten: state.gatenUitsluiten,
    opvolging: state.opvolging,
    exportedAt: new Date().toISOString(),
  };
  const dataScript = escapeForInlineTag('window.__DASHBOARD_DATA__ = ' + JSON.stringify(data) + ';', 'script');
  const appJs = escapeForInlineTag(window.__EXPORT_APPJS__, 'script');
  const css = escapeForInlineTag(window.__EXPORT_CSS__, 'style');
  const dateLabel = new Date().toISOString().slice(0, 10);

  return `<!doctype html>
<html lang="nl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>NUS Dashboard — Weekoverzicht (${dateLabel})</title>
<style>${css}</style>
</head>
<body>
${window.__EXPORT_HTML_SHELL__}
<script>${dataScript}</script>
<script>${appJs}</script>
</body>
</html>`;
}

// Het bestand inlezen en controleren, zonder er iets mee te doen. Gescheiden
// van het toepassen, zodat er eerst verteld kan worden wát er zou veranderen.
// Bij een overdracht is dit het gevaarlijkste moment van de hele tool: één
// verkeerd bestand en er verdwijnt stilletjes maanden historie.
async function leesBackup(file) {
  let backup;
  try {
    backup = JSON.parse(await file.text());
  } catch (e) {
    throw new Error('bestand is geen geldig back-upbestand (JSON kon niet worden gelezen)');
  }
  if (!backup || typeof backup !== 'object') throw new Error('bestand is geen geldig back-upbestand');
  if (!Array.isArray(backup.ovSnapshots)) throw new Error('bestand bevat geen opgeslagen updates — dit lijkt geen back-up van dit dashboard');
  return backup;
}

// Wat verandert er als je dit bestand terugzet? In updates en in historie,
// want dat zijn de twee dingen die je kwijt kunt raken.
function backupVergelijking(backup) {
  const nu = state.snapshots || [];
  const straks = backup.ovSnapshots || [];
  const laatsteDag = (lijst) => lijst.length
    ? lijst.map(sn => sn.week).sort().slice(-1)[0] : null;
  return {
    nuAantal: nu.length,
    straksAantal: straks.length,
    nuTot: laatsteDag(nu),
    straksTot: laatsteDag(straks),
    verliesUpdates: Math.max(0, nu.length - straks.length),
    gemaaktOp: backup.exportedAt || null,
  };
}


async function pasBackupToe(backup) {
  if (Array.isArray(backup.ovSnapshots)) await saveSnapshots(backup.ovSnapshots);
  if (Array.isArray(backup.typeWhitelist)) await saveTypeWhitelist(backup.typeWhitelist);
  if (backup.ovBlockStatus && typeof backup.ovBlockStatus === 'object') await saveOvBlockStatusMap(backup.ovBlockStatus);
  if (Number.isFinite(backup.bijnaVerlopenThreshold) && backup.bijnaVerlopenThreshold > 0) await saveBijnaVerlopenThreshold(backup.bijnaVerlopenThreshold);
  if (backup.capaciteit && typeof backup.capaciteit === 'object') await saveCapaciteit(backup.capaciteit);
  if (backup.statusStreef && typeof backup.statusStreef === 'object') await saveStatusStreef(schoonStatusStreef(backup.statusStreef));
  if (Number.isFinite(backup.doorlooptijdNorm) && backup.doorlooptijdNorm > 0) await saveDoorlooptijdNorm(backup.doorlooptijdNorm);
  if (Array.isArray(backup.blokkadeUitsluiten)) await saveBlokkadeUitsluiten(backup.blokkadeUitsluiten.filter(r => r in OV_BLOCK_REASON_LABELS));
  if (typeof backup.gatenUitsluiten === 'boolean') await saveGatenUitsluiten(backup.gatenUitsluiten);
  if (backup.opvolging && typeof backup.opvolging === 'object') await saveOpvolging(backup.opvolging);
}

// Bouwt, in één keer over alle bestaande OV-snapshots (nieuwste eerst), een
// opzoektabel van de laatst bekende gebiedscode/status per ordernummer. Wordt
// gebruikt om net-verwerkte storingen aan te vullen met de waarde die deze
// paste zelf niet had (zie OV_STATUS_RE hierboven): een status-weergave-paste
// mist de gebiedscode, een gewone paste mist de status — allebei blijven ze
// zo bekend totdat een nieuwere paste een andere waarde meebrengt.
function buildLastKnownOvFieldMaps(snapshots) {
  const sorted = snapshots.slice().sort((a, b) => b.week.localeCompare(a.week) || b.savedAt.localeCompare(a.savedAt));
  const gebiedscodeByOrder = {};
  const statusByOrder = {};
  sorted.forEach(sn => {
    sn.storingen.forEach(s => {
      if (s.gebiedscode && !(s.order in gebiedscodeByOrder)) gebiedscodeByOrder[s.order] = s.gebiedscode;
      if (s.ovStatus && !(s.order in statusByOrder)) statusByOrder[s.order] = s.ovStatus;
    });
  });
  return { gebiedscodeByOrder, statusByOrder };
}
function enrichWithCarriedForwardOvFields(storingen, priorSnapshots) {
  const { gebiedscodeByOrder, statusByOrder } = buildLastKnownOvFieldMaps(priorSnapshots);
  storingen.forEach(s => {
    if (!s.gebiedscode && gebiedscodeByOrder[s.order]) s.gebiedscode = gebiedscodeByOrder[s.order];
    if (!s.ovStatus && statusByOrder[s.order]) s.ovStatus = statusByOrder[s.order];
  });
}

/* ---------- Derived helpers ---------- */

// Regio wordt bepaald door de gebiedscode die voor de storing stond in de
// paste: ZZE9 en ZZE10 (A/B) zijn Regio Haarlem, ZZE5 t/m ZZE8 (A/B) zijn
// Regio Leiden. Alles wat daar niet in past — een ontbrekende code, een nieuw
// gebied, of een verschrijving — valt onder "Overig".
//
// Bewust twee opgesomde lijsten in plaats van "Haarlem, en al het andere is
// Leiden". Bij die catch-all belandde een onbekende of verkeerd overgenomen
// code geruisloos in Regio Leiden, waar 'm niemand als vreemde eend opmerkt;
// nu valt 'ie op als "Overig" (zie ook onbekendeGebiedscodes hieronder).
const REGIO_NUMMERS = { Haarlem: [9, 10], Leiden: [5, 6, 7, 8] };
const REGIO_GROUP_ORDER = ['Haarlem', 'Leiden', 'Overig'];
const REGIO_GROUP_COLOR = { Haarlem: 'var(--series-1)', Leiden: 'var(--series-2)', Overig: 'var(--series-other)' };

// Het nummer los uitlezen in plaats van op tekst vergelijken: met
// startsWith zou "ZZE1..." ook op "ZZE10" lijken en andersom.
function gebiedsNummerOf(gebiedscode) {
  const m = (gebiedscode || '').toUpperCase().match(/^ZZE\s*(\d+)/);
  return m ? parseInt(m[1], 10) : null;
}

function regioGroupOf(s) {
  const nr = gebiedsNummerOf(s.gebiedscode);
  if (nr === null) return 'Overig';
  if (REGIO_NUMMERS.Haarlem.includes(nr)) return 'Haarlem';
  if (REGIO_NUMMERS.Leiden.includes(nr)) return 'Leiden';
  return 'Overig';
}

// Gebiedscodes die wél zijn ingevuld maar bij geen van beide regio's horen.
// Die wil je zien: het is óf een nieuw gebied dat in REGIO_NUMMERS moet, óf
// een typefout in de bron. Zonder signaal blijven ze onzichtbaar onder
// "Overig" hangen, samen met de storingen die helemaal geen code hebben.
function onbekendeGebiedscodes() {
  const codes = new Set();
  chronoSnapshots().forEach(sn => {
    typeFiltered(sn.storingen).forEach(s => {
      if (!s.gebiedscode) return;
      const nr = gebiedsNummerOf(s.gebiedscode);
      if (nr === null || (!REGIO_NUMMERS.Haarlem.includes(nr) && !REGIO_NUMMERS.Leiden.includes(nr))) {
        codes.add(s.gebiedscode);
      }
    });
  });
  return Array.from(codes).sort();
}
function regioGroupLabel(g) { return g === 'Overig' ? 'Overig' : `Regio ${g}`; }
function sortByGroupOrder(names) {
  return names.slice().sort((a, b) => REGIO_GROUP_ORDER.indexOf(a) - REGIO_GROUP_ORDER.indexOf(b));
}
function filterByActive(list) {
  if (state.activeFilter === 'Totaal') return list;
  return list.filter(s => regioGroupOf(s) === state.activeFilter);
}

// Zoeken op order of adres (plaats/straat/postcode) — case-insensitive,
// gedeeld tussen de drie volledige-lijst-tabellen.
function matchesSearch(s, query) {
  if (!query) return true;
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [s.order, s.city, s.street, s.postcode].some(v => (v || '').toLowerCase().includes(q));
}
function searchFiltered(list, query) { return list.filter(s => matchesSearch(s, query)); }

// Alleen storingen met een type in de whitelist tellen mee (zie "Type-filter").
function isTypeIncluded(s) { return state.typeWhitelist.includes(s.type); }

// Klantaanvragen zijn geen NUS-storingen: ze horen in geen enkel storingscijfer
// thuis (een schakelverzoek met nog 361 dagen zou elke telling, grafiek en
// prognose scheeftrekken). Ze worden hier op één plek buitengesloten, zodat
// alles wat via typeFiltered loopt automatisch klopt; ze krijgen hun eigen
// kaart op de Data-tab.
function isKlantaanvraag(s) { return s.soort === 'klantaanvraag'; }

// Wat meetelt in de werkvoorraad: geen klantaanvraag, en een type dat in het
// type-filter staat. Verder niets — er was een uitzondering voor
// "LS storing/schade" (die telde alleen mee met een losse "1" erbij, want dan
// was het een sanering), maar die "1" bleek in de bron niet betrouwbaar te
// worden ingevuld. Een telling die daarop leunt zegt dus niets, en een
// uitzondering die je niet kunt vertrouwen is erger dan geen uitzondering:
// hij haalt stilletjes regels uit je werkvoorraad.
function telAlsStoring(s) {
  return !isKlantaanvraag(s) && isTypeIncluded(s);
}
function typeFiltered(list) { return list.filter(telAlsStoring); }

// De grens voor "Bijna verlopen" (serious) is instelbaar (zie Meetafspraken);
// "Aandacht" (warning) begint waar die grens ophoudt en loopt door tot 3
// dagen later, zodat die band evenredig meeschuift met de drempel.
function statusOf(s) {
  const t = state.bijnaVerlopenThreshold || DEFAULT_BIJNA_VERLOPEN_THRESHOLD;
  if (s.overdue) return 'critical';
  if (s.daysLeft <= t) return 'serious';
  if (s.daysLeft <= t + 3) return 'warning';
  return 'good';
}
const STATUS_LABELS = { good: 'Op tijd', warning: 'Aandacht', serious: 'Bijna verlopen', critical: 'Verlopen' };
const STATUS_ICONS = { good: '✓', warning: '!', serious: '⚠', critical: '✕' };
const STATUS_ORDER = ['good', 'warning', 'serious', 'critical'];

// Tabelweergave van de dagen-status-pill, met een apart icoon + accent voor
// verlopen storingen waar iets moet gebeuren: geen uitvoeringsdatum, óf een
// uitvoeringsdatum die zelf ook al verstreken is.
function renderDaysPill(s) {
  const status = statusOf(s);
  const daysText = s.overdue ? `${Math.abs(s.daysLeft)} dgn verlopen` : (s.daysLeft === 0 ? 'verloopt vandaag' : `nog ${s.daysLeft} dgn`);
  const unplanned = isActionableOverdue(s);
  const expiredPlan = !unplanned && isActionableExpiredDate(s);
  let icon = STATUS_ICONS[status];
  let cls = `status-pill ${status}`;
  let title = '';
  if (unplanned) {
    icon = '⛔'; cls += ' status-pill-unplanned'; title = 'Verlopen én nog geen uitvoeringsdatum — actie nodig';
  } else if (expiredPlan) {
    icon = '⏰'; cls += ' status-pill-expired-date'; title = 'De geplande uitvoeringsdatum is zelf ook al verstreken — controleer de planning';
  }
  return `<span class="${cls}"${title ? ` title="${esc(title)}"` : ''}>${icon} ${esc(daysText)}</span>`;
}

function computeMutations(current, previous) {
  if (!previous) return { nieuw: [], uitgegaan: [], hasPrevious: false, vorigeDag: null };
  const curOrders = new Set(current.map(s => s.order));
  const prevOrders = new Set(previous.storingen.map(s => s.order));
  const nieuw = current.filter(s => !prevOrders.has(s.order));
  const uitgegaan = previous.storingen.filter(s => !curOrders.has(s.order));
  return { nieuw, uitgegaan, hasPrevious: true, vorigeDag: previous.week || null };
}

// Een meetdag is een kalenderdag ('2026-08-17'), geen tijdstip. new Date()
// leest zo'n string als middernacht UTC, en de datum wordt daarna met lokale
// getters weer uitgelezen — ten westen van Greenwich levert dat een dag te
// vroeg op. Vandaar één plek die een kalenderdag als lokale datum opbouwt;
// alles met een echt tijdstip (een uitvoeringsdatum, een opslagmoment) blijft
// gewoon door new Date() gaan.
const KALENDERDAG_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
function dagBegin(waarde) {
  const m = typeof waarde === 'string' ? waarde.match(KALENDERDAG_RE) : null;
  if (m) return new Date(+m[1], +m[2] - 1, +m[3]);
  return new Date(waarde);
}

function fmtDate(iso) {
  if (!iso) return '—';
  const d = dagBegin(iso);
  const days = ['zo','ma','di','wo','do','vr','za'];
  const months = ['jan','feb','mrt','apr','mei','jun','jul','aug','sep','okt','nov','dec'];
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${d.getDate()} ${months[d.getMonth()]} ${d.getFullYear()}, ${hh}:${mm}`;
}

// Alleen de dag. Een meetdag is een kalenderdag ('2026-08-17'); fmtDate zou
// daar een 00:00 achter plakken die er niet is en die suggereert dat het
// tijdstip iets betekent. Het jaartal alleen waar de ruimte het toelaat —
// in een kolomkop kost het alleen maar breedte.
function fmtDag(iso, metJaar) {
  if (!iso) return '—';
  const d = dagBegin(iso);
  const months = ['jan','feb','mrt','apr','mei','jun','jul','aug','sep','okt','nov','dec'];
  return `${d.getDate()} ${months[d.getMonth()]}${metJaar ? ' ' + d.getFullYear() : ''}`;
}
function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }

/* ---------- State ---------- */

const state = {
  snapshots: [],
  typeWhitelist: [],
  activeFilter: 'Totaal',
  sortState: { key: 'daysLeft', dir: 1 },
  gebiedSortState: { key: 'nuOpen', dir: -1 },
  gebiedOpen: new Set(),
  wvSortState: { key: 'nuOpen', dir: -1 },
  lastBackupAt: null,
  capaciteit: { meetdienst: 0, mio: 0 },
  statusStreef: {},
  doorlooptijdNorm: DEFAULT_DOORLOOPTIJD_NORM,
  blokkadeUitsluiten: DEFAULT_BLOKKADE_UITSLUITEN.slice(),
  gatenUitsluiten: true,
  opvolging: {},
  // handle: de gekoppelde map; de rest is zichtbare stand voor de kaart.
  dataMap: { handle: null, naam: '', fout: null, laatstGeschreven: null, bronBijStart: null, bezig: false },
  stagnatieFilter: null,
  boxplotSchaal: 'whisker',
  boxplotViewMode: 'chart',
  stagnatieSortState: { key: 'traject', dir: -1 },
  werklijstFilter: null,
  historieQuery: '',
  historieSortState: { key: 'eerst', dir: -1 },
  recidiveMode: 'straat',
  clusterMode: 'pc4',
  lijstSoort: 'nus',
  lijstHerkend: null,
  lijstHandmatig: false,
  inUitPeriode: '30',
  mioLeeftijdFilter: 'alles',
  recidiveSortState: { key: 'aantal', dir: -1 },
  recidiveOpen: new Set(),
  regioViewMode: 'chart',
  trendViewMode: 'chart',
  trendGroep: 'regio',
  trendPeriode: '30',
  statDetailFilter: null,
  statDetailOrders: null,
  ovBlockStatus: {},
  searchQuery: '',
  // Bevriest welke orders + categorie in "Aandacht deze week" staan, zodat
  // een rij niet meteen verdwijnt zodra je 'm daar blokkeert (zelfde reden als
  // state.statDetailOrders hierboven). Wordt op null gezet bij echte
  // datawijzigingen (nieuwe week verwerkt/verwijderd, back-up hersteld) zodat
  // de lijst dan opnieuw wordt opgebouwd.
  bijnaVerlopenThreshold: DEFAULT_BIJNA_VERLOPEN_THRESHOLD,
};

/* ---------- Tooltip ---------- */

const tooltipEl = document.getElementById('tooltip');
function showTooltip(evt, html) {
  tooltipEl.innerHTML = html;
  tooltipEl.classList.remove('hidden');
  moveTooltip(evt);
}
function moveTooltip(evt) {
  tooltipEl.style.left = (evt.clientX + 14) + 'px';
  tooltipEl.style.top = (evt.clientY + 14) + 'px';
}
function hideTooltip() { tooltipEl.classList.add('hidden'); }

/* ---------- Foutmeldingen (toasts) ---------- */

// Zichtbare melding voor mislukte opslagacties — zonder dit zou een fout bij
// het wegschrijven naar IndexedDB (schijf/opslaglimiet vol, IndexedDB
// geblokkeerd in bepaalde privénavigatie-modi, ...) alleen in de
// browserconsole belanden terwijl de UI gewoon doorgaat alsof het gelukt is.
function showErrorToast(message) {
  const container = document.getElementById('toast-container');
  if (!container) { console.error(message); return; }
  const toast = document.createElement('div');
  toast.className = 'toast';
  toast.innerHTML = `<span class="toast-icon" aria-hidden="true">⚠️</span><span>${esc(message)}</span>`;
  toast.addEventListener('click', () => dismissToast(toast));
  container.appendChild(toast);
  requestAnimationFrame(() => toast.classList.add('toast-visible'));
  setTimeout(() => dismissToast(toast), 8000);
}
function dismissToast(toast) {
  if (!toast.isConnected) return;
  toast.classList.remove('toast-visible');
  setTimeout(() => toast.remove(), 200);
}

// Voor tegels zonder eigen uitklaplijst (de storingen erachter staan al
// zichtbaar elders op de pagina): springt ernaartoe en licht 'm even op,
// zodat "elke tegel is klikbaar" geldt zonder dezelfde lijst dubbel te tonen.
function scrollToAndHighlight(id) {
  const el = document.getElementById(id);
  if (!el) return;
  // Zit het doelwit in een ingeklapt <details>-blok (bv. "Trends, grafieken &
  // mutaties"), klap dat dan eerst open — anders scrollt dit naar een dichte
  // regel in plaats van naar de daadwerkelijke data.
  const details = el.closest('details');
  if (details && !details.open) details.open = true;
  el.scrollIntoView({ behavior: 'smooth', block: 'center' });
  el.classList.remove('flash-highlight');
  void el.offsetWidth; // forceer reflow zodat de animatie herstart bij snel opnieuw klikken
  el.classList.add('flash-highlight');
  setTimeout(() => el.classList.remove('flash-highlight'), 1700);
}

/* ---------- Rendering: stat tiles ---------- */

// Een storing is "onbeheerd verlopen" als het target al gemist is én er nog
// geen uitvoeringsdatum gepland staat — dáár kunnen we nog op sturen door 'm
// alsnog in te plannen. Verlopen storingen die al wél een datum hebben, lopen
// gewoon (te laat, maar onderweg) — tenzij die datum zélf ook al voorbij is,
// zie isExpiredExecutionDate hieronder.
function isUnplannedOverdue(s) { return !!s.overdue && !s.executionDate; }

// Verlopen mét een geplande uitvoeringsdatum, maar die datum ligt zelf ook al
// in het verleden: de storing staat dus nog open terwijl de geplande
// uitvoering al had moeten zijn gebeurd. Dit oogt in de tabel "geregeld"
// (er staat een datum) maar is dat dus niet — precies het inzicht dat nodig
// is om hierop te kunnen sturen.
// Vergelijkt op kalenderdag (niet exacte tijd): een uitvoering die vandaag
// gepland staat telt nog niet als verstreken, ook al is het geplande tijdstip
// vandaag al gepasseerd — de dag is immers nog niet om.
function isExpiredExecutionDate(s, peilDag) {
  if (!s.overdue || !s.executionDate) return false;
  const execDay = new Date(s.executionDate);
  execDay.setHours(0, 0, 0, 0);
  // Zonder peildag: vandaag. Mét: de dag waarop die momentopname is gemaakt —
  // nodig voor een terugblik, want anders wordt de stand van vorige week
  // beoordeeld met een datum die toen nog niet verstreken was.
  const grens = peilDag ? dagBegin(peilDag) : new Date();
  grens.setHours(0, 0, 0, 0);
  return execDay.getTime() < grens.getTime();
}

// Sommige storingen moeten openblijven maar daar kunnen wij niets meer aan
// doen (bv. wachten op Aannemerij, of overgedragen aan Aanleg). Eenmaal zo
// gemarkeerd hoeft die storing niet meer als "actie nodig" op te vallen —
// dat is precies waarom dit bestaat: niet elke week opnieuw dezelfde lang
// openstaande storingen langslopen.
const OV_BLOCK_REASON_LABELS = { rezap: 'Aannemerij', aanleg: 'Naar Aanleg', uitvoerder: 'Uitvoerder', onderzoek: 'Onderzoek loopt' };
// Storingen die 4+ weken onafgebroken geblokkeerd staan zijn het waard om
// nog eens te checken — een tekort bij de aannemerij van 2 maanden geleden is misschien
// allang opgelost.
const OV_BLOCK_STALE_DAYS = 28;
function ovBlockStatusOf(order) { return state.ovBlockStatus[order] || {}; }
// Zonder peildag: de blokkade zoals die nu staat. Mét peildag: de blokkade
// zoals die in díé momentopname was vastgelegd (zie blokkadeReden, dat sinds
// begin af aan wordt meegeschreven bij elke plakactie). Een blokkade die je
// vandaag zet, hoort niet met terugwerkende kracht in de kolom van vorige week
// te verschijnen. Momentopnamen van vóór het meeschrijven hebben geen
// blokkadeReden; die gelden als "toen niet geblokkeerd", wat eerlijker is dan
// de blokkade van vandaag erop plakken.
function isOvBlocked(s, peilDag) {
  if (peilDag) return !!s.blokkadeReden;
  return !!ovBlockStatusOf(s.order).reason;
}
function ovBlockDaysSince(order) {
  const since = ovBlockStatusOf(order).since;
  return since ? Math.round((Date.now() - new Date(since).getTime()) / 86400000) : null;
}
function isOvBlockStale(order) {
  const days = ovBlockDaysSince(order);
  return days !== null && days >= OV_BLOCK_STALE_DAYS;
}
// Zet de blokkade-reden en stempelt "since" alleen bij de overgang van
// niet-geblokkeerd naar geblokkeerd, zodat dit de duur van de HUIDIGE
// blokkade blijft — niet gereset door bv. een reden-wissel (rezap -> aanleg)
// of een toelichting bijwerken.
function setOvBlockReason(order, reason) {
  const cur = state.ovBlockStatus[order] || {};
  const since = reason ? (cur.reason ? cur.since : new Date().toISOString()) : undefined;
  state.ovBlockStatus[order] = { reason, note: cur.note || '', since };
}
function setOvBlockNote(order, note) {
  const cur = state.ovBlockStatus[order] || {};
  state.ovBlockStatus[order] = { reason: cur.reason, note, since: cur.since };
}
function blockSinceHtml(order) {
  const days = ovBlockDaysSince(order);
  if (days === null) return '';
  const stale = isOvBlockStale(order);
  return `<div class="ov-block-since${stale ? ' ov-block-since-stale' : ''}">sinds ${days} dag${days === 1 ? '' : 'en'}${stale ? ' — nog actueel?' : ''}</div>`;
}
function isActionableOverdue(s) { return isUnplannedOverdue(s) && !isOvBlocked(s); }
function isActionableExpiredDate(s) { return isExpiredExecutionDate(s) && !isOvBlocked(s); }
// Beide varianten van "verlopen én iets moet gebeuren" samen — gebruikt voor
// de rij-markering in de tabellen, die niet onderscheidt wélke reden het is.
function needsFollowUp(s) { return isActionableOverdue(s) || isActionableExpiredDate(s); }

// Elke klikbare OV NUS-tegel heeft een filterKey met een titel en een test-
// functie die bepaalt welke storingen erachter zitten — gebruikt door zowel
// de tegel zelf als door renderStatDetail() voor de uitklap-lijst.
// De workflow-stadia (OV_STATUS_ORDER) vervangen de oude "In onderzoek"/
// "Klaar voor inplannen"-kruisverwijzingstegels: die waren een gok op basis van
// of een order ook in de andere bak voorkwam, dit is de échte status uit de
// Instandhoudingsapp zelf.
const OV_STATUS_FILTER_KEYS = { 'Nieuw': 'statusNieuw', 'In onderzoek': 'statusOnderzoek', 'Onderzoek controleren': 'statusOnderzoekControleren', 'In voorbereiding': 'statusVoorbereiding', 'Planning': 'statusPlanning', 'In uitvoering': 'statusUitvoering' };
// "Mast geen spanning Infra" is het type waarbij een MIO-ploeg er in veel
// gevallen alleen op af kan, zonder Meetdienst. Ruim gematcht (hoofdletters en
// extra spaties variëren in de bron) maar wel op de hele woordgroep, zodat
// alleen dit type meetelt.
const MIO_TYPE_RE = /mast\s+geen\s+spanning/i;
function isMastGeenSpanning(s) { return MIO_TYPE_RE.test(s.type || ''); }

function statTileFilters() {
  const filters = {
    known: { title: 'Verlopen — uitvoering gepland', test: s => s.overdue && !!s.executionDate && !isExpiredExecutionDate(s) && !isOvBlocked(s) },
    verlopenDatum: { title: 'Uitvoeringsdatum verstreken', test: s => isActionableExpiredDate(s) },
    unknown: { title: 'Verlopen — uitvoering onbekend', test: s => isActionableOverdue(s) },
    bijnaVerlopen: { title: 'Bijna verlopen', test: s => statusOf(s) === 'serious' && !isOvBlocked(s) },
    geblokkeerd: { title: 'Geblokkeerd (Aannemerij / Naar Aanleg / Uitvoerder / Onderzoek loopt)', test: s => isOvBlocked(s) },
    mastGeenSpanning: { title: 'Mast geen spanning', test: s => isMastGeenSpanning(s) },
    // Markeringen die hun geldigheid hebben verloren: de parkeertijd is om, of
    // de storing is sindsdien van status veranderd. Zonder deze tegel komen ze
    // wel terug in de lijsten maar merk je niet dát ze terug zijn.
    opvolgingVervallen: {
      title: 'Markering vervallen (parkeertijd om of status veranderd)',
      test: s => { const st = opvolgingStand(s); return !!st && !st.actief; },
    },
  };
  OV_STATUS_ORDER.forEach(status => {
    filters[OV_STATUS_FILTER_KEYS[status]] = { title: `Status: ${status}`, test: s => s.ovStatus === status && !isOvBlocked(s) };
  });
  // "Nog niet eerder gezien" is iets anders dan de status "Nieuw", en ze
  // stonden eerder op dezelfde tegel. Dat kostte de werkvoorraad zijn
  // sluitende telling: een storing die al weken op status "Nieuw" staat is
  // niet meer nieuw-gezien, en viel daardoor buiten élke statustegel — bij een
  // bak die vooral in "Nieuw" zit telden de zes tegels op tot bijna niets
  // terwijl er van alles openstond. Ze staan nu uit elkaar:
  //  - de zes statustegels volgen de status uit de Instandhoudingsapp en
  //    tellen samen met "geblokkeerd" op tot het totaal;
  //  - "nog niet eerder gezien" is een mutatie (instroom), en hoort dus bij
  //    "afgesloten/uitgegaan", niet bij de voorraad.
  // Dat "Nieuw" als status scheef kan staan (een storing die meteen wordt
  // opgepakt toont al bij de eerste keer zien "In onderzoek") blijft waar,
  // maar dat is een reden om de instroom apart te tellen — niet om een gat in
  // de voorraadtelling te laten vallen.
  const firstSeenMap = firstSeenWeekMap();
  const sortedSnaps = state.snapshots.slice().sort((a, b) => a.week.localeCompare(b.week));
  const latestWeek = sortedSnaps.length ? sortedSnaps[sortedSnaps.length - 1].week : null;
  filters.nieuwGezien = {
    title: 'Nieuw binnengekomen (nog niet eerder gezien)',
    test: s => firstSeenMap[s.order] === latestWeek && !isOvBlocked(s),
  };
  return filters;
}

const OV_STATUS_ICONS = { 'Nieuw': '🆕', 'In onderzoek': '🔍', 'Onderzoek controleren': '🧐', 'In voorbereiding': '🧰', 'Planning': '🗓️', 'In uitvoering': '🚧' };

// Elke OV-tegel is nu klikbaar en toont dan (in #overdue-detail) een verloop-
// grafiekje van hoe die tegel's waarde zich ontwikkelt over alle opgeslagen
// momenten heen — inclusief meerdere updates op één dag. Alleen deze
// tegels hebben er daarnaast ook een rij-per-storing-tabel bij (de rest
// duplicerde toch al wat "Aandacht deze week"/"Volledige lijst" al tonen).
const OV_DETAIL_LIST_KEYS = new Set([...Object.values(OV_STATUS_FILTER_KEYS), 'nieuwGezien', 'geblokkeerd', 'mastGeenSpanning', 'opvolgingVervallen']);
const OV_TILE_TITLES = {
  totaal: 'Totaal open',
  verlopenDatum: 'Uitvoeringsdatum verstreken',
  unknown: 'Verlopen — uitvoering onbekend',
  afgesloten: 'Afgesloten / uitgegaan',
  geblokkeerd: 'Geblokkeerd (Aannemerij / Naar Aanleg / Uitvoerder / Onderzoek loopt)',
  opvolgingVervallen: 'Markering vervallen (parkeertijd om of status veranderd)',
  mastGeenSpanning: 'Mast geen spanning',
};
OV_STATUS_ORDER.forEach(status => { OV_TILE_TITLES[OV_STATUS_FILTER_KEYS[status]] = `Status: ${status}`; });
OV_TILE_TITLES.nieuwGezien = 'Nieuw binnengekomen (nog niet eerder gezien)';

// Berekent het verloop van één tegel over alle opgeslagen OV-momenten heen,
// mét de actieve regiotab (net als de tegel zelf). "afgesloten" is een
// uitzondering: dat is een verschil tússen opeenvolgende momenten (wat is
// verdwenen), geen standenmeting op één moment, dus dat telt per paar.
function ovTileTrendSeries(key) {
  const snaps = chronoSnapshots();
  if (key === 'afgesloten') {
    const points = [];
    for (let i = 1; i < snaps.length; i++) {
      const cur = filterByActive(typeFiltered(snaps[i].storingen));
      const prev = filterByActive(typeFiltered(snaps[i - 1].storingen));
      points.push({ week: snaps[i].week, savedAt: snaps[i].savedAt, value: computeMutations(cur, { storingen: prev }).uitgegaan.length });
    }
    return points;
  }
  const test = key === 'totaal' ? (() => true) : statTileFilters()[key].test;
  return snaps.map(sn => ({
    week: sn.week,
    savedAt: sn.savedAt,
    value: filterByActive(typeFiltered(sn.storingen)).filter(test).length,
  }));
}

// Rond een waarde af tot een "nette" stap (1/2/5 × een macht van 10) — het
// klassieke "nice numbers"-algoritme voor as-schaalverdeling.
function niceNumber(range, round) {
  if (range <= 0) return 1;
  const exponent = Math.floor(Math.log10(range));
  const fraction = range / Math.pow(10, exponent);
  let niceFraction;
  if (round) {
    if (fraction < 1.5) niceFraction = 1;
    else if (fraction < 3) niceFraction = 2;
    else if (fraction < 7) niceFraction = 5;
    else niceFraction = 10;
  } else {
    if (fraction <= 1) niceFraction = 1;
    else if (fraction <= 2) niceFraction = 2;
    else if (fraction <= 5) niceFraction = 5;
    else niceFraction = 10;
  }
  return niceFraction * Math.pow(10, exponent);
}
// Bepaalt een leesbare as-range die niet per se bij 0 begint, maar bij een
// ronde waarde net onder de laagst gemeten waarde — zodat schommelingen in een
// reeks die hoog blijft liggen (bv. steeds tussen 63 en 84) zichtbaar blijven
// i.p.v. samengeperst tegen de bovenkant van een 0-tot-max-as. Dit mag alleen
// bij lijn-grafieken (positie codeert de waarde): een staafgrafiek (bv.
// renderRegioChart) moet wél bij 0 beginnen, anders vervormt de balklengte zelf.
function niceAxisRange(minVal, maxVal, targetTicks) {
  if (minVal === maxVal) { minVal -= 1; maxVal += 1; }
  const range = niceNumber(maxVal - minVal, false);
  const step = niceNumber(range / targetTicks, true);
  const min = Math.max(0, Math.floor(minVal / step) * step);
  const max = Math.ceil(maxVal / step) * step;
  const ticks = Math.round((max - min) / step);
  return { min, max, step, ticks };
}

// Compacte lijn-grafiek voor in het detailpaneel — zelfde opzet als de grote
// "Trend over tijd"-grafiek, maar één lijn en zonder tabel-toggle (dat blijft
// voorbehouden aan de hoofdgrafiek).
function tileTrendChartHtml(points) {
  if (points.length < 2) {
    return '<p class="empty-note">Nog niet genoeg opgeslagen momenten voor een verloop — verwerk nog een update.</p>';
  }
  const leftPad = 36, rightPad = 12, topPad = 14, plotH = 110, bottomPad = 26;
  const plotW = Math.max(240, points.length * 46);
  const chartW = leftPad + plotW + rightPad;
  const chartH = topPad + plotH + bottomPad;
  const values = points.map(p => p.value);
  const { min: axisMin, max: axisMax, step, ticks } = niceAxisRange(Math.min(...values), Math.max(1, ...values), 4);
  const scaleY = plotH / (axisMax - axisMin);
  const stepX = plotW / (points.length - 1);
  const y = v => topPad + plotH - (v - axisMin) * scaleY;

  let gridSvg = '';
  for (let g = 0; g <= ticks; g++) {
    const val = axisMin + step * g;
    const gy = y(val);
    gridSvg += `<line class="grid-line" x1="${leftPad}" x2="${leftPad + plotW}" y1="${gy}" y2="${gy}" />`;
    gridSvg += `<text x="${leftPad - 8}" y="${gy + 3}" text-anchor="end">${Math.round(val)}</text>`;
  }
  // Meerdere updates op dezelfde dag -> label met tijd i.p.v. alleen datum,
  // anders staan er dubbele/onleesbare labels onder elkaar.
  const dateCounts = {};
  points.forEach(p => { dateCounts[p.week] = (dateCounts[p.week] || 0) + 1; });
  const xLabel = p => dateCounts[p.week] > 1 ? fmtDate(p.savedAt).split(', ')[1] : p.week.slice(5);
  const xLabels = points.map((p, i) => `<text x="${leftPad + i * stepX}" y="${topPad + plotH + 18}" text-anchor="middle">${esc(xLabel(p))}</text>`).join('');

  const linePts = points.map((p, i) => `${leftPad + i * stepX},${y(p.value)}`).join(' ');
  const markers = points.map((p, i) => {
    const cx = leftPad + i * stepX, cy = y(p.value);
    return `<circle class="tile-trend-pt" data-label="${esc(fmtDate(p.savedAt))}" data-val="${p.value}" cx="${cx}" cy="${cy}" r="3.5" fill="var(--series-1)" />`;
  }).join('');

  return `<svg class="chart-svg tile-trend-svg" viewBox="0 0 ${chartW} ${chartH}" width="100%" height="${chartH}">
      <line class="axis-line" x1="${leftPad}" x2="${leftPad}" y1="${topPad}" y2="${topPad + plotH}" />
      <line class="axis-line" x1="${leftPad}" x2="${leftPad + plotW}" y1="${topPad + plotH}" y2="${topPad + plotH}" />
      ${gridSvg}
      <polyline points="${linePts}" fill="none" stroke="var(--series-1)" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
      ${markers}
      ${xLabels}
    </svg>`;
}

function renderStatTiles(current, mutations) {
  const el = document.getElementById('stat-tiles');
  const total = current.length;
  const filters = statTileFilters();
  const expiredDateCount = current.filter(filters.verlopenDatum.test).length;
  const overdueUnknown = current.filter(filters.unknown.test).length;
  const geblokkeerdCount = current.filter(filters.geblokkeerd.test).length;
  const vervallenCount = current.filter(filters.opvolgingVervallen.test).length;
  const mioCount = current.filter(filters.mastGeenSpanning.test).length;
  // Drie soorten getallen die er eerder als één uniforme rij uitzagen, terwijl
  // ze niet bij elkaar optellen en niet hetzelfde betekenen:
  //  - werkvoorraad: het totaal en de statussen die samen dat totaal vormen;
  //  - signalen: risicocategorieën die dwars door die statussen heen lopen en
  //    elkaar ook onderling overlappen;
  //  - mutatie: "opgelost" is geen stand maar een verandering sinds gisteren.
  // Door ze te scheiden is meteen duidelijk wat wél en niet bij elkaar optelt.
  const tiles = [
    { groep: 'voorraad', key: 'totaal', icon: '📋', label: 'Totaal open', value: total, scrollTarget: 'ov-full-table-card' },
  ];
  OV_STATUS_ORDER.forEach(status => {
    const filterKey = OV_STATUS_FILTER_KEYS[status];
    const count = current.filter(filters[filterKey].test).length;
    tiles.push({ groep: 'voorraad', key: filterKey, icon: OV_STATUS_ICONS[status], label: status, value: count, filterKey });
  });
  tiles.push(
    { groep: 'signaal', key: 'verlopenDatum', icon: '⏰', label: 'Uitvoeringsdatum verstreken', value: expiredDateCount, deltaClass: expiredDateCount > 0 ? 'bad' : 'good',
      note: expiredDateCount > 0 ? 'geplande datum is zelf ook al voorbij — zie de werklijst' : 'geen', alert: expiredDateCount > 0, scrollTarget: 'werklijst-card' },
    { groep: 'signaal', key: 'unknown', icon: '⛔', label: 'Verlopen — uitvoering onbekend', value: overdueUnknown, deltaClass: overdueUnknown > 0 ? 'bad' : 'good',
      note: overdueUnknown > 0 ? 'nog niets ingepland — zie de werklijst' : 'geen', alert: overdueUnknown > 0, scrollTarget: 'werklijst-card' },
    { groep: 'mutatie', key: 'nieuwGezien', icon: '🆕', label: 'Nieuw binnengekomen', value: current.filter(filters.nieuwGezien.test).length,
      note: 'ordernummer nog nooit eerder gezien', filterKey: 'nieuwGezien' },
    { groep: 'mutatie', key: 'afgesloten', icon: '✅', label: 'Afgesloten / uitgegaan', value: mutations.hasPrevious ? mutations.uitgegaan.length : '—',
      note: mutations.hasPrevious ? `sinds ${mutations.vorigeDag || 'de vorige update'}` : 'nog geen eerdere dag' },
    { groep: 'inzet', key: 'mastGeenSpanning', icon: '🗼', label: 'Mast geen spanning', value: mioCount,
      note: total > 0 ? `${Math.round((mioCount / total) * 100)}% van alle open storingen` : 'geen open storingen', scrollTarget: 'cluster-card' },
    { groep: 'signaal', key: 'geblokkeerd', icon: '🔒', label: 'Geblokkeerd', value: geblokkeerdCount, note: 'Aannemerij / Naar Aanleg / Uitvoerder / Onderzoek loopt', filterKey: 'geblokkeerd' },
    { groep: 'signaal', key: 'opvolgingVervallen', icon: '⏳', label: 'Markering vervallen', value: vervallenCount,
      deltaClass: vervallenCount > 0 ? 'bad' : 'good',
      note: vervallenCount > 0 ? 'parkeertijd om of status veranderd — staan weer in de lijsten' : 'geen',
      alert: vervallenCount > 0, filterKey: 'opvolgingVervallen' },
  );
  // Elke tegel is nu klikbaar: altijd voor het verloop-grafiekje in het
  // paneel hieronder, en (waar van toepassing) óók voor de rij-per-storing-
  // lijst of het wegscrollen naar het bijbehorende kaartje verderop.
  const tegelHtml = (t) => {
    const selected = state.statDetailFilter === t.key ? ' stat-tile-selected' : '';
    const hasList = OV_DETAIL_LIST_KEYS.has(t.key);
    const hint = (hasList ? 'Klik voor lijst + verloop' : 'Klik voor verloop') + (t.scrollTarget ? ' ↓' : '');
    const clickAttrs = ` data-stat-filter="${t.key}"${t.scrollTarget ? ` data-scroll-target="${t.scrollTarget}"` : ''} tabindex="0" role="button" aria-expanded="${state.statDetailFilter === t.key}"`;
    // Een tegel op nul is meestal goed nieuws en hoeft niet net zo hard te
    // roepen als een tegel met werk erin — hij blijft leesbaar, maar treedt
    // terug zodat je oog naar de aantallen gaat die er wél toe doen.
    const nul = t.value === 0 ? ' stat-tile-zero' : '';
    return `
    <div class="stat-tile stat-tile-clickable${t.alert ? ' stat-tile-alert' : ''}${nul}${selected}" data-stat-key="${t.key}"${clickAttrs}>
      <div class="stat-tile-icon${t.deltaClass ? ' stat-tile-icon-' + t.deltaClass : ''}" aria-hidden="true">${t.icon}</div>
      <div class="label">${esc(t.label)}</div>
      <div class="value">${esc(t.value)}</div>
      ${t.note ? `<div class="delta ${t.deltaClass || ''}">${esc(t.note)}</div>` : ''}
      <div class="stat-tile-hint">${hint}</div>
    </div>`;
  };
  const GROEPEN = [
    // Geblokkeerd is uit de statustegels gehouden (daar gaat het om wat je kunt
    // oppakken), dus de zes statussen tellen op tot het totaal mínus de
    // geblokkeerde. Dat hoort er letterlijk bij te staan, anders lijkt een
    // sluitende telling niet te kloppen zodra er iets geblokkeerd is.
    { key: 'voorraad', label: 'Werkvoorraad', uitleg: 'De statussen tellen samen op tot het totaal; geblokkeerde storingen staan apart onder Signalen en zitten niet in een statustegel.' },
    { key: 'signaal', label: 'Signalen', uitleg: 'Lopen dwars door de statussen heen en kunnen elkaar overlappen.' },
    { key: 'inzet', label: 'Inzet', uitleg: 'Indeling op type, voor de planning — telt niet op bij de statussen.' },
    { key: 'mutatie', label: `Sinds ${mutations.vorigeDag || 'de vorige update'}`, uitleg: '' },
  ];
  el.innerHTML = GROEPEN.map(g => {
    const inGroep = tiles.filter(t => t.groep === g.key);
    if (inGroep.length === 0) return '';
    return `
      <div class="stat-group stat-group-${g.key}">
        <h3 class="stat-group-head">${esc(g.label)}${g.uitleg ? ` <span class="stat-group-note">${esc(g.uitleg)}</span>` : ''}</h3>
        <div class="stat-row">${inGroep.map(tegelHtml).join('')}</div>
      </div>`;
  }).join('');

  const activate = (key) => {
    const opening = state.statDetailFilter !== key;
    if (!opening) {
      state.statDetailFilter = null;
      state.statDetailOrders = null;
    } else {
      state.statDetailFilter = key;
      // Bevriest welke orders erin zitten op het moment van openen — anders
      // verdwijnt een rij meteen uit beeld zodra je 'm hier bewerkt (bv. een
      // blokkade-reden instellen bij "Verlopen — uitvoering onbekend" haalt
      // 'm per definitie uit die lijst). Alleen relevant voor tegels met een
      // eigen lijst — de rest toont straks alleen het verloop-grafiekje.
      state.statDetailOrders = OV_DETAIL_LIST_KEYS.has(key) ? current.filter(statTileFilters()[key].test).map(s => s.order) : null;
    }
    renderStatTiles(current, mutations);
    return opening;
  };
  el.querySelectorAll('[data-stat-filter]').forEach(tile => {
    const key = tile.dataset.statFilter;
    const scrollTarget = tile.dataset.scrollTarget;
    // Alleen scrollen bij het ÓPENEN van het paneel — anders spring je bij het
    // sluiten (nogmaals klikken) ineens weg van waar je net was.
    const handle = () => { if (activate(key) && scrollTarget) scrollToAndHighlight(scrollTarget); };
    tile.addEventListener('click', handle);
    tile.addEventListener('keydown', e => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); handle(); }
    });
  });

  renderStatDetail(current, mutations);
}

// Eén korte, menselijke zin bovenaan die samenvat hoe de week ervoor staat —
// zodat je niet meteen alle tegels hoeft door te rekenen om te weten of er
// iets te doen is. "Actie nodig" telt alleen de drie urgentiecategorieën en
// is dus niet hetzelfde als het aantal regels in de werklijst: die telt ook
// normoverschrijdingen en liggenblijvers mee.
function renderWeekSummaryBanner(current, mutations) {
  const el = document.getElementById('week-summary-banner');
  if (!el) return;
  const total = current.length;
  const filters = statTileFilters();
  const attentionCount = current.filter(s => ATTENTION_CATEGORIES.some(cat => filters[cat.key].test(s))).length;

  let mood, icon, text;
  if (attentionCount === 0) {
    mood = 'good'; icon = '🎉';
    text = total > 0
      ? `Niets vraagt nu om actie — alle <strong>${total}</strong> open ${total === 1 ? 'storing ligt' : 'storingen liggen'} op schema.`
      : 'Niets vraagt nu om actie.';
  } else {
    mood = 'attention'; icon = '⚡';
    text = `<strong>${attentionCount}</strong> van de <strong>${total}</strong> open ${total === 1 ? 'storing' : 'storingen'} ${attentionCount === 1 ? 'vraagt' : 'vragen'} om actie — zie "Vraagt om actie" hieronder.`;
  }
  if (mutations.hasPrevious) {
    text += ` Sinds ${mutations.vorigeDag ? esc(mutations.vorigeDag) : 'de vorige update'}: <strong>${mutations.nieuw.length}</strong> nieuw binnengekomen, <strong>${mutations.uitgegaan.length}</strong> opgelost.`;
  }

  el.className = `week-summary-banner week-summary-${mood}`;
  el.innerHTML = `<span class="week-summary-icon" aria-hidden="true">${icon}</span><p>${text}</p>`;
}

// Toont (indien een klikbare tegel is aangeklikt) de exacte lijst van
// storingen daarachter, zodat je niet handmatig door de hele tabel hoeft te
// zoeken naar welke opdrachten het precies betreft.
// Sub-filter binnen de "Mast geen spanning"-lijst: hoe lang staat de storing
// al in beeld. Elke mast moet één keer in de ISH-app worden nagekeken om te
// bepalen of 'ie met of zonder Meetdienst kan; wie dat dagelijks bijhoudt wil
// alleen de storingen zien die er sinds de vorige keer bij zijn gekomen, niet
// telkens de hele lijst opnieuw.
//
// "Eerst gezien" is de dag waarop het ordernummer voor het eerst in een update
// stond — niet de datum waarop de storing in werkelijkheid is ontstaan. In de
// eerste dagen na het begin van de metingen lijkt daardoor alles nieuw.
const MIO_LEEFTIJD_FILTERS = [
  { key: 'alles', label: 'Alles', dagen: null },
  { key: 'vandaag', label: 'Vandaag nieuw', dagen: 0 },
  { key: '7', label: 'Laatste 7 dagen', dagen: 7 },
  { key: '14', label: 'Laatste 14 dagen', dagen: 14 },
  { key: '30', label: 'Laatste 30 dagen', dagen: 30 },
];

// Per maand hoeveel "mast geen spanning" er binnenkwamen, hoeveel er opgelost
// zijn en wat er aan het eind van die maand open stond. Dat laatste is geen
// optelsom van de eerste twee over de maanden heen: een storing die in maart
// binnenkomt en in mei wordt opgelost, staat in maart en april ook nog open.
//
// Let op de eerste maand: alles wat al liep toen de metingen begonnen krijgt
// die startdatum als "eerst gezien", dus die maand telt te veel instroom. Dat
// wordt bij de tabel ook vermeld in plaats van stilzwijgend meegerekend.
function buildMioPerMaand() {
  const snaps = chronoSnapshots();
  if (snaps.length === 0) return [];
  const startMaand = snaps[0].week.slice(0, 7);

  const maanden = {};
  const ensure = (m) => {
    if (!maanden[m]) maanden[m] = { maand: m, nieuw: 0, opgelost: 0, eind: 0 };
    return maanden[m];
  };

  const gezien = new Set();
  snaps.forEach((sn, i) => {
    const maand = sn.week.slice(0, 7);
    const mio = typeFiltered(sn.storingen).filter(isMastGeenSpanning);
    const huidige = new Set(mio.map(s => s.order));
    mio.forEach(s => {
      if (!gezien.has(s.order)) { gezien.add(s.order); ensure(maand).nieuw++; }
    });
    if (i > 0) {
      typeFiltered(snaps[i - 1].storingen).filter(isMastGeenSpanning).forEach(s => {
        if (!huidige.has(s.order)) ensure(maand).opgelost++;
      });
    }
    // De laatste meetdag binnen een maand bepaalt de eindstand van die maand.
    ensure(maand).eind = huidige.size;
  });

  return Object.values(maanden)
    .sort((a, b) => a.maand.localeCompare(b.maand))
    .map(m => Object.assign({}, m, { onvolledig: m.maand === startMaand }));
}

const MAAND_NAMEN = ['januari', 'februari', 'maart', 'april', 'mei', 'juni', 'juli', 'augustus', 'september', 'oktober', 'november', 'december'];
function maandLabel(ym) {
  const [jaar, maand] = ym.split('-');
  return `${MAAND_NAMEN[parseInt(maand, 10) - 1]} ${jaar}`;
}

function mioPerMaandHtml() {
  const rijen = buildMioPerMaand();
  if (rijen.length === 0) return '';
  const body = rijen.map(m => `<tr>
    <td>${esc(maandLabel(m.maand))}${m.onvolledig ? ' <span class="muted small">(deels)</span>' : ''}</td>
    <td class="num">${m.nieuw}</td>
    <td class="num">${m.opgelost}</td>
    <td class="num">${m.eind}</td>
  </tr>`).join('');
  const totaalNieuw = rijen.reduce((sum, m) => sum + m.nieuw, 0);
  return `<details class="details-card mio-maand">
      <summary>📅 Per maand bekijken</summary>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Maand</th><th class="num">Nieuw</th><th class="num">Opgelost</th><th class="num">Open aan eind</th></tr></thead>
          <tbody>${body}</tbody>
        </table>
      </div>
      <p class="muted small">${totaalNieuw} masten sinds het begin van de metingen. "Open aan eind" is de stand op de laatste meetdag van die maand — dat is geen optelsom van nieuw en opgelost, want een mast die in de ene maand binnenkomt en in een latere wordt opgelost staat er tussendoor ook nog open.${rijen[0].onvolledig ? ` De eerste maand (${esc(maandLabel(rijen[0].maand))}) staat op "deels": alles wat al liep toen de metingen begonnen kreeg die startdatum, dus daar telt de instroom te hoog.` : ''}</p>
    </details>`;
}

function renderStatDetail(current, mutations) {
  const container = document.getElementById('overdue-detail');
  const filterKey = state.statDetailFilter;
  if (!filterKey) { container.classList.add('hidden'); container.innerHTML = ''; return; }

  const hasList = OV_DETAIL_LIST_KEYS.has(filterKey);
  container.classList.remove('hidden');

  // Bij "Geblokkeerd" kun je de blokkade-reden direct hier aanpassen. Tegels
  // zonder eigen lijst (Totaal, de 2 rode tegels, Afgesloten) tonen alleen het
  // verloop-grafiekje — hun storingen staan toch al in "Aandacht deze
  // week"/"Volledige lijst"/"Mutaties", een 2e tabel zou dat dubbelop tonen.
  const showBlock = filterKey === 'geblokkeerd' && !isStaticExport;

  let badgeCount, body;
  const toonLeeftijdFilter = filterKey === 'mastGeenSpanning';
  let leeftijdBalk = '';
  let leeftijdNoot = '';
  let maandBlok = '';

  if (hasList) {
    const orderSet = new Set(state.statDetailOrders || []);
    let list = current.filter(s => orderSet.has(s.order));
    const firstSeenMap = firstSeenWeekMap();

    if (toonLeeftijdFilter) {
      const snaps = chronoSnapshots();
      const vandaag = snaps.length ? snaps[snaps.length - 1].week : null;
      const gekozen = MIO_LEEFTIJD_FILTERS.find(f => f.key === state.mioLeeftijdFilter) || MIO_LEEFTIJD_FILTERS[0];
      const totaalVoorFilter = list.length;
      if (gekozen.dagen !== null && vandaag) {
        list = list.filter(s => {
          const eerst = firstSeenMap[s.order];
          if (!eerst) return false;
          const leeftijd = dagenTussen(eerst, vandaag);
          return leeftijd >= 0 && leeftijd <= gekozen.dagen;
        });
      }
      leeftijdBalk = `<div class="filter-tabs mio-leeftijd" id="mio-leeftijd">`
        + MIO_LEEFTIJD_FILTERS.map(f => `<button type="button" class="filter-tab${f.key === gekozen.key ? ' active' : ''}" data-mio-leeftijd="${f.key}">${esc(f.label)}</button>`).join('')
        + `</div>`;
      maandBlok = mioPerMaandHtml();
      leeftijdNoot = `<p class="muted small">${list.length} van de ${totaalVoorFilter} openstaande masten`
        + `${gekozen.dagen === null ? '' : gekozen.dagen === 0 ? ' zijn vandaag voor het eerst gezien' : ` zijn in de laatste ${gekozen.dagen} dagen voor het eerst gezien`}.`
        + ` "Eerst gezien" is de dag waarop de storing in dit dashboard verscheen, niet de werkelijke meldingsdatum.`
        + `${list.length > 0 && !isStaticExport ? ' <button type="button" class="btn-link" id="copy-mio-orders">📋 Kopieer ordernummers</button>' : ''}</p>`;
    }

    badgeCount = list.length;
    body = list.length === 0
      ? '<p class="empty-note">Geen storingen in deze lijst.</p>'
      : `<div class="table-scroll"><table><thead><tr>
          <th>Order</th><th>Regio</th><th>Gebied</th><th>Status</th><th>Adres</th><th class="num">Dagen</th><th>Open sinds</th><th>Type</th><th>Uitvoering</th>${showBlock ? '<th>Blokkade</th>' : ''}
        </tr></thead><tbody>${list.map(s => {
          const block = ovBlockStatusOf(s.order);
          const blockCell = `
            <select class="ov-block-select" data-order="${esc(s.order)}">
              <option value="" ${!block.reason ? 'selected' : ''}>— Geen —</option>
              <option value="rezap" ${block.reason === 'rezap' ? 'selected' : ''}>Aannemerij</option>
              <option value="aanleg" ${block.reason === 'aanleg' ? 'selected' : ''}>Naar Aanleg</option>
              <option value="uitvoerder" ${block.reason === 'uitvoerder' ? 'selected' : ''}>Uitvoerder</option>
              <option value="onderzoek" ${block.reason === 'onderzoek' ? 'selected' : ''}>Onderzoek loopt</option>
            </select>
            ${block.reason ? `<input type="text" class="ov-block-note" data-order="${esc(s.order)}" placeholder="Toelichting (optioneel)" value="${esc(block.note || '')}">` : ''}
            ${blockSinceHtml(s.order)}`;
          return `<tr>
          <td>${esc(s.order)}</td>
          <td>${esc(regioGroupLabel(regioGroupOf(s)))}</td>
          <td>${s.gebiedscode ? esc(s.gebiedscode) : '—'}</td>
          <td>${ovStatusPillHtml(s)}</td>
          <td>${esc(s.city)} — ${esc(s.street)}, ${esc(s.postcode)}</td>
          <td class="num">${renderDaysPill(s)}</td>
          <td>${firstSeenMap[s.order] ? esc(firstSeenMap[s.order]) : '—'}</td>
          <td>${esc(s.type)}</td>
          <td>${s.executionDate ? esc(fmtDate(s.executionDate)) : 'onbekend'}</td>
          ${showBlock ? `<td class="ov-block-cell">${blockCell}</td>` : ''}
        </tr>`;
        }).join('')}</tbody></table></div>`;
  } else {
    badgeCount = filterKey === 'totaal' ? current.length
      : filterKey === 'afgesloten' ? (mutations.hasPrevious ? mutations.uitgegaan.length : 0)
      : current.filter(statTileFilters()[filterKey].test).length;
    body = '';
  }

  const chartHtml = tileTrendChartHtml(ovTileTrendSeries(filterKey));

  container.innerHTML = `
    <div class="card-header">
      <h3>${esc(OV_TILE_TITLES[filterKey])} <span class="badge">${badgeCount}</span></h3>
      <button class="btn-link" id="close-overdue-detail">Sluiten ✕</button>
    </div>
    <div class="tile-trend-chart">${chartHtml}</div>
    ${leeftijdBalk}
    ${leeftijdNoot}
    
    ${maandBlok}
    ${body}`;

  container.querySelectorAll('#mio-leeftijd button[data-mio-leeftijd]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.mioLeeftijdFilter = btn.dataset.mioLeeftijd;
      renderStatDetail(current, mutations);
    });
  });
  const copyMio = document.getElementById('copy-mio-orders');
  if (copyMio) {
    copyMio.addEventListener('click', async () => {
      const orders = Array.from(container.querySelectorAll('tbody tr td:first-child')).map(td => td.textContent.trim());
      const original = copyMio.textContent;
      try {
        await navigator.clipboard.writeText(orders.join('\n'));
        copyMio.textContent = '✅ Gekopieerd!';
      } catch (e) {
        copyMio.textContent = '⚠️ Kopiëren mislukt';
      }
      setTimeout(() => { copyMio.textContent = original; }, 2000);
    });
  }

  container.querySelectorAll('.tile-trend-pt').forEach(pt => {
    pt.addEventListener('mouseenter', e => showTooltip(e, `<strong>${esc(pt.dataset.label)}</strong><br>${esc(pt.dataset.val)}`));
    pt.addEventListener('mousemove', moveTooltip);
    pt.addEventListener('mouseleave', hideTooltip);
  });

  if (showBlock) {
    const refresh = async (order) => {
      await saveOvBlockStatusMap(state.ovBlockStatus, order);
      renderDashboardFromState();
    };
    container.querySelectorAll('.ov-block-select').forEach(sel => {
      sel.addEventListener('change', () => {
        setOvBlockReason(sel.dataset.order, sel.value);
        refresh(sel.dataset.order);
      });
    });
    container.querySelectorAll('.ov-block-note').forEach(inp => {
      inp.addEventListener('change', () => {
        setOvBlockNote(inp.dataset.order, inp.value);
        refresh(inp.dataset.order);
      });
    });
  }

  document.getElementById('close-overdue-detail').addEventListener('click', () => {
    state.statDetailFilter = null;
    state.statDetailOrders = null;
    renderStatTiles(current, mutations);
  });
}

// statusClass hergebruikt de bestaande status-pill-kleuren (geen nieuwe
// kleuren) zodat de ernst van elke categorie in één oogopslag te zien is:
// rood (critical) is het dringendst, geel (warning) het minst.
const ATTENTION_CATEGORIES = [
  { key: 'unknown', label: 'Geen uitvoeringsdatum', prio: 0, statusClass: 'critical' },
  { key: 'verlopenDatum', label: 'Uitvoeringsdatum verstreken', prio: 1, statusClass: 'serious' },
  { key: 'bijnaVerlopen', label: 'Bijna verlopen', prio: 2, statusClass: 'warning' },
];

// Gemiddelde doorlooptijd: voor elke storing die tussen twee opeenvolgende
// opgeslagen weken uit de (gefilterde) OV NUS-lijst verdween, de tijd tussen
// de eerst-geziene week en de week van verdwijnen. Geeft een beeld van of de
// achterstand structureel groeit of krimpt, los van de wekelijkse
// momentopname.
// Anders dan per status is het hele traject één meting per storing: stond 'ie
// ergens onderweg geblokkeerd, dan is er niets over te houden en valt de hele
// storing weg. Grover dan de meting per status, maar het alternatief is een
// trajectduur waar wachttijd van de aannemerij in zit.
function resolvedDurations() {
  const snaps = chronoSnapshots();
  const visibleOf = (list) => filterByActive(typeFiltered(list));
  const firstSeen = {};
  const geblokkeerdOoit = new Set();
  const results = [];
  let overgeslagen = 0;
  snaps.forEach((sn, i) => {
    const curOrders = new Set(visibleOf(sn.storingen).map(s => s.order));
    if (i > 0) {
      const prevOrders = visibleOf(snaps[i - 1].storingen).map(s => s.order);
      prevOrders.forEach(order => {
        if (!curOrders.has(order) && firstSeen[order]) {
          if (geblokkeerdOoit.has(order)) { overgeslagen++; return; }
          const days = Math.round((new Date(sn.week) - new Date(firstSeen[order])) / 86400000);
          results.push({ week: sn.week, order, days });
        }
      });
    }
    visibleOf(sn.storingen).forEach(s => {
      if (!(s.order in firstSeen)) firstSeen[s.order] = sn.week;
      if (meetBlokkadeUit(s, true) || meetBlokkadeUit(s, false)) geblokkeerdOoit.add(s.order);
    });
  });
  return { lijst: results, overgeslagen };
}

/* ---------- Verdeling: P50 en P90 ---------- */

// Eén gemiddelde verbergt precies wat je wilt weten. Duren de meeste storingen
// drie dagen en een handvol dertig, dan komt daar een getal uit dat voor géén
// enkele storing geldt: te hoog om de gewone gang van zaken te beschrijven, te
// laag om de uitschieters te laten zien.
//
// P50 en P90 splitsen dat uit elkaar. P50 (de mediaan) is de gewone gang van
// zaken: de helft is er sneller doorheen. P90 is de staart: negen van de tien
// blijven eronder, dus wat erboven zit zijn de uitzonderingen. Staan die twee
// ver uit elkaar, dan is dát het verhaal — niet het gemiddelde ertussenin.
//
// Lineaire interpolatie tussen de twee dichtstbijzijnde metingen, dezelfde
// definitie als PERCENTILE.INC in Excel. Zo is P50 exact de klassieke mediaan
// en komen de getallen overeen met wat je in een spreadsheet zou narekenen.
function percentiel(gesorteerd, p) {
  if (gesorteerd.length === 0) return null;
  if (gesorteerd.length === 1) return gesorteerd[0];
  const positie = (gesorteerd.length - 1) * p;
  const onder = Math.floor(positie);
  const rest = positie - onder;
  if (onder + 1 >= gesorteerd.length) return gesorteerd[gesorteerd.length - 1];
  return gesorteerd[onder] + (gesorteerd[onder + 1] - gesorteerd[onder]) * rest;
}

// P50 heeft weinig metingen nodig om iets te betekenen, P90 veel meer: met
// drie metingen is "de bovenste 10%" niet meer dan de hoogste meting met een
// andere naam. Vandaar twee drempels.
const MIN_METINGEN_P50 = 3;
const MIN_METINGEN_P90 = 5;

function verdelingVan(waarden) {
  if (!waarden || waarden.length === 0) return null;
  const a = waarden.slice().sort((x, y) => x - y);
  return {
    n: a.length,
    min: a[0],
    max: a[a.length - 1],
    gemiddeld: a.reduce((s, v) => s + v, 0) / a.length,
    p50: a.length >= MIN_METINGEN_P50 ? percentiel(a, 0.5) : null,
    p90: a.length >= MIN_METINGEN_P90 ? percentiel(a, 0.9) : null,
  };
}

function rondDag(v) { return Math.round(v * 10) / 10; }
// Afgerond op één decimaal, want een percentiel is bijna nooit een rond getal.
// Bewust een andere naam dan dagenTekst() verderop: die krijgt al een geheel
// getal binnen en hoort niet af te ronden.
function dagenAfgerond(v) { return v == null ? '—' : dagenTekst(rondDag(v)); }

// De zin die het gemiddelde niet kan geven: hoe ver de staart uitloopt op de
// gewone gang van zaken. Alleen tonen als er echt een staart is — anders is
// het een zin die zegt dat er niets aan de hand is, en die kost alleen ruimte.
const STAART_RATIO = 2;
function staartZin(v) {
  if (!v || v.p50 == null || v.p90 == null) return '';
  if (v.p50 > 0 && v.p90 / v.p50 < STAART_RATIO) return '';
  return `De helft is binnen ${dagenAfgerond(v.p50)} klaar, maar één op de tien doet er ${dagenAfgerond(v.p90)} of langer over — de uitschieters zitten in die staart, niet in de gewone gang van zaken.`;
}

function verdelingTegelsHtml(v, wat) {
  const tegels = [
    { label: 'P50 — de helft', value: dagenAfgerond(v.p50), note: v.p50 == null ? `nog geen ${MIN_METINGEN_P50} metingen` : 'de helft is hier binnen klaar' },
    { label: 'P90 — de staart', value: dagenAfgerond(v.p90), note: v.p90 == null ? `nog geen ${MIN_METINGEN_P90} metingen` : 'negen van de tien blijven eronder' },
    { label: 'Langste', value: dagenAfgerond(v.max), note: 'de uitschieter zelf' },
    { label: 'Gemiddeld', value: dagenAfgerond(v.gemiddeld), note: `over ${v.n} ${wat}` },
  ];
  return `<div class="stat-row verdeling-tegels">`
    + tegels.map(t => `<div class="stat-tile">
        <div class="label">${esc(t.label)}</div>
        <div class="value">${esc(t.value)}</div>
        <div class="delta">${esc(t.note)}</div>
      </div>`).join('')
    + `</div>`;
}

function renderDoorlooptijdCard() {
  const el = document.getElementById('doorlooptijd-card-body');
  if (!el) return;
  const { lijst: durations, overgeslagen } = resolvedDurations();
  if (durations.length === 0) {
    el.innerHTML = overgeslagen > 0
      ? `<p class="empty-note">Er ${overgeslagen === 1 ? 'is 1 storing' : `zijn ${overgeslagen} storingen`} uit de lijst verdwenen, maar ${overgeslagen === 1 ? 'die stond' : 'die stonden'} onderweg geblokkeerd — dan meet je de wachttijd van een ander. ${blokkadeUitlegLink()}</p>`
      : '<p class="empty-note">Nog geen storingen uit de lijst verdwenen sinds we zijn gaan meten — kom hier later op terug.</p>';
    return;
  }
  const v = verdelingVan(durations.map(d => d.days));
  let trendHtml = '';
  if (durations.length >= 4) {
    // De trend blijft op de mediaan van beide helften: een gemiddelde zou hier
    // opnieuw door één uitschieter kunnen kantelen, en dan lijkt het langzamer
    // te gaan terwijl alleen de staart is uitgelopen.
    const half = Math.floor(durations.length / 2);
    const p50Van = (list) => percentiel(list.map(d => d.days).sort((a, b) => a - b), 0.5);
    const diff = p50Van(durations.slice(half)) - p50Van(durations.slice(0, half));
    if (Math.abs(diff) >= 0.5) {
      trendHtml = `<p class="delta ${diff < 0 ? 'good' : 'bad'}">${diff < 0 ? '↓' : '↑'} ${Math.abs(diff).toFixed(1)} dagen ${diff < 0 ? 'sneller' : 'langzamer'} dan de oudere helft van de metingen (P50 tegen P50).</p>`;
    }
  }
  const staart = staartZin(v);
  el.innerHTML = verdelingTegelsHtml(v, durations.length === 1 ? 'storing' : 'storingen')
    + (staart ? `<p class="prognose-headline">${esc(staart)}</p>` : '')
    + trendHtml
    + `<p class="muted small">Over ${durations.length} storing${durations.length === 1 ? '' : 'en'} die sinds het begin van de metingen uit de lijst zijn verdwenen (van eerst gezien tot niet meer aanwezig). Het gemiddelde staat er alleen ter vergelijking bij: zit dat ver boven P50, dan wordt het opgetrokken door een paar hele lange gevallen en beschrijft het geen enkele storing.${overgeslagen > 0 ? ` Daarnaast ${overgeslagen === 1 ? 'is 1 storing' : `zijn ${overgeslagen} storingen`} weggelaten omdat ${overgeslagen === 1 ? 'die' : 'die'} onderweg geblokkeerd ${overgeslagen === 1 ? 'stond' : 'stonden'}. ${blokkadeUitlegLink()}` : ''}</p>`;
}

/* ---------- Instroom en uitstroom per gebied ---------- */

// Waar groeit de voorraad en waar loopt 'ie leeg. Per gebied de beginstand, wat
// erbij kwam, wat eruit ging en de eindstand — het verloop van het gebied in
// één regel.
//
// Instroom en uitstroom staan links en rechts van een middenlijn in plaats van
// naast elkaar: zo zie je in één oogopslag of een gebied netto vol- of
// leegloopt, ook zonder de getallen te lezen. Richting is daarmee het
// hoofdsignaal en kleur alleen ondersteunend — de gebruikte paars/groen-
// combinatie is gecontroleerd met scripts/validate_palette.js uit de
// dataviz-skill (CVD-scheiding ruim voldoende).
const INUIT_PERIODES = [
  { key: '7', label: 'Laatste 7 dagen', dagen: 7 },
  { key: '30', label: 'Laatste 30 dagen', dagen: 30 },
  { key: '90', label: 'Laatste 90 dagen', dagen: 90 },
];

function buildInUitPerGebied() {
  const periode = INUIT_PERIODES.find(p => p.key === state.inUitPeriode) || INUIT_PERIODES[1];
  const snaps = chronoSnapshots();
  if (snaps.length < 2) return null;
  const laatsteDag = snaps[snaps.length - 1].week;
  const venster = snaps.filter(sn => dagenTussen(sn.week, laatsteDag) <= periode.dagen);
  if (venster.length < 2) return null;

  const gebiedVan = (s) => s.gebiedscode || 'Onbekend';
  const stats = {};
  const ensure = (g) => {
    if (!stats[g]) stats[g] = { gebied: g, begin: 0, in: 0, uit: 0, eind: 0 };
    return stats[g];
  };

  // Beginstand: de situatie op de eerste dag van het venster.
  typeFiltered(venster[0].storingen).forEach(s => { ensure(gebiedVan(s)).begin++; });

  // Instroom/uitstroom worden toegeschreven aan het gebied van de storing zelf,
  // gemeten over opeenvolgende meetdagen binnen het venster.
  for (let i = 1; i < venster.length; i++) {
    const vorige = new Map(typeFiltered(venster[i - 1].storingen).map(s => [s.order, s]));
    const huidige = new Map(typeFiltered(venster[i].storingen).map(s => [s.order, s]));
    huidige.forEach((s, order) => { if (!vorige.has(order)) ensure(gebiedVan(s)).in++; });
    vorige.forEach((s, order) => { if (!huidige.has(order)) ensure(gebiedVan(s)).uit++; });
  }

  typeFiltered(venster[venster.length - 1].storingen).forEach(s => { ensure(gebiedVan(s)).eind++; });

  const rijen = Object.values(stats)
    .map(r => Object.assign({}, r, { netto: r.in - r.uit, regio: regioGroupLabel(regioGroupOf({ gebiedscode: r.gebied })) }))
    .filter(r => r.begin > 0 || r.in > 0 || r.uit > 0 || r.eind > 0)
    .sort((a, b) => b.netto - a.netto || b.eind - a.eind);

  return { rijen, periode, van: venster[0].week, tot: laatsteDag };
}

function renderInUitCard() {
  const container = document.getElementById('inuit-body');
  if (!container) return;
  document.querySelectorAll('#inuit-periode button[data-inuit-periode]').forEach(b => b.classList.toggle('active', b.dataset.inuitPeriode === state.inUitPeriode));

  const data = buildInUitPerGebied();
  if (!data || data.rijen.length === 0) {
    container.innerHTML = '<p class="empty-note">Nog te weinig meetdagen in deze periode om instroom en uitstroom te kunnen bepalen.</p>';
    return;
  }
  const { rijen, periode, van, tot } = data;
  const maxZij = Math.max(1, ...rijen.map(r => Math.max(r.in, r.uit)));
  const groeiers = rijen.filter(r => r.netto > 0);
  const krimpers = rijen.filter(r => r.netto < 0);

  const kop = `<p class="prognose-headline">`
    + (groeiers.length > 0
        ? `<strong class="prognose-bad">${esc(groeiers[0].gebied)}</strong> groeide het hardst: ${groeiers[0].in} erbij, ${groeiers[0].uit} eruit (netto +${groeiers[0].netto}).`
        : 'Geen enkel gebied is in deze periode gegroeid.')
    + (krimpers.length > 0
        ? ` <strong class="prognose-good">${esc(krimpers[krimpers.length - 1].gebied)}</strong> liep het meest leeg (netto ${krimpers[krimpers.length - 1].netto}).`
        : '')
    + `</p><p class="muted small">${esc(van)} t/m ${esc(tot)} — elke storing telt mee bij het gebied waar 'ie op dat moment onder viel.</p>`;

  const rows = rijen.map(r => {
    const inPct = Math.round((r.in / maxZij) * 100);
    const uitPct = Math.round((r.uit / maxZij) * 100);
    const nettoCls = r.netto > 0 ? 'prognose-bad' : r.netto < 0 ? 'prognose-good' : '';
    return `<tr>
      <td>${esc(r.gebied)}</td>
      <td class="muted small">${esc(r.regio)}</td>
      <td class="num">${r.begin}</td>
      <td class="inuit-cel">
        <div class="inuit-balk">
          <div class="inuit-uit"><span style="width:${uitPct}%" title="${r.uit} opgelost"></span></div>
          <div class="inuit-in"><span style="width:${inPct}%" title="${r.in} nieuw"></span></div>
        </div>
      </td>
      <td class="num">${r.uit}</td>
      <td class="num">${r.in}</td>
      <td class="num ${nettoCls}"><strong>${r.netto > 0 ? '+' : ''}${r.netto}</strong></td>
      <td class="num">${r.eind}</td>
    </tr>`;
  }).join('');

  container.innerHTML = `${kop}
    <div class="table-scroll">
      <table class="inuit-tabel">
        <thead><tr>
          <th>Gebied</th><th>Regio</th><th class="num">Begin</th>
          <th class="inuit-kop"><div class="inuit-balk"><span class="inuit-kop-uit">← opgelost</span><span class="inuit-kop-in">nieuw →</span></div></th>
          <th class="num">Uit</th><th class="num">In</th><th class="num">Netto</th><th class="num">Eind</th>
        </tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

/* ---------- Overleg: het weeklogboek ---------- */

// Wat er maandag op tafel moet liggen: de stand van vorige week naast die van
// nu, met daartussen wat erbij kwam en wat eruit ging. Bewust een eigen tab en
// geen extra kaartje op Data: de Data-tab beantwoordt "hoe staat het er nu
// voor", dit beantwoordt "wat is er sinds vorige week gebeurd" — dat zijn twee
// verschillende vragen, en in het overleg wordt alleen de tweede gesteld.
const OVERLEG_DOEL_DAGEN = 7;

// De peildag is de meetdag die het dichtst bij een week terug ligt. Niet
// "precies zeven dagen": er wordt niet elke dag geplakt, en een vaste
// terugblik van zeven dagen zou dan op een dag zonder meting vallen en niets
// opleveren. Bij een gelijkspel (zes én acht dagen terug) wint de oudste, dan
// valt er zeker geen week tussenuit.
function overlegVenster() {
  const snaps = chronoSnapshots();
  if (snaps.length < 2) return null;
  const laatste = snaps[snaps.length - 1];
  let peilIndex = 0;
  let besteAfwijking = Infinity;
  for (let i = 0; i < snaps.length - 1; i++) {
    const afwijking = Math.abs(dagenTussen(snaps[i].week, laatste.week) - OVERLEG_DOEL_DAGEN);
    if (afwijking < besteAfwijking) { besteAfwijking = afwijking; peilIndex = i; }
  }
  const dagen = snaps.slice(peilIndex);
  return { peil: dagen[0], laatste, dagen, dagenTerug: dagenTussen(dagen[0].week, laatste.week) };
}

// Beginstand, instroom, uitstroom en eindstand per groep over een reeks
// meetdagen.
//
// De vergelijking gaat per groep, niet eerst per order en dan pas per groep.
// Dat scheelt niet alleen code: verhuist een storing van de ene status naar de
// andere, dan telt dat als uit bij de oude en in bij de nieuwe — en dat is
// precies wat "hoeveel zijn er uit Onderzoek controleren gegaan" betekent.
// Bijkomend voordeel: begin + in − uit = eind klopt daardoor per groep, ook
// bij verhuizingen, dus de tabel is altijd na te rekenen.
function stroomPerGroep(dagen, sleutelFn, kies) {
  const selectie = kies || telAlsStoring;
  const perDag = dagen.map(sn => {
    const groepen = new Map();
    sn.storingen.filter(selectie).forEach(s => {
      const sleutel = sleutelFn(s);
      if (sleutel == null) return;
      if (!groepen.has(sleutel)) groepen.set(sleutel, new Set());
      groepen.get(sleutel).add(s.order);
    });
    return groepen;
  });

  const stats = new Map();
  const ensure = (sleutel) => {
    if (!stats.has(sleutel)) stats.set(sleutel, { sleutel, begin: 0, in: 0, uit: 0, eind: 0 });
    return stats.get(sleutel);
  };
  perDag[0].forEach((orders, sleutel) => { ensure(sleutel).begin = orders.size; });
  for (let i = 1; i < perDag.length; i++) {
    const vorige = perDag[i - 1];
    const huidige = perDag[i];
    huidige.forEach((orders, sleutel) => {
      const eerder = vorige.get(sleutel);
      orders.forEach(order => { if (!eerder || !eerder.has(order)) ensure(sleutel).in++; });
    });
    vorige.forEach((orders, sleutel) => {
      const nu = huidige.get(sleutel);
      orders.forEach(order => { if (!nu || !nu.has(order)) ensure(sleutel).uit++; });
    });
  }
  perDag[perDag.length - 1].forEach((orders, sleutel) => { ensure(sleutel).eind = orders.size; });
  stats.forEach(r => { r.netto = r.eind - r.begin; });
  return stats;
}

const LEGE_STROOM = { begin: 0, in: 0, uit: 0, eind: 0, netto: 0 };
function stroomVan(stats, sleutel) {
  return stats.get(sleutel) || Object.assign({ sleutel }, LEGE_STROOM);
}

// De signalen die in het overleg langskomen: niet als stroom maar als stand,
// vorige week naast nu. Voor een signaal is "hoeveel staan er nu" de vraag,
// niet "hoeveel zijn er doorheen gelopen".
// Elke test krijgt de dag mee waarop die momentopname is gemaakt. Voor de
// kolom "nu" is dat de laatste meetdag en gedraagt alles zich als altijd; voor
// de kolom van de peildag zorgt het ervoor dat er niet met de kennis van
// vandaag naar vorige week wordt gekeken (zie isOvBlocked en
// isExpiredExecutionDate). Zonder dat stond een blokkade die je vandaag zet
// ook al in de kolom van vorige week, en kwam het verschil op "gelijk" uit
// terwijl er wel degelijk iets veranderd was.
const OVERLEG_SIGNALEN = [
  { key: 'onderzoekControleren', label: 'Onderzoek controleren', test: s => s.ovStatus === 'Onderzoek controleren' },
  { key: 'verlopenOnbekend', label: 'Verlopen — uitvoering onbekend', test: (s, dag) => isUnplannedOverdue(s) && !isOvBlocked(s, dag) },
  { key: 'verlopenDatum', label: 'Uitvoeringsdatum verstreken', test: (s, dag) => isExpiredExecutionDate(s, dag) && !isOvBlocked(s, dag) },
  { key: 'bijnaVerlopen', label: 'Bijna verlopen', test: (s, dag) => statusOf(s) === 'serious' && !isOvBlocked(s, dag) },
  { key: 'geblokkeerd', label: 'Geblokkeerd', test: (s, dag) => isOvBlocked(s, dag) },
  { key: 'mastGeenSpanning', label: 'Mast geen spanning', test: s => isMastGeenSpanning(s) },
];

function signalenVergelijk(peilLijst, nuLijst, peilDag) {
  return OVERLEG_SIGNALEN.map(sig => {
    const toen = peilLijst.filter(s => sig.test(s, peilDag)).length;
    const nu = nuLijst.filter(s => sig.test(s, null)).length;
    return { key: sig.key, label: sig.label, toen, nu, verschil: nu - toen };
  });
}

function buildWeekLogboek() {
  const venster = overlegVenster();
  if (!venster) return null;
  const { peil, laatste, dagen, dagenTerug } = venster;

  const peilLijst = typeFiltered(peil.storingen);
  const nuLijst = typeFiltered(laatste.storingen);

  const totaal = stroomVan(stroomPerGroep(dagen, () => 'totaal'), 'totaal');

  // Status: alleen de bekende workflow-stadia in de vaste volgorde, plus een
  // regel voor wat (nog) geen status heeft. Blokkades worden hier NIET
  // afgetrokken zoals bij de tegels op Data: daar gaat het om "wat kun je
  // oppakken", hier om "waar zit de voorraad" — en een geblokkeerde storing
  // zit nog steeds ergens. Geblokkeerd staat apart tussen de signalen.
  const statusStroom = stroomPerGroep(dagen, s => s.ovStatus || 'Zonder status');
  const statusRijen = OV_STATUS_ORDER.concat(['Zonder status'])
    .map(status => Object.assign({ status }, stroomVan(statusStroom, status)))
    .filter(r => r.begin > 0 || r.in > 0 || r.uit > 0 || r.eind > 0);

  const regioStroom = stroomPerGroep(dagen, s => regioGroupOf(s));
  const gebiedStroom = stroomPerGroep(dagen, s => s.gebiedscode || 'Onbekend');

  // Alleen Leiden en Haarlem: dat zijn de twee gebiedsupdates die gevraagd
  // worden. Staat er iets onder "Overig", dan hoort het bij geen van beide en
  // is dat een signaal op zich — dat staat al op de Gebieden-tab.
  const gebiedsupdates = ['Leiden', 'Haarlem'].map(groep => {
    const stroom = stroomVan(regioStroom, groep);
    const inGroep = (s) => regioGroupOf(s) === groep;
    const gebieden = Array.from(gebiedStroom.values())
      .filter(r => regioGroupOf({ gebiedscode: r.sleutel }) === groep)
      .filter(r => r.begin > 0 || r.in > 0 || r.uit > 0 || r.eind > 0)
      .sort((a, b) => b.eind - a.eind || a.sleutel.localeCompare(b.sleutel));
    return {
      groep,
      label: regioGroupLabel(groep),
      stroom,
      gebieden,
      signalen: signalenVergelijk(peilLijst.filter(inGroep), nuLijst.filter(inGroep), peil.week),
    };
  });

  // Klantaanvragen lopen buiten typeFiltered om (zie isKlantaanvraag), dus ze
  // krijgen hun eigen stroom over dezelfde meetdagen.
  const klantStroom = stroomVan(stroomPerGroep(dagen, () => 'klant', isKlantaanvraag), 'klant');
  const klantNu = laatste.storingen.filter(isKlantaanvraag);
  const peilKlantOrders = new Set(peil.storingen.filter(isKlantaanvraag).map(s => s.order));
  const klantNieuw = klantNu.filter(s => !peilKlantOrders.has(s.order))
    .sort((a, b) => (a.executionDate || '9999').localeCompare(b.executionDate || '9999'));
  const klantMetDatum = klantNu.filter(s => s.executionDate)
    .sort((a, b) => a.executionDate.localeCompare(b.executionDate));

  return {
    peil: peil.week,
    nu: laatste.week,
    dagenTerug,
    meetdagen: dagen.length,
    totaal,
    statusRijen,
    signalen: signalenVergelijk(peilLijst, nuLijst, peil.week),
    gebiedsupdates,
    klant: { stroom: klantStroom, nieuw: klantNieuw, eerstvolgende: klantMetDatum[0] || null },
  };
}

// Een verschil zonder richting is een getal; met richting is het een bericht.
// Vandaar overal hetzelfde patroon: pijl, aantal, en kleur pas daarna — de
// pijl doet het werk, ook zonder kleurzicht.
//
// Niet elk verschil is goed of slecht nieuws. Bij een voorraad of een signaal
// is minder beter, maar bij een workflow-status niet: dat er méér in "In
// uitvoering" staat is juist voortgang. Die krijgen daarom bewust geen kleur;
// een gekleurde pijl die de verkeerde kant op oordeelt is erger dan geen kleur.
function verschilHtml(verschil, neutraal) {
  if (verschil === 0) return '<span class="overleg-gelijk">gelijk</span>';
  const omhoog = verschil > 0;
  const kleur = neutraal ? 'overleg-neutraal' : (omhoog ? 'prognose-bad' : 'prognose-good');
  return `<span class="${kleur}">${omhoog ? '▲' : '▼'} ${Math.abs(verschil)}</span>`;
}
function verschilTekst(verschil) {
  if (verschil === 0) return 'gelijk';
  return `${verschil > 0 ? '+' : '−'}${Math.abs(verschil)}`;
}

function stroomTegelsHtml(stroom, peil, nu) {
  const tegels = [
    { label: `Stand ${fmtDag(peil)}`, value: stroom.begin, note: 'vorige meting' },
    { label: 'Ingestroomd', value: stroom.in, note: 'nieuw in de bak', klasse: stroom.in > 0 ? 'bad' : '' },
    { label: 'Uitgestroomd', value: stroom.uit, note: 'uit de lijst verdwenen', klasse: stroom.uit > 0 ? 'good' : '' },
    { label: `Stand ${fmtDag(nu)}`, value: stroom.eind, note: `netto ${verschilTekst(stroom.netto)}` },
  ];
  return `<div class="stat-row overleg-tegels">`
    + tegels.map(t => `<div class="stat-tile">
        <div class="label">${esc(t.label)}</div>
        <div class="value">${t.value}</div>
        <div class="delta ${t.klasse || ''}">${esc(t.note)}</div>
      </div>`).join('')
    + `</div>`;
}

// Een signaal dat vorige week nul was en nu nog steeds nul is, is geen bericht
// maar ruis: zes regels "gelijk" onder elkaar duwen de twee regels die er wél
// toe doen uit beeld. Ze verdwijnen dus als er niets te melden valt, en dat
// staat er dan bij — anders lijkt het alsof er iets ontbreekt.
function signalenTabelHtml(alleSignalen, peil, nu) {
  const signalen = alleSignalen.filter(sig => sig.toen > 0 || sig.nu > 0);
  if (signalen.length === 0) {
    return `<p class="empty-note">Geen verlopen, bijna verlopen of geblokkeerde storingen, op geen van beide meetdagen.</p>`;
  }
  return `<div class="table-scroll"><table class="overleg-tabel overleg-signaal-tabel">
    <thead><tr><th>Signaal</th><th class="num">${esc(fmtDag(peil))}</th><th class="num">${esc(fmtDag(nu))}</th><th class="num">Verschil</th></tr></thead>
    <tbody>${signalen.map(sig => `<tr>
      <td>${esc(sig.label)}</td>
      <td class="num muted">${sig.toen}</td>
      <td class="num"><strong>${sig.nu}</strong></td>
      <td class="num">${verschilHtml(sig.verschil)}</td>
    </tr>`).join('')}</tbody>
  </table></div>`;
}

function renderOverleg() {
  const leeg = document.getElementById('overleg-empty');
  const paneel = document.getElementById('overleg');
  if (!paneel) return;
  const data = buildWeekLogboek();
  if (leeg) leeg.classList.toggle('hidden', !!data);
  paneel.classList.toggle('hidden', !data);
  if (!data) return;

  const kop = document.getElementById('overleg-kop');
  if (kop) {
    kop.innerHTML = `<p class="prognose-headline">Van <strong>${esc(fmtDag(data.peil))}</strong> naar <strong>${esc(fmtDag(data.nu))}</strong>: `
      + `${data.totaal.in} erbij, ${data.totaal.uit} eruit, netto <strong class="${data.totaal.netto > 0 ? 'prognose-bad' : data.totaal.netto < 0 ? 'prognose-good' : ''}">${verschilTekst(data.totaal.netto)}</strong>.</p>`
      + `<p class="muted small">${data.dagenTerug} dagen terug, over ${data.meetdagen} meetdagen. `
      + `Er wordt vergeleken met de meetdag die het dichtst bij een week terug ligt — niet met een vaste datum, want er wordt niet elke dag geplakt.</p>`;
  }

  const kpi = document.getElementById('overleg-kpi-body');
  if (kpi) {
    const statusRijen = data.statusRijen.map(r => `<tr${r.status === 'Onderzoek controleren' ? ' class="overleg-nadruk"' : ''}>
      <td>${esc(r.status)}</td>
      <td class="num muted">${r.begin}</td>
      <td class="num overleg-in">${r.in > 0 ? '+' + r.in : '—'}</td>
      <td class="num overleg-uit">${r.uit > 0 ? '−' + r.uit : '—'}</td>
      <td class="num"><strong>${r.eind}</strong></td>
      <td class="num">${verschilHtml(r.netto, true)}</td>
    </tr>`).join('');
    kpi.innerHTML = stroomTegelsHtml(data.totaal, data.peil, data.nu)
      + `<h3 class="overleg-subkop">Per status</h3>`
      + `<p class="muted small">Een storing die van de ene status naar de andere gaat, telt als uit bij de oude en in bij de nieuwe. Zo is "hoeveel zijn er uit Onderzoek controleren gegaan" een echt aantal, en klopt per regel begin + in − uit = eind.</p>`
      + `<div class="table-scroll"><table class="overleg-tabel overleg-status-tabel">
          <thead><tr><th>Status</th><th class="num">${esc(fmtDag(data.peil))}</th><th class="num">In</th><th class="num">Uit</th><th class="num">${esc(fmtDag(data.nu))}</th><th class="num">Verschil</th></tr></thead>
          <tbody>${statusRijen}</tbody>
        </table></div>`
      + `<h3 class="overleg-subkop">Signalen</h3>`
      + signalenTabelHtml(data.signalen, data.peil, data.nu);
  }

  const gebied = document.getElementById('overleg-gebied-body');
  if (gebied) {
    gebied.innerHTML = data.gebiedsupdates.map(upd => {
      const gebiedRijen = upd.gebieden.length === 0
        ? `<tr><td colspan="6" class="muted">Geen storingen in deze regio.</td></tr>`
        : upd.gebieden.map(g => `<tr>
            <td>${esc(g.sleutel)}</td>
            <td class="num muted">${g.begin}</td>
            <td class="num overleg-in">${g.in > 0 ? '+' + g.in : '—'}</td>
            <td class="num overleg-uit">${g.uit > 0 ? '−' + g.uit : '—'}</td>
            <td class="num"><strong>${g.eind}</strong></td>
            <td class="num">${verschilHtml(g.netto)}</td>
          </tr>`).join('');
      return `<section class="overleg-regio">
        <h3>${esc(upd.label)} <span class="badge">${upd.stroom.eind}</span></h3>
        ${stroomTegelsHtml(upd.stroom, data.peil, data.nu)}
        <h4 class="overleg-subkop">Per gebied</h4>
        <div class="table-scroll"><table class="overleg-tabel overleg-gebied-tabel">
          <thead><tr><th>Gebied</th><th class="num">${esc(fmtDag(data.peil))}</th><th class="num">In</th><th class="num">Uit</th><th class="num">${esc(fmtDag(data.nu))}</th><th class="num">Verschil</th></tr></thead>
          <tbody>${gebiedRijen}</tbody>
        </table></div>
        <h4 class="overleg-subkop">Signalen</h4>
        ${signalenTabelHtml(upd.signalen, data.peil, data.nu)}
      </section>`;
    }).join('');
  }

  const klant = document.getElementById('overleg-klant-body');
  if (klant) {
    const k = data.klant;
    const nieuweRijen = k.nieuw.length === 0
      ? '<p class="muted small">Geen nieuwe klantaanvragen sinds de vorige meting.</p>'
      : `<div class="table-scroll"><table class="overleg-tabel overleg-klant-tabel">
          <thead><tr><th>Order</th><th>Type</th><th>Plaats</th><th>Adres</th><th>Gewenste datum</th></tr></thead>
          <tbody>${k.nieuw.map(s => `<tr>
            <td>${orderLinkHtml(s.order)}</td>
            <td>${esc(s.type)}</td>
            <td>${esc(s.city)}</td>
            <td>${esc(s.street)}, ${esc(s.postcode)}</td>
            <td>${s.executionDate ? esc(fmtDate(s.executionDate)) : '<span class="muted">onbekend</span>'}</td>
          </tr>`).join('')}</tbody>
        </table></div>`;
    klant.innerHTML = stroomTegelsHtml(k.stroom, data.peil, data.nu)
      + (k.eerstvolgende
          ? `<p class="muted small">Eerstvolgende gewenste datum: <strong>${esc(fmtDate(k.eerstvolgende.executionDate))}</strong> in ${esc(k.eerstvolgende.city)}.</p>`
          : '<p class="muted small">Geen enkele openstaande aanvraag heeft een gewenste datum.</p>')
      + `<h3 class="overleg-subkop">Nieuw sinds ${esc(fmtDag(data.peil))}</h3>`
      + nieuweRijen;
  }
}

// Platte tekst voor in de notulen. Bewust dezelfde volgorde als op het scherm,
// zodat wie meeleest in het overleg dezelfde route volgt.
function buildOverlegText() {
  const data = buildWeekLogboek();
  if (!data) return 'Nog te weinig meetdagen om een week te kunnen vergelijken.';
  const r = [];
  const stroomRegels = (stroom) => [
    `Stand ${fmtDag(data.peil)}: ${stroom.begin}`,
    `Ingestroomd: ${stroom.in}`,
    `Uitgestroomd: ${stroom.uit}`,
    `Stand ${fmtDag(data.nu)}: ${stroom.eind} (netto ${verschilTekst(stroom.netto)})`,
  ];
  // Zelfde keuze als op het scherm: signalen die aan beide kanten nul zijn,
  // zijn geen nieuws en horen niet in de notulen.
  const signaalRegels = (signalen) => {
    const gevuld = signalen.filter(sig => sig.toen > 0 || sig.nu > 0);
    if (gevuld.length === 0) return ['Signalen: geen.'];
    return ['Signalen:'].concat(gevuld.map(sig => `- ${sig.label}: ${sig.toen} → ${sig.nu} (${verschilTekst(sig.verschil)})`));
  };

  r.push(`WEEKBERICHT NUS — ${fmtDag(data.peil, true)} t/m ${fmtDag(data.nu, true)} (${data.dagenTerug} dagen)`, '');
  r.push('NUS-BAK', ...stroomRegels(data.totaal), '');
  r.push('Per status (in / uit / stand nu):');
  data.statusRijen.forEach(s => {
    r.push(`- ${s.status}: ${s.begin} → ${s.eind} (${verschilTekst(s.netto)}); ${s.in} erbij, ${s.uit} eruit`);
  });
  r.push('', ...signaalRegels(data.signalen));

  data.gebiedsupdates.forEach(upd => {
    r.push('', `GEBIEDSUPDATE ${upd.label.toUpperCase()}`, ...stroomRegels(upd.stroom));
    if (upd.gebieden.length > 0) {
      r.push('Per gebied:');
      upd.gebieden.forEach(g => r.push(`- ${g.sleutel}: ${g.begin} → ${g.eind} (${verschilTekst(g.netto)}); ${g.in} erbij, ${g.uit} eruit`));
    }
    r.push(...signaalRegels(upd.signalen));
  });

  r.push('', 'KLANTAANVRAGEN', ...stroomRegels(data.klant.stroom));
  if (data.klant.eerstvolgende) {
    r.push(`Eerstvolgende gewenste datum: ${fmtDate(data.klant.eerstvolgende.executionDate)} in ${data.klant.eerstvolgende.city}`);
  }
  if (data.klant.nieuw.length > 0) {
    r.push(`Nieuw sinds ${fmtDag(data.peil)}:`);
    data.klant.nieuw.forEach(s => {
      r.push(`- ${s.order} — ${s.city}, ${s.street} — ${s.executionDate ? fmtDate(s.executionDate) : 'datum onbekend'}`);
    });
  }
  return r.join('\n');
}

/* ---------- Types die niet meetellen ---------- */

// Het type-filter bepaalt wat er meetelt. Staat een type er niet in, dan
// verdwenen die regels geruisloos uit elke telling, grafiek en lijst: je zag
// "Totaal open 6" terwijl je er 11 had geplakt, en die regels waren nergens
// meer te vinden. Stil weglaten is voor een
// werkvoorraad het gevaarlijkste wat een hulpmiddel kan doen — dus staat het
// er nu bij, met de knop om het meteen recht te zetten.
function onbekendeTypesNu() {
  const snaps = chronoSnapshots();
  if (snaps.length === 0) return [];
  const per = new Map();
  snaps[snaps.length - 1].storingen.forEach(s => {
    if (isKlantaanvraag(s) || isTypeIncluded(s)) return;
    per.set(s.type, (per.get(s.type) || 0) + 1);
  });
  return Array.from(per.entries())
    .map(([type, aantal]) => ({ type, aantal }))
    .sort((a, b) => b.aantal - a.aantal || a.type.localeCompare(b.type));
}

function renderTypeOnbekendNotice() {
  const el = document.getElementById('type-onbekend');
  if (!el) return;
  const lijst = isStaticExport ? [] : onbekendeTypesNu();
  if (lijst.length === 0) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  const totaal = lijst.reduce((n, t) => n + t.aantal, 0);
  el.classList.remove('hidden');
  el.innerHTML = `<strong>${totaal} ${totaal === 1 ? 'regel telt' : 'regels tellen'} niet mee.</strong> `
    + `Dit type staat niet in het type-filter, dus het blijft buiten elke telling, grafiek en lijst: `
    + lijst.map(t => `<span class="type-chip">${esc(t.type)} (${t.aantal})<button class="add-type" data-type="${esc(t.type)}" title="Laten meetellen">+</button></span>`).join('')
    + ` <span class="muted small">Klik op + om het te laten meetellen; weghalen kan bij Meetafspraken.</span>`;
  el.querySelectorAll('.add-type').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!state.typeWhitelist.includes(btn.dataset.type)) state.typeWhitelist.push(btn.dataset.type);
      await saveTypeWhitelist(state.typeWhitelist);
      renderDashboardFromState();
    });
  });
}

/* ---------- Invoer: welke lijst plak je? ---------- */

// Met drie losse overzichten is "welke lijst is dit" geen detail meer: kies je
// het verkeerde, dan lijkt de rest van die lijst opgelost. Daarom staat de
// keuze zichtbaar boven het plakvak, wordt hij automatisch voorgesteld op basis
// van wat er geplakt is, en zie je van elke lijst wanneer hij voor het laatst
// is bijgewerkt — want een lijst die je een week niet plakt, blijft een week
// lang onveranderd meetellen.
function renderLijstKeuze() {
  // Hier meegelift omdat dit de enige functie is die op élke weg langskomt
  // waarop het invoerscherm wordt bijgewerkt: na het verwerken, bij het
  // opstarten, en ook als er nog helemaal niets is geplakt.
  if (!isStaticExport) renderLaatstePlakactie();
  document.querySelectorAll('#lijst-soort button[data-lijst]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.lijst === state.lijstSoort);
  });
  const el = document.getElementById('lijst-herkend');
  if (!el) return;

  const bijgewerkt = lijstBijgewerkt();
  const stand = LIJST_SOORTEN.map(soort => {
    const sn = bijgewerkt[soort];
    return `${LIJST_LABELS[soort]}: ${sn ? `${sn.storingen.length} regels van ${sn.week}` : 'nog niet geplakt'}`;
  }).join(' · ');

  let hint = '';
  if (state.lijstHerkend) {
    hint = state.lijstHerkend === state.lijstSoort
      ? `<strong>Herkend als ${esc(LIJST_LABELS[state.lijstHerkend])}.</strong> Klopt dat niet? Kies hierboven zelf. `
      : `<strong class="prognose-bad">Let op:</strong> deze tekst lijkt op ${esc(LIJST_LABELS[state.lijstHerkend])}, maar je hebt ${esc(LIJST_LABELS[state.lijstSoort])} gekozen. `;
  }
  el.innerHTML = hint + esc(stand);
}

/* ---------- Klantaanvragen (schakelverzoeken) ---------- */

// Klantaanvragen lopen buiten de NUS-cijfers om (zie typeFiltered), maar ze
// moeten wél worden ingepland. Ze verschillen op één punt wezenlijk van een
// storing: er staat een gewenste datum bij, en die datum — niet de resterende
// dagen — bepaalt wanneer je aan de slag moet. Een aanvraag met nog 361 dagen
// maar een gewenste datum over drie weken is urgenter dan het getal suggereert.
// De lijst staat daarom op datum, dichtstbijzijnde eerst.
function buildKlantaanvragen() {
  const snaps = chronoSnapshots();
  if (snaps.length === 0) return { open: [], nieuw: [], vorigeDag: null, eerstvolgende: null };
  const laatste = snaps[snaps.length - 1];
  const open = laatste.storingen.filter(isKlantaanvraag);

  const vorige = snaps.length > 1 ? snaps[snaps.length - 2] : null;
  const vorigeOrders = vorige ? new Set(vorige.storingen.filter(isKlantaanvraag).map(s => s.order)) : null;
  const nieuw = vorigeOrders ? open.filter(s => !vorigeOrders.has(s.order)) : [];

  const gesorteerd = open.slice().sort((a, b) => {
    // Aanvragen zonder datum achteraan: daar valt nog niets op te plannen.
    if (!a.executionDate && !b.executionDate) return (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999);
    if (!a.executionDate) return 1;
    if (!b.executionDate) return -1;
    return a.executionDate.localeCompare(b.executionDate);
  });
  const metDatum = gesorteerd.filter(s => s.executionDate);
  return {
    open: gesorteerd,
    nieuw,
    vorigeDag: vorige ? vorige.week : null,
    eerstvolgende: metDatum.length ? metDatum[0] : null,
  };
}

function renderKlantaanvraagCard() {
  const kaart = document.getElementById('klantaanvraag-card');
  const container = document.getElementById('klantaanvraag-body');
  if (!kaart || !container) return;
  const { open, nieuw, vorigeDag, eerstvolgende } = buildKlantaanvragen();

  // Geen aanvragen = geen kaart. Wie er geen heeft hoeft er ook geen lege
  // kaart voor te zien staan.
  kaart.classList.toggle('hidden', open.length === 0);
  const telling = document.getElementById('klantaanvraag-count');
  if (telling) telling.textContent = open.length;
  if (open.length === 0) { container.innerHTML = ''; return; }

  const nieuweOrders = new Set(nieuw.map(s => s.order));
  const kop = `<p class="prognose-headline"><strong>${open.length}</strong> ${open.length === 1 ? 'openstaande klantaanvraag' : 'openstaande klantaanvragen'}`
    + (vorigeDag ? `, waarvan <strong>${nieuw.length}</strong> nieuw sinds ${esc(vorigeDag)}` : '')
    + (eerstvolgende ? `. Eerstvolgende gewenste datum: <strong>${esc(fmtDate(eerstvolgende.executionDate))}</strong> in ${esc(eerstvolgende.city)}` : '')
    + '.</p>';

  const rijen = open.map(s => `
    <tr${nieuweOrders.has(s.order) ? ' class="klant-nieuw"' : ''}>
      <td>${orderLinkHtml(s.order)}${nieuweOrders.has(s.order) ? ' <span class="badge">nieuw</span>' : ''}</td>
      <td>${esc(s.type)}</td>
      <td>${esc(s.city)}</td>
      <td>${esc(s.street)}, ${esc(s.postcode)}</td>
      <td>${esc(s.asset)}${s.assetType ? ' ' + esc(s.assetType) : ''}</td>
      <td>${s.executionDate ? esc(fmtDate(s.executionDate)) : '<span class="muted">onbekend</span>'}</td>
      <td class="num klant-termijn">${typeof s.daysLeft === 'number' ? esc(s.overdue ? `${Math.abs(s.daysLeft)} dgn verlopen` : `nog ${s.daysLeft} dgn`) : '—'}</td>
    </tr>`).join('');

  container.innerHTML = kop + `
    <div class="table-scroll">
      <table>
        <thead><tr><th>Order</th><th>Type</th><th>Plaats</th><th>Adres</th><th>Asset</th><th>Gewenste datum</th><th class="num">Termijn</th></tr></thead>
        <tbody>${rijen}</tbody>
      </table>
    </div>`;
}

/* ---------- Twee of meer orders op hetzelfde adres ---------- */

// Twee openstaande orders op precies hetzelfde adres is iets anders dan twee
// orders in dezelfde straat. Het betekent bijna altijd één van twee dingen, en
// allebei kosten ze onnodig werk als je ze niet ziet:
//
//  - dezelfde asset: waarschijnlijk twee meldingen van hetzelfde probleem. Los
//    je er één op, dan blijft de andere open staan in een lijst waar 'ie niet
//    hoort — en telt 'ie mee in elk cijfer.
//  - verschillende assets: twee masten op één adres. Geen dubbeling, maar wel
//    twee ritten naar dezelfde deur als je ze los inplant.
//
// Het onderscheid staat er daarom bij: wat je ermee moet doen verschilt.
function adresSleutel(s) {
  const norm = (v) => (v || '').toLowerCase().replace(/\s+/g, ' ').trim();
  const straat = norm(s.street);
  const plaats = norm(s.city);
  if (!straat || !plaats) return null;
  return `${plaats}|||${straat}|||${norm(s.postcode)}`;
}

function buildZelfdeAdres() {
  const snaps = chronoSnapshots();
  if (snaps.length === 0) return [];
  const open = typeFiltered(snaps[snaps.length - 1].storingen);

  const groepen = new Map();
  open.forEach(s => {
    const sleutel = adresSleutel(s);
    if (!sleutel) return;
    if (!groepen.has(sleutel)) groepen.set(sleutel, []);
    groepen.get(sleutel).push(s);
  });

  return Array.from(groepen.values())
    .filter(lijst => lijst.length >= 2)
    .map(lijst => {
      const assets = new Set(lijst.map(s => (s.asset || '').trim()).filter(Boolean));
      const dagen = lijst.map(s => (typeof s.daysLeft === 'number' ? s.daysLeft : null)).filter(d => d !== null);
      const eerste = lijst[0];
      return {
        key: adresSleutel(eerste),
        city: eerste.city,
        street: eerste.street,
        postcode: eerste.postcode,
        aantal: lijst.length,
        // Eén asset over alle orders = vrijwel zeker hetzelfde object.
        zelfdeAsset: assets.size === 1,
        assets: Array.from(assets),
        types: Array.from(new Set(lijst.map(s => s.type))),
        vroegste: dagen.length ? Math.min(...dagen) : null,
        verlopen: lijst.filter(s => s.overdue).length,
        storingen: lijst.slice().sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999)),
      };
    })
    // Dezelfde asset eerst: dat is het geval waar iets mis kán zijn.
    .sort((a, b) => (b.zelfdeAsset ? 1 : 0) - (a.zelfdeAsset ? 1 : 0)
      || (a.vroegste ?? 999) - (b.vroegste ?? 999)
      || a.city.localeCompare(b.city));
}


// Platte tekst voor het "Kopieer"-knopje — zelfde volgorde als op het scherm.
/* ---------- Geblokkeerd: waar wachten we op ---------- */

// Een blokkade is geen eigenschap van de storing maar van de wereld eromheen:
// de aannemerij heeft geen materiaal, het wacht op Aanleg. Dat is precies het
// soort informatie dat de bouwers van de applicatie willen hebben, want zij
// zien alleen dat een order lang openstaat en niet waarom.
//
// Per reden: hoeveel, hoe lang al, en hoeveel daarvan zo oud zijn dat ze
// opnieuw gecheckt moeten worden. De wachttijd komt uit de eigen markering
// (sinds wanneer staat deze blokkade er), niet uit de orderdatum — anders zou
// een storing die vorige week geblokkeerd raakte al maanden lijken te wachten.
// Hoeveel werk heeft er over de hele meetperiode stilgestaan op iets buiten dit
// team? Dat is een andere vraag dan "hoeveel staan er nu geblokkeerd" — dat
// laatste staat al in de tegel bovenaan Data. Deze kaart gaat over de periode:
// een blokkade die drie weken duurde en daarna is opgeheven, is verdwenen uit
// elke momentopname maar heeft die drie weken wél gekost.
//
// De bron is blokkadeReden, dat bij elke plakactie wordt meegeschreven in de
// momentopname. Daarmee is per meetdag terug te zien wie er toen op wachtte,
// ook als de blokkade inmiddels weg is. Momentopnamen van vóór die functie
// hebben geen reden en gelden als "toen niet geblokkeerd"; vandaar dat de
// horizon apart wordt teruggegeven.
//
// Een episode is een aaneengesloten reeks meetdagen met dezelfde reden. Een
// reden die wisselt (Aannemerij -> Naar Aanleg) begint een nieuwe episode: dat
// is een ander wachtmoment, ook al staat dezelfde storing stil. Wachtdagen
// lopen van de eerste meetdag van de episode tot de eerste meetdag waarop de
// blokkade weg is — dezelfde "stand op de meetdag, geldig tot de volgende"-
// regel die de app overal gebruikt voor duur.
function buildBlokkadePeriode() {
  const leeg = {
    gemeten: false, episodes: [], redenen: [], ooitGeblokkeerd: 0, gezienTotaal: 0,
    wachtdagen: 0, openDagen: 0, nuGeblokkeerd: 0, nogOpen: 0, inmiddelsVrij: 0,
    verdwenenGeblokkeerd: 0, horizon: null, periodeVan: null, periodeTot: null, verouderd: 0,
  };
  const snaps = chronoSnapshots();
  if (snaps.length === 0) return leeg;
  const visibleOf = (list) => filterByActive(typeFiltered(list));

  const episodes = [];
  const lopend = {};            // order -> { reden, vanIdx, laatsteIdx }
  const gezien = new Set();     // alle orders die we in de periode hebben gezien
  let horizon = null;           // eerste meetdag waarop een blokkade is meegeschreven
  let openDagen = 0;            // alle openstaande dagen bij elkaar, als noemer

  // De episode loopt door tot de eerste meetdag waarop 'ie niet meer
  // geblokkeerd was; staat 'ie er op de laatste meetdag nog, dan is dat de
  // stand van nu en loopt de episode nog.
  const sluit = (order, ep) => {
    const loopt = ep.laatsteIdx === snaps.length - 1;
    const eindIdx = Math.min(ep.laatsteIdx + 1, snaps.length - 1);
    const dagen = Math.max(0, dagenTussen(snaps[ep.vanIdx].week, snaps[eindIdx].week));
    episodes.push({
      order, reden: ep.reden, label: OV_BLOCK_REASON_LABELS[ep.reden] || ep.reden,
      van: snaps[ep.vanIdx].week, tot: snaps[eindIdx].week, dagen, loopt,
    });
  };

  snaps.forEach((sn, idx) => {
    const lijst = visibleOf(sn.storingen);
    const aanwezig = new Set(lijst.map(s => s.order));
    if (idx < snaps.length - 1) {
      openDagen += lijst.length * Math.max(0, dagenTussen(sn.week, snaps[idx + 1].week));
    }
    lijst.forEach(s => {
      gezien.add(s.order);
      const reden = s.blokkadeReden || null;
      if (reden && horizon === null) horizon = sn.week;
      const cur = lopend[s.order];
      if (reden) {
        if (cur && cur.reden === reden && cur.laatsteIdx === idx - 1) {
          cur.laatsteIdx = idx;
        } else {
          if (cur) sluit(s.order, cur);
          lopend[s.order] = { reden, vanIdx: idx, laatsteIdx: idx };
        }
      } else if (cur) {
        sluit(s.order, cur);
        delete lopend[s.order];
      }
    });
    // Uit de lijst verdwenen terwijl de blokkade er nog stond: de episode
    // eindigt hier, want vanaf nu is er niets meer om op te wachten.
    Object.keys(lopend).forEach(order => {
      if (aanwezig.has(order)) return;
      sluit(order, lopend[order]);
      delete lopend[order];
    });
  });
  Object.keys(lopend).forEach(order => sluit(order, lopend[order]));

  const laatste = snaps[snaps.length - 1];
  const nuLijst = visibleOf(laatste.storingen);
  const nuOrders = new Set(nuLijst.map(s => s.order));
  // "Nu geblokkeerd" komt uit de huidige markering, precies zoals de tegel
  // bovenaan Data het telt — anders zouden twee getallen op één pagina over
  // hetzelfde gaan en verschillen.
  const nuGeblokkeerd = nuLijst.filter(s => isOvBlocked(s)).length;

  const ooitSet = new Set(episodes.map(e => e.order));
  let nogOpen = 0, inmiddelsVrij = 0, verdwenenGeblokkeerd = 0;
  ooitSet.forEach(order => {
    if (!nuOrders.has(order)) { verdwenenGeblokkeerd++; return; }
    const s = nuLijst.find(x => x.order === order);
    if (s && isOvBlocked(s)) nogOpen++;
    else inmiddelsVrij++;
  });

  const perReden = {};
  episodes.forEach(e => {
    const v = perReden[e.reden] = perReden[e.reden] || {
      reden: e.reden, label: e.label, orders: new Set(), episodes: 0, wachtdagen: 0, dagenLijst: [], nuNog: 0,
    };
    v.orders.add(e.order);
    v.episodes++;
    v.wachtdagen += e.dagen;
    v.dagenLijst.push(e.dagen);
    if (e.loopt) v.nuNog++;
  });

  const redenen = Object.keys(OV_BLOCK_REASON_LABELS)
    .map(r => perReden[r])
    .filter(Boolean)
    .map(v => {
      const gesorteerd = v.dagenLijst.slice().sort((a, b) => a - b);
      return {
        reden: v.reden, label: v.label, storingen: v.orders.size, episodes: v.episodes,
        wachtdagen: v.wachtdagen, nuNog: v.nuNog,
        p50: gesorteerd.length ? percentiel(gesorteerd, 0.5) : null,
        langste: gesorteerd.length ? gesorteerd[gesorteerd.length - 1] : null,
        meetNietMee: blokkadeSluitUit(v.reden),
      };
    })
    .sort((a, b) => b.wachtdagen - a.wachtdagen || b.storingen - a.storingen);

  const verouderd = nuLijst.filter(s => isOvBlocked(s) && isOvBlockStale(s.order)).length;

  return {
    gemeten: episodes.length > 0,
    episodes, redenen,
    ooitGeblokkeerd: ooitSet.size,
    gezienTotaal: gezien.size,
    wachtdagen: episodes.reduce((n, e) => n + e.dagen, 0),
    openDagen,
    nuGeblokkeerd, nogOpen, inmiddelsVrij, verdwenenGeblokkeerd, verouderd,
    horizon,
    periodeVan: snaps[0].week,
    periodeTot: laatste.week,
  };
}

function renderBlokkadeOverzichtCard() {
  const kaart = document.getElementById('blokkade-overzicht-card');
  const container = document.getElementById('blokkade-overzicht-body');
  if (!kaart || !container) return;
  const o = buildBlokkadePeriode();

  kaart.classList.toggle('hidden', !o.gemeten);
  const teller = document.getElementById('blokkade-overzicht-count');
  if (teller) teller.textContent = o.ooitGeblokkeerd;
  if (!o.gemeten) { container.innerHTML = ''; return; }

  const aandeelStoringen = o.gezienTotaal > 0 ? Math.round((o.ooitGeblokkeerd / o.gezienTotaal) * 100) : 0;
  const aandeelDagen = o.openDagen > 0 ? Math.round((o.wachtdagen / o.openDagen) * 100) : null;

  const kop = `<p class="prognose-headline">Van de ${o.gezienTotaal} storingen die we sinds ${fmtDag(o.periodeVan, true)} hebben gezien, ${o.ooitGeblokkeerd === 1 ? 'heeft er <strong>1</strong>' : `hebben er <strong>${o.ooitGeblokkeerd}</strong>`} op een of ander moment stilgestaan op iets buiten dit team — <strong>${aandeelStoringen}%</strong> van alles wat voorbijkwam.</p>`
    + `<p class="prognose-headline">Samen <strong>${o.wachtdagen}</strong> wachtdagen${aandeelDagen !== null ? `, oftewel <strong>${aandeelDagen}%</strong> van alle tijd dat er werk open stond` : ''}.</p>`;

  const stand = [];
  stand.push(`${o.nuGeblokkeerd === 1 ? '1 storing staat' : `${o.nuGeblokkeerd} storingen staan`} er nu nog geblokkeerd`);
  if (o.inmiddelsVrij > 0) stand.push(`${o.inmiddelsVrij} ${o.inmiddelsVrij === 1 ? 'is' : 'zijn'} weer vrijgegeven en nog open`);
  if (o.verdwenenGeblokkeerd > 0) stand.push(`${o.verdwenenGeblokkeerd} ${o.verdwenenGeblokkeerd === 1 ? 'is' : 'zijn'} inmiddels uit de lijst`);
  const standRegel = `<p class="muted small">Stand nu: ${stand.join(', ')}.`
    + (o.verouderd > 0
        ? ` Let op: ${o.verouderd === 1 ? '1 blokkade staat' : `${o.verouderd} blokkades staan`} er al ${OV_BLOCK_STALE_DAYS} dagen of langer — nog actueel? Een tekort van twee maanden terug is misschien allang opgelost.`
        : '')
    + `</p>`;

  const rijen = o.redenen.map(r => `<tr>
      <td>${esc(r.label)}</td>
      <td class="num">${r.storingen}</td>
      <td class="num">${r.episodes}</td>
      <td class="num">${r.wachtdagen}</td>
      <td class="num">${r.p50 == null ? '—' : dagenAfgerond(r.p50)}</td>
      <td class="num">${r.langste == null ? '—' : r.langste}</td>
      <td class="num${r.nuNog > 0 ? ' geblokkeerd-cel' : ''}">${r.nuNog || '—'}</td>
      <td>${r.meetNietMee ? 'nee' : '<strong>ja</strong>'}</td>
    </tr>`).join('');

  // De som per reden kan hoger uitvallen dan het totaal: een storing die eerst
  // op de aannemerij wachtte en daarna op Aanleg staat bij beide redenen. Dat
  // hoort er letterlijk bij te staan, anders lijkt de tabel niet te kloppen.
  const somStoringen = o.redenen.reduce((n, r) => n + r.storingen, 0);
  const dubbel = somStoringen > o.ooitGeblokkeerd
    ? ` De aantallen per reden tellen op tot ${somStoringen} en dus hoger dan ${o.ooitGeblokkeerd}: ${somStoringen - o.ooitGeblokkeerd} ${somStoringen - o.ooitGeblokkeerd === 1 ? 'storing heeft' : 'storingen hebben'} in deze periode op meer dan één ding gewacht.`
    : '';

  const horizonRegel = o.horizon && o.horizon !== o.periodeVan
    ? `<p class="muted small">Blokkades worden sinds ${fmtDag(o.horizon, true)} meegeschreven in de opgeslagen updates. Wat daarvoor geblokkeerd stond is niet terug te zien, dus dit is een ondergrens: het werkelijke aantal over de hele periode ligt hoger.</p>`
    : '';

  container.innerHTML = kop + standRegel + `
    <div class="table-scroll">
      <table>
        <thead><tr>
          <th>Waar wachten we op</th><th class="num">Storingen</th><th class="num">Blokkades</th>
          <th class="num">Wachtdagen</th><th class="num">Mediaan per blokkade</th><th class="num">Langst</th>
          <th class="num">Nu nog</th><th>Telt mee in doorlooptijd</th>
        </tr></thead>
        <tbody>${rijen}</tbody>
      </table>
    </div>
    <p class="muted small">Een "blokkade" is één aaneengesloten wachtperiode. Wisselt de reden, dan is dat een nieuwe blokkade op dezelfde storing — een ander wachtmoment.${dubbel} Wachtdagen lopen van de meetdag waarop de blokkade voor het eerst meekwam tot de meetdag waarop 'ie weg was; staat een blokkade er op de laatste meetdag nog, dan telt de tijd tot nu. Een blokkade die maar op één meetdag zichtbaar was levert 0 dagen op — dan is er niet genoeg gemeten om te weten hoe lang 'ie duurde. ${blokkadeUitlegLink()}</p>`
    + horizonRegel;
}

// Een bericht dat je zonder bewerken kunt doorsturen aan de bouwers van de
// applicatie: wat er over de meetperiode heeft stilgestaan, waarop het wachtte
// en hoe lang. Geen namen en geen adressen — alleen ordernummers, redenen en
// getallen.
function buildBlokkadeText() {
  const o = buildBlokkadePeriode();
  if (!o.gemeten) return 'In de gemeten periode zijn er geen geblokkeerde storingen vastgelegd.';
  const aandeelStoringen = o.gezienTotaal > 0 ? Math.round((o.ooitGeblokkeerd / o.gezienTotaal) * 100) : 0;
  const aandeelDagen = o.openDagen > 0 ? Math.round((o.wachtdagen / o.openDagen) * 100) : null;

  const regels = [
    `Geblokkeerde NUS-storingen — periode ${fmtDag(o.periodeVan, true)} t/m ${fmtDag(o.periodeTot, true)}`,
    '',
    `${o.ooitGeblokkeerd} van de ${o.gezienTotaal} storingen (${aandeelStoringen}%) hebben in deze periode stilgestaan op iets buiten ons team.`,
    `Samen ${o.wachtdagen} wachtdagen${aandeelDagen !== null ? ` (${aandeelDagen}% van alle tijd dat er werk open stond)` : ''}.`,
    `Stand nu: ${o.nuGeblokkeerd} geblokkeerd, ${o.inmiddelsVrij} weer vrijgegeven en nog open, ${o.verdwenenGeblokkeerd} inmiddels uit de lijst.`,
    '',
    'Per reden (storingen / blokkades / wachtdagen / mediaan / langst / nu nog):',
  ];
  o.redenen.forEach(r => {
    regels.push(`- ${r.label}: ${r.storingen} storingen, ${r.episodes} blokkades, ${r.wachtdagen} wachtdagen`
      + `${r.p50 == null ? '' : `, mediaan ${dagenAfgerond(r.p50)}`}`
      + `${r.langste == null ? '' : `, langst ${r.langste} dagen`}`
      + `, nu nog ${r.nuNog}`);
  });

  // De langste wachtperiodes zijn waar het gesprek over gaat; de hele lijst
  // ordernummers maakt het bericht onleesbaar.
  const langste = o.episodes.slice().sort((a, b) => b.dagen - a.dagen).slice(0, 15);
  if (langste.length > 0) {
    regels.push('', `Langste wachtperiodes (top ${langste.length}):`);
    langste.forEach(e => {
      regels.push(`- ${e.order}: ${e.label}, ${e.dagen} dagen (${fmtDag(e.van, true)} t/m ${fmtDag(e.tot, true)})${e.loopt ? ' — loopt nog' : ''}`);
    });
  }
  if (o.horizon && o.horizon !== o.periodeVan) {
    regels.push('', `Let op: blokkades zijn pas vanaf ${fmtDag(o.horizon, true)} vastgelegd, dus dit is een ondergrens.`);
  }
  regels.push('', 'Wachtdagen gerekend tussen de meetdagen van ons dashboard; een blokkade die op één meetdag zichtbaar was levert 0 dagen op.');
  return regels.join('\n');
}


/* ---------- Clusters: openstaande storingen die dicht bij elkaar liggen ---------- */

// Meetdienst-capaciteit is schaars, dus één rit moet zoveel mogelijk opleveren.
// Deze kaart zoekt groepjes openstaande storingen die geografisch bij elkaar
// liggen, zodat ze in één keer kunnen worden ingepland.
//
// Drie niveaus van "dicht bij elkaar", omdat de juiste korrel per situatie
// verschilt: een postcodegebied (de vier cijfers) is ruwweg een buurt en levert
// de meeste combinaties op; een volledige postcode is een straatblok; en op
// straatnaam vang je ook de gevallen waar één straat meerdere postcodes heeft.
const CLUSTER_MODI = {
  pc4: { label: 'Postcodegebied', meervoud: 'postcodegebieden', kolom: 'Postcode (4 cijfers)' },
  pc6: { label: 'Volledige postcode', meervoud: 'volledige postcodes', kolom: 'Postcode' },
  straat: { label: 'Straat', meervoud: 'straten', kolom: 'Straat' },
};

function pc4Van(postcode) {
  const m = (postcode || '').match(/(\d{4})/);
  return m ? m[1] : null;
}

function buildClusters(mode) {
  const snaps = chronoSnapshots();
  if (snaps.length === 0) return { clusters: [], totaal: 0, zonderLocatie: 0 };
  const open = typeFiltered(snaps[snaps.length - 1].storingen);

  const groepen = new Map();
  // Alle openstaande storingen per plaats, dus inclusief de losse — anders kun
  // je bij een plaats niet zien hoeveel er buiten de clusters vallen.
  const openPerPlaats = new Map();
  let zonderLocatie = 0;
  open.forEach(s => {
    const plaats = s.city || 'Onbekend';
    openPerPlaats.set(plaats, (openPerPlaats.get(plaats) || 0) + 1);
  });
  open.forEach(s => {
    let sleutel = null;
    if (mode === 'pc4') sleutel = pc4Van(s.postcode);
    else if (mode === 'pc6') sleutel = (s.postcode || '').trim() || null;
    else sleutel = straatZonderHuisnummer(s.street);
    if (!sleutel || sleutel === 'Onbekend') { zonderLocatie++; return; }
    const key = `${s.city || 'Onbekend'}|||${sleutel}`;
    let g = groepen.get(key);
    if (!g) {
      g = { key, city: s.city || 'Onbekend', sleutel, storingen: [], straten: new Set() };
      groepen.set(key, g);
    }
    g.storingen.push(s);
    g.straten.add(straatZonderHuisnummer(s.street));
  });

  const clusters = Array.from(groepen.values())
    .filter(g => g.storingen.length >= 2)
    .map(g => {
      const mio = g.storingen.filter(isMastGeenSpanning).length;
      const dagen = g.storingen.map(s => (typeof s.daysLeft === 'number' ? s.daysLeft : null)).filter(d => d !== null);
      return {
        key: g.key,
        city: g.city,
        sleutel: g.sleutel,
        aantal: g.storingen.length,
        mio,
        overig: g.storingen.length - mio,
        straten: g.straten.size,
        // De krapste deadline bepaalt wanneer de hele groep uiterlijk moet.
        vroegste: dagen.length ? Math.min(...dagen) : null,
        verlopen: g.storingen.filter(s => s.overdue).length,
        geblokkeerd: g.storingen.filter(isOvBlocked).length,
        storingen: g.storingen.slice().sort((a, b) => (a.daysLeft ?? 999) - (b.daysLeft ?? 999)),
      };
    })
    .sort((a, b) => b.aantal - a.aantal || (a.vroegste ?? 999) - (b.vroegste ?? 999) || a.city.localeCompare(b.city));

  return { clusters, plaatsen: clustersPerPlaats(clusters, openPerPlaats), totaal: open.length, zonderLocatie };
}

// De clusters zelf staan op postcode-/straatniveau, en dat is precies de korrel
// waarop je inplant. Maar om te bepalen wáár je een ploeg heen stuurt denk je
// eerst in plaatsen: "Leiderdorp, daar staan er twaalf". Daarom liggen de
// clusters van dezelfde plaats bij elkaar, met de plaats als eerste niveau.
function clustersPerPlaats(clusters, openPerPlaats) {
  const perPlaats = new Map();
  clusters.forEach(c => {
    let p = perPlaats.get(c.city);
    if (!p) { p = { city: c.city, clusters: [] }; perPlaats.set(c.city, p); }
    p.clusters.push(c);
  });
  return Array.from(perPlaats.values())
    .map(p => {
      const som = (veld) => p.clusters.reduce((n, c) => n + c[veld], 0);
      const deadlines = p.clusters.map(c => c.vroegste).filter(d => d !== null);
      const open = openPerPlaats.get(p.city) || som('aantal');
      const inCluster = som('aantal');
      return {
        city: p.city,
        clusters: p.clusters,
        open,
        inCluster,
        los: Math.max(0, open - inCluster),
        mio: som('mio'),
        verlopen: som('verlopen'),
        geblokkeerd: som('geblokkeerd'),
        vroegste: deadlines.length ? Math.min(...deadlines) : null,
      };
    })
    .sort((a, b) => b.open - a.open || b.inCluster - a.inCluster || a.city.localeCompare(b.city));
}

// Platte tekst van de clusters, om in een mail of Teams-bericht te plakken.
// De interactieve versie zit al in de teamexport, maar voor "hier is je lijstje
// voor morgen" is een blok tekst praktischer dan een bestand.
// Een printklare ritlijst: één bestand dat je kunt openen, uitprinten of
// doorsturen, met per plaats de clusters en daarbinnen de orders. Het
// kopieerknopje levert dezelfde inhoud als platte tekst, maar dat is een blok
// om door te scrollen; dit is een document waar je mee op pad kunt, met per
// order een hokje om af te vinken.
//
// Bewust één zelfstandig HTML-bestand zonder verwijzingen naar buiten: het moet
// openen op een laptop zonder internet en zonder dat er iets geïnstalleerd is,
// precies zoals de rest van dit dashboard.
function buildRitlijstHtml() {
  const { clusters, plaatsen, totaal, zonderLocatie } = buildClusters(state.clusterMode);
  const snaps = chronoSnapshots();
  const datum = snaps.length ? snaps[snaps.length - 1].week : '';
  const modus = CLUSTER_MODI[state.clusterMode];
  const inCluster = clusters.reduce((sum, c) => sum + c.aantal, 0);

  const dagenTekstVan = (s) => typeof s.daysLeft !== 'number' ? '—'
    : (s.overdue ? `${Math.abs(s.daysLeft)} dgn verlopen` : `nog ${s.daysLeft} dgn`);

  const plaatsBlokken = plaatsen.map(p => {
    const clusterBlokken = p.clusters.map(c => `
      <section class="cluster">
        <h3>${esc(c.sleutel)} <span class="licht">${esc(c.city)}</span></h3>
        <p class="meta">${c.aantal} storingen${c.mio > 0 ? ` · ${c.mio} mast geen spanning` : ''}${c.verlopen > 0 ? ` · ${c.verlopen} verlopen` : ''}${c.vroegste !== null ? ` · krapste termijn ${c.vroegste < 0 ? `${Math.abs(c.vroegste)} dgn verlopen` : `nog ${c.vroegste} dgn`}` : ''}</p>
        <table>
          <thead><tr><th class="vink">✓</th><th>Order</th><th>Adres</th><th>Type</th><th>Asset</th><th>Termijn</th></tr></thead>
          <tbody>${c.storingen.map(s => `<tr>
            <td class="vink">☐</td>
            <td>${esc(s.order)}</td>
            <td>${esc(s.street)}, ${esc(s.postcode)}</td>
            <td>${esc(s.type)}</td>
            <td>${esc(s.asset || '—')}${s.assetType ? ' ' + esc(s.assetType) : ''}</td>
            <td>${esc(dagenTekstVan(s))}</td>
          </tr>`).join('')}</tbody>
        </table>
      </section>`).join('');
    return `<div class="plaats">
      <h2>${esc(p.city)} <span class="licht">${p.inCluster} storingen in ${p.clusters.length} ${p.clusters.length === 1 ? 'cluster' : 'clusters'}</span></h2>
      ${clusterBlokken}
    </div>`;
  }).join('');

  const leeg = `<p class="meta">Geen clusters van twee of meer op dit niveau.</p>`;

  return `<!doctype html>
<html lang="nl"><head><meta charset="utf-8">
<title>Ritlijst NUS — ${esc(datum)}</title>
<style>
  body { font: 12px/1.45 Arial, Helvetica, sans-serif; color: #1A1A1A; margin: 24px; }
  h1 { font-size: 18px; margin: 0 0 2px; }
  h2 { font-size: 15px; margin: 0 0 10px; padding-bottom: 4px; border-bottom: 2px solid #4C6E23; }
  h3 { font-size: 13px; margin: 0 0 2px; }
  .licht { font-weight: normal; color: #5A5A5A; }
  .meta { color: #5A5A5A; margin: 0 0 6px; }
  .plaats { margin-bottom: 22px; }
  .cluster { margin: 0 0 14px; padding-left: 10px; border-left: 2px solid #e2e1dc; }
  table { border-collapse: collapse; width: 100%; }
  th, td { text-align: left; padding: 3px 6px; border-bottom: 1px solid #e2e1dc; vertical-align: top; }
  th { font-size: 11px; text-transform: uppercase; letter-spacing: 0.03em; color: #5A5A5A; }
  .vink { width: 18px; text-align: center; font-size: 14px; }
  .kop { margin-bottom: 18px; padding-bottom: 10px; border-bottom: 1px solid #c9c8c2; }
  /* Elke plaats op een eigen pagina: dan kun je per plaats één vel meegeven. */
  @media print {
    body { margin: 10mm; }
    .plaats { page-break-after: always; }
    .plaats:last-child { page-break-after: auto; }
    .cluster { page-break-inside: avoid; }
  }
</style></head><body>
<div class="kop">
  <h1>Ritlijst NUS — ${esc(datum)}</h1>
  <p class="meta">Gegroepeerd op ${esc(modus.label.toLowerCase())}. ${inCluster} van de ${totaal} openstaande storingen liggen in ${clusters.length} ${clusters.length === 1 ? 'cluster' : 'clusters'} van twee of meer, verspreid over ${plaatsen.length} ${plaatsen.length === 1 ? 'plaats' : 'plaatsen'}. ${totaal - inCluster} ${totaal - inCluster === 1 ? 'staat' : 'staan'} op zichzelf${zonderLocatie > 0 ? ` (${zonderLocatie} zonder bruikbare locatiegegevens)` : ''} en staan hier niet in.</p>
</div>
${clusters.length === 0 ? leeg : plaatsBlokken}
</body></html>`;
}

function downloadRitlijst() {
  const snaps = chronoSnapshots();
  const datum = snaps.length ? snaps[snaps.length - 1].week : new Date().toISOString().slice(0, 10);
  const blob = new Blob([buildRitlijstHtml()], { type: 'text/html' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `ritlijst-nus-${datum}.html`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function buildClusterText() {
  const { clusters, plaatsen, totaal, zonderLocatie } = buildClusters(state.clusterMode);
  const snaps = chronoSnapshots();
  const datum = snaps.length ? snaps[snaps.length - 1].week : '';
  const kop = `NUS-clusters — ${datum} (${CLUSTER_MODI[state.clusterMode].label.toLowerCase()})`;
  if (clusters.length === 0) return `${kop}\n\nGeen clusters van twee of meer op dit niveau.`;

  const inCluster = clusters.reduce((sum, c) => sum + c.aantal, 0);
  const regels = [
    kop,
    '',
    `${inCluster} van de ${totaal} openstaande storingen liggen in ${clusters.length} ${clusters.length === 1 ? 'cluster' : 'clusters'} van twee of meer, verspreid over ${plaatsen.length} ${plaatsen.length === 1 ? 'plaats' : 'plaatsen'}.`,
    `${totaal - inCluster} ${totaal - inCluster === 1 ? 'staat' : 'staan'} op zichzelf${zonderLocatie > 0 ? ` (${zonderLocatie} zonder bruikbare locatiegegevens)` : ''}.`,
    '',
    'Per plaats:',
  ];
  plaatsen.forEach(p => {
    regels.push(`  ${p.city}: ${p.open} open, ${p.inCluster} in ${p.clusters.length} ${p.clusters.length === 1 ? 'cluster' : 'clusters'}`);
  });
  regels.push('');

  plaatsen.forEach(p => {
    regels.push(`=== ${p.city.toUpperCase()} — ${p.inCluster} storingen in ${p.clusters.length} ${p.clusters.length === 1 ? 'cluster' : 'clusters'} ===`);
    p.clusters.forEach(c => {
      const merk = [];
      if (c.mio > 0) merk.push(`${c.mio}x mast geen spanning`);
      if (c.verlopen > 0) merk.push(`${c.verlopen}x verlopen`);
      if (c.geblokkeerd > 0) merk.push(`${c.geblokkeerd}x geblokkeerd`);
      regels.push(`  ${c.sleutel}  (${c.aantal} storingen${merk.length ? ', ' + merk.join(', ') : ''})`);
      c.storingen.forEach(s => {
        const dagen = typeof s.daysLeft !== 'number' ? 'dagen onbekend'
          : s.overdue ? `${Math.abs(s.daysLeft)} dgn verlopen`
          : s.daysLeft === 0 ? 'verloopt vandaag'
          : `nog ${s.daysLeft} dgn`;
        const extra = [isMastGeenSpanning(s) ? 'mast geen spanning' : s.type, s.ovStatus || 'status onbekend'];
        if (isOvBlocked(s)) extra.push('geblokkeerd');
        regels.push(`    ${s.order}  ${s.street}, ${s.postcode}  — ${dagen}  (${extra.join(', ')})`);
      });
      regels.push('');
    });
  });
  return regels.join('\n').trimEnd();
}

function renderClusterCard() {
  const container = document.getElementById('cluster-body');
  if (!container) return;
  document.querySelectorAll('#cluster-mode button[data-cluster-mode]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.clusterMode === state.clusterMode);
  });

  const { clusters, plaatsen, totaal, zonderLocatie } = buildClusters(state.clusterMode);
  if (totaal === 0) {
    container.innerHTML = '<p class="empty-note">Nog geen openstaande storingen om te clusteren.</p>';
    return;
  }
  if (clusters.length === 0) {
    container.innerHTML = `<p class="empty-note">Geen twee openstaande storingen die op dit niveau bij elkaar liggen. Probeer een ruimere indeling — ${esc(CLUSTER_MODI.pc4.label.toLowerCase())} vangt de meeste combinaties.</p>`;
    return;
  }

  const inCluster = clusters.reduce((sum, c) => sum + c.aantal, 0);
  const mioInCluster = clusters.reduce((sum, c) => sum + c.mio, 0);
  const kop = `<p class="prognose-headline"><strong>${inCluster}</strong> van de ${totaal} openstaande storingen liggen in <strong>${clusters.length}</strong> ${clusters.length === 1 ? 'cluster' : 'clusters'} van twee of meer, verspreid over <strong>${plaatsen.length}</strong> ${plaatsen.length === 1 ? 'plaats' : 'plaatsen'}`
    + `${mioInCluster > 0 ? `; ${mioInCluster} daarvan ${mioInCluster === 1 ? 'is' : 'zijn'} van het type "mast geen spanning"` : ''}. `
    + `De overige ${totaal - inCluster} ${totaal - inCluster === 1 ? 'staat' : 'staan'} op zichzelf${zonderLocatie > 0 ? ` (${zonderLocatie} zonder bruikbare locatiegegevens)` : ''}. `
    + `Klap een plaats uit voor de ${esc(CLUSTER_MODI[state.clusterMode].meervoud)} daarbinnen.</p>`;

  const deadlineHtml = (dagen) => dagen === null ? '—'
    : dagen < 0 ? `<span class="prognose-bad">${Math.abs(dagen)} dgn verlopen</span>`
    : dagen === 0 ? '<span class="prognose-bad">vandaag</span>'
    : `nog ${dagen} dgn`;
  const merkTekst = (o) => {
    const merk = [];
    if (o.mio > 0) merk.push(`${o.mio}× mast geen spanning`);
    if (o.verlopen > 0) merk.push(`${o.verlopen}× verlopen`);
    if (o.geblokkeerd > 0) merk.push(`${o.geblokkeerd}× geblokkeerd`);
    return merk;
  };

  const rijen = plaatsen.map(p => {
    const clusterBlokken = p.clusters.map(c => {
      const merk = merkTekst(c);
      const detailRijen = c.storingen.map(s => `
        <tr>
          <td>${orderLinkHtml(s.order)}</td>
          <td>${esc(s.street)}, ${esc(s.postcode)}</td>
          <td>${isMastGeenSpanning(s) ? '<span class="badge">mast geen spanning</span>' : esc(s.type)}</td>
          <td>${ovStatusPillHtml(s)}</td>
          <td class="num">${renderDaysPill(s)}</td>
        </tr>`).join('');
      return `
        <details class="cluster-item">
          <summary>
            <span class="cluster-titel">${esc(c.sleutel)}</span>
            <span class="cluster-aantal">${c.aantal} storingen</span>
            <span class="cluster-meta">${merk.length ? esc(merk.join(' · ')) + ' · ' : ''}krapste deadline: ${deadlineHtml(c.vroegste)}${state.clusterMode !== 'straat' && c.straten > 1 ? ` · ${c.straten} straten` : ''}</span>
          </summary>
          <div class="table-scroll">
            <table>
              <thead><tr><th>Order</th><th>Adres</th><th>Type</th><th>Status</th><th class="num">Dagen</th></tr></thead>
              <tbody>${detailRijen}</tbody>
            </table>
          </div>
        </details>`;
    }).join('');

    const merk = merkTekst(p);
    const clusterTekst = `${p.clusters.length} ${p.clusters.length === 1 ? 'cluster' : 'clusters'}`;
    const meta = p.los > 0
      ? `${p.inCluster} in ${clusterTekst} · ${p.los} los`
      : `allemaal in ${clusterTekst}`;
    return `
      <details class="cluster-plaats">
        <summary>
          <span class="cluster-titel">${esc(p.city)}</span>
          <span class="cluster-aantal">${p.open} ${p.open === 1 ? 'storing' : 'storingen'}</span>
          <span class="cluster-meta">${esc(meta)}${merk.length ? ' · ' + esc(merk.join(' · ')) : ''} · krapste deadline: ${deadlineHtml(p.vroegste)}</span>
        </summary>
        <div class="cluster-plaats-body">${clusterBlokken}</div>
      </details>`;
  }).join('');

  container.innerHTML = kop + rijen;
}

/* ---------- Rendering: gebied → plaatsen overzicht ---------- */

// Per (gebiedscode, plaats)-combinatie een klein dashboard op zich, bedoeld
// om structurele probleemplekken op te sporen — niet alleen "waar komt veel
// vandaan", maar ook "waar blijft het structureel liggen":
// - totaal: unieke storingen ooit gezien (Set, dus een storing die meerdere
//   weken blijft openstaan telt maar één keer).
// - nuOpen/geblokkeerd/actieNodig: momentopname van de nieuwste week —
//   "actieNodig" is exact dezelfde definitie als "Aandacht deze week"
//   (bijna verlopen / verlopen zonder plan / uitvoeringsdatum verstreken).
// - doorlooptijden: voor elke storing die ooit uit de (gefilterde) lijst
//   verdween, de tijd tussen eerst gezien en verdwijnen — toegeschreven aan
//   het gebied/plaats waar 'm het EERST gezien werd (zelfde aanpak als
//   resolvedDurations(), maar dan per gebied/plaats i.p.v. per regiofilter).
//   Een plek met weinig storingen die stelselmatig lang blijven liggen is
//   een groter probleem dan een drukke plek die snel wordt opgelost — vandaar
//   dat dit los van "totaal" wordt getoond.
function buildGebiedPlaatsenStats() {
  const snaps = chronoSnapshots();
  const stats = {};
  const ensure = (gebiedscode, plaats) => {
    const k = gebiedscode + '|||' + plaats;
    if (!stats[k]) stats[k] = { gebiedscode, plaats, orders: new Set(), doorlooptijden: [], nuOpen: 0, geblokkeerd: 0, actieNodig: 0 };
    return stats[k];
  };
  const firstSeen = {}; // order -> { week, gebiedscode, plaats }
  snaps.forEach((sn, i) => {
    const curOrders = new Set();
    sn.storingen.forEach(s => {
      if (!s.gebiedscode) return;
      const plaats = s.city || 'Onbekend';
      curOrders.add(s.order);
      ensure(s.gebiedscode, plaats).orders.add(s.order);
      if (!(s.order in firstSeen)) firstSeen[s.order] = { week: sn.week, gebiedscode: s.gebiedscode, plaats };
    });
    if (i > 0) {
      snaps[i - 1].storingen.forEach(s => {
        if (!s.gebiedscode || curOrders.has(s.order)) return;
        const fs = firstSeen[s.order];
        if (!fs) return;
        const days = Math.round((new Date(sn.week) - new Date(fs.week)) / 86400000);
        if (days >= 0) ensure(fs.gebiedscode, fs.plaats).doorlooptijden.push(days);
      });
    }
  });
  const latest = snaps[snaps.length - 1];
  if (latest) {
    const filters = statTileFilters();
    latest.storingen.forEach(s => {
      if (!s.gebiedscode) return;
      const entry = ensure(s.gebiedscode, s.city || 'Onbekend');
      entry.nuOpen++;
      if (isOvBlocked(s)) entry.geblokkeerd++;
      if (filters.unknown.test(s) || filters.verlopenDatum.test(s) || filters.bijnaVerlopen.test(s)) entry.actieNodig++;
    });
  }
  return Object.values(stats);
}

// De tabel stond per (gebiedscode, plaats)-combinatie, waardoor Leiden op drie
// regels kon staan en je zelf moest optellen om te weten hoeveel er in Leiden
// open staat. De plaats is nu de hoofdregel — dat is de eenheid waarin je denkt
// als je een rit plant — en de gebiedscodes eronder zijn één klik weg voor wie
// wil weten hoe het binnen die plaats verdeeld is.
function gebiedSleutelCel(r) {
  const open = state.gebiedOpen.has(r.plaats);
  const meer = r.gebieden.length > 1;
  const tekst = esc(r.plaats) + (meer ? ` <span class="muted small">(${r.gebieden.length} gebieden)</span>` : '');
  if (!meer) return `<td><span class="gebied-enkel">${tekst}</span></td>`;
  return `<td><button type="button" class="recidive-toggle${open ? ' open' : ''}" data-gebied-plaats="${esc(r.plaats)}"`
    + ` aria-expanded="${open}" title="${open ? 'Gebiedscodes verbergen' : 'Bekijk de verdeling over gebiedscodes'}">`
    + `<span class="recidive-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>${tekst}</button></td>`;
}

const GEBIED_STATS_COLUMNS = [
  { key: 'plaats', label: 'Plaats', cell: r => gebiedSleutelCel(r) },
  { key: 'regio', label: 'Regio', cell: r => `<td>${esc(r.regioLabel)}</td>` },
  { key: 'nuOpen', label: 'Nu open', num: true, cell: r => `<td class="num"><strong>${r.nuOpen}</strong></td>` },
  { key: 'actieNodig', label: 'Actie nodig nu', num: true, cell: r => `<td class="num${r.actieNodig > 0 ? ' prognose-bad' : ''}">${r.actieNodig}</td>` },
  { key: 'geblokkeerd', label: 'Geblokkeerd nu', num: true, cell: r => `<td class="num">${r.geblokkeerd}</td>` },
  { key: 'totaal', label: 'Totaal ooit', num: true, cell: r => `<td class="num">${r.totaal}</td>` },
  { key: 'doorlooptijd', label: 'Gem. doorlooptijd', num: true, cell: r => `<td class="num">${r.doorlooptijd == null ? '—' : r.doorlooptijd.toFixed(1) + ' dgn'}</td>` },
];

function gebiedDetailHtml(r) {
  const rijen = r.gebieden.slice().sort((a, b) => b.nuOpen - a.nuOpen || a.gebiedscode.localeCompare(b.gebiedscode)).map(g => `<tr>
    <td>${esc(g.gebiedscode)}</td>
    <td>${esc(regioGroupLabel(regioGroupOf({ gebiedscode: g.gebiedscode })))}</td>
    <td class="num">${g.nuOpen}</td>
    <td class="num">${g.actieNodig}</td>
    <td class="num">${g.geblokkeerd}</td>
    <td class="num">${g.totaal}</td>
    <td class="num">${g.doorlooptijd == null ? '—' : g.doorlooptijd.toFixed(1) + ' dgn'}</td>
  </tr>`).join('');
  return `<div class="recidive-detail">
      <p class="muted small">Verdeling binnen ${esc(r.plaats)} over de gebiedscodes.</p>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Gebiedscode</th><th>Regio</th><th class="num">Nu open</th><th class="num">Actie nodig</th><th class="num">Geblokkeerd</th><th class="num">Totaal ooit</th><th class="num">Gem. doorlooptijd</th></tr></thead>
          <tbody>${rijen}</tbody>
        </table>
      </div>
    </div>`;
}

function renderGebiedOnbekendNotice() {
  const el = document.getElementById('gebied-onbekend');
  if (!el) return;
  const codes = onbekendeGebiedscodes();
  if (codes.length === 0) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.classList.remove('hidden');
  el.innerHTML = `<strong>Onbekende gebiedscode${codes.length === 1 ? '' : 's'}:</strong> ${codes.map(c => esc(c)).join(', ')}. `
    + `Deze ${codes.length === 1 ? 'hoort' : 'horen'} bij geen van beide regio's (Haarlem = ZZE9/ZZE10, Leiden = ZZE5 t/m ZZE8) en `
    + `${codes.length === 1 ? 'valt' : 'vallen'} daardoor onder "Overig". Klopt de code, dan hoort er een regio bij; anders staat er een verschrijving in de bron.`;
}

function renderGebiedPlaatsenCard() {
  renderGebiedOnbekendNotice();
  const container = document.getElementById('gebied-plaatsen-body');
  if (!container) return;
  const stats = buildGebiedPlaatsenStats();
  if (stats.length === 0) {
    container.innerHTML = '<p class="empty-note">Nog geen gebiedscodes bekend — deze verschijnen zodra je een paste met gebiedscodes verwerkt.</p>';
    return;
  }
  // Eerst per gebiedscode+plaats (zoals de berekening ze oplevert), daarna
  // opgeteld naar plaatsniveau. De doorlooptijd wordt gewogen op het aantal
  // metingen, niet als gemiddelde van gemiddelden — anders zou een gebiedscode
  // met één afgeronde storing even zwaar wegen als eentje met vijftig.
  const perPlaats = new Map();
  stats.forEach(s => {
    const gebied = {
      gebiedscode: s.gebiedscode,
      totaal: s.orders.size,
      nuOpen: s.nuOpen,
      geblokkeerd: s.geblokkeerd,
      actieNodig: s.actieNodig,
      doorlooptijden: s.doorlooptijden,
      doorlooptijd: s.doorlooptijden.length ? s.doorlooptijden.reduce((a, b) => a + b, 0) / s.doorlooptijden.length : null,
    };
    let p = perPlaats.get(s.plaats);
    if (!p) {
      p = { plaats: s.plaats, totaal: 0, nuOpen: 0, geblokkeerd: 0, actieNodig: 0, doorlooptijden: [], gebieden: [], regios: new Set() };
      perPlaats.set(s.plaats, p);
    }
    p.totaal += gebied.totaal;
    p.nuOpen += gebied.nuOpen;
    p.geblokkeerd += gebied.geblokkeerd;
    p.actieNodig += gebied.actieNodig;
    p.doorlooptijden = p.doorlooptijden.concat(s.doorlooptijden);
    p.gebieden.push(gebied);
    p.regios.add(regioGroupOf({ gebiedscode: s.gebiedscode }));
  });

  const rows = Array.from(perPlaats.values()).map(p => ({
    plaats: p.plaats,
    // Een plaats kan (zeldzaam) over twee regio's verdeeld zijn; dan tonen we
    // dat in plaats van er stilzwijgend één te kiezen.
    regioLabel: sortByGroupOrder(Array.from(p.regios)).map(regioGroupLabel).join(' + '),
    nuOpen: p.nuOpen,
    actieNodig: p.actieNodig,
    geblokkeerd: p.geblokkeerd,
    totaal: p.totaal,
    doorlooptijd: p.doorlooptijden.length ? p.doorlooptijden.reduce((a, b) => a + b, 0) / p.doorlooptijden.length : null,
    gebieden: p.gebieden,
  }));

  const sorted = sortByState(rows, state.gebiedSortState);
  renderFullTable(container, sorted, GEBIED_STATS_COLUMNS, state.gebiedSortState, {
    isExpanded: (r) => r.gebieden.length > 1 && state.gebiedOpen.has(r.plaats),
    detailCell: gebiedDetailHtml,
  });
}

// Alleen deze 4 WV'ers zijn relevant genoeg om apart te volgen — andere
// namen worden genegeerd. De brontekst bevat volledige namen (bv. "Jarda C.
// Duyff", "Patricia Winkels", "Dulani G.M. Polman"), dus matcht op het eerste
// woord van de naamregel. "Conor" komt in de brontekst voor als "C. D.
// Loughman" (geen letterlijke "Conor"), dus die matcht op de achternaam.
// Matcht ongeacht hoofd-/kleine letters, toont altijd deze nette schrijfwijze.
const WV_NAAM_MATCHERS = [
  { naam: 'Jarda', re: /^jarda\b/i },
  { naam: 'Patricia', re: /^patricia\b/i },
  { naam: 'Dulani', re: /^dulani\b/i },
  { naam: 'Conor', re: /\bloughman\b/i },
];
function normalizeWvNaam(raw) {
  if (!raw) return null;
  const trimmed = raw.trim();
  const match = WV_NAAM_MATCHERS.find(m => m.re.test(trimmed));
  return match ? match.naam : null;
}
// Kijkt naar alle naamregels van een storing (s.names), niet alleen de 1e —
// een storing heeft niet altijd 2 namen (dan blijft s.wvNaam leeg terwijl de
// relevante naam wél als enige naamregel aanwezig is) en de positie van de
// WV'er-naam is niet gegarandeerd altijd dezelfde. Zo mist deze telling geen
// storingen puur omdat de naam op een andere plek staat dan verwacht.
function findRelevantWvNaam(s) {
  for (const raw of s.names || []) {
    const naam = normalizeWvNaam(raw);
    if (naam) return naam;
  }
  return null;
}

// Per relevante WV'er: hoeveel unieke storingen ooit gezien (Set, dus een
// storing die meerdere weken openstaat telt maar één keer) en de gemiddelde
// doorlooptijd (van eerst gezien tot niet meer aanwezig — zelfde aanpak als
// resolvedDurations()/buildGebiedPlaatsenStats(), nu gegroepeerd per
// persoon). Geen gebiedsuitsplitsing: de indeling wie welk gebied doet ligt
// al vast (Dulani/Patricia = Haarlem, Conor = Leiden), dus dat voegt hier
// niets toe.
// Werkverdeling per WV'er. De vraag is niet "wie is sneller" maar "krijgt
// iedereen een vergelijkbare hoeveelheid werk" — vandaar dat aantallen leidend
// zijn en de doorlooptijd achteraan bungelt.
//
// nuOpen is het stuurgetal: dat kun je vandaag nog rechttrekken. nieuw/opgelost
// over een venster laten zien of de verdeling scheefgroeit of juist bijtrekt;
// totaal is alleen context, want wie er langer zit heeft vanzelf meer.
const WV_VENSTER_DAGEN = 30;

function buildWvStats() {
  const snaps = chronoSnapshots();
  const stats = {};
  const ensure = (naam) => {
    if (!stats[naam]) stats[naam] = { wvNaam: naam, orders: new Set(), doorlooptijden: [], nuOpen: 0, nieuwVenster: 0, opgelostVenster: 0, perRegio: {} };
    return stats[naam];
  };
  if (snaps.length === 0) return { rijen: [], regios: [], openTotaal: 0, openMetWv: 0 };
  // Dezelfde types als de rest van het dashboard, zodat het aantal van een
  // WV'er optelt bij "Totaal open" en niet stiekem iets anders telt.
  const zichtbaar = (sn) => typeFiltered(sn.storingen);
  const laatsteDag = snaps[snaps.length - 1].week;
  const inVenster = (dag) => dagenTussen(dag, laatsteDag) <= WV_VENSTER_DAGEN;

  const firstSeen = {}; // order -> { week, wvNaam }
  snaps.forEach((sn, i) => {
    const curOrders = new Set();
    zichtbaar(sn).forEach(s => {
      const naam = findRelevantWvNaam(s);
      if (!naam) return;
      curOrders.add(s.order);
      const e = ensure(naam);
      e.orders.add(s.order);
      if (!(s.order in firstSeen)) {
        firstSeen[s.order] = { week: sn.week, wvNaam: naam };
        if (inVenster(sn.week)) e.nieuwVenster++;
      }
    });
    if (i > 0) {
      zichtbaar(snaps[i - 1]).forEach(s => {
        const naam = findRelevantWvNaam(s);
        if (!naam || curOrders.has(s.order)) return;
        const fs = firstSeen[s.order];
        if (!fs) return;
        const days = dagenTussen(fs.week, sn.week);
        if (days >= 0) ensure(fs.wvNaam).doorlooptijden.push(days);
        if (inVenster(sn.week)) ensure(fs.wvNaam).opgelostVenster++;
      });
    }
  });

  // De huidige werkvoorraad, met de regio-uitsplitsing van datzelfde moment.
  // Bewust de stand van vandaag en niet een optelling over alle dagen: iemand
  // die drie maanden geleden veel in Haarlem deed en nu alleen Leiden, moet
  // hier als "nu Leiden" te zien zijn.
  const nu = zichtbaar(snaps[snaps.length - 1]);
  const regiosAanwezig = new Set();
  let openMetWv = 0;
  nu.forEach(s => {
    const naam = findRelevantWvNaam(s);
    if (!naam) return;
    openMetWv++;
    const e = ensure(naam);
    e.nuOpen++;
    const regio = regioGroupLabel(regioGroupOf(s));
    regiosAanwezig.add(regio);
    e.perRegio[regio] = (e.perRegio[regio] || 0) + 1;
  });

  const rijen = Object.values(stats);
  return {
    rijen,
    regios: sortByGroupOrder(Array.from(regiosAanwezig).map(r => r.replace(/^Regio /, ''))).map(regioGroupLabel),
    openTotaal: nu.length,
    openMetWv,
  };
}

// De kolommen hangen af van de regio's waar op dit moment werk ligt: het gaat
// er juist om dat je ziet wat iemand in élke regio oppakt, niet alleen in de
// regio waar hij het meeste doet.
function buildWvColumns(regios) {
  const kolommen = [
    { key: 'wvNaam', label: "WV'er", cell: r => `<td>${esc(r.wvNaam)}</td>` },
    { key: 'nuOpen', label: 'Nu open (totaal)', num: true, cell: r => `<td class="num"><strong>${r.nuOpen}</strong></td>` },
  ];
  regios.forEach(regio => {
    const sleutel = 'regio_' + regio;
    kolommen.push({
      key: sleutel, label: regio, num: true,
      cell: r => `<td class="num${r[sleutel] ? '' : ' muted'}">${r[sleutel] || 0}</td>`,
    });
  });
  kolommen.push(
    { key: 'aandeel', label: 'Aandeel', num: true, cell: r => `<td class="num">${r.aandeel == null ? '—' : Math.round(r.aandeel * 100) + '%'}</td>` },
    { key: 'nieuwVenster', label: `Nieuw (${WV_VENSTER_DAGEN} dgn)`, num: true, cell: r => `<td class="num">${r.nieuwVenster}</td>` },
    { key: 'opgelostVenster', label: `Opgelost (${WV_VENSTER_DAGEN} dgn)`, num: true, cell: r => `<td class="num">${r.opgelostVenster}</td>` },
    { key: 'totaal', label: 'Totaal ooit', num: true, cell: r => `<td class="num">${r.totaal}</td>` },
    { key: 'doorlooptijd', label: 'Gem. doorlooptijd', num: true, cell: r => `<td class="num muted">${r.doorlooptijd == null ? '—' : r.doorlooptijd.toFixed(1) + ' dgn'}</td>` },
  );
  return kolommen;
}

// De data staat in de IndexedDB van één browser op één machine. Gaat dat
// profiel verloren, dan is alles weg — een gedownload bestand is het enige
// dat een kapotte laptop overleeft. Omdat het dashboard dagelijks open gaat,
// is een zichtbare herinnering effectiever dan hopen dat je eraan denkt.
// Bewust niet wegklikbaar: hij verdwijnt door een back-up te maken.
function renderBackupReminder() {
  const el = document.getElementById('backup-reminder');
  if (!el) return;
  if (isStaticExport || state.snapshots.length === 0) { el.classList.add('hidden'); el.innerHTML = ''; return; }

  // Dagen sinds de laatste back-up zegt weinig: in een rustige week verlies je
  // niets, in een drukke week twintig updates. Wat telt is hoeveel plakacties
  // er NIET in een back-up zitten — dat is precies wat je kwijt zou raken.
  const onbewaard = onbewaardeUpdates();
  if (onbewaard < BACKUP_HERINNERING_UPDATES) { el.classList.add('hidden'); el.innerHTML = ''; return; }

  const dringend = onbewaard >= BACKUP_DRINGEND_UPDATES;
  const laatste = state.lastBackupAt
    ? `De laatste back-up is van ${fmtDate(state.lastBackupAt)}.`
    : 'Er is nog nooit een back-up gedownload.';
  el.classList.remove('hidden');
  el.classList.toggle('reminder-dringend', dringend);
  el.innerHTML = `<strong>${dringend ? 'Maak een back-up.' : 'Back-up maken?'}</strong> `
    + `${esc(laatste)} Er ${onbewaard === 1 ? 'is 1 update' : `zijn ${onbewaard} updates`} verwerkt die in geen enkele back-up ${onbewaard === 1 ? 'staat' : 'staan'}. `
    + `Die staan alleen in deze browser: raakt dit profiel kwijt, dan is die historie weg en is er geen kopie. `
    + `<button type="button" id="backup-reminder-btn" class="btn-primary btn-inline">Download back-up</button>`;
  const btn = document.getElementById('backup-reminder-btn');
  if (btn) btn.addEventListener('click', async () => {
    btn.disabled = true;
    try { await exportBackup(); }
    catch (e) { showErrorToast('Back-up maken is mislukt: ' + e.message); btn.disabled = false; }
  });
}

// Leesbare stand van zaken bij de back-upknop in Beheer.
function renderBackupStatus() {
  const el = document.getElementById('backup-last');
  if (!el) return;
  const onbewaard = onbewaardeUpdates();
  const stand = state.lastBackupAt
    ? `Laatste back-up: ${fmtDate(state.lastBackupAt)}.`
    : 'Nog geen back-up gedownload.';
  el.textContent = onbewaard > 0
    ? `${stand} ${onbewaard === 1 ? '1 update zit' : `${onbewaard} updates zitten`} daar niet in.`
    : `${stand} Alles is veiliggesteld.`;
}

function renderWvGebiedCard() {
  const container = document.getElementById('wv-gebied-body');
  if (!container) return;
  // Nooit WV'er-namen in de gedeelde teamexport laten belanden — ook niet
  // verstopt in de broncode achter een dichtgeklapt <details>-blok. De kaart
  // zelf is in de export ook via CSS verborgen (zie .static-export
  // #wv-gebied-card), maar dit zorgt ervoor dat de namen sowieso nooit in de
  // HTML terechtkomen, ongeacht CSS.
  //
  // Deze regel is de enige echte grendel. De kaart stond op Beheer, een
  // tabblad dat in de export verborgen is, en leunde daar stilzwijgend op;
  // sinds hij op Gebieden staat — dat wél zichtbaar is — is dat weg. Haal
  // deze regel dus nooit weg omdat "de kaart toch verborgen is": het gaat om
  // namen van collega's in een bestand dat rondgaat.
  if (isStaticExport) { container.innerHTML = ''; return; }
  const { rijen, regios, openTotaal, openMetWv } = buildWvStats();
  if (rijen.length === 0) {
    container.innerHTML = '<p class="empty-note">Nog geen storingen gevonden voor de gevolgde WV\'ers.</p>';
    return;
  }

  // Het aandeel is het aandeel in het werk dat bij de gevolgde WV'ers ligt,
  // over alle regio's heen. Eerder werd dit per regio berekend; dat maakte het
  // werk van iemand die in twee regio's actief is onzichtbaar in de ene helft.
  const samenOpen = rijen.reduce((n, r) => n + r.nuOpen, 0);
  const rows = rijen.map(r => {
    const rij = {
      wvNaam: r.wvNaam,
      nuOpen: r.nuOpen,
      aandeel: samenOpen > 0 ? r.nuOpen / samenOpen : null,
      nieuwVenster: r.nieuwVenster,
      opgelostVenster: r.opgelostVenster,
      totaal: r.orders.size,
      doorlooptijd: r.doorlooptijden.length ? r.doorlooptijden.reduce((a, b) => a + b, 0) / r.doorlooptijden.length : null,
    };
    regios.forEach(regio => { rij['regio_' + regio] = r.perRegio[regio] || 0; });
    return rij;
  }).sort((a, b) => b.nuOpen - a.nuOpen || a.wvNaam.localeCompare(b.wvNaam));

  // Twee dingen die je als teamleider wilt weten: hoeveel van de werkvoorraad
  // ligt überhaupt bij deze mensen, en is het eerlijk verdeeld.
  const zonderWv = openTotaal - openMetWv;
  const dekking = `<li>Samen ${samenOpen} van de ${openTotaal} openstaande storingen op naam`
    + (zonderWv > 0 ? ` — ${zonderWv} ${zonderWv === 1 ? 'staat' : 'staan'} op iemand buiten deze groep of hebben geen naam.` : '.')
    + '</li>';

  const gesorteerd = rows.slice().sort((a, b) => b.nuOpen - a.nuOpen);
  const hoog = gesorteerd[0], laag = gesorteerd[gesorteerd.length - 1];
  let verdeling;
  if (rows.length < 2) {
    verdeling = `<li>Alleen ${esc(hoog.wvNaam)} heeft werk op naam — geen vergelijking mogelijk.</li>`;
  } else if (hoog.nuOpen === laag.nuOpen) {
    verdeling = `<li>Gelijk verdeeld: ${hoog.nuOpen} elk.</li>`;
  } else {
    const verschil = hoog.nuOpen - laag.nuOpen;
    const factor = laag.nuOpen > 0 ? hoog.nuOpen / laag.nuOpen : null;
    const scheef = factor === null || factor >= 1.5;
    verdeling = `<li><strong class="${scheef ? 'prognose-bad' : ''}">${esc(hoog.wvNaam)} ${hoog.nuOpen}</strong> tegenover ${esc(laag.wvNaam)} ${laag.nuOpen}`
      + ` — ${verschil} storing${verschil === 1 ? '' : 'en'} verschil${factor !== null ? `, ${factor.toFixed(1)}×` : ''}.`
      + (scheef ? ' Dat is scheef genoeg om te herverdelen.' : '')
      + '</li>';
  }

  container.innerHTML = `<ul class="wv-oordeel">${dekking}${verdeling}</ul>`;
  const tabel = document.createElement('div');
  container.appendChild(tabel);
  const kolommen = buildWvColumns(regios);
  // Na een regiowissel kan er op een kolom gesorteerd staan die er niet meer is.
  if (!kolommen.some(k => k.key === state.wvSortState.key)) state.wvSortState = { key: 'nuOpen', dir: -1 };
  const sorted = sortByState(rows, state.wvSortState);
  renderFullTable(tabel, sorted, kolommen, state.wvSortState);
}

/* ---------- Historie-helpers ---------- */

// De Instandhoudingsapp heeft twee losse overzichten die elk apart worden
// geplakt: de NUS-storingen en de klantaanvragen. Een plakactie ververst dus
// maar één van die twee lijsten.
// Wat je kunt plakken. "Saneringen" was hier een derde keuze; die is vervallen
// omdat de markering waarop dat overzicht leunde niet betrouwbaar is.
const LIJST_SOORTEN = ['nus', 'klantaanvraag'];
// Wat er in oude momentopnamen kan staan. 'sanering' houdt daarom zijn eigen
// plek bij het samenvoegen: zonder dat zou zo'n oude plakactie op naam van
// 'nus' komen te staan en door de NUS-plakactie van diezelfde dag worden
// overschreven — dan verdwenen er met terugwerkende kracht storingen uit de
// historie.
const LIJST_SOORTEN_OPGESLAGEN = ['nus', 'sanering', 'klantaanvraag'];
const LIJST_LABELS = {
  nus: 'NUS-storingen',
  sanering: 'Saneringen',
  klantaanvraag: 'Klantaanvragen',
};

// Voor plakacties van vóór deze indeling (en als vangnet) wordt de soort uit
// de inhoud afgeleid. Bewust streng: alleen als ALLES in de lijst een
// klantaanvraag is, is het dat overzicht. Een gemengde lijst geldt als de
// NUS-lijst — dat is het oude gedrag, en dat mag niet stilletjes
// veranderen voor al opgeslagen data.
function afleidenLijstSoort(storingen) {
  if (!storingen || storingen.length === 0) return 'nus';
  if (storingen.every(isKlantaanvraag)) return 'klantaanvraag';
  return 'nus';
}
function lijstSoortVan(sn) {
  return LIJST_SOORTEN_OPGESLAGEN.includes(sn.lijst) ? sn.lijst : afleidenLijstSoort(sn.storingen);
}

// Eén beeld per kalenderdag, chronologisch, samengesteld uit de drie lijsten.
//
// Twee dingen komen hier samen:
//  - Op één dag staan meerdere plakacties van DEZELFDE lijst (eerst de
//    gebieds-weergave, daarna de status-weergave). Dat zijn twee blikken op
//    hetzelfde moment, geen twee momenten: de laatste van die dag wint.
//  - De drie lijsten zijn losse overzichten. Een plakactie ververst alleen de
//    lijst waar hij bij hoort; de andere twee blijven staan zoals ze het
//    laatst geplakt waren. Zonder dat zou het plakken van de klantaanvragen
//    de hele NUS-werkvoorraad op nul zetten — die storingen staan immers niet
//    in dat overzicht, en "verdwenen uit de lijst" betekent normaal "opgelost".
function chronoSnapshots(snapshots) {
  const bron = snapshots || state.snapshots;
  const eigenState = !snapshots;
  const sleutel = bron.length + '|' + (bron.length ? bron[bron.length - 1].savedAt : '');
  if (eigenState && chronoCacheSleutel === sleutel) return chronoCache;

  const list = bron.slice().sort((a, b) => a.week.localeCompare(b.week) || a.savedAt.localeCompare(b.savedAt));
  const laatstePerLijst = {}; // soort -> de meest recente plakactie van dat overzicht
  const dagen = [];
  let i = 0;
  while (i < list.length) {
    const dag = list[i].week;
    let laatsteSavedAt = list[i].savedAt;
    while (i < list.length && list[i].week === dag) {
      laatstePerLijst[lijstSoortVan(list[i])] = list[i];
      laatsteSavedAt = list[i].savedAt;
      i++;
    }
    // Nieuwste plakactie eerst, zodat bij een ordernummer dat in twee lijsten
    // opduikt de meest recente informatie wint.
    //
    // Carry-forward geldt alleen voor lijsten die je nog kúnt verversen. De
    // vervallen saneringenlijst telt daarom alleen mee op de dag dat 'ie
    // geplakt is: hij is nooit meer bij te werken, dus zou hij anders tot in
    // de eeuwigheid in de werkvoorraad blijven staan zonder dat er ooit iets
    // uit kan gaan. Op zijn eigen dag blijft hij gewoon staan, dus de historie
    // van toen verandert niet.
    const bronnen = LIJST_SOORTEN_OPGESLAGEN
      .map(soort => {
        const sn = laatstePerLijst[soort];
        if (!sn) return null;
        return (LIJST_SOORTEN.includes(soort) || sn.week === dag) ? sn : null;
      })
      .filter(Boolean)
      .sort((a, b) => b.savedAt.localeCompare(a.savedAt));
    const gezien = new Set();
    const storingen = [];
    bronnen.forEach(sn => sn.storingen.forEach(st => {
      if (gezien.has(st.order)) return;
      gezien.add(st.order);
      storingen.push(st);
    }));
    dagen.push({ week: dag, savedAt: laatsteSavedAt, storingen });
  }

  if (eigenState) { chronoCache = dagen; chronoCacheSleutel = sleutel; }
  return dagen;
}
// chronoSnapshots wordt tientallen keren per hertekening aangeroepen; het
// samenvoegen hoeft maar één keer per verandering van de opgeslagen data.
let chronoCache = null;
let chronoCacheSleutel = null;

// Wanneer is elk overzicht voor het laatst geplakt? Met twee lijsten die
// onafhankelijk worden ververst is dat geen detail: een klantaanvraag die
// allang weg is blijft in beeld tot dat overzicht opnieuw wordt geplakt.
// De laatst verwerkte plakactie, met een knop om 'm terug te draaien.
//
// Dit bestaat omdat een verkeerd plaksel tot nu toe definitief was. Plak je
// per ongeluk een halve lijst, dan wordt alles wat ontbreekt als opgelost
// geboekt — en dat zit meteen in de doorlooptijden, de boxplot en de
// lichtingen. De waarschuwing bij het verwerken vangt het grove geval af,
// maar die klik je weg of je merkt het pas een uur later. Dan moest je een
// back-up terugzetten, áls je die had.
//
// Alleen de laatste, en alleen tot de volgende plakactie: dit is een
// terugknop voor een verse vergissing, geen beheer van de historie. Wie verder
// terug wil, zet een back-up terug via Beheer.
function renderLaatstePlakactie() {
  const el = document.getElementById('laatste-plakactie');
  if (!el) return;
  const laatste = state.snapshots.slice().sort((a, b) => a.savedAt.localeCompare(b.savedAt)).pop();
  if (!laatste) { el.innerHTML = ''; return; }
  el.innerHTML = `Laatst verwerkt: <strong>${laatste.storingen.length}</strong> regels als ${esc(LIJST_LABELS[lijstSoortVan(laatste)])} op ${esc(fmtDag(laatste.week, true))}, opgeslagen ${esc(fmtDate(laatste.savedAt))}. `
    + `<button type="button" class="btn-link" id="plakactie-terug">Deze plakactie ongedaan maken</button>`;
  document.getElementById('plakactie-terug').addEventListener('click', async () => {
    const door = confirm(`De laatste plakactie terugdraaien?\n\n${laatste.storingen.length} regels als ${LIJST_LABELS[lijstSoortVan(laatste)]} op ${laatste.week}.\n\nDe stand van daarvóór komt terug. Dit kan niet nog een keer: alleen de laatste plakactie is terug te draaien.`);
    if (!door) return;
    const snaps = (await loadSnapshots()).filter(sn => sn.savedAt !== laatste.savedAt);
    await saveSnapshots(snaps);
    state.snapshots = snaps;
    // tekenAllesNaLaden en niet renderDashboardFromState: na het terugdraaien
    // van de eerste plakactie is er niets meer, en dan hoort het lege scherm
    // terug te komen in plaats van de laatste stand te blijven staan.
    tekenAllesNaLaden();
    const statusEl = document.getElementById('process-status');
    if (statusEl) statusEl.textContent = 'Plakactie teruggedraaid.';
  });
}

function lijstBijgewerkt() {
  const per = {};
  state.snapshots.slice()
    .sort((a, b) => a.week.localeCompare(b.week) || a.savedAt.localeCompare(b.savedAt))
    .forEach(sn => { per[lijstSoortVan(sn)] = sn; });
  return per;
}

const DAG_MS = 86400000;
function dagenTussen(vanIso, totIso) {
  return Math.round((new Date(totIso) - new Date(vanIso)) / DAG_MS);
}
// Werkdagen tussen twee data: maandag t/m vrijdag die ná `van` liggen en
// uiterlijk op `tot`. Vrijdag -> maandag is dus 1, niet 3.
//
// Waarom dit nodig is: de duur per processtap meet hoe snel dit team werkt, en
// in het weekend werkt er niemand. Met kalenderdagen meet een stap die één
// werkdag duurt als 3 zodra 'ie toevallig in het weekend valt — en juist de
// korte stappen ("Nieuw", "Onderzoek controleren", norm 1 dag) worden daar het
// hardst door geraakt. Ongeveer een vijfde van alle overgangen valt in een
// weekend, dus dat is geen ruis maar een structurele vertekening.
//
// De duur van het héle traject blijft wél in kalenderdagen: daar gaat het om
// hoe lang een klant in het donker staat, en die merkt het weekend gewoon.
function werkdagenTussen(vanIso, totIso) {
  const van = new Date(vanIso).getTime();
  const tot = new Date(totIso).getTime();
  if (!(tot > van)) return 0;
  let n = 0;
  for (let t = van + DAG_MS; t <= tot; t += DAG_MS) {
    const dag = new Date(t).getUTCDay();
    if (dag !== 0 && dag !== 6) n++;
  }
  return n;
}

// Een meetgat: tussen twee opeenvolgende meetdagen is meer dan één werkdag
// verstreken, dus er is minstens één werkdag niet geplakt. Een weekend is
// hierdoor vanzelf géén gat — precies goed, want daar is ook niets gebeurd.
const MEETGAT_WERKDAGEN = 1;
function isMeetGat(vanIso, totIso) {
  return werkdagenTussen(vanIso, totIso) > MEETGAT_WERKDAGEN;
}

// Een kalenderdag opschuiven, terug als YYYY-MM-DD. Via UTC-millisecondes en
// niet via setDate, zodat een zomertijdovergang er geen dag naast gaat zitten.
function dagPlus(iso, dagen) {
  return new Date(new Date(iso).getTime() + dagen * DAG_MS).toISOString().slice(0, 10);
}

/* ---------- Prognose: benodigd tempo ---------- */

// Instroom/uitstroom per week-overgang, over de laatste TEMPO_WEEKS overgangen.
// Bewust een kort venster: het tempo van een half jaar geleden zegt weinig over
// wat je nu moet halen, en een lang gemiddelde verbergt juist de omslag die je
// wilt zien. Alles loopt via dezelfde zichtbaarheidsfilters als de rest van het
// dashboard, zodat de aantallen aansluiten bij wat je in de tabellen ziet.
const TEMPO_VENSTER_DAGEN = 56; // 8 weken

function buildTempoStats() {
  const snaps = chronoSnapshots();
  const visibleOf = (list) => filterByActive(typeFiltered(list));
  if (snaps.length < 2) return null;

  // Elke overgang draagt zijn éigen lengte in dagen mee. Het dashboard wordt
  // dagelijks bijgewerkt, dus twee opeenvolgende updates liggen meestal één dag
  // uit elkaar — maar na een weekend of vakantie ineens drie of tien. Zou je
  // simpelweg over overgangen middelen, dan telt een gat van tien dagen even
  // zwaar als een gat van één en klopt het tempo niet meer.
  // Instroom wordt gesplitst in twee soorten, want ze zeggen iets heel anders.
  // "Nieuw" is een ordernummer dat nog nooit in een meetdag stond: echt werk
  // dat binnenkomt. "Teruggekeerd" stond er eerder al, was even weg en is er
  // weer — meestal geen nieuwe storing maar een meetartefact: een lijst die
  // onvolledig geplakt is, of een storing die één dag uit de bron viel. Zo'n
  // geval telt twee keer fout: de dag dat 'ie verdween als opgelost, en de dag
  // dat 'ie terugkwam als instroom. Het benodigd tempo leunt op de instroom,
  // dus dat getal loopt daarmee op zonder dat er meer werk is.
  const ooitGezien = new Set(visibleOf(snaps[0].storingen).map(s => s.order));
  const transitions = [];
  for (let i = 1; i < snaps.length; i++) {
    const prevOrders = new Set(visibleOf(snaps[i - 1].storingen).map(s => s.order));
    const curOrders = new Set(visibleOf(snaps[i].storingen).map(s => s.order));
    let instroom = 0, instroomNieuw = 0, instroomTerug = 0, opgelost = 0;
    curOrders.forEach(o => {
      if (prevOrders.has(o)) return;
      instroom++;
      if (ooitGezien.has(o)) instroomTerug++; else instroomNieuw++;
    });
    prevOrders.forEach(o => { if (!curOrders.has(o)) opgelost++; });
    curOrders.forEach(o => ooitGezien.add(o));
    const dagen = Math.max(1, Math.round((new Date(snaps[i].week) - new Date(snaps[i - 1].week)) / 86400000));
    transitions.push({ week: snaps[i].week, vorigeWeek: snaps[i - 1].week, instroom, instroomNieuw, instroomTerug, opgelost, dagen, open: curOrders.size });
  }

  const laatste = new Date(snaps[snaps.length - 1].week);
  const recent = transitions.filter(tr => (laatste - new Date(tr.week)) / 86400000 <= TEMPO_VENSTER_DAGEN);
  if (recent.length === 0) return null;

  const totaalDagen = recent.reduce((sum, tr) => sum + tr.dagen, 0);
  const totaalIn = recent.reduce((sum, tr) => sum + tr.instroom, 0);
  const totaalInNieuw = recent.reduce((sum, tr) => sum + tr.instroomNieuw, 0);
  const totaalInTerug = recent.reduce((sum, tr) => sum + tr.instroomTerug, 0);
  const totaalUit = recent.reduce((sum, tr) => sum + tr.opgelost, 0);
  if (totaalDagen === 0) return null;

  // Alles wordt uitgedrukt per week, ongeacht hoe vaak je bijwerkt: dat is de
  // eenheid waarin je plant, en 'm loskoppelen van de bijwerkfrequentie zorgt
  // dat de getallen niet veranderen als je een paar dagen overslaat.
  const perWeek = (totaal) => (totaal / totaalDagen) * 7;
  const avgIn = perWeek(totaalIn);
  const avgUit = perWeek(totaalUit);
  const open = visibleOf(snaps[snaps.length - 1].storingen).length;

  // Voor de tabel bundelen we tot blokken van 7 dagen terug vanaf de laatste
  // update — bij dagelijks bijwerken zouden losse overgangen anders 56 regels
  // opleveren waar je niets uit afleest.
  const buckets = [];
  for (let b = 0; b < Math.ceil(totaalDagen / 7) && b < 8; b++) {
    const tot = new Date(laatste.getTime() - b * 7 * 86400000);
    const van = new Date(laatste.getTime() - (b + 1) * 7 * 86400000);
    const inBucket = recent.filter(tr => {
      const d = new Date(tr.week);
      return d > van && d <= tot;
    });
    if (inBucket.length === 0) continue;
    buckets.push({
      van: van.toISOString().slice(0, 10),
      tot: tot.toISOString().slice(0, 10),
      instroom: inBucket.reduce((s, tr) => s + tr.instroom, 0),
      opgelost: inBucket.reduce((s, tr) => s + tr.opgelost, 0),
      open: inBucket[inBucket.length - 1].open,
    });
  }
  buckets.reverse();

  // Beginstand van het venster: daarmee is na te rekenen of instroom en
  // uitstroom kloppen met hoe de voorraad werkelijk is bewogen.
  const eersteInVenster = snaps.find(sn => (laatste - new Date(sn.week)) / 86400000 <= TEMPO_VENSTER_DAGEN
    && sn.week <= recent[0].vorigeWeek);
  const beginOpen = eersteInVenster ? visibleOf(eersteInVenster.storingen).length : null;

  return {
    buckets, avgIn, avgUit, open, netto: avgIn - avgUit, dagen: totaalDagen, updates: recent.length,
    avgInNieuw: perWeek(totaalInNieuw),
    avgInTerug: perWeek(totaalInTerug),
    totaalIn, totaalInNieuw, totaalInTerug, totaalUit,
    beginOpen, vanaf: recent[0].vorigeWeek, tot: snaps[snaps.length - 1].week,
  };
}

// Aandeel "mast geen spanning" in de huidige werkvoorraad — gebruikt om de
// benodigde capaciteit ruwweg over Meetdienst en MIO te verdelen.
function mioAandeelVanOpen() {
  const snaps = chronoSnapshots();
  if (snaps.length === 0) return null;
  const open = filterByActive(typeFiltered(snaps[snaps.length - 1].storingen));
  if (open.length === 0) return null;
  return open.filter(isMastGeenSpanning).length / open.length;
}

function renderTempoCard() {
  const container = document.getElementById('tempo-body');
  if (!container) return;
  const t = buildTempoStats();
  if (!t) {
    container.innerHTML = '<p class="empty-note">Verwerk minstens twee updates op verschillende dagen om instroom en oplostempo te kunnen vergelijken.</p>';
    return;
  }

  // Het netto-getal is de kern: positief = de voorraad groeit, en dan is
  // "hoeveel extra per week" een concreter stuurgetal dan een percentage.
  const groeit = t.netto > 0.05;
  const krimpt = t.netto < -0.05;
  const tekort = Math.abs(t.netto);

  // Beide getallen in deze kaart heten "per week", maar ze worden tegen iets
  // anders afgezet: dit oordeel vergelijkt de instroom met wat je FEITELIJK
  // afsluit, het capaciteitsblok hieronder met wat je als capaciteit hebt
  // INGEVULD. Staan die twee ver uit elkaar, dan lijken de tekorten elkaar
  // tegen te spreken terwijl ze allebei kloppen. Daarom staan de twee
  // grootheden er nu bij in plaats van alleen het verschil.
  const gemetenBasis = `Er komen <strong>${t.avgIn.toFixed(1)}</strong> storingen per week bij en je sluit er <strong>${t.avgUit.toFixed(1)}</strong> af`;
  let oordeel;
  if (groeit) {
    const over8 = Math.round(t.open + t.netto * 8);
    oordeel = `<p class="prognose-headline">${gemetenBasis}: je loopt <strong class="prognose-bad">${tekort.toFixed(1)} per week achter</strong>. Blijft dit zo, dan staan er over 8 weken ongeveer <strong>${over8}</strong> open in plaats van ${t.open}.</p>`;
  } else if (krimpt) {
    const wekenLeeg = t.open / tekort;
    // Afronden op hele weken maakt van "nog een halve week" een "0 weken", en
    // dat leest als een storing in het dashboard in plaats van als goed
    // nieuws. Onder de anderhalve week dus in woorden.
    const extra = wekenLeeg > 52 ? ''
      : wekenLeeg < 1.5 ? ' Bij dit tempo is de huidige voorraad binnen een week of twee weggewerkt.'
      : ` Bij dit tempo is de huidige voorraad over ongeveer ${Math.round(wekenLeeg)} weken weggewerkt.`;
    oordeel = `<p class="prognose-headline">${gemetenBasis}: je werkt de voorraad in met <strong class="prognose-good">${tekort.toFixed(1)} per week</strong>.${extra}</p>`;
  } else {
    oordeel = `<p class="prognose-headline">${gemetenBasis}: dat is <strong>in evenwicht</strong> — de voorraad blijft rond de ${t.open} storingen hangen.</p>`;
  }

  const rows = t.buckets.map(b => {
    const netto = b.instroom - b.opgelost;
    const nettoCls = netto > 0 ? 'prognose-bad' : netto < 0 ? 'prognose-good' : '';
    return `<tr><td>${esc(b.van)} t/m ${esc(b.tot)}</td><td class="num">${b.instroom}</td><td class="num">${b.opgelost}</td><td class="num ${nettoCls}">${netto > 0 ? '+' : ''}${netto}</td><td class="num">${b.open}</td></tr>`;
  }).join('');

  // Benodigd tempo is pas een oordeel als je weet wat er beschikbaar is.
  // Zonder ingevulde capaciteit blijft dit blok weg, zodat de kaart precies
  // doet wat 'ie eerst deed.
  const cap = state.capaciteit || LEGE_CAPACITEIT;
  const capTotaal = (cap.meetdienst || 0) + (cap.mio || 0);
  let capBlok = '';
  if (capTotaal > 0) {
    const benodigd = t.avgIn;
    const gat = capTotaal - benodigd;
    const haalbaar = gat >= 0;
    const mioAandeel = mioAandeelVanOpen();
    const mioNodig = mioAandeel === null ? null : benodigd * mioAandeel;
    const meetNodig = mioNodig === null ? null : benodigd - mioNodig;
    // Verschilt de ingevulde capaciteit wezenlijk van wat er feitelijk wordt
    // afgesloten, dan is dát de eerste vraag — niet het tekort. Eén van beide
    // getallen klopt dan namelijk niet, en zolang dat zo is zijn de twee
    // tekorten in deze kaart niet met elkaar te rijmen.
    const verschilMetGemeten = t.avgUit - capTotaal;
    const noemenswaardig = Math.abs(verschilMetGemeten) >= 1 && Math.abs(verschilMetGemeten) >= capTotaal * 0.1;
    capBlok = `
      <p class="prognose-headline">Op papier: <strong>${capTotaal}</strong> per week beschikbaar tegenover <strong>${benodigd.toFixed(1)}</strong> nodig — `
      + `<strong class="${haalbaar ? 'prognose-good' : 'prognose-bad'}">${haalbaar ? `${gat.toFixed(1)} over` : `${Math.abs(gat).toFixed(1)} te kort`}</strong>`
      + `${haalbaar ? ' om de voorraad vlak te houden.' : ' om de voorraad vlak te houden.'}</p>`
      + (noemenswaardig ? `<p class="warning-box">De twee tekorten hierboven gaan over verschillende dingen, en dat verklaart waarom ze niet gelijk zijn. `
        + `Het eerste zet de instroom af tegen wat je <strong>feitelijk afsluit</strong> (${t.avgUit.toFixed(1)} per week), het tweede tegen de capaciteit die je hebt <strong>ingevuld</strong> (${capTotaal} per week). `
        + `Je sluit er dus ${Math.abs(verschilMetGemeten).toFixed(1)} per week ${verschilMetGemeten > 0 ? 'méér' : 'mínder'} af dan je capaciteit zegt. `
        + `${verschilMetGemeten > 0 ? 'Of de ingevulde capaciteit is te laag, of er wordt structureel meer gedaan dan waar het team op staat.' : 'Of de ingevulde capaciteit is te hoog, of er blijft capaciteit onbenut.'} `
        + `Zolang dat verschil er is, is <strong>${tekort.toFixed(1)} per week</strong> het getal dat je werkelijk ziet gebeuren. `
        + `<button type="button" class="btn-link" data-goto-instelling="capaciteit-card" data-goto-veld="cap-meetdienst">Capaciteit bijstellen</button></p>` : '')
      + (mioNodig !== null && cap.mio > 0 ? `<p class="muted small">Naar de huidige verhouding (${Math.round(mioAandeel * 100)}% mast geen spanning) `
        + `zou dat ruwweg ${meetNodig.toFixed(1)} Meetdienst en ${mioNodig.toFixed(1)} MIO per week zijn, tegenover ${cap.meetdienst} en ${cap.mio} beschikbaar. `
        + `Niet elke mast kan zonder Meetdienst, dus dit is een bovengrens voor MIO.</p>` : '');
  }

  container.innerHTML = `
    ${oordeel}
    ${capBlok}
    <div class="tempo-grid">
      <div class="tempo-stat"><div class="label">Gem. instroom</div><div class="value">${t.avgIn.toFixed(1)}</div><div class="muted small">per week — ${t.avgInNieuw.toFixed(1)} nieuw, ${t.avgInTerug.toFixed(1)} terug</div></div>
      <div class="tempo-stat"><div class="label">Gem. opgelost</div><div class="value">${t.avgUit.toFixed(1)}</div><div class="muted small">per week</div></div>
      <div class="tempo-stat"><div class="label">Benodigd tempo</div><div class="value">${Math.ceil(t.avgIn)}</div><div class="muted small">per week om vlak te blijven</div></div>
      <div class="tempo-stat"><div class="label">Nu open</div><div class="value">${t.open}</div><div class="muted small">storingen</div></div>
    </div>
    <div class="table-scroll">
      <table>
        <thead><tr><th>Periode</th><th class="num">Nieuw</th><th class="num">Opgelost</th><th class="num">Netto</th><th class="num">Open aan eind</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    </div>
    ${tempoBetrouwbaarheidHtml(t)}`;
}

// Het benodigd tempo is niet meer dan de gemeten instroom: sluit je er net zo
// veel af als er binnenkomen, dan blijft de voorraad vlak. Dat is geen
// voorspelling, en het zegt ook niets over de achterstand die er al ligt.
// Daarom staat hieronder wat het getal waard is in plaats van alleen het getal:
// waar het op gebaseerd is, hoeveel ervan terugkeerders zijn, en of instroom
// min uitstroom klopt met hoe de voorraad werkelijk bewoog. Klopt dat laatste
// niet, dan mist er een meetdag of is er een lijst onvolledig geplakt — en dan
// is het tempo ook niet te vertrouwen.
const TEMPO_TERUG_AANDEEL = 0.1;

function tempoBetrouwbaarheidHtml(t) {
  const regels = [`Gebaseerd op ${t.dagen} dag${t.dagen === 1 ? '' : 'en'} historie (${t.vanaf} t/m ${t.tot}), omgerekend naar een weektempo zodat de getallen niet verspringen als je een dag overslaat. "Benodigd tempo" is de gemeten instroom: precies genoeg om de voorraad vlak te houden — de achterstand die er al ligt zit er niet in.`];

  if (t.totaalIn > 0 && t.totaalInTerug / t.totaalIn >= TEMPO_TERUG_AANDEEL) {
    const pct = Math.round((t.totaalInTerug / t.totaalIn) * 100);
    regels.push(`<strong class="prognose-bad">Let op:</strong> ${pct}% van de instroom (${t.totaalInTerug} van de ${t.totaalIn}) bestaat uit ordernummers die er eerder al stonden, even weg waren en weer terugkwamen. Dat is meestal geen nieuw werk maar een onvolledig geplakte lijst of een storing die een dag uit de bron viel. Het benodigd tempo is daardoor hoger dan het werkelijke aanbod; kijk naar de ${t.avgInNieuw.toFixed(1)} echt nieuwe per week als ondergrens.`);
  }

  if (t.beginOpen != null) {
    const verwacht = t.beginOpen + t.totaalIn - t.totaalUit;
    const afwijking = t.open - verwacht;
    regels.push(Math.abs(afwijking) <= 0.5
      ? `Narekening: ${t.beginOpen} open bij aanvang + ${t.totaalIn} erbij − ${t.totaalUit} eraf = ${t.open} nu. Dat klopt, dus er ontbreken geen meetdagen in dit venster.`
      : `<strong class="prognose-bad">Narekening klopt niet:</strong> ${t.beginOpen} + ${t.totaalIn} − ${t.totaalUit} = ${verwacht}, terwijl er ${t.open} open staan (${afwijking > 0 ? '+' : ''}${afwijking}). Er is iets veranderd aan het type-filter of aan de opgeslagen weken; behandel het tempo met een slag om de arm.`);
  }
  return `<p class="muted small">${regels.join(' ')}</p>`;
}

/* ---------- Prognose: instroom per maand ---------- */

// Het benodigd tempo kijkt 8 weken terug en behandelt die weken als één klomp.
// Dat verbergt precies wat je voor de planning wilt weten: of het aanbod door
// het jaar heen schommelt. Bij openbare verlichting is dat aannemelijk — een
// kapotte lantaarn valt pas op als het donker is — maar aannemelijk is niet
// gemeten. Deze kaart zet het per kalendermaand naast elkaar, zodat het uit je
// eigen data blijkt in plaats van uit een verwachting.
//
// Een maand telt alleen mee als er genoeg dagen van gemeten zijn; anders zou
// een maand waarin je twee keer hebt geplakt naast een volledig gemeten maand
// komen te staan alsof ze even zwaar wegen.
const MAAND_MIN_DEKKING = 0.5;
function dagenInMaand(sleutel) {
  const [jaar, maand] = sleutel.split('-').map(Number);
  return new Date(jaar, maand, 0).getDate();
}

function buildMaandTempo() {
  const snaps = chronoSnapshots();
  if (snaps.length < 2) return null;
  const visibleOf = (list) => filterByActive(typeFiltered(list));

  const ooitGezien = new Set(visibleOf(snaps[0].storingen).map(s => s.order));
  const perMaand = new Map();
  const ensure = (sleutel) => {
    if (!perMaand.has(sleutel)) {
      perMaand.set(sleutel, { sleutel, in: 0, nieuw: 0, terug: 0, uit: 0, dagen: 0, eind: null, laatsteDag: null });
    }
    return perMaand.get(sleutel);
  };

  for (let i = 1; i < snaps.length; i++) {
    const prev = new Set(visibleOf(snaps[i - 1].storingen).map(s => s.order));
    const cur = new Set(visibleOf(snaps[i].storingen).map(s => s.order));
    // Een overgang die over een maandgrens loopt wordt volledig toegerekend aan
    // de maand waarin 'ie eindigt. Bij dagelijks bijwerken scheelt dat niets;
    // bij een gat van twee weken over de jaarwisseling wel, en dat staat in de
    // dekking van die maand terug te zien.
    const m = ensure(snaps[i].week.slice(0, 7));
    cur.forEach(o => {
      if (prev.has(o)) return;
      m.in++;
      if (ooitGezien.has(o)) m.terug++; else m.nieuw++;
    });
    prev.forEach(o => { if (!cur.has(o)) m.uit++; });
    cur.forEach(o => ooitGezien.add(o));
    m.dagen += Math.max(1, dagenTussen(snaps[i - 1].week, snaps[i].week));
    m.eind = cur.size;
    m.laatsteDag = snaps[i].week;
  }

  const rijen = Array.from(perMaand.values())
    .map(m => {
      const totaal = dagenInMaand(m.sleutel);
      const dekking = Math.min(1, m.dagen / totaal);
      return Object.assign({}, m, {
        label: maandLabel(m.sleutel),
        dekking,
        volledig: dekking >= MAAND_MIN_DEKKING,
        inPerWeek: (m.in / m.dagen) * 7,
        nieuwPerWeek: (m.nieuw / m.dagen) * 7,
        uitPerWeek: (m.uit / m.dagen) * 7,
      });
    })
    .sort((a, b) => a.sleutel.localeCompare(b.sleutel));

  const bruikbaar = rijen.filter(r => r.volledig);
  return { rijen, bruikbaar };
}

function renderMaandTempoCard() {
  const container = document.getElementById('maand-tempo-body');
  if (!container) return;
  const data = buildMaandTempo();
  if (!data || data.rijen.length === 0) {
    container.innerHTML = '<p class="empty-note">Nog te weinig meetdagen om maanden met elkaar te kunnen vergelijken.</p>';
    return;
  }
  const { rijen, bruikbaar } = data;

  // Zonder minstens twee voldoende gemeten maanden valt er niets te
  // vergelijken. Dat met zoveel woorden zeggen is hier het eerlijke antwoord —
  // een verschil tussen twee halve maanden zou nergens op slaan.
  let kop;
  if (bruikbaar.length < 2) {
    kop = `<p class="prognose-headline">Er ${bruikbaar.length === 1 ? 'is pas één maand' : 'zijn nog geen maanden'} volledig genoeg gemeten, dus over verschillen per maand valt nog niets te zeggen. Daar zijn minstens twee maanden voor nodig; de tabel groeit vanzelf mee.</p>`;
  } else {
    const opInstroom = bruikbaar.slice().sort((a, b) => b.inPerWeek - a.inPerWeek);
    const hoogste = opInstroom[0];
    const laagste = opInstroom[opInstroom.length - 1];
    const verhouding = laagste.inPerWeek > 0 ? hoogste.inPerWeek / laagste.inPerWeek : null;
    kop = `<p class="prognose-headline">Over ${bruikbaar.length} voldoende gemeten maanden loopt de instroom van `
      + `<strong>${laagste.inPerWeek.toFixed(1)}</strong> per week (${esc(laagste.label)}) tot `
      + `<strong>${hoogste.inPerWeek.toFixed(1)}</strong> per week (${esc(hoogste.label)})`
      + (verhouding && verhouding >= 1.25 ? ` — een factor ${verhouding.toFixed(1)}. Eén jaargemiddelde dekt die spreiding dus niet.` : '. Dat ligt dicht genoeg bij elkaar om met één gemiddelde te werken.')
      + `</p>`;
  }

  const maxIn = Math.max(1, ...rijen.map(r => r.inPerWeek));
  const body = rijen.map(r => {
    const netto = r.inPerWeek - r.uitPerWeek;
    const balk = Math.round((r.inPerWeek / maxIn) * 100);
    return `<tr class="${r.volledig ? '' : 'maand-partieel'}">
      <td>${esc(r.label)}${r.volledig ? '' : ' <span class="muted small">deels gemeten</span>'}</td>
      <td class="num">${Math.round(r.dekking * 100)}%</td>
      <td class="num"><strong>${r.inPerWeek.toFixed(1)}</strong></td>
      <td class="num muted">${r.nieuwPerWeek.toFixed(1)}</td>
      <td class="num">${r.uitPerWeek.toFixed(1)}</td>
      <td class="num ${netto > 0 ? 'prognose-bad' : netto < 0 ? 'prognose-good' : ''}">${netto > 0 ? '+' : ''}${netto.toFixed(1)}</td>
      <td><div class="doorstroom-balk"><span style="width:${balk}%"></span></div></td>
      <td class="num">${r.eind == null ? '—' : r.eind}</td>
    </tr>`;
  }).join('');

  container.innerHTML = `${kop}
    <div class="table-scroll">
      <table>
        <thead><tr>
          <th>Maand</th><th class="num">Gemeten</th><th class="num">Instroom p/w</th>
          <th class="num">waarvan nieuw</th><th class="num">Opgelost p/w</th><th class="num">Netto p/w</th>
          <th>Instroom</th><th class="num">Open aan eind</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
    <p class="muted small">Alles per week, zodat maanden van verschillende lengte en met verschillende meetdekking vergelijkbaar blijven. "Gemeten" is het deel van de maand waarover meetdagen beschikbaar zijn; onder de ${Math.round(MAAND_MIN_DEKKING * 100)}% telt een maand niet mee in de vergelijking hierboven, want dan zegt het gemiddelde te weinig. "waarvan nieuw" laat ordernummers weg die eerder al eens in de lijst stonden.</p>`;
}

/* ---------- De werklijst: alles wat om actie vraagt, op één plek ---------- */

// Het dashboard had vier lijsten die allemaal "hier moet iets gebeuren" zeiden,
// verspreid over twee tabbladen: Vraagt om actie, Te lang onderweg, Blijft
// liggen en Meerdere orders op één adres. Vier keer dezelfde storing kunnen
// tegenkomen zonder te weten welke het dringendst is, en zelf de volgorde
// moeten bepalen — dat is een bibliotheek, geen hulpmiddel.
//
// Hier wordt het één lijst: één regel per storing, met ALLE redenen waarom
// 'ie er staat als label ernaast, gesorteerd op de zwaarste reden. Je werkt de
// lijst van boven naar beneden af en je bent klaar.
//
// De redenen zelf zijn niet nieuw — ze komen uit precies dezelfde functies als
// voorheen, zodat de getallen overal gelijk blijven. Alleen de presentatie
// verandert: van vier lijsten naar één.
const WERK_REDENEN = [
  // prio: lager is dringender. De volgorde is een oordeel, geen toeval:
  // eerst wat een harde datum overschrijdt, dan wat het proces schaadt, dan
  // wat alleen handig is om mee te nemen.
  { key: 'dubbeleMelding', prio: 0, label: 'Mogelijk dubbele melding', klasse: 'critical',
    uitleg: 'twee orders op hetzelfde adres én dezelfde asset' },
  { key: 'unknown', prio: 1, label: 'Verlopen, geen uitvoeringsdatum', klasse: 'critical',
    uitleg: 'de termijn is voorbij en er is niets ingepland' },
  { key: 'verlopenDatum', prio: 2, label: 'Uitvoeringsdatum verstreken', klasse: 'serious',
    uitleg: 'de geplande datum is zelf ook voorbij' },
  { key: 'bijnaVerlopen', prio: 3, label: 'Bijna verlopen', klasse: 'warning',
    uitleg: 'de termijn loopt bijna af' },
  { key: 'teLangTraject', prio: 4, label: 'Te lang onderweg', klasse: 'warning',
    uitleg: 'langer dan de trajectnorm open' },
  { key: 'voorbijgestreefd', prio: 5, label: 'Wordt ingehaald', klasse: 'warning',
    uitleg: 'jongere storingen zijn al afgesloten terwijl deze bleef staan' },
  { key: 'teLangStatus', prio: 6, label: 'Te lang in deze status', klasse: 'warning',
    uitleg: 'langer in de huidige stap dan de norm' },
  { key: 'zelfdeAdres', prio: 7, label: 'Zelfde adres', klasse: 'info',
    uitleg: 'er staat nog een order op dit adres — in één rit mee te nemen' },
];
const WERK_REDEN_BIJ_KEY = Object.fromEntries(WERK_REDENEN.map(r => [r.key, r]));

// Alles bij elkaar harken. Per storing één regel met de verzamelde redenen.
// Geblokkeerde en gemarkeerde storingen vallen af volgens dezelfde regels als
// in de losse lijsten, en worden geteld zodat de kaart kan vertellen waarom
// 'ie korter is dan je verwacht.
function buildWerklijst() {
  const snaps = chronoSnapshots();
  const leeg = { gemeten: false, rijen: [], tellingen: {}, geblokkeerd: 0, opvolgingVerborgen: 0 };
  if (snaps.length === 0) return leeg;
  const laatste = snaps[snaps.length - 1];
  const zichtbaar = filterByActive(typeFiltered(laatste.storingen));
  const filters = statTileFilters();
  const eerstGezien = firstSeenWeekMap();

  // Per order de redenen verzamelen. De bronnen leveren allemaal al een
  // gefilterde selectie; hier wordt alleen samengevoegd.
  const perOrder = new Map();
  const zorg = (s) => {
    let r = perOrder.get(s.order);
    if (!r) {
      r = {
        order: s.order, storing: s,
        plaats: s.city || 'Onbekend',
        adres: [s.street, s.postcode].filter(Boolean).join(', '),
        gebiedscode: s.gebiedscode || '—',
        ovStatus: s.ovStatus || '—',
        eerstGezien: eerstGezien[s.order] || null,
        leeftijd: eerstGezien[s.order] ? Math.max(0, dagenTussen(eerstGezien[s.order], laatste.week)) : null,
        daysLeft: typeof s.daysLeft === 'number' ? s.daysLeft : null,
        redenen: [], details: {},
      };
      perOrder.set(s.order, r);
    }
    return r;
  };
  const voegToe = (s, key, detail) => {
    const r = zorg(s);
    if (!r.redenen.includes(key)) r.redenen.push(key);
    if (detail !== undefined) r.details[key] = detail;
  };

  // Eerst voor ÉLKE storing de redenen verzamelen, ook voor geblokkeerde en
  // gemarkeerde. Pas daarna de poort dicht. Alleen zo is te tellen hoeveel er
  // zijn weggelaten die anders wél in de lijst hadden gestaan — filter je
  // vooraf, dan tel je ook storingen mee waar sowieso niets mee aan de hand is.
  zichtbaar.forEach(s => {
    ATTENTION_CATEGORIES.forEach(cat => { if (filters[cat.key].test(s)) voegToe(s, cat.key); });
  });

  // 4-5. Normoverschrijding per traject en per status (voorheen "Te lang
  // onderweg"). Die functie filtert zelf al op blokkade en markering.
  const telang = buildTeLangInStatus({ alles: true });
  telang.rijen.forEach(r => {
    if (r.teLangTraject) voegToe(r.storing, 'teLangTraject', { over: r.trajectOver, norm: telang.traject.norm });
    if (r.teLangStatus) voegToe(r.storing, 'teLangStatus', { over: Math.round(r.over), norm: r.norm });
  });

  // 6. Voorbijgestreefd (voorheen "Blijft liggen").
  buildLiggenblijvers({ alles: true }).rijen.forEach(r => {
    voegToe(r.storing, 'voorbijgestreefd', { voorbij: r.voorbij });
  });

  // 7. Meerdere orders op één adres. Dezelfde asset is iets anders dan
  // hetzelfde adres: het eerste is mogelijk dubbel gemeld en moet worden
  // gecontroleerd, het tweede scheelt alleen een rit.
  buildZelfdeAdres().forEach(groep => {
    groep.storingen.forEach(s => {
      const anderen = groep.storingen.filter(x => x.order !== s.order).map(x => x.order);
      voegToe(s, groep.zelfdeAsset ? 'dubbeleMelding' : 'zelfdeAdres', {
        anderen, asset: groep.zelfdeAsset ? (groep.assets[0] || null) : null,
      });
    });
  });

  // Nu pas de poort: wat geblokkeerd is of door jou is afgehandeld hoort in
  // geen enkele werklijst, ongeacht waarom het opviel.
  let geblokkeerd = 0;
  let opvolgingVerborgen = 0;
  Array.from(perOrder.keys()).forEach(order => {
    const r = perOrder.get(order);
    if (isOvBlocked(r.storing)) { geblokkeerd++; perOrder.delete(order); return; }
    if (opvolgingVerbergt(r.storing)) { opvolgingVerborgen++; perOrder.delete(order); }
  });

  // Sorteren op de zwaarste reden; daarbinnen op deadline en dan op leeftijd.
  // Een storing zonder deadline hoort niet bovenaan te komen alleen omdat het
  // veld leeg is, vandaar de hoge terugvalwaarde.
  const rijen = Array.from(perOrder.values()).map(r => {
    const prios = r.redenen.map(k => WERK_REDEN_BIJ_KEY[k].prio);
    r.prio = Math.min(...prios);
    r.zwaarste = WERK_REDEN_BIJ_KEY[r.redenen.slice().sort((a, b) => WERK_REDEN_BIJ_KEY[a].prio - WERK_REDEN_BIJ_KEY[b].prio)[0]];
    // In procesvolgorde tonen, niet in de volgorde van binnenkomst.
    r.redenen.sort((a, b) => WERK_REDEN_BIJ_KEY[a].prio - WERK_REDEN_BIJ_KEY[b].prio);
    return r;
  }).sort((a, b) => a.prio - b.prio
    || (a.daysLeft ?? 9999) - (b.daysLeft ?? 9999)
    || (b.leeftijd ?? 0) - (a.leeftijd ?? 0));

  const tellingen = {};
  WERK_REDENEN.forEach(rd => { tellingen[rd.key] = rijen.filter(r => r.redenen.includes(rd.key)).length; });

  return { gemeten: true, rijen, tellingen, geblokkeerd, opvolgingVerborgen, peilDag: laatste.week };
}

function werkRedenBadge(r, key) {
  const rd = WERK_REDEN_BIJ_KEY[key];
  const d = r.details[key] || {};
  let extra = '';
  if (key === 'teLangStatus' && d.over > 0) extra = ` +${d.over}d`;
  else if (key === 'teLangTraject' && d.over > 0) extra = ` +${d.over}d`;
  else if (key === 'voorbijgestreefd' && d.voorbij) extra = ` ${d.voorbij}×`;
  else if ((key === 'zelfdeAdres' || key === 'dubbeleMelding') && d.anderen && d.anderen.length) {
    extra = ` met ${d.anderen.join(', ')}`;
  }
  return `<span class="status-pill ${rd.klasse}" title="${esc(rd.uitleg)}">${esc(rd.label)}${esc(extra)}</span>`;
}

// De kopieertekst: tab-gescheiden zodat het als kolommen in Excel of Sheets
// plakt, met een koprij zodat de kolommen zichzelf uitleggen. Alle redenen
// gaan mee, niet alleen de zwaarste — op het scherm staan ze ook allemaal, en
// juist de combinatie ("oud én wordt ingehaald") is wat je wilt doorgeven.
function werklijstKopieerTekst(rijen) {
  const kop = ['Order', 'Type', 'Regio', 'Plaats', 'Status', 'Dagen open', 'Dagen verlopen', 'Verlopen'];
  const regels = rijen.map(r => {
    const s = r.storing;
    return [
      r.order,
      s.type || '',
      regioGroupLabel(regioGroupOf(s)),
      s.city || '',
      r.ovStatus,
      r.leeftijd == null ? '' : r.leeftijd,
      // Alleen een getal als 'ie ook echt verlopen is; daysLeft is dan negatief.
      s.overdue && typeof s.daysLeft === 'number' ? Math.abs(s.daysLeft) : '',
      werklijstVerloopTekst(r),
    ].join('\t');
  });
  return [kop.join('\t')].concat(regels).join('\n');
}

// De kopieerlijst gaat naar de werkvoorbereiders, en voor hen is maar één
// ding relevant: is de termijn voorbij, en is er al een uitvoeringsdatum. De
// rest van de redenen — te lang onderweg, wordt ingehaald, zelfde adres — is
// stuurinformatie voor het eigen overzicht en zou in hun lijst alleen maar
// ruis zijn, zeker met de getallen erachter.
const WERK_VERLOOP_REDENEN = ['unknown', 'verlopenDatum'];
function werklijstVerloopTekst(r) {
  const verloop = r.redenen.filter(k => WERK_VERLOOP_REDENEN.includes(k));
  if (verloop.length === 0) return '';
  return verloop.map(k => WERK_REDEN_BIJ_KEY[k].label).join('; ');
}


function renderWerklijstCard() {
  const kaart = document.getElementById('werklijst-card');
  const container = document.getElementById('werklijst-body');
  if (!kaart || !container) return;
  const o = buildWerklijst();
  const teller = document.getElementById('werklijst-count');

  if (!o.gemeten) {
    if (teller) teller.textContent = '';
    container.innerHTML = '<p class="empty-note">Nog niets verwerkt — plak eerst een lijst op Invoer.</p>';
    return;
  }

  // Filterchips: per reden hoeveel er zijn, en klikbaar om de lijst erop te
  // beperken. Dit vervangt het heen-en-weer tussen vier kaarten.
  const chips = WERK_REDENEN.filter(rd => o.tellingen[rd.key] > 0).map(rd => {
    const actief = state.werklijstFilter === rd.key;
    return `<button type="button" class="filter-tab${actief ? ' active' : ''}" data-werk-reden="${esc(rd.key)}"
        aria-pressed="${actief}" title="${esc(rd.uitleg)}">${esc(rd.label)} <strong>${o.tellingen[rd.key]}</strong></button>`;
  }).join('');
  const chipBalk = chips
    ? `<div class="filter-tabs werklijst-chips">
         <button type="button" class="filter-tab${state.werklijstFilter ? '' : ' active'}" data-werk-reden="">Alles <strong>${o.rijen.length}</strong></button>
         ${chips}
       </div>`
    : '';

  const zichtbaar = state.werklijstFilter
    ? o.rijen.filter(r => r.redenen.includes(state.werklijstFilter))
    : o.rijen;
  if (teller) teller.textContent = o.rijen.length ? String(o.rijen.length) : '';

  const staart = blokkadeOvergeslagenHtml(o.geblokkeerd) + opvolgingVerborgenHtml(o.opvolgingVerborgen);

  if (o.rijen.length === 0) {
    container.innerHTML = `<p class="all-clear"><span class="all-clear-icon" aria-hidden="true">🎉</span>Niets dat om actie vraagt.</p>${staart}`;
    return;
  }
  if (zichtbaar.length === 0) {
    container.innerHTML = chipBalk + `<p class="empty-note">Niets onder dit filter. <button type="button" class="btn-link" data-werk-reden="">Toon alles</button></p>` + staart;
    bindWerklijst(container);
    return;
  }

  // Voor de kopieerknop: precies de rijen die nu op het scherm staan, met de
  // zwaarste reden erachter — tab-gescheiden zodat het als twee kolommen in
  // Excel plakt. Dit is de knop die je expliciet wilde houden.
  container.dataset.copyText = werklijstKopieerTekst(zichtbaar);

  const rijen = zichtbaar.map(r => `<tr class="${r.prio <= 2 ? 'row-alert' : ''}">
      <td>${r.redenen.map(k => werkRedenBadge(r, k)).join(' ')}</td>
      <td>${orderLinkHtml(r.order)}</td>
      <td>${esc(r.plaats)}${r.adres ? ` — ${esc(r.adres)}` : ''}</td>
      <td>${ovStatusPillHtml(r.storing)}</td>
      <td class="num">${r.leeftijd == null ? '—' : r.leeftijd}</td>
      <td class="num">${r.daysLeft == null ? '—' : renderDaysPill(r.storing)}</td>
      <td class="opvolging-cel">${opvolgingCellHtml(r.storing)}</td>
    </tr>`).join('');

  container.innerHTML = chipBalk + `
    <div class="table-scroll">
      <table class="werklijst-tabel">
        <thead><tr>
          <th>Waarom</th><th>Order</th><th>Plaats en adres</th>
          <th>Status</th><th class="num">Dagen</th><th class="num">Deadline</th><th>Opvolging</th>
        </tr></thead>
        <tbody>${rijen}</tbody>
      </table>
    </div>
    <p class="muted small">Eén regel per storing, met alle redenen waarom 'ie hier staat. Gesorteerd op de zwaarste reden, daarbinnen op deadline. Markeer rechts wat je hebt gedaan; dan verdwijnt de regel en komt 'ie vanzelf terug als de parkeertijd om is of de status verandert.</p>` + staart;

  bindWerklijst(container);
}

// De chips en de opvolgingsbediening in de werklijst. Apart, omdat de kaart op
// meerdere plekken terugkomt (leeg, gefilterd, gevuld) en de binding overal
// hetzelfde moet zijn.
function bindWerklijst(container) {
  container.querySelectorAll('[data-werk-reden]').forEach(btn => {
    btn.addEventListener('click', () => {
      const key = btn.dataset.werkReden;
      state.werklijstFilter = (key && state.werklijstFilter !== key) ? key : null;
      renderWerklijstCard();
    });
  });
  if (isStaticExport) return;
  const bewaar = () => saveOpvolging(state.opvolging).then(() => renderDashboardFromState());
  const storingVan = (order) => {
    const snaps = chronoSnapshots();
    const laatste = snaps[snaps.length - 1];
    return laatste && laatste.storingen.find(s => s.order === order);
  };
  container.querySelectorAll('.opvolging-select').forEach(sel => {
    sel.addEventListener('change', () => {
      setOpvolging(sel.dataset.order, sel.value, { storing: storingVan(sel.dataset.order) });
      bewaar();
    });
  });
  container.querySelectorAll('.opvolging-tot').forEach(inp => {
    inp.addEventListener('change', () => {
      const huidig = opvolgingVan(inp.dataset.order);
      if (!huidig) return;
      setOpvolging(inp.dataset.order, huidig.soort, { tot: inp.value || undefined, bijStatus: huidig.bijStatus });
      bewaar();
    });
  });
  container.querySelectorAll('.opvolging-notitie').forEach(inp => {
    inp.addEventListener('change', () => {
      const huidig = opvolgingVan(inp.dataset.order);
      if (!huidig) return;
      const map = Object.assign({}, state.opvolging);
      map[inp.dataset.order] = Object.assign({}, huidig, { notitie: inp.value });
      state.opvolging = map;
      saveOpvolging(state.opvolging);
    });
  });
}

/* ---------- Hoe loopt het proces werkelijk? ---------- */

// De boxplot laat zien hoe lang elke stap duurt, maar niet of storingen die
// stappen wel netjes op volgorde doorlopen. Dat verschil doet ertoe: een
// storing die van Planning terug naar In onderzoek gaat, is werk dat opnieuw
// gedaan wordt — en dat zie je in geen enkele duurmeting terug, want elke stap
// op zich kan prima binnen de norm blijven.
//
// Deze meting leest het echte verloop uit de momentopnamen: welke overgangen
// komen voor, hoe vaak, en welke gaan tegen de procesvolgorde in. Daarmee is
// ook meteen te zien hoe de stappen in de Instandhoudingsapp werkelijk lopen,
// zonder dat iemand dat hoeft uit te leggen.
//
// Een overgang is een TERUGSTAP als de nieuwe status eerder in
// OV_STATUS_ORDER staat dan de oude. Een stap die er eentje overslaat
// (Nieuw -> In voorbereiding) is geen terugstap maar wel het vermelden waard:
// dat zegt iets over hoe het proces in de praktijk wordt gebruikt.
//
// Let op bij het lezen: een meetgat kan een heen-en-weer verbergen. Gaat een
// storing tijdens je vakantie van In onderzoek naar Planning en weer terug,
// dan zie je niets. Het getal hieronder is dus een ONDERGRENS.
function buildStatusOvergangen() {
  const snaps = chronoSnapshots();
  const leeg = { gemeten: false, overgangen: [], terugTotaal: 0, ordersMetTerug: 0, ordersMetStatus: 0 };
  if (snaps.length < 2) return leeg;
  const visibleOf = (list) => filterByActive(typeFiltered(list));
  const positie = (st) => OV_STATUS_ORDER.indexOf(st);

  const vorige = {};            // order -> laatst geziene status
  const paren = new Map();      // "van|||naar" -> { van, naar, aantal, orders:Set }
  const terugPerOrder = {};     // order -> aantal terugstappen
  const gezien = new Set();

  snaps.forEach(sn => {
    visibleOf(sn.storingen).forEach(s => {
      if (!s.ovStatus || positie(s.ovStatus) < 0) return;
      gezien.add(s.order);
      const was = vorige[s.order];
      vorige[s.order] = s.ovStatus;
      if (!was || was === s.ovStatus) return;
      const sleutel = `${was}|||${s.ovStatus}`;
      let p = paren.get(sleutel);
      if (!p) {
        p = { van: was, naar: s.ovStatus, aantal: 0, orders: new Set() };
        paren.set(sleutel, p);
      }
      p.aantal++;
      p.orders.add(s.order);
      if (positie(s.ovStatus) < positie(was)) {
        terugPerOrder[s.order] = (terugPerOrder[s.order] || 0) + 1;
      }
    });
  });

  const overgangen = Array.from(paren.values()).map(p => {
    const vanPos = positie(p.van), naarPos = positie(p.naar);
    return {
      van: p.van,
      naar: p.naar,
      aantal: p.aantal,
      orders: p.orders.size,
      terug: naarPos < vanPos,
      stappen: naarPos - vanPos,
      overgeslagen: naarPos - vanPos > 1,
    };
  }).sort((a, b) => (b.terug ? 1 : 0) - (a.terug ? 1 : 0) || b.aantal - a.aantal);

  // Wat kost terugloop? De looptijd van storingen mét een terugstap naast die
  // van de rest. Dat maakt van "het komt voor" een getal om op te sturen.
  const index = buildOrderIndex().filter(r => r.telt);
  const looptijdMet = [], looptijdZonder = [];
  index.forEach(r => {
    if (!gezien.has(r.order)) return;
    (terugPerOrder[r.order] ? looptijdMet : looptijdZonder).push(r.looptijd);
  });
  const p50 = (a) => (a.length ? percentiel(a.slice().sort((x, y) => x - y), 0.5) : null);

  const ordersMetTerug = Object.keys(terugPerOrder).length;
  return {
    gemeten: true,
    overgangen,
    terugTotaal: overgangen.filter(o => o.terug).reduce((n, o) => n + o.aantal, 0),
    vooruitTotaal: overgangen.filter(o => !o.terug).reduce((n, o) => n + o.aantal, 0),
    ordersMetTerug,
    ordersMetStatus: gezien.size,
    aandeel: gezien.size > 0 ? ordersMetTerug / gezien.size : 0,
    p50Met: p50(looptijdMet),
    p50Zonder: p50(looptijdZonder),
    nMet: looptijdMet.length,
    nZonder: looptijdZonder.length,
  };
}

function renderOvergangenCard() {
  const el = document.getElementById('overgangen-body');
  if (!el) return;
  const o = buildStatusOvergangen();
  if (!o.gemeten) {
    el.innerHTML = '<p class="empty-note">Er zijn minstens twee meetdagen nodig om overgangen te kunnen zien. Plak de lijst een tweede dag; daarna vult dit zich vanzelf.</p>';
    return;
  }
  if (o.overgangen.length === 0) {
    el.innerHTML = '<p class="empty-note">Nog geen enkele statuswissel gezien.</p>';
    return;
  }

  const pct = Math.round(o.aandeel * 100);
  let kop;
  if (o.terugTotaal === 0) {
    kop = `<p class="prognose-headline">Geen enkele storing is teruggegaan naar een eerdere status. Alle ${o.vooruitTotaal} overgangen gingen vooruit in het proces.</p>`;
  } else {
    kop = `<p class="prognose-headline"><strong>${o.ordersMetTerug}</strong> van de ${o.ordersMetStatus} storingen (<strong>${pct}%</strong>) ${o.ordersMetTerug === 1 ? 'is' : 'zijn'} minstens één keer teruggegaan naar een eerdere status. Samen <strong>${o.terugTotaal}</strong> terugstappen, tegen ${o.vooruitTotaal} stappen vooruit.</p>`;
    // De prijs van terugloop. Pas melden als beide kanten genoeg metingen
    // hebben, anders vergelijk je een handvol gevallen met de rest.
    if (o.p50Met != null && o.p50Zonder != null && o.nMet >= 5 && o.nZonder >= 5) {
      const verschil = o.p50Met - o.p50Zonder;
      kop += `<p class="prognose-headline">Een storing die terugging staat mediaan <strong>${dagenAfgerond(o.p50Met)}</strong> open, tegen ${dagenAfgerond(o.p50Zonder)} voor een storing die in één keer doorloopt`
        + (verschil > 0 ? `: <strong class="prognose-bad">${dagenAfgerond(verschil)}</strong> langer.` : '.')
        + ` (kalenderdagen, van eerst gezien tot afgesloten)</p>`;
    }
  }

  const rijen = o.overgangen.map(t => `<tr${t.terug ? ' class="row-alert"' : ''}>
      <td>${esc(t.van)} <span class="muted">→</span> ${esc(t.naar)}</td>
      <td>${t.terug
            ? `<strong class="prognose-bad">terug (${Math.abs(t.stappen)} ${Math.abs(t.stappen) === 1 ? 'stap' : 'stappen'})</strong>`
            : t.overgeslagen
              ? `<span class="muted">vooruit, ${t.stappen - 1} overgeslagen</span>`
              : '<span class="muted">vooruit</span>'}</td>
      <td class="num">${t.aantal}</td>
      <td class="num">${t.orders}</td>
    </tr>`).join('');

  el.innerHTML = kop + `
    <div class="table-scroll">
      <table>
        <thead><tr><th>Overgang</th><th>Richting</th><th class="num">Keer gezien</th><th class="num">Storingen</th></tr></thead>
        <tbody>${rijen}</tbody>
      </table>
    </div>
    <p class="muted small">Terugstappen eerst, daarna de rest op hoe vaak ze voorkomen. "Keer gezien" telt elke overgang; "storingen" telt hoeveel verschillende storingen die overgang maakten — staan die ver uit elkaar, dan gaat dezelfde storing meerdere keren heen en weer. Een overgang die een stap overslaat is geen fout, maar zegt wel iets over hoe het proces in de praktijk gebruikt wordt. Let op: een meetgat kan een heen-en-weer verbergen, dus dit is een ondergrens.</p>`;
}

/* ---------- Prognose: blijft liggen (wachtrij-discipline) ---------- */

// Het dashboard meet tempo (hoeveel erbij, hoeveel eraf) en normen (wat gaat
// er over de streef heen). Beide kunnen er goed uitzien terwijl de bak van
// eind september onaangeroerd blijft staan: als je elke week genoeg afsluit,
// maakt geen enkel bestaand cijfer onderscheid tussen tien nieuwe storingen
// wegzetten en tien oude. Dat is een blinde vlek, en het is precies de klacht
// van de werkvoorbereiders.
//
// Daarom drie dingen die niets met normen te maken hebben:
//
//  1. VOORBIJGESTREEFD. Per openstaande storing: hoeveel storingen die LATER
//     binnenkwamen zijn inmiddels afgesloten terwijl deze bleef staan. Dat is
//     geen norm maar een vergelijking met de buren, en het staat los van
//     leeftijd: een oude storing die als enige nog over is van haar lichting
//     is niet voorbijgestreefd, een maand-oude met twintig jongere afsluiters
//     erlangs wel.
//  2. LICHTINGEN. Per maand van binnenkomst hoeveel er nog openstaan. Dat
//     beantwoordt "staat er nog iets van september?" in één oogopslag, en
//     splitst het geblokkeerde deel eruit zodat je weet wat er nog te doen is.
//  3. WORDT DE OUDSTE BAK GEHOLPEN. Van alles wat recent is afgesloten: kwam
//     dat uit de oudere of de jongere helft van wat op dat moment openstond?
//     Bij een eerlijke wachtrij is dat ongeveer de helft. Veel lager, en er
//     wordt gekozen voor het makkelijkste werk.

const LIGGEN_VENSTER_DAGEN = 30;
// Minder dan dit aan afsluitingen in het venster en het aandeel zegt niets:
// bij vier afsluitingen scheelt één geval al 25 procentpunt.
const LIGGEN_MIN_AFSLUITINGEN = 8;
// Vanaf hoeveel jongere afsluiters is "voorbijgestreefd" een signaal in plaats
// van ruis. Onder de drie is het toeval: er wordt nooit precies op volgorde
// gewerkt, en dat hoeft ook niet.
const LIGGEN_MIN_VOORBIJ = 3;

function buildLiggenblijvers(opts) {
  const allesTonen = !!(opts && opts.alles);
  const leeg = {
    gemeten: false, rijen: [], lichtingen: [], fifo: null, oudste: null,
    geblokkeerdOvergeslagen: 0, opvolgingVerborgen: 0, peilDag: null,
  };
  const snaps = chronoSnapshots();
  if (snaps.length < 2) return leeg;
  const visibleOf = (list) => filterByActive(typeFiltered(list));
  const laatste = snaps[snaps.length - 1];
  const vandaag = laatste.week;

  // Wie kwam wanneer voor het eerst binnen, en wat is er wanneer afgesloten.
  // Beide uit dezelfde bron, zodat ze per definitie bij elkaar passen.
  const eerstGezien = {};
  const afsluitingen = [];   // { order, eerstGezien, dag }
  snaps.forEach((sn, i) => {
    const nu = new Set(visibleOf(sn.storingen).map(s => s.order));
    if (i > 0) {
      visibleOf(snaps[i - 1].storingen).forEach(s => {
        if (nu.has(s.order) || !eerstGezien[s.order]) return;
        afsluitingen.push({ order: s.order, eerstGezien: eerstGezien[s.order], dag: sn.week });
      });
    }
    visibleOf(sn.storingen).forEach(s => { if (!(s.order in eerstGezien)) eerstGezien[s.order] = sn.week; });
  });

  // 1. Voorbijgestreefd. De eerst-gezien-datums van alle afsluitingen op een
  // rij; dan is "hoeveel jongere zijn er afgesloten" een kwestie van tellen
  // hoeveel daarvan ná deze storing binnenkwamen.
  const afsluitEerst = afsluitingen.map(a => a.eerstGezien).sort((a, b) => a.localeCompare(b));
  const aantalJongerAfgesloten = (dag) => {
    // Eerste index met een eerst-gezien-datum strikt later dan dag.
    let laag = 0, hoog = afsluitEerst.length;
    while (laag < hoog) {
      const mid = (laag + hoog) >> 1;
      if (afsluitEerst[mid] <= dag) laag = mid + 1; else hoog = mid;
    }
    return afsluitEerst.length - laag;
  };

  const open = visibleOf(laatste.storingen);
  let geblokkeerdOvergeslagen = 0;
  let opvolgingVerborgen = 0;
  const rijen = [];
  open.forEach(s => {
    const eerste = eerstGezien[s.order];
    if (!eerste) return;
    // Een geblokkeerde storing wordt met goede reden overgeslagen; die hier
    // tonen zou de lijst vullen met werk waar niemand iets aan kan doen.
    if (!allesTonen && meetBlokkadeUit(s, false)) { geblokkeerdOvergeslagen++; return; }
    if (!allesTonen && opvolgingVerbergt(s)) { opvolgingVerborgen++; return; }
    const voorbij = aantalJongerAfgesloten(eerste);
    if (voorbij < LIGGEN_MIN_VOORBIJ) return;
    rijen.push({
      order: s.order,
      plaats: s.city || 'Onbekend',
      gebiedscode: s.gebiedscode || '—',
      ovStatus: s.ovStatus || '—',
      eerstGezien: eerste,
      leeftijd: Math.max(0, dagenTussen(eerste, vandaag)),
      voorbij,
      daysLeft: typeof s.daysLeft === 'number' ? s.daysLeft : null,
      storing: s,
    });
  });

  // 2. Lichtingen: per maand van binnenkomst wat er nog van over is.
  const openSet = new Map(open.map(s => [s.order, s]));
  const perMaand = {};
  Object.keys(eerstGezien).forEach(order => {
    const sleutel = eerstGezien[order].slice(0, 7);
    const vak = perMaand[sleutel] = perMaand[sleutel] || {
      sleutel, ingestroomd: 0, nogOpen: 0, geblokkeerd: 0, leeftijden: [],
    };
    vak.ingestroomd++;
    const s = openSet.get(order);
    if (!s) return;
    vak.nogOpen++;
    if (meetBlokkadeUit(s, false)) vak.geblokkeerd++;
    vak.leeftijden.push(Math.max(0, dagenTussen(eerstGezien[order], vandaag)));
  });
  const lichtingen = Object.values(perMaand)
    .sort((a, b) => a.sleutel.localeCompare(b.sleutel))
    .map(v => {
      const gesorteerd = v.leeftijden.slice().sort((a, b) => a - b);
      return {
        sleutel: v.sleutel,
        label: maandLabel(v.sleutel),
        ingestroomd: v.ingestroomd,
        nogOpen: v.nogOpen,
        geblokkeerd: v.geblokkeerd,
        aandeelOpen: v.ingestroomd > 0 ? v.nogOpen / v.ingestroomd : 0,
        p50Leeftijd: gesorteerd.length ? percentiel(gesorteerd, 0.5) : null,
        oudste: gesorteerd.length ? gesorteerd[gesorteerd.length - 1] : null,
      };
    });

  // 3. Wordt de oudste bak geholpen? Per afsluiting in het venster: was deze
  // storing ouder of jonger dan de mediaan van wat er op dát moment openstond?
  // De mediaan van de stand van toen, niet van nu — anders vergelijk je een
  // afsluiting van drie weken terug met een bak die inmiddels is doorgeschoven.
  const vanaf = dagPlus(vandaag, -LIGGEN_VENSTER_DAGEN);
  const standPerDag = {};
  snaps.forEach((sn, i) => {
    if (i === 0) return;
    const vorige = visibleOf(snaps[i - 1].storingen)
      .map(s => eerstGezien[s.order])
      .filter(Boolean)
      .sort((a, b) => a.localeCompare(b));
    standPerDag[sn.week] = vorige;
  });
  const inVenster = afsluitingen.filter(a => a.dag > vanaf);
  let uitOudsteHelft = 0;
  inVenster.forEach(a => {
    const stand = standPerDag[a.dag] || [];
    if (stand.length === 0) return;
    // Niet vergelijken met de mediaan zelf: alles wat op één dag is geplakt
    // heeft dezelfde eerst-gezien-datum, dus de mediaan is vaak precies die
    // datum en dan zou de hele lichting als "oudste helft" tellen. In plaats
    // daarvan de MIDDENRANG: hoeveel staat er strikt ouder open, plus de helft
    // van wat even oud is, gedeeld door de hele bak. Onder 0,5 zit deze
    // afsluiting in de oudere helft van de wachtrij.
    let ouder = 0, gelijk = 0;
    stand.forEach(d => {
      if (d < a.eerstGezien) ouder++;
      else if (d === a.eerstGezien) gelijk++;
    });
    if ((ouder + gelijk / 2) / stand.length < 0.5) uitOudsteHelft++;
  });
  const fifo = inVenster.length >= LIGGEN_MIN_AFSLUITINGEN
    ? {
        venster: LIGGEN_VENSTER_DAGEN,
        afgesloten: inVenster.length,
        uitOudsteHelft,
        aandeel: uitOudsteHelft / inVenster.length,
      }
    : { venster: LIGGEN_VENSTER_DAGEN, afgesloten: inVenster.length, uitOudsteHelft, aandeel: null };

  // De oudste die nog openstaat, geblokkeerd of niet: dat is het getal waar in
  // een overleg naar gevraagd wordt.
  let oudste = null;
  open.forEach(s => {
    const eerste = eerstGezien[s.order];
    if (!eerste) return;
    const leeftijd = Math.max(0, dagenTussen(eerste, vandaag));
    if (!oudste || leeftijd > oudste.leeftijd) {
      oudste = { order: s.order, leeftijd, eerstGezien: eerste, geblokkeerd: meetBlokkadeUit(s, false) };
    }
  });

  return {
    gemeten: true, rijen, lichtingen, fifo, oudste,
    geblokkeerdOvergeslagen, opvolgingVerborgen, peilDag: vandaag, totaalOpen: open.length,
  };
}


// Een staafje per lichting: welk deel van die maand staat nog open. Geen
// grafiek met assen — het gaat om één verhouding per regel, en die is als
// balkje sneller te lezen dan als percentage in een kolom.
function lichtingBalkHtml(l) {
  const pct = Math.round(l.aandeelOpen * 100);
  const klasse = l.aandeelOpen >= 0.5 ? ' lichting-hoog' : (l.aandeelOpen >= 0.25 ? ' lichting-midden' : '');
  return `<div class="lichting-balk" title="${l.nogOpen} van ${l.ingestroomd} nog open">
      <span class="lichting-vulling${klasse}" style="width:${Math.max(pct, l.nogOpen > 0 ? 2 : 0)}%"></span>
      <span class="lichting-label">${pct}%</span>
    </div>`;
}

function renderLiggenblijversCard() {
  const container = document.getElementById('liggen-body');
  if (!container) return;
  const o = buildLiggenblijvers();
  if (!o.gemeten) {
    container.innerHTML = '<p class="empty-note">Hiervoor zijn minstens twee meetdagen nodig: zonder een eerdere stand is niet te zien wat er is afgesloten terwijl iets anders bleef staan.</p>';
    return;
  }

  // Het oordeel eerst. Een tabel laat je zelf uitzoeken of het goed of slecht
  // gaat; dit zegt het.
  const f = o.fifo;
  let oordeel;
  if (f.aandeel === null) {
    oordeel = `<p class="prognose-headline">Nog te weinig afgesloten in de laatste ${f.venster} dagen (${f.afgesloten} van de ${LIGGEN_MIN_AFSLUITINGEN} die nodig zijn) om te zeggen of de oudste bak wordt geholpen.</p>`;
  } else {
    const pct = Math.round(f.aandeel * 100);
    // Bij een eerlijke wachtrij komt ongeveer de helft uit de oudste helft.
    // Ver daaronder betekent dat er voor het makkelijkste werk wordt gekozen.
    //
    // Er hoort ook een bovengrens bij. Zonder die grens viel álles boven de
    // 45% in de middelste bak, dus kreeg 79% — en zelfs 100% — te horen dat
    // het "rond de 50%" lag en dat oud en nieuw even hard aan de beurt kwamen.
    // Dat was onwaar, en het verzweeg het enige goede nieuws dat deze kaart
    // kan geven: dat de oude bak juist wordt ingelopen.
    const slecht = f.aandeel < 0.35;
    const matig = !slecht && f.aandeel < 0.45;
    const goed = f.aandeel > 0.60;
    const kleur = slecht ? ' class="prognose-bad"' : goed ? ' class="prognose-good"' : '';
    oordeel = `<p class="prognose-headline">Van de ${f.afgesloten} storingen die je de laatste ${f.venster} dagen hebt afgesloten ${f.uitOudsteHelft === 1 ? 'kwam er <strong>1</strong>' : `kwamen er <strong>${f.uitOudsteHelft}</strong>`} uit de oudste helft van de bak: <strong${kleur}>${pct}%</strong>. `
      + (slecht
          ? `Bij een eerlijke wachtrij is dat rond de 50%, dus de oude bak blijft structureel liggen terwijl nieuw werk wordt weggezet.</p>`
          : matig
            ? `Dat is iets onder de 50% die je bij een eerlijke wachtrij verwacht — de oude bak komt wel aan de beurt, maar als laatste.</p>`
            : goed
              ? `Dat is ruim boven de 50% van een eerlijke wachtrij: er wordt met voorrang uit de oude bak gewerkt, dus de achterstand loopt in.</p>`
              : `Dat is rond de 50% die je bij een eerlijke wachtrij verwacht: oud en nieuw komen even hard aan de beurt.</p>`);
  }
  if (o.oudste) {
    oordeel += `<p class="muted small">De oudste storing die nog openstaat is ${orderLinkHtml(o.oudste.order)}: <strong>${o.oudste.leeftijd} dagen</strong>, binnen sinds ${esc(fmtDag(o.oudste.eerstGezien, true))}${o.oudste.geblokkeerd ? ' (geblokkeerd)' : ''}.</p>`;
  }

  // Lichtingen: "staat er nog iets van september?" in één tabel.
  const lichtingRijen = o.lichtingen.map(l => `<tr>
      <td>${esc(l.label)}</td>
      <td class="num">${l.ingestroomd}</td>
      <td class="num${l.nogOpen > 0 && l.aandeelOpen >= 0.5 ? ' prognose-bad' : ''}">${l.nogOpen || '—'}</td>
      <td>${lichtingBalkHtml(l)}</td>
      <td class="num${l.geblokkeerd > 0 ? ' geblokkeerd-cel' : ''}">${l.geblokkeerd || '—'}</td>
      <td class="num">${l.p50Leeftijd == null ? '—' : dagenAfgerond(l.p50Leeftijd)}</td>
      <td class="num">${l.oudste == null ? '—' : l.oudste}</td>
    </tr>`).join('');

  const lichtingBlok = `<h3 class="kaart-kop">Per lichting: wat staat er nog van toen?</h3>
    <div class="table-scroll">
      <table>
        <thead><tr>
          <th>Binnengekomen in</th><th class="num">Ingestroomd</th><th class="num">Nog open</th>
          <th>Deel nog open</th><th class="num">Waarvan geblokkeerd</th>
          <th class="num">Mediane leeftijd</th><th class="num">Oudste</th>
        </tr></thead>
        <tbody>${lichtingRijen}</tbody>
      </table>
    </div>
    <p class="muted small">Per maand waarin storingen voor het eerst in de lijst stonden. Een lichting die voor meer dan de helft nog openstaat is rood: daar is sinds die maand weinig gebeurd. Van de recentste maand is nog niets te verwachten — die moet nog door het traject heen.</p>`;

  // De storingen zelf staan in de werklijst op Data, bij alle andere redenen
  // die om actie vragen. Hier blijft alleen staan hoeveel het er zijn — dit is
  // de stand van de wachtrij, niet het werk.
  const lijstBlok = o.rijen.length === 0
    ? `<p class="muted small">Geen storing is door ${LIGGEN_MIN_VOORBIJ} of meer jongere afsluitingen voorbijgestreefd. De wachtrij wordt op volgorde geholpen.</p>`
    : `<p class="prognose-headline"><strong>${o.rijen.length}</strong> ${o.rijen.length === 1 ? 'storing wordt' : 'storingen worden'} links en rechts ingehaald: er zijn ${LIGGEN_MIN_VOORBIJ} of meer jongere storingen afgesloten terwijl ${o.rijen.length === 1 ? 'deze bleef' : 'die bleven'} staan.`
      + (isStaticExport ? '' : ` <button type="button" class="btn-link" data-goto-werklijst="voorbijgestreefd">Bekijk ze in de werklijst</button>`)
      + `</p>`;

  container.innerHTML = oordeel + lichtingBlok + lijstBlok;

}

/* ---------- Prognose: stagnatiesignaal ---------- */

// Hoeveel weken staat een storing al onafgebroken in dezelfde OV-status? Dat
// is iets anders dan leeftijd: een storing die netjes doorstroomt van Nieuw
// naar In onderzoek naar Planning is oud maar gezond. Eentje die al tien weken
// op "In onderzoek" staat, staat stil — ook als de uiterste datum nog ver weg
// ligt, waardoor 'ie nergens anders in het dashboard opvalt.
//
// Alles in dagen, net als de rest van het dashboard — weken als aparte eenheid
// maakte het onnodig lastig te vergelijken met de dagen-teller ernaast. Wat
// "te lang" is verschilt per status (zie statusNormVan hieronder): "In
// voorbereiding" duurt van nature langer dan "Nieuw", dus één vaste drempel
// zou de ene status overspoelen en de andere nooit raken.

function buildStatusDuurStats() {
  const snaps = chronoSnapshots();
  const visibleOf = (list) => filterByActive(typeFiltered(list));
  // Per order: sinds welke week staat 'ie onafgebroken op de huidige status.
  const lopend = {};
  // Per status: alle afgeronde "hoe lang stond het hierop"-metingen, in weken.
  const afgerond = {};

  // Hoeveel metingen per status zijn weggelaten, en waarom. Een verdeling die
  // stiller wordt zonder te zeggen hoeveel er is weggelaten, is niet te
  // vertrouwen.
  const overgeslagen = {};   // geblokkeerd
  const gatOvergeslagen = {}; // liep over een meetgat
  // Een meting sluit af. Twee redenen om 'm niet mee te tellen:
  //  - de storing stond geblokkeerd: dan meet je de wachttijd van een ander;
  //  - de periode liep over een meetgat: dan is de gemeten duur geen feit maar
  //    een bovengrens. Stond er op 1 oktober "In onderzoek" en op 20 oktober
  //    "Planning", dan weet je niet of die wissel op de 2e of de 19e gebeurde,
  //    en 19 dagen in de verdeling zetten suggereert stilstand die er misschien
  //    nooit was.
  const sluitAf = (cur, totDag) => {
    const dagen = werkdagenTussen(cur.sinds, totDag);
    if (dagen < 0) return;
    if (cur.geblokkeerd) overgeslagen[cur.status] = (overgeslagen[cur.status] || 0) + 1;
    else if (cur.overGat && state.gatenUitsluiten) gatOvergeslagen[cur.status] = (gatOvergeslagen[cur.status] || 0) + 1;
    else (afgerond[cur.status] = afgerond[cur.status] || []).push(dagen);
  };

  snaps.forEach((sn, idx) => {
    const seen = new Set();
    // Is er sinds de vorige meetdag een werkdag overgeslagen? Dan is alles wat
    // over deze overgang heen loopt onzeker.
    const naGat = idx > 0 && isMeetGat(snaps[idx - 1].week, sn.week);
    visibleOf(sn.storingen).forEach(s => {
      if (!s.ovStatus) return;
      seen.add(s.order);
      // De blokkade zoals die in díé momentopname stond. Een blokkade die nu
      // pas gezet is, hoort niet met terugwerkende kracht hele perioden uit
      // de meting te halen — behalve voor de periode die nú nog loopt.
      const geblokkeerd = meetBlokkadeUit(s, true) || (idx === snaps.length - 1 && meetBlokkadeUit(s, false));
      const cur = lopend[s.order];
      if (!cur) {
        lopend[s.order] = { status: s.ovStatus, sinds: sn.week, index: idx, geblokkeerd, overGat: false };
      } else if (cur.status !== s.ovStatus) {
        // Het gat van deze overgang telt mee: de wissel kan er middenin
        // hebben plaatsgevonden.
        if (naGat) cur.overGat = true;
        sluitAf(cur, sn.week);
        lopend[s.order] = { status: s.ovStatus, sinds: sn.week, index: idx, geblokkeerd, overGat: false };
      } else {
        // Zelfde status. Een blokkade of een meetgat onderweg maakt de hele
        // lopende periode onbetrouwbaar, ook als 'ie pas later afsluit.
        if (geblokkeerd) cur.geblokkeerd = true;
        if (naGat) cur.overGat = true;
      }
    });
    // Verdwenen storingen sluiten hun lopende status-periode af: ook dát is
    // een meting van hoe lang die status normaal duurt.
    Object.keys(lopend).forEach(order => {
      if (seen.has(order) || lopend[order].index >= idx) return;
      if (naGat) lopend[order].overGat = true;
      sluitAf(lopend[order], sn.week);
      delete lopend[order];
    });
  });

  // De volledige verdeling per status, niet alleen het middelste getal: pas
  // met P50 én P90 ernaast is te zien of een lange gemiddelde duur komt door
  // de hele bak of door een paar gevallen die blijven hangen.
  const verdelingen = {};
  const medianen = {};
  const metingen = {};
  Object.keys(afgerond).forEach(st => {
    metingen[st] = afgerond[st].length;
    const v = verdelingVan(afgerond[st]);
    verdelingen[st] = v;
    // De norm valt terug op P50, en die is exact de klassieke mediaan.
    if (v && v.p50 != null) medianen[st] = v.p50;
  });
  // De losse metingen gaan mee naar buiten: een boxplot heeft de punten zelf
  // nodig, niet alleen de samenvatting ervan.
  return { lopend, medianen, metingen, verdelingen, metingenPerStatus: afgerond, overgeslagen, gatOvergeslagen };
}

// De norm per status: waartegen wordt "te lang" afgemeten?
//
// Twee bronnen, en welke het is doet er wezenlijk toe:
//
//  - een STREEFWAARDE die je zelf zet (Meetafspraken). Dat is een norm: staat er
//    "Onderzoek controleren: 1 dag", dan is twee dagen te lang, punt. Alles
//    erboven komt in de lijst.
//  - is die er niet, dan de GEMETEN MEDIAAN van die status. Die zegt niet wat
//    goed is, alleen wat gebruikelijk is — en per definitie staat de helft van
//    alles daarboven. Daarom pas melden vanaf twee keer de mediaan, en nooit
//    onder een week: anders is de lijst elke maandag half zo lang als de
//    voorraad en zegt 'ie niets meer.
//
// Dat verschil is precies waarom "Nieuw" en "Onderzoek controleren" standaard
// een streefwaarde hebben. Zou je die op de mediaan afmeten, dan wordt traag
// doorzetten vanzelf "normaal" en valt er nooit meer iets op — de maatstaf
// schuift dan mee met de sloppigheid die je juist wilt zien.
const STAGNATIE_MEDIAAN_RATIO = 2;   // zonder streefwaarde: pas vanaf 2x de mediaan
const STAGNATIE_MEDIAAN_MIN = 7;     // en nooit onder een week

function statusNormVan(status, medianen) {
  const streef = state.statusStreef ? state.statusStreef[status] : undefined;
  if (Number.isFinite(streef) && streef >= 0) {
    return { norm: streef, bron: 'streef', drempel: streef };
  }
  const mediaan = medianen[status];
  if (mediaan == null) return null;
  return {
    norm: mediaan,
    bron: 'mediaan',
    drempel: Math.max(mediaan * STAGNATIE_MEDIAAN_RATIO, STAGNATIE_MEDIAAN_MIN),
  };
}

// Alles wat nu open staat, met twee metingen naast elkaar:
//
//  - hoe lang het al in zijn HUIDIGE STATUS zit. Dat wijst de stap aan waar het
//    blijft hangen, dus waar je moet duwen.
//  - hoe lang het al in TOTAAL onderweg is. Dat is de norm die telt: 12 dagen
//    voor het hele traject. Een storing kan in elke afzonderlijke status binnen
//    zijn deel blijven en tóch te lang onderweg zijn — dat mis je als je alleen
//    per status kijkt.
//
// De totale duur wordt geteld vanaf de dag dat het ordernummer voor het eerst
// in een plakactie voorkwam (zoals "Open sinds" elders). Voor storingen die er
// al stonden toen je begon met meten is dat te kort; die tellen dus mild.
// opts.alles: niet zelf filteren op blokkade en markering. De werklijst doet
// dat centraal, zodat daar precies geteld kan worden wie om welke reden is
// weggelaten in plaats van per bron een eigen telling bij te houden.
function buildTeLangInStatus(opts) {
  const allesTonen = !!(opts && opts.alles);
  const snaps = chronoSnapshots();
  const leeg = { rijen: [], perStatus: [], traject: null, gemeten: false, geblokkeerdOvergeslagen: 0, opvolgingVerborgen: 0 };
  if (snaps.length < 2) return leeg;
  const latest = snaps[snaps.length - 1];
  const { lopend, medianen, metingen } = buildStatusDuurStats();
  const eerstGezien = firstSeenWeekMap();
  const trajectNorm = state.doorlooptijdNorm || DEFAULT_DOORLOOPTIJD_NORM;

  const rijen = [];
  const perStatus = OV_STATUS_ORDER.map(status => ({
    status,
    normInfo: statusNormVan(status, medianen),
    metingen: metingen[status] || 0,
    aantal: 0,
    teLang: 0,
    langste: 0,
  }));
  const bijStatus = new Map(perStatus.map(p => [p.status, p]));
  const traject = { norm: trajectNorm, aantal: 0, teLang: 0, langste: 0 };

  // Een geblokkeerde storing staat stil om een reden die buiten dit team ligt.
  // Die hoort niet in een lijst die zegt "hier moet iets gebeuren", en al
  // helemaal niet mee te tellen in de norm-vakken erboven: dan lijkt een stap
  // uit de pas te lopen terwijl de aannemerij aan zet is.
  let geblokkeerdOvergeslagen = 0;
  let opvolgingVerborgen = 0;
  filterByActive(typeFiltered(latest.storingen)).forEach(s => {
    const cur = lopend[s.order];
    if (!cur || !s.ovStatus) return;
    if (!allesTonen && meetBlokkadeUit(s, false)) { geblokkeerdOvergeslagen++; return; }
    if (!allesTonen && opvolgingVerbergt(s)) { opvolgingVerborgen++; return; }
    const dagen = dagenTussen(cur.sinds, latest.week);
    if (dagen < 0) return;
    const vak = bijStatus.get(s.ovStatus);
    if (vak) { vak.aantal++; vak.langste = Math.max(vak.langste, dagen); }

    const eerste = eerstGezien[s.order];
    const trajectDagen = eerste ? Math.max(dagenTussen(eerste, latest.week), dagen) : dagen;
    traject.aantal++;
    traject.langste = Math.max(traject.langste, trajectDagen);
    const teLangTraject = trajectDagen > trajectNorm;
    if (teLangTraject) traject.teLang++;

    const normInfo = statusNormVan(s.ovStatus, medianen);
    const teLangStatus = !!normInfo && dagen > normInfo.drempel;
    if (teLangStatus && vak) vak.teLang++;
    if (!teLangStatus && !teLangTraject) return;

    rijen.push({
      order: s.order,
      plaats: s.city || 'Onbekend',
      gebiedscode: s.gebiedscode || '—',
      ovStatus: s.ovStatus,
      sinds: cur.sinds,
      dagen,
      traject: trajectDagen,
      trajectOver: trajectDagen - trajectNorm,
      teLangStatus,
      teLangTraject,
      norm: normInfo ? normInfo.norm : null,
      bron: normInfo ? normInfo.bron : null,
      over: normInfo ? dagen - normInfo.norm : 0,
      // Bij een streefwaarde van 0 dagen is delen zinloos; dan is de
      // overschrijding in dagen het enige zinnige getal.
      ratio: normInfo && normInfo.norm > 0 ? dagen / normInfo.norm : null,
      daysLeft: typeof s.daysLeft === 'number' ? s.daysLeft : null,
      storing: s,
    });
  });

  return { rijen, perStatus, traject, gemeten: true, geblokkeerdOvergeslagen, opvolgingVerborgen };
}

// "Norm" toont er meteen bij wáár die vandaan komt. Zonder dat verschil kun je
// het getal niet lezen: 1 dag als streefwaarde is een afspraak, 12 dagen als
// mediaan is alleen een constatering dat het meestal zo lang duurt.
function normCelHtml(r) {
  if (r.norm == null) return '<td class="num muted">—</td>';
  const waarde = Math.round(r.norm * 10) / 10;
  const label = r.bron === 'streef' ? 'streef' : 'P50';
  return `<td class="num">${waarde} dgn <span class="muted small">${label}</span></td>`;
}

const STAGNATIE_COLUMNS = [
  { key: 'order', label: 'Order', cell: r => `<td>${orderLinkHtml(r.order)}</td>` },
  { key: 'plaats', label: 'Plaats', cell: r => `<td>${esc(r.plaats)}</td>` },
  { key: 'gebiedscode', label: 'Gebied', cell: r => `<td>${esc(r.gebiedscode)}</td>` },
  { key: 'ovStatus', label: 'Status', cell: r => `<td>${esc(r.ovStatus)}</td>` },
  { key: 'dagen', label: 'Werkdagen in status', num: true, cell: r => `<td class="num${r.teLangStatus ? ' prognose-bad' : ''}"><strong>${r.dagen}</strong></td>` },
  { key: 'norm', label: 'Norm status', num: true, cell: normCelHtml },
  { key: 'over', label: 'Te lang in status', num: true, cell: r => `<td class="num">${r.teLangStatus ? `<span class="prognose-bad">+${Math.round(r.over)}</span>` : '<span class="muted">binnen norm</span>'}</td>` },
  // Het traject is de norm die er echt toe doet; die staat daarom naast de
  // status-kolommen en niet ergens achteraan.
  { key: 'traject', label: 'Traject totaal', num: true, cell: r => `<td class="num${r.teLangTraject ? ' prognose-bad' : ''}"><strong>${r.traject}</strong></td>` },
  { key: 'trajectOver', label: 'Te lang traject', num: true, cell: r => `<td class="num">${r.teLangTraject ? `<span class="prognose-bad">+${r.trajectOver}</span>` : '<span class="muted">binnen norm</span>'}</td>` },
  { key: 'daysLeft', label: 'Deadline', num: true, cell: r => `<td class="num">${r.daysLeft == null ? '—' : renderDaysPill(r.storing)}</td>` },
];

// Waar hoopt het werk zich op? Het stagnatiesignaal wijst individuele
// storingen aan; deze kaart kijkt naar de stap in het proces. Twee getallen
// die iets anders zeggen:
//  - P50/P90: hoe lang een storing normaal in die status blijft, en hoe ver
//    de staart daarboven uitloopt;
//  - opgehoopt: alle wachttijd van wie er nu in zit, bij elkaar opgeteld.
// Een status kan een korte P50 hebben en toch de grootste ophoping zijn
// (veel storingen), of andersom (weinig storingen die er heel lang liggen).
// Alleen op de mediaan sturen zou dat eerste geval missen.
function buildDoorstroomStats() {
  const snaps = chronoSnapshots();
  if (snaps.length === 0) return [];
  const latest = snaps[snaps.length - 1];
  const { lopend } = buildStatusDuurStats();
  const huidig = filterByActive(typeFiltered(latest.storingen));

  return OV_STATUS_ORDER.map(status => {
    const inStatus = huidig.filter(s => s.ovStatus === status);
    // Geblokkeerde storingen staan wél in deze status, maar niemand hier kan
    // ze verder helpen. Ze krijgen een eigen kolom in plaats van de opgehoopte
    // wachttijd op te blazen — en daarmee tellen de aantallen weer gelijk op
    // met de statustegels op Data, die blokkades al apart zetten.
    const actief = inStatus.filter(s => !meetBlokkadeUit(s, false));
    const wachttijden = actief.map(s => {
      const cur = lopend[s.order];
      return cur ? dagenTussen(cur.sinds, latest.week) : 0;
    });
    return {
      status,
      aantal: actief.length,
      geblokkeerd: inStatus.length - actief.length,
      opgehoopt: wachttijden.reduce((a, b) => a + b, 0),
      langste: wachttijden.length ? Math.max(...wachttijden) : 0,
    };
  });
}

function renderDoorstroomCard() {
  const container = document.getElementById('doorstroom-body');
  if (!container) return;
  const rijen = buildDoorstroomStats();
  const totaalOpen = rijen.reduce((sum, r) => sum + r.aantal, 0);
  if (totaalOpen === 0) {
    container.innerHTML = '<p class="empty-note">Nog geen openstaande storingen met een status om door te rekenen.</p>';
    return;
  }

  const zwaarste = rijen.slice().sort((a, b) => b.opgehoopt - a.opgehoopt)[0];
  const kop = zwaarste && zwaarste.opgehoopt > 0
    ? `<p class="prognose-headline">De meeste tijd hoopt zich op bij <strong>${esc(zwaarste.status)}</strong>: ${zwaarste.aantal} storing${zwaarste.aantal === 1 ? '' : 'en'}, samen <strong>${zwaarste.opgehoopt}</strong> wachtdagen.</p>`
    : '';

  const body = rijen.map(r => `<tr>
      <td>${esc(r.status)}</td>
      <td class="num">${r.aantal}</td>
      <td class="num${r.geblokkeerd > 0 ? ' geblokkeerd-cel' : ''}">${r.geblokkeerd || '—'}</td>
      <td class="num">${r.opgehoopt}</td>
      <td class="num">${r.langste || '—'}</td>
    </tr>`).join('');

  const totaalGeblokkeerd = rijen.reduce((sum, r) => sum + r.geblokkeerd, 0);
  const blokRegel = totaalGeblokkeerd > 0
    ? ` Daarnaast ${totaalGeblokkeerd === 1 ? 'staat 1 storing' : `staan ${totaalGeblokkeerd} storingen`} geblokkeerd; ${totaalGeblokkeerd === 1 ? 'die' : 'die'} staan in de eigen kolom en tellen niet mee in de opgehoopte wachttijd, want daar kan hier niemand iets aan doen.`
    : '';

  container.innerHTML = `${kop}
    <div class="table-scroll">
      <table>
        <thead><tr>
          <th>Status</th><th class="num">Nu in deze status</th><th class="num">Geblokkeerd</th>
          <th class="num">Opgehoopt</th><th class="num">Langst wachtend</th>
        </tr></thead>
        <tbody>${body}</tbody>
      </table>
    </div>
    <p class="muted small">Dit is de stand van nu: waar het werk op dit moment ligt. "Opgehoopt" is alle wachttijd van de storingen die nu in die status staan bij elkaar opgeteld, in dagen — veel storingen die net binnen zijn geeft hetzelfde getal als een paar die al heel lang stilstaan, dus kijk er altijd naast naar "langst wachtend".${blokRegel} Hoe lang een stap normaal duurt staat in de kaart hieronder.</p>`;
}

// De verdeling als balkje: massief tot P50, lichter tot P90, met een streepje
// op de norm. Zo zie je in één blik of de norm ergens tussen P50 en P90 ligt
// (dan haalt een deel het niet) of voorbij P90 (dan is het echt uitzondering).

// Boven de lijst een vak per norm: het hele traject voorop, daarna elke status.
// Elk vak zegt hoeveel er in staan, hoeveel daarvan te lang, en waartegen dat
// is afgemeten — en is een knop die de tabel eronder daarop filtert. Zonder die
// vakken is de lijst een hoop ordernummers; mét die vakken weet je eerst of het
// aan één storing ligt of aan de hele stap, en klik je daarna pas door.
function normVakHtml(opts) {
  const actief = state.stagnatieFilter === opts.filter;
  const klassen = ['norm-vak'];
  if (opts.alarm) klassen.push('norm-vak-alarm');
  if (actief) klassen.push('norm-vak-actief');
  if (opts.breed) klassen.push('norm-vak-breed');
  return `<button type="button" class="${klassen.join(' ')}" data-stagnatie-filter="${esc(opts.filter)}"
      aria-pressed="${actief}" title="${actief ? 'Klik om het filter weer weg te halen' : 'Klik om alleen deze te tonen'}">
    <span class="norm-status">${esc(opts.titel)}</span>
    <span class="norm-cijfer ${opts.cijferKlasse || ''}">${opts.cijfer}</span>
    <span class="muted small">${opts.onder}</span>
  </button>`;
}

function normBalkHtml(perStatus, traject) {
  const vakken = [];
  if (traject && traject.aantal > 0) {
    vakken.push(normVakHtml({
      filter: 'traject',
      breed: true,
      alarm: traject.teLang > 0,
      titel: '🎯 Hele traject',
      cijfer: `<strong>${traject.teLang}</strong> van ${traject.aantal} te lang`,
      cijferKlasse: traject.teLang > 0 ? 'prognose-bad' : 'prognose-good',
      onder: `norm ${traject.norm} dagen van melding tot afsluiting · langst onderweg ${traject.langste} dgn`,
    }));
  }
  perStatus.filter(p => p.aantal > 0).forEach(p => {
    if (!p.normInfo) {
      vakken.push(normVakHtml({
        filter: p.status,
        titel: p.status,
        cijfer: `${p.aantal} open`,
        cijferKlasse: 'muted',
        onder: `nog geen norm — ${p.metingen} meting${p.metingen === 1 ? '' : 'en'}, er zijn er 3 nodig.${isStaticExport ? '' : ' Zet er zelf een streefwaarde voor bij Meetafspraken.'}`,
      }));
      return;
    }
    const norm = Math.round(p.normInfo.norm * 10) / 10;
    const bronTekst = p.normInfo.bron === 'streef'
      ? `streefwaarde ${norm} ${norm === 1 ? 'werkdag' : 'werkdagen'}`
      : `P50 ${norm} ${norm === 1 ? 'werkdag' : 'werkdagen'} · melden vanaf ${Math.round(p.normInfo.drempel)}`;
    vakken.push(normVakHtml({
      filter: p.status,
      alarm: p.teLang > 0,
      titel: p.status,
      cijfer: `<strong>${p.teLang}</strong> van ${p.aantal} te lang`,
      cijferKlasse: p.teLang > 0 ? 'prognose-bad' : 'prognose-good',
      onder: `${esc(bronTekst)} · langst wachtend ${p.langste} dgn`,
    }));
  });
  if (vakken.length === 0) return '';
  return `<div class="norm-balk">${vakken.join('')}</div>`;
}


function renderStagnatieCard() {
  const container = document.getElementById('stagnatie-body');
  if (!container) return;
  const { perStatus, traject, gemeten, geblokkeerdOvergeslagen, opvolgingVerborgen } = buildTeLangInStatus();
  if (!gemeten) {
    container.innerHTML = '<p class="empty-note">Er zijn minstens twee meetdagen nodig om te kunnen zien hoe lang iets ergens staat. Plak de lijst een tweede dag; daarna vult dit zich vanzelf.</p>';
    return;
  }
  // Alleen de stand nog. De storingen zelf staan in de werklijst op Data, waar
  // ze naast alle andere redenen staan die om actie vragen; twee lijsten die
  // allebei "hier moet iets gebeuren" zeggen was precies het probleem.
  const vakken = normBalkHtml(perStatus, traject);
  const teLangTotaal = perStatus.reduce((n, p) => n + p.teLang, 0) + (traject ? traject.teLang : 0);
  const naar = isStaticExport
    ? ''
    : `<p class="muted small"><button type="button" class="btn-link" data-goto-werklijst="teLangTraject">Bekijk ze in de werklijst</button></p>`;
  container.innerHTML = vakken
    + (teLangTotaal > 0
        ? naar
        : '<p class="muted small">Alles blijft binnen de norm — zowel per status als over het hele traject.</p>')
    + blokkadeOvergeslagenHtml(geblokkeerdOvergeslagen)
    + opvolgingVerborgenHtml(opvolgingVerborgen);
}

/* ---------- Boxplot: de verdeling per stap ---------- */

// P50 en P90 zijn twee punten uit een verdeling; een boxplot is de verdeling
// zelf. Je ziet in één beeld waar het gros zit (de box), of dat scheef ligt
// (de streep zit niet in het midden), hoe ver het normale bereik loopt (de
// whiskers) en welke losse gevallen daarbuiten vallen (de punten). Precies het
// verschil tussen "het duurt hier lang" en "het duurt hier kort, op drie
// gevallen na" — en dat is een ander gesprek in het overleg.
//
// Alle afgeronde metingen tellen mee, en ze komen uit dezelfde bron als de
// getallen in de tabel erboven (buildStatusDuurStats), dus bij elke nieuwe
// plakactie schuift de plot mee zonder dat er iets bijgehouden hoeft te worden.
const MIN_METINGEN_BOX = 5;

// Whiskers volgens Tukey: tot de verste meting binnen anderhalve box-breedte.
// Wat daarbuiten ligt is geen meetfout maar een uitschieter, en die hoort
// zichtbaar te blijven als los punt — hem in de whisker meetrekken zou precies
// het beeld geven waar je vanaf wilde.
function boxplotVan(waarden) {
  if (!waarden || waarden.length < MIN_METINGEN_BOX) return null;
  const a = waarden.slice().sort((x, y) => x - y);
  const q1 = percentiel(a, 0.25);
  const mediaan = percentiel(a, 0.5);
  const q3 = percentiel(a, 0.75);
  const iqr = q3 - q1;
  const grensLaag = q1 - 1.5 * iqr;
  const grensHoog = q3 + 1.5 * iqr;
  const binnen = a.filter(x => x >= grensLaag && x <= grensHoog);
  return {
    n: a.length,
    q1, mediaan, q3,
    laag: binnen.length ? binnen[0] : a[0],
    hoog: binnen.length ? binnen[binnen.length - 1] : a[a.length - 1],
    uitschieters: a.filter(x => x < grensLaag || x > grensHoog),
    min: a[0],
    max: a[a.length - 1],
  };
}

function buildBoxplotRijen() {
  const { metingenPerStatus, overgeslagen, gatOvergeslagen } = buildStatusDuurStats();
  return OV_STATUS_ORDER.map(status => {
    const waarden = (metingenPerStatus && metingenPerStatus[status]) || [];
    return {
      key: status,
      label: status,
      waarden,
      box: boxplotVan(waarden),
      overgeslagen: (overgeslagen && overgeslagen[status]) || 0,
      gatOvergeslagen: (gatOvergeslagen && gatOvergeslagen[status]) || 0,
    };
  });
}

// Waar houdt de as op? Eén meting van zestig dagen naast negen van twee drukt
// alle boxen tot een streepje plat — dat is eerlijk en onleesbaar tegelijk.
// Vandaar de keuze: standaard tot het normale bereik (de whiskers), met de
// uitschieters daarbuiten als gemerkte punten op de rand zodat er niets
// stilletjes wegvalt, of de volledige schaal als je die wél wilt zien.
function boxplotAsMax(rijen, schaal) {
  let max = 1;
  rijen.forEach(r => {
    if (!r.box) return;
    max = Math.max(max, schaal === 'alles' ? r.box.max : r.box.hoog);
  });
  const ruim = max * 1.08;
  // Ronde stappen: onder de 10 per 1, daarboven per 5, 10 of 50.
  const stap = ruim <= 10 ? 1 : ruim <= 50 ? 5 : ruim <= 200 ? 10 : 50;
  return { max: Math.ceil(ruim / stap) * stap, stap };
}

// Staande boxen: dagen omhoog, de zes statussen naast elkaar in de volgorde
// van het werkproces. Dat leest als een tijdlijn van links naar rechts — je
// ziet meteen bij welke stap de boxen omhoog lopen — en de as heet gewoon
// "dagen", wat bij een liggende plot altijd even omdenken blijft.
const BOX_BREEDTE = 900;
const BOX_HOOGTE = 340;
const BOX_MARGE = { boven: 14, rechts: 16, onder: 52, links: 54 };
const BOX_MAX_BREEDTE = 64;

function renderBoxplotCard() {
  const container = document.getElementById('boxplot-body');
  if (!container) return;
  document.querySelectorAll('#boxplot-schaal button[data-boxplot-schaal]').forEach(b => {
    b.classList.toggle('active', b.dataset.boxplotSchaal === state.boxplotSchaal);
  });
  const knop = document.querySelector('.toggle-table[data-target="boxplot"]');
  if (knop) knop.textContent = state.boxplotViewMode === 'chart' ? 'Toon als tabel' : 'Toon als grafiek';

  const rijen = buildBoxplotRijen();
  if (rijen.every(r => !r.box)) {
    const meeste = Math.max(0, ...rijen.map(r => r.waarden.length));
    container.innerHTML = `<p class="empty-note">Nog te weinig afgeronde metingen voor een verdeling: er zijn er ${MIN_METINGEN_BOX} per stap nodig en de verste staat nu op ${meeste}. Elke keer dat een storing doorstroomt komt er een meting bij; deze plot vult zich vanzelf.</p>`
      + boxplotNoteHtml(rijen);
    return;
  }
  const kop = boxplotStaartKop(rijen);
  container.innerHTML = kop + (state.boxplotViewMode === 'table'
    ? boxplotTabelHtml(rijen)
    : boxplotSvgHtml(rijen) + boxplotLegendaHtml() + boxplotNoteHtml(rijen));
}

// De plot laat de scheefheid zien, maar alleen als je hem leest. Deze regel
// zegt het in woorden voor de status waar P50 en P90 het verst uit elkaar
// liggen: daar zit het probleem bij een paar gevallen en niet bij de hele bak.
//
// "Het verst uit elkaar" is een VERSCHIL in werkdagen, niet een verhouding.
// Daar stond eerst een sortering op P90/P50, en die wees stelselmatig de
// verkeerde stap aan: in werkdagen zijn dit kleine gehele getallen, dus de
// stap met mediaan 1 wint bijna altijd. Een stap van 1 → 4 dagen kreeg zo de
// kop boven een stap van 2 → 8, terwijl die tweede vier keer zoveel dagen
// kost. De verhouding blijft wel als drempel staan: zonder die eis zou
// 20 → 24 dagen ook "een staart" heten, terwijl daar de hele bak traag is.
const STAART_MIN_DAGEN = 2;
function boxplotStaartKop(rijen) {
  const scheef = rijen
    .filter(r => r.box && r.waarden.length >= MIN_METINGEN_P90)
    .map(r => {
      const a = r.waarden.slice().sort((x, y) => x - y);
      return { label: r.label, p50: percentiel(a, 0.5), p90: percentiel(a, 0.9) };
    })
    .filter(r => r.p50 > 0 && r.p90 / r.p50 >= STAART_RATIO && r.p90 - r.p50 >= STAART_MIN_DAGEN)
    .sort((a, b) => (b.p90 - b.p50) - (a.p90 - a.p50))[0];
  if (!scheef) return '';
  return `<p class="prognose-headline">Bij <strong>${esc(scheef.label)}</strong> zit het verschil vooral in de staart: de helft is er binnen ${dagenAfgerond(scheef.p50)} doorheen, maar één op de tien doet er ${dagenAfgerond(scheef.p90)} of langer over.</p>`;
}

function boxplotNoteHtml(rijen) {
  const zonder = rijen.filter(r => !r.box && r.waarden.length > 0);
  const leeg = rijen.filter(r => r.waarden.length === 0);
  const delen = [];
  if (zonder.length) delen.push(`${zonder.map(r => esc(r.label)).join(', ')} ${zonder.length === 1 ? 'heeft' : 'hebben'} nog minder dan ${MIN_METINGEN_BOX} afgeronde metingen — daar staan de losse punten getekend zonder box.`);
  if (leeg.length) delen.push(`${leeg.map(r => esc(r.label)).join(', ')} ${leeg.length === 1 ? 'heeft' : 'hebben'} nog geen enkele afgeronde meting.`);
  delen.push('Een meting ontstaat zodra een storing van status wisselt, dus de plot wordt vanzelf scherper naarmate je langer meet.');
  const gatWeg = rijen.reduce((sum, r) => sum + (r.gatOvergeslagen || 0), 0);
  if (gatWeg > 0) {
    delen.push(`${gatWeg === 1 ? 'Eén meting is' : `${gatWeg} metingen zijn`} weggelaten omdat de periode over een meetgat liep — dan is de duur geen feit maar een bovengrens. ${meetGatLink()}`);
  }
  const weg = rijen.reduce((sum, r) => sum + (r.overgeslagen || 0), 0);
  if (weg > 0) {
    delen.push(`${weg === 1 ? 'Eén meting is' : `${weg} metingen zijn`} weggelaten omdat de storing in die periode geblokkeerd stond (${esc(blokkadeUitgeslotenTekst())}) — dan meet je de wachttijd van iemand anders, niet die van dit team. ${blokkadeUitlegLink()}`);
  }
  return `<p class="muted small">${delen.join(' ')}</p>`;
}

function boxplotLegendaHtml() {
  return `<div class="box-legenda">
    <span class="box-legenda-item"><svg width="18" height="30" aria-hidden="true"><rect x="2" y="6" width="14" height="18" rx="3" class="box-vlak"></rect><line x1="2" y1="15" x2="16" y2="15" class="box-mediaan"></line></svg> box = de middelste helft (P25–P75), streep = P50</span>
    <span class="box-legenda-item"><svg width="18" height="30" aria-hidden="true"><line x1="9" y1="3" x2="9" y2="27" class="box-whisker"></line><line x1="4" y1="3" x2="14" y2="3" class="box-whisker"></line><line x1="4" y1="27" x2="14" y2="27" class="box-whisker"></line></svg> normale bereik</span>
    <span class="box-legenda-item"><svg width="18" height="30" aria-hidden="true"><circle cx="9" cy="15" r="4" class="box-punt"></circle></svg> uitschieter</span>
  </div>`;
}

function boxplotSvgHtml(rijen) {
  const { max, stap } = boxplotAsMax(rijen, state.boxplotSchaal);
  const plotB = BOX_BREEDTE - BOX_MARGE.links - BOX_MARGE.rechts;
  const plotH = BOX_HOOGTE - BOX_MARGE.boven - BOX_MARGE.onder;
  const bodem = BOX_MARGE.boven + plotH;
  // Nul onderaan, meer dagen omhoog: hoger is langer, zoals je het leest.
  const y = (waarde) => bodem - Math.min(plotH, (waarde / max) * plotH);
  const bandB = plotB / rijen.length;
  const boxB = Math.min(BOX_MAX_BREEDTE, bandB * 0.44);
  const midden = (i) => BOX_MARGE.links + bandB * (i + 0.5);

  let grid = '';
  for (let v = 0; v <= max + 0.001; v += stap) {
    const py = y(v);
    grid += `<line x1="${BOX_MARGE.links}" y1="${py}" x2="${BOX_MARGE.links + plotB}" y2="${py}" class="box-grid"></line>`
      + `<text x="${BOX_MARGE.links - 10}" y="${py + 4}" class="box-as-label" text-anchor="end">${v}</text>`;
  }

  const kolommen = rijen.map((r, i) => {
    const cx = midden(i);
    const x1 = cx - boxB / 2;
    // Statusnamen zijn te lang om naast elkaar te passen; over twee regels
    // afbreken op de spatie leest beter dan schuin zetten.
    const woorden = r.label.split(' ');
    const regel1 = woorden.length > 1 ? woorden[0] : r.label;
    const regel2 = woorden.length > 1 ? woorden.slice(1).join(' ') : '';
    const leeg = r.waarden.length === 0;
    const label = `<text x="${cx}" y="${bodem + 20}" text-anchor="middle" class="box-kolom-label${leeg ? ' box-kolom-label-leeg' : ''}">${esc(regel1)}</text>`
      + (regel2 ? `<text x="${cx}" y="${bodem + 32}" text-anchor="middle" class="box-kolom-label${leeg ? ' box-kolom-label-leeg' : ''}">${esc(regel2)}</text>` : '')
      + (leeg ? '' : `<text x="${cx}" y="${bodem + (regel2 ? 44 : 32)}" text-anchor="middle" class="box-kolom-n">n=${r.waarden.length}</text>`);

    if (!r.box) {
      // Te weinig voor een box: alleen de losse metingen als punten, zodat je
      // ziet dát er iets gemeten is. Welke stappen nog leeg zijn staat onder
      // de plot; dat hoeft niet ook nog dwars door het vlak.
      const punten = r.waarden.map(w => `<circle cx="${cx}" cy="${y(w)}" r="3.5" class="box-punt box-punt-los"></circle>`).join('');
      const tekst = leeg ? 'nog geen afgeronde metingen' : `${r.waarden.length} van de ${MIN_METINGEN_BOX} metingen die een box nodig heeft`;
      return `<g class="box-rij"><title>${esc(r.label)} — ${tekst}</title>${label}${punten}</g>`;
    }

    const b = r.box;
    const boxTop = y(b.q3);
    const boxH = Math.max(2, y(b.q1) - y(b.q3));
    const buiten = b.uitschieters.filter(w => w > max);
    const binnenBeeld = b.uitschieters.filter(w => w <= max);
    const randMerk = buiten.length
      ? `<text x="${cx}" y="${BOX_MARGE.boven - 2}" text-anchor="middle" class="box-buiten-label"><title>${buiten.length} uitschieter${buiten.length === 1 ? ' valt' : 's vallen'} buiten deze schaal, tot ${dagenAfgerond(b.max)} — kies "Inclusief uitschieters" om ze te zien</title>▲${buiten.length}</text>`
      : '';
    const titel = `${r.label} — ${b.n} metingen · P25 ${dagenAfgerond(b.q1)} · P50 ${dagenAfgerond(b.mediaan)} · P75 ${dagenAfgerond(b.q3)} · bereik ${dagenAfgerond(b.laag)}–${dagenAfgerond(b.hoog)}`
      + (b.uitschieters.length ? ` · ${b.uitschieters.length} uitschieter${b.uitschieters.length === 1 ? '' : 's'} tot ${dagenAfgerond(b.max)}` : '');

    return `<g class="box-rij"><title>${esc(titel)}</title>
      ${label}
      <line x1="${cx}" y1="${y(b.hoog)}" x2="${cx}" y2="${y(b.laag)}" class="box-whisker"></line>
      <line x1="${cx - boxB / 4}" y1="${y(b.hoog)}" x2="${cx + boxB / 4}" y2="${y(b.hoog)}" class="box-whisker"></line>
      <line x1="${cx - boxB / 4}" y1="${y(b.laag)}" x2="${cx + boxB / 4}" y2="${y(b.laag)}" class="box-whisker"></line>
      <rect x="${x1}" y="${boxTop}" width="${boxB}" height="${boxH}" rx="4" class="box-vlak"></rect>
      <line x1="${x1}" y1="${y(b.mediaan)}" x2="${x1 + boxB}" y2="${y(b.mediaan)}" class="box-mediaan"></line>
      ${binnenBeeld.map(w => `<circle cx="${cx}" cy="${y(w)}" r="4" class="box-punt"></circle>`).join('')}
      ${randMerk}
    </g>`;
  }).join('');

  return `<div class="box-scroll"><svg class="chart-svg boxplot-svg" viewBox="0 0 ${BOX_BREEDTE} ${BOX_HOOGTE}"
      style="width:100%;min-width:640px;height:${BOX_HOOGTE}px" role="img"
      aria-label="Boxplot van de doorlooptijd per status, in werkdagen">
    ${grid}
    <text x="14" y="${BOX_MARGE.boven + plotH / 2}" class="box-as-titel" text-anchor="middle"
          transform="rotate(-90 14 ${BOX_MARGE.boven + plotH / 2})">werkdagen</text>
    ${kolommen}
  </svg></div>`;
}

function boxplotTabelHtml(rijen) {
  const body = rijen.map(r => {
    if (!r.box) {
      return `<tr><td>${esc(r.label)}</td><td class="num">${r.waarden.length}</td>
        <td class="num muted" colspan="6">te weinig metingen (${MIN_METINGEN_BOX} nodig)</td></tr>`;
    }
    const b = r.box;
    return `<tr>
      <td>${esc(r.label)}</td>
      <td class="num">${b.n}</td>
      <td class="num">${dagenAfgerond(b.min)}</td>
      <td class="num">${dagenAfgerond(b.q1)}</td>
      <td class="num"><strong>${dagenAfgerond(b.mediaan)}</strong></td>
      <td class="num">${dagenAfgerond(b.q3)}</td>
      <td class="num">${dagenAfgerond(b.laag)}–${dagenAfgerond(b.hoog)}</td>
      <td class="num">${b.uitschieters.length === 0 ? '—' : `${b.uitschieters.length} tot ${dagenAfgerond(b.max)}`}</td>
    </tr>`;
  }).join('');
  return `<div class="table-scroll"><table>
    <thead><tr>
      <th>Status</th><th class="num">Metingen</th><th class="num">Kortste</th><th class="num">P25</th>
      <th class="num">P50</th><th class="num">P75</th><th class="num">Normale bereik</th>
      <th class="num">Uitschieters</th>
    </tr></thead>
    <tbody>${body}</tbody>
  </table></div>`;
}

// De regiotabs staan op de Data-tab, maar filteren ook alles op Prognose:
// doorlooptijden, verdeling, wat te lang onderweg is. Dat is bruikbaar — zo
// vergelijk je Leiden met Haarlem — maar het was onzichtbaar, en dan lijkt het
// alsof de cijfers zomaar veranderen. Nu staat erbij waar je naar kijkt.
function renderFilterNotitie() {
  const el = document.getElementById('prognose-filter-notitie');
  if (!el) return;
  const actief = state.activeFilter && state.activeFilter !== 'Totaal';
  el.classList.toggle('hidden', !actief);
  if (actief) {
    el.innerHTML = `Alles op deze pagina is gefilterd op <strong>${esc(regioGroupLabel(state.activeFilter))}</strong>, `
      + `volgens de regiokeuze op de Data-pagina. <button type="button" class="btn-link" id="prognose-filter-uit">Toon alle regio's</button>`;
    const knop = document.getElementById('prognose-filter-uit');
    if (knop) knop.addEventListener('click', () => { state.activeFilter = 'Totaal'; renderDashboardFromState(); });
  }
}

function renderPrognose(current) {
  renderFilterNotitie();
  renderTempoCard();
  renderMaandTempoCard();
  renderDoorstroomCard();
  renderBoxplotCard();
  renderOvergangenCard();
  renderStagnatieCard();
  renderLiggenblijversCard();
}

/* ---------- Historie: tijdlijn van één storing ---------- */

// Bouwt de levensloop van één storing uit alle snapshots. Bewust een lijst
// GEBEURTENISSEN en niet één regel per update: bij dagelijks bijwerken zou dat
// honderden identieke regels geven waarin de paar echte veranderingen wegvallen.
// Alleen wat er ánders is dan de vorige dag komt in de tijdlijn — dat is precies
// het verhaal dat de ISH-app niet kan vertellen.
function buildOrderTimeline(order) {
  const snaps = chronoSnapshots();
  const events = [];
  const statusDuur = {};
  let prev = null;
  let eersteDatum = null;
  let laatsteDatum = null;
  let opgelostOp = null;
  let statusSinds = null;
  let laatsteRecord = null;

  const sluitStatus = (tot) => {
    if (prev && prev.ovStatus && statusSinds) {
      const d = dagenTussen(statusSinds, tot);
      if (d > 0) statusDuur[prev.ovStatus] = (statusDuur[prev.ovStatus] || 0) + d;
    }
  };

  snaps.forEach(sn => {
    const s = sn.storingen.find(x => x.order === order);
    if (s) {
      if (!prev) {
        // Eerste keer gezien, of terug na eerder opgelost te zijn geweest.
        if (opgelostOp) {
          events.push({ datum: sn.week, kind: 'heropend', tekst: `Opnieuw in de lijst verschenen, ${dagenTekst(dagenTussen(opgelostOp, sn.week))} na het verdwijnen` });
          opgelostOp = null;
        } else {
          eersteDatum = sn.week;
          events.push({ datum: sn.week, kind: 'start', tekst: `Voor het eerst in de lijst${s.ovStatus ? ` — status ${s.ovStatus}` : ''}` });
        }
        statusSinds = sn.week;
      } else {
        if (s.ovStatus !== prev.ovStatus && (s.ovStatus || prev.ovStatus)) {
          const dagen = statusSinds ? dagenTussen(statusSinds, sn.week) : null;
          sluitStatus(sn.week);
          events.push({
            datum: sn.week, kind: 'status',
            tekst: `Status ${prev.ovStatus || 'onbekend'} → ${s.ovStatus || 'onbekend'}${dagen != null && prev.ovStatus ? ` (${dagenTekst(dagen)} op ${prev.ovStatus})` : ''}`,
          });
          statusSinds = sn.week;
        }
        if ((s.executionDateRaw || '') !== (prev.executionDateRaw || '')) {
          events.push({
            datum: sn.week, kind: 'datum',
            tekst: `Uitvoeringsdatum ${prev.executionDateRaw ? esc(prev.executionDateRaw) : 'onbekend'} → ${s.executionDateRaw ? esc(s.executionDateRaw) : 'onbekend'}`,
          });
        }
        if (s.overdue && !prev.overdue) {
          events.push({ datum: sn.week, kind: 'verlopen', tekst: 'Uiterste datum verstreken' });
        }
        if (s.gebiedscode && s.gebiedscode !== prev.gebiedscode) {
          events.push({ datum: sn.week, kind: 'gebied', tekst: `Gebiedscode ${prev.gebiedscode ? prev.gebiedscode + ' → ' : ''}${s.gebiedscode}` });
        }
      }
      laatsteDatum = sn.week;
      laatsteRecord = s;
      prev = s;
    } else if (prev) {
      sluitStatus(sn.week);
      opgelostOp = sn.week;
      events.push({
        datum: sn.week, kind: 'opgelost',
        tekst: `Niet meer in de lijst — opgelost na ${dagenTekst(dagenTussen(eersteDatum, sn.week))}`,
      });
      prev = null;
      statusSinds = null;
    }
  });

  // Nog open? Dan loopt de huidige status door tot vandaag/de laatste update.
  if (prev && statusSinds && laatsteDatum) sluitStatus(laatsteDatum);

  const open = !!prev;
  return {
    order,
    record: laatsteRecord,
    eersteDatum,
    laatsteDatum,
    opgelostOp: open ? null : opgelostOp,
    open,
    doorlooptijd: eersteDatum ? dagenTussen(eersteDatum, open ? laatsteDatum : opgelostOp) : null,
    statusDuur,
    events,
  };
}

// "1 dagen" leest als een tikfout en ondermijnt het vertrouwen in de rest van
// de getallen, dus enkelvoud/meervoud gaat overal via dit hulpje.
function dagenTekst(n) { return `${n} ${n === 1 ? 'dag' : 'dagen'}`; }

function orderLinkHtml(order) {
  return `<button type="button" class="order-link" data-order="${esc(order)}" title="Bekijk de tijdlijn van deze storing">${esc(order)}</button>`;
}

const TIMELINE_ICONS = {
  start: '📥', status: '🔄', datum: '📅', verlopen: '⚠️', gebied: '🗺️', opgelost: '✅', heropend: '🔁',
};

function openTimeline(order) {
  const modal = document.getElementById('timeline-modal');
  const body = document.getElementById('timeline-body');
  const title = document.getElementById('timeline-title');
  if (!modal || !body) return;

  const tl = buildOrderTimeline(order);
  // Een klantaanvraag komt ook in de tijdlijn terecht (hij staat immers in de
  // opgeslagen momenten), maar het is geen storing en heeft geen OV-status.
  const aanvraag = !!tl.record && isKlantaanvraag(tl.record);
  title.textContent = `${aanvraag ? 'Klantaanvraag' : 'Storing'} ${order}`;

  if (!tl.record) {
    body.innerHTML = '<p class="empty-note">Deze storing komt in geen enkele opgeslagen update voor.</p>';
  } else {
    const r = tl.record;
    const blok = ovBlockStatusOf(order);
    const statusRegels = Object.keys(tl.statusDuur)
      .sort((a, b) => tl.statusDuur[b] - tl.statusDuur[a])
      .map(st => `<li><span>${esc(st)}</span><strong>${tl.statusDuur[st]} dgn</strong></li>`)
      .join('');

    body.innerHTML = `
      <dl class="timeline-meta">
        <div><dt>Adres</dt><dd>${esc(r.street)}, ${esc(r.postcode)} ${esc(r.city)}</dd></div>
        <div><dt>Type</dt><dd>${esc(r.type)}</dd></div>
        <div><dt>Asset</dt><dd>${esc(r.asset)}${r.assetType ? ' ' + esc(r.assetType) : ''}</dd></div>
        <div><dt>Gebied</dt><dd>${r.gebiedscode ? esc(r.gebiedscode) : '—'}</dd></div>
        ${aanvraag ? '' : `<div><dt>Status</dt><dd>${tl.open ? ovStatusPillHtml(r) : '<span class="status-pill">Opgelost</span>'}</dd></div>`}
        <div><dt>Blokkade</dt><dd>${blok.reason ? esc(OV_BLOCK_REASON_LABELS[blok.reason]) + (blok.note ? ` — ${esc(blok.note)}` : '') : '—'}</dd></div>
        <div><dt>Eerst gezien</dt><dd>${esc(tl.eersteDatum)}</dd></div>
        <div><dt>${tl.open ? 'Open sinds' : 'Opgelost op'}</dt><dd>${tl.open ? `${dagenTekst(tl.doorlooptijd)}` : `${esc(tl.opgelostOp)} (${dagenTekst(tl.doorlooptijd)})`}</dd></div>
      </dl>
      ${statusRegels ? `<h3 class="timeline-subhead">Tijd per status</h3><ul class="timeline-statuslist">${statusRegels}</ul>` : ''}
      <h3 class="timeline-subhead">Verloop</h3>
      <ol class="timeline-list">
        ${tl.events.map(e => `
          <li class="timeline-event timeline-${e.kind}">
            <span class="timeline-icon" aria-hidden="true">${TIMELINE_ICONS[e.kind] || '•'}</span>
            <span class="timeline-date">${esc(e.datum)}</span>
            <span class="timeline-text">${e.tekst}</span>
          </li>`).join('')}
      </ol>
      ${tl.events.length <= 1 ? '<p class="muted small">Sinds deze storing in beeld kwam is er niets aan veranderd.</p>' : ''}`;
  }

  if (typeof modal.showModal === 'function') { if (!modal.open) modal.showModal(); }
  else modal.setAttribute('open', '');
}

/* ---------- Historie: zoeken over alle updates ---------- */

// Eén regel per ordernummer over de hele historie heen, inclusief storingen die
// allang opgelost zijn. Dit is waar de zoekbalk op het Data-tabblad niet bij kan:
// die filtert alleen de huidige lijst.
// Eén regel per ordernummer, gedeeld door de zoekfunctie én de herhaallocaties
// zodat die twee onmogelijk uit elkaar kunnen lopen.
//
// De looptijd van een opgeloste storing loopt tot de update waarin 'ie voor het
// eerst wég was, niet tot de laatste waarin 'ie er nog stond. Het oplossen
// gebeurde ergens tussen die twee updates in, en de eerste-keer-weg-datum is
// dezelfde keuze die de doorlooptijd-kaart al maakt (zie resolvedDurations) —
// zouden we hier de laatst-geziene datum nemen, dan noemden twee kaarten in
// hetzelfde dashboard een andere doorlooptijd voor dezelfde storing.
// alles=true neemt óók de regels mee die nergens meetellen: klantaanvragen,
// types buiten het type-filter, en LS storing/schade zonder markering. Voor een
// telling zou dat fout zijn, maar de historie is geen telling — die moet de
// vraag "wat weten we over dit ordernummer" kunnen beantwoorden. Zonder deze
// optie was een geplakte regel die buiten het filter viel nergens meer terug te
// vinden, terwijl de gegevens gewoon bewaard waren.
function buildOrderIndex(alles) {
  const snaps = chronoSnapshots();
  const index = new Map();
  const kies = alles ? (lijst => lijst) : typeFiltered;
  snaps.forEach(sn => {
    const aanwezig = new Set();
    kies(sn.storingen).forEach(s => {
      aanwezig.add(s.order);
      let e = index.get(s.order);
      if (!e) {
        e = { order: s.order, eerst: sn.week, laatstGezien: sn.week, opgelostOp: null, record: s };
        index.set(s.order, e);
      }
      // Terug na eerder verdwenen te zijn: dan telt 'ie weer als open.
      e.opgelostOp = null;
      e.laatstGezien = sn.week;
      e.record = s;
    });
    index.forEach(e => {
      if (!e.opgelostOp && !aanwezig.has(e.order) && e.laatstGezien < sn.week) e.opgelostOp = sn.week;
    });
  });

  return Array.from(index.values()).map(e => {
    const open = !e.opgelostOp;
    return {
      order: e.order,
      city: e.record.city,
      street: e.record.street,
      postcode: e.record.postcode,
      asset: e.record.asset,
      assetType: e.record.assetType,
      type: e.record.type,
      gebiedscode: e.record.gebiedscode || '',
      ovStatus: e.record.ovStatus || '',
      eerst: e.eerst,
      laatst: open ? e.laatstGezien : e.opgelostOp,
      open,
      // Telt deze regel mee in de werkvoorraad? In de historie staan ook
      // regels die dat niet doen (klantaanvraag, type buiten het filter, LS
      // zonder markering); die moeten vindbaar zijn, maar wel herkenbaar.
      telt: telAlsStoring(e.record),
      soort: e.record.soort || 'storing',
      looptijd: dagenTussen(e.eerst, open ? e.laatstGezien : e.opgelostOp),
    };
  });
}

// Waarom telt een regel niet mee? Precies benoemen is hier het punt: "staat er
// wel, telt niet mee" zonder reden zou net zo verwarrend zijn als hem weglaten.
function nietGeteldReden(r) {
  if (r.soort === 'klantaanvraag') return 'klantaanvraag';
  if (!state.typeWhitelist.includes(r.type)) return 'type buiten het filter';
  return 'telt niet mee';
}

const HISTORIE_COLUMNS = [
  { key: 'order', label: 'Order', cell: r => `<td>${orderLinkHtml(r.order)}${r.telt ? '' : ` <span class="badge badge-niet-geteld" title="Staat wel in de opgeslagen gegevens, maar telt niet mee in de werkvoorraad">${esc(nietGeteldReden(r))}</span>`}</td>` },
  { key: 'city', label: 'Plaats', cell: r => `<td>${esc(r.city)}</td>` },
  { key: 'street', label: 'Adres', cell: r => `<td>${esc(r.street)}, ${esc(r.postcode)}</td>` },
  { key: 'asset', label: 'Asset', cell: r => `<td>${esc(r.asset)}${r.assetType ? ' ' + esc(r.assetType) : ''}</td>` },
  { key: 'gebiedscode', label: 'Gebied', cell: r => `<td>${r.gebiedscode ? esc(r.gebiedscode) : '—'}</td>` },
  { key: 'eerst', label: 'Eerst gezien', cell: r => `<td>${esc(r.eerst)}</td>` },
  { key: 'open', label: 'Stand', cell: r => `<td>${r.open ? '<span class="ov-status-pill ov-status-nieuw">Open</span>' : `<span class="status-pill">Opgelost ${esc(r.laatst)}</span>`}</td>` },
  { key: 'looptijd', label: 'Looptijd', num: true, cell: r => `<td class="num">${r.looptijd} dgn${r.open ? ' <span class="muted small">(loopt)</span>' : ''}</td>` },
];

function renderHistorieSearch() {
  const container = document.getElementById('historie-body');
  const summary = document.getElementById('historie-summary');
  if (!container) return;

  const alle = buildOrderIndex(true);
  if (summary) {
    const opgelost = alle.filter(r => !r.open).length;
    const nietGeteld = alle.filter(r => !r.telt).length;
    summary.textContent = alle.length === 0
      ? ''
      : `${alle.length} regels in de historie, waarvan ${opgelost} opgelost en ${alle.length - opgelost} nu open.`
        + (nietGeteld ? ` Hiervan tellen er ${nietGeteld} niet mee in de werkvoorraad; die staan er met de reden bij.` : '');
  }

  const q = (state.historieQuery || '').trim().toLowerCase();
  if (q.length < 2) {
    // Zonder zoekterm was deze kaart leeg, en daarmee het hele tabblad bij
    // binnenkomst. Standaard tonen we daarom de laatst opgeloste storingen:
    // dat is meteen bruikbaar ("wat is er de afgelopen tijd afgerond") en het
    // laat zien welke vorm de zoekresultaten hebben.
    const recent = alle.filter(r => !r.open).sort((a, b) => b.laatst.localeCompare(a.laatst)).slice(0, 10);
    if (recent.length === 0) {
      container.innerHTML = '<p class="empty-note">Nog geen opgeloste storingen in de historie. Zoek hierboven op ordernummer, straat, plaats, postcode of assetnummer.</p>';
      return;
    }
    container.innerHTML = '<p class="muted small">Laatst opgeloste storingen — of zoek hierboven om iets specifieks terug te vinden.</p>';
    const tabel = document.createElement('div');
    container.appendChild(tabel);
    renderFullTable(tabel, recent, HISTORIE_COLUMNS, { key: 'laatst', dir: -1 });
    return;
  }
  const treffers = alle.filter(r => [r.order, r.city, r.street, r.postcode, r.asset].some(v => (v || '').toLowerCase().includes(q)));
  if (treffers.length === 0) {
    container.innerHTML = '<p class="empty-note">Niets gevonden in de opgeslagen historie.</p>';
    return;
  }
  const sorted = sortByState(treffers, state.historieSortState);
  renderFullTable(container, sorted, HISTORIE_COLUMNS, state.historieSortState);
}

/* ---------- Historie: recidive / herhaallocaties ---------- */

// Plekken waar het steeds opnieuw misgaat. Elke storing telt één keer mee (op
// zijn ordernummer), toegeschreven aan de plek waar 'ie het eerst gezien werd.
// De waarde zit niet in "waar komen veel storingen vandaan" — dat is vooral een
// functie van hoeveel netwerk er ligt — maar in herhaling op dezelfde plek: dat
// wijst op iets structureels in plaats van pech. Vandaar de gemiddelde tussentijd
// als aparte kolom: vier storingen in tien jaar is iets anders dan vier in een
// half jaar, en dat verschil zie je niet aan het aantal alleen.
// De adresregel uit de bron is "Breestraat 40" — straatnaam MET huisnummer.
// Op dat veld groeperen betekent dat twee storingen even verderop in dezelfde
// straat als twee losse locaties tellen, waardoor er praktisch nooit herhaling
// gevonden wordt. Daarom het huisnummer (met eventuele toevoeging of
// bis-nummer) van het eind af halen. Een leidend getal blijft staan, zodat
// "1e Binnenvestgracht 5" netjes "1e Binnenvestgracht" wordt.
function straatZonderHuisnummer(street) {
  if (!street) return 'Onbekend';
  const zonder = street.replace(/\s+\d+\s*[a-zA-Z]?(\s*[-\/]\s*\d+\s*[a-zA-Z]?)?\s*$/, '').trim();
  return zonder || street.trim();
}

// Samenvatting per plaats: hoeveel straten daar meer dan één storing hadden,
// hoeveel storingen daarmee gemoeid zijn, en welk deel van alle storingen in
// die plaats dat is. Dat laatste is het eigenlijke signaal — twintig
// herhaalstoringen in een grote plaats zegt iets anders dan twintig in een dorp.
// Gebaseerd op de straat-indeling, want dat is de plek waar een monteur naartoe
// gaat; per asset zou dezelfde straat met twee verschillende masten niet als
// herhaling tellen.
/* ---------- Dubbele meldingen over de hele meetperiode ---------- */

// "Hoe vaak komt het voor dat één storing twee keer wordt gemeld?" is een
// vraag over de kwaliteit van de Instandhoudingsapp, en daar hoort een getal
// bij dat je kunt terugkoppelen.
//
// Het onderscheid dat hier alles bepaalt, en dat je niet mag laten vervagen:
//
//   DUBBEL     twee orders op hetzelfde adres die TEGELIJK openstonden. Dan
//              beschrijven ze vrijwel zeker hetzelfde kapotte ding, en is er
//              dus twee keer werk aangemaakt voor één probleem.
//   HERHALING  twee orders op hetzelfde adres ná elkaar. Dat is geen dubbele
//              melding maar een plek die opnieuw stuk gaat — en dat staat al
//              in Herhaallocaties.
//
// Als je die twee op één hoop gooit krijg je een getal dat veel te hoog is en
// dat bij navraag niet standhoudt. Vandaar dat hier alleen overlappende
// perioden tellen.
//
// Binnen een dubbele melding is er nog een gradatie die uitmaakt:
//   - zelfde asset      -> zo goed als zeker twee keer hetzelfde object
//   - andere asset      -> twee aparte objecten op één adres (twee masten),
//                          dus geen fout maar wel samen in te plannen
const DUBBEL_MIN_OVERLAP_DAGEN = 0;

function buildDubbeleMeldingen() {
  const alle = buildOrderIndex().filter(r => r.telt);
  const perAdres = new Map();
  alle.forEach(r => {
    const sleutel = adresSleutel(r);
    if (!sleutel) return;
    let g = perAdres.get(sleutel);
    if (!g) {
      g = { sleutel, city: r.city, street: r.street, postcode: r.postcode, gebiedscode: r.gebiedscode || '', orders: [] };
      perAdres.set(sleutel, g);
    }
    g.orders.push(r);
    if (!g.gebiedscode && r.gebiedscode) g.gebiedscode = r.gebiedscode;
  });

  const groepen = [];
  perAdres.forEach(g => {
    if (g.orders.length < 2) return;
    const orders = g.orders.slice().sort((a, b) => a.eerst.localeCompare(b.eerst));

    // Alle paren die elkaar in de tijd overlappen. Bewust paren en niet
    // "de hele groep", want op een adres met drie storingen over twee jaar
    // kunnen er twee overlappen en de derde los staan.
    const paren = [];
    for (let i = 0; i < orders.length; i++) {
      for (let j = i + 1; j < orders.length; j++) {
        const a = orders[i], b = orders[j];
        if (a.eerst > b.laatst || b.eerst > a.laatst) continue;
        const start = a.eerst > b.eerst ? a.eerst : b.eerst;
        const eind = a.laatst < b.laatst ? a.laatst : b.laatst;
        const dagen = Math.max(0, dagenTussen(start, eind));
        if (dagen < DUBBEL_MIN_OVERLAP_DAGEN) continue;
        paren.push({ a, b, van: start, tot: eind, dagen, zelfdeAsset: !!a.asset && a.asset === b.asset });
      }
    }
    if (paren.length === 0) return;

    // De betrokken orders: alleen die daadwerkelijk in een overlappend paar
    // zitten, niet alles wat ooit op dit adres stond.
    const betrokken = new Map();
    paren.forEach(p => { betrokken.set(p.a.order, p.a); betrokken.set(p.b.order, p.b); });
    const lijst = Array.from(betrokken.values()).sort((a, b) => a.eerst.localeCompare(b.eerst));
    const zelfdeAsset = paren.some(p => p.zelfdeAsset);

    groepen.push({
      sleutel: g.sleutel,
      city: g.city,
      street: g.street,
      postcode: g.postcode,
      gebiedscode: g.gebiedscode || '—',
      regio: regioGroupLabel(regioGroupOf({ gebiedscode: g.gebiedscode })),
      orders: lijst,
      aantal: lijst.length,
      paren,
      zelfdeAsset,
      langsteOverlap: Math.max(...paren.map(p => p.dagen)),
      eerste: lijst[0].eerst,
      laatste: lijst.reduce((m, o) => (o.laatst > m ? o.laatst : m), lijst[0].laatst),
      nogOpen: lijst.filter(o => o.open).length,
    });
  });

  groepen.sort((a, b) => (b.zelfdeAsset ? 1 : 0) - (a.zelfdeAsset ? 1 : 0)
    || b.aantal - a.aantal
    || b.laatste.localeCompare(a.laatste));

  const totaalGezien = alle.length;
  const betrokkenOrders = groepen.reduce((n, g) => n + g.aantal, 0);
  return {
    gemeten: totaalGezien > 0,
    groepen,
    totaalGezien,
    adressen: groepen.length,
    betrokkenOrders,
    zelfdeAssetGroepen: groepen.filter(g => g.zelfdeAsset).length,
    aandeel: totaalGezien > 0 ? betrokkenOrders / totaalGezien : 0,
    periodeVan: alle.length ? alle.reduce((m, o) => (o.eerst < m ? o.eerst : m), alle[0].eerst) : null,
    periodeTot: alle.length ? alle.reduce((m, o) => (o.laatst > m ? o.laatst : m), alle[0].laatst) : null,
  };
}

function renderDubbeleMeldingenCard() {
  const el = document.getElementById('dubbel-body');
  if (!el) return;
  const o = buildDubbeleMeldingen();
  const teller = document.getElementById('dubbel-count');
  if (teller) teller.textContent = o.adressen ? String(o.adressen) : '';

  if (!o.gemeten) {
    el.innerHTML = '<p class="empty-note">Nog niets gemeten — plak eerst een lijst op Invoer.</p>';
    return;
  }
  if (o.adressen === 0) {
    el.innerHTML = `<p class="all-clear"><span class="all-clear-icon" aria-hidden="true">🎉</span>Geen enkel adres had in deze periode twee storingen tegelijk openstaan, over ${o.totaalGezien} storingen.</p>`;
    return;
  }

  const pct = Math.round(o.aandeel * 1000) / 10;
  const kop = `<p class="prognose-headline">Sinds ${esc(fmtDag(o.periodeVan, true))} ${o.adressen === 1 ? 'is er <strong>1 adres</strong>' : `zijn er <strong>${o.adressen} adressen</strong>`} geweest waar twee of meer storingen <strong>tegelijk</strong> openstonden. Daar ${o.betrokkenOrders === 1 ? 'hoorde 1 storing' : `hoorden ${o.betrokkenOrders} storingen`} bij: <strong>${pct}%</strong> van alle ${o.totaalGezien} storingen die we in die tijd hebben gezien.</p>`
    + (o.zelfdeAssetGroepen > 0
        ? `<p class="prognose-headline">Bij <strong class="prognose-bad">${o.zelfdeAssetGroepen}</strong> daarvan ging het om <strong>hetzelfde assetnummer</strong> — dan beschrijven de orders vrijwel zeker hetzelfde kapotte object en is er twee keer werk aangemaakt voor één probleem.</p>`
        : `<p class="muted small">Nergens ging het om hetzelfde assetnummer: steeds verschillende objecten op één adres. Dat is geen dubbele melding, maar wel werk dat je in één rit kunt meenemen.</p>`);

  const rijen = o.groepen.map(g => {
    const orders = g.orders.map(x => `${orderLinkHtml(x.order)}${x.open ? ' <span class="badge">nog open</span>' : ''}`).join(' ');
    return `<tr${g.zelfdeAsset ? ' class="row-alert"' : ''}>
      <td>${esc(g.street)}${g.postcode ? `, ${esc(g.postcode)}` : ''}</td>
      <td>${esc(g.city)}</td>
      <td>${esc(g.regio)}</td>
      <td>${g.zelfdeAsset ? '<strong class="prognose-bad">zelfde asset</strong>' : '<span class="muted">andere assets</span>'}</td>
      <td class="num">${g.aantal}</td>
      <td class="num">${g.langsteOverlap}</td>
      <td>${esc(fmtDag(g.eerste, true))}</td>
      <td>${orders}</td>
    </tr>`;
  }).join('');

  el.innerHTML = kop + `
    <div class="table-scroll">
      <table>
        <thead><tr>
          <th>Adres</th><th>Plaats</th><th>Regio</th><th>Asset</th>
          <th class="num">Orders</th><th class="num">Dagen samen open</th><th>Eerst gezien</th><th>Ordernummers</th>
        </tr></thead>
        <tbody>${rijen}</tbody>
      </table>
    </div>
    <p class="muted small">"Dagen samen open" is de langste periode waarin twee van deze orders tegelijk openstonden. Klik een ordernummer voor de volledige tijdlijn. Adressen worden vergeleken zoals ze in de Instandhoudingsapp staan, inclusief huisnummer en postcode — staat hetzelfde adres twee keer verschillend geschreven, dan ziet deze lijst dat niet.</p>`;
}

// Een bericht dat zonder bewerken door kan naar de bouwers van de applicatie.
// Geen namen, wel adressen: zonder adres kunnen zij een dubbele melding niet
// terugvinden, en het gaat hier juist om die adressen.
function buildDubbeleMeldingenText() {
  const o = buildDubbeleMeldingen();
  if (!o.gemeten || o.adressen === 0) {
    return 'In de gemeten periode zijn er geen adressen gevonden waar twee storingen tegelijk openstonden.';
  }
  const pct = Math.round(o.aandeel * 1000) / 10;
  const regels = [
    `Dubbele meldingen op hetzelfde adres — periode ${fmtDag(o.periodeVan, true)} t/m ${fmtDag(o.periodeTot, true)}`,
    '',
    `${o.adressen} adressen hadden twee of meer storingen tegelijk openstaan.`,
    `Daar hoorden ${o.betrokkenOrders} storingen bij, oftewel ${pct}% van alle ${o.totaalGezien} storingen in die periode.`,
    `Bij ${o.zelfdeAssetGroepen} daarvan ging het om hetzelfde assetnummer; dan is vrijwel zeker twee keer werk aangemaakt voor hetzelfde object.`,
    '',
    'Per adres:',
  ];
  o.groepen.forEach(g => {
    regels.push(`- ${g.street}${g.postcode ? ', ' + g.postcode : ''} ${g.city} (${g.regio})`
      + ` — ${g.aantal} orders, ${g.zelfdeAsset ? 'ZELFDE asset' : 'verschillende assets'},`
      + ` langst ${g.langsteOverlap} dagen tegelijk open`);
    g.orders.forEach(x => {
      regels.push(`    ${x.order} | ${x.type} | asset ${x.asset || '—'} | ${fmtDag(x.eerst, true)} t/m ${x.open ? 'nu nog open' : fmtDag(x.laatst, true)}`);
    });
  });
  regels.push('', 'Alleen orders die elkaar in de tijd overlappen tellen mee; twee storingen ná elkaar op hetzelfde adres zijn geen dubbele melding maar een herhaling.');
  return regels.join('\n');
}

function buildRecidivePerPlaats() {
  const alle = buildOrderIndex();
  const totaalPerPlaats = {};
  alle.forEach(r => {
    const stad = r.city || 'Onbekend';
    totaalPerPlaats[stad] = (totaalPerPlaats[stad] || 0) + 1;
  });

  const perPlaats = new Map();
  buildRecidiveStats('straat').forEach(g => {
    let p = perPlaats.get(g.city);
    if (!p) {
      p = { key: g.city, plaats: g.city, regios: new Set(), plekken: 0, storingen: 0, nuOpen: 0, tussentijden: [], doorlooptijden: [], straten: [] };
      perPlaats.set(g.city, p);
    }
    p.plekken++;
    p.storingen += g.aantal;
    p.nuOpen += g.nuOpen;
    if (g.tussentijd != null) p.tussentijden.push(g.tussentijd);
    if (g.doorlooptijd != null) p.doorlooptijden.push(g.doorlooptijd);
    if (g.gebiedscode && g.gebiedscode !== '—') p.regios.add(regioGroupOf({ gebiedscode: g.gebiedscode }));
    p.straten.push(g);
  });

  const gem = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
  return Array.from(perPlaats.values()).map(p => ({
    key: p.key,
    plaats: p.plaats,
    regio: p.regios.size ? sortByGroupOrder(Array.from(p.regios)).map(regioGroupLabel).join(' + ') : '—',
    plekken: p.plekken,
    aantal: p.storingen,
    totaalPlaats: totaalPerPlaats[p.plaats] || p.storingen,
    aandeel: totaalPerPlaats[p.plaats] ? p.storingen / totaalPerPlaats[p.plaats] : null,
    nuOpen: p.nuOpen,
    tussentijd: gem(p.tussentijden),
    doorlooptijd: gem(p.doorlooptijden),
    straten: p.straten,
  }));
}

const RECIDIVE_COLUMNS_PLAATS = [
  { key: 'plaats', label: 'Plaats', cell: r => recidiveSleutelCel(r, r.plaats) },
  { key: 'regio', label: 'Regio', cell: r => `<td>${esc(r.regio)}</td>` },
  { key: 'plekken', label: 'Herhaalplekken', num: true, cell: r => `<td class="num"><strong>${r.plekken}</strong></td>` },
  { key: 'aantal', label: 'Storingen daarop', num: true, cell: r => `<td class="num">${r.aantal}</td>` },
  { key: 'aandeel', label: 'Aandeel in plaats', num: true, cell: r => `<td class="num">${r.aandeel == null ? '—' : Math.round(r.aandeel * 100) + '%'}</td>` },
  { key: 'nuOpen', label: 'Nu open', num: true, cell: r => `<td class="num">${r.nuOpen}</td>` },
  { key: 'tussentijd', label: 'Gem. tussentijd', num: true, cell: r => `<td class="num">${r.tussentijd == null ? '—' : Math.round(r.tussentijd) + ' dgn'}</td>` },
  { key: 'doorlooptijd', label: 'Gem. doorlooptijd', num: true, cell: r => `<td class="num">${r.doorlooptijd == null ? '—' : r.doorlooptijd.toFixed(0) + ' dgn'}</td>` },
];

function recidivePlaatsDetailHtml(r) {
  const rijen = r.straten.slice().sort((a, b) => b.aantal - a.aantal || a.street.localeCompare(b.street)).map(g => `<tr>
    <td>${esc(g.street)}</td>
    <td>${esc(g.gebiedscode)}</td>
    <td class="num">${g.aantal}</td>
    <td class="num">${g.adressen}</td>
    <td class="num">${g.tussentijd == null ? '—' : Math.round(g.tussentijd) + ' dgn'}</td>
    <td>${esc(g.eerste)}</td>
    <td>${esc(g.laatste)}</td>
    <td class="num">${g.nuOpen}</td>
  </tr>`).join('');
  return `<div class="recidive-detail">
      <p class="muted small">Straten in ${esc(r.plaats)} met twee of meer storingen. Wissel naar "Per straat" voor de losse orders per plek.</p>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Straat</th><th>Gebied</th><th class="num">Storingen</th><th class="num">Adressen</th><th class="num">Gem. tussentijd</th><th>Eerste</th><th>Laatste</th><th class="num">Nu open</th></tr></thead>
          <tbody>${rijen}</tbody>
        </table>
      </div>
    </div>`;
}

function buildRecidiveStats(mode) {
  const groepen = new Map();
  buildOrderIndex().forEach(r => {
    const straat = straatZonderHuisnummer(r.street);
    const key = mode === 'asset' ? (r.asset || '') : `${r.city || 'Onbekend'}|||${straat}`;
    if (!key || key === '|||') return;
    let g = groepen.get(key);
    if (!g) {
      g = { key, city: r.city || 'Onbekend', street: straat, asset: r.asset || '—', assetType: r.assetType || '', gebiedscode: r.gebiedscode || '', orders: [], adressen: new Set() };
      groepen.set(key, g);
    }
    g.orders.push(r);
    g.adressen.add(r.street || '');
    if (!g.gebiedscode && r.gebiedscode) g.gebiedscode = r.gebiedscode;
  });

  return Array.from(groepen.values())
    .filter(g => g.orders.length >= 2)
    .map(g => {
      const data = g.orders.slice().sort((a, b) => b.eerst.localeCompare(a.eerst));
      const opEerst = data.slice().sort((a, b) => a.eerst.localeCompare(b.eerst));
      const eerste = opEerst[0].eerst;
      const laatste = opEerst[opEerst.length - 1].eerst;
      const spanDagen = dagenTussen(eerste, laatste);
      const afgerond = data.filter(o => !o.open);
      return {
        key: g.key,
        city: g.city,
        street: g.street,
        asset: g.asset,
        assetType: g.assetType,
        gebiedscode: g.gebiedscode || '—',
        aantal: data.length,
        adressen: g.adressen.size,
        eerste,
        laatste,
        // Gemiddelde tijd tussen twee opeenvolgende storingen op deze plek.
        tussentijd: data.length > 1 ? spanDagen / (data.length - 1) : null,
        nuOpen: data.filter(o => o.open).length,
        doorlooptijd: afgerond.length ? afgerond.reduce((sum, o) => sum + o.looptijd, 0) / afgerond.length : null,
        storingen: data,
      };
    });
}

// De sleutelkolom is een knop: die klapt de onderliggende storingen uit. Zonder
// die lijst zie je wél dát een plek drie keer is gestoord, maar niet welke
// storingen dat waren — en juist dat bepaalt of er iets structureel aan de hand
// is of dat het drie losse toevalligheden zijn.
function recidiveSleutelCel(r, tekst) {
  const open = state.recidiveOpen.has(r.key);
  return `<td><button type="button" class="recidive-toggle${open ? ' open' : ''}" data-recidive-key="${esc(r.key)}"`
    + ` aria-expanded="${open}" title="${open ? 'Storingen verbergen' : 'Bekijk de storingen op deze plek'}">`
    + `<span class="recidive-caret" aria-hidden="true">${open ? '▾' : '▸'}</span>${esc(tekst)}</button></td>`;
}

function recidiveDetailHtml(r) {
  const rijen = r.storingen.map(s => `<tr>
    <td>${orderLinkHtml(s.order)}</td>
    <td>${esc(s.street)}, ${esc(s.postcode)}</td>
    <td>${isMastGeenSpanning(s) ? '<span class="badge">mast geen spanning</span>' : esc(s.type)}</td>
    <td>${esc(s.asset)}${s.assetType ? ' ' + esc(s.assetType) : ''}</td>
    <td>${esc(s.eerst)}</td>
    <td>${s.open ? '<span class="ov-status-pill ov-status-nieuw">Nog open</span>' : `<span class="status-pill">Opgelost ${esc(s.laatst)}</span>`}</td>
    <td class="num">${s.looptijd} dgn</td>
  </tr>`).join('');
  return `<div class="recidive-detail">
      <p class="muted small">Alle storingen op deze plek, nieuwste eerst. Klik een ordernummer voor de volledige tijdlijn.</p>
      <div class="table-scroll">
        <table>
          <thead><tr><th>Order</th><th>Adres</th><th>Type</th><th>Asset</th><th>Eerst gezien</th><th>Stand</th><th class="num">Looptijd</th></tr></thead>
          <tbody>${rijen}</tbody>
        </table>
      </div>
    </div>`;
}

const RECIDIVE_COLUMNS_STRAAT = [
  { key: 'city', label: 'Plaats', cell: r => `<td>${esc(r.city)}</td>` },
  { key: 'street', label: 'Straat', cell: r => recidiveSleutelCel(r, r.street) },
  { key: 'gebiedscode', label: 'Gebied', cell: r => `<td>${esc(r.gebiedscode)}</td>` },
  { key: 'aantal', label: 'Storingen', num: true, cell: r => `<td class="num"><strong>${r.aantal}</strong></td>` },
  { key: 'adressen', label: 'Adressen', num: true, cell: r => `<td class="num">${r.adressen}</td>` },
  { key: 'tussentijd', label: 'Gem. tussentijd', num: true, cell: r => `<td class="num">${r.tussentijd == null ? '—' : Math.round(r.tussentijd) + ' dgn'}</td>` },
  { key: 'eerste', label: 'Eerste', cell: r => `<td>${esc(r.eerste)}</td>` },
  { key: 'laatste', label: 'Laatste', cell: r => `<td>${esc(r.laatste)}</td>` },
  { key: 'nuOpen', label: 'Nu open', num: true, cell: r => `<td class="num">${r.nuOpen}</td>` },
  { key: 'doorlooptijd', label: 'Gem. doorlooptijd', num: true, cell: r => `<td class="num">${r.doorlooptijd == null ? '—' : r.doorlooptijd.toFixed(0) + ' dgn'}</td>` },
];

const RECIDIVE_COLUMNS_ASSET = [
  { key: 'asset', label: 'Asset', cell: r => recidiveSleutelCel(r, r.asset + (r.assetType ? ' ' + r.assetType : '')) },
  { key: 'city', label: 'Plaats', cell: r => `<td>${esc(r.city)}</td>` },
  { key: 'gebiedscode', label: 'Gebied', cell: r => `<td>${esc(r.gebiedscode)}</td>` },
  { key: 'aantal', label: 'Storingen', num: true, cell: r => `<td class="num"><strong>${r.aantal}</strong></td>` },
  { key: 'tussentijd', label: 'Gem. tussentijd', num: true, cell: r => `<td class="num">${r.tussentijd == null ? '—' : Math.round(r.tussentijd) + ' dgn'}</td>` },
  { key: 'eerste', label: 'Eerste', cell: r => `<td>${esc(r.eerste)}</td>` },
  { key: 'laatste', label: 'Laatste', cell: r => `<td>${esc(r.laatste)}</td>` },
  { key: 'nuOpen', label: 'Nu open', num: true, cell: r => `<td class="num">${r.nuOpen}</td>` },
  { key: 'doorlooptijd', label: 'Gem. doorlooptijd', num: true, cell: r => `<td class="num">${r.doorlooptijd == null ? '—' : r.doorlooptijd.toFixed(0) + ' dgn'}</td>` },
];

function renderRecidiveCard() {
  const container = document.getElementById('recidive-body');
  if (!container) return;
  document.querySelectorAll('#recidive-mode button[data-recidive-mode]').forEach(btn => {
    btn.classList.toggle('active', btn.dataset.recidiveMode === state.recidiveMode);
  });

  const perPlaats = state.recidiveMode === 'plaats';
  const stats = perPlaats ? buildRecidivePerPlaats() : buildRecidiveStats(state.recidiveMode);
  if (stats.length === 0) {
    const wat = state.recidiveMode === 'asset' ? 'asset' : state.recidiveMode === 'plaats' ? 'plaats met een straat' : 'straat';
    container.innerHTML = `<p class="empty-note">Nog geen ${wat} met twee of meer storingen in de opgeslagen historie. Deze kaart wordt sterker naarmate er meer maanden zijn vastgelegd.</p>`;
    return;
  }
  const kolommen = perPlaats ? RECIDIVE_COLUMNS_PLAATS
    : state.recidiveMode === 'asset' ? RECIDIVE_COLUMNS_ASSET : RECIDIVE_COLUMNS_STRAAT;
  const rows = sortByState(stats, state.recidiveSortState);
  renderFullTable(container, rows, kolommen, state.recidiveSortState, {
    isExpanded: (r) => state.recidiveOpen.has(r.key),
    detailCell: perPlaats ? recidivePlaatsDetailHtml : recidiveDetailHtml,
  });
}

function renderHistorie() {
  renderDoorlooptijdCard();
  renderHistorieSearch();
  renderDubbeleMeldingenCard();
  renderRecidiveCard();
}

/* ---------- Rendering: regio chart ---------- */

function renderRegioChart(current) {
  const container = document.getElementById('regio-chart');
  const byRegio = {};
  current.forEach(s => {
    const r = regioGroupOf(s);
    if (!byRegio[r]) byRegio[r] = { good: 0, warning: 0, serious: 0, critical: 0, total: 0 };
    byRegio[r][statusOf(s)]++;
    byRegio[r].total++;
  });
  const regios = sortByGroupOrder(Object.keys(byRegio));

  if (regios.length === 0) { container.innerHTML = '<p class="empty-note">Geen data.</p>'; return; }

  if (state.regioViewMode === 'table') {
    let rows = regios.map(r => {
      const b = byRegio[r];
      return `<tr><td>${esc(regioGroupLabel(r))}</td><td class="num">${b.good}</td><td class="num">${b.warning}</td><td class="num">${b.serious}</td><td class="num">${b.critical}</td><td class="num">${b.total}</td></tr>`;
    }).join('');
    container.innerHTML = `<table><thead><tr><th>Regio</th><th class="num">Op tijd</th><th class="num">Aandacht</th><th class="num">Bijna verlopen</th><th class="num">Verlopen</th><th class="num">Totaal</th></tr></thead><tbody>${rows}</tbody></table>`;
    return;
  }

  const barW = 44, gap = 36, leftPad = 40, topPad = 16, plotH = 200, bottomPad = 34;
  const chartW = Math.max(360, regios.length * (barW + gap) + leftPad);
  const chartH = topPad + plotH + bottomPad;
  const maxTotal = Math.max(...regios.map(r => byRegio[r].total), 1);
  const niceMax = Math.ceil(maxTotal / 5) * 5 || 5;
  const scale = plotH / niceMax;

  let gridSvg = '';
  for (let g = 0; g <= 5; g++) {
    const val = (niceMax / 5) * g;
    const y = topPad + plotH - val * scale;
    gridSvg += `<line class="grid-line" x1="${leftPad}" x2="${chartW}" y1="${y}" y2="${y}" />`;
    gridSvg += `<text x="${leftPad - 8}" y="${y + 3}" text-anchor="end">${Math.round(val)}</text>`;
  }

  let bars = '';
  regios.forEach((r, idx) => {
    const b = byRegio[r];
    const x = leftPad + idx * (barW + gap) + gap / 2;
    let yCursor = topPad + plotH;
    STATUS_ORDER.forEach(st => {
      const val = b[st];
      if (val <= 0) return;
      const h = val * scale;
      const yTop = yCursor - h;
      bars += `<rect class="seg" data-regio="${esc(regioGroupLabel(r))}" data-status="${st}" data-count="${val}"
        x="${x}" y="${yTop + 1}" width="${barW}" height="${Math.max(h - 2, 0)}" rx="3"
        fill="var(--status-${st})" />`;
      yCursor = yTop;
    });
    bars += `<text x="${x + barW / 2}" y="${topPad + plotH + 20}" text-anchor="middle">${esc(regioGroupLabel(r))}</text>`;
    bars += `<text x="${x + barW / 2}" y="${topPad + plotH - b.total * scale - 6}" text-anchor="middle" style="fill:var(--text-primary);font-weight:600;">${b.total}</text>`;
  });

  container.innerHTML = `
    <svg class="chart-svg" viewBox="0 0 ${chartW} ${chartH}" width="100%" height="${chartH}">
      <line class="axis-line" x1="${leftPad}" x2="${leftPad}" y1="${topPad}" y2="${topPad + plotH}" />
      ${gridSvg}
      ${bars}
    </svg>
    <div class="legend">
      ${STATUS_ORDER.map(st => `<span class="legend-item"><span class="legend-swatch" style="background:var(--status-${st})"></span>${STATUS_ICONS[st]} ${STATUS_LABELS[st]}</span>`).join('')}
    </div>`;

  container.querySelectorAll('.seg').forEach(rect => {
    rect.addEventListener('mouseenter', e => showTooltip(e, `<strong>${esc(rect.dataset.regio)}</strong><br>${STATUS_LABELS[rect.dataset.status]}: ${rect.dataset.count}`));
    rect.addEventListener('mousemove', moveTooltip);
    rect.addEventListener('mouseleave', hideTooltip);
  });
}

/* ---------- Rendering: trend chart ---------- */

// Verloop van de openstaande werkvoorraad. Twee dingen die eerder misgingen:
//
// 1. De breedte groeide mee met het aantal meetdagen (dagen x 70px) terwijl de
//    SVG op width="100%" stond. Bij veertig dagen werd een canvas van ~2900px
//    in een halve kolom geperst, dus hoe meer historie je opbouwde, hoe kleiner
//    de grafiek werd. Nu staat er een minimumbreedte op en schuift de kaart
//    horizontaal mee als het niet past, zodat de schaal leesbaar blijft.
// 2. De grafiek volgde de regio-filtertabs van het Data-tabblad. Hier op
//    Gebieden staan die tabs niet, dus een filter dat je daar had staan zou
//    stilletjes doorwerken. Deze kaart toont daarom altijd alles.
const TREND_PERIODES = [
  { key: '30', label: 'Laatste 30 dagen', dagen: 30 },
  { key: '90', label: 'Laatste 90 dagen', dagen: 90 },
  { key: 'alles', label: 'Alles', dagen: null },
];
const TREND_GEBIED_KLEUREN = ['var(--series-1)', 'var(--series-2)', 'var(--series-3)', 'var(--series-4)', 'var(--series-5)', 'var(--series-6)', 'var(--series-7)', 'var(--series-8)'];
const TREND_MAX_REEKSEN = 8;

// Beperkt de reeksen tot de acht drukste gebieden; de rest gaat samen in
// "Overig". Meer dan acht lijnen door elkaar is niet meer te volgen, en de
// dataviz-richtlijn schrijft ook voor dat een negende reeks wordt samengevat
// in plaats van dat er een nieuwe kleur bij wordt verzonnen.
function trendReeksen(perDag) {
  if (state.trendGroep === 'gebied') {
    const totalen = {};
    perDag.forEach(list => list.forEach(s => {
      const g = s.gebiedscode || 'Onbekend';
      totalen[g] = (totalen[g] || 0) + 1;
    }));
    const alle = Object.keys(totalen).sort((a, b) => totalen[b] - totalen[a]);
    const top = alle.slice(0, TREND_MAX_REEKSEN);
    const rest = new Set(alle.slice(TREND_MAX_REEKSEN));
    const namen = top.slice().sort();
    if (rest.size > 0) namen.push('Overig');
    const kleur = {};
    namen.forEach((n, i) => { kleur[n] = n === 'Overig' ? 'var(--series-other)' : TREND_GEBIED_KLEUREN[i % TREND_GEBIED_KLEUREN.length]; });
    return {
      namen,
      kleur,
      label: (n) => n,
      van: (s) => { const g = s.gebiedscode || 'Onbekend'; return rest.has(g) ? 'Overig' : g; },
    };
  }
  const namen = sortByGroupOrder(Array.from(new Set(perDag.flatMap(list => list.map(s => regioGroupOf(s))))));
  return { namen, kleur: REGIO_GROUP_COLOR, label: regioGroupLabel, van: regioGroupOf };
}

function renderTrendChart(snapshots) {
  const container = document.getElementById('trend-chart');
  if (!container) return;
  document.querySelectorAll('#trend-groep button[data-trend-groep]').forEach(b => b.classList.toggle('active', b.dataset.trendGroep === state.trendGroep));
  document.querySelectorAll('#trend-periode button[data-trend-periode]').forEach(b => b.classList.toggle('active', b.dataset.trendPeriode === state.trendPeriode));

  const periode = TREND_PERIODES.find(p => p.key === state.trendPeriode) || TREND_PERIODES[0];
  let snaps = snapshots;
  if (periode.dagen !== null && snaps.length > 0) {
    const laatste = snaps[snaps.length - 1].week;
    snaps = snaps.filter(sn => dagenTussen(sn.week, laatste) <= periode.dagen);
  }
  if (snaps.length < 2) {
    container.innerHTML = '<p class="empty-note">Verwerk minstens twee dagen binnen deze periode om een verloop te zien.</p>';
    return;
  }

  const perDag = snaps.map(sn => typeFiltered(sn.storingen));
  const { namen, kleur, label, van } = trendReeksen(perDag);
  const series = {};
  namen.forEach(n => { series[n] = perDag.map(list => list.filter(s => van(s) === n).length); });

  if (state.trendViewMode === 'table') {
    const head = `<th>Dag</th>` + namen.map(n => `<th class="num">${esc(label(n))}</th>`).join('');
    const rows = snaps.map((sn, i) => `<tr><td>${esc(sn.week)}</td>${namen.map(n => `<td class="num">${series[n][i]}</td>`).join('')}</tr>`).join('');
    container.innerHTML = `<div class="table-scroll"><table><thead><tr>${head}</tr></thead><tbody>${rows}</tbody></table></div>`;
    return;
  }

  // Bij vier reeksen of minder krijgt elke lijn zijn naam aan het eind (dan
  // hoef je niet heen en weer te kijken naar de legenda); bij meer reeksen
  // zouden die labels over elkaar heen vallen en volstaat de legenda.
  const directLabels = namen.length <= 4;
  const leftPad = 44, rightPad = directLabels ? 116 : 24, topPad = 18, plotH = 300, bottomPad = 40;
  // Minstens 26px per meetpunt zodat de datumlabels niet op elkaar komen; past
  // het geheel niet, dan schuift de kaart horizontaal in plaats van in te
  // krimpen — dat laatste was juist het probleem.
  const stapX = Math.max(26, Math.min(70, 760 / Math.max(1, snaps.length - 1)));
  const plotW = Math.max(420, (snaps.length - 1) * stapX);
  const chartW = leftPad + plotW + rightPad;
  const chartH = topPad + plotH + bottomPad;
  const allValues = namen.flatMap(n => series[n]);
  const { min: axisMin, max: axisMax, step, ticks } = niceAxisRange(Math.min(...allValues), Math.max(1, ...allValues), 5);
  const scaleY = plotH / (axisMax - axisMin);
  const stepX = snaps.length > 1 ? plotW / (snaps.length - 1) : 0;
  const y = v => topPad + plotH - (v - axisMin) * scaleY;

  let gridSvg = '';
  for (let g = 0; g <= ticks; g++) {
    const val = axisMin + step * g;
    const gy = y(val);
    gridSvg += `<line class="grid-line" x1="${leftPad}" x2="${leftPad + plotW}" y1="${gy}" y2="${gy}" />`;
    gridSvg += `<text x="${leftPad - 8}" y="${gy + 4}" text-anchor="end">${Math.round(val)}</text>`;
  }
  // Niet elke dag een datumlabel als er veel dagen zijn — anders overlappen ze.
  const elkeN = Math.ceil(snaps.length / 14);
  const xLabels = snaps.map((sn, i) => (i % elkeN === 0 || i === snaps.length - 1)
    ? `<text x="${leftPad + i * stepX}" y="${topPad + plotH + 22}" text-anchor="middle">${esc(sn.week.slice(5))}</text>` : '').join('');

  let lines = '', markers = '';
  namen.forEach(n => {
    const color = kleur[n] || 'var(--series-other)';
    const pts = series[n].map((v, i) => `${leftPad + i * stepX},${y(v)}`).join(' ');
    lines += `<polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round" />`;
    series[n].forEach((v, i) => {
      markers += `<circle class="pt" data-reeks="${esc(label(n))}" data-week="${esc(snaps[i].week)}" data-val="${v}" cx="${leftPad + i * stepX}" cy="${y(v)}" r="4" fill="${color}" />`;
    });
    if (directLabels) {
      const lastY = y(series[n][series[n].length - 1]);
      lines += `<text x="${leftPad + plotW + 8}" y="${lastY + 4}" style="fill:${color};font-weight:700;">${esc(label(n))}</text>`;
    }
  });

  container.innerHTML = `
    <div class="chart-scroll">
      <svg class="chart-svg" viewBox="0 0 ${chartW} ${chartH}" style="width:100%;min-width:${Math.round(chartW)}px;height:${chartH}px">
        <line class="axis-line" x1="${leftPad}" x2="${leftPad}" y1="${topPad}" y2="${topPad + plotH}" />
        <line class="axis-line" x1="${leftPad}" x2="${leftPad + plotW}" y1="${topPad + plotH}" y2="${topPad + plotH}" />
        ${gridSvg}
        ${lines}
        ${markers}
        ${xLabels}
      </svg>
    </div>
    <div class="legend">
      ${namen.map(n => `<span class="legend-item"><span class="legend-swatch" style="background:${kleur[n] || 'var(--series-other)'}"></span>${esc(label(n))}</span>`).join('')}
    </div>`;

  container.querySelectorAll('.pt').forEach(pt => {
    pt.addEventListener('mouseenter', e => showTooltip(e, `<strong>${esc(pt.dataset.reeks)}</strong><br>${esc(pt.dataset.week)}: ${pt.dataset.val} open`));
    pt.addEventListener('mousemove', moveTooltip);
    pt.addEventListener('mouseleave', hideTooltip);
  });
}

/* ---------- Rendering: full table ---------- */

// Gedeeld door "Volledige lijst": kop-opbouw, sorteerlogica en rij-opbouw uit
// een kolommen-config.
function sortByState(rows, sortState) {
  const { key, dir } = sortState;
  return rows.slice().sort((a, b) => {
    let va = a[key], vb = b[key];
    if (key === 'flags') { va = (a.flags || []).length; vb = (b.flags || []).length; }
    if (va == null) va = '';
    if (vb == null) vb = '';
    if (typeof va === 'number' && typeof vb === 'number') return (va - vb) * dir;
    return String(va).localeCompare(String(vb)) * dir;
  });
}
function renderFullTable(container, rows, columns, sortState, opts) {
  opts = opts || {};
  const head = (opts.leadHead || '') + columns.map(c => {
    const active = sortState.key === c.key ? (sortState.dir === 1 ? ' ↑' : ' ↓') : '';
    return `<th data-key="${c.key}" class="${c.num ? 'num' : ''}">${esc(c.label)}${active}</th>`;
  }).join('');
  const kolomAantal = columns.length + (opts.leadHead ? 1 : 0);
  const body = rows.map(row => {
    const lead = opts.leadCell ? opts.leadCell(row) : '';
    const cells = columns.map(c => c.cell(row)).join('');
    const cls = opts.rowClass ? opts.rowClass(row) : '';
    const hoofdrij = `<tr${cls ? ` class="${cls}"` : ''}>${lead}${cells}</tr>`;
    // Uitgeklapte rij: één extra rij eronder die de volle tabelbreedte pakt.
    // Zo blijft de tabel sorteerbaar (dat zou verloren gaan als elke groep een
    // eigen <details>-blok werd) terwijl de details één klik weg zijn.
    if (opts.detailCell && opts.isExpanded && opts.isExpanded(row)) {
      return hoofdrij + `<tr class="detail-row"><td colspan="${kolomAantal}">${opts.detailCell(row)}</td></tr>`;
    }
    return hoofdrij;
  }).join('');
  container.innerHTML = `<table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table>`;
}

// Zoekt per ordernummer de vroegste opgeslagen week waarin die storing al
// voorkwam, zodat je in één oogopslag ziet hoe lang iets al meeloopt — los
// van de dagen-teller, die alleen het (mogelijk verlengde) target toont.
// Eén keer over alle weken heen opgebouwd i.p.v. per rij, voor snelheid.
function firstSeenWeekMapFor(snapshots) {
  const map = {};
  snapshots.slice().sort((a, b) => a.week.localeCompare(b.week)).forEach(sn => {
    sn.storingen.forEach(s => { if (!(s.order in map)) map[s.order] = sn.week; });
  });
  return map;
}
function firstSeenWeekMap() { return firstSeenWeekMapFor(state.snapshots); }

// De bedieningscel: kiezen wat je ermee doet, en bij parkeren tot wanneer.
// In de gedeelde export alleen tonen, niet bedienen — daar is het informatie
// ("Joep heeft dit opgepakt") en geen knop.
function opvolgingCellHtml(s) {
  const st = opvolgingStand(s);
  if (isStaticExport) {
    if (!st) return '<span class="muted small">—</span>';
    return `<span class="status-pill">${st.icon} ${esc(st.label)}</span>`
      + (st.soort === 'geparkeerd' && st.tot ? `<div class="muted small">tot ${esc(fmtDag(st.tot, true))}</div>` : '')
      + (st.notitie ? `<div class="muted small">${esc(st.notitie)}</div>` : '')
      + opvolgingWaarschuwingHtml(st);
  }
  const opties = ['<option value="">— Niets —</option>']
    .concat(Object.keys(OPVOLGING_SOORTEN).map(k =>
      `<option value="${k}" ${st && st.soort === k ? 'selected' : ''}>${esc(OPVOLGING_SOORTEN[k].label)}</option>`));
  const m = opvolgingVan(s.order);
  return `
      <select class="opvolging-select" data-order="${esc(s.order)}">${opties.join('')}</select>
      ${st && st.soort === 'geparkeerd'
        ? `<input type="date" class="opvolging-tot" data-order="${esc(s.order)}" value="${esc((m && m.tot) || '')}" title="Terug in de lijsten vanaf deze datum">`
        : ''}
      ${st ? `<input type="text" class="opvolging-notitie" data-order="${esc(s.order)}" placeholder="Notitie (optioneel)" value="${esc((m && m.notitie) || '')}">` : ''}
      ${opvolgingWaarschuwingHtml(st)}`;
}

// Waarom een markering niet meer geldt. Dit is het hart van de zaak: zonder
// deze regel is parkeren hetzelfde als weggooien.
function opvolgingWaarschuwingHtml(st) {
  if (!st) return '';
  if (st.verschoven) {
    return `<div class="opvolging-wissel">status is sindsdien ${esc(st.bijStatus)} → ${esc('nu anders')} — markering vervallen</div>`;
  }
  if (st.verlopen) {
    return `<div class="opvolging-wissel">parkeertijd verlopen${st.tot ? ` op ${esc(fmtDag(st.tot, true))}` : ''}</div>`;
  }
  if (st.soort === 'geparkeerd' && st.dagenTot !== null) {
    return `<div class="muted small">nog ${st.dagenTot} dag${st.dagenTot === 1 ? '' : 'en'} geparkeerd</div>`;
  }
  return '';
}

function ovBlockCellHtml(s) {
  const block = ovBlockStatusOf(s.order);
  if (isStaticExport) {
    return block.reason
      ? `<span class="status-pill">${esc(OV_BLOCK_REASON_LABELS[block.reason])}</span>${block.note ? `<div class="muted small">${esc(block.note)}</div>` : ''}${blockSinceHtml(s.order)}`
      : '<span class="muted small">— Geen —</span>';
  }
  return `
      <select class="ov-block-select" data-order="${esc(s.order)}">
        <option value="" ${!block.reason ? 'selected' : ''}>— Geen —</option>
        <option value="rezap" ${block.reason === 'rezap' ? 'selected' : ''}>Aannemerij</option>
        <option value="aanleg" ${block.reason === 'aanleg' ? 'selected' : ''}>Naar Aanleg</option>
        <option value="uitvoerder" ${block.reason === 'uitvoerder' ? 'selected' : ''}>Uitvoerder</option>
        <option value="onderzoek" ${block.reason === 'onderzoek' ? 'selected' : ''}>Onderzoek loopt</option>
      </select>
      ${block.reason ? `<input type="text" class="ov-block-note" data-order="${esc(s.order)}" placeholder="Toelichting (optioneel)" value="${esc(block.note || '')}">` : ''}
      ${blockSinceHtml(s.order)}`;
}

const OV_STATUS_SLUGS = { 'Nieuw': 'nieuw', 'In onderzoek': 'onderzoek', 'Onderzoek controleren': 'onderzoek-controleren', 'In voorbereiding': 'voorbereiding', 'Planning': 'planning', 'In uitvoering': 'uitvoering' };
function ovStatusPillHtml(s) {
  if (!s.ovStatus) return '<span class="muted small">—</span>';
  return `<span class="ov-status-pill ov-status-${OV_STATUS_SLUGS[s.ovStatus] || 'onbekend'}">${esc(s.ovStatus)}</span>`;
}

function buildOvColumns() {
  return [
    { key: 'regioGroup', label: 'Regio', cell: s => `<td>${esc(regioGroupLabel(s.regioGroup))}</td>` },
    { key: 'gebiedscode', label: 'Gebied', cell: s => `<td>${s.gebiedscode ? esc(s.gebiedscode) : '—'}</td>` },
    { key: 'ovStatus', label: 'Status', cell: s => `<td>${ovStatusPillHtml(s)}</td>` },
    { key: 'city', label: 'Plaats', cell: s => `<td>${esc(s.city)}</td>` },
    { key: 'street', label: 'Adres', cell: s => `<td>${esc(s.street)}, ${esc(s.postcode)}</td>` },
    { key: 'order', label: 'Order', cell: s => `<td>${orderLinkHtml(s.order)}</td>` },
    { key: 'asset', label: 'Asset', cell: s => `<td>${esc(s.asset)}${s.assetType ? ' ' + esc(s.assetType) : ''}</td>` },
    { key: 'wvNaam', label: "WV'er", cell: s => `<td>${s.wvNaam ? esc(s.wvNaam) : '—'}</td>` },
    { key: 'daysLeft', label: 'Dagen', num: true, cell: s => `<td class="num">${renderDaysPill(s)}</td>` },
    { key: 'firstSeenWeek', label: 'Open sinds', cell: s => `<td>${s.firstSeenWeek ? esc(s.firstSeenWeek) : '—'}</td>` },
    { key: 'executionDate', label: 'Uitvoering', cell: s => `<td>${s.executionDate ? esc(fmtDate(s.executionDate)) : 'onbekend'}</td>` },
    { key: 'flags', label: 'Aanvragen', cell: s => `<td>${s.flags.length ? s.flags.map(f => `<span class="badge" title="${esc(FLAG_LABELS[f])}">${esc(f)}</span>`).join(' ') : '—'}</td>` },
    { key: 'type', label: 'Type', cell: s => `<td>${esc(s.type)}</td>` },
    { key: 'blockReasonLabel', label: 'Blokkade', cell: s => `<td class="ov-block-cell">${ovBlockCellHtml(s)}</td>` },
    { key: 'opvolgingLabel', label: 'Opvolging', cell: s => `<td class="opvolging-cel">${opvolgingCellHtml(s)}</td>` },
  ];
}

function renderTableAll(current) {
  const container = document.getElementById('table-all');
  if (current.length === 0) { container.innerHTML = '<p class="empty-note">Geen storingen.</p>'; return; }
  current = searchFiltered(current, state.searchQuery);
  if (current.length === 0) { container.innerHTML = '<p class="empty-note">Geen storingen gevonden voor deze zoekopdracht.</p>'; return; }
  const firstSeenMap = firstSeenWeekMap();
  const annotated = current.map(s => Object.assign({}, s, {
    regioGroup: regioGroupOf(s),
    blockReasonLabel: OV_BLOCK_REASON_LABELS[ovBlockStatusOf(s.order).reason] || '',
    opvolgingLabel: (opvolgingStand(s) || {}).label || '',
    firstSeenWeek: firstSeenMap[s.order] || '',
  }));
  const rows = sortByState(annotated, state.sortState);
  const columns = buildOvColumns();
  renderFullTable(container, rows, columns, state.sortState, {
    rowClass: s => needsFollowUp(s) ? 'row-alert' : '',
  });

  container.querySelectorAll('.ov-block-select').forEach(sel => {
    sel.addEventListener('change', async () => {
      setOvBlockReason(sel.dataset.order, sel.value);
      await saveOvBlockStatusMap(state.ovBlockStatus, sel.dataset.order);
      renderDashboardFromState();
    });
  });
  container.querySelectorAll('.ov-block-note').forEach(inp => {
    inp.addEventListener('change', async () => {
      setOvBlockNote(inp.dataset.order, inp.value);
      await saveOvBlockStatusMap(state.ovBlockStatus, inp.dataset.order);
      renderDashboardFromState();
    });
  });

  // De huidige status gaat mee bij het zetten: daarmee is later te zien of de
  // storing sindsdien is opgeschoven en de beslissing dus is ingehaald.
  const bijOrder = {};
  rows.forEach(r => { bijOrder[r.order] = r; });
  container.querySelectorAll('.opvolging-select').forEach(sel => {
    sel.addEventListener('change', async () => {
      const order = sel.dataset.order;
      setOpvolging(order, sel.value, { storing: bijOrder[order] });
      await saveOpvolging(state.opvolging);
      renderDashboardFromState();
    });
  });
  container.querySelectorAll('.opvolging-tot').forEach(inp => {
    inp.addEventListener('change', async () => {
      const order = inp.dataset.order;
      const huidig = opvolgingVan(order);
      if (!huidig) return;
      setOpvolging(order, huidig.soort, { tot: inp.value || undefined, bijStatus: huidig.bijStatus });
      await saveOpvolging(state.opvolging);
      renderDashboardFromState();
    });
  });
  container.querySelectorAll('.opvolging-notitie').forEach(inp => {
    inp.addEventListener('change', async () => {
      const order = inp.dataset.order;
      const huidig = opvolgingVan(order);
      if (!huidig) return;
      // Alleen de notitie bijwerken: soort, datum en bijStatus blijven staan.
      const map = Object.assign({}, state.opvolging);
      map[order] = Object.assign({}, huidig, { notitie: inp.value });
      state.opvolging = map;
      await saveOpvolging(state.opvolging);
    });
  });
}

/* ---------- Rendering: weeks list ---------- */

function renderWeeksList() {
  const container = document.getElementById('weeks-list');
  if (state.snapshots.length === 0) { container.innerHTML = '<p class="empty-note">Nog geen weken opgeslagen.</p>'; return; }
  // Meerdere updates op dezelfde datum kunnen naast elkaar bestaan (zie
  // "process-btn"-handler) — sorteren en verwijderen gebeurt daarom op het
  // exacte opslagmoment (savedAt), niet op de (mogelijk niet-unieke) datum.
  const rows = state.snapshots.slice().sort((a, b) => b.week.localeCompare(a.week) || b.savedAt.localeCompare(a.savedAt)).map(sn => `
    <div class="weeks-list-row">
      <span>Week van <strong>${esc(sn.week)}</strong> — ${sn.storingen.length} regels in ${esc(LIJST_LABELS[lijstSoortVan(sn)])} (opgeslagen ${esc(fmtDate(sn.savedAt))})</span>
      <button class="btn-link danger" data-saved-at="${esc(sn.savedAt)}">Verwijderen</button>
    </div>`).join('');
  container.innerHTML = rows;
  container.querySelectorAll('button[data-saved-at]').forEach(btn => {
    btn.addEventListener('click', async () => {
      if (!confirm('Deze update verwijderen?')) return;
      const snaps = (await loadSnapshots()).filter(s => s.savedAt !== btn.dataset.savedAt);
      await saveSnapshots(snaps);
      state.snapshots = snaps;
      if (snaps.length === 0) setDashboardEmpty('dashboard', 'dashboard-empty', true);
      else renderDashboardFromState();
      renderWeeksList();
    });
  });
}

async function updateStorageUsage() {
  const el = document.getElementById('storage-usage');
  if (!el) return;
  const estimate = await getStorageEstimate();
  if (!estimate || estimate.quota == null) {
    el.textContent = 'Opslag: kon het huidige gebruik niet opvragen in deze browser.';
    return;
  }
  const usedMb = estimate.usage / 1024 / 1024;
  const quotaMb = estimate.quota / 1024 / 1024;
  const pct = estimate.quota ? (estimate.usage / estimate.quota) * 100 : 0;
  const usedText = usedMb < 1 ? `${(estimate.usage / 1024).toFixed(0)} KB` : `${usedMb.toFixed(2)} MB`;
  el.textContent = `Huidige opslag: ${usedText} van ${quotaMb.toFixed(0)} MB beschikbaar (${pct.toFixed(2)}%).`;
}

/* ---------- Rendering: type-filter & regio-filters ---------- */

// Elke subklacht die ooit in een plaksel heeft gestaan, met hoeveel orders en
// wanneer voor het eerst en het laatst.
//
// Dit bestaat omdat het type-filter stil is. Staat een subklacht er niet in,
// dan telt hij nergens mee — geen tegel, geen grafiek, geen lijst — en dat zie
// je alleen aan de melding boven de Data-pagina, die uitsluitend naar je
// láátste plaksel kijkt. Een subklacht die in oktober één keer langskwam en
// daarna verdween, is dus ongemerkt buiten alles gebleven. Hier staat hij wel.
//
// Geteld wordt over de ruwe plaksels, niet over de samengevoegde dagen: de
// vraag is wat je werkelijk hebt geplakt. Klantaanvragen blijven erbuiten; die
// vallen met opzet buiten het type-filter en zouden hier onterecht als
// "telt niet mee" verschijnen.
//
// De subklacht komt in de Instandhoudingsapp uit een keuzemenu, dus deze lijst
// is eindig en bevat geen verschrijvingen. Een onbekende regel betekent dus
// altijd hetzelfde: er is een keuze aan dat menu toegevoegd. Geen reden om hier
// te gaan normaliseren of fuzzy te matchen.
function buildSubklachten() {
  const per = new Map();
  state.snapshots.forEach(sn => (sn.storingen || []).forEach(s => {
    if (isKlantaanvraag(s)) return;
    let r = per.get(s.type);
    if (!r) { r = { type: s.type, orders: new Set(), eerst: sn.week, laatst: sn.week }; per.set(s.type, r); }
    r.orders.add(s.order);
    if (sn.week < r.eerst) r.eerst = sn.week;
    if (sn.week > r.laatst) r.laatst = sn.week;
  }));
  // Een subklacht die in het filter staat maar nog nooit is langsgekomen hoort
  // er óók bij. Anders is hij nergens te zien en dus ook niet te verwijderen —
  // en dat gebeurt: handmatig toegevoegde types, of types die alleen in een
  // meetperiode van vóór je eerste plaksel voorkwamen.
  state.typeWhitelist.forEach(t => {
    if (!per.has(t)) per.set(t, { type: t, orders: new Set(), eerst: null, laatst: null });
  });
  const rijen = Array.from(per.values())
    .map(r => ({ type: r.type, orders: r.orders.size, eerst: r.eerst, laatst: r.laatst, telt: state.typeWhitelist.includes(r.type) }))
    // Wat niet meetelt eerst: dat is waar je naar kijkt. Daarbinnen op aantal,
    // want één order die er ooit even stond is iets anders dan honderd.
    .sort((a, b) => (a.telt === b.telt ? 0 : a.telt ? 1 : -1) || b.orders - a.orders || a.type.localeCompare(b.type));
  const buiten = rijen.filter(r => !r.telt);
  return { rijen, buiten, ordersBuiten: buiten.reduce((n, r) => n + r.orders, 0) };
}

// De enige plek waar je ziet én bepaalt welke subklachten in de cijfers zitten.
// Dit was twee kaarten: een rijtje chips met wat meetelde, en daaronder een
// tabel met alles wat ooit was geplakt. Die vertelden half hetzelfde verhaal en
// je moest ze naast elkaar leggen om de vraag te beantwoorden waar het om gaat:
// wat zit er NIET in. Nu staat alles in één tabel, met het buitengesloten werk
// bovenaan.
function renderTypeFilterCard() {
  const el = document.getElementById('type-filter-body');
  if (!el) return;
  const { rijen, buiten, ordersBuiten } = buildSubklachten();
  if (rijen.length === 0) {
    el.innerHTML = '<p class="empty-note">Nog niets geplakt en nog geen subklacht ingesteld. Zolang deze lijst leeg is telt geen enkele storing mee.</p>';
    return;
  }

  // De kop telt alleen subklachten die echt zijn langsgekomen. Regels die wel
  // in het filter staan maar nooit zijn geplakt horen niet in een zin over
  // "wat je hebt geplakt"; die krijgen hun eigen zinnetje erachter.
  const gezien = rijen.filter(r => r.orders > 0);
  const nooit = rijen.length - gezien.length;
  const staart = nooit === 0 ? ''
    : ` <span class="muted">Daarnaast ${nooit === 1 ? 'staat 1 subklacht' : `staan ${nooit} subklachten`} wel in je filter maar ${nooit === 1 ? 'is die' : 'zijn die'} nog nooit langsgekomen.</span>`;
  const kop = buiten.length === 0
    ? `<p class="prognose-headline">Alle <strong>${gezien.length}</strong> subklachten die je ooit hebt geplakt tellen mee. Er valt niets buiten de boot.${staart}</p>`
    : `<p class="prognose-headline"><strong>${buiten.length}</strong> van de ${gezien.length} subklachten die je ooit hebt geplakt ${buiten.length === 1 ? 'telt' : 'tellen'} niet mee, samen <strong>${ordersBuiten}</strong> order${ordersBuiten === 1 ? '' : 's'}. Die ${ordersBuiten === 1 ? 'is' : 'zijn'} nooit in een tegel, grafiek of lijst verschenen.${staart}</p>`;

  // Een subklacht die wél in het filter staat maar nooit is langsgekomen krijgt
  // streepjes in plaats van datums. Dat is geen fout: hij staat klaar voor het
  // geval hij opduikt.
  const dag = (d) => d ? esc(fmtDag(d, true)) : '<span class="muted">—</span>';
  const knop = (r) => {
    if (isStaticExport) return `<span class="muted small">${r.telt ? 'telt mee' : 'telt niet mee'}</span>`;
    return r.telt
      // Stil kruisje voor wat al meetelt, een woord voor wat erbuiten valt. Die
      // tweede is de actie die je wilt zien; de eerste zoek je pas als je 'm
      // nodig hebt, en zes keer "niet meer meetellen" overschreeuwt de tabel.
      ? `<button class="btn-link knop-stil verwijder-subklacht" data-type="${esc(r.type)}" title="Niet meer laten meetellen">×</button>`
      : `<button class="btn-link add-subklacht" data-type="${esc(r.type)}">laten meetellen</button>`;
  };

  const lichaam = rijen.map(r => `<tr${r.telt ? '' : ' class="subklacht-buiten"'}>
      <td>${esc(r.type)}</td>
      <td class="num">${r.telt ? '<span title="Telt mee in alle cijfers">✓</span>' : ''}</td>
      <td class="num">${r.orders}</td>
      <td>${dag(r.eerst)}</td>
      <td>${dag(r.laatst)}</td>
      <td>${knop(r)}</td>
    </tr>`).join('');

  el.innerHTML = `${kop}
    <div class="table-scroll">
      <table>
        <thead><tr><th>Subklacht</th><th class="num">Telt mee</th><th class="num">Orders</th><th>Eerst gezien</th><th>Laatst gezien</th><th></th></tr></thead>
        <tbody>${lichaam}</tbody>
      </table>
    </div>
    <p class="muted small">Geteld over alles wat je ooit hebt geplakt, dus ook over storingen die allang zijn opgelost. Klantaanvragen staan er niet bij: die vallen met opzet buiten dit filter. De subklacht wordt in de Instandhoudingsapp uit een keuzemenu gekozen, dus deze lijst is eindig en er staan geen verschrijvingen in: verschijnt er een subklacht die je nog niet kende, dan is er een keuze aan dat menu toegevoegd. Dan is het aan jou om te bepalen of die meetelt — gebeurt er niets, dan blijft hij buiten elk cijfer.</p>`;

  const herteken = async () => { await saveTypeWhitelist(state.typeWhitelist); renderDashboardFromState(); };
  el.querySelectorAll('.add-subklacht').forEach(btn => btn.addEventListener('click', async () => {
    if (!state.typeWhitelist.includes(btn.dataset.type)) state.typeWhitelist.push(btn.dataset.type);
    await herteken();
  }));
  el.querySelectorAll('.verwijder-subklacht').forEach(btn => btn.addEventListener('click', async () => {
    state.typeWhitelist = state.typeWhitelist.filter(t => t !== btn.dataset.type);
    await herteken();
  }));
}

// Eén invoerveld per status, met de gemeten mediaan als grijze hint ernaast.
// Die hint is het punt van deze kaart: je zet een streefwaarde pas zinnig als
// je weet wat het nu doet.
// Per blokkade-reden een vinkje, met het huidige aantal erachter. Dat aantal
// hoort erbij: of je "Onderzoek loopt" wilt uitsluiten hangt er maar van af
// hoeveel storingen het raakt.
function renderMeetGatenCard() {
  const el = document.getElementById('meetgaten-body');
  const vink = document.getElementById('gaten-uitsluiten');
  if (!el) return;
  if (vink) vink.checked = !!state.gatenUitsluiten;

  const o = state.snapshots.length > 0 ? buildMeetGaten() : { gemeten: false, gaten: [] };
  if (!o.gemeten) { el.innerHTML = '<p class="muted small">Nog te weinig meetdagen om gaten te kunnen zien.</p>'; return; }

  if (o.gaten.length === 0) {
    el.innerHTML = `<p class="muted small">Geen gaten: op alle ${o.werkdagenTotaal} werkdagen sinds ${esc(fmtDag(o.van, true))} is er geplakt. Weekenden tellen niet als gat.</p>`;
    return;
  }

  const dekking = o.werkdagenTotaal > 0
    ? Math.round(((o.werkdagenTotaal - o.werkdagenGemist) / o.werkdagenTotaal) * 100)
    : 100;
  const rijen = o.gaten.slice().sort((a, b) => b.gemist - a.gemist).map(g => `<tr>
      <td>${esc(fmtDag(g.van, true))} → ${esc(fmtDag(g.tot, true))}</td>
      <td class="num${g.gemist >= 3 ? ' geblokkeerd-cel' : ''}">${g.gemist}</td>
      <td class="num">${g.kalenderdagen}</td>
    </tr>`).join('');

  el.innerHTML = `<p class="prognose-headline">Sinds ${esc(fmtDag(o.van, true))} ${o.gaten.length === 1 ? 'is er <strong>1 gat</strong>' : `zijn er <strong>${o.gaten.length} gaten</strong>`} in de metingen: samen <strong>${o.werkdagenGemist}</strong> werkdag${o.werkdagenGemist === 1 ? '' : 'en'} niet geplakt, van de ${o.werkdagenTotaal}. Dekking: <strong>${dekking}%</strong>.</p>
    <div class="table-scroll">
      <table>
        <thead><tr><th>Tussen deze meetdagen</th><th class="num">Werkdagen gemist</th><th class="num">Kalenderdagen</th></tr></thead>
        <tbody>${rijen}</tbody>
      </table>
    </div>
    <p class="muted small">Grootste gaten eerst. Elk gat maakt de metingen onbetrouwbaar van storingen die er op dat moment doorheen liepen — hoeveel dat er zijn staat onder de boxplot op Prognose.</p>`;
}

function renderBlokkadeUitsluitenCard() {
  const el = document.getElementById('blokkade-uitsluiten-body');
  if (!el) return;
  const o = state.snapshots.length > 0 ? buildBlokkadePeriode() : { redenen: [] };
  const perReden = {};
  o.redenen.forEach(r => { perReden[r.reden] = r; });

  el.innerHTML = Object.keys(OV_BLOCK_REASON_LABELS).map((reden, i) => {
    const aan = (state.blokkadeUitsluiten || []).includes(reden);
    const r = perReden[reden];
    // Het cumulatieve getal, niet de stand van nu: of je deze reden wilt
    // uitsluiten hangt af van hoeveel metingen het raakt over de hele periode.
    const hint = r
      ? `${r.storingen} ${r.storingen === 1 ? 'storing heeft' : 'storingen hebben'} hier in de meetperiode op gewacht, samen ${r.wachtdagen} dagen`
      : 'nog niets gemeten op deze reden';
    return `<div class="input-row streef-rij">
      <label for="blok-uit-${i}">
        <input type="checkbox" id="blok-uit-${i}" data-blokkade-reden="${esc(reden)}" ${aan ? 'checked' : ''}>
        ${esc(OV_BLOCK_REASON_LABELS[reden])}
      </label>
      <span class="muted small">${esc(hint)}</span>
    </div>`;
  }).join('');
}

function renderStatusStreefCard() {
  const el = document.getElementById('status-streef-body');
  if (!el) return;
  const { verdelingen } = state.snapshots.length > 0
    ? buildStatusDuurStats()
    : { verdelingen: {} };
  el.innerHTML = OV_STATUS_ORDER.map((status, i) => {
    const waarde = state.statusStreef[status];
    const v = verdelingen[status] || null;
    const aantal = v ? v.n : 0;
    // P50 en P90 naast elkaar, zodat je een streefwaarde niet alleen op de
    // gewone gang van zaken zet maar ook ziet hoe ver de staart uitloopt.
    const hint = v && v.p50 != null
      ? `nu gemeten: P50 ${dagenAfgerond(v.p50)} · P90 ${v.p90 == null ? `nog niet (${aantal} van de ${MIN_METINGEN_P90} metingen)` : dagenAfgerond(v.p90)} · langste ${dagenAfgerond(v.max)} (${aantal} metingen)`
      : `nog niets gemeten (${aantal} van de ${MIN_METINGEN_P50} metingen)`;
    return `<div class="input-row streef-rij">
      <label for="streef-${i}">${esc(status)}</label>
      <input type="number" id="streef-${i}" data-streef-status="${esc(status)}" min="0" max="365" step="1"
             inputmode="numeric" placeholder="—" value="${Number.isFinite(waarde) ? waarde : ''}" style="width:80px;">
      <span class="muted small">werkdagen · ${esc(hint)}</span>
    </div>`;
  }).join('');

  const norm = document.getElementById('doorlooptijd-norm-input');
  if (norm && document.activeElement !== norm) norm.value = state.doorlooptijdNorm;
  // De gemeten waarden hiernaast volgen de regiokeuze op de Data-pagina; zonder
  // die vermelding lijkt het alsof er metingen ontbreken.
  const notitie = document.getElementById('status-streef-filter');
  if (notitie) {
    const actief = state.activeFilter && state.activeFilter !== 'Totaal';
    notitie.classList.toggle('hidden', !actief);
    if (actief) notitie.textContent = `Let op: de gemeten waarden hiernaast gaan alleen over ${regioGroupLabel(state.activeFilter)}, volgens de regiokeuze op de Data-pagina.`;
  }
  toonStreefSom();
}

// De optelsom is de hele reden dat deze twee instellingen op één kaart staan:
// zes streefwaarden die samen boven de trajectnorm uitkomen zijn onderling
// consistent maar als geheel onhaalbaar, en dat zie je alleen als het bij
// elkaar wordt opgeteld.
function toonStreefSom() {
  const el = document.getElementById('status-streef-som');
  if (!el) return;
  const velden = Array.from(document.querySelectorAll('#status-streef-body input[data-streef-status]'));
  const ingevuld = velden.map(i => parseInt(i.value, 10)).filter(n => Number.isFinite(n) && n >= 0);
  const normVeld = document.getElementById('doorlooptijd-norm-input');
  const trajectNorm = normVeld && Number.isFinite(parseInt(normVeld.value, 10))
    ? parseInt(normVeld.value, 10) : state.doorlooptijdNorm;
  const som = ingevuld.reduce((a, b) => a + b, 0);
  const leeg = velden.length - ingevuld.length;
  const staart = leeg > 0 ? ` (${leeg} status${leeg === 1 ? '' : 'sen'} zonder streefwaarde telt hier niet mee)` : '';
  el.className = 'muted small';
  if (som > trajectNorm) {
    el.className = 'small prognose-bad';
    el.textContent = `De statussen tellen op tot ${som} dagen, meer dan de ${trajectNorm} die het hele traject mag duren${staart}. Zo kan elke stap binnen zijn norm blijven terwijl het traject het niet haalt.`;
  } else {
    el.textContent = `De statussen tellen op tot ${som} van de ${trajectNorm} dagen${staart}.`;
  }
}

function renderFilterTabs(latestVisible) {
  const container = document.getElementById('filter-tabs');
  // Alleen de twee echte regio's als tab. "Overig" was in de praktijk het
  // restje zonder gebiedscode; die storingen zitten gewoon in Totaal, en waar
  // ze vandaan komen zie je aan de melding over onbekende gebiedscodes op de
  // Gebieden-pagina.
  const present = latestVisible
    ? sortByGroupOrder(Array.from(new Set(latestVisible.map(s => regioGroupOf(s))))).filter(g => g !== 'Overig')
    : [];
  if (!present.includes(state.activeFilter) && state.activeFilter !== 'Totaal') state.activeFilter = 'Totaal';
  const tabs = ['Totaal', ...present];
  container.innerHTML = tabs.map(t => {
    const active = state.activeFilter === t ? ' active' : '';
    return `<button class="filter-tab${active}" data-filter="${esc(t)}">${esc(t === 'Totaal' ? 'Totaal' : regioGroupLabel(t))}</button>`;
  }).join('');
  container.querySelectorAll('button[data-filter]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.activeFilter = btn.dataset.filter;
      renderDashboardFromState();
    });
  });
}

/* ---------- Orchestration ---------- */

// Toont een vriendelijke "nog geen data"-kaart met knop naar Invoer i.p.v.
// een compleet leeg tabblad, voor wie voor het eerst op Data terechtkomt
// (of alle weken heeft verwijderd) vóórdat er iets geplakt is.
function setDashboardEmpty(dashboardId, emptyId, empty) {
  document.getElementById(dashboardId).classList.toggle('hidden', empty);
  const emptyEl = document.getElementById(emptyId);
  if (emptyEl) emptyEl.classList.toggle('hidden', !empty || isStaticExport);
}

function renderDashboardFromState() {
  const snaps = state.snapshots.slice().sort((a, b) => a.week.localeCompare(b.week));
  state.snapshots = snaps;
  if (snaps.length === 0) { renderLijstKeuze(); setDashboardEmpty('dashboard', 'dashboard-empty', true); return; }
  // "Wat is er veranderd" vergelijkt met de vorige DAG, niet met de vorige
  // plakactie. Er staan meestal twee plakacties op één dag (de gebieds- en de
  // statusweergave zijn twee blikken op dezelfde lijst); vergelijken met de
  // vorige plakactie zou dan de ene weergave met de andere vergelijken en
  // stelselmatig nul mutaties opleveren.
  const perDag = chronoSnapshots(snaps);
  const latest = perDag[perDag.length - 1];
  const previous = perDag.length > 1 ? perDag[perDag.length - 2] : null;

  const latestVisible = typeFiltered(latest.storingen);
  const previousVisible = previous ? typeFiltered(previous.storingen) : null;

  renderTypeFilterCard();
  renderStatusStreefCard();
  renderBlokkadeUitsluitenCard();
  renderMeetGatenCard();
  renderDataMapCard();
  renderFilterTabs(latestVisible);

  const latestFiltered = filterByActive(latestVisible);
  const previousFiltered = previousVisible ? { storingen: filterByActive(previousVisible), week: previous.week } : null;
  const mutations = computeMutations(latestFiltered, previousFiltered);

  setDashboardEmpty('dashboard', 'dashboard-empty', false);
  renderWeekSummaryBanner(latestFiltered, mutations);
  renderStatTiles(latestFiltered, mutations);
  renderWerklijstCard();
  renderRegioChart(latestFiltered); // volgt de actieve filtertab (Totaal = alle regio's, anders alleen die regio)
  renderTrendChart(perDag); // idem, filtert zelf op state.activeFilter
  renderLijstKeuze();
  renderTypeOnbekendNotice();
  renderKlantaanvraagCard();
  renderBlokkadeOverzichtCard();
  renderGebiedPlaatsenCard();
  renderClusterCard();
  renderInUitCard();
  renderOverleg();
  renderWvGebiedCard();
  renderPrognose(latestFiltered);
  renderHistorie();
  renderBackupReminder();
  renderBackupStatus();
  renderTableAll(latestFiltered);
  renderWeeksList();
  updateStorageUsage();
}

// Platte-tekst overzicht (voor het "Kopieer overzicht"-knopje) — kijkt
// altijd naar alle regio's, ongeacht welke regio-filtertab net toevallig
// actief staat, zodat het gedeelde overzicht altijd het complete plaatje is.
function buildWeekSummaryText() {
  if (state.snapshots.length === 0) return 'Nog geen gegevens verwerkt.';
  const snaps = chronoSnapshots();
  const latest = snaps[snaps.length - 1];
  const previous = snaps.length > 1 ? snaps[snaps.length - 2] : null;
  const latestVisible = typeFiltered(latest.storingen);
  const previousVisible = previous ? typeFiltered(previous.storingen) : null;
  const mutations = computeMutations(latestVisible, previousVisible ? { storingen: previousVisible, week: previous.week } : null);
  const filters = statTileFilters();
  const count = key => latestVisible.filter(filters[key].test).length;

  const lines = [
    `NUS-overzicht — ${latest.week}`,
    '',
    `Totaal open: ${latestVisible.length}`,
  ];
  if (mutations.hasPrevious) {
    lines.push(`Nieuw binnengekomen sinds ${mutations.vorigeDag || 'de vorige update'}: ${mutations.nieuw.length}`);
    lines.push(`Opgelost sinds ${mutations.vorigeDag || 'de vorige update'}: ${mutations.uitgegaan.length}`);
  }
  lines.push(
    `Bijna verlopen: ${count('bijnaVerlopen')}`,
    `Verlopen — uitvoering gepland: ${count('known')}`,
    `Uitvoeringsdatum verstreken: ${count('verlopenDatum')}`,
    `Verlopen — uitvoering onbekend: ${count('unknown')}`,
  );
  OV_STATUS_ORDER.forEach(status => {
    lines.push(`Status ${status}: ${count(OV_STATUS_FILTER_KEYS[status])}`);
  });
  lines.push(`Nog niet eerder gezien (écht nieuw): ${count('nieuwGezien')}`);
  lines.push(`Geblokkeerd (Aannemerij / Naar Aanleg / Uitvoerder / Onderzoek loopt): ${count('geblokkeerd')}`);
  return lines.join('\n');
}

// Verwijdert blokkade-reden-aantekeningen van orders die niet meer voorkomen
// in de meest recente stand — voorkomt dat dit mapje onbeperkt blijft groeien
// met aantekeningen bij storingen die allang zijn afgesloten. De
// weekgegevens zelf blijven altijd bewaard.
//
// "De meest recente stand" is de laatste DAG, niet de laatste plakactie. Dat
// onderscheid is het verschil tussen opruimen en dataverlies: er staan twee
// plakacties per dag (NUS-storingen en klantaanvragen), en de laatste daarvan
// bevat maar één van die twee lijsten. Wie naar die ene plakactie kijkt, ziet
// de hele andere lijst als "bestaat niet meer" en gooit de blokkade-redenen
// weg van storingen die gewoon openstaan. chronoSnapshots voegt de lijsten van
// één dag samen en lost dat op.
function cleanupOldStatusData() {
  const dagen = chronoSnapshots();
  // Zonder data valt er niets op te schonen. Zonder deze grens zou een leeg
  // dashboard elke aantekening als verouderd zien en alles wissen.
  if (dagen.length === 0) return { blockRemoved: [] };
  const liveOrders = new Set(dagen[dagen.length - 1].storingen.map(s => s.order));

  const blockRemoved = [];
  Object.keys(state.ovBlockStatus).forEach(order => {
    if (!liveOrders.has(order)) { delete state.ovBlockStatus[order]; blockRemoved.push(order); }
  });
  return { blockRemoved };
}

function showParseWarning(errors, okCount) {
  const el = document.getElementById('parse-warning');
  if (errors.length === 0) { el.classList.add('hidden'); el.innerHTML = ''; return; }
  el.classList.remove('hidden');
  el.innerHTML = `<strong>${errors.length} van de ${errors.length + okCount} blokken kon niet worden herkend.</strong>
    <details><summary>Bekijk details</summary>
      ${errors.map(e => `<div style="margin-top:8px;"><em>${esc(e.message)}</em><pre style="white-space:pre-wrap;font-size:0.75rem;">${esc(e.raw)}</pre></div>`).join('')}
    </details>`;
}

// Alle instellingen uit de opslag in de state. Apart van het opstarten, omdat
// het óók nodig is nadat de datamap een nieuwere stand heeft overgenomen: die
// schrijft naar IndexedDB, en zonder deze stap blijft de state de oude waarden
// houden — dan staat de norm van je voorganger wel in de opslag maar rekent
// het dashboard nog met die van jou.
async function laadInstellingenInState() {
  state.typeWhitelist = await loadTypeWhitelist();
  state.ovBlockStatus = await loadOvBlockStatusMap();
  state.bijnaVerlopenThreshold = await loadBijnaVerlopenThreshold();
  state.capaciteit = await loadCapaciteit();
  state.statusStreef = await loadStatusStreef();
  state.doorlooptijdNorm = await loadDoorlooptijdNorm();
  state.blokkadeUitsluiten = await loadBlokkadeUitsluiten();
  state.gatenUitsluiten = await loadGatenUitsluiten();
  state.opvolging = await loadOpvolging();
}

// Een belofte die niet eindeloos mag duren. Nodig voor de datamap: staat een
// bestand in OneDrive als "alleen online", dan kan het uitlezen minutenlang
// hangen — en zonder grens hangt het hele dashboard mee.
function metTijdslimiet(belofte, ms, melding) {
  let klok;
  return Promise.race([
    Promise.resolve(belofte).finally(() => clearTimeout(klok)),
    new Promise((_, verwerp) => { klok = setTimeout(() => verwerp(new Error(melding)), ms); }),
  ]);
}
const MAP_TIJDSLIMIET_MS = 20000;

function tekenAllesNaLaden() {
  if (state.snapshots.length > 0) { renderDashboardFromState(); return; }
  setDashboardEmpty('dashboard', 'dashboard-empty', true);
  // Ook het invoerscherm, want zonder data hoort de terugknop van de laatste
  // plakactie te verdwijnen. Stond die er nog, dan wees hij naar een plakactie
  // die niet meer bestaat.
  renderLijstKeuze();
  renderTypeFilterCard();
  renderStatusStreefCard();
  renderBlokkadeUitsluitenCard();
  renderMeetGatenCard();
  renderDataMapCard();
  renderBackupReminder();
  renderBackupStatus();
}

// De datamap synchroniseren. Bewust NA het tekenen en met een tijdslimiet:
// het dashboard moet bruikbaar zijn op de lokale kopie, ook als de map traag
// of onbereikbaar is. Anders maakt een haperende netwerkmap de hele tool
// onbruikbaar — en dan kun je de koppeling niet eens meer losmaken, want
// daarvoor moet je kunnen klikken.
async function synchroniseerDataMapBijStart() {
  try {
    state.dataMap.handle = await metTijdslimiet(loadMapHandle(), 5000, 'de opgeslagen map kon niet worden gelezen');
  } catch (e) {
    state.dataMap.fout = e.message || String(e);
    renderDataMapCard();
    return;
  }
  if (!state.dataMap.handle) { renderDataMapCard(); return; }
  state.dataMap.naam = state.dataMap.handle.name || '';
  renderDataMapCard();
  try {
    const uitkomst = await metTijdslimiet(
      mapSynchroniseerBijStart(), MAP_TIJDSLIMIET_MS,
      `de map reageerde niet binnen ${MAP_TIJDSLIMIET_MS / 1000} seconden — er is met de lokale kopie verder gewerkt`);
    state.dataMap.bronBijStart = uitkomst ? uitkomst.uitkomst : null;
  } catch (e) {
    state.dataMap.fout = e.message || String(e);
  }
  renderDataMapCard();
  if (state.dataMap.bronBijStart === 'map-nieuwer') tekenAllesNaLaden();
}

async function reloadAllStateAndRender() {
  state.snapshots = await loadSnapshots();
  state.lastBackupAt = await loadLastBackupAt();
  await laadInstellingenInState();
  // Eerst tekenen op wat lokaal staat, dan pas de map erbij halen.
  tekenAllesNaLaden();
  await synchroniseerDataMapBijStart();
}

function wireEvents() {
  document.querySelectorAll('[data-goto-invoer]').forEach(btn => {
    btn.addEventListener('click', () => {
      switchTab('invoer');
      const textarea = document.getElementById(btn.dataset.gotoInvoer);
      if (textarea) { textarea.scrollIntoView({ block: 'center' }); textarea.focus(); }
    });
  });

  // "De norm klopt niet" is de eerste gedachte bij een lijst die te lang of te
  // kort is. Vanuit de lijst moet je die dus kunnen bijstellen zonder eerst te
  // gaan zoeken waar dat ook alweer stond.
  // "Dat getal klopt niet" is de eerste gedachte bij een cijfer dat op een
  // invoer leunt. Vanaf de kaart moet je die invoer dus kunnen bijstellen
  // zonder te gaan zoeken waar 'ie ook alweer stond. Gedelegeerd, want deze
  // knoppen worden bij elke hertekening opnieuw opgebouwd.
  document.body.addEventListener('click', (e) => {
    const naarWerk = e.target.closest('[data-goto-werklijst]');
    if (naarWerk) {
      // Vanaf een samenvatting op Prognose naar de werklijst, meteen gefilterd
      // op de reden waar je op klikte. Zonder dat filter kom je aan op een
      // lijst van dertig regels en mag je zelf gaan zoeken.
      state.werklijstFilter = naarWerk.dataset.gotoWerklijst || null;
      switchTab('data');
      renderWerklijstCard();
      const kaart = document.getElementById('werklijst-card');
      if (kaart) kaart.scrollIntoView({ block: 'start' });
      return;
    }
    const knop = e.target.closest('[data-goto-instelling]');
    if (!knop) return;
    const kaart = document.getElementById(knop.dataset.gotoInstelling);
    // Welk tabblad die kaart draagt, vragen we aan de kaart zelf in plaats van
    // het hier vast te leggen. Sinds Instellingen is gesplitst in Beheer en
    // Meetafspraken staan de kaarten niet meer allemaal op één tabblad, en zo
    // blijft dit ook kloppen als er ooit weer iets verhuist.
    const paneel = kaart ? kaart.closest('[data-tab-panel]') : null;
    switchTab(paneel ? paneel.dataset.tabPanel : 'meetafspraken');
    if (kaart) kaart.scrollIntoView({ block: 'center' });
    const veld = document.getElementById(knop.dataset.gotoVeld || '');
    if (veld) veld.focus();
  });

  document.getElementById('export-backup-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('backup-status');
    try {
      await exportBackup();
      statusEl.textContent = 'Back-up gedownload.';
      renderBackupStatus();
    } catch (e) {
      statusEl.textContent = 'Exporteren mislukt: ' + e.message;
    }
  });

  document.getElementById('import-backup-btn').addEventListener('click', () => {
    document.getElementById('import-backup-input').click();
  });

  document.getElementById('export-static-btn').addEventListener('click', () => {
    const statusEl = document.getElementById('export-static-status');
    try {
      const html = buildStandaloneExport();
      const blob = new Blob([html], { type: 'text/html' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `nus-dashboard-${new Date().toISOString().slice(0, 10)}.html`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      statusEl.textContent = 'Interactief dashboard gedownload.';
    } catch (e) {
      statusEl.textContent = 'Exporteren mislukt: ' + e.message;
    }
  });

  document.getElementById('cleanup-btn').addEventListener('click', async () => {
    const statusEl = document.getElementById('cleanup-status');
    if (!confirm('Blokkade-redenen opschonen voor orders die niet meer in de actuele lijst voorkomen? Weekgegevens blijven bewaard.')) return;
    const { blockRemoved } = cleanupOldStatusData();
    if (blockRemoved.length === 0) { statusEl.textContent = 'Niets om op te schonen.'; return; }
    await saveOvBlockStatusMap(state.ovBlockStatus, blockRemoved);
    statusEl.textContent = `${blockRemoved.length} verouderde aantekening${blockRemoved.length === 1 ? '' : 'en'} verwijderd.`;
    renderDashboardFromState();
  });

  document.getElementById('copy-summary-btn').addEventListener('click', async () => {
    const btn = document.getElementById('copy-summary-btn');
    const original = btn.textContent;
    try {
      await navigator.clipboard.writeText(buildWeekSummaryText());
      btn.textContent = '✅ Gekopieerd!';
    } catch (e) {
      btn.textContent = '⚠️ Kopiëren mislukt';
    }
    setTimeout(() => { btn.textContent = original; }, 2000);
  });


  document.getElementById('import-backup-input').addEventListener('change', async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    const statusEl = document.getElementById('backup-status');
    let backup;
    try {
      backup = await leesBackup(file);
    } catch (err) {
      statusEl.textContent = 'Importeren mislukt: ' + err.message;
      return;
    }
    // Niet "dit overschrijft alles, doorgaan?" maar wát er dan weg zou gaan.
    const vgl = backupVergelijking(backup);
    const regels = [
      'Dit vervangt alles wat er nu in dit dashboard staat.',
      '',
      `Nu in het dashboard: ${vgl.nuAantal} opgeslagen updates${vgl.nuTot ? ` (t/m ${fmtDag(vgl.nuTot, true)})` : ''}`,
      `In dit bestand:      ${vgl.straksAantal} opgeslagen updates${vgl.straksTot ? ` (t/m ${fmtDag(vgl.straksTot, true)})` : ''}`,
    ];
    if (vgl.verliesUpdates > 0 || (vgl.nuTot && vgl.straksTot && vgl.straksTot < vgl.nuTot)) {
      regels.push('', `LET OP: dit bestand is ouder of kleiner dan wat je nu hebt.`);
      if (vgl.verliesUpdates > 0) regels.push(`Je raakt ${vgl.verliesUpdates} update(s) kwijt.`);
      if (vgl.nuTot && vgl.straksTot && vgl.straksTot < vgl.nuTot) {
        regels.push(`Historie na ${fmtDag(vgl.straksTot, true)} verdwijnt.`);
      }
      regels.push('Maak eerst een back-up van de huidige stand als je twijfelt.');
    }
    regels.push('', 'Doorgaan?');
    if (!confirm(regels.join('\n'))) { statusEl.textContent = 'Importeren afgebroken.'; return; }
    try {
      await pasBackupToe(backup);
      await reloadAllStateAndRender();
      document.getElementById('bijna-verlopen-threshold-input').value = state.bijnaVerlopenThreshold;
  document.getElementById('cap-meetdienst').value = state.capaciteit.meetdienst;
  document.getElementById('cap-mio').value = state.capaciteit.mio;
      statusEl.textContent = 'Back-up hersteld.';
    } catch (e) {
      statusEl.textContent = 'Importeren mislukt: ' + e.message;
    }
  });

  document.getElementById('process-btn').addEventListener('click', async () => {
    const textarea = document.getElementById('paste-input');
    const raw = textarea.value;
    const statusEl = document.getElementById('process-status');
    const week = document.getElementById('week-date').value;
    if (!raw.trim()) { statusEl.textContent = 'Plak eerst tekst.'; return; }
    if (!week) { statusEl.textContent = 'Kies een weekdatum.'; return; }

    const { storingen, errors } = parseText(raw);
    const lijst = state.lijstSoort;
    if (storingen.length === 0) {
      statusEl.textContent = 'Geen storingen herkend — controleer het formaat hieronder.';
      showParseWarning(errors, 0);
      return;
    }

    // Elke keer verwerken voegt een nieuw punt in de tijd toe (ook meerdere
    // keren per dag) i.p.v. een eerdere update van dezelfde datum te
    // overschrijven — zo blijft "Nieuw binnengekomen"/"Afgesloten" en de
    // doorlooptijd altijd de vergelijking met je vórige update, niet met
    // gisteren, ook als je vandaag al eerder bijgewerkt hebt.
    const snaps = await loadSnapshots();

    // Vangnet tegen de klassieke vergissing: een ander overzicht plakken maar
    // "NUS-storingen" laten staan. Dat zou de hele werkvoorraad wegvagen,
    // want wat niet in de lijst staat geldt als opgelost.
    //
    // Eerste signaal: de tekst bestaat onmiskenbaar uit klantaanvragen terwijl
    // er iets anders gekozen staat. Bij een gemengde lijst valt de herkenning
    // terug op "nus" en is er niets zeker genoeg om over te waarschuwen.
    const herkend = afleidenLijstSoort(storingen);
    if (herkend !== 'nus' && herkend !== lijst) {
      const door = confirm(`Deze tekst bestaat volledig uit ${LIJST_LABELS[herkend].toLowerCase()}, maar je hebt "${LIJST_LABELS[lijst]}" gekozen.\n\nOpslaan als ${LIJST_LABELS[lijst]} betekent dat alles wat nu in die lijst staat als opgelost telt. Toch doorgaan?`);
      if (!door) { statusEl.textContent = 'Niets opgeslagen — kies hierboven de juiste lijst.'; return; }
    }

    const vorigeVanLijst = snaps.slice()
      .sort((a, b) => a.savedAt.localeCompare(b.savedAt))
      .filter(sn => lijstSoortVan(sn) === lijst).pop();
    // Tweede signaal: de lijst is ineens veel korter. Dit stond op 40% — dan
    // moest je bijna tweederde kwijt zijn voordat er iets gebeurde, en een
    // plaksel waarin de hélft ontbrak ging er geruisloos doorheen. Elke
    // ontbrekende order wordt als opgelost geboekt, en dat vervuilt de
    // doorlooptijden, de boxplot en de lichtingen in "Blijft liggen" voorgoed.
    //
    // Nu bij een kwart of meer weg, met een ondergrens van 5 orders zodat
    // kleine lijsten geen
    // gezeur opleveren. Dat moet zeldzaam blijven: gaat dit elke week af, dan
    // klik je het weg zonder te lezen en is het niets meer waard — dan is de
    // drempel te scherp en mag hij omhoog.
    const vorigAantal = vorigeVanLijst ? vorigeVanLijst.storingen.length : 0;
    const weg = vorigAantal - storingen.length;
    if (vorigAantal >= 5 && weg >= 5 && storingen.length <= vorigAantal * 0.75) {
      const pct = Math.round((weg / vorigAantal) * 100);
      const door = confirm(`Deze plakactie bevat ${storingen.length} regels, terwijl "${LIJST_LABELS[lijst]}" er op ${vorigeVanLijst.week} ${vorigAantal} had. Dat is ${weg} minder (${pct}%).\n\nAlles wat niet in de lijst staat wordt als opgelost geboekt, en dat telt mee in alle doorlooptijden. Klopt het dat dit de volledige lijst is, en dat je de juiste lijstsoort hebt gekozen?`);
      if (!door) { statusEl.textContent = 'Niets opgeslagen — kies eventueel eerst de juiste lijst hierboven.'; return; }
    }

    enrichWithCarriedForwardOvFields(storingen, snaps);
    // De blokkade-reden staat in een aparte lijst die alleen de HUIDIGE stand
    // bewaart: hef je een blokkade op, dan is niet meer terug te zien dat 'ie
    // er ooit was. Door 'm bij elke update mee te schrijven in de momentopname
    // bouwt zich vanzelf een geschiedenis op, en kan over een paar maanden
    // worden uitgerekend hoeveel tijd elke blokkade-reden werkelijk kost.
    // Nu nog zonder zichtbaar effect — puur het vastleggen.
    storingen.forEach(s => {
      const reden = (state.ovBlockStatus[s.order] || {}).reason;
      if (reden) s.blokkadeReden = reden;
    });
    const snapshot = { week, savedAt: new Date().toISOString(), lijst, storingen };
    snaps.push(snapshot);
    try {
      await saveSnapshots(snaps);
    } catch (err) {
      statusEl.textContent = err.message;
      return;
    }
    state.snapshots = snaps;

    renderDashboardFromState();
    showParseWarning(errors, storingen.length);
    // Klantaanvragen apart benoemen, anders lijkt het alsof er meer storingen
    // in zitten dan er werkelijk zijn.
    const aantalAanvragen = storingen.filter(isKlantaanvraag).length;
    const delen = [`${storingen.length} regels verwerkt in "${LIJST_LABELS[lijst]}" voor week ${week}`];
    if (lijst === 'nus' && aantalAanvragen > 0) delen.push(`waarvan ${aantalAanvragen} ${aantalAanvragen === 1 ? 'klantaanvraag' : 'klantaanvragen'}`);
    if (errors.length) delen.push(`${errors.length} regels niet herkend`);
    // Types buiten het filter tellen nergens mee; dat moet je weten op het
    // moment dat je plakt, niet pas als een getal niet blijkt te kloppen.
    const buitenFilter = storingen.filter(st => !isKlantaanvraag(st) && !isTypeIncluded(st));
    if (buitenFilter.length > 0) {
      const types = Array.from(new Set(buitenFilter.map(st => st.type)));
      delen.push(`LET OP: ${buitenFilter.length} ${buitenFilter.length === 1 ? 'regel telt' : 'regels tellen'} niet mee (${types.join(', ')}) — zet het type aan op de Data-pagina`);
    }
    statusEl.textContent = delen.join(', ');
    textarea.value = '';
    state.lijstHerkend = null;
    state.lijstHandmatig = false;
    renderLijstKeuze();
  });

  document.querySelectorAll('#lijst-soort button[data-lijst]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.lijstSoort = btn.dataset.lijst;
      // Vanaf nu niet meer automatisch omzetten: de gebruiker weet zelf uit
      // welk overzicht hij kopieerde.
      state.lijstHandmatig = true;
      renderLijstKeuze();
    });
  });

  const pasteInput = document.getElementById('paste-input');
  if (pasteInput) {
    let herkenTimer = null;
    pasteInput.addEventListener('input', () => {
      clearTimeout(herkenTimer);
      herkenTimer = setTimeout(() => {
        const raw = pasteInput.value;
        if (!raw.trim()) {
          state.lijstHerkend = null;
        } else {
          const { storingen } = parseText(raw);
          state.lijstHerkend = storingen.length ? afleidenLijstSoort(storingen) : null;
          if (state.lijstHerkend && !state.lijstHandmatig) state.lijstSoort = state.lijstHerkend;
        }
        renderLijstKeuze();
      }, 250);
    });
  }

  document.getElementById('clear-all-btn').addEventListener('click', async () => {
    if (!confirm('Alle opgeslagen weken verwijderen? Dit kan niet ongedaan worden gemaakt.')) return;
    await clearSnapshots();
    state.snapshots = [];
    setDashboardEmpty('dashboard', 'dashboard-empty', true);
  });

  document.querySelectorAll('.toggle-table').forEach(btn => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.target;
      if (target === 'regio-chart') {
        state.regioViewMode = state.regioViewMode === 'chart' ? 'table' : 'chart';
        btn.textContent = state.regioViewMode === 'chart' ? 'Toon als tabel' : 'Toon als grafiek';
        const latest = state.snapshots[state.snapshots.length - 1];
        if (latest) renderRegioChart(filterByActive(typeFiltered(latest.storingen)));
      } else if (target === 'trend-chart') {
        state.trendViewMode = state.trendViewMode === 'chart' ? 'table' : 'chart';
        btn.textContent = state.trendViewMode === 'chart' ? 'Toon als tabel' : 'Toon als grafiek';
        renderTrendChart(chronoSnapshots());
      } else if (target === 'boxplot') {
        state.boxplotViewMode = state.boxplotViewMode === 'chart' ? 'table' : 'chart';
        renderBoxplotCard();
      }
    });
  });

  document.getElementById('table-all').addEventListener('click', e => {
    const th = e.target.closest('th[data-key]');
    if (!th) return;
    if (state.sortState.key === th.dataset.key) state.sortState.dir *= -1;
    else { state.sortState.key = th.dataset.key; state.sortState.dir = 1; }
    const latest = state.snapshots[state.snapshots.length - 1];
    if (latest) renderTableAll(filterByActive(typeFiltered(latest.storingen)));
  });

  document.getElementById('table-search').addEventListener('input', e => {
    state.searchQuery = e.target.value;
    const latest = state.snapshots[state.snapshots.length - 1];
    if (latest) renderTableAll(filterByActive(typeFiltered(latest.storingen)));
  });

  document.getElementById('gebied-plaatsen-body').addEventListener('click', e => {
    const toggle = e.target.closest('.recidive-toggle[data-gebied-plaats]');
    if (toggle) {
      const plaats = toggle.dataset.gebiedPlaats;
      if (state.gebiedOpen.has(plaats)) state.gebiedOpen.delete(plaats);
      else state.gebiedOpen.add(plaats);
      renderGebiedPlaatsenCard();
      return;
    }
    const th = e.target.closest('th[data-key]');
    if (!th) return;
    if (state.gebiedSortState.key === th.dataset.key) state.gebiedSortState.dir *= -1;
    else { state.gebiedSortState.key = th.dataset.key; state.gebiedSortState.dir = 1; }
    renderGebiedPlaatsenCard();
  });

  document.getElementById('wv-gebied-body').addEventListener('click', e => {
    const th = e.target.closest('th[data-key]');
    if (!th) return;
    if (state.wvSortState.key === th.dataset.key) state.wvSortState.dir *= -1;
    else { state.wvSortState.key = th.dataset.key; state.wvSortState.dir = 1; }
    renderWvGebiedCard();
  });

  document.getElementById('stagnatie-body').addEventListener('click', e => {
    // Een normvak aanklikken filtert de tabel; nog eens aanklikken haalt het
    // filter er weer af, zodat je er nooit in vast komt te zitten.
    const vak = e.target.closest('[data-stagnatie-filter]');
    if (vak) {
      const gekozen = vak.dataset.stagnatieFilter || null;
      state.stagnatieFilter = (gekozen && state.stagnatieFilter === gekozen) ? null : gekozen;
      renderStagnatieCard();
      return;
    }
    const th = e.target.closest('th[data-key]');
    if (!th) return;
    if (state.stagnatieSortState.key === th.dataset.key) state.stagnatieSortState.dir *= -1;
    else { state.stagnatieSortState.key = th.dataset.key; state.stagnatieSortState.dir = 1; }
    renderStagnatieCard();
  });

  // Eén gedelegeerde luisteraar voor álle ordernummers, waar ze ook staan:
  // de tabellen worden voortdurend opnieuw opgebouwd, dus per knop een eigen
  // luisteraar hangen zou ze bij elke render opnieuw moeten koppelen.
  document.addEventListener('click', e => {
    const link = e.target.closest('.order-link');
    if (!link) return;
    openTimeline(link.dataset.order);
  });

  const timelineModal = document.getElementById('timeline-modal');
  const timelineClose = document.getElementById('timeline-close');
  if (timelineClose && timelineModal) {
    timelineClose.addEventListener('click', () => {
      if (typeof timelineModal.close === 'function') timelineModal.close();
      else timelineModal.removeAttribute('open');
    });
  }
  // Klik op de achtergrond sluit ook — <dialog> vangt die klik zelf op, dus we
  // kijken of de klik buiten het inhoudsvlak viel.
  if (timelineModal) {
    timelineModal.addEventListener('click', e => {
      if (e.target !== timelineModal) return;
      const r = timelineModal.getBoundingClientRect();
      const buiten = e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      if (buiten && typeof timelineModal.close === 'function') timelineModal.close();
    });
  }

  const historieSearch = document.getElementById('historie-search');
  if (historieSearch) {
    historieSearch.addEventListener('input', () => {
      state.historieQuery = historieSearch.value;
      renderHistorieSearch();
    });
  }

  document.getElementById('historie-body').addEventListener('click', e => {
    const th = e.target.closest('th[data-key]');
    if (!th) return;
    if (state.historieSortState.key === th.dataset.key) state.historieSortState.dir *= -1;
    else { state.historieSortState.key = th.dataset.key; state.historieSortState.dir = 1; }
    renderHistorieSearch();
  });

  document.getElementById('recidive-body').addEventListener('click', e => {
    const toggle = e.target.closest('.recidive-toggle');
    if (toggle) {
      const key = toggle.dataset.recidiveKey;
      if (state.recidiveOpen.has(key)) state.recidiveOpen.delete(key);
      else state.recidiveOpen.add(key);
      renderRecidiveCard();
      return;
    }
    const th = e.target.closest('th[data-key]');
    if (!th) return;
    if (state.recidiveSortState.key === th.dataset.key) state.recidiveSortState.dir *= -1;
    else { state.recidiveSortState.key = th.dataset.key; state.recidiveSortState.dir = 1; }
    renderRecidiveCard();
  });

  document.getElementById('cap-save-btn').addEventListener('click', async () => {
    const lees = (id) => {
      const v = parseInt(document.getElementById(id).value, 10);
      return Number.isFinite(v) && v >= 0 ? v : 0;
    };
    state.capaciteit = { meetdienst: lees('cap-meetdienst'), mio: lees('cap-mio') };
    await saveCapaciteit(state.capaciteit);
    document.getElementById('cap-meetdienst').value = state.capaciteit.meetdienst;
    document.getElementById('cap-mio').value = state.capaciteit.mio;
    document.getElementById('cap-status').textContent = 'Opgeslagen.';
    if (state.snapshots.length > 0) renderDashboardFromState();
  });

  // Meetellen terwijl je typt: anders zie je pas na opslaan dat de zes
  // streefwaarden samen niet in het traject passen.
  document.getElementById('status-streef-card').addEventListener('input', e => {
    if (e.target.matches('input[data-streef-status], #doorlooptijd-norm-input')) toonStreefSom();
  });

  document.getElementById('status-streef-save-btn').addEventListener('click', async () => {
    const streef = {};
    document.querySelectorAll('#status-streef-body input[data-streef-status]').forEach(inp => {
      // Leeg laten is een keuze, geen fout: dan wordt er tegen de mediaan
      // afgemeten. Alleen ingevulde, geldige waarden worden bewaard.
      const v = parseInt(inp.value, 10);
      if (Number.isFinite(v) && v >= 0) streef[inp.dataset.streefStatus] = v;
    });
    const normVeld = document.getElementById('doorlooptijd-norm-input');
    const norm = parseInt(normVeld.value, 10);
    state.doorlooptijdNorm = Number.isFinite(norm) && norm > 0 ? norm : DEFAULT_DOORLOOPTIJD_NORM;
    normVeld.value = state.doorlooptijdNorm;
    state.statusStreef = streef;
    await saveStatusStreef(streef);
    await saveDoorlooptijdNorm(state.doorlooptijdNorm);
    const ingevuld = Object.keys(streef).length;
    document.getElementById('status-streef-status').textContent = ingevuld === 0
      ? `Opgeslagen — traject ${state.doorlooptijdNorm} dagen; per status wordt tegen de gemeten mediaan afgemeten.`
      : `Opgeslagen — traject ${state.doorlooptijdNorm} dagen, ${ingevuld} van de ${OV_STATUS_ORDER.length} statussen met een streefwaarde.`;
    if (state.snapshots.length > 0) renderDashboardFromState();
    else renderStatusStreefCard();
  });

  document.getElementById('gaten-uitsluiten').addEventListener('change', async (e) => {
    state.gatenUitsluiten = e.target.checked;
    await saveGatenUitsluiten(state.gatenUitsluiten);
    if (state.snapshots.length > 0) renderDashboardFromState();
    else renderMeetGatenCard();
  });

  document.getElementById('blokkade-save-btn').addEventListener('click', async () => {
    const aangevinkt = Array.from(document.querySelectorAll('#blokkade-uitsluiten-body input[data-blokkade-reden]'))
      .filter(i => i.checked)
      .map(i => i.dataset.blokkadeReden);
    state.blokkadeUitsluiten = aangevinkt;
    await saveBlokkadeUitsluiten(aangevinkt);
    document.getElementById('blokkade-status').textContent = aangevinkt.length === 0
      ? 'Opgeslagen — alle blokkades tellen weer mee in de doorlooptijd.'
      : `Opgeslagen — ${blokkadeUitgeslotenTekst()} ${aangevinkt.length === 1 ? 'telt' : 'tellen'} niet mee in de doorlooptijd.`;
    if (state.snapshots.length > 0) renderDashboardFromState();
    else renderBlokkadeUitsluitenCard();
  });

  document.getElementById('copy-werklijst-btn').addEventListener('click', async () => {
    const btn = document.getElementById('copy-werklijst-btn');
    const origineel = btn.textContent;
    try {
      // Precies wat er nu op het scherm staat, inclusief het actieve filter.
      await navigator.clipboard.writeText(document.getElementById('werklijst-body').dataset.copyText || '');
      btn.textContent = '✅ Gekopieerd!';
    } catch (e) {
      btn.textContent = '⚠️ Kopiëren mislukt';
    }
    setTimeout(() => { btn.textContent = origineel; }, 2000);
  });

  document.getElementById('copy-dubbel-btn').addEventListener('click', async () => {
    const btn = document.getElementById('copy-dubbel-btn');
    const origineel = btn.textContent;
    try {
      await navigator.clipboard.writeText(buildDubbeleMeldingenText());
      btn.textContent = '✅ Gekopieerd!';
    } catch (e) {
      btn.textContent = '⚠️ Kopiëren mislukt';
    }
    setTimeout(() => { btn.textContent = origineel; }, 2000);
  });

  document.getElementById('copy-blokkade-btn').addEventListener('click', async () => {
    const btn = document.getElementById('copy-blokkade-btn');
    const origineel = btn.textContent;
    try {
      await navigator.clipboard.writeText(buildBlokkadeText());
      btn.textContent = '✅ Gekopieerd!';
    } catch (e) {
      btn.textContent = '⚠️ Kopiëren mislukt';
    }
    setTimeout(() => { btn.textContent = origineel; }, 2000);
  });

  document.getElementById('copy-overleg-btn').addEventListener('click', async () => {
    const btn = document.getElementById('copy-overleg-btn');
    const original = btn.textContent;
    try {
      await navigator.clipboard.writeText(buildOverlegText());
      btn.textContent = '✅ Gekopieerd!';
    } catch (e) {
      btn.textContent = '⚠️ Kopiëren mislukt';
    }
    setTimeout(() => { btn.textContent = original; }, 2000);
  });


  document.getElementById('ritlijst-btn').addEventListener('click', () => {
    const btn = document.getElementById('ritlijst-btn');
    const origineel = btn.textContent;
    try {
      downloadRitlijst();
      btn.textContent = '✅ Gedownload';
    } catch (e) {
      btn.textContent = '⚠️ Mislukt';
      showErrorToast('Ritlijst maken is mislukt: ' + e.message);
    }
    setTimeout(() => { btn.textContent = origineel; }, 2000);
  });

  document.getElementById('copy-clusters-btn').addEventListener('click', async () => {
    const btn = document.getElementById('copy-clusters-btn');
    const original = btn.textContent;
    try {
      await navigator.clipboard.writeText(buildClusterText());
      btn.textContent = '✅ Gekopieerd!';
    } catch (e) {
      btn.textContent = '⚠️ Kopiëren mislukt';
    }
    setTimeout(() => { btn.textContent = original; }, 2000);
  });

  document.querySelectorAll('#trend-groep button[data-trend-groep]').forEach(btn => {
    btn.addEventListener('click', () => { state.trendGroep = btn.dataset.trendGroep; renderTrendChart(chronoSnapshots()); });
  });
  document.querySelectorAll('#trend-periode button[data-trend-periode]').forEach(btn => {
    btn.addEventListener('click', () => { state.trendPeriode = btn.dataset.trendPeriode; renderTrendChart(chronoSnapshots()); });
  });
  document.querySelectorAll('#boxplot-schaal button[data-boxplot-schaal]').forEach(btn => {
    btn.addEventListener('click', () => { state.boxplotSchaal = btn.dataset.boxplotSchaal; renderBoxplotCard(); });
  });

  document.querySelectorAll('#inuit-periode button[data-inuit-periode]').forEach(btn => {
    btn.addEventListener('click', () => { state.inUitPeriode = btn.dataset.inuitPeriode; renderInUitCard(); });
  });

  document.querySelectorAll('#cluster-mode button[data-cluster-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.clusterMode = btn.dataset.clusterMode;
      renderClusterCard();
    });
  });

  document.querySelectorAll('#recidive-mode button[data-recidive-mode]').forEach(btn => {
    btn.addEventListener('click', () => {
      state.recidiveMode = btn.dataset.recidiveMode;
      // De sleutels zijn per weergave anders, dus een uitgeklapte straat zou
      // in de assetweergave nergens meer op passen.
      state.recidiveOpen = new Set();
      // De sorteersleutels verschillen per weergave; terug naar de standaard
      // voorkomt dat er op een kolom gesorteerd blijft die er niet meer is.
      state.recidiveSortState = { key: state.recidiveMode === 'plaats' ? 'plekken' : 'aantal', dir: -1 };
      renderRecidiveCard();
    });
  });

  document.getElementById('add-type-btn').addEventListener('click', async () => {
    const input = document.getElementById('new-type-input');
    const val = input.value.trim();
    if (!val) return;
    if (!state.typeWhitelist.includes(val)) state.typeWhitelist.push(val);
    await saveTypeWhitelist(state.typeWhitelist);
    input.value = '';
    renderDashboardFromState();
  });

  document.getElementById('bijna-verlopen-threshold-input').addEventListener('change', async e => {
    const statusEl = document.getElementById('bijna-verlopen-threshold-status');
    const n = Math.round(Number(e.target.value));
    if (!Number.isFinite(n) || n < 1 || n > 14) {
      e.target.value = state.bijnaVerlopenThreshold;
      statusEl.textContent = 'Kies een waarde tussen 1 en 14.';
      return;
    }
    e.target.value = n;
    state.bijnaVerlopenThreshold = n;
    await saveBijnaVerlopenThreshold(n);
    statusEl.textContent = 'Opgeslagen.';
    if (state.snapshots.length > 0) renderDashboardFromState();
  });

}

// Echte tabbladen: precies één paneel zichtbaar tegelijk, in plaats van één
// lange scrollpagina. De hash in de adresbalk (#/invoer, #/data,
// #/instellingen) is de bron van waarheid — dat geeft "gratis" een werkende
// terug-knop en een herlaad die op hetzelfde tabblad blijft staan, zonder een
// eigen sessionStorage-bijhoudmechanisme nodig te hebben.
const TAB_HASH_ROUTES = { invoer: '#/invoer', data: '#/data', gebieden: '#/gebieden', overleg: '#/overleg', prognose: '#/prognose', historie: '#/historie', beheer: '#/beheer', meetafspraken: '#/meetafspraken' };
const HASH_TO_TAB = {
  '#/invoer': 'invoer', '#/data': 'data', '#/gebieden': 'gebieden', '#/overleg': 'overleg',
  '#/prognose': 'prognose', '#/historie': 'historie',
  '#/beheer': 'beheer', '#/meetafspraken': 'meetafspraken',
  // Het tabblad Instellingen is in december 2026 gesplitst in Beheer en
  // Meetafspraken. Oude links en bladwijzers komen op Beheer uit; dat is waar
  // de back-up en de datamap staan, en dus waar iemand met een oude link het
  // vaakst naar op zoek is.
  '#/instellingen': 'beheer',
};

// Past alleen de zichtbare panelen/knoppen aan — geen hash-manipulatie hier,
// zodat dit ook veilig als reactie op een hashchange-event aangeroepen kan
// worden zonder een tweede navigatie te triggeren.
function applyTab(tab) {
  document.querySelectorAll('.tab-panel').forEach(p => {
    p.classList.toggle('hidden', p.dataset.tabPanel !== tab);
  });
  document.querySelectorAll('.tab-btn').forEach(b => {
    const active = b.dataset.tab === tab;
    b.classList.toggle('active', active);
    b.setAttribute('aria-selected', active ? 'true' : 'false');
  });
}

// Aangeroepen bij een klik op een navigatie-knop: past het paneel meteen
// (synchroon) toe — anders zou een aanroeper die er direct op vertrouwt dat
// het doelpaneel al zichtbaar is (bv. scrollIntoView/focus op "Naar Invoer")
// nog een fractie te vroeg komen, omdat een hash-wijziging pas ASYNCHROON een
// hashchange-event vuurt — en werkt daarna de hash bij voor de terug-knop.
function switchTab(tab) {
  applyTab(tab);
  const hash = TAB_HASH_ROUTES[tab] || TAB_HASH_ROUTES.data;
  if (location.hash !== hash) location.hash = hash;
}

// Aangeroepen bij laden en bij elke hashchange (terug/vooruit-knop, handmatig
// aangepaste of gedeelde link). Onbekende of (in de bekijk-alleen export)
// verborgen tabbladen vallen terug op "data".
function resolveTabFromHash() {
  const tab = HASH_TO_TAB[location.hash] || 'data';
  const btn = document.querySelector(`.tab-btn[data-tab="${tab}"]`);
  applyTab((!btn || btn.classList.contains('hidden')) ? 'data' : tab);
}
function setupTabNav() {
  document.querySelectorAll('.tab-btn').forEach(btn => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });
  window.addEventListener('hashchange', resolveTabFromHash);
  resolveTabFromHash();
}

function applyStaticExportData() {
  document.body.classList.add('static-export');
  const bannerEl = document.getElementById('static-export-banner');
  const exportedAt = STATIC_DATA.exportedAt ? fmtDate(STATIC_DATA.exportedAt) : null;
  bannerEl.textContent = 'Momentopname' + (exportedAt ? ` van ${exportedAt}` : '') + ' — bekijk-alleen. Voor de actuele versie of om iets aan te passen, ga naar degene die dit gedeeld heeft.';
  bannerEl.classList.remove('hidden');

  state.snapshots = STATIC_DATA.ovSnapshots || [];
  state.typeWhitelist = STATIC_DATA.typeWhitelist || [];
  state.ovBlockStatus = STATIC_DATA.ovBlockStatus || {};
  state.bijnaVerlopenThreshold = STATIC_DATA.bijnaVerlopenThreshold || DEFAULT_BIJNA_VERLOPEN_THRESHOLD;
  state.statusStreef = schoonStatusStreef(STATIC_DATA.statusStreef);
  state.doorlooptijdNorm = Number.isFinite(STATIC_DATA.doorlooptijdNorm) && STATIC_DATA.doorlooptijdNorm > 0
    ? STATIC_DATA.doorlooptijdNorm : DEFAULT_DOORLOOPTIJD_NORM;
  state.blokkadeUitsluiten = Array.isArray(STATIC_DATA.blokkadeUitsluiten)
    ? STATIC_DATA.blokkadeUitsluiten.filter(r => r in OV_BLOCK_REASON_LABELS)
    : DEFAULT_BLOKKADE_UITSLUITEN.slice();
  state.opvolging = STATIC_DATA.opvolging || {};
  state.gatenUitsluiten = STATIC_DATA.gatenUitsluiten !== false;

  if (state.snapshots.length > 0) renderDashboardFromState();
  else setDashboardEmpty('dashboard', 'dashboard-empty', true);

  // Beheer, Meetafspraken en Invoer hebben niets te doen in een bekijk-alleen
  // export: geen back-up, geen type-filter, geen naamlijsten, geen knoppen die
  // de cijfers veranderen, en niets om te plakken.
  ['beheer', 'meetafspraken', 'invoer'].forEach(tab => {
    const btn = document.querySelector(`.tab-btn[data-tab="${tab}"]`);
    if (btn) btn.classList.add('hidden');
  });
}

// De uitleg onder elke kaarttitel achter een "i" zetten.
//
// Elke kaart heeft een alinea die uitlegt wat er staat en waarom. Dat is waar
// bij de eerste keer lezen, en daarna is het ruis: je weet het al, en samen
// vullen ze een halve pagina voordat de eerste cijfers in beeld komen.
//
// Dit gebeurt hier in plaats van in de HTML, zodat er niet op 23 plekken
// hetzelfde knopje hoeft te staan en een nieuwe kaart het vanzelf krijgt. De
// tekst blijft gewoon in de HTML staan — hij wordt alleen ingeklapt — dus voor
// een schermlezer en voor zoeken in de pagina verandert er niets wezenlijks.
function verbergKaartUitleg() {
  document.querySelectorAll('section.card').forEach(kaart => {
    const kop = kaart.querySelector(':scope > .card-header') || kaart.querySelector(':scope > h2');
    if (!kop) return;
    const titel = kop.matches('h2') ? kop : kop.querySelector('h2');
    if (!titel || titel.querySelector('.uitleg-knop')) return;

    // Alle alinea's die direct op de titel volgen horen bij de uitleg. Eentje
    // is de regel, maar sommige kaarten hebben er twee — en dan moet het niet
    // zo zijn dat de eerste verdwijnt en de tweede blijft staan.
    const alineas = [];
    let volgende = kop.nextElementSibling;
    while (volgende && volgende.matches('p.muted.small')) {
      alineas.push(volgende);
      volgende = volgende.nextElementSibling;
    }
    if (alineas.length === 0) return;

    const vak = document.createElement('div');
    vak.className = 'kaart-uitleg hidden';
    alineas[0].before(vak);
    alineas.forEach(p => vak.appendChild(p));

    const knop = document.createElement('button');
    knop.type = 'button';
    knop.className = 'uitleg-knop';
    knop.textContent = 'i';
    knop.setAttribute('aria-expanded', 'false');
    knop.setAttribute('aria-label', 'Uitleg tonen');
    knop.title = 'Wat staat hier, en waarom?';
    knop.addEventListener('click', () => {
      const open = vak.classList.toggle('hidden') === false;
      knop.setAttribute('aria-expanded', String(open));
      knop.setAttribute('aria-label', open ? 'Uitleg verbergen' : 'Uitleg tonen');
      knop.classList.toggle('uitleg-knop-open', open);
    });
    titel.appendChild(knop);
  });
}

// Een pagina die bij een fout halverwege blijft staan is erger dan een pagina
// met een foutmelding: je ziet een dashboard dat nergens op reageert en weet
// niet of het aan jou ligt. Deze balk zegt wat er mis is en hoe je verder komt.
function toonOpstartFout(e) {
  console.error('Opstarten mislukt:', e);
  const banner = document.getElementById('opstart-fout');
  if (!banner) return;
  banner.innerHTML = `<strong>Het laden van je gegevens is misgegaan.</strong> `
    + `De tabbladen werken wel, dus je kunt naar Beheer om een back-up terug te zetten of de datamap los te koppelen. `
    + `Melding: ${esc(e && e.message ? e.message : String(e))}`;
  banner.classList.remove('hidden');
}

async function init() {
  document.getElementById('week-date').value = new Date().toISOString().slice(0, 10);
  wireEvents();
  renderLijstKeuze();
  // De navigatie staat bewust vóór het laden van de data. Gaat dat laden mis
  // of blijft het hangen, dan werkt het dashboard niet — maar kun je wél nog
  // klikken, en dus bij Beheer komen om het op te lossen.
  setupTabNav();
  verbergKaartUitleg();
  try {
    if (isStaticExport) applyStaticExportData();
    else await reloadAllStateAndRender();
    document.getElementById('bijna-verlopen-threshold-input').value = state.bijnaVerlopenThreshold;
    document.getElementById('cap-meetdienst').value = state.capaciteit.meetdienst;
    document.getElementById('cap-mio').value = state.capaciteit.mio;
  } catch (e) {
    toonOpstartFout(e);
  }
}

// Een fout buiten het opstarten om mag ook niet stil blijven: zonder server
// zijn er geen logboeken, dus als het scherm niets doet is dit het enige
// spoor dat de gebruiker heeft.
window.addEventListener('error', (e) => toonOpstartFout(e.error || e.message));
window.addEventListener('unhandledrejection', (e) => toonOpstartFout(e.reason));

document.addEventListener('DOMContentLoaded', init);
