// Lantern Dash — Night Market Grand Prix.
// A top-down kart racer: 8 karts, 3 laps around a lantern-lit market
// circuit, item boxes, drift boosts and a results podium. Everything is
// drawn on canvas and every sound is synthesized; no assets, no network.

import { Track, paintWorld, mulberry, ROAD_HALF, WORLD_W, WORLD_H } from './track.js';
import { initAudio, sfx, updateAudio, toggleMute, isMuted } from './audio.js';

const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
const statusEl = document.getElementById('status');
const VIEW_W = 1280, VIEW_H = 800;
const TOTAL_LAPS = 3;

const params = new URLSearchParams(location.search);
const SHOT = params.get('shot'); // start | play | end — deterministic frames
const AUTO = params.get('auto') === '1'; // autopilot demo / soak test
const FAST = Math.max(0, Math.min(600, Number(params.get('fast')) || 0)); // sim steps/frame, soak tests
const rng = mulberry(Number(params.get('seed')) || 7);

const track = new Track();
const worldCanvas = paintWorld(track);

const RACERS = [
  { name: 'YOU',   color: '#ffcf3f', dark: '#c78f12', helmet: '#e63b3b' },
  { name: 'Momo',  color: '#ff6b9d', dark: '#c73e6e', helmet: '#fff3f8' },
  { name: 'Basil', color: '#3ecf6e', dark: '#1f8a44', helmet: '#173d2a' },
  { name: 'Pepper',color: '#ff5a4e', dark: '#b03024', helmet: '#2b2033' },
  { name: 'Noodle',color: '#f2e3c6', dark: '#c2a878', helmet: '#e08a2e' },
  { name: 'Violet',color: '#9b6bff', dark: '#6a3fd1', helmet: '#f3eaff' },
  { name: 'Koi',   color: '#ff8c42', dark: '#c25e1e', helmet: '#ffffff' },
  { name: 'Pudding',color: '#4ed8c3', dark: '#1f9a86', helmet: '#5a3d2b' },
];

const ITEMS = {
  pepper: { label: 'Turbo Pepper', icon: '🌶', color: '#ff5a4e' },
  bubble: { label: 'Bubble Shield', icon: '🫧', color: '#7bd8ff' },
  soap:   { label: 'Soap Slick', icon: '🧼', color: '#b8f0ff' },
  acorn:  { label: 'Seeker Acorn', icon: '🌰', color: '#c98a4b' },
};

// Item boxes sit in rows across the road at fixed sample indices.
const BOX_ROWS = [120, 300, 470, 640, 790];
const BOOST_PADS = [205, 395, 565, 720];

let state = 'title'; // title | countdown | race | paused | results
let karts = [];
let boxes = [];
let slicks = [];
let projectiles = [];
let particles = [];
let floaters = [];
let raceTime = 0;
let countdownT = 0;
let lastCount = 4;
let camera = { x: 0, y: 0 };
let shake = 0;
let banner = null; // {text, sub, t}
let mouseSteer = false;
let finishOrder = [];

const keys = {};
const mouse = { x: VIEW_W / 2, y: VIEW_H / 2, down: false };
let buttons = [];

function makeKart(i) {
  const r = RACERS[i];
  return {
    i, name: r.name, color: r.color, dark: r.dark, helmet: r.helmet,
    isPlayer: i === 0,
    x: 0, y: 0, vx: 0, vy: 0, ang: 0, speed: 0,
    idx: track.startIdx, lat: 0, progress: 0, lap: 1,
    lapStart: 0, bestLap: null, lastLap: null,
    item: null, roulette: 0, rouletteShown: null,
    boostT: 0, shieldT: 0, spinT: 0, stunT: 0,
    drift: 0, driftCharge: 0, offroad: false, wrongWay: false,
    finished: false, finishTime: 0, place: i + 1,
    skill: i === 0 ? 1 : 0.905 + rng() * 0.05,
    lanePref: (rng() - 0.5) * 70,
    lanePhase: rng() * Math.PI * 2,
    itemTimer: 3 + rng() * 6,
    wobble: rng() * Math.PI * 2,
  };
}

function resetRace() {
  karts = RACERS.map((_, i) => makeKart(i));
  // Grid: two columns behind the start line, player in P5.
  const order = [1, 2, 3, 4, 0, 5, 6, 7];
  order.forEach((kartIdx, slot) => {
    const k = karts[kartIdx];
    const row = Math.floor(slot / 2), col = slot % 2;
    const back = 15 + row * 9;
    const p = track.posAt(track.startIdx - back, col === 0 ? -38 : 38);
    k.x = p.x; k.y = p.y; k.ang = p.ang;
    k.idx = ((track.startIdx - back) % track.count + track.count) % track.count;
    k.progress = -back;
    k.place = slot + 1;
  });
  boxes = [];
  for (const row of BOX_ROWS) {
    for (const lat of [-52, 0, 52]) {
      const p = track.posAt(row, lat);
      boxes.push({ x: p.x, y: p.y, idx: row, active: true, respawn: 0, bob: rng() * 6 });
    }
  }
  slicks = []; projectiles = []; particles = []; floaters = [];
  raceTime = 0; finishOrder = []; banner = null;
  const p = player();
  camera.x = p.x; camera.y = p.y;
}

function player() { return karts[0]; }

function startCountdown() {
  resetRace();
  state = 'countdown';
  countdownT = 3.6;
  lastCount = 4;
}

function announce(text, sub = '') {
  banner = { text, sub, t: 2.4 };
  statusEl.textContent = sub ? `${text}. ${sub}` : text;
}

// ---------- items ----------

function rollItem(kart) {
  // Trailing karts draw stronger items; the leader mostly gets defence.
  const place = kart.place;
  const table = place <= 2
    ? ['soap', 'bubble', 'soap', 'pepper']
    : place <= 5
      ? ['pepper', 'soap', 'bubble', 'acorn', 'pepper']
      : ['pepper', 'acorn', 'pepper', 'acorn', 'bubble'];
  return table[Math.floor(rng() * table.length)];
}

function useItem(kart) {
  if (!kart.item || kart.spinT > 0 || kart.finished) return;
  const item = kart.item;
  kart.item = null;
  if (item === 'pepper') {
    kart.boostT = Math.max(kart.boostT, 1.5);
    if (kart.isPlayer) sfx('boost');
    burst(kart.x, kart.y, '#ff8c42', 16, 160);
  } else if (item === 'bubble') {
    kart.shieldT = 7;
    if (kart.isPlayer) sfx('shield');
  } else if (item === 'soap') {
    const bx = kart.x - Math.cos(kart.ang) * 34;
    const by = kart.y - Math.sin(kart.ang) * 34;
    slicks.push({ x: bx, y: by, owner: kart.i, age: 0 });
    if (kart.isPlayer) sfx('slick');
  } else if (item === 'acorn') {
    // Target the kart directly ahead in the standings.
    let target = null;
    for (const o of karts) {
      if (o !== kart && !o.finished && o.progress > kart.progress) {
        if (!target || o.progress < target.progress) target = o;
      }
    }
    projectiles.push({
      x: kart.x + Math.cos(kart.ang) * 30, y: kart.y + Math.sin(kart.ang) * 30,
      ang: kart.ang, speed: 560, target, owner: kart.i, life: 6,
    });
    if (kart.isPlayer) sfx('launch');
  }
}

