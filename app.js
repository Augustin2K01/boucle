(function () {
'use strict';
const E = Engine, $ = id => document.getElementById(id), N = window.Native || null;
const lire = (k, d) => { try { const v = JSON.parse(localStorage.getItem(k)); return v == null ? d : v; } catch (e) { return d; } };
const ecrire = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } };
const esc = s => String(s == null ? '' : s).replace(/[<>&"]/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' }[c]));
const nb = (x, d = 0) => x.toLocaleString('fr-FR', { minimumFractionDigits: d, maximumFractionDigits: d });
const duree = h => { const m = Math.max(1, Math.round(h * 60)); return m < 60 ? m + ' min' : Math.floor(m / 60) + ' h ' + String(m % 60).padStart(2, '0'); };
const SERVEUR = 'https://brouter.de/brouter';
const COUL = { route: '#1D55D8', gravel: '#C2571A', course: '#D01E5E', trail: '#1B8A4E' };

const R = Object.assign({ sport: 'gravel', mode: 'boucle', km: {}, relief: 0, cap: null, fond: 'plan', vit: {}, serveur: SERVEUR, vue: null }, lire('reglages', {}));
const garder = () => ecrire('reglages', R);
const kmDe = s => R.km[s] || E.SPORTS[s].def, vitDe = s => R.vit[s] || E.SPORTS[s].vit;
let depart = null, departManuel = false, arrivee = null, moi = null;
let traces = [], actif = -1, jeton = 0, resSport = R.sport, resTitre = null;

/* ---------- réseau ---------- */
const attente = new Map(); let nid = 0;
class Reseau extends Error { constructor(m) { super(m); this.reseau = true; } }
function get(url, corps) {
  return new Promise((ok, ko) => {
    const id = ++nid; attente.set(id, { ok, ko });
    setTimeout(() => { if (attente.delete(id)) ko(new Reseau('Le serveur ne répond pas. Réessaie dans un instant.')); }, 95000);
    if (N) { if (corps != null) N.post(id, url, corps); else N.get(id, url); }
    else fetch(url, corps != null ? { method: 'POST', body: corps } : {}).then(async r => App.reply(id, r.status, await r.text()), () => App.reply(id, 0, ''));
  });
}
async function getJson(url) {
  let j; try { j = JSON.parse(await get(url)); } catch (e) { throw e.reseau || e.statut ? e : new Error('réponse illisible'); }
  return j;
}

/* Profils maison gravel / trail : envoyés au serveur BRouter, qui les garde sous un identifiant.
   Renvoie null si le serveur les refuse : le moteur prend alors le profil standard réglé « non goudronné ». */
const persos = {};
async function perso(sport) {
  const f = E.SPORTS[sport].perso; if (!f) return null;
  const v = persos[sport]; if (v && v.srv === R.serveur && Date.now() - v.t < 15 * 60000) return v.id;
  try {
    const txt = await (await fetch(f)).text();
    const j = JSON.parse(await Promise.race([get(R.serveur.replace(/\/+$/, '') + '/profile', txt), new Promise((_, ko) => setTimeout(() => ko(new Error('trop long')), 12000))]));
    if (j.error || !/^custom_/.test(j.profileid || '')) return null;
    persos[sport] = { id: j.profileid, srv: R.serveur, t: Date.now() }; return j.profileid;
  } catch (e) { return null; }
}

/* ---------- carte ---------- */
const OFM = 'https://tiles.openfreemap.org/styles/liberty', TERRE = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png';
const raster = (tiles, attribution, maxzoom) => ({ version: 8, sources: { r: { type: 'raster', tiles, tileSize: 256, maxzoom, attribution } }, layers: [{ id: 'fond', type: 'background', paint: { 'background-color': '#E6EBE2' } }, { id: 'r', type: 'raster', source: 'r' }] });
const FONDS = {
  plan: ['Plan', 'Net et rapide, relief ombré', OFM],
  velo: ['Vélo', 'CyclOSM : pistes, voies cyclables, revêtements', raster(['a', 'b', 'c'].map(s => `https://${s}.tile-cyclosm.openstreetmap.fr/cyclosm/{z}/{x}/{y}.png`), '© CyclOSM · © OpenStreetMap', 18)],
  topo: ['Topo', 'OpenTopoMap : courbes de niveau, sentiers', raster(['a', 'b', 'c'].map(s => `https://${s}.tile.opentopomap.org/{z}/{x}/{y}.png`), '© OpenTopoMap (CC-BY-SA) · © OpenStreetMap', 17)]
};
let relief3d = false, map = null;
const vide = { type: 'FeatureCollection', features: [] };
try {
  map = new maplibregl.Map({ container: 'map', style: FONDS[R.fond][2], center: R.vue ? R.vue.slice(0, 2) : [5.6, 49.9], zoom: R.vue ? R.vue[2] : 6.5, attributionControl: false, maxPitch: 70, fadeDuration: 120, dragRotate: true, pixelRatio: Math.min(window.devicePixelRatio || 1, 2.5) });
} catch (e) { setTimeout(() => toast('La carte ne peut pas s’afficher : mets à jour ton téléphone ou son navigateur.', 9000), 300); }
if (map) {
  map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-left');
  map.touchZoomRotate.enable(); map.on('style.load', couches);
  let planOk = false; map.on('style.load', () => planOk = true);
  map.on('error', e => { if (!planOk && R.fond === 'plan' && !map._secours) { map._secours = true; map.setStyle(FONDS.topo[2]); } });
  map.on('moveend', () => { const c = map.getCenter(); R.vue = [+c.lng.toFixed(5), +c.lat.toFixed(5), +map.getZoom().toFixed(2)]; garder(); });
  map.on('click', e => {
    const p = [e.lngLat.lng, e.lngLat.lat];
    if (document.body.dataset.vue === 'plan') { if (R.mode === 'point') placerArrivee(p, null); return; }
    const b = map.queryRenderedFeatures([[e.point.x - 14, e.point.y - 14], [e.point.x + 14, e.point.y + 14]], { layers: ['autres', 'trace'].filter(l => map.getLayer(l)) })[0];
    if (b && b.properties.i !== actif) { choisir(b.properties.i, true); }
  });
  // appui long : déplacer le départ
  let lt = null, l0 = null; const annule = () => { clearTimeout(lt); lt = null; };
  map.on('touchstart', e => { annule(); if (e.points.length > 1 || document.body.dataset.vue !== 'plan') return; l0 = e.point; const p = [e.lngLat.lng, e.lngLat.lat]; lt = setTimeout(() => { if (navigator.vibrate) navigator.vibrate(20); placerDepart(p, null, true); }, 550); });
  map.on('touchmove', e => { if (lt && (e.points.length > 1 || Math.hypot(e.point.x - l0.x, e.point.y - l0.y) > 8)) annule(); });
  map.on('touchend', annule); map.on('touchcancel', annule); map.on('movestart', annule);
}
function couches() {
  if (!map.getSource('terre')) {
    map.addSource('terre', { type: 'raster-dem', tiles: [TERRE], tileSize: 256, maxzoom: 13, encoding: 'terrarium', attribution: 'Relief : Mapzen / AWS' });
    if (R.fond === 'plan') {
      const av = map.getStyle().layers.find(l => /^(waterway|water|road|tunnel)/.test(l.id));
      map.addSource('ombre', { type: 'raster-dem', tiles: [TERRE], tileSize: 256, maxzoom: 13, encoding: 'terrarium' });
      map.addLayer({ id: 'ombrage', type: 'hillshade', source: 'ombre', paint: { 'hillshade-exaggeration': .35, 'hillshade-shadow-color': '#40564a' } }, av && av.id);
    }
  }
  map.setTerrain(relief3d ? { source: 'terre', exaggeration: 1.4 } : null);
  map.addSource('t', { type: 'geojson', data: vide }); map.addSource('ta', { type: 'geojson', data: vide });
  const rond = { 'line-join': 'round', 'line-cap': 'round' };
  map.addLayer({ id: 'autres', type: 'line', source: 'ta', layout: rond, paint: { 'line-color': '#4C6358', 'line-width': 4, 'line-opacity': .5 } });
  map.addLayer({ id: 'liseré', type: 'line', source: 't', layout: rond, paint: { 'line-color': '#fff', 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 6, 15, 11] } });
  map.addLayer({ id: 'trace', type: 'line', source: 't', layout: rond, paint: { 'line-color': COUL[resSport], 'line-width': ['interpolate', ['linear'], ['zoom'], 8, 3.5, 15, 6.5] } });
  const im = document.createElement('canvas'); im.width = im.height = 28; const x = im.getContext('2d');
  x.strokeStyle = '#fff'; x.lineWidth = 5; x.lineCap = x.lineJoin = 'round'; x.beginPath(); x.moveTo(10, 6); x.lineTo(19, 14); x.lineTo(10, 22); x.stroke();
  if (!map.hasImage('sens')) map.addImage('sens', x.getImageData(0, 0, 28, 28), { pixelRatio: 3 });
  map.addLayer({ id: 'sens', type: 'symbol', source: 't', layout: { 'symbol-placement': 'line', 'symbol-spacing': 70, 'icon-image': 'sens', 'icon-allow-overlap': true, 'icon-rotation-alignment': 'map' } });
  dessiner();
}
const ligne = i => ({ type: 'Feature', properties: { i }, geometry: { type: 'LineString', coordinates: traces[i].t.c.map(p => [p[0], p[1]]) } });
function dessiner() {
  if (!map || !map.getSource('t')) return;
  const res = document.body.dataset.vue === 'res';
  map.getSource('t').setData(res && traces[actif] && traces[actif].t ? { type: 'FeatureCollection', features: [ligne(actif)] } : vide);
  map.getSource('ta').setData({ type: 'FeatureCollection', features: res ? traces.map((x, i) => i).filter(i => i !== actif && traces[i].t).map(ligne) : [] });
  map.setPaintProperty('trace', 'line-color', COUL[resSport]);
}
function cadrer(i) {
  if (!map || !traces[i] || !traces[i].t) return;
  const b = new maplibregl.LngLatBounds(); traces[i].t.c.forEach(p => b.extend([p[0], p[1]]));
  map.fitBounds(b, { padding: marges(), duration: 700, maxZoom: 16, pitch: map.getPitch(), bearing: map.getBearing() });
}
const hautPx = () => parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--haut')) || 0;
const marges = () => { const h = innerHeight, bas = visible() + 26, haut = hautPx() + 74; return { top: haut, bottom: Math.min(bas, h - haut - 60), left: 34, right: 74 }; };
function aller(p, z) { if (map) map.easeTo({ center: p, zoom: z || Math.max(map.getZoom(), 12), offset: [0, -visible() / 2 + 20], duration: 700 }); }

const marq = {};
function marqueur(nom, cls, p) {
  if (!map) return; if (!p) { if (marq[nom]) { marq[nom].remove(); delete marq[nom]; } return; }
  if (marq[nom]) { marq[nom].setLngLat(p); return; }
  const d = document.createElement('div'); d.className = cls; marq[nom] = new maplibregl.Marker({ element: d }).setLngLat(p).addTo(map);
}

/* ---------- départ / arrivée ---------- */
function placerDepart(p, nom, manuel) {
  depart = p; if (manuel) departManuel = true;
  marqueur('dep', 'dep', manuel ? p : null);
  $('departNom').textContent = nom || (manuel ? 'Point choisi sur la carte' : 'Ma position'); maj();
}
function placerArrivee(p, nom) { arrivee = { p, nom }; marqueur('arr', 'dep arr', p); maj(); }

/* ---------- planificateur ---------- */
const IC = {
  route: '<circle cx="8" cy="18" r="6"/><circle cx="32" cy="18" r="6"/><path d="M8 18l6-10h13l-9 10zM12.500 5h4M14 8l4 10M27 8l5 10M27 8l-1-4h4.500q2.500 1.500 0 4"/>',
  gravel: '<circle cx="8" cy="17" r="6"/><circle cx="32" cy="17" r="6"/><path d="M8 17l6-10h13l-9 10zM12.500 4h4M14 7l4 10M27 7l5 10M27 7l-1-4h5l1.500 3"/><path d="M2 27h3M9 26h5M19 27h3M27 26h4M36 27h2" stroke-width="2.400"/>',
  course: '<path d="M6 8q3 3 7 .5l9 8q3 2.500 8 3 4 .5 4 5H9q-4 0-4-4.500zM17 12l-2.500 2.500M20.500 15L18 17.500M5 20h12q4 0 7 2h9"/>',
  trail: '<path d="M2 26L14 7l7 11 5-7 12 15zM10.500 12.500l3.500 3 3-3.500"/>'
};
$('sports').innerHTML = Object.keys(E.SPORTS).map(k => `<button role="radio" data-v="${k}"><svg viewBox="0 0 40 30">${IC[k]}</svg>${E.SPORTS[k].nom}</button>`).join('');
const radio = (id, v) => $(id).querySelectorAll('[role=radio]').forEach(b => b.setAttribute('aria-checked', b.dataset.v === String(v)));
const ecoute = (id, f) => $(id).addEventListener('click', e => { const b = e.target.closest('[data-v]'); if (b) { f(b.dataset.v); garder(); maj(); } });
ecoute('sports', v => R.sport = v);
ecoute('modes', v => { R.mode = v; marqueur('arr', 'dep arr', v === 'point' && arrivee ? arrivee.p : null); hauteur(); });
ecoute('reliefs', v => R.relief = +v);
$('kmR').addEventListener('input', e => { R.km[R.sport] = +e.target.value; majKm(); }); $('kmR').addEventListener('change', garder);

function majKm() {
  const s = E.SPORTS[R.sport], k = kmDe(R.sport), r = $('kmR');
  $('km').textContent = k; r.style.setProperty('--p', (k - s.min) / (s.max - s.min) * 100 + '%');
  $('duree').textContent = 'environ ' + duree(E.heures(R.sport, k, k * [7, 10, 16][R.relief + 1], vitDe(R.sport)));
}
function maj() {
  const s = E.SPORTS[R.sport], r = $('kmR');
  document.body.dataset.sport = document.body.dataset.vue === 'res' ? resSport : R.sport;
  radio('sports', R.sport); radio('modes', R.mode); radio('reliefs', R.relief);
  r.min = s.min; r.max = s.max; r.step = s.pas; r.value = kmDe(R.sport); majKm(); rose();
  $('pBoucle').hidden = R.mode !== 'boucle'; $('pPoint').hidden = R.mode !== 'point';
  $('arriveeTxt').textContent = arrivee ? 'Arrivée : ' + (arrivee.nom || 'point choisi sur la carte') : 'Touche la carte pour choisir l’arrivée, ou cherche une adresse.';
  $('bGo').disabled = !depart || (R.mode === 'point' && !arrivee);
  $('bGo').textContent = !depart ? 'Choisis d’abord un départ' : R.mode === 'point' ? 'Créer les itinéraires' : 'Créer mes boucles';
}
function rose() {
  const L = ['N', 'NE', 'E', 'SE', 'S', 'SO', 'O', 'NO']; let h = '<circle r="58" style="fill:var(--creux);stroke:none"/>';
  L.forEach((t, i) => {
    const a = i * 45, on = R.cap === a, q = Math.PI / 180, p = (r, d) => (r * Math.sin((a + d) * q)).toFixed(1) + ' ' + (-r * Math.cos((a + d) * q)).toFixed(1);
    if (on) h += `<path d="M${p(27, -22.5)}L${p(58, -22.5)}A58 58 0 0 1 ${p(58, 22.5)}L${p(27, 22.5)}A27 27 0 0 0 ${p(27, -22.5)}Z" style="fill:var(--sport);stroke:none"/>`;
    const [x, y] = p(43, 0).split(' '); h += `<text x="${x}" y="${y}" style="font-size:${i % 2 ? 11 : 15}px;fill:var(--${on ? 'surS' : i % 2 ? 'doux' : 'encre'})">${t}</text>`;
  });
  const lib = R.cap == null;
  h += `<circle r="25" style="fill:var(--${lib ? 'sport' : 'carte'});stroke:none"/><text class="mil" style="font-size:11px;fill:var(--${lib ? 'surS' : 'encre'})">Libre</text>`;
  $('rose').firstElementChild.innerHTML = h;
  $('rose').setAttribute('aria-valuenow', R.cap || 0); $('rose').setAttribute('aria-valuetext', lib ? 'Direction libre' : E.versCap(R.cap));
}
(function () {
  const el = $('rose'); let tire = false;
  const lis = e => { const b = el.getBoundingClientRect(), x = e.clientX - b.left - b.width / 2, y = e.clientY - b.top - b.height / 2; const c = Math.hypot(x, y) < b.width * .21 ? null : (Math.round(Math.atan2(x, -y) * 4 / Math.PI) + 8) % 8 * 45; if (c !== R.cap) { R.cap = c; rose(); } };
  el.addEventListener('pointerdown', e => { tire = true; el.setPointerCapture(e.pointerId); lis(e); }); el.addEventListener('pointermove', e => tire && lis(e));
  ['pointerup', 'pointercancel'].forEach(t => el.addEventListener(t, () => { tire = false; garder(); }));
  el.addEventListener('keydown', e => { const d = { ArrowRight: 45, ArrowUp: 45, ArrowLeft: 315, ArrowDown: 315 }[e.key]; if (d) R.cap = R.cap == null ? 0 : (R.cap + d) % 360; else if (e.key === 'Enter') R.cap = null; else return; rose(); garder(); });
})();

/* ---------- altitudes pour orienter le choix du relief ---------- */
async function sonde(centre, km) {
  const z = km > 100 ? 9 : km > 40 ? 10 : km > 15 ? 11 : 12, n = 2 ** z;
  const X = lo => (lo + 180) / 360 * n, Y = la => (1 - Math.asinh(Math.tan(la * Math.PI / 180)) / Math.PI) / 2 * n;
  const r = km * 1000 / 2.6, a = E.dest(centre, 315, r * 1.42), b = E.dest(centre, 135, r * 1.42), T = new Map(), P = [];
  for (let x = Math.floor(X(a[0])); x <= X(b[0]); x++) for (let y = Math.floor(Y(a[1])); y <= Y(b[1]); y++) P.push(new Promise(ok => {
    const im = new Image(); im.crossOrigin = 'anonymous'; im.onerror = ok;
    im.onload = () => { try { const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im, 0, 0); T.set(x + '/' + y, g.getImageData(0, 0, 256, 256).data); } catch (e) { /* sans relief */ } ok(); };
    im.src = TERRE.replace('{z}', z).replace('{x}', x).replace('{y}', y);
  }));
  await Promise.race([Promise.all(P), new Promise(r => setTimeout(r, 6000))]);
  if (!T.size) return null;
  return (lo, la) => { const x = X(lo), y = Y(la), d = T.get(Math.floor(x) + '/' + Math.floor(y)); if (!d) return null; const i = (Math.floor((y % 1) * 256) * 256 + Math.floor((x % 1) * 256)) * 4; return d[i] * 256 + d[i + 1] + d[i + 2] / 256 - 32768; };
}

