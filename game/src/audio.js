// All sound is synthesized live with WebAudio: no audio files anywhere.
// A tiny pentatonic pluck loop plays under the race, plus engine hum,
// skid noise and one-shot effects for pickups, boosts and hits.

let ctx = null;
let master = null;
let engineOsc = null;
let engineGain = null;
let skidSrc = null;
let skidGain = null;
let musicTimer = 0;
let musicStep = 0;
let muted = false;

const SCALE = [261.63, 293.66, 329.63, 392.0, 440.0, 523.25, 587.33, 659.25];
const MELODY = [4, -1, 5, 4, 2, -1, 3, 2, 1, -1, 2, 3, 4, -1, -1, -1,
                4, -1, 5, 7, 5, 4, 3, 2, 3, -1, 2, 1, 0, -1, -1, -1];
const BASS = [130.81, 0, 0, 196.0, 0, 0, 174.61, 0, 146.83, 0, 0, 196.0, 130.81, 0, 98.0, 0];

export function initAudio() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.5;
  master.connect(ctx.destination);

  // Engine: a sawtooth through a low-pass, pitch follows speed.
  engineOsc = ctx.createOscillator();
  engineOsc.type = 'sawtooth';
  engineOsc.frequency.value = 60;
  const lp = ctx.createBiquadFilter();
  lp.type = 'lowpass'; lp.frequency.value = 700;
  engineGain = ctx.createGain(); engineGain.gain.value = 0;
  engineOsc.connect(lp).connect(engineGain).connect(master);
  engineOsc.start();

  // Skid: looped filtered noise, gain follows drifting.
  const len = ctx.sampleRate;
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
  skidSrc = ctx.createBufferSource();
  skidSrc.buffer = buf; skidSrc.loop = true;
  const bp = ctx.createBiquadFilter();
  bp.type = 'bandpass'; bp.frequency.value = 900; bp.Q.value = 1.2;
  skidGain = ctx.createGain(); skidGain.gain.value = 0;
  skidSrc.connect(bp).connect(skidGain).connect(master);
  skidSrc.start();
}

export function toggleMute() {
  muted = !muted;
  if (master) master.gain.value = muted ? 0 : 0.5;
  return muted;
}
export function isMuted() { return muted; }

function tone(freq, dur, type = 'sine', vol = 0.2, slideTo = null, delay = 0) {
  if (!ctx) return;
  const t0 = ctx.currentTime + delay;
  const o = ctx.createOscillator();
  const g = ctx.createGain();
  o.type = type;
  o.frequency.setValueAtTime(freq, t0);
  if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
  g.gain.setValueAtTime(vol, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  o.connect(g).connect(master);
  o.start(t0); o.stop(t0 + dur + 0.02);
}

export function sfx(name) {
  if (!ctx) return;
  switch (name) {
    case 'count': tone(440, 0.16, 'square', 0.12); break;
    case 'go': tone(880, 0.45, 'square', 0.16); tone(1320, 0.45, 'sine', 0.1); break;
    case 'pickup': [660, 880, 1100].forEach((f, i) => tone(f, 0.12, 'triangle', 0.16, null, i * 0.06)); break;
    case 'roulette': tone(1200, 0.05, 'square', 0.05); break;
    case 'boost': tone(220, 0.5, 'sawtooth', 0.12, 990); break;
    case 'shield': tone(520, 0.3, 'sine', 0.16, 780); break;
    case 'slick': tone(700, 0.25, 'sine', 0.14, 240); break;
    case 'launch': tone(300, 0.35, 'triangle', 0.16, 900); break;
    case 'hit': tone(160, 0.3, 'square', 0.18, 60); break;
    case 'spin': tone(900, 0.5, 'sine', 0.14, 200); break;
    case 'bump': tone(110, 0.12, 'square', 0.12, 70); break;
    case 'lap': [784, 988].forEach((f, i) => tone(f, 0.16, 'triangle', 0.16, null, i * 0.1)); break;
    case 'finalLap': [784, 988, 1175, 1568].forEach((f, i) => tone(f, 0.18, 'triangle', 0.16, null, i * 0.09)); break;
    case 'finish': [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, 0.32, 'triangle', 0.18, null, i * 0.14)); break;
    case 'click': tone(700, 0.06, 'triangle', 0.1); break;
  }
}

// Called every frame while racing: engine pitch, skid hiss, music steps.
export function updateAudio(dt, speedRatio, drifting, racing) {
  if (!ctx) return;
  const target = racing ? 55 + speedRatio * 165 : 0;
  engineOsc.frequency.setTargetAtTime(Math.max(40, target), ctx.currentTime, 0.05);
  engineGain.gain.setTargetAtTime(racing ? 0.035 + speedRatio * 0.03 : 0, ctx.currentTime, 0.1);
  skidGain.gain.setTargetAtTime(drifting ? 0.05 : 0, ctx.currentTime, 0.05);
  if (!racing) return;
  musicTimer -= dt;
  if (musicTimer <= 0) {
    musicTimer = 0.21;
    const note = MELODY[musicStep % MELODY.length];
    if (note >= 0) tone(SCALE[note], 0.34, 'triangle', 0.055);
    const bass = BASS[Math.floor(musicStep / 2) % BASS.length];
    if (musicStep % 2 === 0 && bass) tone(bass, 0.4, 'sine', 0.07);
    musicStep++;
  }
}
