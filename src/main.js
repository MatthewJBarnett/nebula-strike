// main.js — bootstraps renderer, scene, post-processing, modules, and the game flow.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { PALETTE, clamp, lerp, damp, smoothstep, createRandom, createEvents, createInput, createScratch } from './core.js';
import { createAudio } from './audio.js';
import { createParticles } from './particles.js';
import { createHUD } from './hud.js';
import { createSky } from './sky.js';
import { createWorld } from './world.js';
import { createPickups } from './pickups.js';
import { createPlayer } from './player.js';
import { createEnemies } from './enemies.js';
import { createWeapons } from './weapons.js';
import { createStory } from './story.js';

// ---------- renderer / scene / camera ----------
const canvas = document.getElementById('game');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 1.5));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.0;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;

const scene = new THREE.Scene();
scene.fog = new THREE.FogExp2(0x120a2a, 0.0028);
const camera = new THREE.PerspectiveCamera(75, window.innerWidth / window.innerHeight, 0.08, 8000);
camera.position.set(0, 1.6, 0);
scene.add(camera);

// Post: HDR render → bloom → tone-map/sRGB output.
const composer = new EffectComposer(renderer);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(window.innerWidth, window.innerHeight), 0.45, 0.4, 1.15);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ---------- lights ----------
const hemi = new THREE.HemisphereLight(0x6a86ff, 0x3a0c48, 0.55);
scene.add(hemi);
const sun = new THREE.DirectionalLight(0xfff1dc, 2.4);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.near = 10;
sun.shadow.camera.far = 520;
sun.shadow.camera.left = -130; sun.shadow.camera.right = 130;
sun.shadow.camera.top = 130; sun.shadow.camera.bottom = -130;
sun.shadow.bias = -0.0006;
sun.shadow.normalBias = 0.03;
scene.add(sun);
scene.add(sun.target);
const fill = new THREE.DirectionalLight(0xff7be0, 0.12);
fill.position.set(-60, 30, 80);
scene.add(fill);

// ---------- shared context ----------
const rand = createRandom(0xC0FFEE);
const state = { score: 0, wave: 0, kills: 0, time: 0, phase: 'start', paused: false, mode: 'survival', lives: 3 };
const events = createEvents();
const input = createInput(canvas);
const ctx = {
  THREE, scene, camera, renderer, canvas, clock: new THREE.Clock(false),
  input, events, state,
  rand,
  randRange: (a, b) => a + (b - a) * rand(),
  randInt: (a, b) => a + Math.floor(rand() * (b - a + 1)),
  randPick: (arr) => arr[Math.floor(rand() * arr.length)],
  clamp, lerp, damp, smoothstep,
  tmp: createScratch(),
  PALETTE,
  audio: null, particles: null, hud: null, sky: null, world: null, pickups: null, player: null, enemies: null, weapons: null, story: null,
};
window.NS = ctx; // handy for debugging in the console

// ---------- modules (order matters — see SPEC.md) ----------
function build(name, factory) {
  try {
    const t0 = performance.now();
    ctx[name] = factory(ctx);
    console.log(`[init] ${name} ${(performance.now() - t0).toFixed(0)}ms`);
  } catch (e) {
    console.error(`[init] ${name} failed`, e);
    throw e;
  }
}
build('audio', createAudio);
build('particles', createParticles);
build('hud', createHUD);
build('sky', createSky);
build('world', createWorld);
build('pickups', createPickups);
build('player', createPlayer);
build('enemies', createEnemies);
build('weapons', createWeapons);
build('story', createStory);

// Aim the sun along the sky's sun direction.
{
  const d = ctx.sky.sunDirection.clone().normalize();
  sun.position.copy(d).multiplyScalar(260);
  sun.target.position.set(0, 0, 0);
  if (ctx.sky.sunColor) sun.color.copy(ctx.sky.sunColor).lerp(new THREE.Color(0xffffff), 0.5);
}

// ---------- score ----------
events.on('enemyKilled', ({ scoreValue = 0 }) => {
  state.kills += 1;
  state.score += scoreValue;
  events.emit('score', { delta: scoreValue, total: state.score });
});
events.on('purchase', ({ cost = 0 }) => {
  state.score = Math.max(0, state.score - cost);
  events.emit('score', { delta: -cost, total: state.score });
});
events.on('pickup', ({ type, value }) => {
  if (type === 'score') {
    const v = value ?? 250;
    state.score += v;
    events.emit('score', { delta: v, total: state.score });
  }
});

