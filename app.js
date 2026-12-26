'use strict';

const $ = id => document.getElementById(id);
const app = $('app'), layer = $('balls'), cards = $('cards'), input = $('name');
const KEY = 'squadra:v1';
const MAX_PLAYERS = 60, MAX_TEAMS = 12;
const reduced = matchMedia('(prefers-reduced-motion: reduce)');

const W = '#fff', I = '#17153B';
const COLORS = [
  ['Les Rouges', '#DF3028', W], ['Les Bleus', '#2456F5', W], ['Les Jaunes', '#FFC61A', I],
  ['Les Verts', '#0A8549', W], ['Les Violets', '#7B3FF2', W], ['Les Oranges', '#FF8B1F', I],
  ['Les Roses', '#FF8FC4', I], ['Les Turquoises', '#25CFD0', I], ['Les Citrons', '#A8DB2B', I],
  ['Les Marrons', '#8A4B2A', W], ['Les Marines', '#1E2A5E', W], ['Les Gris', '#93A5C1', I],
];

/* ---------- État ---------- */
// result : [{ color, ids: [] }] ou null
let state = { players: [], teams: 2, names: {}, result: null, seq: 1 };
try { state = { ...state, ...JSON.parse(localStorage.getItem(KEY)) }; } catch {}
// Ancien tirage avec un groupe « À part », supprimé depuis : on repart de la liste des joueurs
if (state.result?.some(t => !COLORS[t.color])) state.result = null;
const save = () => { try { localStorage.setItem(KEY, JSON.stringify(state)); } catch {} };

const player = id => state.players.find(p => p.id === id);
const teamName = c => state.names[c] || COLORS[c][0];
const plural = (n, word) => `${n} ${word}${n > 1 ? 's' : ''}`;

