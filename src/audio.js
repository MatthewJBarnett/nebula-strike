// audio.js — Nebula Strike: fully synthesized WebAudio sound module.
//
// Nothing is loaded from disk: every sound is built on the fly from oscillators, a pair of
// pre-generated noise buffers (white + pink), biquad filters and gain envelopes.
//
// Signal chain:   SFX voice gain → (StereoPanner) → DynamicsCompressor → master gain → destination
//                 music bus (≈0.16) ────────────────────────────────────────┘
//                 (music joins at the master gain, AFTER the compressor, so the synthwave score
//                  is controlled by setMasterVolume but can never duck the SFX)
// The AudioContext is created lazily inside resume() (first user gesture). Every public method
// is safe to call before that — they simply return.
import * as THREE from 'three';

const MAX_VOICES = 24;          // simultaneous one-shot voices before we start dropping/evicting
const VOICE_KEEP_VOLUME = 0.3;  // when full: new sounds quieter than this are dropped, louder ones evict the oldest
const PAN_WIDTH = 0.75;         // max |pan| so hard-side sounds still bleed into the other ear

// Module-level scratch vectors (no per-call allocations).
const _camPos = new THREE.Vector3();
const _right = new THREE.Vector3();
const _rel = new THREE.Vector3();

// ------------------------------------------------------------------------------------------
// Music (V3): procedural synthwave score. 108 BPM, 16th grid, A minor.
// Two alternating 8-bar sections (calm / driving), 4 chords × 2 bars each.
// ------------------------------------------------------------------------------------------
const MUSIC_LEVEL = 0.16;          // music bus level into the master chain
const MUSIC_BPM = 108;
const MSTEP = 60 / MUSIC_BPM / 4;  // one 16th note ≈ 0.1389 s
const MUSIC_LOOKAHEAD = 0.25;      // top up the sequencer while nextNoteTime < currentTime + this

const mf = (m) => 440 * Math.pow(2, (m - 69) / 12);   // midi note number → Hz

// Chords: `bass` root (midi), `pad` voicing (4 tones), `arp` chord tones (the contour spreads
// them over 2 octaves). Bass patterns: 16 written-out eighths per 2-bar chord, values are
// semitone offsets from the bass root, -1 = rest. Every pattern ends on a pickup note that
// walks into the next chord's root (fifths in A, scalar approaches in B) so the loop breathes.
const MUSIC_SECTIONS = [
  { // Section A — calm: Am9 – Fmaj7 – Cmaj7 – G6. Airy: heartbeat bass, arp thinned to 8ths.
    arpEighths: true,
    chords: [
      { bass: 33, pad: [60, 64, 67, 71], arp: [57, 60, 64, 67] },   // Am9 (C E G B over A)
      { bass: 29, pad: [53, 57, 60, 64], arp: [53, 57, 60, 64] },   // Fmaj7
      { bass: 36, pad: [55, 60, 64, 71], arp: [60, 64, 67, 71] },   // Cmaj7
      { bass: 31, pad: [55, 59, 62, 64], arp: [55, 59, 62, 64] },   // G6
    ],
    bass: [
      [0, -1, 0, -1, 12, -1, 0, -1, 0, -1, 0, -1, 12, -1, 7, -1],   // fifth (E) leads → F
      [0, -1, 0, -1, 12, -1, 0, -1, 0, -1, 0, -1, 12, -1, 7, -1],   // fifth (C) leads → C
      [0, -1, 0, -1, 12, -1, 0, -1, 0, -1, 0, -1, 12, -1, 7, -1],   // fifth (G) leads → G
      [0, -1, 0, -1, 12, -1, 0, -1, 0, -1, 0, -1, 12, -1, 2, -1],   // G walks up to A → Am
    ],
  },
  { // Section B — driving: Am – G – F – Em. Relentless octave-pump bass, arp on full 16ths.
    arpEighths: false,
    chords: [
      { bass: 33, pad: [57, 60, 64, 69], arp: [57, 60, 64, 69] },   // Am
      { bass: 31, pad: [55, 59, 62, 67], arp: [55, 59, 62, 67] },   // G
      { bass: 29, pad: [53, 57, 60, 65], arp: [53, 57, 60, 65] },   // F
      { bass: 28, pad: [52, 55, 59, 64], arp: [52, 55, 59, 64] },   // Em
    ],
    bass: [
      [0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 10, 10],    // G-G pickup → G
      [0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 10, 10],    // F-F pickup → F
      [0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 11, 11],    // E-E pickup → Em
      [0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 12, 0, 3, 5, 8],       // E–G–A–C climb → Am
    ],
  },
];

// Arp contours, one per chord slot (16 sixteenths, reused for both bars of the chord).
// Values index the 4 arp tones spread over 2 octaves (0..7); -1 = rest.
const ARP_CONTOUR = [
  [0, 1, 2, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 5, 6, 7],   // rise, roll back, climb out
  [7, 5, 4, 3, 4, 3, 2, 1, 0, 1, 2, 3, 4, 3, 2, 1],   // answer from the top
  [0, 2, 1, 3, 2, 4, 3, 5, 4, 6, 5, 7, 6, 7, 4, 2],   // climbing thirds
  [7, 6, 5, 4, 3, 4, 5, 6, 7, 6, 5, 4, 3, 2, 1, 0],   // cascade home
];

// Hat accent pattern: velocity per 16th (offbeat 8ths accented, lift into the bar turn).
const HAT_VEL = [0.55, 0.18, 0.9, 0.2, 0.6, 0.18, 0.95, 0.25, 0.55, 0.18, 0.9, 0.2, 0.6, 0.3, 1.0, 0.4];

// Two composed 2-bar lead phrases (A-minor pentatonic: A C D E G), alternating call/answer.
// Entries: [16th step within the 2 bars (0..31), midi note, length in 16ths].
const LEAD_PHRASES = [
  [[0, 69, 2], [2, 72, 2], [4, 74, 4], [10, 76, 3], [14, 74, 2], [16, 72, 4], [22, 69, 2], [24, 67, 6]],
  [[0, 76, 2], [2, 79, 2], [4, 81, 4], [10, 79, 2], [12, 76, 4], [18, 74, 2], [20, 72, 3], [24, 69, 6]],
];