/* ---------- génération ---------- */
const PLAN = []; // file : 2 requêtes au plus en même temps, le serveur est communautaire
async function generer() {
  const j = ++jeton, sport = R.sport, km = kmDe(sport), stop = () => j !== jeton, s0 = depart.slice(), but = arrivee && arrivee.p;
  resSport = sport; resTitre = null; traces = [{}, {}, {}]; actif = -1; vue('res'); cartes();
  const fini = (i, t, m, nom) => {
    if (stop()) return;
    traces[i] = { t, m, nom }; const premier = actif < 0;
    if (premier) choisir(i, true); else { cartes(); dessiner(); }
  };
  const rate = (i, e) => { if (!stop()) { traces[i] = { err: e }; if (actif >= 0) cartes(); } };
  let taches; const alt0 = R.mode === 'boucle' && R.relief ? sonde(s0, km) : null, prof0 = await perso(sport); if (stop()) return;
  const cap = R.cap, relief = R.relief, base = R.serveur;
  if (R.mode === 'boucle') {
    const alt = await alt0; if (stop()) return;
    const o = { start: s0, km, sport, base, get: getJson, stop, rnd: Math.random, perso: prof0 };
    if (E.nature(sport)) {
      try { await E.explorer(o, E.choose(s0, km, sport, cap, relief, alt, Math.random, km > 60 ? 4 : 6), 2, (i, b) => fini(i, b.t, b.m, E.versCap(E.heading(b.t))), rate); }
      catch (e) { [0, 1, 2].forEach(i => rate(i, e)); }
      taches = [];
    } else {
    const specs = E.choose(s0, km, sport, cap, relief, alt, Math.random);
    taches = specs.map((spec, i) => async () => { const b = await E.loop({ ...o, spec }); if (b) fini(i, b.t, b.m, E.versCap(E.heading(b.t))); });
    }
  } else taches = [0, 1, 2].map(i => async () => { const t = E.parse(await getJson(E.url(base, [s0, but], sport, i, prof0)), false), m = E.measure(t); if (traces.some(x => x.m && Math.abs(x.m.d[x.m.d.length - 1] - m.d[m.d.length - 1]) < 1)) throw new Error('doublon'); fini(i, t, m, ['Itinéraire conseillé', 'Première variante', 'Deuxième variante'][i]); });
  let k = 0; const ouvrier = async () => { while (k < taches.length && !stop()) { const i = k++; try { await taches[i](); } catch (e) { rate(i, e); } } };
  await Promise.all([ouvrier(), ouvrier()]);
  if (stop()) return;
  if (traces.every(x => x.err)) { const e = traces.find(x => x.err.reseau) || traces[0]; vue('plan'); toast(message(e.err), 7000); }
  else { traces = traces.filter((x, i) => { if (x.err && i < actif) actif--; return !x.err; }); cartes(); dessiner(); }
}
function message(e) {
  if (e.reseau) return e.message;
  if (e.statut === 429 || /watchdog|killed|timeout/i.test(e.message)) return 'Le serveur d’itinéraires est chargé. Réessaie dans une minute ou raccourcis la distance.';
  if (/not mapped|island|datafile/i.test(e.message)) return 'Aucun chemin accessible près de ce point. Déplace un peu le départ.';
  return 'Aucune trace trouvée ici. Change la direction ou la distance.';
}