/* ---------- Hasard ---------- */
function randInt(n) { // uniforme, sans biais de modulo
  const max = Math.floor(2 ** 32 / n) * n, buf = new Uint32Array(1);
  do crypto.getRandomValues(buf); while (buf[0] >= max);
  return buf[0] % n;
}
function shuffle(list) {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) { const j = randInt(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a;
}
function makeTeams() {
  const ids = shuffle(state.players.map(p => p.id)), k = state.teams;
  const base = Math.floor(ids.length / k), extra = ids.length % k;
  // Les équipes qui reçoivent un joueur de plus sont elles aussi tirées au sort
  const bigger = new Set(shuffle([...Array(k).keys()]).slice(0, extra));
  return [...Array(k).keys()].map(c => ({ color: c, ids: ids.splice(0, base + bigger.has(c)) }));
}

/* ---------- Boules : moteur physique (Verlet) ---------- */
const BASE = 52, DT = 1 / 120;
let balls = [], mode = 'pile', draw = null;
let bounds = { w: 0, top: 0, floor: 0, h: 0 };
let ground = null; // sol réel : rejoint bounds.floor en douceur (clavier, rotation)
let running = false, last = 0, acc = 0, still = 0;

const ruler = document.createElement('canvas').getContext('2d');
function width(text) { // largeur du texte pour une police de 1px
  ruler.font = '700 100px Gabarito, ui-rounded, system-ui';
  return ruler.measureText(text).width / 100;
}
function label(el, name) {
  // Un nom composé passe sur deux lignes, coupé à l'espace ou au trait d'union
  const cut = Math.max(name.lastIndexOf(' '), name.lastIndexOf('-'));
  let lines = [name];
  if (cut > 0 && name.length > 8) lines = [name.slice(0, cut + 1).trim(), name.slice(cut + 1)];
  const room = lines.length > 1 ? 80 : 88;
  let size = Math.min(30, ...lines.map(l => room / width(l)));
  if (size < 15) {
    size = 15;
    lines = lines.map(l => { while (width(l) * size > room) l = l.replace(/…?$/, '').slice(0, -1) + '…'; return l; });
  }
  el.style.fontSize = size + 'px';
  el.replaceChildren(...lines.flatMap((l, i) => i ? [document.createElement('br'), l] : [l]));
  el.setAttribute('aria-label', name + ', modifier');
}
function paintBall(b, color) {
  b.color = color;
  b.el.style.setProperty('--c', COLORS[color][1]);
  b.el.style.setProperty('--f', COLORS[color][2]);
}
function addBall(p, x, y, r, color) {
  const el = document.createElement('button');
  el.type = 'button'; el.className = 'ball';
  const b = { id: p.id, el, x, y, px: x, py: y, r, tr: r, phase: Math.random() * 7, hit: 0, fly: null };
  label(el, p.name); paintBall(b, color ?? p.id % 9);
  el.style.transform = `translate3d(${x}px,${y}px,0) scale(${r / BASE})`;
  layer.append(el); balls.push(b);
  return b;
}
function dropBall(b) { b.el.remove(); balls = balls.filter(o => o !== b); }

function measure() {
  const f = $('form'), kb = app.classList.contains('kb');
  bounds = {
    w: app.clientWidth, h: app.clientHeight,
    top: f.offsetTop + f.offsetHeight + 8,
    floor: kb ? app.clientHeight - 8 : $('panel').offsetTop - 6,
  };
  app.style.setProperty('--top', bounds.top + 'px');
  app.style.setProperty('--area', Math.max(0, bounds.floor - bounds.top) + 'px');
  app.style.setProperty('--toast', (app.dataset.screen === 'setup' ? bounds.h - bounds.floor + 12 : 96) + 'px');
  resize(); wake();
}
function radius(count) {
  const n = Math.max(count, 1), swirl = mode === 'swirl';
  const area = swirl ? bounds.w * bounds.h * .3 : bounds.w * Math.max(60, bounds.floor - bounds.top) * .56;
  return Math.max(15, Math.min(swirl ? 44 : 52, Math.sqrt(area / (n * Math.PI))));
}
function resize() {
  const r = radius(balls.length);
  for (const b of balls) b.tr = r;
}

function step() {
  const free = balls.filter(b => !b.fly), { w, h } = bounds;
  ground = ground === null || Math.abs(bounds.floor - ground) < .3 ? bounds.floor : ground + (bounds.floor - ground) * .05;
  const swirl = mode === 'swirl';
  let moved = 0;
  if (draw) stepDraw();

  for (const b of free) {
    if (b.fly) continue;
    b.r += (b.tr - b.r) * .08;
    if (Math.abs(b.tr - b.r) < .05) b.r = b.tr;
    let vx = (b.x - b.px) / DT, vy = (b.y - b.py) / DT;
    if (swirl) {
      // Tourbillon elliptique ; chaque boule respire entre le cœur et le bord
      const A = w / 2 - b.r, B = h * .37;
      const dx = (b.x - w / 2) / A, dy = (b.y - h * .48) / B, rho = Math.hypot(dx, dy) || .01;
      const goal = .3 + .65 * (.5 + .5 * Math.sin(draw.t * 2.1 + b.phase));
      const spin = Math.min(1, draw.t / .7) * (draw.t > draw.mix ? 3.2 : 5);
      const tx = (-dy * spin + dx / rho * (goal - rho) * 4) * A;
      const ty = (dx * spin + dy / rho * (goal - rho) * 4) * B;
      vx += (tx - vx) * 7 * DT; vy += (ty - vy) * 7 * DT;
    } else {
      // Vitesses bornées : une correction de position ne doit jamais catapulter une boule
      vx = Math.max(-1500, Math.min(1500, vx * .996));
      vy = Math.max(-500, Math.min(2400, vy * .999 + 2600 * DT));
    }
    b.px = b.x; b.py = b.y;
    b.x += vx * DT; b.y += vy * DT;
  }

  const hi = swirl ? h : ground;
  for (let k = 0; k < 6; k++) {
    for (let i = 0; i < free.length; i++) {
      const a = free[i]; if (a.fly) continue;
      for (let j = i + 1; j < free.length; j++) {
        const b = free[j]; if (b.fly) continue;
        const dx = b.x - a.x, min = a.r + b.r + 2;
        let dy = b.y - a.y, d2 = dx * dx + dy * dy;
        if (d2 >= min * min) continue;
        // Rangée trop serrée sur le sol : la poussée est purement horizontale, il faut en faire monter une
        if (!swirl && Math.abs(dy) < 2 && min - Math.sqrt(d2) > 3) { dy = -min * .2; d2 = dx * dx + dy * dy; }
        if (d2 >= min * min) continue;
        const d = Math.sqrt(d2) || .01, push = (min - d) / d / 2;
        a.x -= dx * push; a.y -= dy * push; b.x += dx * push; b.y += dy * push;
        if (swirl && k === 0) { bump(a); bump(b); }
      }
    }
    for (const b of free) {
      if (b.fly) continue;
      b.x = Math.max(b.r + 4, Math.min(w - b.r - 4, b.x));
      if (b.y > hi - b.r) { b.y = hi - b.r; if (!swirl) b.px += (b.x - b.px) * .06; }
      if (swirl && b.y < b.r) b.y = b.r;
    }
  }
  for (const b of free) moved = Math.max(moved, Math.abs(b.x - b.px), Math.abs(b.y - b.py), Math.abs(b.r - b.tr));
  still = moved < .06 && ground === bounds.floor ? still + 1 : 0;
}

// Tant que rien n'est joué, chaque choc change la couleur : l'équipe reste indécise
function bump(b) {
  if (draw.t - b.hit < .38) return;
  b.hit = draw.t;
  const pool = draw.colors;
  paintBall(b, pool[(pool.indexOf(b.color) + 1 + Math.floor(Math.random() * (pool.length - 1))) % pool.length]);
}

function frame(now) {
  acc += Math.min(.034, (now - last) / 1000); last = now;
  while (acc >= DT) { step(); acc -= DT; }
  for (const b of balls) if (b.fly) stepFly(b);
  for (const b of balls) b.el.style.transform = `translate3d(${b.x.toFixed(2)}px,${b.y.toFixed(2)}px,0) scale(${(b.r / BASE).toFixed(4)})`;
  if (draw || (balls.length && still < 50)) requestAnimationFrame(frame); else running = false;
}
function wake() {
  still = 0;
  if (!running) { running = true; last = performance.now(); acc = 0; requestAnimationFrame(frame); }
}

/* ---------- Le tirage ---------- */
function startDraw() {
  if (draw || state.players.length < state.teams) return;
  // Un nouveau tirage repart des pastilles affichées
  if (app.dataset.screen === 'result' && !reduced.matches) chipsToBalls();
  stopEdit(); pick(null); hideToast(); input.blur();
  state.result = makeTeams(); save();
  app.classList.remove('kb');
  renderCards(true); cards.scrollTop = 0;
  show('result');
  app.classList.add('drawing', 'mixing');
  $('result-title').textContent = 'Mélange…';

  if (reduced.matches) {
    clearBalls();
    app.classList.remove('mixing');
    const chips = [...cards.querySelectorAll('.chip')];
    chips.forEach((c, i) => setTimeout(() => c.classList.remove('wait'), 60 * i));
    setTimeout(endDraw, 60 * chips.length + 200);
    return;
  }

  // Ordre d'arrivée : un joueur par équipe à chaque tour (ou carte par carte si la liste défile)
  const lanes = state.result.map(t => t.ids), queue = [];
  if (cards.classList.contains('scrolls')) queue.push(...lanes.flat());
  else for (let i = 0; i < Math.max(...lanes.map(l => l.length)); i++) for (const l of lanes) if (l[i]) queue.push(l[i]);

  mode = 'swirl';
  const colors = state.result.map(t => t.color);
  draw = { t: 0, mix: 2.3, next: 2.3, gap: Math.min(.36, 5.5 / queue.length), queue, left: queue.length, colors, fast: false };
  for (const b of balls) { b.hit = -Math.random() * .3; b.el.classList.remove('on'); }
  bounds.w = app.clientWidth; bounds.h = app.clientHeight;
  resize(); wake();
}
function stepDraw() {
  draw.t += DT;
  if (draw.t < draw.next || !draw.queue.length) return;
  app.classList.remove('mixing');
  const id = draw.queue.shift(), b = balls.find(o => o.id === id);
  const chip = cards.querySelector(`.chip[data-id="${id}"]`), card = chip.closest('.card');
  paintBall(b, state.result[card.dataset.team].color);
  b.el.style.zIndex = 5;
  if (cards.classList.contains('scrolls')) chip.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  // Le point de contrôle prolonge la vitesse de la boule : elle quitte le tourbillon sans à-coup
  const dur = draw.fast ? .36 : .62, vx = (b.x - b.px) / DT, vy = (b.y - b.py) / DT;
  b.fly = { t0: draw.t, dur, x: b.x, y: b.y, cx: b.x + vx * dur / 6, cy: b.y + vy * dur / 6, r: b.r, chip, card };
  // Petit suspense avant le dernier
  draw.next = draw.t + (draw.fast ? .04 : draw.queue.length === 1 ? Math.max(draw.gap, .7) : draw.gap);
}
function stepFly(b) {
  const f = b.fly, t = Math.min(1, (draw.t - f.t0) / f.dur), e = 1 - (1 - t) ** 3;
  const box = f.chip.getBoundingClientRect(), org = app.getBoundingClientRect();
  const X = box.left + box.width / 2 - org.left, Y = box.top + box.height / 2 - org.top;
  const u = 1 - e;
  b.x = u * u * f.x + 2 * u * e * f.cx + e * e * X;
  b.y = u * u * f.y + 2 * u * e * f.cy + e * e * Y;
  b.r = f.r + (box.height / 2 - f.r) * e + Math.sin(Math.PI * t) * 7;
  if (t < 1) return;
  f.chip.classList.remove('wait');
  f.card.animate([{ transform: 'scale(1)' }, { transform: 'scale(1.025)' }, { transform: 'scale(1)' }], { duration: 240, easing: 'cubic-bezier(.23,1,.32,1)' });
  balls = balls.filter(o => o !== b);
  b.el.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120, fill: 'forwards' }).onfinish = () => b.el.remove();
  if (--draw.left === 0) endDraw();
}
function endDraw() {
  draw = null; mode = 'pile';
  app.classList.remove('drawing', 'mixing');
  $('result-title').textContent = 'Les équipes';
  if (cards.classList.contains('scrolls')) setTimeout(() => cards.scrollTo({ top: 0, behavior: reduced.matches ? 'auto' : 'smooth' }), 700);
  $('live').textContent = state.result.map(t => `${teamName(t.color)} : ${t.ids.map(id => player(id).name).join(', ')}`).join('. ');
}
app.addEventListener('pointerdown', () => {
  if (draw && !draw.fast) { draw.fast = true; draw.next = Math.min(draw.next, draw.t + .05); }
});