export function createAudio(ctx) {
  const clamp = ctx.clamp;
  const damp = ctx.damp;

  let ac = null;          // AudioContext (lazy)
  let comp = null;        // master DynamicsCompressor
  let master = null;      // master GainNode
  let whiteBuf = null;    // 2 s white noise
  let pinkBuf = null;     // 2 s pink noise
  let masterVolume = 0.8;

  // One-shot voices currently sounding: { out: GainNode, tail: AudioNode, endAt: number, dying: bool }
  const voices = [];
  let chargeVoice = null; // the single live railCharge voice (a new charge / rail / switch fades it)

  // Jetpack loop state.
  let jet = null;         // node bundle, created on first use
  let jetTarget = 0;      // requested intensity (0..1)
  let jetLevel = 0;       // damped intensity actually applied
  let jetSettled = true;  // true when the loop is fully silent and parameters need no updates

  // Music state (V3 synthwave engine — replaces the old ambient drone; tables above).
  let mus = null;            // persistent music nodes (bus, gates, filters, delay) — built once
  let musicOn = false;       // requested by setAmbient(on)
  let musicHidden = false;   // tab hidden → fast fade out, restored when visible again
  let musGainApplied = -1;   // last bus-gain target pushed (ramps only re-scheduled on change)
  let musicStopAt = 0;       // after setAmbient(false): keep sequencing until the fade completes
  let musStep = 0;           // global 16th-note counter (bar/section/chord derive from it)
  let nextNoteTime = 0;      // absolute context time of the next unscheduled 16th
  let intensity = 0.15;      // smoothed game intensity 0..1, rate-limited ~0.3/s
  let deadCalm = false;      // playerDied → intensity floor 0.2 until the next gameStart
  const musApplied = { arp: -1, hat: -1, snr: -1, kick: -1, lead: -1, padF: -1 };  // last ramp targets

  const running = () => ac !== null && ac.state === 'running';

  // ------------------------------------------------------------------------------------------
  // Context / master chain
  // ------------------------------------------------------------------------------------------
  function makeNoiseBuffers() {
    const sr = ac.sampleRate;
    const n = Math.floor(sr * 2);
    whiteBuf = ac.createBuffer(1, n, sr);
    pinkBuf = ac.createBuffer(1, n, sr);
    const w = whiteBuf.getChannelData(0);
    const p = pinkBuf.getChannelData(0);
    // Paul Kellet's pink-noise filter (refined).
    let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
    for (let i = 0; i < n; i++) {
      const x = Math.random() * 2 - 1;
      w[i] = x;
      b0 = 0.99886 * b0 + x * 0.0555179;
      b1 = 0.99332 * b1 + x * 0.0750759;
      b2 = 0.96900 * b2 + x * 0.1538520;
      b3 = 0.86650 * b3 + x * 0.3104856;
      b4 = 0.55000 * b4 + x * 0.5329522;
      b5 = -0.7616 * b5 - x * 0.0168980;
      p[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + x * 0.5362) * 0.11;
      b6 = x * 0.115926;
    }
  }

  function buildMaster() {
    comp = ac.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.knee.value = 10;
    comp.ratio.value = 4;
    comp.attack.value = 0.003;
    comp.release.value = 0.25;
    master = ac.createGain();
    master.gain.value = masterVolume;
    comp.connect(master);
    master.connect(ac.destination);
    makeNoiseBuffers();
  }

  function resume() {
    try {
      if (!ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ac = new AC({ latencyHint: 'interactive' });
        buildMaster();
      }
      if (ac.state !== 'running') {
        const p = ac.resume();
        if (p && p.catch) p.catch(() => {});
      }
    } catch (e) {
      console.warn('[audio] resume failed', e);
    }
  }

  // ------------------------------------------------------------------------------------------
  // Synthesis helpers (all schedule against absolute context time `t`)
  // ------------------------------------------------------------------------------------------

  // Attack → (hold) → exponential release on an AudioParam. Returns total length in seconds.
  function envelope(param, t, peak, a, hold, r) {
    const p = Math.max(peak, 0.0002);
    param.setValueAtTime(0.0001, t);
    param.linearRampToValueAtTime(p, t + a);
    if (hold > 0) param.setValueAtTime(p, t + a + hold);
    param.exponentialRampToValueAtTime(0.0001, t + a + hold + r);
    return a + hold + r;
  }

  // Oscillator voice.
  // o: { type, f, fEnd, slide, lin, detune, g, a, hold, r, lp, lpEnd, lpSlide, q }
  function tone(out, t, o) {
    const osc = ac.createOscillator();
    osc.type = o.type || 'sine';
    osc.frequency.setValueAtTime(Math.max(1, o.f), t);
    if (o.fEnd != null) {
      const fe = Math.max(1, o.fEnd);
      const slide = o.slide ?? 0.1;
      if (o.lin) osc.frequency.linearRampToValueAtTime(fe, t + slide);
      else osc.frequency.exponentialRampToValueAtTime(fe, t + slide);
    }
    if (o.detune) osc.detune.value = o.detune;
    const g = ac.createGain();
    const dur = envelope(g.gain, t, o.g ?? 0.3, o.a ?? 0.004, o.hold ?? 0, o.r ?? 0.15);
    let node = osc;
    if (o.lp) {
      const f = ac.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.setValueAtTime(Math.max(10, o.lp), t);
      if (o.lpEnd != null) f.frequency.exponentialRampToValueAtTime(Math.max(10, o.lpEnd), t + (o.lpSlide ?? dur));
      f.Q.value = o.q ?? 0.7;
      node.connect(f);
      node = f;
    }
    node.connect(g);
    g.connect(out);
    osc.start(t);
    osc.stop(t + dur + 0.03);
    return { osc, g, dur };
  }

  // Filtered noise voice.
  // o: { pink, type ('lowpass'|'bandpass'|'highpass'), f, fEnd, slide, q, g, a, hold, r }
  function noise(out, t, o) {
    const src = ac.createBufferSource();
    src.buffer = o.pink ? pinkBuf : whiteBuf;
    src.loop = true;
    const g = ac.createGain();
    const dur = envelope(g.gain, t, o.g ?? 0.3, o.a ?? 0.002, o.hold ?? 0, o.r ?? 0.15);
    let node = src;
    if (o.type) {
      const f = ac.createBiquadFilter();
      f.type = o.type;
      f.frequency.setValueAtTime(Math.max(10, o.f ?? 1000), t);
      if (o.fEnd != null) f.frequency.exponentialRampToValueAtTime(Math.max(10, o.fEnd), t + (o.slide ?? dur));
      f.Q.value = o.q ?? 0.8;
      node.connect(f);
      node = f;
    }
    node.connect(g);
    g.connect(out);
    src.start(t, Math.random() * 1.5);   // random offset so repeated sounds don't phase identically
    src.stop(t + dur + 0.03);
    return { src, g, dur };
  }

  // Low-frequency oscillator driving an AudioParam (vibrato / wobble).
  function lfo(param, t, rate, depth, dur, type = 'sine') {
    const l = ac.createOscillator();
    l.type = type;
    l.frequency.value = rate;
    const lg = ac.createGain();
    lg.gain.value = depth;
    l.connect(lg);
    lg.connect(param);
    l.start(t);
    l.stop(t + dur + 0.05);
    return l;
  }

  // ------------------------------------------------------------------------------------------
  // Sound bank. Each entry: level (base gain), jitter (random pitch ± fraction),
  // build(t, out, p) → duration in seconds. `p` is the final pitch multiplier.
  // ------------------------------------------------------------------------------------------
  const BANK = {
    // --- player weapons -------------------------------------------------------------------
    blaster: { level: 0.5, jitter: 0.08, build(t, out, p) {
      tone(out, t, { type: 'square', f: 1500 * p, fEnd: 320 * p, slide: 0.1, g: 0.25, r: 0.13, lp: 3500, lpEnd: 600 });
      tone(out, t, { type: 'sine', f: 2400 * p, fEnd: 500 * p, slide: 0.08, g: 0.3, r: 0.1 });
      noise(out, t, { type: 'highpass', f: 3000, g: 0.2, r: 0.03 });
      return 0.16;
    } },
    scatter: { level: 0.9, jitter: 0.06, build(t, out, p) {
      noise(out, t, { type: 'lowpass', f: 3200 * p, fEnd: 250, slide: 0.3, q: 1.2, g: 0.9, r: 0.32 });
      noise(out, t, { type: 'highpass', f: 2500, g: 0.6, r: 0.04 });                                  // crack
      tone(out, t, { type: 'sine', f: 170 * p, fEnd: 42, slide: 0.2, g: 0.9, r: 0.3 });               // thump
      tone(out, t + 0.005, { type: 'triangle', f: 90 * p, fEnd: 50, slide: 0.2, g: 0.4, r: 0.25 });
      return 0.38;
    } },
    plasma: { level: 0.7, jitter: 0.05, build(t, out, p) {
      const a = tone(out, t, { type: 'sawtooth', f: 95 * p, fEnd: 55 * p, slide: 0.4, g: 0.5, a: 0.01, hold: 0.15, r: 0.3, lp: 900, lpEnd: 200 });
      lfo(a.osc.frequency, t, 16, 28, a.dur);
      const b = tone(out, t, { type: 'square', f: 190 * p, fEnd: 110 * p, slide: 0.35, g: 0.18, a: 0.01, hold: 0.1, r: 0.3, lp: 700 });
      lfo(b.osc.frequency, t, 16, 40, b.dur);
      noise(out, t, { type: 'bandpass', f: 300, fEnd: 1400 * p, slide: 0.3, q: 2, g: 0.35, a: 0.02, hold: 0.08, r: 0.3 });
      return 0.5;
    } },
    railCharge: { level: 0.45, jitter: 0.02, build(t, out, p) {
      const D = 0.6;
      tone(out, t, { type: 'sawtooth', f: 180 * p, fEnd: 2200 * p, slide: D, g: 0.35, a: 0.15, hold: D - 0.15, r: 0.08, lp: 600, lpEnd: 5000, lpSlide: D, q: 3 });
      tone(out, t, { type: 'sine', f: 360 * p, fEnd: 4400 * p, slide: D, g: 0.2, a: 0.25, hold: D - 0.25, r: 0.08 });
      const v = tone(out, t, { type: 'triangle', f: 90 * p, fEnd: 1100 * p, slide: D, g: 0.2, a: 0.1, hold: D - 0.1, r: 0.08 });
      lfo(v.osc.frequency, t, 30, 15, v.dur);
      noise(out, t, { type: 'bandpass', f: 800, fEnd: 6000, slide: D, q: 6, g: 0.25, a: 0.3, hold: D - 0.3, r: 0.08 });
      return D + 0.1;
    } },
    rail: { level: 1.0, jitter: 0.04, build(t, out, p) {
      noise(out, t, { type: 'highpass', f: 1800, g: 0.9, r: 0.07 });                                                // crack
      noise(out, t, { type: 'bandpass', f: 7000, fEnd: 1200, slide: 0.5, q: 3, g: 0.5, a: 0.005, r: 0.55 });        // shimmer tail
      tone(out, t, { type: 'sine', f: 90 * p, fEnd: 28, slide: 0.25, g: 0.8, r: 0.35 });                           // thump
      const partials = [2100, 3150, 4700];
      for (let i = 0; i < 3; i++) {
        const f = partials[i] * p;
        const v = tone(out, t + 0.01 * i, { type: 'sine', f, fEnd: f * 0.9, slide: 0.6, g: 0.16, a: 0.01, r: 0.6 });
        lfo(v.osc.frequency, t, 7 + i * 3, f * 0.01, v.dur);
      }
      return 0.75;
    } },
    emptyClick: { level: 0.5, jitter: 0.1, build(t, out, p) {
      noise(out, t, { type: 'highpass', f: 2500, g: 0.5, r: 0.025 });
      tone(out, t, { type: 'square', f: 1100 * p, fEnd: 700 * p, slide: 0.03, g: 0.15, r: 0.035, lp: 2500 });
      return 0.06;
    } },
    switch: { level: 0.45, jitter: 0.06, build(t, out, p) {
      noise(out, t, { type: 'bandpass', f: 1800, q: 1.5, g: 0.5, r: 0.05 });
      tone(out, t, { type: 'square', f: 380 * p, fEnd: 200 * p, slide: 0.05, g: 0.15, r: 0.06, lp: 1500 });
      noise(out, t + 0.09, { type: 'bandpass', f: 2600, q: 1.5, g: 0.4, r: 0.04 });
      tone(out, t + 0.09, { type: 'square', f: 520 * p, fEnd: 300 * p, slide: 0.04, g: 0.12, r: 0.05, lp: 1800 });
      return 0.18;
    } },

    // --- explosions / impacts -------------------------------------------------------------
    explosion: { level: 0.9, jitter: 0.08, build(t, out, p) {
      noise(out, t, { type: 'highpass', f: 1500, g: 0.5, r: 0.05 });
      noise(out, t, { type: 'lowpass', f: 2200 * p, fEnd: 90, slide: 0.7, q: 1.0, g: 1.0, a: 0.005, hold: 0.05, r: 0.7 });
      noise(out, t, { pink: true, type: 'lowpass', f: 400, g: 0.6, a: 0.01, hold: 0.1, r: 0.8 });
      tone(out, t, { type: 'sine', f: 140 * p, fEnd: 28, slide: 0.45, g: 0.9, a: 0.005, r: 0.55 });
      return 0.85;
    } },
    explosionBig: { level: 1.0, jitter: 0.05, build(t, out, p) {
      noise(out, t, { type: 'highpass', f: 1200, g: 0.6, r: 0.08 });
      noise(out, t, { type: 'lowpass', f: 2600 * p, fEnd: 60, slide: 1.3, q: 1.1, g: 1.0, a: 0.01, hold: 0.12, r: 1.3 });
      noise(out, t + 0.03, { pink: true, type: 'lowpass', f: 250, g: 0.9, a: 0.05, hold: 0.3, r: 1.3 });
      tone(out, t, { type: 'sine', f: 110 * p, fEnd: 22, slide: 0.7, g: 1.0, a: 0.005, hold: 0.1, r: 0.9 });
      tone(out, t + 0.05, { type: 'triangle', f: 60 * p, fEnd: 20, slide: 1.0, g: 0.6, a: 0.05, hold: 0.2, r: 1.0 });
      return 1.6;
    } },
    hitEnemy: { level: 0.45, jitter: 0.12, build(t, out, p) {
      tone(out, t, { type: 'square', f: 2600 * p, fEnd: 1300 * p, slide: 0.04, g: 0.25, r: 0.05, lp: 4000 });
      noise(out, t, { type: 'bandpass', f: 4200, q: 2, g: 0.3, r: 0.03 });
      return 0.07;
    } },
    kill: { level: 0.6, jitter: 0.02, build(t, out, p) {
      const notes = [880, 1320, 1760];
      for (let i = 0; i < 3; i++) {
        tone(out, t + i * 0.06, { type: 'sine', f: notes[i] * p, g: 0.28, a: 0.004, r: 0.4 });
        tone(out, t + i * 0.06, { type: 'triangle', f: notes[i] * p * 2, g: 0.06, a: 0.004, r: 0.25 });
      }
      noise(out, t, { type: 'bandpass', f: 5000, q: 3, g: 0.15, r: 0.06 });
      return 0.6;
    } },

    // --- player state ---------------------------------------------------------------------
    hurt: { level: 0.8, jitter: 0.08, build(t, out, p) {
      tone(out, t, { type: 'sawtooth', f: 190 * p, fEnd: 70 * p, slide: 0.18, g: 0.5, a: 0.005, r: 0.22, lp: 700, lpEnd: 200 });
      tone(out, t, { type: 'sine', f: 120 * p, fEnd: 45, slide: 0.15, g: 0.6, r: 0.2 });
      noise(out, t, { type: 'lowpass', f: 900, g: 0.5, r: 0.14 });
      return 0.26;
    } },
    die: { level: 1.0, jitter: 0.03, build(t, out, p) {
      tone(out, t, { type: 'sawtooth', f: 420 * p, fEnd: 35, slide: 1.3, g: 0.45, a: 0.02, hold: 0.2, r: 1.2, lp: 1800, lpEnd: 120, lpSlide: 1.3 });
      tone(out, t, { type: 'square', f: 210 * p, fEnd: 18, slide: 1.3, g: 0.25, a: 0.02, hold: 0.2, r: 1.2, lp: 900, lpEnd: 100, lpSlide: 1.3 });
      noise(out, t, { pink: true, type: 'lowpass', f: 600, fEnd: 80, slide: 1.4, g: 0.6, a: 0.05, hold: 0.3, r: 1.1 });
      tone(out, t, { type: 'sine', f: 70 * p, fEnd: 20, slide: 0.8, g: 0.7, a: 0.01, hold: 0.2, r: 0.8 });
      return 1.6;
    } },
    jump: { level: 0.35, jitter: 0.08, build(t, out, p) {
      noise(out, t, { type: 'bandpass', f: 500, fEnd: 1600 * p, slide: 0.15, q: 1.5, g: 0.35, a: 0.02, r: 0.15 });
      tone(out, t, { type: 'sine', f: 280 * p, fEnd: 520 * p, slide: 0.12, g: 0.15, a: 0.01, r: 0.12 });
      return 0.2;
    } },
    land: { level: 0.5, jitter: 0.08, build(t, out, p) {
      tone(out, t, { type: 'sine', f: 120 * p, fEnd: 45, slide: 0.12, g: 0.6, r: 0.16 });
      noise(out, t, { type: 'lowpass', f: 600, g: 0.4, r: 0.1 });
      noise(out, t, { type: 'highpass', f: 2000, g: 0.12, r: 0.02 });
      return 0.2;
    } },
    jumpPad: { level: 0.6, jitter: 0.04, build(t, out, p) {
      tone(out, t, { type: 'sine', f: 220 * p, fEnd: 1000 * p, slide: 0.25, g: 0.35, a: 0.01, hold: 0.05, r: 0.25 });
      tone(out, t, { type: 'triangle', f: 110 * p, fEnd: 500 * p, slide: 0.25, g: 0.2, a: 0.01, hold: 0.05, r: 0.25 });
      noise(out, t, { type: 'bandpass', f: 400, fEnd: 2500, slide: 0.3, q: 2, g: 0.3, a: 0.03, r: 0.3 });
      return 0.4;
    } },
    dash: { level: 0.6, jitter: 0.07, build(t, out, p) {
      // V13 §8 jetpack-thrust burst: ~0.3 s of the jet-loop character compressed into a punch.
      // Pink-noise blast through a downward lowpass sweep (2.2k→500 Hz — the exhaust roar
      // choking off) over a low sine/saw rumble thump. Rocket burst, not moving air.
      noise(out, t, { pink: true, type: 'lowpass', f: 2200 * p, fEnd: 500, slide: 0.26, q: 1.1, g: 0.7, a: 0.006, hold: 0.05, r: 0.2 });
      noise(out, t, { pink: true, type: 'lowpass', f: 800 * p, fEnd: 250, slide: 0.24, g: 0.35, a: 0.006, hold: 0.03, r: 0.18 }); // exhaust body
      tone(out, t, { type: 'sine', f: 95 * p, fEnd: 38, slide: 0.14, g: 0.5, a: 0.004, r: 0.18 });   // rumble thump
      tone(out, t, { type: 'sawtooth', f: 70 * p, fEnd: 30, slide: 0.2, g: 0.3, a: 0.004, hold: 0.04, r: 0.18, lp: 350, lpEnd: 150, lpSlide: 0.2 }); // saw growl
      return 0.3;
    } },
    shieldLow: { level: 0.45, jitter: 0.0, build(t, out, p) {
      for (let i = 0; i < 2; i++) {
        const tt = t + i * 0.19;
        tone(out, tt, { type: 'square', f: 660 * p, g: 0.18, a: 0.005, hold: 0.09, r: 0.04, lp: 1800 });
        tone(out, tt, { type: 'sine', f: 1320 * p, g: 0.08, a: 0.005, hold: 0.09, r: 0.04 });
      }
      return 0.4;
    } },

    // --- Aegis shield (V4) ----------------------------------------------------------------
    shieldHit: { level: 0.35, jitter: 0.12, build(t, out, p) {
      // Short glassy tick: FM-flavoured high sine ping (fast vibrato at audio-adjacent rate
      // adds the glassy sheen) + inharmonic upper partial, very fast decay. Quieter than hitEnemy.
      const v = tone(out, t, { type: 'sine', f: 3100 * p, fEnd: 2500 * p, slide: 0.05, g: 0.28, a: 0.002, r: 0.06 });
      lfo(v.osc.frequency, t, 190, 260 * p, v.dur);                                           // fast FM shimmer
      tone(out, t, { type: 'sine', f: 5230 * p, fEnd: 4700 * p, slide: 0.04, g: 0.1, a: 0.002, r: 0.045 });
      noise(out, t, { type: 'highpass', f: 6500, g: 0.1, r: 0.02 });
      return 0.08;
    } },
    shieldBreak: { level: 0.8, jitter: 0.05, build(t, out, p) {
      // Glass-shatter burst: bright bandpassed noise splash + ringing glass partials falling
      // apart, over a prominent descending sweep that says "the shield is GONE".
      noise(out, t, { type: 'highpass', f: 4500, g: 0.6, r: 0.05 });                          // initial crack
      noise(out, t, { type: 'bandpass', f: 5200 * p, fEnd: 1600, slide: 0.4, q: 1.6, g: 0.55, a: 0.003, hold: 0.04, r: 0.4 });
      const shards = [3800, 5400, 6900];                                                      // glass ring-out
      for (let i = 0; i < 3; i++) {
        const f = shards[i] * p;
        const v = tone(out, t + 0.015 + i * 0.02, { type: 'sine', f, fEnd: f * 0.85, slide: 0.35, g: 0.12, a: 0.003, r: 0.3 });
        lfo(v.osc.frequency, t, 9 + i * 4, f * 0.012, v.dur);
      }
      tone(out, t, { type: 'sawtooth', f: 900 * p, fEnd: 120 * p, slide: 0.45, g: 0.3, a: 0.005, r: 0.4, lp: 2600, lpEnd: 400, lpSlide: 0.45 });
      tone(out, t + 0.02, { type: 'sine', f: 220 * p, fEnd: 55, slide: 0.3, g: 0.4, r: 0.3 }); // body thump
      return 0.55;
    } },
    shieldCharge: { level: 0.35, jitter: 0.03, build(t, out, p) {
      // Soft rising hum ~0.5 s: darkened saw + sine pair sweeping gently up as the recharge kicks in.
      const D = 0.5;
      tone(out, t, { type: 'sawtooth', f: 210 * p, fEnd: 520 * p, slide: D, g: 0.2, a: 0.12, hold: D - 0.12, r: 0.14, lp: 700, lpEnd: 1600, lpSlide: D, q: 1.2 });
      tone(out, t, { type: 'sine', f: 420 * p, fEnd: 1040 * p, slide: D, g: 0.14, a: 0.15, hold: D - 0.15, r: 0.14 });
      noise(out, t, { type: 'bandpass', f: 900, fEnd: 2600, slide: D, q: 5, g: 0.08, a: 0.18, hold: D - 0.18, r: 0.14 });
      return D + 0.16;
    } },

    // --- pickups --------------------------------------------------------------------------
    pickupHealth: { level: 0.5, jitter: 0.03, build(t, out, p) {
      tone(out, t, { type: 'triangle', f: 660 * p, g: 0.3, a: 0.01, hold: 0.05, r: 0.15 });
      tone(out, t + 0.11, { type: 'triangle', f: 990 * p, g: 0.3, a: 0.01, hold: 0.06, r: 0.3 });
      tone(out, t + 0.11, { type: 'sine', f: 1980 * p, g: 0.08, a: 0.01, r: 0.3 });
      return 0.5;
    } },
    pickupFuel: { level: 0.5, jitter: 0.04, build(t, out, p) {
      const v = tone(out, t, { type: 'sine', f: 380 * p, fEnd: 1500 * p, slide: 0.22, g: 0.3, a: 0.01, hold: 0.1, r: 0.2 });
      lfo(v.osc.frequency, t, 24, 40, v.dur);
      noise(out, t, { type: 'bandpass', f: 600, fEnd: 3000, slide: 0.25, q: 4, g: 0.2, a: 0.02, hold: 0.1, r: 0.2 });
      return 0.45;
    } },
    pickupAmmo: { level: 0.5, jitter: 0.05, build(t, out, p) {
      for (let i = 0; i < 2; i++) {
        const tt = t + i * 0.08;
        tone(out, tt, { type: 'square', f: (520 + i * 260) * p, fEnd: (420 + i * 260) * p, slide: 0.05, g: 0.18, r: 0.07, lp: 2500 });
        noise(out, tt, { type: 'highpass', f: 3000, g: 0.3, r: 0.03 });
      }
      tone(out, t + 0.16, { type: 'triangle', f: 1240 * p, g: 0.15, a: 0.005, r: 0.2 });
      return 0.4;
    } },
    pickupScore: { level: 0.55, jitter: 0.02, build(t, out, p) {
      const notes = [523.25, 659.25, 783.99, 1046.5];   // C E G C arpeggio
      for (let i = 0; i < 4; i++) {
        const last = i === 3;
        const tt = t + i * 0.075;
        tone(out, tt, { type: 'triangle', f: notes[i] * p, g: 0.26, a: 0.005, hold: last ? 0.05 : 0, r: last ? 0.5 : 0.12 });
        tone(out, tt, { type: 'sine', f: notes[i] * p * 2, g: 0.07, a: 0.005, r: last ? 0.45 : 0.1 });
      }
      return 0.85;
    } },

    // --- economy (V2) ---------------------------------------------------------------------
    purchase: { level: 0.55, jitter: 0.01, build(t, out, p) {
      // Bright two-note confirm (E → B) with octave sparkle, then a coin shimmer.
      tone(out, t, { type: 'triangle', f: 659.25 * p, g: 0.26, a: 0.005, hold: 0.05, r: 0.14 });
      tone(out, t, { type: 'sine', f: 1318.5 * p, g: 0.08, a: 0.005, r: 0.12 });
      tone(out, t + 0.1, { type: 'triangle', f: 987.77 * p, g: 0.28, a: 0.005, hold: 0.07, r: 0.35 });
      tone(out, t + 0.1, { type: 'sine', f: 1975.5 * p, g: 0.09, a: 0.005, r: 0.3 });
      noise(out, t + 0.12, { type: 'bandpass', f: 6500, fEnd: 9000, slide: 0.25, q: 6, g: 0.14, a: 0.03, hold: 0.05, r: 0.3 });
      tone(out, t + 0.16, { type: 'sine', f: 2637 * p, g: 0.05, a: 0.005, r: 0.25 });
      return 0.6;
    } },
    denied: { level: 0.5, jitter: 0.02, build(t, out, p) {
      // Short low buzz: rough detuned square pair, darkened.
      tone(out, t, { type: 'square', f: 110 * p, g: 0.28, a: 0.004, hold: 0.1, r: 0.06, lp: 900 });
      tone(out, t, { type: 'square', f: 116 * p, g: 0.2, a: 0.004, hold: 0.1, r: 0.06, lp: 700 });
      tone(out, t, { type: 'sawtooth', f: 55 * p, g: 0.18, a: 0.004, hold: 0.1, r: 0.06, lp: 400 });
      return 0.2;
    } },

    // --- dropships (V2) -------------------------------------------------------------------
    dropship: { level: 0.6, jitter: 0.04, build(t, out, p) {
      // ~2 s descending engine rumble/whoosh: prominent but below the compressor ducking
      // threshold (gains in the fixed-jet-loop range, no hot transients).
      const D = 2.0;
      noise(out, t, { pink: true, type: 'lowpass', f: 900 * p, fEnd: 140, slide: D, q: 1.1, g: 0.45, a: 0.35, hold: D - 0.7, r: 0.6 });
      noise(out, t, { type: 'bandpass', f: 2400 * p, fEnd: 300, slide: D, q: 1.4, g: 0.16, a: 0.3, hold: D - 0.8, r: 0.5 });  // whoosh
      const v = tone(out, t, { type: 'sawtooth', f: 90 * p, fEnd: 42, slide: D, g: 0.2, a: 0.4, hold: D - 0.8, r: 0.6, lp: 420, lpEnd: 180, lpSlide: D });
      lfo(v.osc.frequency, t, 11, 4, v.dur);
      tone(out, t, { type: 'sine', f: 58 * p, fEnd: 30, slide: D, g: 0.22, a: 0.45, hold: D - 0.9, r: 0.7 });                // sub body
      return D + 0.5;
    } },
    dropshipOut: { level: 0.55, jitter: 0.04, build(t, out, p) {
      // Rising departure: same voicing as 'dropship' with the sweeps inverted.
      const D = 1.6;
      noise(out, t, { pink: true, type: 'lowpass', f: 160 * p, fEnd: 1100, slide: D, q: 1.1, g: 0.4, a: 0.25, hold: D - 0.7, r: 0.55 });
      noise(out, t + 0.1, { type: 'bandpass', f: 350 * p, fEnd: 2800, slide: D, q: 1.4, g: 0.15, a: 0.3, hold: D - 0.8, r: 0.5 });
      const v = tone(out, t, { type: 'sawtooth', f: 45 * p, fEnd: 110, slide: D, g: 0.18, a: 0.3, hold: D - 0.7, r: 0.55, lp: 200, lpEnd: 520, lpSlide: D });
      lfo(v.osc.frequency, t, 12, 4, v.dur);
      tone(out, t, { type: 'sine', f: 32 * p, fEnd: 62, slide: D, g: 0.2, a: 0.3, hold: D - 0.8, r: 0.6 });
      return D + 0.5;
    } },
    enemyJet: { level: 0.45, jitter: 0.1, build(t, out, p) {
      // 0.5 s jetpack thrust burst: pink-noise roar + small turbine hum (walker hop).
      noise(out, t, { pink: true, type: 'lowpass', f: 500 * p, fEnd: 1400 * p, slide: 0.18, q: 1.1, g: 0.4, a: 0.04, hold: 0.22, r: 0.22 });
      noise(out, t, { type: 'bandpass', f: 1600 * p, fEnd: 800, slide: 0.45, q: 1.5, g: 0.14, a: 0.05, hold: 0.15, r: 0.25 });
      const v = tone(out, t, { type: 'sawtooth', f: 70 * p, fEnd: 120 * p, slide: 0.15, g: 0.14, a: 0.04, hold: 0.2, r: 0.2, lp: 350 });
      lfo(v.osc.frequency, t, 25, 6, v.dur);
      return 0.55;
    } },

    // --- enemies --------------------------------------------------------------------------
    enemyShoot: { level: 0.5, jitter: 0.1, build(t, out, p) {
      tone(out, t, { type: 'sawtooth', f: 700 * p, fEnd: 180 * p, slide: 0.13, g: 0.3, r: 0.14, lp: 2500, lpEnd: 500 });
      noise(out, t, { type: 'bandpass', f: 1800, fEnd: 500, slide: 0.1, q: 2, g: 0.25, r: 0.1 });
      return 0.17;
    } },
    enemyShootHeavy: { level: 0.7, jitter: 0.06, build(t, out, p) {
      const v = tone(out, t, { type: 'square', f: 240 * p, fEnd: 80 * p, slide: 0.3, g: 0.4, a: 0.01, hold: 0.05, r: 0.3, lp: 1200, lpEnd: 250 });
      lfo(v.osc.frequency, t, 22, 20, v.dur);
      tone(out, t, { type: 'sine', f: 120 * p, fEnd: 40, slide: 0.25, g: 0.5, r: 0.3 });
      noise(out, t, { type: 'bandpass', f: 700, fEnd: 200, slide: 0.3, q: 1.5, g: 0.4, a: 0.01, r: 0.3 });
      return 0.4;
    } },
    seekerBeep: { level: 0.4, jitter: 0.02, build(t, out, p) {
      tone(out, t, { type: 'square', f: 1900 * p, g: 0.2, a: 0.003, hold: 0.04, r: 0.03, lp: 3500 });
      tone(out, t, { type: 'sine', f: 1900 * p, g: 0.2, a: 0.003, hold: 0.04, r: 0.04 });
      return 0.09;
    } },
    warpIn: { level: 0.6, jitter: 0.05, build(t, out, p) {
      tone(out, t, { type: 'sine', f: 180 * p, fEnd: 1800 * p, slide: 0.38, g: 0.3, a: 0.2, hold: 0.15, r: 0.12 });
      tone(out, t, { type: 'sawtooth', f: 90 * p, fEnd: 900 * p, slide: 0.38, g: 0.15, a: 0.25, hold: 0.1, r: 0.15, lp: 1500 });
      noise(out, t, { type: 'bandpass', f: 500, fEnd: 4000, slide: 0.4, q: 3, g: 0.35, a: 0.3, hold: 0.05, r: 0.15 });
      noise(out, t + 0.4, { type: 'highpass', f: 1500, g: 0.5, r: 0.08 });                         // arrival pop
      tone(out, t + 0.4, { type: 'sine', f: 300 * p, fEnd: 90, slide: 0.12, g: 0.4, r: 0.18 });
      return 0.65;
    } },

    // --- wave flow ------------------------------------------------------------------------
    waveStart: { level: 0.7, jitter: 0.01, build(t, out, p) {
      const notes = [[440, 0, 0.16], [554.37, 0.17, 0.16], [659.25, 0.34, 0.55]];   // A C# E fanfare
      for (let i = 0; i < notes.length; i++) {
        const f = notes[i][0] * p, dt = notes[i][1], len = notes[i][2];
        tone(out, t + dt, { type: 'sawtooth', f, g: 0.22, a: 0.01, hold: len * 0.7, r: len * 0.6, lp: 2200, q: 1 });
        tone(out, t + dt, { type: 'sine', f: f * 0.5, g: 0.2, a: 0.01, hold: len * 0.7, r: len * 0.6 });
        tone(out, t + dt, { type: 'triangle', f: f * 1.005, g: 0.12, a: 0.01, hold: len * 0.7, r: len * 0.6 });
      }
      tone(out, t, { type: 'sine', f: 100 * p, fEnd: 35, slide: 0.3, g: 0.6, r: 0.4 });   // drum hit
      noise(out, t, { type: 'lowpass', f: 800, g: 0.4, r: 0.2 });
      return 1.1;
    } },
    waveClear: { level: 0.65, jitter: 0.01, build(t, out, p) {
      const notes = [523.25, 659.25, 783.99, 1046.5, 1318.5];   // rolled C major
      for (let i = 0; i < notes.length; i++) {
        const dt = i * 0.09;
        tone(out, t + dt, { type: 'triangle', f: notes[i] * p, g: 0.22, a: 0.02, hold: 0.3, r: 0.9 });
        tone(out, t + dt, { type: 'sine', f: notes[i] * p * 1.003, g: 0.12, a: 0.02, hold: 0.3, r: 0.9 });
      }
      noise(out, t + 0.3, { type: 'bandpass', f: 6000, q: 4, g: 0.12, a: 0.2, hold: 0.2, r: 0.6 });
      return 1.7;
    } },

    // --- story mode (V8) ------------------------------------------------------------------
    aiChirp: { level: 0.28, jitter: 0.02, build(t, out, p) {
      // Soft two-tone data blip announcing an IRIS transmission: low→high sine pair, gently
      // rounded attacks, a whisper of filtered noise for the "radio" texture. Deliberately quiet.
      tone(out, t, { type: 'sine', f: 1180 * p, g: 0.2, a: 0.012, hold: 0.045, r: 0.07 });
      tone(out, t, { type: 'triangle', f: 590 * p, g: 0.07, a: 0.012, hold: 0.045, r: 0.06 });
      tone(out, t + 0.09, { type: 'sine', f: 1760 * p, g: 0.18, a: 0.01, hold: 0.05, r: 0.12 });
      tone(out, t + 0.09, { type: 'triangle', f: 880 * p, g: 0.06, a: 0.01, hold: 0.05, r: 0.1 });
      noise(out, t, { type: 'bandpass', f: 4200, q: 5, g: 0.05, a: 0.02, hold: 0.12, r: 0.08 });
      return 0.35;
    } },
    objective: { level: 0.6, jitter: 0.01, build(t, out, p) {
      // Short bright confirmation sting: rising perfect-fifth pair (D6 → A6) in a plucky
      // square/lowpass timbre with a sparkle tail — clearly different voicing and interval
      // from 'kill' (three stacked sines on A/E) and shorter than 'pickupScore'.
      tone(out, t, { type: 'square', f: 1174.66 * p, g: 0.16, a: 0.004, hold: 0.05, r: 0.12, lp: 3600 });
      tone(out, t, { type: 'sine', f: 587.33 * p, g: 0.14, a: 0.004, hold: 0.05, r: 0.12 });
      tone(out, t + 0.09, { type: 'square', f: 1760 * p, g: 0.18, a: 0.004, hold: 0.08, r: 0.3, lp: 4200 });
      tone(out, t + 0.09, { type: 'sine', f: 880 * p, g: 0.16, a: 0.004, hold: 0.08, r: 0.3 });
      tone(out, t + 0.09, { type: 'sine', f: 3520 * p, g: 0.05, a: 0.004, r: 0.25 });
      noise(out, t + 0.11, { type: 'bandpass', f: 7000, fEnd: 9500, slide: 0.2, q: 6, g: 0.1, a: 0.02, hold: 0.04, r: 0.25 });
      return 0.55;
    } },
    victory: { level: 0.75, jitter: 0.005, build(t, out, p) {
      // ~2 s triumphant mini-fanfare for story completion, played by main over the music bed.
      // Quick 4-note A-major arpeggio (A C# E A — the picardy lift out of the score's A minor,
      // same tonal home as 'waveStart') in a brassy saw+sine stack, the top note held long,
      // over a slow detuned pad swell and a soft drum hit + shimmer to crown it.
      const notes = [440, 554.37, 659.25, 880];
      for (let i = 0; i < 4; i++) {
        const f = notes[i] * p, dt = i * 0.18, last = i === 3;
        const hold = last ? 0.85 : 0.14, rel = last ? 0.9 : 0.22;
        tone(out, t + dt, { type: 'sawtooth', f, g: last ? 0.22 : 0.16, a: 0.012, hold, r: rel, lp: 2600, q: 1 });
        tone(out, t + dt, { type: 'sine', f: f * 0.5, g: last ? 0.18 : 0.13, a: 0.012, hold, r: rel });
        tone(out, t + dt, { type: 'triangle', f: f * 1.004, g: 0.09, a: 0.012, hold, r: rel });
      }
      // Pad swell underneath: detuned saw pair on the root + fifth, slow attack, long release.
      tone(out, t, { type: 'sawtooth', f: 220 * p, detune: -8, g: 0.09, a: 0.7, hold: 0.7, r: 0.8, lp: 1400 });
      tone(out, t, { type: 'sawtooth', f: 220 * p, detune: 8, g: 0.09, a: 0.7, hold: 0.7, r: 0.8, lp: 1400 });
      tone(out, t + 0.1, { type: 'sawtooth', f: 330 * p, detune: 6, g: 0.06, a: 0.8, hold: 0.6, r: 0.8, lp: 1600 });
      // Downbeat thump + crowning shimmer on the held top note.
      tone(out, t, { type: 'sine', f: 95 * p, fEnd: 34, slide: 0.3, g: 0.5, r: 0.4 });
      noise(out, t + 0.54, { type: 'bandpass', f: 6500, q: 4, g: 0.12, a: 0.25, hold: 0.3, r: 0.7 });
      return 2.2;
    } },
    alarm: { level: 0.5, jitter: 0.03, build(t, out, p) {
      // Distant camp klaxon: two slow honk loops, heavily lowpassed so it sits far away.
      // Each honk is a rough detuned saw/square pair bending slightly downward with a slow
      // wobble, plus a sub layer; played positionally by story.js ({ pos: campCenter }).
      for (let i = 0; i < 2; i++) {
        const tt = t + i * 1.0;
        const v = tone(out, tt, { type: 'sawtooth', f: 345 * p, fEnd: 300 * p, slide: 0.55, g: 0.3, a: 0.06, hold: 0.5, r: 0.18, lp: 820, q: 1.1 });
        lfo(v.osc.frequency, tt, 9, 7, v.dur);
        tone(out, tt, { type: 'square', f: 172 * p, fEnd: 150 * p, slide: 0.55, g: 0.18, a: 0.06, hold: 0.5, r: 0.18, lp: 520 });
        tone(out, tt, { type: 'sine', f: 86 * p, g: 0.16, a: 0.08, hold: 0.48, r: 0.2 });
      }
      return 2.1;
    } },

    // --- basin defenses (V12 Phase B) -----------------------------------------------------
    flakWarn: { level: 0.55, jitter: 0.02, build(t, out, p) {
      // Urgent short double-beep: two fast piercing square/sine blips a minor third apart,
      // bone-dry (no noise wash, tight releases) so it cuts through combat as a telegraph.
      for (let i = 0; i < 2; i++) {
        const tt = t + i * 0.11;
        const f = (i === 0 ? 1560 : 1850) * p;
        tone(out, tt, { type: 'square', f, g: 0.22, a: 0.003, hold: 0.055, r: 0.03, lp: 5200, q: 1 });
        tone(out, tt, { type: 'sine', f, g: 0.18, a: 0.003, hold: 0.055, r: 0.035 });
        tone(out, tt, { type: 'sine', f: f * 2, g: 0.05, a: 0.003, hold: 0.04, r: 0.03 });
      }
      return 0.24;
    } },
    flakFire: { level: 0.8, jitter: 0.07, build(t, out, p) {
      // Sharp concussive flak burst: hard highpass crack + fast-collapsing bandpass boom and a
      // tight sub thump. Shorter/snappier than 'explosion'; positional-capable ({ pos }).
      noise(out, t, { type: 'highpass', f: 2200, g: 0.7, r: 0.04 });                            // crack
      noise(out, t, { type: 'bandpass', f: 1900 * p, fEnd: 160, slide: 0.22, q: 1.1, g: 0.8, a: 0.004, hold: 0.02, r: 0.24 });
      noise(out, t + 0.02, { pink: true, type: 'lowpass', f: 500, g: 0.35, a: 0.01, r: 0.3 });  // dust tail
      tone(out, t, { type: 'sine', f: 150 * p, fEnd: 34, slide: 0.18, g: 0.7, a: 0.004, r: 0.24 });  // thump
      return 0.38;
    } },

    // --- Foundry Warden boss (V12 Phase C) ------------------------------------------------
    wardenRoar: { level: 0.9, jitter: 0.03, build(t, out, p) {
      // Huge mechanical-organic roar ~1.2 s: three detuned saws bending down through their own
      // slowly-closing lowpass (the "throat"), a growl LFO roughing up the fundamental, a
      // square sub layer for chest weight, and a pink-noise breath/steam bed. Positional.
      const D = 1.2;
      const saws = [[62, -14], [63, 0], [64, 14]];                       // slight beating spread
      for (let i = 0; i < 3; i++) {
        const v = tone(out, t, { type: 'sawtooth', f: saws[i][0] * p, fEnd: 44 * p, slide: D, detune: saws[i][1],
          g: 0.26, a: 0.08, hold: D - 0.45, r: 0.5, lp: 1300, lpEnd: 260, lpSlide: D, q: 1.3 });
        lfo(v.osc.frequency, t, 13 + i * 2.5, 7, v.dur);                 // organic growl wobble
      }
      const s = tone(out, t, { type: 'square', f: 31 * p, fEnd: 24, slide: D, g: 0.3, a: 0.06, hold: D - 0.4, r: 0.5, lp: 300 });
      lfo(s.osc.frequency, t, 9, 2.5, s.dur);
      noise(out, t, { pink: true, type: 'lowpass', f: 700 * p, fEnd: 180, slide: D, q: 1.1, g: 0.4, a: 0.1, hold: D - 0.5, r: 0.5 });
      noise(out, t + 0.04, { type: 'bandpass', f: 1900 * p, fEnd: 500, slide: D, q: 1.6, g: 0.15, a: 0.12, hold: D - 0.6, r: 0.45 });  // metallic hiss
      return D + 0.4;
    } },
    wardenStomp: { level: 0.85, jitter: 0.06, build(t, out, p) {
      // Deep footfall thud + metallic clank: hard sub drop and pink-noise ground slam, then a
      // pair of inharmonic ringing partials a hair later — the armored foot ringing. Positional.
      tone(out, t, { type: 'sine', f: 110 * p, fEnd: 24, slide: 0.28, g: 0.9, a: 0.004, r: 0.4 });     // sub thud
      tone(out, t, { type: 'triangle', f: 62 * p, fEnd: 22, slide: 0.3, g: 0.45, a: 0.005, r: 0.35 });
      noise(out, t, { pink: true, type: 'lowpass', f: 480, g: 0.6, a: 0.005, hold: 0.03, r: 0.3 });     // ground slam
      noise(out, t, { type: 'highpass', f: 2600, g: 0.25, r: 0.03 });                                   // strike edge
      const clank = [1244, 1870];                                                                       // inharmonic pair
      for (let i = 0; i < 2; i++) {
        const f = clank[i] * p;
        const v = tone(out, t + 0.015 + i * 0.012, { type: 'sine', f, fEnd: f * 0.92, slide: 0.28, g: 0.14, a: 0.003, r: 0.26 });
        lfo(v.osc.frequency, t, 11 + i * 5, f * 0.01, v.dur);
      }
      noise(out, t + 0.02, { type: 'bandpass', f: 3100, fEnd: 1100, slide: 0.2, q: 2.5, g: 0.18, a: 0.005, r: 0.18 });  // clank body
      return 0.45;
    } },
    wardenBeam: { level: 0.6, jitter: 0.02, build(t, out, p) {
      // Anti-hover lock: rising charge whine (~0.45 s) into a sustained electric crackle for the
      // rest of ~1 s. Bright saw/sine sweep with a resonant opening lowpass says "locking on",
      // then a high-Q bandpass noise sizzle + shimmering FM'd partial cut through the mix.
      const C = 0.45, D = 1.0;
      tone(out, t, { type: 'sawtooth', f: 420 * p, fEnd: 2600 * p, slide: C, g: 0.24, a: 0.06, hold: C - 0.06, r: 0.1,
        lp: 1200, lpEnd: 5200, lpSlide: C, q: 4 });
      tone(out, t, { type: 'sine', f: 840 * p, fEnd: 5200 * p, slide: C, g: 0.16, a: 0.1, hold: C - 0.1, r: 0.1 });
      // Crackle: two high-Q noise bands sustained after the whine peaks.
      noise(out, t + C - 0.05, { type: 'bandpass', f: 5200 * p, q: 7, g: 0.3, a: 0.03, hold: D - C - 0.15, r: 0.2 });
      noise(out, t + C, { type: 'bandpass', f: 3000 * p, fEnd: 4200 * p, slide: D - C, q: 4, g: 0.2, a: 0.04, hold: D - C - 0.2, r: 0.2 });
      const z = tone(out, t + C - 0.03, { type: 'sine', f: 4400 * p, g: 0.12, a: 0.02, hold: D - C - 0.1, r: 0.18 });
      lfo(z.osc.frequency, t + C, 170, 420 * p, z.dur);                  // fast FM buzz = electric edge
      const h = tone(out, t + C, { type: 'square', f: 110 * p, g: 0.1, a: 0.03, hold: D - C - 0.15, r: 0.18, lp: 600 });
      lfo(h.osc.frequency, t + C, 55, 30, h.dur);                        // mains-hum rasp underneath
      return D + 0.25;
    } },
  };

  // ------------------------------------------------------------------------------------------
  // One-shot playback
  // ------------------------------------------------------------------------------------------
  function fadeVoice(v, now) {
    if (!v || v.dying) return;
    v.dying = true;
    v.out.gain.cancelScheduledValues(now);
    v.out.gain.setTargetAtTime(0, now, 0.01);   // ~40 ms fade, no click
    v.endAt = now + 0.06;
  }

  function evictOldest(now) {
    let best = -1, bestEnd = Infinity;
    for (let i = 0; i < voices.length; i++) {
      const v = voices[i];
      if (!v.dying && v.endAt < bestEnd) { bestEnd = v.endAt; best = i; }
    }
    if (best < 0) return;
    fadeVoice(voices[best], now);
  }

  function play(name, opts) {
    if (!running()) return;
    const def = BANK[name];
    if (!def) return;
    let volume = 1, pitch = 1, pos = null;
    if (opts) {
      if (opts.volume != null) volume = opts.volume;
      if (opts.pitch != null) pitch = opts.pitch;
      if (opts.pos != null) pos = opts.pos;
    }
    if (!(volume > 0)) return;

    // Distance attenuation + stereo pan relative to the camera.
    let dist = 1, pan = 0;
    if (pos && typeof pos.x === 'number' && typeof pos.z === 'number') {
      const m = ctx.camera.matrixWorld;
      _camPos.setFromMatrixPosition(m);
      _right.setFromMatrixColumn(m, 0);
      const rl = _right.length();
      if (rl > 1e-6) _right.multiplyScalar(1 / rl); else _right.set(1, 0, 0);
      _rel.subVectors(pos, _camPos);
      const d = _rel.length();
      if (Number.isFinite(d)) {
        dist = clamp(1 / (1 + d * 0.06), 0.05, 1);
        if (d > 0.5) pan = clamp(_right.dot(_rel) / d, -1, 1) * PAN_WIDTH;
      }
    }
    const vol = clamp(volume, 0, 4) * dist * def.level;
    if (vol < 0.004) return;

    const now = ac.currentTime;
    if (voices.length >= MAX_VOICES) {
      if (vol < VOICE_KEEP_VOLUME) return;   // quiet newcomer: drop it
      evictOldest(now);
    }

    pitch = clamp(pitch * (1 + (Math.random() * 2 - 1) * def.jitter), 0.25, 4);
    if (!Number.isFinite(pitch)) pitch = 1;

    const out = ac.createGain();
    out.gain.value = vol;
    let tail = out;
    if (typeof ac.createStereoPanner === 'function') {
      const pn = ac.createStereoPanner();
      pn.pan.value = pan;
      out.connect(pn);
      tail = pn;
    }
    tail.connect(comp);

    let dur = 0.5;
    try {
      dur = def.build(now, out, pitch) || 0.5;
    } catch (e) {
      console.warn('[audio] build failed:', name, e);
    }
    const voice = { out, tail, endAt: now + dur + 0.1, dying: false };
    voices.push(voice);
    // Only one rail charge whine may be live: a new charge replaces the old one, and the shot /
    // a weapon switch / an empty click cuts it short instead of letting it finish after the crack.
    if (name === 'railCharge') { fadeVoice(chargeVoice, now); chargeVoice = voice; }
    else if (name === 'rail' || name === 'switch' || (name === 'emptyClick' && !(opts && opts.keepCharge))) {
      // keepCharge: the fuel-gated dash click must not cut an in-progress Arc Rail charge whine (V5)
      fadeVoice(chargeVoice, now); chargeVoice = null;
    }
  }

  // Cut a sustained one-shot short (currently only 'railCharge', e.g. on cancel). Additive, never throws.
  function stop(name) {
    if (name === 'railCharge' && running() && chargeVoice) {
      fadeVoice(chargeVoice, ac.currentTime);
      chargeVoice = null;
    }
  }

  function pruneVoices(now) {
    for (let i = voices.length - 1; i >= 0; i--) {
      const v = voices[i];
      if (now >= v.endAt) {
        if (v === chargeVoice) chargeVoice = null;
        try { v.tail.disconnect(); } catch (e) { /* already gone */ }
        voices[i] = voices[voices.length - 1];
        voices.pop();
      }
    }
  }

  // ------------------------------------------------------------------------------------------
  // Jetpack loop: pink noise → lowpass (cutoff & gain follow intensity) + low sawtooth hum with vibrato
  // ------------------------------------------------------------------------------------------
  function ensureJet() {
    if (jet) return;
    const bus = ac.createGain();
    bus.gain.value = 0;
    bus.connect(comp);

    // Noise roar.
    const nz = ac.createBufferSource();
    nz.buffer = pinkBuf;
    nz.loop = true;
    const lp = ac.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.value = 180;
    lp.Q.value = 1.1;
    const nzGain = ac.createGain();
    nzGain.gain.value = 0;
    nz.connect(lp);
    lp.connect(nzGain);
    nzGain.connect(bus);
    nz.start();

    // Turbine hum: low sawtooth with subtle vibrato, darkened by its own lowpass.
    const hum = ac.createOscillator();
    hum.type = 'sawtooth';
    hum.frequency.value = 55;
    const vib = ac.createOscillator();
    vib.type = 'sine';
    vib.frequency.value = 4.7;
    const vibG = ac.createGain();
    vibG.gain.value = 1.4;
    vib.connect(vibG);
    vibG.connect(hum.frequency);
    vib.start();
    const humLp = ac.createBiquadFilter();
    humLp.type = 'lowpass';
    humLp.frequency.value = 220;
    humLp.Q.value = 0.9;   // was 1.6: the resonance produced a nasal whine at 200-700 Hz
    const humGain = ac.createGain();
    humGain.gain.value = 0;
    hum.connect(humLp);
    humLp.connect(humGain);
    humGain.connect(bus);
    hum.start();

    // Sub body so the hum reads on small speakers too.
    const sub = ac.createOscillator();
    sub.type = 'sine';
    sub.frequency.value = 55;
    const subGain = ac.createGain();
    subGain.gain.value = 0;
    sub.connect(subGain);
    subGain.connect(bus);
    sub.start();

    jet = { bus, lp, nzGain, hum, humLp, humGain, sub, subGain };
  }

  function updateJet(dt) {
    // Damped follow: quick ramp-up, slightly quicker fade-out. Never jumps → never clicks.
    jetLevel = damp(jetLevel, jetTarget, jetTarget > jetLevel ? 10 : 16, dt);
    if (jetLevel < 0.0008 && jetTarget <= 0) {
      jetLevel = 0;
      if (jetSettled) return;
      jetSettled = true;
    } else {
      jetSettled = false;
    }
    if (!jet) {
      if (jetLevel <= 0) return;
      ensureJet();
    }
    const k = jetLevel;
    const now = ac.currentTime;
    const tc = 0.04;
    const shaped = k * (0.35 + 0.65 * k);   // slightly convex so low throttle is quiet
    jet.lp.frequency.setTargetAtTime(160 + 2000 * shaped, now, tc);
    jet.nzGain.gain.setTargetAtTime(0.22 * shaped, now, tc);    // was 0.6 (jet sat ~6 dB above the blaster)
    jet.hum.frequency.setTargetAtTime(52 + 16 * k, now, tc);
    jet.humLp.frequency.setTargetAtTime(200 + 500 * k, now, tc);
    jet.humGain.gain.setTargetAtTime(0.12 * shaped, now, tc);   // was 0.32
    jet.sub.frequency.setTargetAtTime(52 + 16 * k, now, tc);
    jet.subGain.gain.setTargetAtTime(0.08 * shaped, now, tc);   // was 0.22
    jet.bus.gain.setTargetAtTime(k > 0 ? 1 : 0, now, tc);
  }

  function setJet(intensity) {
    let v = +intensity;
    if (!Number.isFinite(v)) v = 0;
    jetTarget = clamp(v, 0, 1);
  }

  // ------------------------------------------------------------------------------------------
  // Music (V3): procedural synthwave, look-ahead sequenced from update().
  // Persistent nodes (bus, layer gates, filters, shared delay) are created ONCE; every note is
  // a transient source scheduled through tone()/noise(), whose envelopes always ramp in AND
  // out and stop the source after the release — zero clicks, bounded node count.
  // The bus feeds `master` directly (post-compressor) so the score can never duck the SFX.
  // ------------------------------------------------------------------------------------------
  function ensureMusic() {
    if (mus) return;
    const out = ac.createGain();       // the music bus: 0 → MUSIC_LEVEL fades happen here
    out.gain.value = 0;
    out.connect(master);

    // Pads → common LFO'd lowpass (base frequency opens with intensity toward ~900+ Hz).
    const padLp = ac.createBiquadFilter();
    padLp.type = 'lowpass';
    padLp.frequency.value = 520;
    padLp.Q.value = 0.9;
    const padLfo = ac.createOscillator();
    padLfo.type = 'sine';
    padLfo.frequency.value = 0.09;
    const padLfoG = ac.createGain();
    padLfoG.gain.value = 170;
    padLfo.connect(padLfoG);
    padLfoG.connect(padLp.frequency);
    padLfo.start();
    padLp.connect(out);

    // Bass → lowpass ~300 Hz (pads and bass are always on — no gates needed).
    const bassLp = ac.createBiquadFilter();
    bassLp.type = 'lowpass';
    bassLp.frequency.value = 300;
    bassLp.Q.value = 0.8;
    bassLp.connect(out);

    // Shared 3/16 feedback delay (arp + lead send into it; repeats darkened by a lowpass).
    const dly = ac.createDelay(1.0);
    dly.delayTime.value = MSTEP * 3;
    const dlyLp = ac.createBiquadFilter();
    dlyLp.type = 'lowpass';
    dlyLp.frequency.value = 3400;
    const dlyFb = ac.createGain();
    dlyFb.gain.value = 0.36;
    dly.connect(dlyLp);
    dlyLp.connect(dlyFb);
    dlyFb.connect(dly);
    const dlyWet = ac.createGain();
    dlyWet.gain.value = 0.5;
    dlyLp.connect(dlyWet);
    dlyWet.connect(out);

    // Arp: gate → highpass → dry out + delay send (send is post-gate: closing the gate lets
    // the repeats already circulating in the delay ring out naturally).
    const arpGate = ac.createGain();
    arpGate.gain.value = 0;
    const arpHp = ac.createBiquadFilter();
    arpHp.type = 'highpass';
    arpHp.frequency.value = 620;
    arpHp.Q.value = 0.7;
    arpGate.connect(arpHp);
    arpHp.connect(out);
    const arpSend = ac.createGain();
    arpSend.gain.value = 0.4;
    arpHp.connect(arpSend);
    arpSend.connect(dly);

    // Lead: gate → gentle lowpass → dry out + delay send (shares the delay with the arp).
    const leadGate = ac.createGain();
    leadGate.gain.value = 0;
    const leadLp = ac.createBiquadFilter();
    leadLp.type = 'lowpass';
    leadLp.frequency.value = 2600;
    leadLp.Q.value = 0.8;
    leadGate.connect(leadLp);
    leadLp.connect(out);
    const leadSend = ac.createGain();
    leadSend.gain.value = 0.35;
    leadLp.connect(leadSend);
    leadSend.connect(dly);

    // Drums: kick straight into the bus; hats highpassed; snare bandpassed.
    const kickGate = ac.createGain();
    kickGate.gain.value = 0;
    kickGate.connect(out);
    const hatGate = ac.createGain();
    hatGate.gain.value = 0;
    const hatHp = ac.createBiquadFilter();
    hatHp.type = 'highpass';
    hatHp.frequency.value = 6200;
    hatHp.Q.value = 0.7;
    hatGate.connect(hatHp);
    hatHp.connect(out);
    const snrGate = ac.createGain();
    snrGate.gain.value = 0;
    const snrBp = ac.createBiquadFilter();
    snrBp.type = 'bandpass';
    snrBp.frequency.value = 1900;
    snrBp.Q.value = 0.9;
    snrGate.connect(snrBp);
    snrBp.connect(out);

    mus = { out, padLp, bassLp, arpGate, leadGate, kickGate, hatGate, snrGate };
    musStep = 0;
    nextNoteTime = ac.currentTime + 0.05;
    musGainApplied = -1;
    musApplied.arp = musApplied.hat = musApplied.snr = musApplied.kick = musApplied.lead = musApplied.padF = -1;
  }

  // --- music voices (all transient; tone()/noise() envelopes guarantee no clicks) -----------
  function padChord(t, tones) {
    // Detuned saw pair per chord tone; slow attack, sustained across the 2 bars, long release
    // that overlaps the next chord's attack for a seamless crossfade.
    const hold = MSTEP * 32 - 0.9;
    for (let i = 0; i < tones.length; i++) {
      const f = mf(tones[i]);
      tone(mus.padLp, t, { type: 'sawtooth', f, detune: -7, g: 0.045, a: 1.1, hold, r: 1.4 });
      tone(mus.padLp, t, { type: 'sawtooth', f, detune: 7, g: 0.045, a: 1.1, hold, r: 1.4 });
    }
  }
  function bassNote(t, f) {
    // Sub bass: triangle for the body + sine underneath for weight, both darkened by bassLp.
    tone(mus.bassLp, t, { type: 'triangle', f, g: 0.5, a: 0.008, hold: 0.12, r: 0.1 });
    tone(mus.bassLp, t, { type: 'sine', f, g: 0.42, a: 0.008, hold: 0.12, r: 0.1 });
  }
  function arpNote(t, f) {
    tone(mus.arpGate, t, { type: 'sawtooth', f, g: 0.22, a: 0.003, hold: 0.02, r: 0.1 });
  }
  function leadNote(t, f, len) {
    const v = tone(mus.leadGate, t, { type: 'sawtooth', f, g: 0.2, a: 0.03, hold: Math.max(0.05, len - 0.15), r: 0.18 });
    lfo(v.osc.frequency, t, 5.5, f * 0.008, v.dur);   // gentle vibrato
  }
  function kick(t) {
    tone(mus.kickGate, t, { type: 'sine', f: 150, fEnd: 45, slide: 0.09, g: 1.0, a: 0.002, hold: 0.03, r: 0.18 });
  }
  function hat(t, v) {
    noise(mus.hatGate, t, { g: 0.34 * v, a: 0.002, hold: 0.012, r: v > 0.8 ? 0.09 : 0.045 });   // accents ring open
  }
  function snare(t) {
    noise(mus.snrGate, t, { g: 0.65, a: 0.002, hold: 0.02, r: 0.14 });
  }

  // Schedule everything that sounds on one 16th-note step. Layer gates are checked against the
  // current smoothed intensity; the ramped gate gains (updateMusic) smooth the entries/exits.
  function scheduleStep(t, step) {
    const bar = Math.floor(step / 16);
    const sIB = step % 16;                                   // 16th within the bar
    const barIS = bar % 8;                                   // bar within the 8-bar section
    const sec = MUSIC_SECTIONS[Math.floor(bar / 8) % 2];
    const chordI = barIS >> 1;
    const chord = sec.chords[chordI];
    const i = intensity;

    // Pads: retriggered at every 2-bar chord boundary — always on.
    if (sIB === 0 && (barIS & 1) === 0) padChord(t, chord.pad);

    // Bass: written-out 8th-note root/octave pattern per chord — always on.
    if ((sIB & 1) === 0) {
      const off = sec.bass[chordI][((barIS & 1) << 3) | (sIB >> 1)];
      if (off >= 0) bassNote(t, mf(chord.bass + off));
    }

    // Arp: chord tones over 2 octaves; 16ths (thinned to 8ths in the calm section). i ≥ 0.3.
    if (i >= 0.3 && !(sec.arpEighths && (sIB & 1))) {
      const ci = ARP_CONTOUR[chordI][sIB];
      if (ci >= 0) arpNote(t, mf(chord.arp[ci & 3] + (ci >= 4 ? 12 : 0)));
    }

    // Kick: half-time at mid intensity, four-on-the-floor at high — and it drops out for the
    // final bar of every section so the turnaround breathes.
    if (i >= 0.45 && barIS !== 7) {
      if (sIB === 0 || sIB === 8 || (i >= 0.7 && (sIB === 4 || sIB === 12))) kick(t);
    }
    // Hats: accented 16ths from the written velocity pattern. i ≥ 0.35.
    if (i >= 0.35) {
      const v = HAT_VEL[sIB];
      if (v > 0) hat(t, v);
    }
    // Snare: beats 2 & 4. i ≥ 0.6.
    if (i >= 0.6 && (sIB === 4 || sIB === 12)) snare(t);

    // Lead: the two composed pentatonic phrases alternate every 2 bars. i ≥ 0.7.
    if (i >= 0.7) {
      const ph = LEAD_PHRASES[(bar >> 1) & 1];
      const sIP = ((bar & 1) << 4) | sIB;                    // 16th within the 2-bar phrase
      for (let k = 0; k < ph.length; k++) {
        if (ph[k][0] === sIP) leadNote(t, mf(ph[k][1]), ph[k][2] * MSTEP);
      }
    }
  }

  // Ramp an AudioParam only when its target actually changed (keeps the automation timeline small).
  function mramp(param, key, target, tc, eps) {
    if (Math.abs(musApplied[key] - target) < eps) return;
    musApplied[key] = target;
    param.setTargetAtTime(target, ac.currentTime, tc);
  }

  function updateMusic(dt) {
    // Intensity: 0.15 menu / no hostiles, 0.5 in combat, 0.85 heavy (≥8 hostiles or wave ≥5),
    // +0.15 while badly hurt; floored at 0.2 while dead; rate-limited to ~0.3/s.
    // V10: the combat/heavy tiers count THREATS — ctx.enemies?.threatCount?.() ?? aliveCount()
    // (awake, non-structure hostiles) — so a field of dormant enemies keeps the calm mix.
    let target = 0.15;
    const en = ctx.enemies;
    const alive = en
      ? (en.threatCount ? en.threatCount() : (en.aliveCount ? en.aliveCount() : 0))
      : 0;
    if (alive >= 1) target = (alive >= 8 || (ctx.state && ctx.state.wave >= 5)) ? 0.85 : 0.5;
    const hp = ctx.player ? ctx.player.health : 100;
    if (hp > 0 && hp < 35) target += 0.15;
    if (deadCalm) target = Math.max(target, 0.2);
    target = clamp(target, 0, 1);
    intensity += clamp(target - intensity, -0.3 * dt, 0.3 * dt);

    if (!mus) {
      if (!musicOn) return;
      ensureMusic();
    }
    const now = ac.currentTime;

    // Bus fade: ~1.5 s in/out on setAmbient; a fast duck is applied by the hidden-tab handler.
    const gTarget = musicOn && !musicHidden ? MUSIC_LEVEL : 0;
    if (gTarget !== musGainApplied) {
      musGainApplied = gTarget;
      mus.out.gain.setTargetAtTime(gTarget, now, musicHidden ? 0.12 : 0.5);
    }
    if (!musicOn && now >= musicStopAt) return;   // fully faded out → sequencer idles

    // Layer gates follow the intensity thresholds; the pad filter opens with intensity.
    const i = intensity;
    mramp(mus.padLp.frequency, 'padF', 420 + 900 * i, 0.6, 1);
    mramp(mus.arpGate.gain, 'arp', i >= 0.3 ? 1 : 0, 0.7, 0.001);
    mramp(mus.hatGate.gain, 'hat', i >= 0.35 ? 1 : 0, 0.5, 0.001);
    mramp(mus.kickGate.gain, 'kick', i >= 0.45 ? 1 : 0, 0.4, 0.001);
    mramp(mus.snrGate.gain, 'snr', i >= 0.6 ? 1 : 0, 0.5, 0.001);
    mramp(mus.leadGate.gain, 'lead', i >= 0.7 ? 1 : 0, 0.9, 0.001);

    // Look-ahead sequencer: keep the 16th grid topped up slightly ahead of the render head.
    if (nextNoteTime < now - 0.1) nextNoteTime = now + 0.06;   // resync after a stall / hidden tab
    let guard = 0;
    while (nextNoteTime < now + MUSIC_LOOKAHEAD && guard++ < 32) {
      scheduleStep(nextNoteTime, musStep);
      musStep++;
      nextNoteTime += MSTEP;
    }
  }

  // V3: starts/stops the synthwave score (same name/signature main.js already calls).
  function setAmbient(on) {
    const want = !!on;
    if (want === musicOn) return;
    musicOn = want;
    if (ac) {
      if (!want) musicStopAt = ac.currentTime + 1.8;   // keep sequencing through the fade-out
      else if (mus && nextNoteTime < ac.currentTime) nextNoteTime = ac.currentTime + 0.06;
    }
  }

  // ------------------------------------------------------------------------------------------
  function setMasterVolume(v) {
    let x = +v;
    if (!Number.isFinite(x)) x = 0;
    masterVolume = clamp(x, 0, 1);
    if (master && ac) master.gain.setTargetAtTime(masterVolume, ac.currentTime, 0.02);
  }

  function update(dt) {
    if (!running()) return;
    try {
      pruneVoices(ac.currentTime);
      updateJet(dt);
      updateMusic(dt);
    } catch (e) {
      console.warn('[audio] update', e);
    }
  }

  // Jet params are only written from updateJet() on the rAF tick, which stops in hidden tabs while the
  // AudioContext keeps rendering. Fade the whole jet bus now and zero the damped state so the next
  // updateJet() (on return) settles at 0 instead of re-asserting bus gain 1 while jetLevel decays.
  if (typeof document !== 'undefined' && document.addEventListener) {
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden) {
        // Visible again: updateMusic() ramps the bus back up (musicOn permitting) on the next
        // frame, and its stall guard resyncs the sequencer grid to the current context time.
        musicHidden = false;
        return;
      }
      jetTarget = 0;
      jetLevel = 0;
      jetSettled = false;   // force one k=0 write on the next update() so all params land at 0
      if (jet && ac) jet.bus.gain.setTargetAtTime(0, ac.currentTime, 0.08);
      // Music: update() also stops in hidden tabs while the context keeps rendering the notes
      // already scheduled — fade the whole music bus out now, restore when visible.
      musicHidden = true;
      if (mus && ac) {
        musGainApplied = 0;
        mus.out.gain.setTargetAtTime(0, ac.currentTime, 0.12);
      }
    });
  }

  // V3 music intensity: hold a 0.2 floor from the player's death until the next game starts
  // (the layers above the floor fall away as hostiles clear). Registered once in the factory —
  // ctx.events exists before any module is created.
  if (ctx.events && ctx.events.on) {
    ctx.events.on('playerDied', () => { deadCalm = true; });
    ctx.events.on('gameStart', () => { deadCalm = false; });
  }

  return { update, resume, play, stop, setJet, setAmbient, setMasterVolume };
}