/* ---------- résultats ---------- */
function vue(v) {
  document.body.dataset.vue = v; $('vPlan').hidden = v !== 'plan'; $('vRes').hidden = v !== 'res';
  if (v === 'plan') { jeton++; marqueur('cur', 'cur', null); }
  if (v === 'res') marqueur('arr', 'dep arr', resTitre || R.mode !== 'point' ? null : arrivee.p); else marqueur('arr', 'dep arr', R.mode === 'point' && arrivee ? arrivee.p : null);
  $('bRet').lastElementChild.textContent = resTitre ? 'Mes traces' : 'Modifier';
  $('bAutres').hidden = v === 'res' && (!!resTitre || R.mode === 'point');
  replier(false); maj(); dessiner(); hauteur();
}
function cartes() {
  $('cartes').innerHTML = traces.map((x, i) => {
    if (x.err) return `<div class="trace attente">${esc(message(x.err))}</div>`;
    if (!x.t) return `<div class="trace attente"><svg viewBox="0 0 40 40"><path d="M20 36C8 36 5 28 6 20S14 13 17 8s12-4 14 3 0 8 3 14-3 11-14 11z"/></svg><span>${R.mode === 'point' ? 'Je trace une variante…' : E.nature(resSport) ? (resSport === 'trail' ? 'Je cherche les sentiers…' : 'Je cherche les chemins…') : 'Je trace une boucle…'}</span></div>`;
    const m = x.m, seg = [0, 1, 2].filter(q => m.part[q] > .015), nom = ['goudron', 'chemin', 'sentier'];
    return `<button class="trace${i === actif ? ' on' : ''}" data-i="${i}" aria-pressed="${i === actif}"><h3>${esc(x.nom)}${E.nature(resSport) ? ` <em>${Math.round((1 - m.part[0]) * 100)} % hors goudron</em>` : ''}</h3><div class="chif"><span>${nb(m.km, 1)}<small>km</small></span><span>${nb(m.up)}<small>m D+</small></span><span>${duree(E.heures(resSport, m.km, m.up, vitDe(resSport)))}</span></div><div class="barS">${seg.map(q => `<i class="s${q}" style="flex:${m.part[q]}"></i>`).join('')}</div><div class="leg">${seg.map(q => `<span><i class="s${q}"></i>${Math.round(m.part[q] * 100)} % ${nom[q]}</span>`).join('')}${m.axe > .1 ? `<span>· ${Math.round(m.axe * 100)} % grands axes</span>` : ''}</div></button>`;
  }).join('');
  const ok = !!(traces[actif] && traces[actif].t); ['bFav', 'bInv', 'bGpx'].forEach(b => $(b).disabled = !ok);
  if (ok) $('bFav').setAttribute('aria-pressed', !!traces[actif].fav);
  if (!ok) { $('pSvg').innerHTML = ''; $('pInfo').innerHTML = ''; }
}
function choisir(i, defile) {
  if (!traces[i] || !traces[i].t) return; actif = i; marqueur('cur', 'cur', null); cartes(); dessiner(); profil(); cadrer(i);
  if (defile) { const c = $('cartes'), b = c.children[i]; ignore = Date.now() + 700; c.scrollTo({ left: b.offsetLeft - (c.clientWidth - b.offsetWidth) / 2, behavior: 'smooth' }); }
}
let ignore = 0, st = null;
$('cartes').addEventListener('click', e => { const b = e.target.closest('[data-i]'); if (b && +b.dataset.i !== actif) choisir(+b.dataset.i, true); });
$('cartes').addEventListener('scroll', () => { clearTimeout(st); st = setTimeout(() => {
  if (Date.now() < ignore) return; const c = $('cartes'), mil = c.scrollLeft + c.clientWidth / 2; let b = 0, d = 1e9;
  [...c.children].forEach((x, i) => { const q = Math.abs(x.offsetLeft + x.offsetWidth / 2 - mil); if (q < d) { d = q; b = i; } });
  if (b !== actif && traces[b] && traces[b].t) choisir(b, false);
}, 120); });