function clearBalls() { balls.forEach(b => b.el.remove()); balls = []; }
function chipsToBalls() {
  clearBalls();
  const org = app.getBoundingClientRect();
  for (const chip of cards.querySelectorAll('.chip')) {
    const box = chip.getBoundingClientRect(), t = state.result[chip.closest('.card').dataset.team];
    const b = addBall(player(+chip.dataset.id), box.left + box.width / 2 - org.left, box.top + box.height / 2 - org.top, box.height / 2, t.color);
    b.px += (Math.random() - .5) * 7; // un élan latéral, sinon les colonnes tombent en tours bien droites
  }
}

/* ---------- Écrans ---------- */
function show(screen) {
  app.dataset.screen = screen;
  $('setup').inert = screen !== 'setup';
  $('result').inert = screen !== 'result';
}
function backToPlayers() {
  if (draw || app.classList.contains('drawing')) return;
  pick(null);
  if (reduced.matches) pileUp(); else chipsToBalls();
  state.result = null; save();
  mode = 'pile'; show('setup'); refresh(); measure();
}
function pileUp() { // reconstruit le tas, sans chute interminable
  clearBalls();
  const r = radius(state.players.length), cols = Math.max(1, Math.floor((bounds.w - 8) / (2 * r + 4)));
  state.players.forEach((p, i) => addBall(p,
    (i % cols + .5 + (Math.random() - .5) * .2) * bounds.w / cols, bounds.floor - r - Math.floor(i / cols) * 2 * r, r));
}

