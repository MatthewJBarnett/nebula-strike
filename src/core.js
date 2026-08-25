// core.js — shared helpers: palette, events, input, seeded random, math.
import * as THREE from 'three';

export const PALETTE = {
  cyan: 0x00f0ff, magenta: 0xff2bd6, orange: 0xff8a00, violet: 0x8a4dff,
  lime: 0xb4ff3a, gold: 0xffd23f, red: 0xff3355, blue: 0x2f7bff, white: 0xffffff,
};

export const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
export const lerp = (a, b, t) => a + (b - a) * t;
// Frame-rate independent exponential approach (lambda ≈ "speed", 5–20 typical).
export const damp = (a, b, lambda, dt) => lerp(a, b, 1 - Math.exp(-lambda * dt));
export const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

export function createRandom(seed = 1337) {
  let a = seed >>> 0;
  const rand = () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return rand;
}

export function createEvents() {
  const map = new Map();
  const events = {
    on(name, fn) {
      if (!map.has(name)) map.set(name, new Set());
      map.get(name).add(fn);
      return () => events.off(name, fn);
    },
    off(name, fn) { map.get(name)?.delete(fn); },
    emit(name, payload) {
      const set = map.get(name);
      if (!set) return;
      for (const fn of [...set]) {
        try { fn(payload); } catch (e) { console.error(`[event:${name}]`, e); }
      }
    },
  };
  return events;
}

export function createInput(lockElement) {
  const keys = new Set();
  const pressed = new Set();
  const buttons = [false, false, false];
  const buttonsPressed = [false, false, false];
  const mouse = { dx: 0, dy: 0 };
  let skipMoves = 0;
  let wheelAcc = 0, wheelCooldownUntil = 0;
  const WHEEL_NOTCH = 50, WHEEL_COOLDOWN_MS = 120;
  const PREVENT = new Set(['Space', 'Tab', 'KeyW', 'KeyA', 'KeyS', 'KeyD', 'ShiftLeft', 'ControlLeft', 'KeyQ', 'KeyE', 'KeyR']);

  const input = {
    keys, buttons, mouse, wheel: 0, locked: false,
    isDown: (code) => keys.has(code),
    justPressed: (code) => pressed.has(code),
    buttonJustPressed: (i) => buttonsPressed[i] === true,
    endFrame() { pressed.clear(); buttonsPressed.fill(false); mouse.dx = 0; mouse.dy = 0; input.wheel = 0; },
    clearAll() { keys.clear(); pressed.clear(); buttons.fill(false); buttonsPressed.fill(false); mouse.dx = 0; mouse.dy = 0; input.wheel = 0; wheelAcc = 0; },
  };

  window.addEventListener('keydown', (e) => {
    if (input.locked && PREVENT.has(e.code)) e.preventDefault();
    keys.add(e.code);            // repeats re-arm a key held across blur/unlock
    if (e.repeat) return;
    pressed.add(e.code);
  });
  window.addEventListener('keyup', (e) => keys.delete(e.code));
  window.addEventListener('blur', () => input.clearAll());
  document.addEventListener('mousemove', (e) => {
    if (!input.locked) return;
    // Some browsers emit a huge spurious delta on the first event(s) after lock — skip those, clamp the rest.
    if (skipMoves > 0) { skipMoves--; return; }
    const dx = Math.max(-1500, Math.min(1500, e.movementX));
    const dy = Math.max(-1500, Math.min(1500, e.movementY));
    mouse.dx += dx; mouse.dy += dy;
  });
  document.addEventListener('mousedown', (e) => {
    if (!input.locked || e.button > 2) return;
    buttons[e.button] = true; buttonsPressed[e.button] = true;
  });
  document.addEventListener('mouseup', (e) => { if (e.button <= 2) buttons[e.button] = false; });
  document.addEventListener('wheel', (e) => {
    if (!input.locked || e.deltaY === 0) return;
    const scale = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 100 : 1;
    const now = performance.now();
    if (now < wheelCooldownUntil) { wheelAcc = 0; return; }       // swallow momentum tail
    wheelAcc += e.deltaY * scale;
    if (Math.abs(wheelAcc) >= WHEEL_NOTCH) {
      if (input.wheel === 0) input.wheel = Math.sign(wheelAcc);   // at most one notch per frame
      wheelAcc = 0;
      wheelCooldownUntil = now + WHEEL_COOLDOWN_MS;
    }
  }, { passive: true });
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('pointerlockchange', () => {
    input.locked = document.pointerLockElement === lockElement;
    if (input.locked) skipMoves = 2;
    if (!input.locked) input.clearAll();
  });
  return input;
}

export function createScratch() {
  return {
    v1: new THREE.Vector3(), v2: new THREE.Vector3(), v3: new THREE.Vector3(), v4: new THREE.Vector3(),
    q1: new THREE.Quaternion(), box1: new THREE.Box3(), ray1: new THREE.Ray(), m1: new THREE.Matrix4(),
  };
}