/* profil altimétrique, coloré selon la pente */
let prof = null;
const PENTE = [[3, '#8FC3A0'], [6, '#E9C24A'], [10, '#E8843A'], [99, '#CB3B32']];
function profil() {
  const { t, m } = traces[actif], L = m.d[m.d.length - 1], n = 160, W = 1000, H = 78, z = []; let k = 0;
  for (let i = 0; i <= n; i++) { const x = L * i / n; while (k < m.d.length - 2 && m.d[k + 1] < x) k++; const u = (x - m.d[k]) / ((m.d[k + 1] - m.d[k]) || 1); z.push(m.alt[k] + (m.alt[k + 1] - m.alt[k]) * Math.min(1, u)); }
  const lo = Math.min(...z), hi = Math.max(...z), amp = Math.max(hi - lo, 60), Y = v => H - 8 - (v - lo) / amp * (H - 14);
  let h = '';
  for (let i = 0, d = 0; i < n; i = d) { // regroupe les tranches de même couleur
    const cl = a => { const p = (z[a + 1] - z[a]) / (L / n) * 100; return PENTE.findIndex(q => p < q[0]); }, c = cl(i); d = i + 1; while (d < n && cl(d) === c) d++;
    let p = `M${i / n * W} ${H}`; for (let q = i; q <= d; q++) p += `L${(q / n * W).toFixed(1)} ${Y(z[q]).toFixed(1)}`; h += `<path d="${p}L${d / n * W} ${H}Z" fill="${PENTE[c][1]}"/>`;
  }
  $('pSvg').setAttribute('viewBox', `0 0 ${W} ${H}`);
  $('pSvg').innerHTML = h + `<polyline points="${z.map((v, i) => (i / n * W).toFixed(1) + ',' + Y(v).toFixed(1)).join(' ')}" fill="none" stroke="var(--encre)" stroke-width="1.6" vector-effect="non-scaling-stroke"/><line id="pc" y1="0" y2="${H}" stroke="var(--encre)" stroke-width="1.5" vector-effect="non-scaling-stroke" visibility="hidden"/>`;
  prof = { t, m, L, z, n, lo, hi }; infoProfil();
}
function infoProfil() { if (prof) $('pInfo').innerHTML = `<span>${nb(Math.round(prof.lo))} à ${nb(Math.round(prof.hi))} m</span><span>Glisse sur le profil pour te repérer</span>`; }
function survol(e) {
  if (!prof) return; const b = $('pSvg').getBoundingClientRect(), u = Math.min(1, Math.max(0, (e.clientX - b.left) / b.width)), x = u * prof.L, d = prof.m.d;
  let a = 0, z = d.length - 1; while (a < z) { const q = (a + z) >> 1; if (d[q] < x) a = q + 1; else z = q; }
  const i = Math.max(1, a), f = Math.min(1, Math.max(0, (x - d[i - 1]) / ((d[i] - d[i - 1]) || 1))), p = prof.t.c[i - 1], q = prof.t.c[i];
  marqueur('cur', 'cur', [p[0] + (q[0] - p[0]) * f, p[1] + (q[1] - p[1]) * f]);
  const g = Math.min(prof.n - 1, Math.floor(u * prof.n)), pt = (prof.z[g + 1] - prof.z[g]) / (prof.L / prof.n) * 100, l = $('pc');
  l.setAttribute('x1', u * 1000); l.setAttribute('x2', u * 1000); l.setAttribute('visibility', 'visible');
  $('pInfo').innerHTML = `<span>${nb(x / 1000, 1)} km</span><span>${nb(Math.round(prof.z[g]))} m</span><span>${pt >= 0 ? '+' : '−'}${nb(Math.abs(pt), 1)} %</span>`;
}
$('profil').addEventListener('pointerdown', e => { $('profil').setPointerCapture(e.pointerId); survol(e); }); $('profil').addEventListener('pointermove', e => e.buttons && survol(e));
['pointerup', 'pointercancel'].forEach(t => $('profil').addEventListener(t, () => { marqueur('cur', 'cur', null); const l = $('pc'); if (l) l.setAttribute('visibility', 'hidden'); infoProfil(); }));