/* ---------- Écran joueurs ---------- */
let editing = null;

function refresh() {
  const n = state.players.length, k = state.teams, base = Math.floor(n / k), extra = n % k;
  $('count').textContent = n ? plural(n, 'joueur') : '';
  $('clear').disabled = !n;
  $('empty').classList.toggle('off', n > 0);
  $('teams').textContent = k;
  $('minus').disabled = k <= 2; $('plus').disabled = k >= MAX_TEAMS;
  $('go').disabled = n < k;
  $('summary').textContent =
    n < k ? `Il faut au moins ${k} joueurs pour ${k} équipes`
    : !extra ? `${k} équipes de ${base}`
    : `${plural(extra, 'équipe')} de ${base + 1} et ${k - extra} de ${base}`;
}

function addPlayers(text) {
  const names = text.split(/[\n\r,;]+/)
    .map(s => s.replace(/^\s*(?:\d+\s*[.)-]|[-•*])\s*/, '').replace(/\s+/g, ' ').trim().slice(0, 24)).filter(Boolean);
  names.forEach((raw, i) => {
    if (state.players.length >= MAX_PLAYERS) return toast(`${MAX_PLAYERS} joueurs maximum`);
    const p = { id: state.seq++, name: unique(raw) };
    state.players.push(p);
    addBall(p, bounds.w * (.25 + Math.random() * .5), bounds.top - 60 - i * 70, 30);
  });
  if (names.length) { save(); refresh(); resize(); wake(); }
}
function unique(name, self) { // deux Léo : le second devient « Léo 2 »
  const taken = new Set(state.players.filter(p => p.id !== self).map(p => p.name.toLowerCase()));
  let out = name;
  for (let i = 2; taken.has(out.toLowerCase()); i++) out = `${name} ${i}`;
  return out;
}