function hitKart(kart, cause) {
  if (kart.finished || kart.spinT > 0) return;
  if (kart.shieldT > 0) {
    kart.shieldT = 0;
    burst(kart.x, kart.y, '#7bd8ff', 18, 200);
    if (kart.isPlayer) { sfx('shield'); announce('Shield popped!', ''); }
    return;
  }
  kart.spinT = 0.95;
  kart.boostT = 0;
  burst(kart.x, kart.y, '#ffd94e', 14, 180);
  if (kart.isPlayer) { sfx(cause === 'soap' ? 'spin' : 'hit'); shake = Math.max(shake, 7); }
}

function burst(x, y, color, n, spd) {
  for (let i = 0; i < n; i++) {
    const a = rng() * Math.PI * 2, s = spd * (0.3 + rng() * 0.7);
    particles.push({ x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 0.5 + rng() * 0.4, t: 0, color, r: 2.5 + rng() * 3.5 });
  }
}

// ---------- simulation ----------

const MAX_SPEED = 415;      // px/s on road
const BOOST_SPEED = 575;

function angleDiff(a, b) {
  let d = a - b;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

function driveKart(kart, dt, input) {
  const topBase = kart.boostT > 0 ? BOOST_SPEED : MAX_SPEED * kart.skill;
  const top = kart.offroad && kart.boostT <= 0 ? topBase * 0.52 : topBase;
  const fwdX = Math.cos(kart.ang), fwdY = Math.sin(kart.ang);
  const fwdSpeed = kart.vx * fwdX + kart.vy * fwdY;
  kart.speed = fwdSpeed;

  if (kart.spinT > 0) {
    kart.spinT -= dt;
    kart.ang += dt * 11 * (kart.spinT > 0.55 ? 1 : 0.4);
    kart.vx *= Math.pow(0.12, dt);
    kart.vy *= Math.pow(0.12, dt);
  } else {
    // Steering bites harder at speed, gently at a crawl.
    const steerAuthority = 2.55 * Math.min(1, Math.abs(fwdSpeed) / 150 + 0.18);
    const drifting = input.drift && Math.abs(fwdSpeed) > 190 && input.steer !== 0;
    kart.ang += input.steer * steerAuthority * (drifting ? 1.45 : 1) * dt * (fwdSpeed < -5 ? -1 : 1);
    kart.drift = drifting ? input.steer : 0;
    if (drifting) {
      kart.driftCharge = Math.min(1.4, kart.driftCharge + dt);
      if (rng() < 0.75) {
        particles.push({
          x: kart.x - fwdX * 16 + (rng() - 0.5) * 14, y: kart.y - fwdY * 16 + (rng() - 0.5) * 14,
          vx: -kart.vx * 0.15, vy: -kart.vy * 0.15 - 22,
          life: 0.55, t: 0, color: kart.driftCharge > 0.75 ? '#ffb340' : '#cfd6e4', r: 4 + rng() * 4, smoke: true,
        });
      }
    } else {
      if (kart.driftCharge > 0.75) {
        kart.boostT = Math.max(kart.boostT, 0.85);
        if (kart.isPlayer) sfx('boost');
      }
      kart.driftCharge = 0;
    }

    if (input.throttle) {
      const accel = kart.boostT > 0 ? 520 : 330;
      if (fwdSpeed < top) { kart.vx += fwdX * accel * dt; kart.vy += fwdY * accel * dt; }
    }
    if (input.brake) {
      if (fwdSpeed > 30) { kart.vx -= fwdX * 460 * dt; kart.vy -= fwdY * 460 * dt; }
      else if (fwdSpeed > -130) { kart.vx -= fwdX * 200 * dt; kart.vy -= fwdY * 200 * dt; }
    }
  }

  // Grip: bleed sideways velocity; drifting keeps more slide.
  const nfX = Math.cos(kart.ang), nfY = Math.sin(kart.ang);
  const f = kart.vx * nfX + kart.vy * nfY;
  const latX = kart.vx - nfX * f, latY = kart.vy - nfY * f;
  const grip = kart.drift !== 0 ? 3.2 : 9.5;
  const keep = Math.exp(-grip * dt);
  kart.vx = nfX * f + latX * keep;
  kart.vy = nfY * f + latY * keep;
  // Rolling drag + soft cap.
  const drag = kart.offroad ? 0.55 : 0.16;
  kart.vx *= Math.exp(-drag * dt);
  kart.vy *= Math.exp(-drag * dt);
  const sp = Math.hypot(kart.vx, kart.vy);
  const cap = (kart.boostT > 0 ? BOOST_SPEED : MAX_SPEED * 1.04) * (kart.offroad && kart.boostT <= 0 ? 0.6 : 1);
  if (sp > cap) { kart.vx *= cap / sp; kart.vy *= cap / sp; }

  kart.x += kart.vx * dt;
  kart.y += kart.vy * dt;
  kart.x = Math.max(30, Math.min(WORLD_W - 30, kart.x));
  kart.y = Math.max(30, Math.min(WORLD_H - 30, kart.y));
  kart.boostT = Math.max(0, kart.boostT - dt);
  kart.shieldT = Math.max(0, kart.shieldT - dt);

  if (kart.boostT > 0 && rng() < 0.9) {
    particles.push({
      x: kart.x - nfX * 24, y: kart.y - nfY * 24,
      vx: -nfX * 190 + (rng() - 0.5) * 50, vy: -nfY * 190 + (rng() - 0.5) * 50,
      life: 0.3, t: 0, color: rng() < 0.5 ? '#ff8c42' : '#ffd94e', r: 5 + rng() * 5,
    });
  }
}

function aiInput(kart, dt) {
  // Aim at a point ahead on the spline, offset to a preferred lane that
  // slowly wanders; look further ahead the faster we go.
  const look = 16 + Math.abs(kart.speed) * 0.055;
  kart.lanePhase += dt * 0.25;
  const lane = kart.lanePref + Math.sin(kart.lanePhase) * 26;
  const target = track.posAt(kart.idx + look, Math.max(-58, Math.min(58, lane)));
  const want = Math.atan2(target.y - kart.y, target.x - kart.x);
  const diff = angleDiff(want, kart.ang);
  const steer = Math.max(-1, Math.min(1, diff * 2.6));
  // Slow for curvature ahead; braver karts brake later.
  const ahead = track.at(kart.idx + 26);
  const cornerSpeed = MAX_SPEED * Math.max(0.52, 1 - ahead.curve * (1.25 - kart.skill * 0.45));
  // Mild rubber-banding keeps the pack honest but catchable.
  const gap = player().progress - kart.progress;
  const band = Math.max(-0.07, Math.min(0.095, gap / track.count * 0.22));
  const desired = Math.min(MAX_SPEED * (kart.skill + band), cornerSpeed * (1 + band));
  const throttle = kart.speed < desired || kart.boostT > 0;
  const brake = kart.speed > desired + 95 && Math.abs(diff) > 0.35;
  const drift = Math.abs(diff) > 0.62 && kart.speed > 270;

  kart.itemTimer -= dt;
  if (kart.item && kart.itemTimer <= 0) {
    useItem(kart);
    kart.itemTimer = 4 + rng() * 7;
  }
  return { steer, throttle, brake, drift };
}

function playerInput() {
  let steer = 0;
  if (keys.ArrowLeft || keys.KeyA) steer -= 1;
  if (keys.ArrowRight || keys.KeyD) steer += 1;
  let throttle = !!(keys.ArrowUp || keys.KeyW);
  let brake = !!(keys.ArrowDown || keys.KeyS);
  const drift = !!(keys.ShiftLeft || keys.ShiftRight);
  if (mouseSteer && mouse.down && state === 'race') {
    // Hold the mouse: kart turns toward the pointer and accelerates.
    const p = player();
    const wx = camera.x + (mouse.x - VIEW_W / 2);
    const wy = camera.y + (mouse.y - VIEW_H / 2);
    const diff = angleDiff(Math.atan2(wy - p.y, wx - p.x), p.ang);
    steer = Math.max(-1, Math.min(1, diff * 2.2));
    throttle = true;
    brake = false;
  }
  return { steer, throttle, brake, drift };
}

function updateProgress(kart) {
  const near = track.nearest(kart.x, kart.y, kart.idx);
  let delta = near.idx - kart.idx;
  if (delta > track.count / 2) delta -= track.count;
  if (delta < -track.count / 2) delta += track.count;
  // Clamp: cutting across the infield cannot teleport progress forward.
  delta = Math.max(-4, Math.min(4, delta));
  const before = kart.progress;
  kart.progress += delta;
  kart.idx = near.idx;
  kart.lat = near.lat;
  kart.offroad = Math.abs(near.lat) > ROAD_HALF - 6;
  kart.wrongWay = delta < -0.6 && Math.abs(kart.speed) > 60;

  const lapBefore = Math.floor(before / track.count);
  const lapAfter = Math.floor(kart.progress / track.count);
  if (lapAfter > lapBefore && !kart.finished) {
    const lapTime = raceTime - kart.lapStart;
    kart.lapStart = raceTime;
    if (lapBefore >= 0) {
      kart.lastLap = lapTime;
      if (!kart.bestLap || lapTime < kart.bestLap) kart.bestLap = lapTime;
    }
    kart.lap = lapAfter + 1;
    if (kart.lap > TOTAL_LAPS) {
      kart.finished = true;
      kart.finishTime = raceTime;
      finishOrder.push(kart);
      burst(kart.x, kart.y, '#ffd94e', 30, 260);
      if (kart.isPlayer) {
        sfx('finish');
        announce('FINISH!', `You placed ${ordinal(finishOrder.length)}`);
        setTimeout(() => { if (state === 'race') finishRace(); }, 2600);
      }
    } else if (kart.isPlayer) {
      if (kart.lap === TOTAL_LAPS) { sfx('finalLap'); announce('FINAL LAP!', 'Bring it home'); }
      else { sfx('lap'); announce(`Lap ${kart.lap} / ${TOTAL_LAPS}`, kart.lastLap ? `Last lap ${fmtTime(kart.lastLap)}` : ''); }
    }
  }
}

function ordinal(n) { return n + (['th', 'st', 'nd', 'rd'][n % 10] && n % 100 < 11 || n % 100 > 13 ? ['th', 'st', 'nd', 'rd'][Math.min(n % 10, 4)] || 'th' : 'th'); }
function fmtTime(t) {
  if (t == null || !isFinite(t)) return '--:--.-';
  const m = Math.floor(t / 60), s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

function finishRace() {
  // Anyone still running is classified by progress.
  const rest = karts.filter(k => !k.finished).sort((a, b) => b.progress - a.progress);
  for (const k of rest) { k.finished = true; k.finishTime = raceTime; finishOrder.push(k); }
  state = 'results';
  const p = player();
  statusEl.textContent = `Race over. You finished ${ordinal(finishOrder.indexOf(p) + 1)} of 8.`;
}

function update(dt) {
  if (banner) { banner.t -= dt; if (banner.t <= 0) banner = null; }
  for (const pt of particles) { pt.t += dt; pt.x += pt.vx * dt; pt.y += pt.vy * dt; pt.vx *= 0.94; pt.vy *= 0.94; }
  particles = particles.filter(p => p.t < p.life);
  for (const f of floaters) { f.t += dt; f.y -= 34 * dt; }
  floaters = floaters.filter(f => f.t < 1.4);
  shake = Math.max(0, shake - dt * 26);

  if (state === 'countdown') {
    countdownT -= dt;
    const c = Math.ceil(countdownT - 0.6);
    if (c !== lastCount && c >= 0) { lastCount = c; sfx(c === 0 ? 'go' : 'count'); }
    if (countdownT <= 0.6) { state = 'race'; announce('GO!', ''); }
    // Karts may rev but not move.
    return;
  }
  if (state !== 'race') return;

  raceTime += dt;
  for (const kart of karts) {
    const input = kart.finished
      ? aiInput(kart, dt)
      : kart.isPlayer && !AUTO ? playerInput() : aiInput(kart, dt);
    driveKart(kart, dt, input);
    updateProgress(kart);
    if (kart.roulette > 0) {
      kart.roulette -= dt;
      kart.rouletteShown = ['pepper', 'bubble', 'soap', 'acorn'][Math.floor(raceTime * 14 + kart.i) % 4];
      if (kart.isPlayer && Math.floor(raceTime * 14) !== kart._tick) { kart._tick = Math.floor(raceTime * 14); sfx('roulette'); }
      if (kart.roulette <= 0) {
        kart.item = rollItem(kart);
        kart.rouletteShown = null;
        if (kart.isPlayer) { sfx('pickup'); floaters.push({ x: kart.x, y: kart.y - 44, text: ITEMS[kart.item].label + '!', t: 0, color: '#ffe9a8' }); }
      }
    }
  }

  // Kart-vs-kart bumps: soft separation + a nudge of momentum.
  for (let i = 0; i < karts.length; i++) {
    for (let j = i + 1; j < karts.length; j++) {
      const a = karts[i], b = karts[j];
      const dx = b.x - a.x, dy = b.y - a.y;
      const d = Math.hypot(dx, dy);
      if (d > 0.01 && d < 40) {
        const push = (40 - d) / 2, nx = dx / d, ny = dy / d;
        a.x -= nx * push; a.y -= ny * push;
        b.x += nx * push; b.y += ny * push;
        const rel = (b.vx - a.vx) * nx + (b.vy - a.vy) * ny;
        if (rel < 0) {
          a.vx += nx * rel * 0.55; a.vy += ny * rel * 0.55;
          b.vx -= nx * rel * 0.55; b.vy -= ny * rel * 0.55;
          if ((a.isPlayer || b.isPlayer) && rel < -70) { sfx('bump'); shake = Math.max(shake, 3); }
        }
      }
    }
  }

  // Item boxes.
  for (const box of boxes) {
    if (!box.active) {
      box.respawn -= dt;
      if (box.respawn <= 0) box.active = true;
      continue;
    }
    for (const kart of karts) {
      if (kart.finished || kart.item || kart.roulette > 0) continue;
      if (Math.hypot(kart.x - box.x, kart.y - box.y) < 34) {
        box.active = false; box.respawn = 6;
        kart.roulette = 0.85;
        burst(box.x, box.y, '#ffb340', 10, 140);
        break;
      }
    }
  }

  // Boost pads.
  for (const padIdx of BOOST_PADS) {
    const p = track.at(padIdx);
    for (const kart of karts) {
      if (Math.hypot(kart.x - p.x, kart.y - p.y) < 52 && Math.abs(kart.lat) < ROAD_HALF) {
        if (kart.boostT < 0.7) { kart.boostT = 0.95; if (kart.isPlayer) sfx('boost'); }
      }
    }
  }

  // Soap slicks.
  for (const s of slicks) {
    s.age += dt;
    for (const kart of karts) {
      if (kart.i === s.owner && s.age < 1.2) continue;
      if (Math.hypot(kart.x - s.x, kart.y - s.y) < 26) hitKart(kart, 'soap');
    }
  }
  slicks = slicks.filter(s => s.age < 22);

  // Seeker acorns home in on their target.
  for (const pr of projectiles) {
    pr.life -= dt;
    if (pr.target && !pr.target.finished) {
      const want = Math.atan2(pr.target.y - pr.y, pr.target.x - pr.x);
      pr.ang += Math.max(-2.6 * dt, Math.min(2.6 * dt, angleDiff(want, pr.ang)));
    }
    pr.x += Math.cos(pr.ang) * pr.speed * dt;
    pr.y += Math.sin(pr.ang) * pr.speed * dt;
    if (rng() < 0.8) particles.push({ x: pr.x, y: pr.y, vx: 0, vy: -14, life: 0.35, t: 0, color: '#e8c890', r: 3 });
    for (const kart of karts) {
      if (kart.i === pr.owner) continue;
      if (Math.hypot(kart.x - pr.x, kart.y - pr.y) < 28) {
        hitKart(kart, 'acorn');
        pr.life = 0;
        break;
      }
    }
  }
  projectiles = projectiles.filter(p => p.life > 0);

  // Standings.
  const sorted = [...karts].sort((a, b) => {
    const fa = finishOrder.indexOf(a), fb = finishOrder.indexOf(b);
    if (fa >= 0 || fb >= 0) return (fa < 0 ? 99 : fa) - (fb < 0 ? 99 : fb);
    return b.progress - a.progress;
  });
  sorted.forEach((k, i) => { k.place = i + 1; });

  // Camera chases the player with a little look-ahead.
  const p = player();
  const tx = p.x + p.vx * 0.32, ty = p.y + p.vy * 0.32;
  camera.x += (tx - camera.x) * Math.min(1, dt * 4.5);
  camera.y += (ty - camera.y) * Math.min(1, dt * 4.5);

  // Safety net: never let a race run forever.
  if (raceTime > 420) finishRace();
}

// ---------- drawing ----------

function rr(x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawKart(kart, t, opts = {}) {
  ctx.save();
  ctx.translate(kart.x, kart.y);
  // Ground shadow.
  ctx.fillStyle = 'rgba(0,0,0,0.38)';
  ctx.beginPath(); ctx.ellipse(3, 6, 24, 15, kart.ang, 0, Math.PI * 2); ctx.fill();
  ctx.rotate(kart.ang + (kart.drift ? kart.drift * 0.22 : 0));
  // Wheels.
  ctx.fillStyle = '#15171f';
  for (const [wx, wy] of [[13, -15], [13, 15], [-14, -16], [-14, 16]]) {
    rr(wx - 7, wy - 5, 14, 10, 3); ctx.fill();
  }
  ctx.fillStyle = '#3a3f52';
  for (const [wx, wy] of [[13, -15], [13, 15], [-14, -16], [-14, 16]]) {
    ctx.beginPath(); ctx.arc(wx, wy, 3.2, 0, Math.PI * 2); ctx.fill();
  }
  // Body: nose cone, main shell, side pods, rear wing.
  ctx.fillStyle = kart.dark;
  rr(-22, -15, 44, 30, 10); ctx.fill();
  ctx.fillStyle = kart.color;
  rr(-20, -13, 40, 26, 9); ctx.fill();
  ctx.beginPath();
  ctx.moveTo(18, -9); ctx.lineTo(30, 0); ctx.lineTo(18, 9); ctx.closePath();
  ctx.fillStyle = kart.color; ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.85)';
  rr(2, -3.5, 20, 7, 3); ctx.fill();
  ctx.fillStyle = kart.dark;
  rr(-26, -17, 8, 34, 3); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.25)';
  rr(-18, -11, 30, 6, 3); ctx.fill();
  // Seat + driver.
  ctx.fillStyle = '#23202e';
  rr(-14, -9, 18, 18, 6); ctx.fill();
  ctx.fillStyle = kart.dark;
  ctx.beginPath(); ctx.arc(-4, 0, 8.5, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = kart.helmet;
  ctx.beginPath(); ctx.arc(-3, 0, 7.6, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = 'rgba(20,24,40,0.9)';
  rr(1.5, -5.5, 5, 11, 2.5); ctx.fill();
  ctx.fillStyle = 'rgba(255,255,255,0.5)';
  ctx.beginPath(); ctx.arc(-6, -3.4, 2.4, 0, Math.PI * 2); ctx.fill();
  // Headlight glow at the nose.
  const hg = ctx.createRadialGradient(30, 0, 1, 30, 0, 30);
  hg.addColorStop(0, 'rgba(255,240,190,0.35)');
  hg.addColorStop(1, 'rgba(255,240,190,0)');
  ctx.fillStyle = hg;
  ctx.beginPath(); ctx.arc(30, 0, 30, 0, Math.PI * 2); ctx.fill();
  ctx.restore();

  // Bubble shield.
  if (kart.shieldT > 0) {
    const pulse = 1 + Math.sin(t * 6 + kart.i) * 0.05;
    ctx.strokeStyle = 'rgba(123,216,255,0.85)';
    ctx.fillStyle = 'rgba(123,216,255,0.14)';
    ctx.lineWidth = 2.5;
    ctx.beginPath(); ctx.arc(kart.x, kart.y, 33 * pulse, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    ctx.beginPath(); ctx.arc(kart.x - 13, kart.y - 15, 5, 0, Math.PI * 2); ctx.fill();
  }
  if (opts.tag === false || opts.deferTag) return;
  drawTag(kart, t);
}

function drawTag(kart, t) {
  ctx.font = kart.isPlayer ? '700 13px system-ui, sans-serif' : '600 11.5px system-ui, sans-serif';
  ctx.textAlign = 'center';
  const label = kart.isPlayer ? '▼ YOU' : kart.name;
  ctx.fillStyle = 'rgba(8,10,18,0.55)';
  const w = ctx.measureText(label).width + 12;
  rr(kart.x - w / 2, kart.y - 52, w, 17, 8); ctx.fill();
  ctx.fillStyle = kart.isPlayer ? '#ffd94e' : '#eef1f8';
  ctx.fillText(label, kart.x, kart.y - 39.5);
  // Spin stars.
  if (kart.spinT > 0) {
    ctx.font = '15px system-ui, sans-serif';
    for (let i = 0; i < 3; i++) {
      const a = t * 9 + (i * Math.PI * 2) / 3;
      ctx.fillText('★', kart.x + Math.cos(a) * 20, kart.y - 26 + Math.sin(a) * 6);
    }
  }
}

function drawWorld(t) {
  const sx = camera.x - VIEW_W / 2 + (shake ? (rng() - 0.5) * shake : 0);
  const sy = camera.y - VIEW_H / 2 + (shake ? (rng() - 0.5) * shake : 0);
  ctx.fillStyle = '#0b201c';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  ctx.save();
  ctx.translate(-sx, -sy);
  ctx.drawImage(worldCanvas, 0, 0);

  // Boost pads: glowing chevrons.
  for (const padIdx of BOOST_PADS) {
    const p = track.at(padIdx);
    ctx.save();
    ctx.translate(p.x, p.y); ctx.rotate(p.ang);
    const pulse = 0.65 + Math.sin(t * 5 + padIdx) * 0.3;
    ctx.fillStyle = `rgba(64,224,208,${0.16 * pulse})`;
    rr(-34, -ROAD_HALF + 14, 68, (ROAD_HALF - 14) * 2, 10); ctx.fill();
    ctx.fillStyle = `rgba(120,255,240,${pulse})`;
    for (const ox of [-20, 2]) {
      ctx.beginPath();
      ctx.moveTo(ox, -34); ctx.lineTo(ox + 20, 0); ctx.lineTo(ox, 34);
      ctx.lineTo(ox + 9, 0); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
  }

  // Soap slicks.
  for (const s of slicks) {
    ctx.fillStyle = 'rgba(160,225,255,0.5)';
    ctx.beginPath(); ctx.ellipse(s.x, s.y, 24, 17, s.age, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    for (let i = 0; i < 4; i++) {
      ctx.beginPath();
      ctx.arc(s.x + Math.cos(i * 1.7 + s.age) * 12, s.y + Math.sin(i * 2.3) * 8, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Item boxes: floating gift crates with a glowing mark.
  for (const box of boxes) {
    if (!box.active) continue;
    const bobY = Math.sin(t * 3 + box.bob) * 4;
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath(); ctx.ellipse(box.x, box.y + 16, 17, 7, 0, 0, Math.PI * 2); ctx.fill();
    const glow = ctx.createRadialGradient(box.x, box.y + bobY, 2, box.x, box.y + bobY, 42);
    glow.addColorStop(0, 'rgba(255,180,64,0.4)');
    glow.addColorStop(1, 'rgba(255,180,64,0)');
    ctx.fillStyle = glow;
    ctx.beginPath(); ctx.arc(box.x, box.y + bobY, 42, 0, Math.PI * 2); ctx.fill();
    ctx.save();
    ctx.translate(box.x, box.y + bobY);
    ctx.rotate(Math.sin(t * 2 + box.bob) * 0.12);
    ctx.fillStyle = '#c73e54';
    rr(-16, -16, 32, 32, 6); ctx.fill();
    ctx.fillStyle = '#e8576e';
    rr(-16, -16, 32, 12, 6); ctx.fill();
    ctx.fillStyle = '#ffd94e';
    ctx.fillRect(-3.5, -16, 7, 32);
    ctx.fillRect(-16, -3.5, 32, 7);
    ctx.font = '700 19px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillStyle = '#fff7e0';
    ctx.fillText('?', 0, 7);
    ctx.restore();
  }

  // Acorns.
  for (const pr of projectiles) {
    ctx.save();
    ctx.translate(pr.x, pr.y); ctx.rotate(pr.ang);
    ctx.fillStyle = 'rgba(0,0,0,0.3)';
    ctx.beginPath(); ctx.ellipse(2, 5, 13, 8, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#a86a32';
    ctx.beginPath(); ctx.ellipse(0, 0, 14, 10, 0, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#6e451f';
    ctx.beginPath(); ctx.ellipse(-7, 0, 7, 10.5, 0, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = '#4d2f14'; ctx.lineWidth = 2.4;
    ctx.beginPath(); ctx.moveTo(-13, 0); ctx.quadraticCurveTo(-19, -5, -22, -9); ctx.stroke();
    ctx.fillStyle = '#3ecf6e';
    ctx.beginPath(); ctx.ellipse(-19, -8, 6, 3.4, -0.6, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
  }

  for (const kart of karts) drawKart(kart, t, { deferTag: true });
  for (const kart of karts) drawTag(kart, t);

  for (const pt of particles) {
    const a = 1 - pt.t / pt.life;
    ctx.globalAlpha = pt.smoke ? a * 0.4 : a;
    ctx.fillStyle = pt.color;
    ctx.beginPath();
    ctx.arc(pt.x, pt.y, pt.r * (pt.smoke ? 1 + pt.t * 2.2 : 1), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  ctx.font = '700 17px system-ui, sans-serif';
  ctx.textAlign = 'center';
  for (const f of floaters) {
    ctx.globalAlpha = 1 - f.t / 1.4;
    ctx.fillStyle = f.color;
    ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 3;
    ctx.strokeText(f.text, f.x, f.y);
    ctx.fillText(f.text, f.x, f.y);
  }
  ctx.globalAlpha = 1;
  ctx.restore();

  // Soft night vignette.
  const vg = ctx.createRadialGradient(VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.42, VIEW_W / 2, VIEW_H / 2, VIEW_H * 0.95);
  vg.addColorStop(0, 'rgba(4,8,20,0)');
  vg.addColorStop(1, 'rgba(4,8,20,0.42)');
  ctx.fillStyle = vg;
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
}

function panel(x, y, w, h, alpha = 0.72) {
  ctx.fillStyle = `rgba(13,16,30,${alpha})`;
  rr(x, y, w, h, 16); ctx.fill();
  ctx.strokeStyle = 'rgba(255,217,78,0.35)';
  ctx.lineWidth = 1.5;
  rr(x, y, w, h, 16); ctx.stroke();
}

function drawMinimap() {
  const mx = VIEW_W - 252, my = VIEW_H - 196, mw = 232, mh = 176;
  panel(mx, my, mw, mh, 0.62);
  const sx = (mw - 24) / WORLD_W, sy = (mh - 24) / WORLD_H;
  ctx.save();
  ctx.translate(mx + 12, my + 12);
  ctx.beginPath();
  track.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x * sx, p.y * sy) : ctx.lineTo(p.x * sx, p.y * sy)));
  ctx.closePath();
  ctx.strokeStyle = 'rgba(240,240,230,0.85)';
  ctx.lineWidth = 7; ctx.lineJoin = 'round';
  ctx.stroke();
  ctx.strokeStyle = '#39415c';
  ctx.lineWidth = 4.5;
  ctx.stroke();
  const s = track.at(track.startIdx);
  ctx.fillStyle = '#ffd94e';
  ctx.fillRect(s.x * sx - 3, s.y * sy - 3, 6, 6);
  for (const kart of karts) {
    ctx.fillStyle = kart.color;
    ctx.strokeStyle = kart.isPlayer ? '#fff' : 'rgba(0,0,0,0.5)';
    ctx.lineWidth = kart.isPlayer ? 2.4 : 1.2;
    ctx.beginPath();
    ctx.arc(kart.x * sx, kart.y * sy, kart.isPlayer ? 6 : 4.6, 0, Math.PI * 2);
    ctx.fill(); ctx.stroke();
  }
  ctx.restore();
}

function drawHUD(t) {
  const p = player();
  // Position + lap, top-left.
  panel(18, 16, 196, 108);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffd94e';
  ctx.font = '800 52px system-ui, sans-serif';
  ctx.fillText(ordinal(p.place), 36, 72);
  const ordW = ctx.measureText(ordinal(p.place)).width;
  ctx.fillStyle = '#aeb8d4';
  ctx.font = '600 14px system-ui, sans-serif';
  ctx.fillText('of 8', 44 + ordW, 72);
  ctx.fillStyle = '#eef1f8';
  ctx.font = '700 21px system-ui, sans-serif';
  ctx.fillText(`LAP ${Math.min(p.lap, TOTAL_LAPS)}/${TOTAL_LAPS}`, 36, 106);
  // Timer, top-centre.
  panel(VIEW_W / 2 - 118, 16, 236, 64);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#eef1f8';
  ctx.font = '700 30px ui-monospace, monospace';
  ctx.fillText(fmtTime(raceTime), VIEW_W / 2, 52);
  ctx.fillStyle = '#aeb8d4';
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.fillText(`best lap ${fmtTime(p.bestLap)}`, VIEW_W / 2, 72);
  // Standings, right.
  panel(VIEW_W - 206, 16, 188, 216, 0.6);
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffd94e';
  ctx.font = '700 14px system-ui, sans-serif';
  ctx.fillText('STANDINGS', VIEW_W - 188, 40);
  const sorted = [...karts].sort((a, b) => a.place - b.place);
  sorted.forEach((k, i) => {
    const y = 64 + i * 21;
    ctx.fillStyle = k.color;
    ctx.beginPath(); ctx.arc(VIEW_W - 180, y - 4.5, 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = k.isPlayer ? '#ffd94e' : '#dfe6f5';
    ctx.font = k.isPlayer ? '700 15px system-ui, sans-serif' : '600 15px system-ui, sans-serif';
    ctx.fillText(`${i + 1}. ${k.name}${k.finished ? ' 🏁' : ''}`, VIEW_W - 166, y);
  });
  // Item slot, bottom-left.
  panel(18, VIEW_H - 118, 196, 100);
  ctx.fillStyle = '#aeb8d4';
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.fillText('ITEM  [Space]', 36, VIEW_H - 92);
  const shown = p.roulette > 0 ? p.rouletteShown : p.item;
  if (shown) {
    ctx.font = '44px system-ui, sans-serif';
    ctx.fillText(ITEMS[shown].icon, 40, VIEW_H - 38);
    ctx.fillStyle = '#ffe9a8';
    ctx.font = '700 17px system-ui, sans-serif';
    ctx.fillText(p.roulette > 0 ? '…' : ITEMS[shown].label, 96, VIEW_H - 44);
  } else {
    ctx.fillStyle = '#5c6785';
    ctx.font = '600 16px system-ui, sans-serif';
    ctx.fillText('grab a gift box!', 36, VIEW_H - 46);
  }
  // Speed, bottom-centre-right of item slot.
  const kmh = Math.round(Math.abs(p.speed) * 0.36);
  ctx.textAlign = 'right';
  ctx.fillStyle = p.boostT > 0 ? '#ffb340' : '#eef1f8';
  ctx.font = '800 40px system-ui, sans-serif';
  ctx.fillText(String(kmh), VIEW_W - 286, VIEW_H - 42);
  ctx.fillStyle = '#aeb8d4';
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.fillText('km/h', VIEW_W - 286, VIEW_H - 22);
  drawMinimap();

  if (p.wrongWay && state === 'race') {
    ctx.textAlign = 'center';
    ctx.fillStyle = `rgba(255,90,78,${0.7 + Math.sin(t * 8) * 0.3})`;
    ctx.font = '800 40px system-ui, sans-serif';
    ctx.fillText('⚠ WRONG WAY!', VIEW_W / 2, 170);
  }
  if (p.offroad && state === 'race' && Math.abs(p.speed) > 80) {
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,233,168,0.9)';
    ctx.font = '700 18px system-ui, sans-serif';
    ctx.fillText('off-road — back to the tarmac!', VIEW_W / 2, VIEW_H - 132);
  }
  drawBanner();
}

function drawBanner() {
  if (!banner) return;
  const a = Math.min(1, banner.t / 0.4, (2.4 - banner.t) / 0.18 + 0.2);
  ctx.save();
  ctx.globalAlpha = Math.max(0, Math.min(1, a));
  ctx.textAlign = 'center';
  ctx.font = '800 62px system-ui, sans-serif';
  ctx.lineWidth = 9;
  ctx.strokeStyle = 'rgba(10,10,24,0.75)';
  ctx.strokeText(banner.text, VIEW_W / 2, 238);
  ctx.fillStyle = '#ffd94e';
  ctx.fillText(banner.text, VIEW_W / 2, 238);
  if (banner.sub) {
    ctx.font = '600 21px system-ui, sans-serif';
    ctx.lineWidth = 5;
    ctx.strokeText(banner.sub, VIEW_W / 2, 254);
    ctx.fillStyle = '#eef1f8';
    ctx.fillText(banner.sub, VIEW_W / 2, 272);
  }
  ctx.restore();
}

function button(x, y, w, h, label, action, primary = false) {
  const hover = mouse.x >= x && mouse.x <= x + w && mouse.y >= y && mouse.y <= y + h;
  ctx.fillStyle = primary ? (hover ? '#ffd94e' : '#f2b63c') : (hover ? 'rgba(52,60,92,0.95)' : 'rgba(30,36,60,0.92)');
  rr(x, y, w, h, 14); ctx.fill();
  ctx.strokeStyle = primary ? '#a86a12' : 'rgba(255,217,78,0.4)';
  ctx.lineWidth = 1.6;
  rr(x, y, w, h, 14); ctx.stroke();
  ctx.fillStyle = primary ? '#3a2405' : '#eef1f8';
  ctx.font = '700 21px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(label, x + w / 2, y + h / 2 + 7.5);
  buttons.push({ x, y, w, h, action });
}

function drawTitle(t) {
  // Title card over the starting grid.
  panel(VIEW_W / 2 - 390, 40, 780, 322, 0.82);
  ctx.textAlign = 'center';
  ctx.font = '46px system-ui, sans-serif';
  ctx.fillText('🏮', VIEW_W / 2 - 310, 128);
  ctx.fillText('🏮', VIEW_W / 2 + 310, 128);
  ctx.fillStyle = '#ffd94e';
  ctx.font = '800 76px system-ui, sans-serif';
  ctx.lineWidth = 10;
  ctx.strokeStyle = 'rgba(90,40,5,0.55)';
  ctx.strokeText('LANTERN DASH', VIEW_W / 2, 138);
  ctx.fillText('LANTERN DASH', VIEW_W / 2, 138);
  ctx.fillStyle = '#ffb3c9';
  ctx.font = '700 27px system-ui, sans-serif';
  ctx.fillText('✦ Night Market Grand Prix ✦', VIEW_W / 2, 180);
  ctx.fillStyle = '#dfe6f5';
  ctx.font = '600 19px system-ui, sans-serif';
  ctx.fillText('8 karts · 3 laps · gift-box items · first across the line wins', VIEW_W / 2, 218);
  ctx.fillStyle = '#aeb8d4';
  ctx.font = '600 17.5px system-ui, sans-serif';
  ctx.fillText('Drive: ↑↓←→ or WASD      Drift: Shift (hold through corners for a boost)', VIEW_W / 2, 254);
  ctx.fillText('Use item: Space      Pause: P      Restart: R      Mouse steer: M + hold mouse', VIEW_W / 2, 282);
  ctx.fillText('🌶 Turbo Pepper   🫧 Bubble Shield   🧼 Soap Slick   🌰 Seeker Acorn', VIEW_W / 2, 316);
  button(VIEW_W / 2 - 40, 396, 300, 64, '🏁  START RACE', () => { initAudio(); sfx('click'); startCountdown(); }, true);
  button(VIEW_W / 2 - 40, 474, 300, 50, mouseSteer ? '🖱 Mouse steer: ON' : '🖱 Mouse steer: OFF', () => { mouseSteer = !mouseSteer; initAudio(); sfx('click'); });
  ctx.fillStyle = 'rgba(238,241,248,0.85)';
  ctx.font = '600 16px system-ui, sans-serif';
  ctx.fillText('or press Enter', VIEW_W / 2 + 110, 558);
}

function drawCountdown() {
  drawHUD(performance.now() / 1000);
  const c = Math.ceil(countdownT - 0.6);
  ctx.textAlign = 'center';
  // Start lights.
  panel(VIEW_W / 2 - 130, 120, 260, 84, 0.85);
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = c <= 3 - i && c > 0 ? '#ff5a4e' : c === 0 ? '#3ecf6e' : '#39415c';
    ctx.beginPath(); ctx.arc(VIEW_W / 2 - 70 + i * 70, 162, 26, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    ctx.beginPath(); ctx.arc(VIEW_W / 2 - 79 + i * 70, 153, 8, 0, Math.PI * 2); ctx.fill();
  }
  ctx.font = '800 96px system-ui, sans-serif';
  ctx.lineWidth = 12;
  ctx.strokeStyle = 'rgba(10,10,24,0.8)';
  const label = c > 0 ? String(c) : 'GO!';
  ctx.strokeText(label, VIEW_W / 2, 330);
  ctx.fillStyle = c > 0 ? '#ff8c42' : '#3ecf6e';
  ctx.fillText(label, VIEW_W / 2, 330);
}

function drawResults(t) {
  ctx.fillStyle = 'rgba(6,8,18,0.55)';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  panel(VIEW_W / 2 - 360, 44, 720, 646, 0.88);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd94e';
  ctx.font = '800 52px system-ui, sans-serif';
  ctx.fillText('🏆 RACE RESULTS', VIEW_W / 2, 114);
  const p = player();
  const myPlace = finishOrder.indexOf(p) + 1;
  ctx.fillStyle = myPlace === 1 ? '#3ecf6e' : '#ffb3c9';
  ctx.font = '700 26px system-ui, sans-serif';
  ctx.fillText(myPlace === 1 ? 'You win the Lantern Cup! 🎉' : `You finished ${ordinal(myPlace)} — the lanterns believe in you`, VIEW_W / 2, 152);

  // Podium blocks for the top three.
  const podium = [finishOrder[1], finishOrder[0], finishOrder[2]];
  const heights = [86, 128, 62];
  const medals = ['🥈', '🥇', '🥉'];
  podium.forEach((kart, i) => {
    if (!kart) return;
    const bx = VIEW_W / 2 - 240 + i * 165;
    const by = 384 - heights[i];
    ctx.fillStyle = ['#c0c8dc', '#f2b63c', '#d08a4e'][i];
    rr(bx, by, 150, heights[i], 8); ctx.fill();
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.font = '800 40px system-ui, sans-serif';
    ctx.fillText(String([2, 1, 3][i]), bx + 75, by + heights[i] - 18);
    // Mini kart on top.
    const save = { x: kart.x, y: kart.y, ang: kart.ang };
    kart.x = bx + 75; kart.y = by - 28; kart.ang = -0.12 + Math.sin(t * 3 + i) * 0.05;
    drawKart(kart, t, { tag: false });
    kart.x = save.x; kart.y = save.y; kart.ang = save.ang;
    ctx.font = '34px system-ui, sans-serif';
    ctx.fillText(medals[i], bx + 128, by - 44);
  });

  // Full classification.
  ctx.textAlign = 'left';
  finishOrder.forEach((kart, i) => {
    const y = 424 + i * 24;
    ctx.fillStyle = kart.color;
    ctx.beginPath(); ctx.arc(VIEW_W / 2 - 250, y - 5, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = kart.isPlayer ? '#ffd94e' : '#eef1f8';
    ctx.font = kart.isPlayer ? '700 19px system-ui, sans-serif' : '600 19px system-ui, sans-serif';
    ctx.fillText(`${i + 1}.  ${kart.name}`, VIEW_W / 2 - 232, y);
    ctx.textAlign = 'right';
    ctx.fillStyle = '#aeb8d4';
    ctx.font = '600 17px ui-monospace, monospace';
    ctx.fillText(fmtTime(kart.finishTime), VIEW_W / 2 + 250, y);
    ctx.textAlign = 'left';
  });
  ctx.textAlign = 'center';
  ctx.fillStyle = '#aeb8d4';
  ctx.font = '600 17px system-ui, sans-serif';
  ctx.fillText(`Your best lap: ${fmtTime(p.bestLap)}`, VIEW_W / 2, 612);
  button(VIEW_W / 2 - 250, 626, 240, 54, '↻  RACE AGAIN', () => { initAudio(); sfx('click'); startCountdown(); }, true);
  button(VIEW_W / 2 + 10, 626, 240, 54, 'Title screen', () => { resetRace(); state = 'title'; });
}

function drawPaused() {
  ctx.fillStyle = 'rgba(6,8,18,0.6)';
  ctx.fillRect(0, 0, VIEW_W, VIEW_H);
  panel(VIEW_W / 2 - 240, 220, 480, 330, 0.9);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd94e';
  ctx.font = '800 48px system-ui, sans-serif';
  ctx.fillText('⏸ PAUSED', VIEW_W / 2, 300);
  ctx.fillStyle = '#dfe6f5';
  ctx.font = '600 18px system-ui, sans-serif';
  ctx.fillText('↑↓←→ / WASD drive · Shift drift · Space item', VIEW_W / 2, 342);
  button(VIEW_W / 2 - 130, 372, 260, 56, '▶  Resume', () => { state = 'race'; }, true);
  button(VIEW_W / 2 - 130, 442, 260, 52, '↻  Restart race', () => startCountdown());
}

function draw(t) {
  buttons = [];
  drawWorld(t);
  if (state === 'title') { drawTitle(t); }
  else if (state === 'countdown') { drawCountdown(); }
  else if (state === 'race') { drawHUD(t); }
  else if (state === 'paused') { drawHUD(t); drawPaused(); }
  else if (state === 'results') { drawResults(t); }
  // Mute hint.
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(238,241,248,0.55)';
  ctx.font = '600 14px system-ui, sans-serif';
  ctx.fillText(isMuted() ? '🔇 N: sound on' : '🔊 N: mute', VIEW_W - 18, VIEW_H - 14);
}

// ---------- input ----------

function toView(e) {
  const r = canvas.getBoundingClientRect();
  mouse.x = (e.clientX - r.left) / r.width * VIEW_W;
  mouse.y = (e.clientY - r.top) / r.height * VIEW_H;
}
canvas.addEventListener('pointermove', toView);
canvas.addEventListener('pointerdown', (e) => {
  toView(e);
  mouse.down = true;
  initAudio();
  for (const b of buttons) {
    if (mouse.x >= b.x && mouse.x <= b.x + b.w && mouse.y >= b.y && mouse.y <= b.y + b.h) {
      b.action();
      return;
    }
  }
});
window.addEventListener('pointerup', () => { mouse.down = false; });

window.addEventListener('keydown', (e) => {
  if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) e.preventDefault();
  if (e.repeat) return;
  keys[e.code] = true;
  initAudio();
  if (e.code === 'Space' && state === 'race') useItem(player());
  if (e.code === 'Enter' && state === 'title') startCountdown();
  if (e.code === 'Enter' && state === 'results') startCountdown();
  if ((e.code === 'KeyP' || e.code === 'Escape') && state === 'race') state = 'paused';
  else if ((e.code === 'KeyP' || e.code === 'Escape') && state === 'paused') state = 'race';
  if (e.code === 'KeyR' && (state === 'race' || state === 'paused' || state === 'results')) startCountdown();
  if (e.code === 'KeyM') mouseSteer = !mouseSteer;
  if (e.code === 'KeyN') toggleMute();
});
window.addEventListener('keyup', (e) => { keys[e.code] = false; });

function resize() {
  const scale = Math.min(window.innerWidth / VIEW_W, window.innerHeight / VIEW_H);
  canvas.width = VIEW_W;
  canvas.height = VIEW_H;
  canvas.style.width = `${Math.floor(VIEW_W * scale)}px`;
  canvas.style.height = `${Math.floor(VIEW_H * scale)}px`;
}
window.addEventListener('resize', resize);
resize();

// ---------- deterministic screenshot states ----------

function placeKart(kart, idx, lat, progress, speed) {
  const p = track.posAt(idx, lat);
  kart.x = p.x; kart.y = p.y; kart.ang = p.ang;
  kart.vx = Math.cos(p.ang) * speed;
  kart.vy = Math.sin(p.ang) * speed;
  kart.speed = speed;
  kart.idx = ((Math.round(idx) % track.count) + track.count) % track.count;
  kart.progress = progress;
  kart.lat = lat;
}

function setupShot(kind) {
  resetRace();
  if (kind === 'start') {
    state = 'title';
    const p = player();
    camera.x = p.x + 330; camera.y = p.y - 130;
  } else if (kind === 'play') {
    state = 'race';
    raceTime = 74.3;
    const base = track.count + 330; // lap 2, heading into the market esses
    const layout = [
      [0, 0, -18, 392], [1, 13, 30, 380], [3, -17, -34, 374], [2, -33, 22, 366],
      [5, 27, -8, 384], [4, -49, -26, 358], [6, 43, 40, 388], [7, -66, 6, 350],
    ];
    for (const [i, off, lat, spd] of layout) {
      placeKart(karts[i], 330 + off, lat, base + off, spd);
      karts[i].lap = 2;
      karts[i].lapStart = 38.2;
      karts[i].bestLap = 36.1;
    }
    karts[0].item = 'acorn';
    karts[0].boostT = 0.8;
    karts[0].drift = 1;
    karts[5].shieldT = 5;
    slicks.push({ x: karts[2].x - 60, y: karts[2].y + 30, owner: 2, age: 2 });
    projectiles.push({ x: karts[0].x + 130, y: karts[0].y - 46, ang: karts[0].ang, speed: 560, target: karts[5], owner: 0, life: 5 });
    for (let i = 0; i < 26; i++) {
      particles.push({
        x: karts[0].x - Math.cos(karts[0].ang) * (24 + rng() * 60) + (rng() - 0.5) * 26,
        y: karts[0].y - Math.sin(karts[0].ang) * (24 + rng() * 60) + (rng() - 0.5) * 26,
        vx: 0, vy: -16, life: 0.6, t: rng() * 0.3,
        color: i % 2 ? '#ffb340' : '#cfd6e4', r: 4 + rng() * 5, smoke: i % 3 === 0,
      });
    }
    const sorted = [...karts].sort((a, b) => b.progress - a.progress);
    sorted.forEach((k, i) => { k.place = i + 1; });
    banner = { text: 'Lap 2 / 3', sub: 'Last lap 0:36.1', t: 2.2 };
    camera.x = karts[0].x + 60; camera.y = karts[0].y - 20;
  } else if (kind === 'end') {
    state = 'results';
    raceTime = 112.6;
    const order = [0, 5, 1, 3, 2, 6, 4, 7];
    finishOrder = order.map(i => karts[i]);
    finishOrder.forEach((kart, i) => {
      kart.finished = true;
      kart.finishTime = 112.6 + i * 2.35 + (i % 3) * 0.4;
      kart.place = i + 1;
      placeKart(kart, track.startIdx + 40 - i * 16, (i % 2 ? 36 : -36), track.count * 3 - i * 16, 0);
    });
    karts[0].bestLap = 35.8;
    camera.x = karts[0].x; camera.y = karts[0].y;
  }
}

// ---------- main loop ----------

resetRace();
if (AUTO && !SHOT) { startCountdown(); }
if (SHOT) setupShot(SHOT);
else if (!AUTO) {
  state = 'title';
  const p = player();
  camera.x = p.x + 330; camera.y = p.y - 130;
}
// Render one full frame synchronously so a screenshot never catches a blank.
draw(1.25);

let last = performance.now();
function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  if (!SHOT) { if (FAST) { for (let i = 0; i < FAST; i++) update(1 / 30); } else update(dt); }
  draw(now / 1000);
  const p = player();
  updateAudio(dt, Math.min(1, Math.abs(p.speed) / BOOST_SPEED), p.drift !== 0 && state === 'race', state === 'race');
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);