/* ---------- actions ---------- */
const nomTrace = x => x.titre || `${E.SPORTS[resSport].nom} ${Math.round(x.m.km)} km, ${x.nom.charAt(0).toLowerCase() + x.nom.slice(1)}`;
const nomFichier = x => nomTrace(x).normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\w]+/g, '-').replace(/^-|-$/g, '') + '-' + x.m.up + 'm.gpx';
$('bGo').onclick = generer; $('bAutres').onclick = generer;
$('bRet').onclick = () => { if (resTitre) { vue('plan'); mesTraces(); } else vue('plan'); };
$('bInv').onclick = () => { const x = traces[actif]; if (!x) return; x.t = E.reverse(x.t); x.m = E.measure(x.t); x.fav = null; cartes(); dessiner(); profil(); toast('Sens inversé'); };
$('bFav').onclick = () => {
  const x = traces[actif], l = lire('traces', []);
  if (x.fav) { ecrire('traces', l.filter(y => y.id !== x.fav)); x.fav = null; toast('Retirée de Mes traces'); }
  else {
    const id = Date.now(); l.unshift({ id, titre: nomTrace(x), nom: x.nom, sport: resSport, km: x.m.km, up: x.m.up, c: x.t.c.map(p => [+p[0].toFixed(6), +p[1].toFixed(6), +p[2].toFixed(1)]), s: x.t.s.join(''), g: x.t.g.join('') });
    if (ecrire('traces', l)) { x.fav = id; toast('Gardée dans Mes traces, disponible hors ligne'); } else toast('Mémoire pleine : supprime une ancienne trace.');
  }
  cartes();
};
$('bGpx').onclick = () => {
  const x = traces[actif], g = E.gpx(x.t, nomTrace(x), resSport, x.m.km, x.m.up), f = nomFichier(x);
  const types = ['application/gpx+xml', 'application/octet-stream', 'text/xml'].map(t => new File([g], f, { type: t })), fic = !N && navigator.canShare && types.find(q => { try { return navigator.canShare({ files: [q] }); } catch (e) { return false; } });
  if (!N) {
    const telecharger = () => { const u = URL.createObjectURL(types[1]), l = document.createElement('a'); l.href = u; l.download = f; document.body.append(l); l.click(); l.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); };
    return menu('<h2>Exporter le GPX</h2>' + (fic ? '<button class="choix" data-a="p"><span><b>Partager ou enregistrer</b><small>Vers une app GPS, un message, un mail ou « Enregistrer dans Fichiers »</small></span></button>' : '') + '<button class="choix" data-a="t"><span><b>Télécharger</b><small>Enregistre le fichier depuis le navigateur</small></span></button>', a => {
      fermer(); if (a === 't') return telecharger();
      navigator.share({ files: [fic] }).catch(e => { if (e.name !== 'AbortError') toast('Partage refusé par le téléphone. Essaie « Télécharger ».', 5000); });
    });
  }
  menu(`<h2>Exporter le GPX</h2>` + [['partage', 'Partager', 'Garmin Connect, Strava, Komoot, WhatsApp, mail…'], ['ouvre', 'Ouvrir avec une app GPS', 'OsmAnd, Organic Maps, Locus…'], ['garde', 'Enregistrer sur le téléphone', 'Dossier Téléchargements / Boucle']].map(o => `<button class="choix" data-a="${o[0]}"><span><b>${o[1]}</b><small>${o[2]}</small></span></button>`).join(''), a => {
    fermer();
    if (a === 'garde') toast(N.save(f, g) ? 'Enregistrée : Téléchargements / Boucle / ' + f : 'Enregistrement impossible. Essaie « Partager ».', 5000);
    else if (!N.send(f, g, a === 'ouvre')) toast('Export impossible. Réessaie.');
  });
};
$('bMes').onclick = mesTraces;
function mesTraces() {
  const l = lire('traces', []), croix = '<svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18"/></svg>';
  menu('<h2>Mes traces</h2>' + (l.length ? l.map(x => `<div class="choix"><span class="pt" style="flex:none;background:${COUL[x.sport]}"></span><span data-a="o${x.id}" role="button" tabindex="0"><b>${esc(x.titre)}</b><small>${nb(x.km, 1)} km · ${nb(x.up)} m D+</small></span><button class="x" data-a="x${x.id}" aria-label="Supprimer">${croix}</button></div>`).join('') : '<p>Rien ici pour l’instant. Crée une trace, puis touche le marque-page pour la garder.</p>') + '<button class="sec" data-a="reg" style="margin-top:14px">Réglages</button>', a => {
    if (a === 'reg') return reglages(); const id = +a.slice(1), x = l.find(y => y.id === id);
    if (a[0] === 'x') { ecrire('traces', l.filter(y => y.id !== id)); return mesTraces(); }
    fermer(); const t = { c: x.c, s: [...x.s].map(Number), g: [...x.g].map(Number) };
    jeton++; resSport = x.sport; resTitre = x.titre; traces = [{ t, m: E.measure(t), nom: x.titre, titre: x.titre, fav: id }]; actif = -1; vue('res'); choisir(0, false);
  });
}
function reglages() {
  menu('<h2>Réglages</h2><p>Ton allure sur le plat, pour estimer les durées.</p>' + Object.keys(E.SPORTS).map(k => `<div class="choix"><span><b>${E.SPORTS[k].nom}</b></span><div class="pas"><button data-a="-${k}" aria-label="Moins">−</button><output>${nb(vitDe(k), vitDe(k) % 1 ? 1 : 0)} km/h</output><button data-a="+${k}" aria-label="Plus">+</button></div></div>`).join('') + `<label for="srv">Serveur d’itinéraires BRouter</label><input id="srv" value="${esc(R.serveur)}" inputmode="url" autocapitalize="off" spellcheck="false">`, a => {
    const k = a.slice(1), p = E.SPORTS[k].gpx.includes('cycl') ? 1 : .5; R.vit[k] = Math.min(45, Math.max(4, vitDe(k) + (a[0] === '+' ? p : -p))); garder(); maj(); reglages();
  });
  $('srv').onchange = e => { const v = e.target.value.trim(); R.serveur = /^https:\/\/.+/.test(v) ? v : SERVEUR; e.target.value = R.serveur; garder(); };
}
$('bFond').onclick = () => menu('<h2>Fond de carte</h2>' + Object.keys(FONDS).map(k => `<button class="choix" data-a="${k}"><span><b>${FONDS[k][0]}</b><small>${FONDS[k][1]}</small></span>${k === R.fond ? '<i class="pt"></i>' : ''}</button>`).join(''), k => { fermer(); if (k !== R.fond && map) { R.fond = k; garder(); map.setStyle(FONDS[k][2], { diff: false }); } });
$('b3d').onclick = () => { if (!map) return; relief3d = !relief3d; $('b3d').setAttribute('aria-pressed', relief3d); if (map.getSource('terre')) map.setTerrain(relief3d ? { source: 'terre', exaggeration: 1.4 } : null); map.easeTo({ pitch: relief3d ? 58 : 0, bearing: relief3d ? map.getBearing() : 0, duration: 700 }); };
$('bPos').onclick = () => { suivre = true; if (moi) { suivre = false; aller(moi, 13); if (document.body.dataset.vue === 'plan') { departManuel = false; placerDepart(moi, null, false); } } demander(); };
let suivre = true, veille = null;
function demander() {
  if (N) return N.locate();
  if (!navigator.geolocation) return App.noLocation('off');
  if (veille != null) navigator.geolocation.clearWatch(veille);
  let recu = false;
  veille = navigator.geolocation.watchPosition(p => { recu = true; App.position(p.coords.longitude, p.coords.latitude, p.coords.accuracy, Date.now() - p.timestamp); },
    e => { if (!recu) App.noLocation(e.code === 1 ? 'denied' : 'off'); }, { enableHighAccuracy: true, maximumAge: 20000, timeout: 20000 });
}