function startEdit(b) {
  stopEdit(); editing = b;
  b.el.classList.add('on');
  input.value = player(b.id).name;
  $('remove').hidden = false; $('submit').textContent = 'OK';
}
function stopEdit() {
  if (!editing) return;
  editing.el.classList.remove('on'); editing = null;
  input.value = '';
  $('remove').hidden = true; $('submit').textContent = 'Ajouter';
}

$('form').addEventListener('submit', e => {
  e.preventDefault();
  const text = input.value.trim();
  if (editing) {
    if (text) {
      const p = player(editing.id);
      p.name = unique(text, p.id); label(editing.el, p.name); save();
    }
    stopEdit(); input.blur();
  } else if (text) { input.value = ''; addPlayers(text); input.focus(); }
  else input.focus();
});
input.addEventListener('paste', e => {
  const text = e.clipboardData?.getData('text') || '';
  if (editing || !/[\n\r,;]/.test(text)) return;
  e.preventDefault(); addPlayers(text);
});
layer.addEventListener('click', e => {
  const b = balls.find(o => o.el === e.target.closest('.ball'));
  if (b && app.dataset.screen === 'setup') editing === b ? stopEdit() : startEdit(b);
});
$('setup').addEventListener('click', e => {
  if (e.target.closest('.field, .panel, button')) return;
  stopEdit(); input.blur();
});

function removable(change, text) { // toute suppression peut s'annuler
  const before = [...state.players];
  stopEdit(); change(); save(); refresh(); resize(); wake();
  toast(text, () => {
    if (app.dataset.screen !== 'setup') return;
    const now = new Set(state.players.map(p => p.id));
    const back = before.filter(p => !now.has(p.id)).slice(0, MAX_PLAYERS - now.size);
    state.players.push(...back); save();
    back.forEach((p, i) => addBall(p, bounds.w * (.2 + Math.random() * .6), bounds.top - 60 - i * 40, 30));
    refresh(); resize(); wake();
  });
}
$('remove').addEventListener('click', () => {
  const b = editing, p = player(b.id);
  removable(() => { state.players = state.players.filter(o => o !== p); dropBall(b); }, `${p.name} retiré de la liste`);
});
$('clear').addEventListener('click', () => removable(() => { state.players = []; clearBalls(); }, 'Liste vidée'));

for (const [id, d] of [['minus', -1], ['plus', 1]]) $(id).addEventListener('click', () => {
  state.teams = Math.max(2, Math.min(MAX_TEAMS, state.teams + d)); save(); refresh();
});

$('go').addEventListener('click', () => {
  if (input.value.trim() && !editing) { addPlayers(input.value); input.value = ''; }
  startDraw();
});
$('again').addEventListener('click', startDraw);
$('back').addEventListener('click', backToPlayers);

/* ---------- Écran équipes ---------- */
let picked = null, dragged = false;

