/* Moteur : géométrie, génération des boucles, lecture BRouter, GPX. Aucun accès au DOM. */
(function (root) {
'use strict';
const R = 6371008.8, rad = Math.PI / 180;

const SPORTS = {
  route:  { nom: 'Route',  profil: 'fastbike-verylowtraffic', min: 20, max: 200, pas: 5, def: 60, detour: 1.45, vit: 26, k: 1.5, gpx: 'cycling' },
  gravel: { nom: 'Gravel', profil: 'gravel', perso: 'gravel.brf', repli: { prefer_unpaved_paths: '1' }, min: 10, max: 150, pas: 5, def: 40, detour: 1.45, vit: 20, k: 1.6, gpx: 'gravel_cycling' },
  course: { nom: 'Course', profil: 'trekking',        min: 3,  max: 42,  pas: 1, def: 10, detour: 1.45, vit: 10.5, k: 1, gpx: 'running' },
  trail:  { nom: 'Trail',  profil: 'hiking-mountain', perso: 'trail.brf', repli: { path_preference: '20.0' }, min: 5,  max: 80,  pas: 1, def: 15, detour: 1.4, vit: 8, k: 1, gpx: 'trail_running' }
};
const ROSE = ['le nord', 'le nord-est', "l'est", 'le sud-est', 'le sud', 'le sud-ouest', "l'ouest", 'le nord-ouest'];

function dist(a, b) {
  const x = (b[0] - a[0]) * rad * Math.cos((a[1] + b[1]) / 2 * rad), y = (b[1] - a[1]) * rad;
  return Math.sqrt(x * x + y * y) * R;
}
function dest(p, cap, d) { // cap en degrés, d en mètres
  const y = d * Math.cos(cap * rad), x = d * Math.sin(cap * rad);
  return [p[0] + x / (R * Math.cos(p[1] * rad)) / rad, p[1] + y / R / rad];
}
function bearing(a, b) {
  const x = (b[0] - a[0]) * Math.cos((a[1] + b[1]) / 2 * rad), y = b[1] - a[1];
  return (Math.atan2(x, y) / rad + 360) % 360;
}
const versCap = c => 'Par ' + ROSE[Math.round(c / 45) % 8];

/* Points de passage d'une boucle : ellipse passant par le départ, orientée vers le cap. */
function loopPoints(start, km, detour, spec, echelle) {
  const per = km * 1000 / detour * echelle, f = spec.forme; // f : largeur / longueur
  const h = Math.pow((1 - f) / (1 + f), 2);
  const a = per / (Math.PI * (1 + f) * (1 + 3 * h / (10 + Math.sqrt(4 - 3 * h))));
  const n = spec.n, pts = [];
  for (let i = 1; i <= n; i++) {
    const t = spec.sens * (i + spec.jit[i - 1]) * 2 * Math.PI / (n + 1);
    const av = a - a * Math.cos(t), lat = a * f * Math.sin(t);
    pts.push(dest(dest(start, spec.cap, av), spec.cap + 90, lat));
  }
  return pts;
}
function makeSpec(cap, km, rnd) {
  const n = km > 90 ? 5 : km > 25 ? 4 : 3, jit = [];
  for (let i = 0; i < n; i++) jit.push((rnd() - .5) * .34);
  return { cap: (cap + 360) % 360, n, jit, sens: rnd() < .5 ? 1 : -1, forme: .6 + rnd() * .5 };
}

/* 0 goudron, 1 chemin (gravier, piste), 2 sentier */
function surface(tags) {
  const t = {};
  tags.split(' ').forEach(s => { const i = s.indexOf('='); if (i > 0) t[s.slice(0, i)] = s.slice(i + 1); });
  const s = t.surface || '', h = t.highway || '';
  const petit = h === 'path' || h === 'bridleway' || h === 'footway';
  if (/^(asphalt|paved|concrete|paving_stones|sett|cobblestone|chipseal|metal|wood|unhewn)/.test(s)) return 0;
  if (/^(compacted|fine_gravel|gravel|pebblestone|unpaved)/.test(s)) return h === 'path' && s !== 'compacted' && s !== 'fine_gravel' ? 2 : 1;
  if (s) return petit ? 2 : 1;
  if (h === 'path' || h === 'bridleway') return 2;
  if (h === 'track') return t.tracktype === 'grade1' ? 0 : 1;
  return 0;
}
const grandAxe = tags => /highway=(trunk|primary|secondary)(_link)?( |$)/.test(tags);

/* GeoJSON BRouter -> { c:[[lon,lat,alt]], s:[surface du segment finissant en i], g:[grand axe] } */
function parse(json, boucle) {
  const f = json.features && json.features[0];
  if (!f || !f.geometry || f.geometry.coordinates.length < 2) throw new Error('vide');
  const src = f.geometry.coordinates, m = f.properties.messages || [], hd = m[0] || [];
  const iLon = hd.indexOf('Longitude'), iLat = hd.indexOf('Latitude'), iTag = hd.indexOf('WayTags');
  const sv = new Array(src.length).fill(0), gv = new Array(src.length).fill(0);
  let k = 0;
  if (iTag >= 0) for (let r = 1; r < m.length; r++) {
    const lo = +m[r][iLon], la = +m[r][iLat];
    let j = k + 1;
    while (j < src.length && (Math.abs(Math.round(src[j][0] * 1e6) - lo) > 1 || Math.abs(Math.round(src[j][1] * 1e6) - la) > 1)) j++;
    if (j >= src.length) { if (r < m.length - 1) continue; j = src.length - 1; }
    const s = surface(m[r][iTag]), g = grandAxe(m[r][iTag]) ? 1 : 0;
    for (let q = k + 1; q <= j; q++) { sv[q] = s; gv[q] = g; }
    k = j;
  }
  // Pile : un aller-retour exact sur les mêmes nœuds (détour en cul-de-sac) se replie sur lui-même.
  const c = [], s = [], g = [], eq = (a, b) => Math.abs(a[0] - b[0]) < 1.5e-6 && Math.abs(a[1] - b[1]) < 1.5e-6;
  for (let i = 0; i < src.length; i++) {
    const p = src[i];
    if (c.length && eq(c[c.length - 1], p)) continue;
    if (boucle && c.length > 1 && eq(c[c.length - 2], p)) { c.pop(); s.pop(); g.pop(); continue; }
    c.push([p[0], p[1], p.length > 2 ? p[2] : null]); s.push(sv[i]); g.push(gv[i]);
  }
  fillEle(c);
  return { c, s, g };
}
function fillEle(c) {
  let last = null;
  for (const p of c) if (p[2] == null) p[2] = last; else last = p[2];
  last = null;
  for (let i = c.length - 1; i >= 0; i--) if (c[i][2] == null) c[i][2] = last == null ? 0 : last; else last = c[i][2];
}

/* Distances cumulées, dénivelé (lissé, seuil 4 m), part de chaque revêtement, part répétée. */
function measure(t) {
  const n = t.c.length, d = new Float64Array(n);
  for (let i = 1; i < n; i++) d[i] = d[i - 1] + dist(t.c[i - 1], t.c[i]);
  const L = d[n - 1] || 1, sm = new Float64Array(n);
  let a = 0, b = 0, sum = 0;
  for (let i = 0; i < n; i++) { // moyenne glissante ±40 m
    while (b < n && d[b] <= d[i] + 40) sum += t.c[b++][2];
    while (d[a] < d[i] - 40) sum -= t.c[a++][2];
    sm[i] = sum / (b - a);
  }
  let up = 0, down = 0, ref = sm[0];
  for (let i = 1; i < n; i++) {
    const x = sm[i] - ref;
    if (x >= 4) { up += x; ref = sm[i]; } else if (x <= -4) { down -= x; ref = sm[i]; }
  }
  const part = [0, 0, 0]; let axe = 0, rep = 0; const vus = new Set();
  for (let i = 1; i < n; i++) {
    const l = d[i] - d[i - 1];
    part[t.s[i]] += l / L;
    if (t.g && t.g[i]) axe += l / L;
    const p = t.c[i - 1].slice(0, 2).join(), q = t.c[i].slice(0, 2).join(), key = p < q ? p + '|' + q : q + '|' + p;
    if (vus.has(key)) rep += l / L; else vus.add(key);
  }
  return { d, alt: sm, km: L / 1000, up: Math.round(up), down: Math.round(down), part, axe, rep };
}
function reverse(t) {
  const n = t.c.length, flip = v => v && v.map((_, j) => j ? v[n - j] : 0);
  return { c: t.c.slice().reverse(), s: flip(t.s), g: flip(t.g) };
}
const heures = (sport, km, up, vit) => (km + up / 100 * SPORTS[sport].k) / (vit || SPORTS[sport].vit);
/* Cap général : du départ vers le point médian de la surface parcourue. */
function heading(t) {
  let x = 0, y = 0; const s = t.c[0];
  for (const p of t.c) { x += p[0]; y += p[1]; }
  return bearing(s, [x / t.c.length, y / t.c.length]);
}

const esc = s => String(s).replace(/[<>&"']/g, c => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;', "'": '&apos;' }[c]));
function gpx(t, nom, sport, km, up) {
  const o = ['<?xml version="1.0" encoding="UTF-8"?>',
    '<gpx version="1.1" creator="Boucle" xmlns="http://www.topografix.com/GPX/1/1" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:schemaLocation="http://www.topografix.com/GPX/1/1 http://www.topografix.com/GPX/1/1/gpx.xsd">',
    `<metadata><name>${esc(nom)}</name><desc>${km.toFixed(1)} km, ${up} m D+</desc><copyright author="OpenStreetMap contributors"><license>https://www.openstreetmap.org/copyright</license></copyright><time>${new Date().toISOString().slice(0, 19)}Z</time></metadata>`,
    `<trk><name>${esc(nom)}</name><type>${SPORTS[sport].gpx}</type><trkseg>`];
  for (const p of t.c) o.push(`<trkpt lat="${p[1].toFixed(6)}" lon="${p[0].toFixed(6)}"><ele>${p[2].toFixed(1)}</ele></trkpt>`);
  o.push('</trkseg></trk></gpx>');
  return o.join('\n');
}

/* perso : identifiant du profil maison envoyé au serveur ; sans lui, profil standard réglé au mieux. */
function url(base, pts, sport, alt, perso) {
  const S = SPORTS[sport], plus = perso || !S.repli ? '' : Object.keys(S.repli).map(k => '&profile:' + k + '=' + S.repli[k]).join('');
  return base.replace(/\/+$/, '') + '?lonlats=' + encodeURIComponent(pts.map(p => p[0].toFixed(6) + ',' + p[1].toFixed(6)).join('|')) +
    '&profile=' + (perso || S.profil) + plus + '&alternativeidx=' + (alt || 0) + '&format=geojson';
}

/* Une boucle : on route, on mesure, on corrige l'échelle jusqu'à la bonne distance.
   Gravel et trail : on ramène ensuite les points de passage au milieu des portions non goudronnées, tant que ça progresse. */
const nature = s => !!SPORTS[s].perso;
const noter = (m, o) => Math.max(0, Math.abs(m.km / o.km - 1) - .05) * 5 + Math.max(0, m.rep - .06) * 1.5 + (nature(o.sport) ? m.part[0] : 0);
async function essai(o, vias) {
  const t = parse(await o.get(url(o.base, [o.start, ...vias, o.start], o.sport, 0, o.perso)), true);
  const m = measure(t); if (m.km < .3) throw new Error('vide');
  return { t, m, vias, note: noter(m, o) };
}
async function loop(o) { // {start,km,sport,spec,base,get,stop,rnd,perso,ech,depart}
  let ech = o.ech || 1, best = o.depuis || null, err = null;
  if (best) ech *= Math.min(1.9, Math.max(.45, o.km / best.m.km));
  for (let k = 0; k < 5 && !(best && Math.abs(best.m.km / o.km - 1) < .07 && best.m.rep < .2); k++) {
    if (o.stop()) return null;
    let b;
    try { b = await essai(o, loopPoints(o.start, o.km, SPORTS[o.sport].detour, o.spec, ech)); }
    catch (e) {
      if (e.reseau) throw e;
      err = e; // point inaccessible (lac, forêt privée…) : on déforme la boucle et on recommence
      o.spec.jit = o.spec.jit.map(() => (o.rnd() - .5) * .5); o.spec.cap = (o.spec.cap + 12) % 360; ech *= .94;
      continue;
    }
    if (!best || b.note < best.note) best = b;
    const q = b.m.km / o.km;
    if (Math.abs(q - 1) < .07) {
      if (b.m.rep < .2 || k > 1) break;
      o.spec.sens *= -1; o.spec.jit = o.spec.jit.map(() => (o.rnd() - .5) * .5); // trop de portions en double
    } else ech *= Math.min(1.9, Math.max(.45, Math.pow(1 / Math.max(q, .05), .95)));
  }
  if (!best) throw err || new Error('vide');
  for (let k = 0; nature(o.sport) && k < 3 && best.m.part[0] > .08; k++) {
    if (o.stop()) return null;
    try {
      const v = recaler(o, best, k); if (!v) break;
      const b = await essai(o, v); if (b.note < best.note - .005) best = b; else if (k) break;
    } catch (e) { if (e.reseau) break; }
  }
  return best;
}
/* Nouveaux points de passage : pour chaque ancien point, le milieu du chemin non goudronné voisin qui rapporte le plus. */
function recaler(o, b, k) {
  const { t, m } = b, L = m.km * 1000, n = b.vias.length, seg = [];
  for (let i = 1; i < t.c.length;) {
    if (!t.s[i]) { i++; continue; }
    const a = i; while (i < t.c.length && t.s[i]) i++;
    const l = m.d[i - 1] - m.d[a - 1]; if (l > 120) seg.push({ l, x: m.d[a - 1] + l / 2 });
  }
  if (!seg.length) return null;
  const f = Math.min(1.12, Math.max(.88, o.km / m.km)), out = [];
  for (let i = 0; i < n; i++) {
    const cible = L * (i + 1) / (n + 1), pas = L / (n + 1);
    const s = seg.filter(s => Math.abs(s.x - cible) < pas * .5).sort((p, q) => (q.l - Math.abs(q.x - cible) * .15) - (p.l - Math.abs(p.x - cible) * .15))[k % 2 ? 1 : 0];
    if (!s) { if (i % 2 === k % 2) continue; } // zone toute goudronnée : un point sur deux est libéré
    const x = s ? s.x : cible; let q = 1; while (q < m.d.length - 1 && m.d[q] < x) q++;
    const p = t.c[q]; out.push(Math.abs(f - 1) < .05 ? [p[0], p[1]] : [o.start[0] + (p[0] - o.start[0]) * f, o.start[1] + (p[1] - o.start[1]) * f]);
  }
  return out.length > 1 ? out : null;
}
/* Gravel et trail : un essai rapide dans plusieurs directions, puis on affine les 3 plus prometteuses. */
async function explorer(o, specs, enPar, pret, rate) {
  const c = []; let k = 0, ech = 1, der = null;
  const file = async (n, f) => { let i = 0; await Promise.all(Array.from({ length: enPar }, async () => { while (i < n && !o.stop()) await f(i++); })); };
  await file(specs.length, async i => {
    const p = { ...o, spec: specs[i] }, e0 = ech;
    try { const b = await essai(p, loopPoints(o.start, o.km, SPORTS[o.sport].detour, specs[i], e0)); c.push({ p, b, e0, n: b.m.part[0] + b.m.rep * .5 }); if (++k === 2) ech = Math.min(1.6, Math.max(.6, 2 * o.km / (c[0].b.m.km + c[1].b.m.km))); }
    catch (e) { der = e; if (e.reseau && !c.length && i >= enPar) throw e; }
  });
  if (o.stop()) return; if (!c.length) throw der || new Error('vide');
  c.sort((a, b) => a.n - b.n); const top = [];
  for (let ecart = 45; top.length < Math.min(3, c.length); ecart -= 15) for (const x of c) if (top.length < 3 && !top.includes(x) && top.every(y => Math.abs((heading(x.b.t) - heading(y.b.t) + 540) % 360 - 180) >= Math.max(0, ecart))) top.push(x);
  const reste = c.filter(x => !top.includes(x)), ecartKm = b => Math.abs(b.m.km / o.km - 1);
  await file(3, async i => {
    let x = top[i], mieux = null, er = null;
    for (let n = 0; x && n < 2; n++, x = reste.shift()) { // distance trop éloignée de la demande : on tente une autre direction
      try { const b = await loop({ ...x.p, ech: x.e0, depuis: x.b }); if (!b) return; if (!mieux || ecartKm(b) < ecartKm(mieux)) mieux = b; if (ecartKm(b) <= .13) break; } catch (e) { er = e; if (e.reseau) break; }
    }
    if (mieux) pret(i, mieux); else rate(i, er || new Error('vide'));
  });
}

/* Relief approché (m de D+ par km) d'une boucle théorique, via un échantillonneur d'altitude. */
function relief(start, km, sport, spec, alt) {
  const p = [start, ...loopPoints(start, km, SPORTS[sport].detour, spec, 1), start];
  let up = 0, n = 0, prev = null;
  for (let i = 1; i < p.length; i++) for (let k = 0; k < 10; k++) {
    const u = k / 10, z = alt(p[i - 1][0] + (p[i][0] - p[i - 1][0]) * u, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * u);
    if (z == null) continue;
    if (prev != null && z > prev) up += z - prev;
    prev = z; n++;
  }
  return n > 5 ? up / km : null;
}
/* Choisit 3 boucles variées ; gout : -1 plat, 0 libre, 1 vallonné. cap null = toutes directions. */
function choose(start, km, sport, cap, gout, alt, rnd, nb = 3) {
  const cand = [], base = rnd() * 360;
  for (let i = 0; i < 36; i++) {
    const c = cap == null ? base + i * 10 : cap + (rnd() - .5) * 64;
    const spec = makeSpec(c, km, rnd);
    cand.push({ spec, r: alt && gout ? relief(start, km, sport, spec, alt) : null, h: rnd() });
  }
  cand.sort((a, b) => a.r != null && b.r != null ? (b.r - a.r) * gout : a.h - b.h);
  const out = [], ecart = cap == null ? (gout ? 38 : 85) * 3 / nb : 51 / nb;
  for (let e = ecart; out.length < nb; e *= .6)
    for (const c of cand) {
      if (out.length >= nb) break;
      if (!out.includes(c) && out.every(o => Math.abs((c.spec.cap - o.spec.cap + 540) % 360 - 180) >= e)) out.push(c);
    }
  return out.map(c => c.spec);
}

const E = { SPORTS, dist, dest, bearing, versCap, loopPoints, makeSpec, surface, parse, measure, reverse, heures, heading, gpx, url, loop, explorer, nature, relief, choose };
if (typeof module !== 'undefined') module.exports = E; else root.Engine = E;
})(this);