/* ---------- menus, recherche, panneau ---------- */
let rappel = null;
function menu(h, f) { $('menu').innerHTML = h; $('menu').hidden = $('voile').hidden = false; $('menu').scrollTop = 0; rappel = f; }
function fermer() { $('menu').hidden = $('voile').hidden = true; rappel = null; }
$('voile').onclick = fermer; $('menu').addEventListener('click', e => { const b = e.target.closest('[data-a]'); if (b && rappel) rappel(b.dataset.a); });

let pourQui = 'dep', tq = null, nq = 0;
function chercher(q) { pourQui = q; $('chercher').hidden = false; $('cQ').value = ''; accueil(); setTimeout(() => $('cQ').focus(), 60); }
const accueil = () => { $('cListe').innerHTML = pourQui === 'dep' ? '<button class="choix" data-p="moi"><span><b>Ma position actuelle</b><small>Ou appuie longuement sur la carte pour placer le départ</small></span></button>' : '<p>Tu peux aussi toucher directement la carte.</p>'; };
$('depart').onclick = () => { if (document.body.dataset.vue === 'res') vue('plan'); chercher('dep'); }; $('bArrivee').onclick = () => chercher('arr');
$('cRet').onclick = () => { $('chercher').hidden = true; $('cQ').blur(); };
let lieux = [];
$('cQ').addEventListener('input', () => { clearTimeout(tq); tq = setTimeout(async () => {
  const q = $('cQ').value.trim(), n = ++nq; if (q.length < 3) return accueil();
  const c = moi || (map && map.getCenter().toArray());
  try {
    const j = await getJson('https://photon.komoot.io/api/?limit=8&lang=fr&q=' + encodeURIComponent(q) + (c ? `&lat=${c[1].toFixed(2)}&lon=${c[0].toFixed(2)}` : '')); if (n !== nq) return;
    lieux = j.features.map(f => { const p = f.properties, a = p.name || [p.street, p.housenumber].filter(Boolean).join(' '); return { p: f.geometry.coordinates, nom: a, det: [p.name && p.street, p.postcode, p.city !== a && p.city, p.state, p.country].filter(Boolean).join(', ') }; }).filter(x => x.nom);
    $('cListe').innerHTML = lieux.length ? lieux.map((x, i) => `<button class="choix" data-p="${i}"><span><b>${esc(x.nom)}</b><small>${esc(x.det)}</small></span></button>`).join('') : '<p>Aucun lieu trouvé. Essaie avec le nom de la commune.</p>';
  } catch (e) { if (n === nq) $('cListe').innerHTML = '<p>Recherche impossible. Vérifie ta connexion.</p>'; }
}, 450); });
$('cListe').addEventListener('click', e => {
  const b = e.target.closest('[data-p]'); if (!b) return; $('cRet').onclick();
  if (b.dataset.p === 'moi') return $('bPos').onclick();
  const x = lieux[+b.dataset.p]; if (pourQui === 'dep') placerDepart(x.p, x.nom, true); else placerArrivee(x.p, x.nom); aller(x.p, 13);
});