function renderCards(wait = false) {
  const top = cards.scrollTop;
  cards.replaceChildren(...state.result.map((t, i) => {
    const [, c, f] = COLORS[t.color], card = document.createElement('section');
    card.className = 'card'; card.dataset.team = i;
    card.style.setProperty('--c', c); card.style.setProperty('--f', f);

    const head = document.createElement('div'); head.className = 'card-head';
    const name = document.createElement('input');
    name.value = teamName(t.color); name.maxLength = 20; name.enterKeyHint = 'done';
    name.spellcheck = false; name.setAttribute('aria-label', "Nom de l'équipe");
    name.addEventListener('focus', () => name.select());
    name.addEventListener('keydown', e => { if (e.key === 'Enter') name.blur(); });
    name.addEventListener('change', () => {
      const v = name.value.trim();
      if (v) state.names[t.color] = v; else delete state.names[t.color];
      name.value = teamName(t.color); save();
    });
    const badge = document.createElement('button');
    badge.type = 'button'; badge.className = 'badge'; badge.textContent = t.ids.length; badge.disabled = true;
    head.append(name, badge);

    const list = document.createElement('ul'); list.className = 'chips';
    list.append(...t.ids.map(id => {
      const li = document.createElement('li'), chip = document.createElement('button');
      chip.type = 'button'; chip.className = wait ? 'chip wait' : 'chip';
      chip.dataset.id = id; chip.textContent = player(id).name;
      li.append(chip); return li;
    }));
    card.append(head, list);
    return card;
  }));
  fit(); cards.scrollTop = top;
}
function fit() { // les plus grandes pastilles qui tiennent sans défiler
  if (!state.result) return;
  const fits = h => { cards.style.setProperty('--ch', h + 'px'); return cards.scrollHeight <= cards.clientHeight + 1; };
  const h = [60, 54, 48, 44, 40, 36, 34].find(fits);
  cards.classList.toggle('scrolls', !h);
  if (!h) fits(40);
  // Un nom long rétrécit avant d'être coupé
  const size = (h || 40) * .24 + 8, chips = [...cards.querySelectorAll('.chip')], room = chips.map(c => c.clientWidth - 25);
  chips.forEach((c, i) => { c.style.fontSize = Math.max(12, Math.min(size, room[i] / width(c.textContent))) + 'px'; });
}

const teamOf = id => state.result.findIndex(t => t.ids.includes(id));

function pick(id) {
  picked = id;
  app.classList.toggle('picking', id !== null);
  if (!state.result) return; // revenu aux joueurs : les anciennes cartes ne correspondent plus à rien
  const own = id === null ? -1 : teamOf(id);
  for (const chip of cards.querySelectorAll('.chip')) chip.classList.toggle('sel', +chip.dataset.id === id);
  for (const card of cards.children) {
    const i = +card.dataset.team, badge = card.querySelector('.badge'), target = id !== null && i !== own;
    card.classList.toggle('own', i === own);
    badge.disabled = !target;
    badge.textContent = target ? '+' : state.result[i].ids.length;
    if (target) badge.setAttribute('aria-label', `Mettre dans ${teamName(state.result[i].color)}`); else badge.removeAttribute('aria-label');
  }
  if (id !== null) $('move-hint').textContent = 'Choisis une équipe, ou un joueur à échanger';
}

function rearrange(change) { // chaque pastille glisse de son ancienne place à la nouvelle
  const before = new Map([...cards.querySelectorAll('.chip')].map(c => [c.dataset.id, c.getBoundingClientRect()]));
  change(); save(); renderCards(); pick(null);
  if (reduced.matches) return;
  for (const chip of cards.querySelectorAll('.chip')) {
    const a = before.get(chip.dataset.id), b = chip.getBoundingClientRect();
    const dx = a.left + a.width / 2 - b.left - b.width / 2, dy = a.top + a.height / 2 - b.top - b.height / 2;
    if (Math.abs(dx) + Math.abs(dy) < 1) continue;
    chip.closest('.card').style.zIndex = 2;
    chip.animate([{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'none' }], { duration: 340, easing: 'cubic-bezier(.23,1,.32,1)' });
  }
}
function moveTo(id, team) {
  const from = teamOf(id);
  if (from === team) return pick(null);
  rearrange(() => {
    state.result[from].ids = state.result[from].ids.filter(o => o !== id);
    state.result[team].ids.push(id);
  });
}
function swap(a, b) {
  rearrange(() => {
    const A = state.result[teamOf(a)].ids, B = state.result[teamOf(b)].ids, i = A.indexOf(a), j = B.indexOf(b);
    A[i] = b; B[j] = a;
  });
}