// ---------- game flow ----------
const overlay = document.getElementById('overlay');
let nextWaveAt = Infinity;
let deathAt = Infinity;
let reviveAt = Infinity;                          // V13 story lives: pending auto-respawn

function startGame(mode = 'survival') {
  state.mode = mode;
  state.lives = 3;                                // V13: story mode grants three lives per run
  reviveAt = Infinity;
  state.score = 0; state.wave = 0; state.kills = 0; state.time = 0;
  state.phase = 'playing'; state.paused = false;
  runRecorded = false;
  nextWaveAt = mode === 'story' ? Infinity : 3;   // story mode has no survival waves
  deathAt = Infinity;
  ctx.story?.abort?.();
  ctx.enemies.clear();
  ctx.weapons.reset();
  // Spawn point per mode (world exposes defaultSpawn; the story spawn lives in world.story).
  const w = ctx.world;
  if (w.defaultSpawn) w.playerSpawn.copy(mode === 'story' && w.story ? w.story.spawn : w.defaultSpawn);
  ctx.player.reset();
  ctx.pickups.spawnInitial();
  ctx.hud.hideOverlays();
  ctx.hud.setCompass?.(mode === 'story');         // compass stays story-only (points at story objectives)
  ctx.hud.setMinimap?.(true);                     // V17: fog-of-war minimap runs in BOTH modes
  ctx.audio.setAmbient(true);
  events.emit('gameStart');
  if (mode === 'story') ctx.story?.begin?.();
}

function startNextWave() {
  state.wave += 1;
  nextWaveAt = Infinity;
  ctx.enemies.startWave(state.wave);
}

events.on('waveClear', () => { if (state.phase === 'playing') nextWaveAt = state.time + 6; });
events.on('storyComplete', () => {
  if (state.phase !== 'playing') return;
  state.phase = 'victory';
  ctx.audio.setJet(0);
  ctx.audio.play?.('victory');
  if (document.pointerLockElement) document.exitPointerLock();
  ctx.hud.showVictory?.({ score: state.score, kills: state.kills, time: state.time });
});
events.on('playerDied', () => { deathAt = state.time + 1.6; });

// Count overlay clicks that asked for pointer lock (not error events — the unadjustedMovement
// fallback can fire two errors per click). After repeated refusals, tell the player why.
let lockAttempts = 0;
const pausedCta = document.querySelector('#screen-paused .cta');
const pausedCtaText = pausedCta?.textContent;

// ---------- high scores (top 5 runs, localStorage) ----------
const SCORES_KEY = 'nebulaStrikeHighScores';
let runRecorded = false;
function loadScores() {
  try { const v = JSON.parse(localStorage.getItem(SCORES_KEY)); return Array.isArray(v) ? v : []; }
  catch (e) { return []; }
}
function saveScores(list) {
  try { localStorage.setItem(SCORES_KEY, JSON.stringify(list)); } catch (e) { /* private mode */ }
}
function recordRun() {
  if (runRecorded) return;
  runRecorded = true;
  if (state.mode !== 'survival') return;              // the board tracks survival runs only
  if (state.score <= 0 && state.kills <= 0) return;   // don't board instant quits
  const list = loadScores();
  list.push({ score: state.score, kills: state.kills, wave: state.wave, date: Date.now() });
  list.sort((x, y) => y.score - x.score);
  saveScores(list.slice(0, 5));
}
function renderScores() {
  const el = document.getElementById('scores-list');
  const list = loadScores();
  if (!list.length) { el.innerHTML = '<div class="score-empty">No runs logged yet</div>'; return; }
  const fmt = (d) => new Date(d).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  el.innerHTML = '<div class="score-row head"><span class="rank">#</span><span class="lbl">Points</span>'
    + '<span class="lbl">Kills</span><span class="lbl">Wave</span><span class="lbl">Date</span></div>'
    + list.map((r, i) => `<div class="score-row"><span class="rank">${i + 1}</span><span class="pts">${r.score}</span>`
      + `<span>${r.kills}</span><span>${r.wave}</span><span>${fmt(r.date)}</span></div>`).join('');
}