let replie = false, dy0 = null, dyH = 0;
const visible = () => replie ? 40 : $('feuille').offsetHeight;
function hauteur() { document.documentElement.style.setProperty('--bas', Math.min(visible(), innerHeight - 60) + 'px'); }
function replier(v) { replie = v; $('feuille').style.transform = v ? `translateY(${$('feuille').offsetHeight - 40}px)` : ''; hauteur(); }
$('poignee').addEventListener('pointerdown', e => { dy0 = e.clientY; dyH = 0; $('poignee').setPointerCapture(e.pointerId); $('feuille').classList.add('glisse'); });
$('poignee').addEventListener('pointermove', e => { if (dy0 == null) return; dyH = e.clientY - dy0; const m = $('feuille').offsetHeight - 40; $('feuille').style.transform = `translateY(${Math.min(m, Math.max(0, (replie ? m : 0) + dyH))}px)`; });
['pointerup', 'pointercancel'].forEach(t => $('poignee').addEventListener(t, () => { if (dy0 == null) return; dy0 = null; $('feuille').classList.remove('glisse'); replier(Math.abs(dyH) < 6 ? !replie : dyH > 50 ? true : dyH < -50 ? false : replie); if (document.body.dataset.vue === 'res') cadrer(actif); }));
$('poignee').addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); replier(!replie); } });
let tt = null; function toast(m, d) { const t = $('toast'); t.textContent = m; t.classList.add('on'); clearTimeout(tt); tt = setTimeout(() => t.classList.remove('on'), d || 3000); }