cards.addEventListener('click', e => {
  if (dragged || app.classList.contains('drawing')) { dragged = false; return; }
  const chip = e.target.closest('.chip'), card = e.target.closest('.card');
  if (chip) {
    const id = +chip.dataset.id;
    if (picked === null) pick(id);
    else if (picked === id) pick(null);
    else if (teamOf(picked) === teamOf(id)) pick(id);
    else swap(picked, id);
  } else if (picked !== null) card ? moveTo(picked, +card.dataset.team) : pick(null);
});
$('cancel').addEventListener('click', () => pick(null));

// Glisser une pastille vers une autre équipe
cards.addEventListener('pointerdown', e => {
  dragged = false;
  const chip = e.target.closest('.chip');
  if (!chip || !e.isPrimary || app.classList.contains('drawing')) return;
  const id = +chip.dataset.id;
  let active = false, over = null;
  const move = ev => {
    if (ev.pointerId !== e.pointerId) return;
    const dx = ev.clientX - e.clientX, dy = ev.clientY - e.clientY;
    if (!active) {
      if (Math.hypot(dx, dy) < 8) return;
      active = dragged = true; pick(null); chip.classList.add('drag');
    }
    chip.style.transform = `translate(${dx}px,${dy}px) scale(1.05)`;
    const next = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('.card') || null;
    if (next !== over) { over?.classList.remove('over'); next?.classList.add('over'); over = next; }
  };
  const end = ev => {
    if (ev.pointerId !== e.pointerId) return;
    removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end);
    if (!active) return;
    setTimeout(() => { dragged = false; }, 50);
    const to = ev.type === 'pointerup' && over ? +over.dataset.team : teamOf(id);
    over?.classList.remove('over');
    if (to !== teamOf(id)) return moveTo(id, to);
    const back = chip.style.transform;
    chip.style.transform = ''; chip.classList.remove('drag');
    if (!reduced.matches) chip.animate([{ transform: back }, { transform: 'none' }], { duration: 300, easing: 'cubic-bezier(.23,1,.32,1)' });
  };
  addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end);
});

/* ---------- Message ---------- */
let toastTimer, undoAction;
function toast(text, undo) {
  clearTimeout(toastTimer); undoAction = undo;
  $('toast-text').textContent = text; $('undo').hidden = !undo;
  $('toast').classList.add('show');
  toastTimer = setTimeout(hideToast, 4500);
}
function hideToast() { clearTimeout(toastTimer); $('toast').classList.remove('show'); }
$('undo').addEventListener('click', () => { hideToast(); undoAction?.(); });

/* ---------- Fenêtre et clavier iOS ---------- */
const vv = window.visualViewport;
function viewport() {
  // iOS ne réduit pas la page quand le clavier s'ouvre : on suit la zone visible
  const open = vv && vv.scale === 1 && innerHeight - vv.height > 140;
  app.style.height = open ? vv.height + 'px' : '';
  app.classList.toggle('kb', !!open && app.dataset.screen === 'setup');
  if (open) {
    scrollTo(0, 0);
    if (cards.contains(document.activeElement)) document.activeElement.scrollIntoView({ block: 'nearest' });
  }
  measure();
  if (app.dataset.screen === 'result' && !open && !draw) fit();
}
vv?.addEventListener('resize', viewport);
addEventListener('resize', viewport);

/* ---------- Démarrage ---------- */
const standalone = navigator.standalone || matchMedia('(display-mode: standalone)').matches;
$('install').hidden = standalone || !/iPhone|iPad|iPod/.test(navigator.userAgent);

(document.fonts?.load('700 20px Gabarito') || Promise.resolve()).catch(() => {}).then(() => {
  refresh(); measure();
  if (state.result) { show('result'); renderCards(); }
  else { pileUp(); resize(); wake(); }
});

if ('serviceWorker' in navigator && location.protocol.startsWith('http')) navigator.serviceWorker.register('sw.js');
