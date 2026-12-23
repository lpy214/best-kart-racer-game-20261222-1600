// The circuit: a closed Catmull-Rom spline through hand-placed control
// points, sampled densely so physics, AI and progress tracking can all
// work in "sample index" space. The whole night-market scene (ground,
// road, kerbs, lanterns, stalls, pond) is painted once onto an offscreen
// canvas and blitted each frame.

export const WORLD_W = 2800;
export const WORLD_H = 2100;
export const ROAD_HALF = 86;          // half the drivable width, px
export const SAMPLES = 900;

const CONTROL = [
  [430, 980], [660, 560], [1120, 360], [1520, 540], [1880, 370],
  [2260, 620], [2140, 1030], [2420, 1390], [2020, 1660], [1520, 1500],
  [1170, 1760], [760, 1560], [430, 1390],
];

function catmull(p0, p1, p2, p3, t) {
  const t2 = t * t, t3 = t2 * t;
  return [
    0.5 * ((2 * p1[0]) + (-p0[0] + p2[0]) * t + (2 * p0[0] - 5 * p1[0] + 4 * p2[0] - p3[0]) * t2 + (-p0[0] + 3 * p1[0] - 3 * p2[0] + p3[0]) * t3),
    0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3),
  ];
}

// Deterministic PRNG so decorations and shot states never change.
export function mulberry(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Track {
  constructor() {
    this.pts = [];
    const n = CONTROL.length;
    const per = Math.floor(SAMPLES / n);
    for (let i = 0; i < n; i++) {
      const p0 = CONTROL[(i - 1 + n) % n], p1 = CONTROL[i];
      const p2 = CONTROL[(i + 1) % n], p3 = CONTROL[(i + 2) % n];
      for (let j = 0; j < per; j++) {
        const [x, y] = catmull(p0, p1, p2, p3, j / per);
        this.pts.push({ x, y });
      }
    }
    this.count = this.pts.length;
    // Tangent + normal + curvature per sample.
    for (let i = 0; i < this.count; i++) {
      const a = this.pts[(i - 3 + this.count) % this.count];
      const b = this.pts[(i + 3) % this.count];
      const dx = b.x - a.x, dy = b.y - a.y;
      const len = Math.hypot(dx, dy) || 1;
      this.pts[i].tx = dx / len; this.pts[i].ty = dy / len;
      this.pts[i].nx = -dy / len; this.pts[i].ny = dx / len;
      this.pts[i].ang = Math.atan2(dy, dx);
    }
    for (let i = 0; i < this.count; i++) {
      const a = this.pts[(i - 14 + this.count) % this.count].ang;
      const b = this.pts[(i + 14) % this.count].ang;
      let d = b - a;
      while (d > Math.PI) d -= Math.PI * 2;
      while (d < -Math.PI) d += Math.PI * 2;
      this.pts[i].curve = Math.abs(d);
    }
    this.length = 0;
    for (let i = 0; i < this.count; i++) {
      const a = this.pts[i], b = this.pts[(i + 1) % this.count];
      this.length += Math.hypot(b.x - a.x, b.y - a.y);
    }
    this.spacing = this.length / this.count;
    this.startIdx = 6; // just past the first control point, on a straight
  }

  at(idx) { return this.pts[((Math.round(idx) % this.count) + this.count) % this.count]; }

  // Point at fractional sample index, offset sideways by `lat` px.
  posAt(idx, lat = 0) {
    const i0 = Math.floor(idx);
    const f = idx - i0;
    const a = this.at(i0), b = this.at(i0 + 1);
    const x = a.x + (b.x - a.x) * f, y = a.y + (b.y - a.y) * f;
    const nx = a.nx + (b.nx - a.nx) * f, ny = a.ny + (b.ny - a.ny) * f;
    return { x: x + nx * lat, y: y + ny * lat, ang: a.ang, nx, ny };
  }

  // Nearest sample to (x,y), searching a window around a hint index.
  nearest(x, y, hint) {
    let best = hint, bestD = Infinity;
    for (let o = -45; o <= 45; o++) {
      const i = (((hint + o) % this.count) + this.count) % this.count;
      const p = this.pts[i];
      const d = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y);
      if (d < bestD) { bestD = d; best = i; }
    }
    const p = this.pts[best];
    const lat = (x - p.x) * p.nx + (y - p.y) * p.ny;
    return { idx: best, lat, dist: Math.sqrt(bestD) };
  }

  // Full nearest search, used once at spawn / reset.
  nearestAny(x, y) {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < this.count; i += 3) {
      const p = this.pts[i];
      const d = (p.x - x) * (p.x - x) + (p.y - y) * (p.y - y);
      if (d < bestD) { bestD = d; best = i; }
    }
    return this.nearest(x, y, best);
  }
}