/* ---------- appelé par Android ---------- */
const App = window.App = {
  reply(id, code, corps) {
    const a = attente.get(id); if (!a) return; attente.delete(id);
    if (code === 200) a.ok(corps); else if (!code) a.ko(new Reseau('Pas de connexion. Vérifie ton réseau puis réessaie.'));
    else { const e = new Error(corps || 'HTTP ' + code); e.statut = code; if (code === 429 || code >= 502) { e.reseau = true; e.message = 'Le serveur d’itinéraires est chargé. Réessaie dans une minute.'; } a.ko(e); }
  },
  position(lo, la, prec, age) {
    if (age > 600000 && moi) return; moi = [lo, la]; marqueur('moi', 'moi', moi);
    if (!departManuel && document.body.dataset.vue === 'plan') placerDepart(moi, null, false);
    if (suivre) { suivre = false; aller(moi, 12.5); }
  },
  noLocation(q) { if (!depart) $('departNom').textContent = 'Choisir un départ'; toast(q === 'denied' ? 'Sans la localisation, cherche une adresse ou appuie longuement sur la carte.' : 'Active la localisation du téléphone, ou choisis un départ.', 5500); },
  inset(px) { document.documentElement.style.setProperty('--haut', px + 'px'); },
  theme(n) { document.documentElement.classList.toggle('nuit', n); rose(); },
  back() { if (!$('chercher').hidden) $('cRet').onclick(); else if (!$('menu').hidden) fermer(); else if (document.body.dataset.vue === 'res') $('bRet').onclick(); else if (N) N.exit(); },
  toast, _map: map, _etat: () => ({ traces, actif, depart })
};
App.theme(N ? N.dark() : matchMedia('(prefers-color-scheme:dark)').matches);
if (!N) { // version web installable (iPhone)
  const nuit = matchMedia('(prefers-color-scheme:dark)'); if (nuit.addEventListener) nuit.addEventListener('change', e => App.theme(e.matches));
  const sonde = document.createElement('div'); sonde.style.cssText = 'position:fixed;top:0;height:env(safe-area-inset-top,0px);visibility:hidden'; document.body.append(sonde);
  const encoche = () => App.inset(sonde.offsetHeight); encoche(); addEventListener('resize', encoche);
  document.addEventListener('gesturestart', e => e.preventDefault()); // pas de zoom de page
  document.addEventListener('visibilitychange', () => { if (!navigator.geolocation) return; if (document.hidden) { if (veille != null) navigator.geolocation.clearWatch(veille); veille = null; } else if (veille == null) demander(); });
  if ('serviceWorker' in navigator && document.querySelector('link[rel=manifest]')) navigator.serviceWorker.register('sw.js').catch(() => {});
  const app = navigator.standalone || matchMedia('(display-mode:standalone)').matches, ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  if (ios && !app && !lire('installVu', false)) setTimeout(() => {
    ecrire('installVu', true);
    menu('<h2>Installer Boucle</h2><p>1. Touche « ••• » puis « Partager » dans Safari (ou directement l’icône de partage).</p><p>2. Choisis « Sur l’écran d’accueil ».</p><p>3. Touche « Ajouter », puis ouvre Boucle depuis son icône.</p><button class="go" data-a="ok">Compris</button>', fermer);
  }, 1200);
}
addEventListener('resize', hauteur); vue('plan'); demander();
})();