// ---------- quit to menu (from pause or the death screen) ----------
function quitToMenu() {
  recordRun();                                  // a quit run still counts (no-op if already recorded)
  ctx.story?.abort?.();
  ctx.hud.setCompass?.(false);
  ctx.hud.setMinimap?.(false);
  state.phase = 'start';
  state.paused = false;
  nextWaveAt = Infinity; deathAt = Infinity;
  ctx.enemies.clear();
  ctx.pickups.spawnInitial();                   // clears the field (drops-only mode places nothing)
  ctx.weapons.reset();
  ctx.player.reset();
  ctx.audio.setJet(0);
  if (document.pointerLockElement) document.exitPointerLock();
  ctx.hud.hideOverlays();
  ctx.hud.showStart();
}

function requestLock() {
  // Prefer raw (unaccelerated) mouse input; fall back to the plain call. Both can reject
  // (e.g. embedded/iframe documents), in which case the game simply stays paused.
  let p;
  try { p = canvas.requestPointerLock?.({ unadjustedMovement: true }); } catch (e) { p = null; }
  const fallback = () => { try { const q = canvas.requestPointerLock(); if (q && q.catch) q.catch(() => {}); } catch (e) { /* unsupported */ } };
  if (p && p.catch) p.catch(fallback);
}

overlay.addEventListener('click', () => {
  ctx.audio.resume();
  const startScreen = document.getElementById('screen-start');
  if (state.phase === 'start' && startScreen.classList.contains('show-scores')) {
    startScreen.classList.remove('show-scores');   // background click closes the scores view, not launch
    return;
  }
  if (state.phase === 'dead') {
    startGame(state.mode);                      // redeploy the same mode
    lockAttempts++;
    requestLock();
  } else if (state.phase === 'victory') {
    quitToMenu();
  } else if (state.phase === 'playing' && state.paused) {
    lockAttempts++;
    requestLock();
  }
  // phase 'start': the SURVIVAL / STORY buttons launch — a stray background click does nothing.
});

// Menu buttons live inside the clickable overlay — stop propagation so they don't launch/resume.
document.getElementById('btn-scores').addEventListener('click', (e) => {
  e.stopPropagation();
  renderScores();
  document.getElementById('screen-start').classList.add('show-scores');
});
document.getElementById('btn-back').addEventListener('click', (e) => {
  e.stopPropagation();
  document.getElementById('screen-start').classList.remove('show-scores');
});
document.getElementById('btn-quit').addEventListener('click', (e) => { e.stopPropagation(); quitToMenu(); });
document.getElementById('btn-victory-menu').addEventListener('click', (e) => { e.stopPropagation(); quitToMenu(); });
for (const [id, mode] of [['btn-survival', 'survival'], ['btn-story', 'story']]) {
  document.getElementById(id).addEventListener('click', (e) => {
    e.stopPropagation();
    ctx.audio.resume();
    startGame(mode);
    lockAttempts++;
    requestLock();
  });
}
document.getElementById('btn-menu').addEventListener('click', (e) => { e.stopPropagation(); quitToMenu(); });

document.addEventListener('pointerlockchange', () => {
  const locked = document.pointerLockElement === canvas;
  if (state.phase !== 'playing') return;
  if (locked) {
    lockAttempts = 0;
    if (pausedCta && pausedCtaText != null) pausedCta.textContent = pausedCtaText;
    state.paused = false;
    ctx.hud.hideOverlays();
    ctx.clock.getDelta(); // discard the pause interval
  } else {
    state.paused = true;
    ctx.hud.showPaused();
    ctx.audio.setJet(0);
  }
});
document.addEventListener('pointerlockerror', () => {
  console.warn('pointer lock error');
  // A rejected lock request fires no 'pointerlockchange', so fall back to the pause path ourselves;
  // the overlay click handler re-issues requestLock() while playing && paused.
  if (state.phase === 'playing' && document.pointerLockElement !== canvas) {
    state.paused = true;
    ctx.hud.showPaused();
    ctx.audio.setJet(0);
    if (lockAttempts >= 2 && pausedCta) pausedCta.textContent = 'Mouse capture was refused by the browser. Open this page in its own tab (or allow pointer-lock for this frame), then click to retry.';
  }
});