// ---------- scenery painting (once, offscreen) ----------

function pathOf(ctx, track) {
  ctx.beginPath();
  track.pts.forEach((p, i) => (i === 0 ? ctx.moveTo(p.x, p.y) : ctx.lineTo(p.x, p.y)));
  ctx.closePath();
}

function strokeRoad(ctx, track, width, style, dash = null) {
  ctx.save();
  ctx.lineWidth = width;
  ctx.strokeStyle = style;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  if (dash) ctx.setLineDash(dash);
  pathOf(ctx, track);
  ctx.stroke();
  ctx.restore();
}

const LANTERN_COLORS = ['#ff5a4e', '#ffb340', '#ff7ab8', '#4ed8c3', '#ffd94e', '#8a7bff'];

function lantern(ctx, x, y, r, color, rng) {
  const glow = ctx.createRadialGradient(x, y, 1, x, y, r * 3.4);
  glow.addColorStop(0, color + '55');
  glow.addColorStop(1, color + '00');
  ctx.fillStyle = glow;
  ctx.beginPath(); ctx.arc(x, y, r * 3.4, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#2b2033';
  ctx.fillRect(x - 1.5, y - r - 9, 3, 9);
  ctx.fillStyle = color;
  ctx.beginPath(); ctx.ellipse(x, y, r * 0.82, r, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.22)';
  ctx.lineWidth = 1;
  for (const s of [-0.45, 0, 0.45]) {
    ctx.beginPath(); ctx.ellipse(x, y, Math.abs(r * s) + 0.5, r, 0, 0, Math.PI * 2); ctx.stroke();
  }
  ctx.fillStyle = '#ffe9a8';
  ctx.beginPath(); ctx.ellipse(x, y, r * 0.34, r * 0.44, 0, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = '#d9a441';
  ctx.lineWidth = 1.6;
  ctx.beginPath(); ctx.moveTo(x, y + r); ctx.lineTo(x + (rng() - 0.5) * 4, y + r + 9); ctx.stroke();
}

function stall(ctx, x, y, ang, rng) {
  ctx.save();
  ctx.translate(x, y); ctx.rotate(ang);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.fillRect(-34, -20 + 6, 72, 46);
  ctx.fillStyle = '#5a3d2b';
  ctx.fillRect(-36, -22, 72, 44);
  ctx.fillStyle = '#7a5238';
  ctx.fillRect(-36, 8, 72, 14);
  const awning = ['#c73e54', '#2e8b8b', '#e08a2e', '#5b6ee1', '#b84fd1'][Math.floor(rng() * 5)];
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = i % 2 ? '#f3e6cf' : awning;
    ctx.fillRect(-40 + i * 13.4, -34, 13.4, 20);
  }
  ctx.fillStyle = 'rgba(0,0,0,0.18)';
  ctx.fillRect(-40, -16, 80, 3);
  for (let i = 0; i < 7; i++) {
    ctx.fillStyle = LANTERN_COLORS[Math.floor(rng() * LANTERN_COLORS.length)];
    ctx.beginPath(); ctx.arc(-28 + i * 9.5, 2 + (i % 2) * 5, 3.6, 0, Math.PI * 2); ctx.fill();
  }
  ctx.restore();
}

function tree(ctx, x, y, r, rng) {
  ctx.fillStyle = 'rgba(0,0,0,0.3)';
  ctx.beginPath(); ctx.ellipse(x + 5, y + 7, r, r * 0.8, 0, 0, Math.PI * 2); ctx.fill();
  const greens = ['#1d4d33', '#256b45', '#2e8555', '#1a4230'];
  for (let i = 0; i < 5; i++) {
    ctx.fillStyle = greens[Math.floor(rng() * greens.length)];
    const a = rng() * Math.PI * 2, d = rng() * r * 0.45;
    ctx.beginPath();
    ctx.arc(x + Math.cos(a) * d, y + Math.sin(a) * d * 0.8, r * (0.55 + rng() * 0.3), 0, Math.PI * 2);
    ctx.fill();
  }
  if (rng() < 0.55) lantern(ctx, x + r * 0.5, y + r * 0.4, 6, LANTERN_COLORS[Math.floor(rng() * 6)], rng);
}

export function paintWorld(track) {
  const c = document.createElement('canvas');
  c.width = WORLD_W; c.height = WORLD_H;
  const ctx = c.getContext('2d');
  const rng = mulberry(20261222);

  // Night ground: deep teal-green with a soft vignette and speckle.
  const g = ctx.createRadialGradient(WORLD_W / 2, WORLD_H / 2, 200, WORLD_W / 2, WORLD_H / 2, 1900);
  g.addColorStop(0, '#173d33');
  g.addColorStop(0.6, '#123028');
  g.addColorStop(1, '#0b201c');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, WORLD_W, WORLD_H);
  for (let i = 0; i < 2600; i++) {
    ctx.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,0.03)' : 'rgba(0,0,0,0.12)';
    ctx.fillRect(rng() * WORLD_W, rng() * WORLD_H, 3, 3);
  }
  // Paved market plaza patches.
  for (let i = 0; i < 26; i++) {
    ctx.fillStyle = 'rgba(214,178,120,0.05)';
    ctx.beginPath();
    ctx.ellipse(rng() * WORLD_W, rng() * WORLD_H, 90 + rng() * 160, 60 + rng() * 110, rng() * 3, 0, Math.PI * 2);
    ctx.fill();
  }

  // Lotus pond in the infield.
  const pond = ctx.createRadialGradient(1400, 1010, 30, 1400, 1010, 330);
  pond.addColorStop(0, '#1d5f73');
  pond.addColorStop(1, '#123c4d');
  ctx.fillStyle = pond;
  ctx.beginPath(); ctx.ellipse(1400, 1010, 340, 235, -0.15, 0, Math.PI * 2); ctx.fill();
  ctx.strokeStyle = 'rgba(140,220,230,0.25)';
  ctx.lineWidth = 3;
  ctx.beginPath(); ctx.ellipse(1400, 1010, 330, 226, -0.15, 0, Math.PI * 2); ctx.stroke();
  for (let i = 0; i < 46; i++) {
    const a = rng() * Math.PI * 2, d = Math.sqrt(rng());
    const x = 1400 + Math.cos(a) * d * 300, y = 1010 + Math.sin(a) * d * 200;
    ctx.fillStyle = rng() < 0.3 ? '#ff9ec4' : '#2e7d5b';
    ctx.beginPath(); ctx.arc(x, y, 5 + rng() * 8, 0, Math.PI * 2); ctx.fill();
  }
  for (let i = 0; i < 14; i++) {
    const a = (i / 14) * Math.PI * 2;
    lantern(ctx, 1400 + Math.cos(a) * 345, 1010 + Math.sin(a) * 240, 8, LANTERN_COLORS[i % 6], rng);
  }

  // Road: shadow, kerbs, asphalt, edge lines, centre dashes.
  ctx.save();
  ctx.translate(7, 10);
  strokeRoad(ctx, track, ROAD_HALF * 2 + 34, 'rgba(0,0,0,0.4)');
  ctx.restore();
  strokeRoad(ctx, track, ROAD_HALF * 2 + 26, '#e8e2d4');
  strokeRoad(ctx, track, ROAD_HALF * 2 + 26, '#c73e54', [34, 34]);
  strokeRoad(ctx, track, ROAD_HALF * 2, '#333a4d');
  strokeRoad(ctx, track, ROAD_HALF * 2 - 26, '#3a4258');
  // Subtle asphalt noise along the road.
  for (let i = 0; i < track.count; i += 2) {
    const p = track.pts[i];
    const lat = (rng() - 0.5) * ROAD_HALF * 1.7;
    ctx.fillStyle = rng() < 0.5 ? 'rgba(255,255,255,0.045)' : 'rgba(0,0,0,0.1)';
    ctx.fillRect(p.x + p.nx * lat, p.y + p.ny * lat, 5, 5);
  }
  strokeRoad(ctx, track, ROAD_HALF * 2 - 8, 'rgba(0,0,0,0)', null);
  // Edge lines: offset paths.
  for (const side of [-1, 1]) {
    ctx.beginPath();
    for (let i = 0; i <= track.count; i++) {
      const p = track.pts[i % track.count];
      const x = p.x + p.nx * side * (ROAD_HALF - 7), y = p.y + p.ny * side * (ROAD_HALF - 7);
      i === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
    }
    ctx.closePath();
    ctx.strokeStyle = 'rgba(240,240,230,0.75)';
    ctx.lineWidth = 4;
    ctx.stroke();
  }
  strokeRoad(ctx, track, 5, 'rgba(255,217,78,0.55)', [30, 36]);

  // Start/finish chequer band + gantry posts.
  const s = track.at(track.startIdx);
  ctx.save();
  ctx.translate(s.x, s.y); ctx.rotate(s.ang);
  const cell = 14;
  for (let r = 0; r < 2; r++) {
    for (let i = 0; i < Math.floor((ROAD_HALF * 2) / cell); i++) {
      ctx.fillStyle = (i + r) % 2 ? '#14161f' : '#f2efe6';
      ctx.fillRect(r * cell - cell, -ROAD_HALF + i * cell, cell, cell);
    }
  }
  ctx.restore();
  for (const side of [-1, 1]) {
    const px = s.x + s.nx * side * (ROAD_HALF + 26), py = s.y + s.ny * side * (ROAD_HALF + 26);
    ctx.fillStyle = '#4a2f3f';
    ctx.fillRect(px - 6, py - 6, 12, 12);
    lantern(ctx, px, py - 16, 13, side < 0 ? '#ff5a4e' : '#ffb340', rng);
  }

  // Lantern poles hugging the kerbs, alternating sides.
  for (let i = 0; i < track.count; i += 26) {
    const p = track.pts[i];
    const side = (i / 26) % 2 === 0 ? 1 : -1;
    const x = p.x + p.nx * side * (ROAD_HALF + 30);
    const y = p.y + p.ny * side * (ROAD_HALF + 30);
    ctx.strokeStyle = '#241a2e';
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.moveTo(x, y + 12); ctx.lineTo(x, y - 8); ctx.stroke();
    lantern(ctx, x, y - 16, 9, LANTERN_COLORS[(i / 26) % 6 | 0], rng);
  }

  // Stalls and trees scattered away from the road.
  let placedStalls = 0, placedTrees = 0, guard = 0;
  while ((placedStalls < 34 || placedTrees < 120) && guard++ < 4000) {
    const x = 70 + rng() * (WORLD_W - 140), y = 70 + rng() * (WORLD_H - 140);
    const near = track.nearestAny(x, y);
    if (near.dist < ROAD_HALF + 78) continue;
    if (Math.hypot(x - 1400, (y - 1010) * 1.4) < 400) continue;
    if (placedStalls < 34 && rng() < 0.3) { stall(ctx, x, y, rng() * Math.PI * 2, rng); placedStalls++; }
    else if (placedTrees < 120) { tree(ctx, x, y, 22 + rng() * 30, rng); placedTrees++; }
  }
  return c;
}