// ---------- resize ----------
window.addEventListener('resize', () => {
  const w = window.innerWidth, h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
});

// ---------- loop ----------
ctx.clock.start();
ctx.hud.showStart();
document.getElementById('loading')?.remove();

// One simulation step. Exposed as ctx.tick for debugging/automation (NS.tick(1/60)).
function tick(dt) {
  const playing = state.phase === 'playing' && !state.paused;
  try {
    if (playing) {
      state.time += dt;
      ctx.player.update(dt);
      ctx.weapons.update(dt);
      ctx.enemies.update(dt);
      ctx.pickups.update(dt);
      if (state.mode === 'story') ctx.story?.update?.(dt);
      if (state.time >= nextWaveAt) startNextWave();
      if (state.time >= deathAt) {
        deathAt = Infinity;
        ctx.audio.setJet(0);
        if (state.mode === 'story' && state.lives > 1) {
          // V13: burn a life — points reset, purchases/world state persist, auto-respawn at the spawn.
          state.lives -= 1;
          state.score = 0;
          events.emit('score', { delta: 0, total: 0 });
          ctx.hud.message?.('SIGNAL LOST', 3, `${state.lives} ${state.lives === 1 ? 'LIFE' : 'LIVES'} REMAINING`);
          reviveAt = state.time + 3;
        } else {
          state.phase = 'dead';
          recordRun();
          if (document.pointerLockElement) document.exitPointerLock();
          ctx.hud.showGameOver();
        }
      }
      if (state.time >= reviveAt) {
        reviveAt = Infinity;
        ctx.player.revive?.();
      }
    } else if (state.phase !== 'playing') {
      // Attract mode: slow camera orbit around the hub so the menu has a living backdrop.
      if (ctx.weapons.current?.group) ctx.weapons.current.group.visible = false;
      const t = performance.now() * 0.00008;
      camera.position.set(Math.sin(t) * 34, 14 + Math.sin(t * 2.3) * 3, Math.cos(t) * 34);
      camera.lookAt(0, 10, 0);
    }
    ctx.sky.update(dt);
    ctx.world.update(dt);
    ctx.particles.update(dt);
    ctx.audio.update(dt);
    ctx.hud.update(dt);
  } catch (e) {
    console.error(e);
  }
}

// Adaptive resolution: step the pixel ratio down when the GPU can't hold ~50 fps, back up when it has headroom.
const DPR_STEPS = [Math.min(window.devicePixelRatio, 1.5), 1.25, 1.0, 0.8];
let dprIndex = 0, frameEma = 1 / 60, slowT = 0, fastT = 0;
function applyPixelRatio(i) {
  dprIndex = Math.max(0, Math.min(DPR_STEPS.length - 1, i));
  renderer.setPixelRatio(DPR_STEPS[dprIndex]);
  const w = window.innerWidth, h = window.innerHeight;
  renderer.setSize(w, h);
  composer.setPixelRatio(DPR_STEPS[dprIndex]);
  composer.setSize(w, h);
  console.log(`[quality] pixel ratio ${DPR_STEPS[dprIndex].toFixed(2)}`);
}
function adaptQuality(rawDt) {
  frameEma += (rawDt - frameEma) * 0.05;
  if (frameEma > 1 / 48) { slowT += rawDt; fastT = 0; } else if (frameEma < 1 / 58) { fastT += rawDt; slowT = 0; } else { slowT = fastT = 0; }
  if (slowT > 2.5 && dprIndex < DPR_STEPS.length - 1) { applyPixelRatio(dprIndex + 1); slowT = 0; fastT = -20; }
  else if (fastT > 12 && dprIndex > 0) { applyPixelRatio(dprIndex - 1); fastT = 0; }
}

function frame() {
  requestAnimationFrame(frame);
  const raw = ctx.clock.getDelta();
  const dt = Math.min(raw, 0.05);
  tick(dt);
  composer.render(dt);
  input.endFrame();
  if (raw < 0.5) adaptQuality(raw);   // ignore tab-switch / pause gaps
}
ctx.tick = tick;
ctx.composer = composer; ctx.bloom = bloom; ctx.sun = sun; ctx.hemi = hemi;
requestAnimationFrame(frame);
