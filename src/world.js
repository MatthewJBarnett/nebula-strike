// world.js — "Halcyon Station": the arena for Nebula Strike.
//
// V8 adds the story zone "Foundry Approach" at x ≈ +1400 in the same scene and
// collider list (exported as `world.story`, plus `defaultSpawn`); the survival
// arena and its deterministic ctx.rand build sequence are untouched.
// V10 re-themes the story zone into an alien planet (organic mesa terrain,
// instanced bioluminescent flora, haze floor, horizon mesas) with the same
// exported contract shapes, and adds world.story.encounterPosts/guardPosts
// for the pre-spawned dormant packs.
// V11 rebuilds the ground: a continuous walkable canyon-floor layer under the
// whole story zone (lethal drops reduced to three marked chasms), strata-stair
// and hop-ledge climb-backs to every mesa group, a full collision audit
// (arches/spires/trunks/boulders collidable, horizon mesas ≥ 250 m out), a
// proper industrial camp (ramparts, catwalk ring, tower bridge, stacks, core
// pit, cargo yard) and a graphics pass (procedural rock/soil/rust textures,
// vertex tint + fake AO, dense instanced scatter, fog/hemi zone atmosphere).
// V11 art pass (screenshot review): strata banding now lives ONLY on vertical
// flanks — every walkable top (mesa/plaza caps, route decks, camp yard) splits
// off to a mottled-soil cap batch with per-mesh UV offset/rotation; the camp is
// relit (readable rust base, sub-bloom seam lights, gantry work bars, interior
// glow, still ≤ 6 PointLights); rock AO softened ~30% + zone hemi/fog ~20%
// brighter (shadowed rock reads dark violet, never black); floor soil shifted
// violet-grey; horizon mesas tinted bluer/hazier.
// V12 PHASE A ("Basin Assault"): the story zone becomes an open crater basin —
// footprint widened to x ≈ 1150–1700 / z ±220 with walkable flank floors, a
// west-rim overlook spawn (y 26, ramps + jump-pad line down), three themed
// pylon regions (NORTH spire field with updrafts + Pylon A on the tallest
// summit, SOUTH canyon warren with a ≤3.2 m tunnel building holding Pylon B,
// WEST-CENTER wreck field with Pylon C in a capital-ship hull breach), a
// toggleable camp energy barrier (`setCampBarrier`), `world.updrafts`,
// relocated vendors, stub AA-battery/seeker-nest installations with zone data,
// a flat ~55 m boss-arena yard in the camp, and per-pylon/region post tables.
// V12 PHASE B (world support for the defense layer): the AA batteries and
// seeker nests become DESTRUCTIBLE rigs (story.destroyAA / story.destroyNest
// wreck swaps in the established intact→wreck pattern, restored by
// story.resetDefenses which resetPylons also calls), the wreck-pylon LOCKDOWN
// dome around Pylon C (world.setLockdown: segmented tall AABB wall ring
// r ≈ 17 m — walls only, TOP OPEN, ~14 m high — plus an additive gold
// dome/curtain visual, hue distinct from the camp barrier's red-orange;
// default OFF), story.turretPosts (AA flanks + camp wall/tower tops) for the
// resurrected story-only turrets, and a pulsing ⚠ marker light on each AA
// tower driven by story.setAAActive(i, on) (faster pulse while firing).
// V13 (design-owner iteration 2, overrides V12 where they conflict): the AA
// battery rigs are RETIRED — the two towers survive as plain turret PERCHES
// feeding the new ~7-post story.turretPosts set (former AA towers, camp
// wall/tower tops, one per pylon approach); the wreck-pylon LOCKDOWN dome is
// DELETED outright (the pylon keeps a plain wave ambush, story-side, no walls);
// the wreck-field seeker nests become ~7 basin-wide MELEE HIVES
// (story.meleeHives + destroyMeleeHive) joined by 3 visually distinct SEEKER
// HIVES in the camp (tall violet chimney pods — story.seekerHives +
// destroySeekerHive) and 2 squat industrial FABRICATOR rigs on the factory
// aprons (story.fabricators + destroyFabricator), all restored by
// story.resetHives on the resetPylons restart path; vendors rework (Shield +
// Jet Tank at the spawn descent, Scatter at the warren tunnel mouth, Plasma on
// Pylon C's approach, Rail tucked on the spire-field flank); and the warren
// pylon building is rebuilt as a MOUNTAIN massif merged into the southern
// canyon wall — a ~4.5 m bored tunnel (3.6 m ceilings, no real flying) through
// four chambers with cover and glow-flora veins to a tall terminal pylon
// chamber under a sealed LIGHT-ONLY skylight shaft.
// V13.1: the survival arena and the story zone live under two toggleable
// groups — only the active mode's zone renders (menu/attract shows the arena;
// shared sky/lights stay; colliders are visibility-independent).
// V15 (audit-driven polish, story zone only): collision-audit fixes — stepped
// inset flank tiers on every mesa/ledge (cap chamfer, strata band, flaring
// root), banded sRock hulls, camp-mesa flank tiers + band boxes, collidable
// camp curb strips (the audited pass-through classes); the Rail vendor
// re-placed probe-verified on open floor; a build-time spot-audit helper
// (console.warns on any buried/blocked vendor, turret post or hive);
// story.turretPosts grown 7 → 13; an organic seeded scatter pass (~72 varied
// collidable features via rejection sampling, no grids/rings); three ripper
// hives inside the warren massif chambers; and warren-interior visual fixes
// (ceiling/wall-top glow veins + 2 more PointLights ≤ the 10-light budget,
// soft gradient skylight panes, RTILE strata UVs on interior walls, toned
// interior glow flora).
//
// Everything is procedural. The station is built from AXIS-ALIGNED boxes and
// cylinders so the Box3 colliders match the visuals; anything rotated is decor
// only (no collider). Static geometry is merged per material into a handful of
// draw calls (BufferGeometryUtils.mergeGeometries); repeated things (crystal
// shards) are InstancedMeshes. Total draw calls ≈ 30.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const TILE = 4;            // metres per repeat of the panel texture
const RISER = 0.45;        // stair riser height (player step-up is 0.5)
const PAD_IMPULSE = 22;    // jump pad launch speed (m/s)
const KILL_Y = -30;
const RING_A = { r: 38, y: 36, tilt: 0.35 };   // the two big rotating decor rings
const RING_B = { r: 52, y: 52, tilt: -0.25 };

// ---- module-level scratch (no per-frame allocations) ----
const UP = new THREE.Vector3(0, 1, 0);
const _ray = new THREE.Ray();
const _rayBox = new THREE.Box3();
const _hit = new THREE.Vector3();
const _best = new THREE.Vector3();
const _end = new THREE.Vector3();
const _res = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0 };   // shared raycast result — valid only until the next raycast() call; callers must consume or copy immediately
const _closest = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();
const _c1 = new THREE.Color();
const _c2 = new THREE.Color();

// Integer hash → [0,1). Used to jitter rock vertices consistently across duplicated verts.
function hash3(x, y, z, seed) {
  let n = (Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791) ^ (seed | 0)) | 0;
  n = Math.imul(n ^ (n >>> 13), 0x5bd1e995);
  n ^= n >>> 15;
  return (n >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// Procedural panel texture: dark hull with thin lighter seams, rivets, vents.
// ---------------------------------------------------------------------------
function makePanelTexture(renderer, rand) {
  const S = 512, CELL = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#1b2030';
  g.fillRect(0, 0, S, S);
  // grime / tonal variation
  for (let i = 0; i < 700; i++) {
    const v = rand() < 0.5 ? 0 : 255;
    g.fillStyle = `rgba(${v},${v},${v},${(0.02 + rand() * 0.035).toFixed(3)})`;
    g.fillRect(rand() * S, rand() * S, 2 + rand() * 22, 2 + rand() * 22);
  }
  for (let cy = 0; cy < 4; cy++) {
    for (let cx = 0; cx < 4; cx++) {
      const x0 = cx * CELL, y0 = cy * CELL;
      const roll = rand();
      if (roll < 0.3) { g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x0, y0, CELL, CELL); }
      else if (roll < 0.45) { g.fillStyle = 'rgba(120,150,200,0.05)'; g.fillRect(x0, y0, CELL, CELL); }
      // sub-panel seams
      if (rand() < 0.5) {
        g.fillStyle = '#232a3a';
        g.fillRect(x0 + CELL / 2 - 1, y0, 2, CELL);
        if (rand() < 0.6) g.fillRect(x0, y0 + CELL / 2 - 1, CELL, 2);
      }
      // vent slats
      if (rand() < 0.25) {
        g.fillStyle = '#12161f';
        for (let k = 0; k < 5; k++) g.fillRect(x0 + 28, y0 + 34 + k * 12, CELL - 56, 4);
      }
      // rivets
      g.fillStyle = '#3b4356';
      for (const [rx, ry] of [[9, 9], [CELL - 12, 9], [9, CELL - 12], [CELL - 12, CELL - 12]]) g.fillRect(x0 + rx, y0 + ry, 3, 3);
    }
  }
  // main seams with a bevel highlight
  g.fillStyle = '#2b3346';
  for (let i = 0; i <= 4; i++) { g.fillRect(i * CELL - 2, 0, 4, S); g.fillRect(0, i * CELL - 2, S, 4); }
  g.fillStyle = '#39425a';
  for (let i = 0; i <= 4; i++) { g.fillRect(i * CELL - 2, 0, 1, S); g.fillRect(0, i * CELL - 2, S, 1); }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() ?? 1);
  tex.needsUpdate = true;
  return tex;
}

// Shared tail for the V11 story-zone CanvasTextures (sRGB + repeat, per spec §4).
function finishTex(c, renderer) {
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() ?? 1);
  tex.needsUpdate = true;
  return tex;
}

// V11 §4: layered-noise rock texture with horizontal strata banding. Drawn in
// near-greyscale (faint hue) so the per-material colours + per-vertex tint/AO
// supply the violet/teal palette without doubling up.
function makeRockTexture(renderer, rnd) {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#8d8794';
  g.fillRect(0, 0, S, S);
  // strata bands (soft value steps, slight warm/cool alternation)
  let y = 0, k = 0;
  while (y < S) {
    const h = 8 + Math.floor(rnd() * 26);
    const v = 118 + Math.floor(rnd() * 60);
    const warm = k % 2 === 0;
    g.fillStyle = `rgba(${v + (warm ? 8 : -6)},${v - 2},${v + (warm ? -4 : 10)},${(0.55 + rnd() * 0.3).toFixed(2)})`;
    g.fillRect(0, y, S, h);
    // band-edge shadow line (bevel-ish strata lips)
    g.fillStyle = 'rgba(20,16,30,0.35)';
    g.fillRect(0, y + h - 2, S, 2);
    g.fillStyle = 'rgba(255,250,240,0.10)';
    g.fillRect(0, y, S, 1);
    y += h; k++;
  }
  // mottled noise
  for (let i = 0; i < 1500; i++) {
    const v = rnd() < 0.5 ? 0 : 255;
    g.fillStyle = `rgba(${v},${v},${v},${(0.02 + rnd() * 0.05).toFixed(3)})`;
    g.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 4, 1 + rnd() * 3);
  }
  // jagged vertical crack seams
  g.fillStyle = 'rgba(12,8,20,0.45)';
  for (let i = 0; i < 10; i++) {
    let cx = rnd() * S, cy = 0;
    while (cy < S) {
      const seg = 8 + rnd() * 20;
      g.fillRect(cx, cy, 1.5, seg);
      cy += seg; cx += (rnd() - 0.5) * 10;
    }
  }
  return finishTex(c, renderer);
}

// V11 §4: mottled alien-soil floor texture (+ separate emissive speckle map so
// the faint luminous flecks actually glow through the standard material).
function makeSoilTexture(renderer, rnd) {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#8e8896';   // V11 art pass: violet-grey base (was grey-green)
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 260; i++) {   // large soft mottles
    const x = rnd() * S, y2 = rnd() * S, r = 8 + rnd() * 34;
    const v = 105 + Math.floor(rnd() * 70);
    const gr = g.createRadialGradient(x, y2, 0, x, y2, r);
    gr.addColorStop(0, `rgba(${v + 2},${v - 8},${v + 8},0.30)`);
    gr.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y2, r, 0, 6.3); g.fill();
  }
  for (let i = 0; i < 2400; i++) {  // grit
    const v = rnd() < 0.55 ? 0 : 255;
    g.fillStyle = `rgba(${v},${v},${v},${(0.03 + rnd() * 0.06).toFixed(3)})`;
    g.fillRect(rnd() * S, rnd() * S, 1 + rnd() * 2.5, 1 + rnd() * 2.5);
  }
  for (let i = 0; i < 26; i++) {    // dry crack lines
    g.fillStyle = 'rgba(18,20,26,0.30)';
    let cx = rnd() * S, cy = rnd() * S;
    for (let s = 0; s < 6; s++) { g.fillRect(cx, cy, 6 + rnd() * 14, 1.2); cx += 6 + rnd() * 14; cy += (rnd() - 0.5) * 8; }
  }
  const e = document.createElement('canvas');   // emissive speckles
  e.width = e.height = S;
  const ge = e.getContext('2d');
  ge.fillStyle = '#000000';
  ge.fillRect(0, 0, S, S);
  for (let i = 0; i < 150; i++) {
    const x = rnd() * S, y2 = rnd() * S, r = 0.8 + rnd() * 1.8;
    ge.fillStyle = rnd() < 0.6 ? 'rgba(120,255,214,0.9)' : 'rgba(170,255,120,0.85)';
    ge.beginPath(); ge.arc(x, y2, r, 0, 6.3); ge.fill();
  }
  return { map: finishTex(c, renderer), emissive: finishTex(e, renderer) };
}

// V11 §4: darker / rustier metal-panel variant for the enemy camp. Art pass:
// lifted to a visibly textured dark rust (≈#382e2a base) so the camp never
// reads as unlit black slabs; grime/seam values raised to stay readable.
function makeRustTexture(renderer, rnd) {
  const S = 512, CELL = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#382e2a';
  g.fillRect(0, 0, S, S);
  for (let i = 0; i < 600; i++) {
    const v = rnd() < 0.5 ? 0 : 255;
    g.fillStyle = `rgba(${v},${v},${v},${(0.02 + rnd() * 0.04).toFixed(3)})`;
    g.fillRect(rnd() * S, rnd() * S, 2 + rnd() * 20, 2 + rnd() * 20);
  }
  for (let cy = 0; cy < 4; cy++) {
    for (let cx = 0; cx < 4; cx++) {
      const x0 = cx * CELL, y0 = cy * CELL;
      if (rnd() < 0.35) { g.fillStyle = 'rgba(0,0,0,0.14)'; g.fillRect(x0, y0, CELL, CELL); }
      if (rnd() < 0.5) {
        g.fillStyle = '#453931';
        g.fillRect(x0 + CELL / 2 - 1, y0, 2, CELL);
      }
      if (rnd() < 0.3) {   // vent slats
        g.fillStyle = '#1c1512';
        for (let k = 0; k < 5; k++) g.fillRect(x0 + 28, y0 + 34 + k * 12, CELL - 56, 4);
      }
      g.fillStyle = '#61544a';
      for (const [rx, ry] of [[9, 9], [CELL - 12, 9], [9, CELL - 12], [CELL - 12, CELL - 12]]) g.fillRect(x0 + rx, y0 + ry, 3, 3);
    }
  }
  // rust blooms — streaked radial stains dripping downward
  for (let i = 0; i < 40; i++) {
    const x = rnd() * S, y2 = rnd() * S, r = 8 + rnd() * 30;
    const gr = g.createRadialGradient(x, y2, 0, x, y2, r);
    gr.addColorStop(0, `rgba(${165 + rnd() * 60},${70 + rnd() * 30},24,${(0.22 + rnd() * 0.22).toFixed(2)})`);
    gr.addColorStop(1, 'rgba(80,30,10,0)');
    g.fillStyle = gr;
    g.beginPath(); g.arc(x, y2, r, 0, 6.3); g.fill();
    if (rnd() < 0.7) { g.fillStyle = 'rgba(150,66,20,0.18)'; g.fillRect(x - 1.5, y2, 3, r * (1.5 + rnd() * 2)); }
  }
  // main seams
  g.fillStyle = '#4a3c33';
  for (let i = 0; i <= 4; i++) { g.fillRect(i * CELL - 2, 0, 4, S); g.fillRect(0, i * CELL - 2, S, 4); }
  return finishTex(c, renderer);
}

// ---------------------------------------------------------------------------
// Tiny procedural environment map (PMREM) so the metals have something to
// reflect. Assigned only to this module's materials, not to scene.environment.
// ---------------------------------------------------------------------------
function makeEnvMap(ctx) {
  try {
    if (!ctx.renderer) return null;
    const pmrem = new THREE.PMREMGenerator(ctx.renderer);
    const s = new THREE.Scene();
    const geo = new THREE.SphereGeometry(100, 24, 12);
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const top = new THREE.Color(0x3a66d0), mid = new THREE.Color(0x3a1a70), bot = new THREE.Color(0x6a1850);
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const t = pos.getY(i) / 100;
      if (t >= 0) tmp.lerpColors(mid, top, t); else tmp.lerpColors(mid, bot, -t);
      col[i * 3] = tmp.r; col[i * 3 + 1] = tmp.g; col[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const dome = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
    s.add(dome);
    const sunDir = ctx.sky?.sunDirection ? ctx.sky.sunDirection.clone() : new THREE.Vector3(0.45, 0.38, -0.8);
    if (sunDir.lengthSq() > 1e-6) sunDir.normalize(); else sunDir.set(0, 1, 0);
    const blobs = [
      [sunDir.clone().multiplyScalar(80), 6, new THREE.Color(6, 5, 4)],
      [new THREE.Vector3(-60, 10, 50), 24, new THREE.Color(1.2, 0.3, 1.0)],
      [new THREE.Vector3(50, -15, 45), 20, new THREE.Color(0.2, 1.0, 1.2)],
      [new THREE.Vector3(20, 40, -60), 18, new THREE.Color(1.1, 0.5, 0.2)],
    ];
    for (const [p, r, color] of blobs) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color }));
      m.position.copy(p);
      s.add(m);
    }
    const rt = pmrem.fromScene(s, 0.035);
    pmrem.dispose();
    s.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    return rt.texture;
  } catch (e) {
    console.warn('[world] env map unavailable', e);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Holographic panel shader (additive, animated; all panels merged into one mesh
// with per-vertex colour + phase attributes so they differ without extra draws).
// ---------------------------------------------------------------------------
const HOLO_VERT = /* glsl */`
  attribute vec3 hcolor;
  attribute float phase;
  varying vec2 vUv; varying vec3 vColor; varying float vPhase;
  void main() {
    vUv = uv; vColor = hcolor; vPhase = phase;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const HOLO_FRAG = /* glsl */`
  precision highp float;
  uniform float time;
  varying vec2 vUv; varying vec3 vColor; varying float vPhase;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  void main() {
    vec2 uv = vUv;
    float t = time * 0.9 + vPhase;
    vec2 b = min(uv, 1.0 - uv);
    float frame = 1.0 - smoothstep(0.012, 0.03, min(b.x, b.y));
    vec2 g = abs(fract(uv * vec2(10.0, 6.0)) - 0.5);
    float gm = max(g.x, g.y);
    float grid = 1.0 - smoothstep(0.44, 0.48, gm);
    vec2 cell = floor(vec2(uv.x * 10.0, uv.y * 6.0 - t * 1.2));
    float blk = step(0.62, hash(cell + vec2(0.0, floor(t * 2.0) * 0.13)));
    blk *= 1.0 - smoothstep(0.30, 0.36, gm);
    float sw = fract(t * 0.35);
    float sweep = smoothstep(0.08, 0.0, abs(uv.y - sw)) * 0.9;
    float scan = 0.85 + 0.15 * sin(uv.y * 120.0 + t * 8.0);
    float fl = 0.9 + 0.1 * hash(vec2(floor(t * 24.0), 1.0));
    float a = (0.10 + grid * 0.25 + blk * 0.55 + frame * 1.0 + sweep) * scan * fl;
    a *= smoothstep(0.0, 0.02, b.x) * smoothstep(0.0, 0.02, b.y);
    gl_FragColor = vec4(vColor * a * 1.8, 1.0);
  }`;

// ===========================================================================
export function createWorld(ctx) {
  const { scene, PALETTE } = ctx;
  const rand = ctx.rand;
  const R = (a, b) => a + (b - a) * rand();
  const RI = (a, b) => a + Math.floor(rand() * (b - a + 1));

  const group = new THREE.Group();
  group.name = 'HalcyonStation';
  scene.add(group);
  // V13.1 per-mode zone visibility: every visual belongs to one of two
  // toggleable subgroups — the survival arena or the story zone. Shared
  // sky/lights live outside world.js, and colliders are never parented here,
  // so toggling visibility affects rendering only.
  const arenaGroup = new THREE.Group();
  arenaGroup.name = 'survivalArena';
  group.add(arenaGroup);
  const storyGroup = new THREE.Group();
  storyGroup.name = 'storyZone';
  group.add(storyGroup);
  let addTarget = arenaGroup;   // builder helpers add meshes here; the story build switches it

  const colliders = [];
  const jumpPads = [];
  const pickupSpots = [];
  const turretSpots = [];
  const enemySpawns = [];
  const spinners = [];      // { obj, speed } — rotated in update()
  const bobbers = [];       // { obj, baseY, amp, rate, phase }

  // ---------------- materials ----------------
  const panelTex = makePanelTexture(ctx.renderer, rand);
  const envMap = makeEnvMap(ctx);
  // Dark metal (#1b2030 comes from the panel map). Metalness a touch under the
  // spec's .85 so the panel pattern still reads without a real environment.
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: panelTex, metalness: 0.78, roughness: 0.5, envMap, envMapIntensity: 0.5,
  });
  const hullMat = new THREE.MeshStandardMaterial({
    color: 0xd0dcf0, map: panelTex, metalness: 0.65, roughness: 0.55, envMap, envMapIntensity: 0.45,
  });
  const rockMat = new THREE.MeshStandardMaterial({
    color: 0x2b2634, metalness: 0.1, roughness: 0.95, flatShading: true, envMap, envMapIntensity: 0.25,
  });
  const trims = {};
  for (const name of ['cyan', 'magenta', 'orange', 'violet', 'lime', 'gold']) {
    const hex = PALETTE[name];
    trims[name] = new THREE.MeshStandardMaterial({
      color: hex, emissive: hex, emissiveIntensity: 2.5, metalness: 0.3, roughness: 0.45,
    });
  }
  const padMat = new THREE.MeshStandardMaterial({
    color: 0x06313b, emissive: PALETTE.cyan, emissiveIntensity: 2.5, metalness: 0.2, roughness: 0.3,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: 0x9ff8ff, emissiveIntensity: 4, roughness: 0.3, metalness: 0,
  });
  // Crystals. NOTE: transmission is deliberately 0 — any transmission > 0 makes
  // three render a full extra "transmission pass" of all opaque objects (incl.
  // the expensive sky shader) every frame. Clearcoat + emissive gives the look.
  const crystalMat = (hex, tint) => new THREE.MeshPhysicalMaterial({
    color: tint, emissive: hex, emissiveIntensity: 1.6, roughness: 0.15, metalness: 0,
    transmission: 0, clearcoat: 1, clearcoatRoughness: 0.08, envMap, envMapIntensity: 1.2, flatShading: true,
  });
  const shardMats = { violet: crystalMat(PALETTE.violet, 0x3a2a80), cyan: crystalMat(PALETTE.cyan, 0x1a5a70) };
  const holoMat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 } },
    vertexShader: HOLO_VERT, fragmentShader: HOLO_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });

  // ---------------- geometry batches (merged at finalize) ----------------
  const batches = new Map();
  const defBatch = (key, material, cast = false, receive = false) => batches.set(key, { material, geoms: [], cast, receive });
  defBatch('metal', metalMat, true, true);
  defBatch('hull', hullMat, true, true);
  defBatch('rock', rockMat, true, true);          // non-indexed batch (polyhedra only)
  for (const k of Object.keys(trims)) defBatch('trim_' + k, trims[k]);
  defBatch('pad', padMat);
  const push = (key, geo) => { const b = batches.get(key); if (b) b.geoms.push(geo); else geo.dispose(); };

  const shardMatrices = { violet: [], cyan: [] };  // crystal shards (instanced)
  const holoGeoms = [];

  // ---------------- low-level helpers ----------------
  function addCollider(x0, y0, z0, x1, y1, z1) {
    colliders.push(new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)));
  }

  // BoxGeometry with UVs scaled so the panel texture tiles every TILE metres.
  function boxGeo(w, h, d) {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv;
    const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];   // px,nx,py,ny,pz,nz
    for (let f = 0; f < 6; f++) {
      const su = dims[f][0] / TILE, sv = dims[f][1] / TILE;
      for (let k = 0; k < 4; k++) { const i = f * 4 + k; uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv); }
    }
    return g;
  }

  // CylinderGeometry with torso/cap UVs scaled to the TILE size.
  function cylGeo(rTop, rBot, h, seg = 32) {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1);
    const uv = g.attributes.uv;
    const torso = (seg + 1) * 2;
    const rMax = Math.max(rTop, rBot);
    for (let i = 0; i < uv.count; i++) {
      if (i < torso) uv.setXY(i, uv.getX(i) * (2 * Math.PI * rMax / TILE), uv.getY(i) * (h / TILE));
      else uv.setXY(i, uv.getX(i) * (2 * rMax / TILE), uv.getY(i) * (2 * rMax / TILE));
    }
    return g;
  }

  // Axis-aligned box (centre x,y,z). Collides by default.
  function addBox(x, y, z, w, h, d, key, { collide = true } = {}) {
    const g = boxGeo(w, h, d);
    g.translate(x, y, z);
    push(key, g);
    if (collide) addCollider(x - w / 2, y - h / 2, z - d / 2, x + w / 2, y + h / 2, z + d / 2);
  }

  // Disc collider: K axis-aligned rectangles inscribed in the circle (corners on
  // the circle, slightly scaled so the stair-step edge straddles the rim).
  // Approximation error ≈ ±4 % of r (±1 m on the hub, ±0.3 m on small pads).
  function addDiscColliders(cx, y0, y1, cz, r, K) {
    const dth = (Math.PI / 2) / K;
    const ta = Math.PI / 4 - dth / 2, tb = Math.PI / 4 + dth / 2;
    const under = 1 - Math.sqrt(Math.cos(tb) ** 2 + Math.sin(ta) ** 2);
    const s = 1 + under * 0.5;
    for (let k = 0; k < K; k++) {
      const th = (k + 0.5) * dth;
      const hx = r * s * Math.cos(th), hz = r * s * Math.sin(th);
      addCollider(cx - hx, y0, cz - hz, cx + hx, y1, cz + hz);
    }
  }

  // Vertical cylinder (centre x,y,z). Collider: disc approximation when K > 0, else one inset AABB.
  function addCyl(x, y, z, rTop, rBot, h, key, { collide = true, K = 0, seg = 32 } = {}) {
    const g = cylGeo(rTop, rBot, h, seg);
    g.translate(x, y, z);
    push(key, g);
    if (!collide) return;
    const r = Math.max(rTop, rBot);
    if (K > 0) addDiscColliders(x, y - h / 2, y + h / 2, z, r, K);
    else addCollider(x - r * 0.85, y - h / 2, z - r * 0.85, x + r * 0.85, y + h / 2, z + r * 0.85);
  }

  // Flat (horizontal) torus ring — decor, no collider.
  function addFlatRing(cx, y, cz, r, tube, key, seg = 64) {
    const g = new THREE.TorusGeometry(r, tube, 6, seg);
    g.rotateX(Math.PI / 2);
    g.translate(cx, y, cz);
    push(key, g);
  }

  // Thin rotated strip between two floor points — decor (conduits), no collider.
  function addStrip(x0, z0, x1, z1, y, w, h, key) {
    const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz);
    if (len < 0.01) return;
    const g = new THREE.BoxGeometry(w, h, len);
    g.rotateY(Math.atan2(dx, dz));
    g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
    push(key, g);
  }

  // Straight flight of stairs: stacked slabs (each slab runs from its riser to the
  // end of the flight, so the wedge is solid underneath). axis 'x'|'z', dir ±1.
  function addStairs(sx, sz, y0, axis, dir, length, y1, width, trimKey) {
    const rise = y1 - y0;
    const n = Math.max(1, Math.ceil(Math.abs(rise) / RISER));
    const riser = rise / n, tread = length / n;
    const ax = axis === 'x';
    for (let i = 0; i < n; i++) {
      const top = y0 + (i + 1) * riser;
      const from = i * tread, len = length - from, mid = from + len / 2;
      if (ax) addBox(sx + dir * mid, top - riser / 2, sz, len, riser, width, 'metal');
      else addBox(sx, top - riser / 2, sz + dir * mid, width, riser, len, 'metal');
      // nosing light strip on every 2nd step
      if (i % 2 === 0) {
        const f = from + 0.08;
        if (ax) addBox(sx + dir * f, top + 0.02, sz, 0.12, 0.05, width - 0.3, trimKey, { collide: false });
        else addBox(sx, top + 0.02, sz + dir * f, width - 0.3, 0.05, 0.12, trimKey, { collide: false });
      }
    }
    // support pylon under the middle of the flight (decor)
    const mx = ax ? sx + dir * length * 0.5 : sx, mz = ax ? sz : sz + dir * length * 0.5;
    addBox(mx, y0 - 3, mz, 0.8, 6, 0.8, 'hull', { collide: false });
    addArch(sx + (ax ? dir * 1.2 : 0), y0, sz + (ax ? 0 : dir * 1.2), width * 0.8, ax, 'trim_magenta');
  }

  // Half-torus arch standing across a path (decor).
  function addArch(x, y, z, radius, alongX, key) {
    const g = new THREE.TorusGeometry(radius, 0.2, 8, 28, Math.PI);
    if (alongX) g.rotateY(Math.PI / 2);
    g.translate(x, y, z);
    push(key, g);
  }

  // Flat bridge between two points sharing x or z (axis-aligned).
  function addBridge(ax, az, bx, bz, y, width, trimKey) {
    const alongX = Math.abs(bx - ax) > Math.abs(bz - az);
    const len = alongX ? Math.abs(bx - ax) : Math.abs(bz - az);
    const cx = (ax + bx) / 2, cz = (az + bz) / 2;
    const w2 = width / 2 - 0.1;
    if (alongX) {
      addBox(cx, y - 0.3, cz, len, 0.6, width, 'metal');
      addBox(cx, y + 0.04, cz - w2, len, 0.08, 0.16, trimKey, { collide: false });
      addBox(cx, y + 0.04, cz + w2, len, 0.08, 0.16, trimKey, { collide: false });
      for (let x = Math.min(ax, bx) + 4; x < Math.max(ax, bx) - 2; x += 8) addBox(x, y - 1.2, cz, 0.6, 1.4, width * 0.6, 'hull', { collide: false });
    } else {
      addBox(cx, y - 0.3, cz, width, 0.6, len, 'metal');
      addBox(cx - w2, y + 0.04, cz, 0.16, 0.08, len, trimKey, { collide: false });
      addBox(cx + w2, y + 0.04, cz, 0.16, 0.08, len, trimKey, { collide: false });
      for (let z = Math.min(az, bz) + 4; z < Math.max(az, bz) - 2; z += 8) addBox(cx, y - 1.2, z, width * 0.6, 1.4, 0.6, 'hull', { collide: false });
    }
  }

  // Round platform: tapered disc + glowing rim + pedestal with thruster glow.
  function addDisc(cx, top, cz, r, { thick = 2.2, rim = 'trim_cyan', inner = 'trim_magenta', pedestal = true, K = 0, seg = 48 } = {}) {
    const g = cylGeo(r, r * 0.94, thick, seg);
    g.translate(cx, top - thick / 2, cz);
    push('metal', g);
    addDiscColliders(cx, top - thick, top, cz, r, K || Math.max(6, Math.min(16, Math.round(r / 1.5))));
    addFlatRing(cx, top + 0.06, cz, r - 0.05, 0.22, rim, seg);
    addFlatRing(cx, top + 0.04, cz, r * 0.55, 0.1, inner, seg);
    addFlatRing(cx, top - thick * 0.5, cz, r * 0.985, 0.12, inner, seg);
    if (pedestal) {
      const pr = r * 0.42, ph = 5;
      addCyl(cx, top - thick - ph / 2, cz, pr, pr * 0.8, ph, 'hull', { seg: 24 });
      const tg = cylGeo(pr * 0.6, pr * 0.6, 0.4, 20);
      tg.translate(cx, top - thick - ph - 0.2, cz);
      push('trim_orange', tg);
    }
    return { x: cx, y: top, z: cz, r };
  }

  // Square platform with edge light strips.
  function addSquare(cx, top, cz, half, { thick = 2.2, trim = 'trim_cyan' } = {}) {
    addBox(cx, top - thick / 2, cz, half * 2, thick, half * 2, 'metal');
    const e = half - 0.1;
    addBox(cx, top + 0.04, cz - e, half * 2, 0.08, 0.16, trim, { collide: false });
    addBox(cx, top + 0.04, cz + e, half * 2, 0.08, 0.16, trim, { collide: false });
    addBox(cx - e, top + 0.04, cz, 0.16, 0.08, half * 2, trim, { collide: false });
    addBox(cx + e, top + 0.04, cz, 0.16, 0.08, half * 2, trim, { collide: false });
    const pr = half * 0.5, ph = 5;
    addCyl(cx, top - thick - ph / 2, cz, pr, pr * 0.8, ph, 'hull', { seg: 24 });
    addBox(cx, top - thick - ph - 0.2, cz, pr, 0.4, pr, 'trim_orange', { collide: false });
    return { x: cx, y: top, z: cz, r: half };
  }

  // Jump pad: solid base + pulsing glow disc; entry position = top surface.
  // V12: optional per-pad impulse (the basin's pad launch lines run hotter).
  function addJumpPad(x, top, z, impulse = PAD_IMPULSE) {
    // V13.1: pads exist in both zones — their merged geometry must land in the
    // active zone's batches so the visibility toggle carries them along.
    const inStoryBuild = addTarget === storyGroup;
    addCyl(x, top + 0.15, z, 1.8, 1.9, 0.3, inStoryBuild ? 's_hull' : 'hull', { seg: 28 });
    const g = cylGeo(1.5, 1.5, 0.12, 28);
    g.translate(x, top + 0.36, z);
    push(inStoryBuild ? 's_pad' : 'pad', g);
    const padTop = top + 0.42;
    addCollider(x - 1.4, top + 0.3, z - 1.4, x + 1.4, padTop, z + 1.4);   // the glow disc is what you stand on
    const pivot = new THREE.Group();
    pivot.position.set(x, padTop + 0.7, z);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.07, 6, 40), trims.cyan);
    ring.rotation.x = Math.PI / 2 + 0.22;
    pivot.add(ring);
    addTarget.add(pivot);
    spinners.push({ obj: pivot, speed: 1.6 });
    bobbers.push({ obj: pivot, baseY: padTop + 0.7, amp: 0.15, rate: 2.5, phase: rand() * 6.28 });
    jumpPads.push({ position: new THREE.Vector3(x, padTop, z), radius: 1.8, impulse });
  }

  function addMast(x, yBase, z, h, tipKey) {
    addBox(x, yBase + h / 2, z, 0.35, h, 0.35, 'hull');
    addBox(x, yBase + h * 0.7, z, 2.4, 0.12, 0.12, 'hull', { collide: false });
    addBox(x, yBase + h * 0.85, z, 0.12, 0.12, 1.6, 'hull', { collide: false });
    const tip = new THREE.SphereGeometry(0.32, 10, 8);
    tip.translate(x, yBase + h + 0.2, z);
    push(tipKey, tip);
  }

  // Holographic panel facing (dx, dz). Decor, no collider.
  function addHolo(x, y, z, w, h, dx, dz, hex, phase) {
    const g = new THREE.PlaneGeometry(w, h);
    const n = g.attributes.position.count;
    const cArr = new Float32Array(n * 3), pArr = new Float32Array(n);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { cArr[i * 3] = c.r; cArr[i * 3 + 1] = c.g; cArr[i * 3 + 2] = c.b; pArr[i] = phase; }
    g.setAttribute('hcolor', new THREE.BufferAttribute(cArr, 3));
    g.setAttribute('phase', new THREE.BufferAttribute(pArr, 1));
    g.rotateY(Math.atan2(dx, dz));
    g.translate(x, y, z);
    holoGeoms.push(g);
  }

  // Crystal asteroid: jittered dodecahedron rock + instanced octahedron shards.
  function addAsteroid(x, y, z, r) {
    const seed = RI(1, 1e9);
    const g = new THREE.DodecahedronGeometry(r, 1);   // non-indexed → 'rock' batch only
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      const h = hash3(Math.round(px * 100), Math.round(py * 100), Math.round(pz * 100), seed);
      const sc = 0.78 + 0.42 * h;
      pos.setXYZ(i, px * sc, py * sc, pz * sc);
    }
    g.computeVertexNormals();
    _m.makeRotationFromEuler(new THREE.Euler(R(0, 6.28), R(0, 6.28), R(0, 6.28)));
    g.applyMatrix4(_m);
    g.translate(x, y, z);
    g.computeBoundingBox();
    const bb = g.boundingBox;
    _p.addVectors(bb.min, bb.max).multiplyScalar(0.5);
    _s.subVectors(bb.max, bb.min).multiplyScalar(0.8);
    colliders.push(new THREE.Box3().setFromCenterAndSize(_p, _s));
    push('rock', g);
    // shards
    const n = RI(3, 7);
    for (let i = 0; i < n; i++) {
      const u = R(-1, 1), ph = R(0, 6.28), sr = Math.sqrt(1 - u * u);
      _d.set(sr * Math.cos(ph), u, sr * Math.sin(ph));
      _p.set(x, y, z).addScaledVector(_d, r * 0.78);
      _q.setFromUnitVectors(UP, _d);
      _q2.setFromAxisAngle(UP, R(0, 6.28));
      _q.multiply(_q2);
      const s = R(0.35, 0.9) * (r / 4);
      _m.compose(_p, _q, _s.set(s, s * R(2.0, 3.8), s));
      shardMatrices[rand() < 0.6 ? 'violet' : 'cyan'].push(_m.clone());
    }
  }

  // Large slowly-rotating decor ring (tilted torus + pods) around the spire.
  function addBigRing({ r, y, tilt }, tube, key, speed, pods) {
    const pivot = new THREE.Group();
    pivot.position.set(0, y, 0);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 10, 160), trims[key]);
    ring.rotation.x = Math.PI / 2 + tilt;
    ring.castShadow = true;
    pivot.add(ring);
    const geoms = [];
    for (let i = 0; i < pods; i++) {
      const a = (i / pods) * Math.PI * 2;
      const g = boxGeo(2.4, 1.6, 3.2);
      g.rotateZ(a + Math.PI / 2);
      g.translate(Math.cos(a) * r, Math.sin(a) * r, 0);
      geoms.push(g);
    }
    const podMesh = new THREE.Mesh(mergeGeometries(geoms, false), hullMat);
    geoms.forEach((g) => g.dispose());
    podMesh.rotation.x = ring.rotation.x;
    podMesh.castShadow = true;
    pivot.add(podMesh);
    addTarget.add(pivot);
    spinners.push({ obj: pivot, speed });
  }

  // ======================= BUILD THE STATION =======================
  const reserved = [];   // hub floor points crates must avoid
  const reserve = (x, z, rr) => reserved.push({ x, z, r: rr });

  // ---- Central hub: disc r26 at y=0 ----
  addDisc(0, 0, 0, 26, { thick: 3, pedestal: false, K: 16, seg: 72 });
  addFlatRing(0, 0.04, 0, 10, 0.1, 'trim_magenta', 72);
  addFlatRing(0, 0.04, 0, 17.5, 0.1, 'trim_cyan', 72);
  for (let k = 0; k < 8; k++) {   // radial conduits between the stair lanes
    const a = k * Math.PI / 4 + Math.PI / 8;
    addStrip(Math.cos(a) * 9, Math.sin(a) * 9, Math.cos(a) * 24.5, Math.sin(a) * 24.5, 0.04, 0.16, 0.06, k % 2 ? 'trim_cyan' : 'trim_magenta');
  }
  // underside: stacked hull cylinders + keel
  addCyl(0, -6, 0, 20, 18.5, 6, 'hull', { seg: 48 });
  addCyl(0, -13, 0, 13, 10.5, 8, 'hull', { seg: 36 });
  addBox(0, -26, 0, 6, 18, 6, 'hull');
  addFlatRing(0, -3.3, 0, 20.6, 0.25, 'trim_orange', 72);
  addCyl(0, -35.2, 0, 2.6, 2.6, 0.4, 'trim_orange', { collide: false, seg: 20 });
  // pillars with light caps
  for (let k = 0; k < 6; k++) {
    const a = Math.PI / 6 + k * Math.PI / 3;
    const x = Math.cos(a) * 21, z = Math.sin(a) * 21;
    addBox(x, 2.75, z, 1.5, 5.5, 1.5, 'hull');
    addBox(x, 5.65, z, 1.9, 0.2, 1.9, k % 2 ? 'trim_cyan' : 'trim_orange', { collide: false });
    reserve(x, z, 2.2);
  }

  // ---- Central spire (~70 m) ----
  addBox(0, 0.225, 0, 16, 0.45, 16, 'hull');      // ziggurat base steps
  addBox(0, 0.675, 0, 13, 0.45, 13, 'hull');
  addBox(0, 1.125, 0, 10.5, 0.45, 10.5, 'hull');
  reserve(0, 0, 10);
  const sections = [[4.5, 1.35, 13], [3.75, 13, 30], [3.0, 30, 48], [2.3, 48, 64], [1.5, 64, 71]];
  sections.forEach(([hw, y0, y1], i) => {
    addBox(0, (y0 + y1) / 2, 0, hw * 2, y1 - y0, hw * 2, 'metal');
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      addBox(sx * (hw + 0.06), (y0 + y1) / 2, sz * (hw + 0.06), 0.18, (y1 - y0) - 0.8, 0.18, i % 2 ? 'trim_magenta' : 'trim_cyan', { collide: false });
    }
    addFlatRing(0, y1 + 0.02, 0, hw * 1.4, 0.16, 'trim_orange', 40);
  });
  function addCatwalk(y, inner) {
    const outer = inner + 4, t = 0.5, mid = (inner + outer) / 2, wdt = outer - inner;
    addBox(0, y - t / 2, -mid, outer * 2, t, wdt, 'metal');
    addBox(0, y - t / 2, mid, outer * 2, t, wdt, 'metal');
    addBox(-mid, y - t / 2, 0, wdt, t, inner * 2, 'metal');
    addBox(mid, y - t / 2, 0, wdt, t, inner * 2, 'metal');
    const e = outer - 0.1;
    addBox(0, y + 0.04, -e, outer * 2, 0.08, 0.14, 'trim_cyan', { collide: false });
    addBox(0, y + 0.04, e, outer * 2, 0.08, 0.14, 'trim_cyan', { collide: false });
    addBox(-e, y + 0.04, 0, 0.14, 0.08, outer * 2, 'trim_cyan', { collide: false });
    addBox(e, y + 0.04, 0, 0.14, 0.08, outer * 2, 'trim_cyan', { collide: false });
    addFlatRing(0, y + 0.55, 0, outer * 1.12, 0.06, 'trim_violet', 48);   // floating light halo
    for (let k = 0; k < 4; k++) {   // diagonal braces under the walkway (decor)
      const a = k * Math.PI / 2 + Math.PI / 4;
      addBox(Math.cos(a) * mid * 0.9, y - 1.6, Math.sin(a) * mid * 0.9, 0.5, 2.6, 0.5, 'hull', { collide: false });
    }
  }
  addCatwalk(20, 3.75);
  addCatwalk(40, 3.0);
  addCatwalk(60, 2.3);
  // beacon on top
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.6, 24, 16), beaconMat);
  beacon.position.set(0, 72.8, 0);
  addTarget.add(beacon);
  addCollider(-1.4, 71.4, -1.4, 1.4, 74.2, 1.4);
  const beaconLight = new THREE.PointLight(0x9ff8ff, 350, 60, 2);
  beaconLight.position.set(0, 72.8, 0);
  addTarget.add(beaconLight);
  addFlatRing(0, 71.2, 0, 3.2, 0.12, 'trim_cyan', 40);
  {
    const haloPivot = new THREE.Group();
    haloPivot.position.set(0, 72.8, 0);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.1, 6, 48), trims.magenta);
    halo.rotation.x = Math.PI / 2 + 0.6;
    haloPivot.add(halo);
    addTarget.add(haloPivot);
    spinners.push({ obj: haloPivot, speed: 0.9 });
  }
  for (let k = 0; k < 4; k++) {   // fins
    const a = k * Math.PI / 2;
    addBox(Math.cos(a) * 1.2, 66, Math.sin(a) * 1.2, k % 2 ? 0.1 : 1.6, 4, k % 2 ? 1.6 : 0.1, 'trim_orange', { collide: false });
  }

  // ---- Stairs from the hub to the first ring ----
  addStairs(26, 0, 0, 'x', 1, 15, 6, 4, 'trim_cyan');        // → P1 East Dock
  addStairs(-26, 0, 0, 'x', -1, 20, 8, 4, 'trim_magenta');   // → P5 West Dock
  addStairs(0, -26, 0, 'z', -1, 24, 12, 4, 'trim_orange');   // → P3 North Deck
  addStairs(0, 26, 0, 'z', 1, 21, 9, 4, 'trim_lime');        // → P6 South Deck

  // ---- Satellite platforms (distances 50–80 m, heights 6–46 m) ----
  const P1 = addDisc(50, 6, 0, 9, { rim: 'trim_cyan', inner: 'trim_orange' });
  const P5 = addDisc(-54, 8, 0, 8, { rim: 'trim_magenta', inner: 'trim_cyan' });
  const P3 = addSquare(0, 12, -58, 8, { trim: 'trim_orange' });
  const P6 = addDisc(0, 9, 56, 9, { rim: 'trim_lime', inner: 'trim_cyan' });
  const P2 = addDisc(48, 12, -58, 6, { rim: 'trim_cyan', inner: 'trim_violet' });
  const P4 = addDisc(-44, 22, -58, 7, { rim: 'trim_violet', inner: 'trim_magenta' });
  const P7 = addDisc(56, 24, 56, 7, { rim: 'trim_orange', inner: 'trim_cyan' });
  const P8 = addDisc(-62, 34, 50, 6, { rim: 'trim_magenta', inner: 'trim_gold' });
  const P9 = addDisc(70, 46, -30, 5, { rim: 'trim_gold', inner: 'trim_cyan' });
  const platforms = [P1, P2, P3, P4, P5, P6, P7, P8, P9];

  // V17 §1: survival minimap footprint — storyFoot rect convention ({x,z} = MIN corner,
  // w/d = extents, level 0 dark | 1 bright). Data-only (no rand/geometry — build order stays put).
  const arenaFoot = [{ x: -26, z: -26, w: 52, d: 52, level: 0 }];   // hub main deck (disc r26, y=0)
  for (const p of platforms) {                                      // P1..P9: disc/square bounding squares
    arenaFoot.push({ x: p.x - p.r, z: p.z - p.r, w: p.r * 2, d: p.r * 2, level: p.y < 15 ? 0 : 1 });
  }
  {   // y=20 catwalk: the four addCatwalk(20, 3.75) strips (inner 3.75, outer 7.75, width 4)
    const ci = 3.75, co = ci + 4, cm = (ci + co) / 2;
    arenaFoot.push({ x: -co, z: -cm - 2, w: co * 2, d: 4, level: 1 },
                   { x: -co, z: cm - 2, w: co * 2, d: 4, level: 1 },
                   { x: -cm - 2, z: -ci, w: 4, d: ci * 2, level: 1 },
                   { x: cm - 2, z: -ci, w: 4, d: ci * 2, level: 1 });
  }

  // ---- Bridges / stairs between satellites ----
  addBridge(8, -58, 42, -58, 12, 4, 'trim_cyan');            // P3 ↔ P2
  addStairs(-8, -58, 12, 'x', -1, 29, 22, 4, 'trim_violet'); // P3 → P4
  addStairs(9, 56, 9, 'x', 1, 40, 24, 4, 'trim_orange');     // P6 → P7

  // ---- Platform furniture: crates, consoles, masts ----
  addBox(46, 6.9, -5, 2.2, 1.8, 2.2, 'hull');
  addBox(-50, 9, 4, 2.4, 2.0, 1.6, 'hull');
  addBox(-5, 12.95, -54, 3, 1.9, 1.4, 'hull');
  addBox(5, 9.8, 52, 1.8, 1.6, 1.8, 'hull');
  addBox(-59, 34.8, 47, 1.6, 1.6, 1.6, 'hull');
  addMast(46, 12, -61, 10, 'trim_orange');
  addMast(-47, 22, -61, 12, 'trim_magenta');
  addMast(-65, 34, 48, 9, 'trim_gold');
  addMast(72, 46, -33, 8, 'trim_cyan');
  addMast(17, 0, -17, 14, 'trim_magenta');
  addMast(-17, 0, 17, 14, 'trim_orange');
  reserve(17, -17, 1.5); reserve(-17, 17, 1.5);

  // ---- Jump pads (entries carry the TOP surface position) ----
  addJumpPad(-14, 0, 14); addJumpPad(14, 0, -14);
  reserve(-14, 14, 3.2); reserve(14, -14, 3.2);
  addJumpPad(50, 6, 5);
  addJumpPad(-54, 8, -4);
  addJumpPad(2, 9, 50);   // clear of the P6 Plasma buy station at (-4, 52) and the landing spot at (2, 58)
  addJumpPad(-3, 12, -63);
  addJumpPad(56, 24, 60);

  // ---- Buy stations (V2): glowing wall panels with CanvasTexture labels ----
  // Decor only — NO colliders, NO lights. weapons.js drives the label text via
  // setLabel(title, sub); the accent colour matches the weapon each panel sells.
  const buyStations = [];
  const stationPulse = [];   // { mat, phase } — frame emissive pulsed in update()
  const stationGlassMat = new THREE.MeshStandardMaterial({
    color: 0x05070c, metalness: 0.9, roughness: 0.18, envMap, envMapIntensity: 0.9,
  });
  const LABEL_FONT = '"Avenir Next", "Helvetica Neue", Arial, sans-serif';

  // 256x160 label canvas drawn in the HUD's sci-fi style (uppercase, letter-spaced).
  function makeStationLabel(accentCss) {
    const W = 256, H = 160;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, ctx.renderer?.capabilities?.getMaxAnisotropy?.() ?? 1);
    let lastTitle = null, lastSub = null;

    function lineW(text, size, weight) {
      g.font = `${weight} ${size}px ${LABEL_FONT}`;
      const sp = size * 0.16;
      let w = -sp;
      for (const ch of text) w += g.measureText(ch).width + sp;
      return Math.max(w, 1);
    }
    // Letter-spaced centred line, auto-sized toward ~220 px wide (≥ half the panel).
    function drawLine(text, cy, baseSize, fill, weight) {
      if (!text) return;
      let size = baseSize;
      let w = lineW(text, size, weight);
      size = Math.max(11, Math.min(40, size * Math.min(220 / w, 1.3)));
      w = lineW(text, size, weight);
      while (w > 232 && size > 10) { size -= 1; w = lineW(text, size, weight); }
      const sp = size * 0.16;
      g.fillStyle = fill;
      g.textBaseline = 'middle';
      let x = (W - w) / 2;
      for (const ch of text) { g.fillText(ch, x, cy); x += g.measureText(ch).width + sp; }
    }

    function setLabel(title, sub) {
      const t = String(title ?? '').toUpperCase();
      const s = String(sub ?? '').toUpperCase();
      if (t === lastTitle && s === lastSub) return;   // memoized — skip redraw when unchanged
      lastTitle = t; lastSub = s;
      g.clearRect(0, 0, W, H);
      g.fillStyle = 'rgba(5,10,20,0.92)';
      g.fillRect(0, 0, W, H);
      g.fillStyle = accentCss;
      g.globalAlpha = 0.9;
      g.fillRect(16, 16, W - 32, 3);
      g.fillRect(16, H - 19, W - 32, 3);
      g.globalAlpha = 0.45;
      g.fillRect(W / 2 - 56, 91, 112, 2);   // divider between the two lines
      g.globalAlpha = 1;
      drawLine(t, 58, 27, accentCss, '700');
      drawLine(s, 120, 19, '#d8e6ff', '600');
      g.globalAlpha = 0.14;                 // faint scanlines
      g.fillStyle = '#000000';
      for (let yy = 0; yy < H; yy += 4) g.fillRect(0, yy, W, 1);
      g.globalAlpha = 1;
      tex.needsUpdate = true;
    }
    return { tex, setLabel };
  }

  // Wall panel ~1.5×1.1 m at (x,y,z) facing (nx, 0, nz). standY = platform-top
  // world y for the free-standing pedestal variant (adds a small stand + base
  // plate so the panel doesn't float). Rotated decor — no collider.
  // kind: 'weapon' (weaponIndex set) | 'shield' | 'fuel' (weaponIndex null).
  function addBuyStation(kind, weaponIndex, x, y, z, nx, nz, accentHex, standY = null) {
    const accentCss = '#' + accentHex.toString(16).padStart(6, '0');
    const st = new THREE.Group();
    st.name = 'buyStation_' + (kind === 'weapon' ? weaponIndex : kind);
    st.position.set(x, y, z);
    st.rotation.y = Math.atan2(nx, nz);
    const fw = 1.5, fh = 1.1, ft = 0.07;
    const back = new THREE.Mesh(boxGeo(fw, fh, 0.2), metalMat);   // backplate (into the wall behind)
    back.position.z = -0.11;
    st.add(back);
    const frameMat = new THREE.MeshStandardMaterial({
      color: accentHex, emissive: accentHex, emissiveIntensity: 2.2, metalness: 0.3, roughness: 0.4,
    });
    const bars = [
      new THREE.BoxGeometry(fw, ft, ft).translate(0, (fh - ft) / 2, 0),
      new THREE.BoxGeometry(fw, ft, ft).translate(0, -(fh - ft) / 2, 0),
      new THREE.BoxGeometry(ft, fh - 2 * ft, ft).translate((fw - ft) / 2, 0, 0),
      new THREE.BoxGeometry(ft, fh - 2 * ft, ft).translate(-(fw - ft) / 2, 0, 0),
    ];
    const frame = new THREE.Mesh(mergeGeometries(bars, false), frameMat);
    bars.forEach((b) => b.dispose());
    st.add(frame);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(fw - 2 * ft, fh - 2 * ft), stationGlassMat);
    glass.position.z = 0.012;
    st.add(glass);
    const { tex, setLabel } = makeStationLabel(accentCss);
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(1.28, 0.8),   // matches the 256x160 canvas aspect
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }),
    );
    label.position.z = 0.03;
    label.renderOrder = 2;
    st.add(label);
    if (standY !== null) {   // pedestal stand down to the platform top
      const gap = (y - fh / 2) - standY;
      const stand = new THREE.Mesh(boxGeo(0.22, gap + 0.1, 0.22), metalMat);
      stand.position.set(0, -fh / 2 - gap / 2 + 0.05, -0.11);
      st.add(stand);
      const base = new THREE.Mesh(boxGeo(0.7, 0.08, 0.7), metalMat);
      base.position.set(0, standY - y + 0.04, -0.11);
      st.add(base);
    }
    addTarget.add(st);
    stationPulse.push({ mat: frameMat, phase: (weaponIndex ?? (kind === 'fuel' ? 5 : 4)) * 2.1 });
    buyStations.push({ kind, weaponIndex, position: new THREE.Vector3(x, y, z), facing: new THREE.Vector3(nx, 0, nz), radius: 3.2, setLabel });
    setLabel(kind === 'shield' ? 'SHIELD STATION' : kind === 'fuel' ? 'FUEL STATION' : 'WEAPON STATION', 'ONLINE');   // placeholder; weapons.js sets the real text at startup
  }
  addBuyStation('weapon', 1, 0, 1.55, 20.15, 0, -1, PALETTE.orange);              // Scatter — hub pillar at (0,*,21)
  addBuyStation('weapon', 2, -4, 10.5, 52, 0.7071, 0.7071, PALETTE.magenta, 9);   // Plasma — P6 pedestal, faces platform centre
  addBuyStation('weapon', 3, 0, 21.55, 3.95, 0, 1, PALETTE.violet);               // Rail — spire wall at the y=20 catwalk
  addBuyStation('shield', null, 0, 1.55, -20.15, 0, 1, PALETTE.cyan);             // Aegis Shield — hub pillar at (0,*,-21)
  addBuyStation('fuel', null, -17.42, 1.55, 10.5, 1, 0, PALETTE.lime);            // Jet fuel (V5) — hub pillar at (-18.19,*,10.5), +x face

  // ---- Dropship landing spots: flat platform-top points, ~6 m clearance ----
  // (hub ring ×2, P1, P3, P6, P7 — nudged off exact centres where pads/crates sit)
  const landingSpots = [
    new THREE.Vector3(10, 0, 18), new THREE.Vector3(-10, 0, -18),   // hub ring ×2
    new THREE.Vector3(52, 6, -1),                                   // P1 East Dock
    new THREE.Vector3(2, 12, -56),                                  // P3 North Deck
    new THREE.Vector3(2, 9, 58),                                    // P6 South Deck
    new THREE.Vector3(54, 24, 54),                                  // P7
  ];
  reserve(10, 18, 4); reserve(-10, -18, 4);   // keep the hub crate scatter clear of the pads

  // ---- Walker jet-hop waypoints: hub, every satellite platform top, y≈20 catwalk ----
  const hopNodes = [
    new THREE.Vector3(0, 0, 12),       // hub floor (offset south, off the spire base)
    ...platforms.map((p) => new THREE.Vector3(p.x, p.y, p.z)),
    new THREE.Vector3(0, 20, 5.75),    // y≈20 catwalk (south walkway, by the rail station)
  ];

  // ---- Spawn / spot tables ----
  const playerSpawn = new THREE.Vector3(0, 0, 16);   // feet on the hub top
  // Spawn facing out over the hub toward the gas giant (sky.planetDirection ≈ (-0.75, 0.5, 0.43)) so the first
  // frame shows the planet, the nebula and the west platforms.  yaw convention: forward = (-sin, 0, -cos).
  const playerSpawnYaw = Math.atan2(0.75, -0.43);
  reserve(0, 16, 3);
  const hubPickups = [[14, 4], [-13, -5], [5, -16], [-6, 15]];
  for (const [x, z] of hubPickups) { pickupSpots.push(new THREE.Vector3(x, 1, z)); reserve(x, z, 2); }
  pickupSpots.push(
    new THREE.Vector3(48, 7, -3), new THREE.Vector3(48, 13, -55), new THREE.Vector3(0, 13, -55),
    new THREE.Vector3(-44, 23, -55), new THREE.Vector3(-52, 9, 3), new THREE.Vector3(3, 10, 60),
    new THREE.Vector3(54, 25, 54), new THREE.Vector3(-62, 35, 48), new THREE.Vector3(70, 47, -30),
    new THREE.Vector3(0, 21, -5.75), new THREE.Vector3(5, 41, 0), new THREE.Vector3(0, 61, 4.3),
    new THREE.Vector3(25, 13, -58),
  );
  turretSpots.push(
    new THREE.Vector3(54, 6, -4), new THREE.Vector3(-58, 8, 4), new THREE.Vector3(5, 12, -62),
    new THREE.Vector3(-5, 9, 60), new THREE.Vector3(50, 12, -61), new THREE.Vector3(-41, 22, -61),
    new THREE.Vector3(59, 24, 53), new THREE.Vector3(-62, 34, 53),
  );

  // ---- Hub cover crates (deterministic, avoiding lanes and reserved spots) ----
  {
    let placed = 0, tries = 0;
    while (placed < 10 && tries++ < 120) {
      const a = R(0, Math.PI * 2), d = R(10, 19);
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      const lane = Math.abs(Math.sin(2 * a)) < 0.45;   // near the 4 stair lanes (multiples of 90°)
      if (lane && d > 11) continue;
      let ok = true;
      for (const q of reserved) if (Math.hypot(q.x - x, q.z - z) < q.r + 1.8) { ok = false; break; }
      if (!ok) continue;
      const s = R(1.2, 2.2);
      addBox(x, s / 2, z, s, s, s, 'hull');
      addBox(x, s + 0.03, z, s * 0.7, 0.06, s * 0.7, rand() < 0.5 ? 'trim_cyan' : 'trim_orange', { collide: false });
      if (rand() < 0.5) addBox(x + s * 0.8, s * 0.3, z - s * 0.3, s * 0.7, s * 0.6, s * 0.7, 'hull');
      reserve(x, z, s);
      placed++;
    }
  }

  // ---- Holographic panels ----
  addHolo(4.66, 8, 0, 4.2, 2.4, 1, 0, PALETTE.cyan, 0);
  addHolo(-4.66, 8, 0, 4.2, 2.4, -1, 0, PALETTE.magenta, 1.3);
  addHolo(0, 8, 4.66, 4.2, 2.4, 0, 1, PALETTE.cyan, 2.1);
  addHolo(0, 8, -4.66, 4.2, 2.4, 0, -1, PALETTE.violet, 0.7);
  addHolo(3.16, 44, 0, 3, 1.8, 1, 0, PALETTE.orange, 4.0);
  addHolo(-3.16, 44, 0, 3, 1.8, -1, 0, PALETTE.cyan, 2.6);
  addHolo(0, 15.5, -66.5, 9, 4, 0, 1, PALETTE.cyan, 3.0);     // P3 billboard facing the hub
  addHolo(58.6, 8.6, 0, 5, 2.8, -1, 0, PALETTE.magenta, 0.4); // P1 edge
  addHolo(-62.6, 10.6, 0, 5, 2.8, 1, 0, PALETTE.cyan, 1.9);   // P5 edge
  addHolo(16.2, 3.6, 9.4, 3, 1.8, -0.866, -0.5, PALETTE.lime, 5.1);   // hub pillar faces
  addHolo(-16.2, 3.6, -9.4, 3, 1.8, 0.866, 0.5, PALETTE.orange, 1.1);

  // ---- Big rotating rings ----
  addBigRing(RING_A, 0.6, 'magenta', 0.05, 6);
  addBigRing(RING_B, 0.5, 'cyan', -0.035, 8);

  // ---- Crystal asteroids (placed last so they avoid every collider) ----
  {
    const N = 14, placed = [];
    const tmpBox = new THREE.Box3();
    for (let i = 0; i < N; i++) {
      for (let attempt = 0; attempt < 16; attempt++) {
        const a = (i / N) * Math.PI * 2 + R(-0.22, 0.22);
        const d = R(44, 100), y = R(12, 64), r = R(2.8, 6.5);
        if (Math.abs(d - 37) < r + 3.5 || Math.abs(d - 51) < r + 3.5) continue;   // clear of the ring orbits
        const x = Math.cos(a) * d, z = Math.sin(a) * d;
        let ok = true;
        for (const o of placed) if (Math.hypot(o.x - x, o.y - y, o.z - z) < o.r + r + 5) { ok = false; break; }
        if (!ok) continue;
        tmpBox.min.set(x - r - 3, y - r - 3, z - r - 3);
        tmpBox.max.set(x + r + 3, y + r + 3, z + r + 3);
        for (let c = 0; c < colliders.length; c++) if (colliders[c].intersectsBox(tmpBox)) { ok = false; break; }
        if (!ok) continue;
        addAsteroid(x, y, z, r);
        placed.push({ x, y, z, r });
        break;
      }
    }
  }

  // =========================================================================
  // STORY ZONE — "Foundry Approach" (x ≈ +1400, fog-hidden from the arena)
  // V10 §3: an ALIEN PLANET — organic mesas/buttes/arches/land-bridge steps over
  // deep canyons replace the V9 station islands, with the SAME verified topology
  // (every walkable top keeps its V9 position/radius, so route, landingSpots,
  // vendor order and the walkers' hop graph are unchanged). Terrain is muted
  // violet/teal strata rock; bioluminescent flora is instanced (4 draw calls);
  // a glowing haze floor at y ≈ −38 masks the skybox below; distant non-walkable
  // horizon mesas ring the space. Colliders remain axis-aligned boxes inset in
  // the organic silhouettes (outward-only vertex jitter), full column height so
  // nothing flies into the rock. Enemy tech (camp walls, factory, vendors) keeps
  // the metal + red/orange enemy accent look against the alien terrain.
  // =========================================================================
  // Built AFTER the arena geometry so nothing here can shift the survival
  // layout: this section never calls ctx.rand (sRand below keeps the arena's
  // deterministic sequence untouched), only APPENDS to the shared arrays
  // (colliders / hopNodes / buyStations), and merges into its own s_* batches
  // so the arena meshes keep their tight bounding spheres (the story batches
  // frustum-cull away during survival play). Journey west → east (V9 §4 route):
  // start plaza → encounter cluster 1 → encounter cluster 2 → Shield islet →
  // FORK: high road (jet/dash butte chain, Scatter perch) ∥ low road (canyon
  // floor, Plasma alcove) → rejoin at the Forward Post (Jet-Tank + encounter)
  // → camp approach (Rail flank butte by the gate) → walled enemy camp on a
  // broad mesa with the Ship Factory (the four story targets, unchanged).
  const defaultSpawn = playerSpawn.clone();       // survival spawn snapshot (main mutates playerSpawn per mode)
  const STORY_SPAWN_YAW = -Math.PI / 2;           // story spawn faces +x, straight down the route
  addTarget = storyGroup;                         // V13.1: everything from here down renders only in story mode

  // Local deterministic PRNG (mulberry32) — the arena's ctx.rand stream must stay untouched.
  let _sState = 0x51ab7e04 | 0;
  function sRand() {
    _sState = (_sState + 0x6D2B79F5) | 0;
    let t = Math.imul(_sState ^ (_sState >>> 15), 1 | _sState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  const SR = (a, b) => a + (b - a) * sRand();
  // Second story PRNG for the ART-PASS-only draws (top-cap UV jiggles, cap
  // tints). Kept separate so the existing sRand build sequence — rock
  // silhouettes, colliders, scatter placement — stays byte-identical.
  let _uvState = 0x3c6ef372 | 0;
  function uvRand() {
    _uvState = (_uvState + 0x6D2B79F5) | 0;
    let t = Math.imul(_uvState ^ (_uvState >>> 15), 1 | _uvState);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  // Story materials + batches. V10 §3: the zone is an alien planet — terrain gets
  // its own muted violet/teal rock strata materials (the arena's rockMat is left
  // alone). V11 §4 graphics pass: every terrain material now carries a layered-
  // noise CanvasTexture (strata rock / mottled soil / rusty camp metal, all sRGB
  // + RepeatWrapping) and vertexColors for per-rock tint jitter + fake AO.
  const trimRed = new THREE.MeshStandardMaterial({
    color: PALETTE.red, emissive: PALETTE.red, emissiveIntensity: 2.5, metalness: 0.3, roughness: 0.45,
  });
  // sRand is defined above — the textures draw from the story PRNG, never ctx.rand.
  const rockTex = makeRockTexture(ctx.renderer, sRand);
  const soilTex = makeSoilTexture(ctx.renderer, sRand);
  const rustTex = makeRustTexture(ctx.renderer, sRand);
  const RTILE = 9;   // metres per repeat of the rock strata texture
  const STILE = 5;   // metres per repeat of the soil texture on split-off top caps
  const alienRock = (hex) => new THREE.MeshStandardMaterial({
    color: hex, map: rockTex, vertexColors: true,
    metalness: 0.05, roughness: 0.97, flatShading: true, envMap, envMapIntensity: 0.3,
  });
  const sRockLoose = alienRock(0x574f6b);   // loose boulders / canyon walls (deep violet-grey — pale tints wash out up close)
  const sRockBody = alienRock(0x9a86c0);    // mesa root strata (violet)
  const sRockBand = alienRock(0x6f9aa4);    // mid strata band (dark teal)
  const sRockCap = alienRock(0x8cbcaa);     // walkable mesa caps (mossy teal)
  const sWoodMat = new THREE.MeshStandardMaterial({ color: 0x584a78, map: rockTex, vertexColors: true, roughness: 1, flatShading: true });
  const sSoilMat = new THREE.MeshStandardMaterial({   // canyon floor: mottled soil + faint luminous speckles
    color: 0x857e94, map: soilTex.map, vertexColors: true,   // art pass: violet-grey floor tint
    emissiveMap: soilTex.emissive, emissive: 0xbfffe4, emissiveIntensity: 0.45,
    metalness: 0.04, roughness: 0.96, envMap, envMapIntensity: 0.2,
  });
  // Art pass: walkable TOPS (mesa caps, route decks, camp yard) — mottled soil,
  // never the strata banding; per-mesh flat vertex tints + luminous speckles.
  const sTopMat = new THREE.MeshStandardMaterial({
    color: 0x8cb6a6, map: soilTex.map, vertexColors: true,
    emissiveMap: soilTex.emissive, emissive: 0xbfffe4, emissiveIntensity: 0.35,
    metalness: 0.04, roughness: 0.96, flatShading: true, envMap, envMapIntensity: 0.25,
  });
  const sMetalMat = new THREE.MeshStandardMaterial({  // camp tech: readable dark-rust panels (art pass:
    color: 0xffffff, map: rustTex, metalness: 0.35, roughness: 0.72, envMap, envMapIntensity: 0.45,   // metalness down / roughness up so the map reads unlit)
  });
  const sHullMat = new THREE.MeshStandardMaterial({
    color: 0x9aa4b8, map: rustTex, metalness: 0.4, roughness: 0.7, envMap, envMapIntensity: 0.35,
  });
  const sEmberMat = new THREE.MeshStandardMaterial({  // chasm rims / exhaust throats (pulsed in update)
    color: 0x2a1206, emissive: 0xff6a22, emissiveIntensity: 2.6, metalness: 0.2, roughness: 0.6,
  });
  // Art pass §2b/c: camp form lighting — sub-bloom (~1.0) so seams light the
  // slabs without flaring, plus warmer gantry work-light bars over the bays.
  const seamMat = new THREE.MeshStandardMaterial({    // wall/hall seam-light trims (gently pulsed)
    color: 0x180a08, emissive: 0xff3826, emissiveIntensity: 1.0, metalness: 0.2, roughness: 0.6,
  });
  const workMat = new THREE.MeshStandardMaterial({    // gantry / under-roof work lights
    color: 0x1c1208, emissive: 0xffa14e, emissiveIntensity: 1.35, metalness: 0.2, roughness: 0.55,
  });
  // Per-vertex tint jitter + fake AO: colour lerped low→high along the geometry's
  // local Y (call BEFORE translate), scaled by a per-rock tint. flatShading hides
  // the smooth ramp as strata-ish value steps.
  function paintGeoY(g, loHex, hiHex, tint = 1) {
    const pos = g.attributes.position;
    let mn = Infinity, mx = -Infinity;
    for (let i = 0; i < pos.count; i++) { const y = pos.getY(i); if (y < mn) mn = y; if (y > mx) mx = y; }
    const span = Math.max(1e-3, mx - mn);
    _c1.setHex(loHex); _c2.setHex(hiHex);
    const arr = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const t = (pos.getY(i) - mn) / span;
      arr[i * 3] = (_c1.r + (_c2.r - _c1.r) * t) * tint;
      arr[i * 3 + 1] = (_c1.g + (_c2.g - _c1.g) * t) * tint;
      arr[i * 3 + 2] = (_c1.b + (_c2.b - _c1.b) * t) * tint;
    }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  }
  // Art pass: constant vertex colour (per-mesh tint variety for the flat top caps).
  function paintFlat(g, hex, tint = 1) {
    _c1.setHex(hex);
    const n = g.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = _c1.r * tint; arr[i * 3 + 1] = _c1.g * tint; arr[i * 3 + 2] = _c1.b * tint; }
    g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  }
  // Art pass: split the +Y cap/top-face triangles OFF an indexed geometry so a
  // walkable top can take the mottled-soil material while the flanks keep the
  // strata banding. topMatIndex: 1 for CylinderGeometry caps, 2 for box tops.
  // Returns { main, top } — compact indexed geometries (position/normal/uv,
  // vertex order preserved so the cylinder "i < torso" UV convention survives).
  function splitTopFace(g, topMatIndex) {
    const srcIdx = g.index.array;
    const pos = g.attributes.position, nor = g.attributes.normal, uvA = g.attributes.uv;
    const make = (groups) => {
      const map = new Map(), idx = [];
      for (const gr of groups) {
        for (let k = gr.start; k < gr.start + gr.count; k++) {
          const v = srcIdx[k];
          let m = map.get(v);
          if (m === undefined) { m = map.size; map.set(v, m); }
          idx.push(m);
        }
      }
      const n = map.size;
      const p = new Float32Array(n * 3), nn = new Float32Array(n * 3), u = new Float32Array(n * 2);
      for (const [src, dst] of map) {
        p[dst * 3] = pos.getX(src); p[dst * 3 + 1] = pos.getY(src); p[dst * 3 + 2] = pos.getZ(src);
        nn[dst * 3] = nor.getX(src); nn[dst * 3 + 1] = nor.getY(src); nn[dst * 3 + 2] = nor.getZ(src);
        u[dst * 2] = uvA.getX(src); u[dst * 2 + 1] = uvA.getY(src);
      }
      const out = new THREE.BufferGeometry();
      out.setAttribute('position', new THREE.BufferAttribute(p, 3));
      out.setAttribute('normal', new THREE.BufferAttribute(nn, 3));
      out.setAttribute('uv', new THREE.BufferAttribute(u, 2));
      out.setIndex(idx);
      return out;
    };
    const res = {
      main: make(g.groups.filter((gr) => gr.materialIndex !== topMatIndex)),
      top: make(g.groups.filter((gr) => gr.materialIndex === topMatIndex)),
    };
    g.dispose();
    return res;
  }
  // Art pass: per-mesh UV offset + rotation on a top cap so texture repeats
  // never align across neighbouring tops (RepeatWrapping makes this seam-free).
  function jiggleUV(g) {
    const uv = g.attributes.uv;
    const a = uvRand() * 6.283, ca = Math.cos(a), sa = Math.sin(a);
    const ox = uvRand() * 8, oy = uvRand() * 8;
    for (let i = 0; i < uv.count; i++) {
      const u = uv.getX(i), v = uv.getY(i);
      uv.setXY(i, u * ca - v * sa + ox, u * sa + v * ca + oy);
    }
  }
  const moteEmitters = [];   // { x, y, z, h, col } — rising spark motes (chasm rims, exhaust stacks)
  function addMote(x, y, z, h, col) { moteEmitters.push({ x, y, z, h, col }); }
  defBatch('s_metal', sMetalMat, true, true);
  defBatch('s_hull', sHullMat, true, true);
  defBatch('s_soil', sSoilMat, true, true);
  defBatch('s_top', sTopMat, false, true);    // art pass: split-off walkable top caps
  defBatch('s_seam', seamMat);                // art pass: camp seam-light trims
  defBatch('s_work', workMat);                // art pass: gantry work-light bars
  defBatch('s_ember', sEmberMat);
  defBatch('s_rock', sRockLoose, true, true); // non-indexed batch (polyhedra only, like 'rock')
  defBatch('s_rockA', sRockBody, true, true); // indexed terrain batches (jittered cylinders/boxes/tori)
  defBatch('s_rockB', sRockBand, true, true);
  defBatch('s_rockTop', sRockCap, true, true);
  defBatch('s_wood', sWoodMat, true, true);
  defBatch('s_pad', padMat);                  // V13.1: story-zone jump-pad glow discs (shared material)
  defBatch('s_red', trimRed);
  defBatch('s_orange', trims.orange);
  defBatch('s_cyan', trims.cyan);
  defBatch('s_magenta', trims.magenta);
  defBatch('s_violet', trims.violet);
  defBatch('s_lime', trims.lime);

  const storyFoot = [];        // minimap walkable-top rects — {x, z} = MIN corner, w/d = extents (hud convention)
  const storyLanding = [];     // story dropship spots (route first, then camp — story.js flags camp ones by radius)

  // ---- story build helpers ----
  // Jittered rock (dodecahedron, story PRNG). ys stretches vertically; yawOnly keeps the stretch upright.
  function sRock(x, y, z, r, ys = 1, { collide = true, yawOnly = false } = {}) {
    const seed = Math.floor(sRand() * 1e9);
    const g = new THREE.DodecahedronGeometry(r, 1);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      const h = hash3(Math.round(px * 100), Math.round(py * 100), Math.round(pz * 100), seed);
      const sc = 0.75 + 0.45 * h;
      pos.setXYZ(i, px * sc, py * sc * ys, pz * sc);
    }
    g.computeVertexNormals();
    // V11 §4: texture repeat scaled to the boulder size + tint/AO vertex colours.
    const uv = g.attributes.uv;
    const us = Math.max(0.5, (2 * r) / RTILE);
    for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * us, uv.getY(i) * us);
    if (yawOnly) _m.makeRotationY(SR(0, 6.28));
    else _m.makeRotationFromEuler(new THREE.Euler(SR(0, 6.28), SR(0, 6.28), SR(0, 6.28)));
    g.applyMatrix4(_m);
    // Art pass: tint AFTER the rotation so the AO gradient is world-vertical
    // (no sideways pale faces), base darkening softened ~30% (dark violet, not
    // black) and the top toned off white — fixes the washed-out boulder look.
    paintGeoY(g, 0x9c93ad, 0xa79dc4, 0.8 + 0.28 * (seed % 1000) / 1000);
    g.translate(x, y, z);
    push('s_rock', g);
    if (!collide) return;
    g.computeBoundingBox();
    const bb = g.boundingBox;
    // V15 collision audit §1: one 0.8-scaled bb box left the caps and skirts of
    // big (often vertically-stretched) wall rocks uncovered — the audit's
    // batch_s_rock pass-throughs. Tall rocks now get three stacked bands, each
    // horizontally fitted to its own slice of the jittered hull (still inset).
    const bh = bb.max.y - bb.min.y;
    if (bh <= 4.5) {
      _p.addVectors(bb.min, bb.max).multiplyScalar(0.5);
      _s.subVectors(bb.max, bb.min).multiplyScalar(0.8);
      colliders.push(new THREE.Box3().setFromCenterAndSize(_p, _s));
    } else {
      const bp = g.attributes.position;
      for (const [f0, f1] of [[0, 0.35], [0.35, 0.62], [0.62, 0.84], [0.84, 1]]) {
        const y0 = bb.min.y + bh * f0, y1 = bb.min.y + bh * f1;
        let mnx = Infinity, mxx = -Infinity, mnz = Infinity, mxz = -Infinity;
        for (let i = 0; i < bp.count; i++) {
          const py = bp.getY(i);
          if (py < y0 - 0.5 || py > y1 + 0.5) continue;
          const px = bp.getX(i), pz = bp.getZ(i);
          if (px < mnx) mnx = px; if (px > mxx) mxx = px;
          if (pz < mnz) mnz = pz; if (pz > mxz) mxz = pz;
        }
        if (mxx - mnx < 0.3 || mxz - mnz < 0.3) continue;
        const bcx = (mnx + mxx) / 2, bcz = (mnz + mxz) / 2;
        const hx = (mxx - mnx) / 2 * 0.87, hz = (mxz - mnz) / 2 * 0.87;
        addCollider(bcx - hx, y0, bcz - hz, bcx + hx, y1, bcz + hz);
      }
    }
  }

  // ---- V10 §3 alien-terrain toolkit ----------------------------------------
  // One jittered stratum of a mesa column: a cylinder whose x/z are pushed
  // OUTWARD per vertex (hash on the rounded local position, so cap-rim verts
  // that duplicate torso verts jitter identically — watertight), y untouched so
  // the top cap stays a flat walkable plane. flatShading derives normals in the
  // shader, so the stale normal attribute never shows.
  // opts (art pass): { capKey, capHex, capTint } split the walkable top cap off
  // to the mottled-soil batch (strata stays on the flank only, per-mesh UV
  // jiggle on the cap); { lo, hi, tint } override the vertex tint ramp (bluer/
  // hazier horizon mesas).
  function mesaLayer(cx, yTop, cz, rTop, rBot, h, seg, jMin, jMax, key, seed, opts = null) {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      if (px * px + pz * pz < 1e-6) continue;   // cap centres stay put
      const hs = hash3(Math.round(px * 41), Math.round(py * 41), Math.round(pz * 41), seed);
      const sc = 1 + jMin + (jMax - jMin) * hs;
      pos.setXYZ(i, px * sc, py, pz * sc);
    }
    // V11 §4: sane per-mesh strata-texture repeats + per-rock tint jitter with
    // fake AO baked as vertex colours (art pass: base darkening softened ~30%
    // so shadowed flanks read dark violet, never black).
    const uv = g.attributes.uv;
    const rMax = Math.max(rTop, rBot), torso = (seg + 1) * 2;
    for (let i = 0; i < uv.count; i++) {
      if (i < torso) uv.setXY(i, uv.getX(i) * (2 * Math.PI * rMax / RTILE), uv.getY(i) * (h / RTILE));
      else uv.setXY(i, uv.getX(i) * (2 * rMax / RTILE), uv.getY(i) * (2 * rMax / RTILE));
    }
    const tint = opts?.tint ?? (0.86 + 0.28 * hash3(seed, 11, 23, 5));
    const lo = opts?.lo ?? 0x9a91ad, hi = opts?.hi ?? 0xfffefa;
    if (opts?.capKey) {
      const parts = splitTopFace(g, 1);
      paintGeoY(parts.main, lo, hi, tint);
      parts.main.translate(cx, yTop - h / 2, cz);
      push(key, parts.main);
      const cap = parts.top, cuv = cap.attributes.uv, cs = RTILE / STILE;   // rescale to the soil tile
      for (let i = 0; i < cuv.count; i++) cuv.setXY(i, cuv.getX(i) * cs, cuv.getY(i) * cs);
      jiggleUV(cap);
      paintFlat(cap, opts.capHex ?? 0xffffff, opts.capTint ?? tint);
      cap.translate(cx, yTop - h / 2, cz);
      push(opts.capKey, cap);
      return;
    }
    paintGeoY(g, lo, hi, tint);
    g.translate(cx, yTop - h / 2, cz);
    push(key, g);
  }

  // Organic mesa/butte rooted below the haze floor: teal cap + strata band +
  // flaring violet root. Same registrations as the V9 sIsland it replaces —
  // inset axis-aligned disc colliders (full height, so nothing flies into the
  // rock), a minimap footprint and a walker hop node — so the verified route
  // topology and the walkers' pursuit graph are unchanged. Jitter is outward-
  // only (≥ +4 %), keeping the colliders inside the organic silhouette.
  function sMesa(cx, top, cz, r, accentHex, { base = -41, node = true, foot = true, flora: doFlora = true } = {}) {
    const seed = Math.floor(sRand() * 1e9);
    const seg = r > 8 ? 14 : 12;
    const capH = Math.min(4, Math.max(2, r * 0.4));
    const bandH = Math.min(5, Math.max(2.5, r * 0.5));
    // V11 §4: bevel-ish top edge — a short chamfer ring above the main cap layer.
    // Art pass: its cap (the walkable top) splits off to the mottled-soil batch.
    mesaLayer(cx, top, cz, r * 0.965, r, 0.45, seg, 0.05, 0.12, 's_rockTop', seed + 7, { capKey: 's_top' });
    mesaLayer(cx, top - 0.45, cz, r, r * 1.05, capH - 0.45, seg, 0.05, 0.2, 's_rockTop', seed);
    mesaLayer(cx, top - capH, cz, r * 1.02, r * 1.12, bandH, seg, 0.03, 0.22, 's_rockB', seed + 1);
    const rootTop = top - capH - bandH;
    mesaLayer(cx, rootTop, cz, r * 1.08, r * 1.45, rootTop - base, Math.max(10, seg - 4), 0.02, 0.26, 's_rockA', seed + 2);
    addDiscColliders(cx, base, top, cz, r, Math.max(6, Math.min(10, Math.round(r / 1.6))));
    // V15 collision audit §1: the cap chamfer, strata band and flaring root all
    // bulge outward (outward-only jitter up to +26%) well past the top-radius
    // disc collider — the audit's s_rockTop/s_rockB/s_rockA pass-throughs.
    // Stepped inset tiers hug the flare: each tier's radius tracks the layer
    // cone at the tier's TOP × (1 + jMin) — the guaranteed minimum jitter —
    // with K=8 strips (corner overshoot ≈ +5%, vs +14.6% at K=3), so tier
    // corners stay at/inside the jittered surface (the cone widens downward
    // across each tier, absorbing the corner overshoot).
    addDiscColliders(cx, top - capH, top - 0.42, cz, r * 1.05, 8);          // cap bulge
    addDiscColliders(cx, top - capH - bandH / 2, top - capH, cz, r * 1.05, 8);   // strata band, upper
    addDiscColliders(cx, rootTop, top - capH - bandH / 2, cz, r * 1.10, 8);      // strata band, lower flare
    {
      const rootH = Math.max(1, rootTop - base);
      const tier0 = Math.max(base, -13);   // below the basin floor the root is buried
      for (let ty = rootTop; ty > tier0; ty -= 3.8) {
        const y0 = Math.max(tier0, ty - 3.8);
        const cone = 1.08 + 0.37 * ((rootTop - ty) / rootH);                // r*1.08 (top) → r*1.45 (base)
        addDiscColliders(cx, y0, ty, cz, r * cone * 1.02, 8);
      }
    }
    if (foot) storyFoot.push({ x: cx - r, z: cz - r, w: r * 2, d: r * 2, level: 1 });
    if (node) hopNodes.push(new THREE.Vector3(cx, top, cz));
    if (doFlora && accentHex) {   // bioluminescent accents near the rim (route colour-coding)
      const nC = 2 + Math.floor(sRand() * 2);
      for (let i = 0; i < nC; i++) {
        const a = SR(0, 6.283), rr = r * SR(0.55, 0.8);
        fpush('crystal', cx + Math.cos(a) * rr, top, cz + Math.sin(a) * rr, SR(0.5, 1.2), accentHex, 2.3);
      }
      const nT = 3 + Math.floor(sRand() * 3);
      for (let i = 0; i < nT; i++) {
        const a = SR(0, 6.283), rr = r * SR(0.35, 0.78);
        fpush('tuft', cx + Math.cos(a) * rr, top, cz + Math.sin(a) * rr, SR(0.7, 1.4), sRand() < 0.5 ? 0x36f0c0 : PALETTE.lime, 1.5);
      }
      if (sRand() < 0.55) {
        const a = SR(0, 6.283), rr = r * SR(0.5, 0.75);
        const mx = cx + Math.cos(a) * rr, mz = cz + Math.sin(a) * rr;
        const nM = 3 + Math.floor(sRand() * 3);
        for (let i = 0; i < nM; i++) {
          fpush('mush', mx + SR(-0.9, 0.9), top, mz + SR(-0.9, 0.9), SR(0.6, 1.5), sRand() < 0.7 ? PALETTE.cyan : PALETTE.magenta, 2.1);
        }
      }
    }
    return { x: cx, y: top, z: cz, r };
  }

  // Small flat-topped rock ledge/stepping stone (single cap layer, walkable).
  // Art pass: flanks moved to the darker teal strata batch (the pale mossy
  // columns read as untextured white/grey up close) + soil top cap.
  function sLedge(cx, top, cz, r, h, { foot = false, node = false } = {}) {
    mesaLayer(cx, top, cz, r, r * 1.2, h, 10, 0.03, 0.16, 's_rockB', Math.floor(sRand() * 1e9), { capKey: 's_top' });
    addDiscColliders(cx, top - h, top, cz, r, 4);
    // V15 collision audit §1: tall ledge columns flare to ~1.4r at the base —
    // an inset lower tier keeps rays out of the flank (same class as sMesa).
    // K=8 (was 3): corner overshoot +5% instead of +14.6% past the 1.12r fit.
    if (h > 3) addDiscColliders(cx, top - h, top - h * 0.45, cz, r * 1.12, 8);
    if (foot) storyFoot.push({ x: cx - r, z: cz - r, w: r * 2, d: r * 2, level: 1 });
    if (node) hopNodes.push(new THREE.Vector3(cx, top, cz));
  }

  // Natural rock arch spanning a path. V11 §2: arches are now COLLIDABLE via
  // band boxes (two legs + a crown slab you can land on). `pillarBase` grows a
  // thin jittered rock needle (with collider) under each leg down to that y —
  // for arches whose legs would otherwise float above the new canyon floor.
  function sArch2(x, y, z, radius, alongX, tube = 0.7, tilt = 0, { collide = true, pillarBase = null } = {}) {
    const g = new THREE.TorusGeometry(radius, tube, 7, 20, Math.PI);
    paintGeoY(g, 0x9a91ad, 0xfffefa, 0.88 + 0.2 * sRand());
    if (tilt) g.rotateZ(tilt);
    if (alongX) g.rotateY(Math.PI / 2);
    g.translate(x, y, z);
    push('s_rockA', g);
    const w = tube + 0.25;
    const legAt = (lx, lz) => {
      if (collide) addCollider(lx - w, y - 0.1, lz - w, lx + w, y + radius * 0.55, lz + w);
      if (pillarBase !== null && pillarBase < y) {
        mesaLayer(lx, y + 0.25, lz, tube * 1.25, tube * 2.1, (y + 0.25) - pillarBase, 8, 0.04, 0.22, 's_rockA', Math.floor(sRand() * 1e9));
        if (collide) addCollider(lx - tube, pillarBase, lz - tube, lx + tube, y, lz + tube);
      }
    };
    if (alongX) { legAt(x, z - radius); legAt(x, z + radius); } else { legAt(x - radius, z); legAt(x + radius, z); }
    if (collide) {
      const s = radius * 0.72;
      if (alongX) addCollider(x - w, y + radius * 0.68, z - s, x + w, y + radius + tube * 0.7, z + s);
      else addCollider(x - s, y + radius * 0.68, z - w, x + s, y + radius + tube * 0.7, z + w);
    }
  }

  // Distant horizon mesa ringing the playable space — silhouette only, NO colliders.
  // Art pass §5: bluer / hazier vertex tint so the rim walls read as atmosphere
  // rather than flat dark-green slabs (still the shared strata materials).
  function horizonMesa(cx, top, cz, r) {
    const seed = Math.floor(sRand() * 1e9);
    const capH = r * 0.35, bandH = r * 0.5;
    const HZ = { lo: 0xa7b0ca, hi: 0xe9eefb };
    mesaLayer(cx, top, cz, r, r * 1.06, capH, 10, 0.04, 0.22, 's_rockTop', seed, { ...HZ, capKey: 's_top', capHex: 0xb9c4dd, capTint: 1 });
    mesaLayer(cx, top - capH, cz, r * 1.03, r * 1.15, bandH, 10, 0.03, 0.24, 's_rockB', seed + 1, HZ);
    mesaLayer(cx, top - capH - bandH, cz, r * 1.1, r * 1.5, (top - capH - bandH) + 41, 8, 0.02, 0.3, 's_rockA', seed + 2, HZ);
  }

  // Broad camp mesa: jittered-box butte with a flat top flush with the old
  // plateau footprint; ONE axis-aligned collider (full height) exactly like the
  // metal plateau it replaces, inset inside the outward-flaring rock flanks.
  function campMesa(cx, top, cz, w, d, base) {
    const h = top - base, seed = 771231;
    const g = new THREE.BoxGeometry(w, h, d, 8, 5, 8);
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      const depth = (h / 2 - py) / h;             // 0 at the walkable rim, 1 at the base
      if (depth < 0.02) continue;                 // the top face stays flush with the collider
      const hs = hash3(Math.round(px * 7), Math.round(py * 7), Math.round(pz * 7), seed);
      // V15 collision audit §1: hash amplitude halved (0.07 → 0.03·depth) so the
      // flank stays within ~2 m of the stepped tier colliders added below.
      const sc = 1 + depth * 0.1 + hs * (0.02 + 0.03 * depth);
      pos.setXYZ(i, px * sc, py, pz * sc);
    }
    // Art pass: the walkable yard top splits off to the mottled-soil batch
    // (strata stays on the flanks only), AO softened ~30%.
    const parts = splitTopFace(g, 2);
    {   // V11 §4: strata repeats + AO toward the base (flanks)
      const uv = parts.main.attributes.uv, us = Math.max(w, d) / RTILE;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * us, uv.getY(i) * (h / RTILE));
      paintGeoY(parts.main, 0x8f87a2, 0xfffefa, 1);
    }
    {   // yard floor: soil tile scale + per-mesh UV jiggle
      const uv = parts.top.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (w / TILE), uv.getY(i) * (d / TILE));
      jiggleUV(parts.top);
      paintFlat(parts.top, 0xf2ede4, 0.94);
    }
    parts.main.translate(cx, top - h / 2, cz);
    parts.top.translate(cx, top - h / 2, cz);
    push('s_rockA', parts.main);
    push('s_top', parts.top);
    for (const [by, bh, bs] of [[-5, 3.5, 1.045], [-20, 4.5, 1.11]]) {   // teal strata bands on the flanks
      const bg = new THREE.BoxGeometry(w * bs, bh, d * bs, 8, 1, 8);
      const bp = bg.attributes.position;
      for (let i = 0; i < bp.count; i++) {
        const px = bp.getX(i), pz = bp.getZ(i);
        const hs = hash3(Math.round(px * 9), Math.round(bp.getY(i) * 9), Math.round(pz * 9), seed + by);
        const sc = 1 + hs * 0.02;   // V15 audit: was 0.05 — a 5% bulge is ±3.6 m past any box on a 145 m band
        bp.setXYZ(i, px * sc, bp.getY(i), pz * sc);
      }
      // Art pass: the bands' horizontal top ledges also lose the striping.
      const bParts = splitTopFace(bg, 2);
      {
        const uv = bParts.main.attributes.uv, us = Math.max(w, d) * bs / RTILE;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * us, uv.getY(i) * (bh / RTILE));
        paintGeoY(bParts.main, 0xa0a6af, 0xfdfff8, 1);
      }
      {
        const uv = bParts.top.attributes.uv;
        for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (w * bs / TILE), uv.getY(i) * (d * bs / TILE));
        jiggleUV(bParts.top);
        paintFlat(bParts.top, 0xcdd4cf, 0.85);
      }
      bParts.main.translate(cx, by, cz);
      bParts.top.translate(cx, by, cz);
      push('s_rockB', bParts.main);
      push('s_top', bParts.top);
      // V15 collision audit §1: the strata bands ring the mesa entirely outside
      // the inset core box — one solid box per band closes those pass-throughs.
      addCollider(cx - w * bs / 2, by - bh / 2, cz - d * bs / 2, cx + w * bs / 2, by + bh / 2, cz + d * bs / 2);
    }
    addCollider(cx - w / 2, base, cz - d / 2, cx + w / 2, top, cz + d / 2);
    // V15 collision audit §1: the flanks flare outward with depth (deterministic
    // +10%·depth part) far past the core box — stepped tiers track that flare
    // down to the kill-plane region (the audit's camp "walked through walls").
    for (let d0 = 0.06; d0 < 0.95; d0 += 0.07) {
      const y1 = top - (top - base) * d0, y0 = Math.max(base, top - (top - base) * (d0 + 0.07));
      const sc = 1 + 0.1 * d0 + 0.012;
      addCollider(cx - w / 2 * sc, y0, cz - d / 2 * sc, cx + w / 2 * sc, y1, cz + d / 2 * sc);
    }
  }

  // ---- instanced bioluminescent flora (4 draw calls total; decor, no colliders) ----
  const crystalGeoF = new THREE.OctahedronGeometry(1, 0);
  crystalGeoF.scale(0.3, 1.05, 0.3);
  crystalGeoF.translate(0, 0.78, 0);
  const tuftGeoF = hmerge([
    new THREE.ConeGeometry(0.05, 0.85, 4).translate(0, 0.42, 0),
    new THREE.ConeGeometry(0.045, 0.65, 4).translate(0, 0.32, 0).rotateZ(0.38),
    new THREE.ConeGeometry(0.045, 0.6, 4).translate(0, 0.3, 0).rotateZ(-0.34).rotateX(0.22),
  ]);
  const podGeoF = new THREE.IcosahedronGeometry(0.2, 0);
  podGeoF.translate(0, 0.2, 0);
  const mushGeoF = (() => {   // vertex colours: dim stem, hot cap (instanceColor supplies the hue)
    const stem = new THREE.CylinderGeometry(0.05, 0.09, 0.42, 6);
    stem.translate(0, 0.21, 0);
    const cap = new THREE.SphereGeometry(0.3, 8, 5);
    cap.scale(1, 0.55, 1);
    cap.translate(0, 0.44, 0);
    const paint = (g, v) => {
      const n = g.attributes.position.count, arr = new Float32Array(n * 3);
      for (let i = 0; i < n * 3; i++) arr[i] = v;
      g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    };
    paint(stem, 0.05); paint(cap, 1);
    return hmerge([stem, cap]);
  })();
  const pebbleGeoF = new THREE.IcosahedronGeometry(0.17, 0);   // V11 §4 scatter: pebbles/rubble
  pebbleGeoF.scale(1, 0.62, 1);
  pebbleGeoF.translate(0, 0.09, 0);
  const floraMats = {   // HDR instance colours × toneMapped:false → the caps/blades bloom
    crystal: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    tuft: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    pod: new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false }),
    mush: new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true, toneMapped: false }),
    // pebbles are LIT scatter (muted instance tints, no bloom). Art pass: they
    // carry the strata rock texture — a bare flat colour read as an untextured
    // white/grey rock cluster at close range (fork-chasm SE rim).
    pebble: new THREE.MeshStandardMaterial({ color: 0xffffff, map: rockTex, metalness: 0.05, roughness: 0.95, flatShading: true }),
  };
  const flora = {
    crystal: { geo: crystalGeoF, mat: floraMats.crystal, mats: [], cols: [] },
    tuft: { geo: tuftGeoF, mat: floraMats.tuft, mats: [], cols: [] },
    pod: { geo: podGeoF, mat: floraMats.pod, mats: [], cols: [] },
    mush: { geo: mushGeoF, mat: floraMats.mush, mats: [], cols: [] },
    pebble: { geo: pebbleGeoF, mat: floraMats.pebble, mats: [], cols: [] },
  };
  function fpush(kind, x, y, z, s, hex, glow = 2, tilt = 0.14) {   // build-time only
    const f = flora[kind];
    if (!f) return;
    _q.setFromEuler(new THREE.Euler(SR(-tilt, tilt), SR(0, 6.283), SR(-tilt, tilt)));
    _m.compose(_p.set(x, y, z), _q, _s.set(s, s * SR(0.85, 1.25), s));
    f.mats.push(_m.clone());
    f.cols.push(new THREE.Color(hex).multiplyScalar(glow));
    // V11 §2: big crystal SPIRES are collidable (slim inset AABB); small rim
    // growths (s < 1.6) stay soft/pass-through by design.
    if (kind === 'crystal' && s >= 1.6) addCollider(x - 0.26 * s, y - 0.2, z - 0.26 * s, x + 0.26 * s, y + 1.8 * s, z + 0.26 * s);
  }
  function floraTrail(x0, z0, x1, z1, y, hex, n) {   // glowing tuft line (route pointer)
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      fpush('tuft', x0 + (x1 - x0) * t + SR(-0.5, 0.5), y, z0 + (z1 - z0) * t + SR(-0.5, 0.5), SR(0.8, 1.3), hex, 1.7);
    }
  }
  // Tall alien tree: jittered trunk + a crown of glowing pods. Decor, no collider.
  function sTree(x, gy, z, h, hexA, hexB) {
    mesaLayer(x, gy + h, z, h * 0.045, h * 0.1, h, 7, 0.05, 0.3, 's_wood', Math.floor(sRand() * 1e9));
    const tw = h * 0.07 + 0.18;   // V11 §2: trunks are collidable (slim inset AABB)
    addCollider(x - tw, gy, z - tw, x + tw, gy + h * 0.92, z + tw);
    const n = 5 + Math.floor(sRand() * 3);
    for (let i = 0; i < n; i++) {
      const a = SR(0, 6.283), rr = h * SR(0.08, 0.2), yy = gy + h * SR(0.8, 1.04);
      fpush('pod', x + Math.cos(a) * rr, yy, z + Math.sin(a) * rr, SR(1.6, 2.6), sRand() < 0.6 ? hexA : hexB, 2.0);
    }
    fpush('tuft', x + SR(-1, 1), gy, z + SR(-1, 1), SR(0.9, 1.4), PALETTE.lime, 1.5);
  }

  function sMast(x, yBase, z, h, tipKey) {
    addBox(x, yBase + h / 2, z, 0.35, h, 0.35, 's_hull');
    addBox(x, yBase + h * 0.8, z, 2.0, 0.12, 0.12, 's_hull', { collide: false });
    const tip = new THREE.SphereGeometry(0.3, 10, 8);
    tip.translate(x, yBase + h + 0.18, z);
    push(tipKey, tip);
  }

  function sCrate(x, gy, z, s, glowKey) {
    addBox(x, gy + s / 2, z, s, s, s, 's_hull');
    addBox(x, gy + s + 0.03, z, s * 0.7, 0.06, s * 0.7, glowKey, { collide: false });
  }

  // Small merged-geometry helpers (build-time only).
  function hbox(w, h, d, x, y, z) { const b = new THREE.BoxGeometry(w, h, d); b.translate(x, y, z); return b; }
  function hcylX(r, l, x, y, z) { const c = new THREE.CylinderGeometry(r, r, l, 10); c.rotateZ(Math.PI / 2); c.translate(x, y, z); return c; }
  function htorusX(r, t, x, y, z) { const g = new THREE.TorusGeometry(r, t, 6, 16); g.rotateY(Math.PI / 2); g.translate(x, y, z); return g; }
  function wb(w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) {   // tilted wreck slab
    const b = new THREE.BoxGeometry(w, h, d);
    if (rx) b.rotateX(rx); if (ry) b.rotateY(ry); if (rz) b.rotateZ(rz);
    b.translate(x, y, z);
    return b;
  }
  function hmerge(list) {
    const g = mergeGeometries(list, false);
    for (const q of list) q.dispose();
    return g;
  }

  // ---- vendor teleporter cylinders (story-zone buy stations, variant 'cylinder') ----
  // V9 §1: the rotating hologram of the item sold shows from creation as a ghostly
  // advertisement (low opacity, station accent). onPurchased() = bright flash +
  // particle pulse, and the holo turns solid/energized; the gameStart label-reset
  // path (handler below) returns it to ghostly.
  const storyCyls = [];   // { tubeMat, holoMat, holo, energized, flashT, phase, warpPos, ghost, bright }
  const cylTubeGeo = new THREE.CylinderGeometry(0.92, 0.98, 2.5, 20, 1, true);   // open top, shared
  const cylLabelGeo = hmerge([                                                    // twin panels, one mesh
    new THREE.PlaneGeometry(1.02, 0.64).rotateY(-Math.PI / 2),
    new THREE.PlaneGeometry(1.02, 0.64).rotateY(Math.PI / 2),
  ]);
  function addVendorCyl(kind, weaponIndex, x, gy, z, accentHex, trimKey, holoGeo) {
    const accentCss = '#' + accentHex.toString(16).padStart(6, '0');
    addCyl(x, gy + 0.16, z, 1.3, 1.55, 0.32, 's_hull', { seg: 20 });   // pedestal (walkable, 0.32 high)
    addFlatRing(x, gy + 0.36, z, 1.02, 0.07, trimKey, 28);             // base ring
    const cg = new THREE.Group();
    cg.name = 'vendorCyl_' + (kind === 'weapon' ? weaponIndex : kind);
    cg.position.set(x, gy, z);
    const tubeMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(accentHex).multiplyScalar(0.85), transparent: true, opacity: 0.3,
      blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
    });
    const tube = new THREE.Mesh(cylTubeGeo, tubeMat);
    tube.position.y = 1.57;
    cg.add(tube);
    const { tex, setLabel } = makeStationLabel(accentCss);              // floating label (same panel style, smaller)
    const lab = new THREE.Mesh(cylLabelGeo, new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }));
    lab.position.y = 3.35;
    lab.renderOrder = 2;
    cg.add(lab);
    bobbers.push({ obj: lab, baseY: 3.35, amp: 0.08, rate: 1.6, phase: storyCyls.length * 1.7 });
    // Hologram of the item sold — ALWAYS visible (V9 §1): ghostly until bought, then energized.
    const ghost = new THREE.Color(accentHex).multiplyScalar(0.75);
    const bright = new THREE.Color(accentHex).multiplyScalar(2.3);
    const holoMat = new THREE.MeshBasicMaterial({
      color: ghost.clone(), transparent: true, opacity: 0.24,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    const holo = new THREE.Mesh(holoGeo, holoMat);
    holo.position.y = 1.5;
    cg.add(holo);
    addTarget.add(cg);
    const entry = {
      tubeMat, holoMat, holo, energized: false, flashT: Infinity,
      phase: storyCyls.length * 2.3, warpPos: new THREE.Vector3(x, gy + 1.5, z), ghost, bright,
    };
    storyCyls.push(entry);
    const station = {
      kind, weaponIndex, variant: 'cylinder',
      position: new THREE.Vector3(x, gy + 1.0, z), facing: new THREE.Vector3(-1, 0, 0),
      radius: 3.2, setLabel,
      onPurchased() {          // flash + the ghostly ad holo turns solid/energized
        entry.energized = true;
        entry.flashT = 0;
        entry.holoMat.color.copy(entry.bright);
        ctx.particles?.warp?.(entry.warpPos, accentHex);
        ctx.particles?.flash?.(entry.warpPos, accentHex, 7, 0.25, 18);
      },
    };
    buyStations.push(station);
    setLabel(kind === 'shield' ? 'SHIELD STATION' : kind === 'fuel' ? 'FUEL STATION' : 'WEAPON STATION', 'ONLINE');
  }
  // Holo models (one merged geometry each; indexed unless noted).
  const holoScatter = hmerge([
    hbox(0.5, 0.13, 0.11, 0.05, 0, 0), hcylX(0.05, 0.46, -0.3, 0.03, 0),
    hbox(0.22, 0.07, 0.09, -0.24, -0.05, 0), hbox(0.16, 0.12, 0.09, 0.34, -0.03, 0),
    hbox(0.05, 0.13, 0.07, 0.14, -0.11, 0),
  ]);
  const holoPlasma = hmerge([
    hbox(0.4, 0.17, 0.15, 0.1, 0, 0), hcylX(0.075, 0.5, -0.16, 0.02, 0),
    htorusX(0.1, 0.022, -0.42, 0.02, 0), hbox(0.06, 0.14, 0.08, 0.12, -0.13, 0),
  ]);
  const holoRail = hmerge([
    hbox(0.72, 0.035, 0.035, -0.08, 0.05, 0), hbox(0.72, 0.035, 0.035, -0.08, -0.05, 0),
    htorusX(0.075, 0.02, -0.3, 0, 0), htorusX(0.075, 0.02, -0.14, 0, 0), htorusX(0.075, 0.02, 0.02, 0, 0),
    hbox(0.26, 0.13, 0.1, 0.26, -0.01, 0),
  ]);
  const holoShield = hmerge([               // both non-indexed so they merge
    new THREE.IcosahedronGeometry(0.26, 0),
    new THREE.TorusGeometry(0.36, 0.02, 6, 24).toNonIndexed(),
  ]);
  const holoFuel = hmerge([
    new THREE.CylinderGeometry(0.16, 0.16, 0.46, 14),
    new THREE.TorusGeometry(0.165, 0.02, 6, 18).rotateX(Math.PI / 2).translate(0, 0.1, 0),
    new THREE.TorusGeometry(0.165, 0.02, 6, 18).rotateX(Math.PI / 2).translate(0, -0.1, 0),
    hbox(0.06, 0.2, 0.06, 0.2, 0, 0),
  ]);

  // ================= V11 §1 — CONTINUOUS CANYON FLOOR =================
  // A walkable, collidable floor layer (tops ≈ −10.4…−4.5, neighbour steps
  // ≤ 0.45) spans the zone beneath and between the mesas. Exactly three deep
  // chasms pierce it (the fork — crossed by the route's arch bridges — and the
  // two camp-approach moat pits), every rim marked with ember glow strips and
  // rising spark motes, darkness boxed in below. Falling anywhere else lands
  // you on real ground; the cost is the climb back (strata stairs + hop-sized
  // ledge chains, added with the journey below).
  const FL_X0 = 1156, FL_Z0 = -96, FL_T = 24, FL_NX = 15, FL_NZ = 8, FL_Q = 0.45;
  const chasmCell = (i, j) =>
    (i === 10 && (j === 3 || j === 4)) ||          // fork chasm (x 1396–1420, z −24…24)
    (i === 14 && (j === 2 || j === 3 || j === 5)); // camp moat pits (x 1492–1516)
  const flH = [];
  for (let i = 0; i < FL_NX; i++) {
    flH.push([]);
    for (let j = 0; j < FL_NZ; j++) {
      const cx = FL_X0 + (i + 0.5) * FL_T, cz = FL_Z0 + (j + 0.5) * FL_T;
      let h = -7.4 + 1.8 * Math.sin((cx - 1180) * 0.016 + 0.6) * Math.cos(cz * 0.021)
                   + 1.15 * Math.sin(cz * 0.027 + (cx - 1180) * 0.007 + 1.3);
      h = Math.round(h / FL_Q) * FL_Q;
      if (i > 0) h = Math.min(flH[i - 1][j] + FL_Q, Math.max(flH[i - 1][j] - FL_Q, h));
      if (j > 0) h = Math.min(flH[i][j - 1] + FL_Q, Math.max(flH[i][j - 1] - FL_Q, h));
      flH[i].push(h);
    }
  }
  function floorTopAt(x, z) {
    const i = Math.max(0, Math.min(FL_NX - 1, Math.floor((x - FL_X0) / FL_T)));
    const j = Math.max(0, Math.min(FL_NZ - 1, Math.floor((z - FL_Z0) / FL_T)));
    return flH[i][j];
  }
  const inChasmXZ = (x, z) => {
    const i = Math.floor((x - FL_X0) / FL_T), j = Math.floor((z - FL_Z0) / FL_T);
    return i >= 0 && i < FL_NX && j >= 0 && j < FL_NZ && chasmCell(i, j);
  };
  // Painted, collidable slab (floor tiles, skirts, strata steps). Art pass:
  // rock-keyed slabs (bridge decks, stair treads) keep strata on the FLANKS
  // only — the walkable top splits off to the mottled-soil batch with a
  // per-mesh UV jiggle; AO lo colours lifted ~30% (violet-grey, never black).
  // V15 §5b: `uvs` rescales the SIDE-face UVs only (boxGeo tiles at the 4 m
  // panel TILE; rock-keyed slabs pass TILE/RTILE so their strata banding
  // repeats at the 9 m rock tile like every mesa flank — the massif's interior
  // walls read badly stretched/over-tiled without it). Walkable tops keep
  // their soil tiling untouched.
  function sSlab(cx, top, cz, w, d, h = 7, key = 's_soil', tint = 0, uvs = 1) {
    const g = boxGeo(w, h, d);
    const t = tint || (0.88 + 0.24 * sRand());
    if (key === 's_soil') {
      paintGeoY(g, 0x928c9e, 0xfffefa, t);
      g.translate(cx, top - h / 2, cz);
      push(key, g);
    } else {
      const parts = splitTopFace(g, 2);
      if (uvs !== 1) {
        const su = parts.main.attributes.uv;
        for (let i = 0; i < su.count; i++) su.setXY(i, su.getX(i) * uvs, su.getY(i) * uvs);
      }
      paintGeoY(parts.main, 0x9a91ad, 0xfffefa, t);
      parts.main.translate(cx, top - h / 2, cz);
      push(key, parts.main);
      jiggleUV(parts.top);   // boxGeo already tiles the top at TILE metres
      paintFlat(parts.top, 0xffffff, t);
      parts.top.translate(cx, top - h / 2, cz);
      push('s_top', parts.top);
    }
    addCollider(cx - w / 2, top - h, cz - d / 2, cx + w / 2, top, cz + d / 2);
  }
  const emberCol = new THREE.Color(2.6, 1.0, 0.3);
  const rimMids = [];
  {
    const dirs = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    for (let i = 0; i < FL_NX; i++) for (let j = 0; j < FL_NZ; j++) {
      if (chasmCell(i, j)) continue;
      const cx = FL_X0 + (i + 0.5) * FL_T, cz = FL_Z0 + (j + 0.5) * FL_T, top = flH[i][j];
      sSlab(cx, top, cz, FL_T, FL_T);
      // chasm-rim marking: ember strip + rising spark motes along any edge shared with a pit
      for (const [di, dj] of dirs) {
        const ni = i + di, nj = j + dj;
        if (ni < 0 || ni >= FL_NX || nj < 0 || nj >= FL_NZ || !chasmCell(ni, nj)) continue;
        const ex = di !== 0 ? FL_X0 + (di > 0 ? ni : i) * FL_T : cx;
        const ez = dj !== 0 ? FL_Z0 + (dj > 0 ? nj : j) * FL_T : cz;
        if (di !== 0) addBox(ex - di * 0.45, top + 0.05, cz, 0.3, 0.1, FL_T - 0.4, 's_ember', { collide: false });
        else addBox(cx, top + 0.05, ez - dj * 0.45, FL_T - 0.4, 0.1, 0.3, 's_ember', { collide: false });
        for (let k = 0; k < 5; k++) {
          const t = (k + 0.5) / 5;
          if (di !== 0) addMote(ex - di * 0.7, top + 0.2, cz - FL_T / 2 + t * FL_T, 8 + sRand() * 4, emberCol);
          else addMote(cx - FL_T / 2 + t * FL_T, top + 0.2, ez - dj * 0.7, 8 + sRand() * 4, emberCol);
        }
        rimMids.push({ x: di !== 0 ? ex - di * 1.4 : cx, y: top, z: dj !== 0 ? ez - dj * 1.4 : cz });
      }
    }
  }
  // camp-face skirt slabs (fill the 2 m seam between the floor grid and the mesa on non-moat rows)
  for (const j of [1, 4, 6]) sSlab(1517.75, flH[14][j], FL_Z0 + (j + 0.5) * FL_T, 3.5, FL_T);
  // darkness below the three pits (inward-facing box) + vent-glow patches + deep motes
  {
    const darks = [];
    const pits = [[1408, 0, 24, 48], [1505, -24, 26, 48], [1505, 36, 26, 24]];   // cx, cz, w, d
    for (const [px, pz, pw, pd] of pits) {
      darks.push(hbox(pw, 19, pd, px, -27, pz));
      for (let k = 0; k < 4; k++) addMote(px + SR(-pw / 3, pw / 3), -15, pz + SR(-pd / 3, pd / 3), 20 + sRand() * 6, emberCol);
    }
    const darkMesh = new THREE.Mesh(hmerge(darks), new THREE.MeshBasicMaterial({ color: 0x05040c, side: THREE.BackSide }));
    darkMesh.name = 'storyPitDark';
    addTarget.add(darkMesh);
    const vc = document.createElement('canvas');   // radial ember gradient for the vent glow
    vc.width = vc.height = 128;
    const vg = vc.getContext('2d');
    const vgr = vg.createRadialGradient(64, 64, 4, 64, 64, 62);
    vgr.addColorStop(0, 'rgba(255,140,40,0.85)');
    vgr.addColorStop(0.55, 'rgba(220,70,20,0.35)');
    vgr.addColorStop(1, 'rgba(120,20,0,0)');
    vg.fillStyle = vgr;
    vg.fillRect(0, 0, 128, 128);
    const ventTex = new THREE.CanvasTexture(vc);
    ventTex.colorSpace = THREE.SRGBColorSpace;
    const glows = pits.map(([px, pz, pw, pd]) =>
      new THREE.PlaneGeometry(pw - 2, pd - 2).rotateX(-Math.PI / 2).translate(px, -20, pz));
    const ventMat = new THREE.MeshBasicMaterial({
      map: ventTex, color: new THREE.Color(1.9, 1.9, 1.9), transparent: true, opacity: 0.55,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    const ventMesh = new THREE.Mesh(hmerge(glows), ventMat);
    ventMesh.name = 'storyPitVents';
    addTarget.add(ventMesh);
  }
  // the route's arch bridges across the fork chasm (V11 §1)
  {
    const f1 = flH[9][3], f2 = flH[11][3], bt = Math.min(f1, f2);
    sSlab(1408, bt, -2, 30, 3.4, 1.2, 's_rockB');
    // half-step shims sit ON the bridge deck, flush with the floor-tile edges
    // (x 1396 / 1420), splitting any tile↔bridge rise into two ≤ 0.45 steps
    if (f1 - bt > 0.05) sSlab(1397.2, bt + (f1 - bt) / 2, -2, 2.4, 3.4, 0.7, 's_rockB');
    if (f2 - bt > 0.05) sSlab(1418.8, bt + (f2 - bt) / 2, -2, 2.4, 3.4, 0.7, 's_rockB');
    sArch2(1401, bt + 0.4, -2, 4.6, true, 0.8, 0, { pillarBase: -34 });
    sArch2(1415, bt + 0.4, -2, 4.1, true, 0.7, 0, { pillarBase: -34 });
    hopNodes.push(new THREE.Vector3(1408, bt, -2));
  }
  // strata stairs: rock-slab flights, risers ≤ 0.45, walker hop nodes at base/mid/top
  function sStairs(sx, sz, y0, axis, dir, length, y1, width) {
    const rise = y1 - y0;
    const n = Math.max(1, Math.ceil(Math.abs(rise) / RISER));
    const riser = rise / n, tread = length / n;
    const ax = axis === 'x';
    for (let i = 0; i < n; i++) {
      const top = y0 + (i + 1) * riser;
      const from = i * tread, len = length - from, mid = from + len / 2;
      if (ax) sSlab(sx + dir * mid, top, sz, len, width, Math.abs(riser) + 0.6, 's_rockB', 0.95);
      else sSlab(sx, top, sz + dir * mid, width, len, Math.abs(riser) + 0.6, 's_rockB', 0.95);
    }
    const nx = (t) => ax ? sx + dir * t : sx, nz = (t) => ax ? sz : sz + dir * t;
    hopNodes.push(
      new THREE.Vector3(nx(1), y0, nz(1)),
      new THREE.Vector3(nx(length * 0.5), (y0 + y1) / 2, nz(length * 0.5)),
      new THREE.Vector3(nx(length - 0.5), y1, nz(length - 0.5)),
    );
  }
  // hop-sized ledge chain from the floor at (x0,z0) up to a mesa rim at (x1,z1):
  // every rise ≤ 4.6 m (< HOP_APEX 4.9 — walkers can pursue; the player jet-hops).
  function hopChain(x0, z0, x1, z1, top, r = 2.3) {
    const f = floorTopAt(x0, z0);
    const T = top - f;
    const n = Math.max(1, Math.ceil((T - 4.6) / 4.4));
    for (let i = 0; i < n; i++) {
      const u = n === 1 ? 0.5 : i / (n - 1);
      const t = n === 1 ? f + T * 0.5 : f + 4.3 + i * ((top - 4.6 - (f + 4.3)) / (n - 1));
      sLedge(x0 + (x1 - x0) * u, t, z0 + (z1 - z0) * u, r, t - f + 1.5, { node: true });
    }
  }
  // floor hop nodes along the canyon spine so fallen walkers route back toward the climbs
  for (const [nxx, nzz] of [[1218, 4], [1240, -2], [1262, -4], [1288, 6], [1312, -2], [1338, 8],
                            [1362, -4], [1388, 10], [1428, 8], [1452, -6], [1474, 10], [1500, 10]]) {
    hopNodes.push(new THREE.Vector3(nxx, floorTopAt(nxx, nzz), nzz));
  }
  // level-0 minimap footprints: merged solid-tile runs per row (V11 §1; hud shades these darker)
  for (let j = 0; j < FL_NZ; j++) {
    let i0 = -1;
    for (let i = 0; i <= FL_NX; i++) {
      const solid = i < FL_NX && !chasmCell(i, j);
      if (solid && i0 < 0) i0 = i;
      else if (!solid && i0 >= 0) {
        storyFoot.push({ x: FL_X0 + i0 * FL_T, z: FL_Z0 + j * FL_T, w: (i - i0) * FL_T, d: FL_T, level: 0 });
        i0 = -1;
      }
    }
  }
  // canyon-wall perimeter: a rocky rim ridge near the (extended) floor edges —
  // the floor now runs one tile past the zone bounds, so ground, not void, lies
  // beyond any gap between the rocks (V11 §1: lethal drops are the chasms only)
  for (let x = 1190; x <= 1510; x += 27) {
    if (!inChasmXZ(x, -90)) sRock(x + SR(-4, 4), floorTopAt(x, -90) + 1, -90 + SR(-3, 2), SR(4.2, 6.2), SR(1.2, 1.8), { yawOnly: true });
    if (!inChasmXZ(x, 90)) sRock(x + SR(-4, 4), floorTopAt(x, 90) + 1, 90 + SR(-2, 3), SR(4.2, 6.2), SR(1.2, 1.8), { yawOnly: true });
  }
  for (const wz of [-52, -26, 0, 26, 52]) {
    sRock(1160 + SR(-2, 2), floorTopAt(1160, wz) + 1, wz + SR(-4, 4), SR(4, 5.5), SR(1.3, 1.9), { yawOnly: true });
  }
  // ---- V11 §4 dense detail scatter (instanced; denser near the path spine) ----
  {
    const SPINE = [[1200, 0], [1250, 0], [1300, -2], [1355, 8], [1392, 4], [1430, 10], [1478, 0], [1512, 6], [1521, 10]];
    const spineZ = (x) => {
      if (x <= SPINE[0][0]) return SPINE[0][1];
      for (let i = 1; i < SPINE.length; i++) {
        if (x <= SPINE[i][0]) {
          const [x0, z0] = SPINE[i - 1], [x1, z1] = SPINE[i];
          return z0 + (z1 - z0) * ((x - x0) / (x1 - x0));
        }
      }
      return SPINE[SPINE.length - 1][1];
    };
    const PEB = [0x8f84a8, 0x7d95a0, 0x9a8fa0, 0x6f7f92, 0xa89fb8, 0x87907e];
    let placed = 0, tries = 0;
    while (placed < 250 && tries++ < 900) {   // floor pebbles/rubble
      const x = SR(1186, 1512);
      const z = sRand() < 0.65 ? spineZ(x) + SR(-13, 13) : SR(-64, 64);
      if (inChasmXZ(x, z)) continue;
      fpush('pebble', x, floorTopAt(x, z) + 0.02, z, SR(0.5, 2.4), PEB[Math.floor(sRand() * PEB.length)], 0.72, 0.5);
      placed++;
    }
    for (let k = 0; k < 70; k++) {            // glowing tuft patches on the floor
      const x = SR(1188, 1510);
      const z = sRand() < 0.7 ? spineZ(x) + SR(-11, 11) : SR(-60, 60);
      if (inChasmXZ(x, z)) continue;
      fpush('tuft', x, floorTopAt(x, z), z, SR(0.8, 1.5), sRand() < 0.5 ? 0x36f0c0 : PALETTE.lime, 1.5);
    }
    for (let k = 0; k < rimMids.length; k += 2) {   // crystal shard clusters on the chasm rims
      const m = rimMids[k];
      fpush('crystal', m.x + SR(-1, 1), m.y, m.z + SR(-3, 3), SR(0.7, 1.3), sRand() < 0.5 ? PALETTE.orange : PALETTE.magenta, 2.2);
      fpush('crystal', m.x + SR(-1, 1), m.y, m.z + SR(-3, 3), SR(0.5, 1.0), PALETTE.magenta, 2.0);
    }
    // mesa-top scatter along the route (cx, cz, top, r)
    const TOPS = [[1200, 0, 0, 10], [1248, -4, 4.5, 5], [1272, 6, 7, 7], [1293, -8, 8, 8], [1310, 8, 9, 6.5],
                  [1334, -4, 11, 7], [1354, 10, 12.5, 7.5], [1372, -6, 14, 7], [1392, 4, 16, 5], [1410, 16, 12, 6],
                  [1428, 24, 10, 7], [1448, 18, 10, 7], [1462, 8, 11.5, 6], [1478, 0, 14, 10], [1498, 6, 10, 5.5], [1513, -2, 7.5, 4.5]];
    for (const [tx, tz, ty, tr] of TOPS) {
      const nP = 3 + Math.floor(sRand() * 4);
      for (let k = 0; k < nP; k++) {
        const a = SR(0, 6.283), rr = tr * SR(0.15, 0.85);
        fpush('pebble', tx + Math.cos(a) * rr, ty + 0.02, tz + Math.sin(a) * rr, SR(0.4, 1.3), PEB[Math.floor(sRand() * PEB.length)], 0.72, 0.5);
      }
    }
    for (let k = 0; k < 50; k++) {            // camp yard rubble
      const x = SR(1526, 1636), z = SR(-50, 50);
      if (x > 1543 && x < 1561 && z > -38 && z < -19) continue;   // core pit
      fpush('pebble', x, x > 1596 ? 6.47 : 6.02, z, SR(0.4, 1.6), PEB[Math.floor(sRand() * PEB.length)], 0.6, 0.5);
    }
  }

  // ======================= BUILD THE JOURNEY (west → east) =======================
  // V10 §3: same verified topology as V9 (every top position/radius unchanged),
  // organic alien terrain instead of station platforms.
  // ---- Start plaza: broad landing mesa (vendor-free, safe) ----
  sMesa(1200, 0, 0, 13, PALETTE.cyan);
  sArch2(1210, 0, 0, 4, true);                                  // natural rock arch over the route exit
  sCrate(1195, 0, 6, 1.6, 's_cyan');                            // drop-pod supply crates (your gear)
  sCrate(1205, 0, -7, 1.4, 's_cyan');
  sTree(1193, 0, -4, 9, PALETTE.cyan, PALETTE.magenta);
  fpush('crystal', 1212, 0, 3.2, 3.0, PALETTE.cyan, 2.4);       // waymark crystals flanking the exit
  fpush('crystal', 1212, 0, -3.2, 2.6, PALETTE.cyan, 2.4);

  // ---- Approach hops (plaza → encounter cluster 1; light dash/jet gaps) ----
  sMesa(1227, 1.5, 7, 7.5, PALETTE.cyan);
  sRock(1240, -3, 1, 3.5);                                      // catch rock under the gap
  sMesa(1248, 4.5, -4, 7, PALETTE.magenta);

  // ---- Encounter cluster 1 (dormant pack posts — three close mesas) ----
  sMesa(1272, 7, 6, 9, PALETTE.cyan);                           // E1
  sMesa(1293, 8, -8, 10, PALETTE.cyan);                         // E2 (dropship spot at its centre)
  sMesa(1310, 9, 8, 8.5, PALETTE.magenta);                      // E3
  sRock(1299, 8.8, -14, 1.4); sRock(1313, 9.7, 3, 1.2);         // cover boulders, clear of the landing spot
  sTree(1276, 7, 11, 8, PALETTE.cyan, PALETTE.lime);
  sRock(1322, -1, 2, 3.5);                                      // stepping boulder toward cluster 2 (floor-rooted)

  // ---- Optional side islet A: scenic spore garden below cluster 1 (south) ----
  sMesa(1288, 4, 30, 5.5, PALETTE.cyan);
  sRock(1284, -3.5, 24, 2.6);
  sTree(1286, 4, 28, 7, PALETTE.magenta, PALETTE.cyan);
  for (let i = 0; i < 5; i++) fpush('mush', 1289 + SR(-1.5, 1.5), 4, 31 + SR(-1.5, 1.5), SR(0.8, 1.6), PALETTE.magenta, 2.1);

  // ---- Encounter cluster 2 (dormant pack right before the shield islet) ----
  sMesa(1334, 11, -4, 9, PALETTE.magenta);                      // F1
  sMesa(1354, 12.5, 10, 9.5, PALETTE.cyan);                     // F2 (dropship spot at its centre)
  sMesa(1372, 14, -6, 9, PALETTE.cyan);                         // F3
  sTree(1330, 11, -9, 8.5, PALETTE.magenta, PALETTE.cyan);
  sRock(1376, 14.7, -12, 1.3); sRock(1349, 13.3, 16, 1.5);      // cover boulders

  // ---- Optional side islet B: vantage butte high above cluster 2 (jet only) ----
  sMesa(1348, 21, -28, 4.5, PALETTE.violet);
  fpush('crystal', 1349.5, 21, -30, 4.2, PALETTE.violet, 2.5);  // beacon spire on the perch

  // ---- Shield islet shelf (V9 §4: the Shield cylinder ALONE, right after encounter 2) ----
  // Stepping stones make the F3 → islet canyon gap walk+jump-able.
  sLedge(1380, 14.8, -2, 1.9, 23);    // stepping needles (V11: rooted down to the canyon floor)
  sLedge(1386, 15.4, 1, 1.8, 23.8);
  sMesa(1392, 16, 4, 6.5, PALETTE.cyan);
  // V13 §4: the Shield cylinder moves to the START PLAZA at the foot of the
  // spawn descent — visible from the overlook pad line down.
  addVendorCyl('shield', null, 1204, 0, 10, PALETTE.cyan, 's_cyan', holoShield);
  // fork pointers: colour-coded bioluminescent tuft trails toward each road
  floraTrail(1392, 4, 1396.5, -0.5, 16, PALETTE.orange, 5);     // → high road (Scatter)
  floraTrail(1392, 4, 1395.5, 8.5, 16, PALETTE.magenta, 5);     // → low road (Plasma)
  sRock(1408, -2, 6, 4.5, 3, { yawOnly: true });                // divider pillar rising out of the fork chasm
  fpush('crystal', 1424, floorTopAt(1424, 2), 2, 2.4, PALETTE.violet, 2.2);   // waymark spire on the east rim

  // ---- FORK · HIGH ROAD (north): jet/dash butte chain to the Scatter perch ----
  // Gaps ~9–12 m with 3–4 m climbs — dash or jetpack territory. Every butte tops
  // a hop node (sMesa) with ≤ 4.9 m climbs so walkers/rippers can pursue.
  sMesa(1408, 20, -14, 5.5, PALETTE.orange);                    // H1 (+4 from the islet)
  sMesa(1424, 24, -26, 5, PALETTE.orange);                      // H2 (+4)
  sMesa(1442, 27, -18, 6, PALETTE.orange);                      // perch butte (V12: the Scatter
  // cylinder moved to the spire-field edge — placed with the basin build below)
  sMesa(1458, 22, -10, 5.5, PALETTE.orange);                    // H3 (descent toward the rejoin)
  sRock(1416, 0, -20, 3.2, 4.5, { yawOnly: true });             // catch pillars under the chain (rooted in chasm/floor)
  sRock(1444, 6, -14, 3, 3.2, { yawOnly: true });
  sRock(1414, 6, -34, 6, 2.4, { yawOnly: true });               // outer wall behind the chain
  sRock(1438, 8, -32, 5.5, 2.6, { yawOnly: true });
  sArch2(1450, 25, -26, 5, false, 0.8, 0.12, { pillarBase: -7 });   // scenic arch on rock needles

  // ---- FORK · LOW ROAD (south): canyon floor, walkable/hoppable, Plasma alcove ----
  // Touching-or-small gaps (≤ 3 m) and ≤ 1.5 m climbs — traversable with plain jumps.
  sMesa(1410, 12, 16, 8, PALETTE.magenta);                      // L1 drop-in from the shield islet
  sArch2(1402, 12, 10, 5.5, true, 0.7, 0, { pillarBase: -34 }); // fly-through arch on needles out of the chasm
  sMesa(1428, 10, 24, 9, PALETTE.magenta);                      // L2
  sMesa(1448, 10, 18, 9, PALETTE.magenta);                      // L3
  sMesa(1452, 10, 28, 5, PALETTE.magenta);                      // side alcove off L3 (V12: the Plasma
  // cylinder moved to the warren mouth — placed with the basin build below)
  sMesa(1462, 11.5, 8, 8, PALETTE.magenta);                     // L4
  // Rock step seated on L4's east rim (base 11.5 = L4 top, outside the post's
  // r≈12 collider footprint): two ~1.3 m jumps take the low road up to the post.
  sLedge(1466.5, 12.7, 7, 3, 1.6, { foot: true, node: true });
  sTree(1425, 10, 29, 10, PALETTE.magenta, PALETTE.cyan);       // canyon tree on L2
  sRock(1412, 0, 33, 7); sRock(1436, 0, 41, 8); sRock(1460, 0, 38, 6.5);   // south canyon wall (floor-rooted)
  sRock(1430, 2, -1, 5.5, 2.2, { yawOnly: true });              // mid ridge between the roads
  sRock(1448, 2, 0, 4.5, 2.1, { yawOnly: true });
  sRock(1430, -4, 10, 6, 1, { yawOnly: true });                 // low-road floor boulder (V11 §2: collidable)

  // ---- Forward Post shelf (fork REJOIN): Jet-Tank cylinder + third encounter ----
  sMesa(1478, 14, 0, 12, PALETTE.lime);
  addBox(1471.5, 14.6, 3, 3.6, 1.2, 0.8, 's_metal');            // barricades (outpost tech)
  addBox(1471.5, 15.26, 3, 3.6, 0.08, 0.14, 's_lime');          // V15 audit: barricade trims collidable
  addBox(1484.5, 14.6, -1, 0.8, 1.2, 3.6, 's_metal');
  addBox(1484.5, 15.26, -1, 0.14, 0.08, 3.6, 's_lime');
  sCrate(1483, 14, -9, 1.5, 's_lime');
  sCrate(1472, 14, -7, 1.2, 's_orange');
  sMast(1486, 14, -8, 7, 's_orange');
  addFlatRing(1478, 14.06, 0, 6.4, 0.1, 's_lime', 40);
  addStrip(1483.5, 5.5, 1478, 0, 14.05, 0.14, 0.06, 's_lime');
  // V14.2: the Jet-Tank cylinder stands directly beside the Shield vendor on the SAME
  // plaza slab (explicit y=0 like the shield — floorTopAt(1210,4) sampled the surface
  // UNDER the plaza and buried the vendor in a walled pocket).
  addVendorCyl('fuel', null, 1198, 0, 6, PALETTE.lime, 's_lime', holoFuel);   // probed: solid slab (the 1209,5 spot skirted the east drop-off)

  // ---- Camp approach: descent + Rail cylinder on a rock-shelf butte by the gate ----
  sMesa(1498, 10, 6, 7, PALETTE.red);                           // G1 (first red accent)
  sMesa(1513, 7.5, -2, 6, PALETTE.red);                         // G2 gate ramp onto the mesa rim
  {                                                             // gate flank butte (south of the gate)
    // V13 §4: the Rail cylinder moved to the spire-field flank (placed with the
    // basin build below) — the butte stays as a vantage shelf by the gate.
    const TWX = 1508, TWZ = 16;
    sMesa(TWX, 13, TWZ, 4, PALETTE.violet, { node: false, flora: false });   // shelf top y 13, foot 8×8
    addFlatRing(TWX, 13.06, TWZ, 3.7, 0.09, 's_violet', 26);
    hopNodes.push(new THREE.Vector3(TWX - 2, 13, TWZ - 2));     // shelf edge
    fpush('crystal', TWX + 3.2, 9.5, TWZ + 2.5, 1.8, PALETTE.violet, 2.3);   // growth on the flank
  }

  // ---- V11 §1 climb-backs: every mesa group reachable from the canyon floor ----
  // Strata stairs (risers ≤ 0.45) for the flagship walk-ups; hop-sized ledge
  // chains (each rise ≤ 4.6 m < HOP_APEX) everywhere else, all with hop nodes
  // so fallen walkers pursue back up. Verified against mesa collider radii.
  sStairs(1196, 25.3, floorTopAt(1196, 25), 'z', -1, 13.5, 0, 3.2); // floor → start plaza (south flank; top edge z 11.8 tucks under the plaza's k=5 disc-collider strip)
  hopChain(1256, -8, 1263, 0, 7);          // floor → E1 (encounter cluster 1)
  hopChain(1280, 40, 1284, 35, 4);         // floor → side islet A
  hopChain(1316, -16, 1326, -9, 11);       // floor → F1 (encounter cluster 2)
  hopChain(1330, -40, 1343.5, -30.5, 21);  // floor → vantage butte B
  hopChain(1382, -12, 1390.5, -2.5, 16);   // floor → Shield islet (fork mouth)
  hopChain(1421, 38, 1428.5, 33, 10);      // floor → L2 (low road)
  hopChain(1450, -32, 1456, -16.5, 22);    // floor → H3 (high road descent butte)
  hopChain(1462, -18, 1469, -10, 14);      // floor → Forward Post
  sLedge(1504.5, 9.2, 11, 2.2, 16.7, { node: true });  // G1/G2 → Rail flank butte hop step (floor-rooted column)

  // ---- Enemy camp: walls + factory kept, re-grounded on a broad rock mesa ----
  campMesa(1583, 6, 0, 130, 124, -40);                          // mesa top y 6 (collider x 1518..1648, z ±62 — unchanged)
  storyFoot.push({ x: 1518, z: -62, w: 130, d: 124, level: 1 });
  sRock(1521, -2, -34, 8, 1); sRock(1523, -3, 36, 8, 1);        // rocky skirt in the moats (V11 §2: collidable)
  sRock(1646, 0, 22, 7, 1); sRock(1641, -2, -46, 8, 1);
  // perimeter walls (tops walkable) with red light strips. Art pass §2b:
  // sub-bloom seam-light trims every ~8 m along BOTH big faces so the slabs
  // read as modeled surfaces from the gate approach at dusk-side angles.
  const sWall = (cx, cz, w, d) => {
    addBox(cx, 9.5, cz, w, 7, d, 's_metal');
    // V15 collision audit §1: the wall-top light strip is opaque and stands
    // proud of the wall top — collidable (flush 8 cm curb; step-up eats it).
    addBox(cx, 13.06, cz, Math.max(w - 0.6, 0.2), 0.08, Math.max(d - 0.6, 0.2), 's_red');
    if (d > w) {
      for (let z = cz - d / 2 + 4; z <= cz + d / 2 - 3; z += 8) {
        for (const fs of [-1, 1]) addBox(cx + fs * (w / 2 + 0.07), 9.3, z, 0.1, 5.4, 0.5, 's_seam', { collide: false });
      }
    } else {
      for (let x = cx - w / 2 + 4; x <= cx + w / 2 - 3; x += 8) {
        for (const fs of [-1, 1]) addBox(x, 9.3, cz + fs * (d / 2 + 0.07), 0.5, 5.4, 0.1, 's_seam', { collide: false });
      }
    }
    storyFoot.push({ x: cx - w / 2, z: cz - d / 2, w, d, level: 1 });
  };
  sWall(1524, 33, 2, 46); sWall(1524, -33, 2, 46);              // west (gate gap z −10..10)
  sWall(1642, 0, 2, 112);                                       // east
  sWall(1583, 56, 116, 2); sWall(1583, -56, 116, 2);            // north / south
  for (const gz of [-11, 11]) {                                 // gate pylons
    addBox(1524, 10.5, gz, 3, 9, 3, 's_metal');
    addBox(1524, 15.2, gz, 3.4, 0.3, 3.4, 's_red');   // V15 audit: cap is solid-looking → collidable
    addBox(1522.42, 10.2, gz, 0.1, 7.2, 0.7, 's_seam', { collide: false });                     // west-face seam light
    addBox(1524, 10.2, gz - Math.sign(gz) * 1.57, 0.7, 7.2, 0.1, 's_seam', { collide: false }); // gate-jamb seam light
  }
  addStrip(1524, -10, 1524, 10, 6.06, 0.5, 0.07, 's_red');      // gate threshold glow
  // corner guard towers (walkable caps)
  const sTower = (x, z) => {
    addCyl(x, 11, z, 2.4, 2.9, 10, 's_hull', { seg: 18 });
    addCyl(x, 16.3, z, 3.4, 3.0, 0.6, 's_metal', { K: 6, seg: 22 });
    addFlatRing(x, 16.68, z, 3.15, 0.09, 's_red', 26);
    for (let k = 0; k < 4; k++) {
      const a = k * Math.PI / 2 + Math.PI / 4;
      addBox(x + Math.cos(a) * 2.9, 17.0, z + Math.sin(a) * 2.9, 0.7, 0.7, 0.7, 's_metal');
    }
    storyFoot.push({ x: x - 3.4, z: z - 3.4, w: 6.8, d: 6.8, level: 1 });
  };
  sTower(1527, 52); sTower(1527, -52); sTower(1639, 52); sTower(1639, -52);
  // V11 §3: WALKABLE ramparts — steel stair flights from the yard to the wall tops
  function campStairs(sx, sz, axis, dir, length, y1, width) {
    const y0 = 6, rise = y1 - y0, n = Math.ceil(rise / RISER), riser = rise / n, tread = length / n;
    const ax = axis === 'x';
    for (let i = 0; i < n; i++) {
      const top = y0 + (i + 1) * riser, from = i * tread, len = length - from, mid = from + len / 2;
      if (ax) addBox(sx + dir * mid, top - riser / 2, sz, len, riser, width, 's_metal');
      else addBox(sx, top - riser / 2, sz + dir * mid, width, riser, len, 's_metal');
    }
    hopNodes.push(
      new THREE.Vector3(ax ? sx + dir * length * 0.5 : sx, (y0 + y1) / 2, ax ? sz : sz + dir * length * 0.5),
      new THREE.Vector3(ax ? sx + dir * (length - 0.5) : sx, y1, ax ? sz : sz + dir * (length - 0.5)),
    );
  }
  campStairs(1533, 53.6, 'x', 1, 11, 13, 2.8);    // NW: yard → north rampart
  campStairs(1630, -53.6, 'x', -1, 11, 13, 2.8);  // SE: yard → south rampart
  // climbable guard towers: two 1.8 m crate-steps from the adjoining wall top to each cap
  for (const [tx, tz] of [[1527, 52], [1527, -52], [1639, 52], [1639, -52]]) {
    const wx = tx < 1580 ? 1524 : 1642;
    const sg = Math.sign(tz);
    addBox(wx, 13.9, tz - sg * 5.6, 1.7, 1.8, 1.7, 's_metal');   // wall top 13 → 14.8
    addBox(wx, 15.7, tz - sg * 3.6, 1.7, 1.8, 1.7, 's_metal');   // 14.8 → 16.6 (cap level)
  }
  // V11 §1: moat-rim strata ramp — canyon floor → the camp's outer rim strip at the gate
  sStairs(1495.5, 23, floorTopAt(1500, 12), 'x', 1, 22, 6, 3.2);
  hopNodes.push(new THREE.Vector3(1520.5, 6, 18), new THREE.Vector3(1521, 6, 2));   // rim strip → gate mouth
  // catch aprons under the camp's outer rims (falling off the mesa lands you low, alive)
  sSlab(1583, -6.4, -68, 130, 12); sSlab(1583, -6.4, 68, 130, 12); sSlab(1656.5, -6.4, 0, 17, 148);
  storyFoot.push({ x: 1518, z: -74, w: 130, d: 12, level: 0 }, { x: 1518, z: 62, w: 130, d: 12, level: 0 },
                 { x: 1648, z: -74, w: 17, d: 148, level: 0 });
  // V11 §1: apron hop nodes + ledge climb-backs so guards knocked off the camp
  // rims pursue back up (apron −6.4 → mesa top 6 is 12.4 m — far beyond
  // HOP_APEX). Two sLedge steps per apron with EXPLICIT tops (hopChain would
  // root at floorTopAt, undefined under the aprons) keep every rise ≤ 4.6 m:
  // apron −6.4 → −2.0 → +2.4 → rim y 6. Ledge centres sit just OUTSIDE the
  // mesa collider (x 1648 / z ±62) so their hop nodes aren't inside the rock;
  // r 2.2 abuts the flank, and the tops clear its outward flare (≤ ~2 m here).
  for (const ax of [1530, 1555, 1580, 1605, 1630]) {   // apron nodes, ≤ 25 m apart
    hopNodes.push(new THREE.Vector3(ax, -6.4, -68), new THREE.Vector3(ax, -6.4, 68));
  }
  for (const az of [-55, -30, 0, 30, 55]) hopNodes.push(new THREE.Vector3(1657, -6.4, az));
  for (const sz of [-1, 1]) {                          // north/south apron climb-backs
    sLedge(1579, -2.0, sz * 64.5, 2.2, 4.5, { node: true });
    sLedge(1587, 2.4, sz * 64.3, 2.2, 9.0, { node: true });
    hopNodes.push(new THREE.Vector3(1587, 6, sz * 59.5));   // outer rim strip (walls sit at z ±56, mesa runs to ±62)
  }
  sLedge(1652.5, -2.0, -3, 2.2, 4.5, { node: true });  // east apron climb-back
  sLedge(1652.5, 2.4, 5, 2.2, 9.0, { node: true });
  hopNodes.push(new THREE.Vector3(1645.5, 6, 5));      // east rim strip (wall at x 1642, mesa to 1648)
  // rim-strip node chains (gaps 3–30 m) so rim pursuit rounds the corners to the
  // gate-mouth nodes at (1521,6,2)/(1520.5,6,18) and continues into the yard
  for (const sz of [-1, 1]) {
    for (const rx of [1533, 1561, 1615, 1644]) hopNodes.push(new THREE.Vector3(rx, 6, sz * 59.5));
    hopNodes.push(new THREE.Vector3(1520.8, 6, sz * 59.5), new THREE.Vector3(1520.8, 6, sz * 40));
  }
  hopNodes.push(new THREE.Vector3(1520.8, 6, -16));    // south-of-gate step (west strip, clear of the pylons)
  for (const rz of [-51, -23, 33]) hopNodes.push(new THREE.Vector3(1645.5, 6, rz));
  // moat rims on the camp side (the west/floor rims are marked by the grid pass)
  addBox(1518.9, 6.05, -24, 0.3, 0.1, 44, 's_ember', { collide: false });
  addBox(1518.9, 6.05, 36, 0.3, 0.1, 22, 's_ember', { collide: false });
  for (let k = 0; k < 5; k++) {
    addMote(1518.7, 6.2, -44 + k * 9, 8 + sRand() * 4, emberCol);
    addMote(1518.7, 6.2, 27 + k * 4.5, 8 + sRand() * 4, emberCol);
  }
  // yard furniture
  addFlatRing(1580, 6.06, 0, 5, 0.12, 's_red', 36);             // muster ring at camp centre
  addStrip(1526, 0, 1596, 0, 6.06, 0.2, 0.07, 's_red');         // trunk conduit gate → factory pad
  addStrip(1580, 0, 1554, -26, 6.06, 0.16, 0.06, 's_orange');   // spur → fusion core
  addStrip(1580, 0, 1590, 36, 6.06, 0.16, 0.06, 's_orange');    // spur → control tower
  sCrate(1541, 6, 18, 1.6, 's_red'); sCrate(1537, 6, -22, 1.9, 's_orange');
  sCrate(1604, 6, 46, 1.7, 's_orange');
  sCrate(1570, 6, -12, 1.4, 's_red'); sCrate(1630, 6, -48, 1.8, 's_red');
  sMast(1536, 6, 8, 7, 's_orange'); sMast(1536, 6, -8, 7, 's_orange'); sMast(1594, 6, 20, 8, 's_red');
  // ---- V11 §3 cargo yard (NW quadrant): walkable crate stacks + landing pad ----
  sCrate(1538, 6, 28, 2.0, 's_red'); sCrate(1541.6, 6, 30.8, 1.8, 's_orange'); sCrate(1537.4, 6, 32.6, 1.5, 's_red');
  addBox(1539.8, 8.95, 29.4, 1.6, 1.9, 1.6, 's_hull');          // stacked tier (hop step, top 9.9)
  addCyl(1556, 6.42, 42, 6.2, 6.6, 0.35, 's_metal', { K: 6, seg: 26 });   // landing pad, top 6.6
  addFlatRing(1556, 6.66, 42, 5.6, 0.09, 's_orange', 30);

  // ---- Ship Factory: pad + two open assembly bays + control tower + fusion core ----
  addBox(1618, 6.225, 0, 44, 0.45, 80, 's_hull');               // factory pad, top y 6.45
  storyFoot.push({ x: 1596, z: -40, w: 44, d: 80, level: 1 });
  // V15 collision audit §1: the pad-edge glow curbs are the audited s_orange
  // "camp wall area" pass-throughs — flush 6 cm curbs are now collidable.
  addBox(1618, 6.52, -39.7, 44, 0.06, 0.16, 's_orange');
  addBox(1618, 6.52, 39.7, 44, 0.06, 0.16, 's_orange');
  addBox(1596.3, 6.52, 0, 0.16, 0.06, 80, 's_orange');
  // factory-target materials (per-rig so wreck swaps read correctly)
  const shipMat = new THREE.MeshStandardMaterial({
    color: 0x1c2433, metalness: 0.85, roughness: 0.42, emissive: 0x16213a, emissiveIntensity: 0.5,
  });
  const weldMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(PALETTE.orange).multiplyScalar(3), toneMapped: false });
  const wreckMat = new THREE.MeshStandardMaterial({ color: 0x141318, metalness: 0.45, roughness: 0.95 });
  const emberMat = new THREE.MeshStandardMaterial({ color: 0x1c0e08, emissive: 0xff5522, emissiveIntensity: 0.4, roughness: 1 });
  const windowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(PALETTE.orange).multiplyScalar(2.4), toneMapped: false });
  const campGlowMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(PALETTE.red).multiplyScalar(3), toneMapped: false });
  const coreMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(2.6, 1.4, 0.6), toneMapped: false });
  const cageMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(PALETTE.red).multiplyScalar(1.3), wireframe: true, transparent: true, opacity: 0.7, toneMapped: false,
  });
  let coreAnim = null;   // { mat, mesh, light } — pulsed in update() while the core stands

  // Assembly bay shell (static, batched) + part-built dropship hull (the swap rig).
  // The hull echoes the enemies.js dropship silhouette, long axis on x, nose west.
  function buildBayRig(zc, variantB) {
    addBox(1611, 10.45, zc - 8, 20, 8, 1.2, 's_metal');         // side walls (y 6.45..14.45)
    addBox(1611, 10.45, zc + 8, 20, 8, 1.2, 's_metal');
    addBox(1620.4, 10.45, zc, 1.2, 8, 14.8, 's_metal');         // back wall
    // Art pass §2b: seam-light trims on the hall's big outer faces (~8 m apart)
    for (const xs of [1604, 1612, 1620]) {
      addBox(xs, 10.3, zc - 8.67, 0.5, 6.2, 0.1, 's_seam', { collide: false });
      addBox(xs, 10.3, zc + 8.67, 0.5, 6.2, 0.1, 's_seam', { collide: false });
    }
    addBox(1621.07, 10.3, zc - 4.4, 0.1, 6.2, 0.5, 's_seam', { collide: false });   // back-wall outer seams
    addBox(1621.07, 10.3, zc + 4.4, 0.1, 6.2, 0.5, 's_seam', { collide: false });
    // Art pass §2c: red interior glow filling the hall opening (inner back wall)
    addBox(1619.72, 10.6, zc, 0.1, 6.6, 12.6, 's_seam', { collide: false });
    addBox(1611, 14.95, zc, 22, 1, 18.4, 's_metal');            // roof (walkable, top y 15.45)
    storyFoot.push({ x: 1600, z: zc - 9.2, w: 22, d: 18.4, level: 1 });
    addBox(1611, 15.52, zc - 9.0, 22, 0.08, 0.14, 's_red');   // V15 audit: roof-edge curbs collidable
    addBox(1611, 15.52, zc + 9.0, 22, 0.08, 0.14, 's_red');
    addBox(1611, 14.4, zc - 7.2, 19, 0.1, 0.3, 's_work', { collide: false });   // under-roof work lights (art pass: sub-bloom)
    addBox(1611, 14.4, zc + 7.2, 19, 0.1, 0.3, 's_work', { collide: false });
    addBox(1608, 7.15, zc, 0.7, 1.4, 3.2, 's_hull');            // cradle trestles
    addBox(1614, 7.15, zc, 0.7, 1.4, 3.2, 's_hull');
    // V11 §3: gantry frames straddling the part-built hull + interior work light
    for (const gx of [1605.5, 1616.5]) {
      addBox(gx, 9.7, zc - 6.4, 0.5, 6.5, 0.5, 's_metal');
      addBox(gx, 9.7, zc + 6.4, 0.5, 6.5, 0.5, 's_metal');
      addBox(gx, 13.2, zc, 0.6, 0.7, 13.6, 's_metal');          // cross beam (top 13.55)
      addBox(gx, 12.4, zc, 0.45, 0.9, 0.45, 's_hull', { collide: false });   // hoist block
      addBox(gx, 12.72, zc, 0.5, 0.12, 12.8, 's_work', { collide: false });  // art pass §2c: full-width gantry work-light bar
    }
    // Art pass §2c/d: the bay PointLight becomes the gantry work-light —
    // raised to the beams and widened (rebalance; zone total stays 6 lights).
    const bayLight = new THREE.PointLight(0xff8a00, 85, 30, 2);
    bayLight.position.set(1611, 13.9, zc);
    addTarget.add(bayLight);
    const hx = 1611, hy = 8.6;
    const P = [], W = [];
    const rib = (rx) => {                                       // exposed frame ribs + weld glows
      P.push(hbox(0.16, 1.6, 0.16, rx, 0, -1.25), hbox(0.16, 1.6, 0.16, rx, 0, 1.25), hbox(0.16, 0.16, 2.66, rx, 0.85, 0));
      W.push(hbox(0.14, 0.14, 0.14, rx, 0.9, -1.25), hbox(0.14, 0.14, 0.14, rx, 0.9, 1.25));
    };
    if (!variantB) {                                            // Bay A: rear assembled, nose open frame
      P.push(hbox(4.2, 1.5, 2.6, 0.6, 0, 0), hbox(1.5, 1.1, 0.26, 1.9, 1.05, 0),
             hbox(3.0, 0.5, 1.6, 0.6, 0.15, -2.05), hbox(3.0, 0.5, 1.6, 0.6, 0.15, 2.05));
      rib(-1.7); rib(-2.5); rib(-3.2);
    } else {                                                    // Bay B: nose assembled, tail open frame
      P.push(hbox(3.4, 1.5, 2.6, -0.9, 0, 0), hbox(1.8, 1.0, 1.7, -3.3, -0.1, 0),
             hbox(1.0, 0.6, 1.0, -4.2, -0.2, 0), hbox(3.0, 0.5, 1.6, -0.9, 0.15, 2.05));
      rib(1.3); rib(2.1); rib(2.8);
    }
    const intact = new THREE.Group();
    intact.position.set(hx, hy, zc);
    const hullMesh = new THREE.Mesh(hmerge(P), shipMat);
    hullMesh.castShadow = true;
    intact.add(hullMesh, new THREE.Mesh(hmerge(W), weldMat));
    addTarget.add(intact);
    const wreck = new THREE.Group();                            // charred halves dumped on the bay floor
    wreck.position.set(hx, hy, zc);
    wreck.add(
      new THREE.Mesh(hmerge([
        wb(3.4, 1.2, 2.3, -0.8, -1.45, 0.3, 0.1, 0.35, 0.22),
        wb(2.6, 1.1, 2.0, 1.6, -1.5, -0.5, -0.06, -0.5, -0.18),
        wb(1.3, 0.5, 0.9, -2.6, -1.85, -1.1, 0.3, 0.9, 0.4),
        wb(0.9, 0.35, 0.6, 2.9, -1.9, 1.3, 0, 1.2, 0.5),
      ]), wreckMat),
      new THREE.Mesh(hmerge([
        wb(0.5, 0.14, 0.4, -0.2, -1.0, 0.4, 0.1, 0.5, 0.1),
        wb(0.35, 0.1, 0.3, 1.4, -1.05, -0.6, 0, 1.1, 0),
      ]), emberMat),
    );
    wreck.visible = false;
    addTarget.add(wreck);
    // Hull collider is removed with the hull so wreckage isn't an invisible wall.
    const bb = variantB
      ? new THREE.Box3(new THREE.Vector3(hx - 2.6, hy - 0.75, zc - 1.35), new THREE.Vector3(hx + 0.8, hy + 0.75, zc + 1.35))
      : new THREE.Box3(new THREE.Vector3(hx - 1.5, hy - 0.8, zc - 1.35), new THREE.Vector3(hx + 2.75, hy + 1.6, zc + 1.35));
    colliders.push(bb);
    return { intact, wreck, dynColliders: [bb], destroyed: false };
  }

  function buildTowerRig() {
    const tx = 1590, tz = 38;
    addBox(tx, 8.5, tz, 7, 5, 7, 's_metal');                    // base y 6..11
    for (const fs of [-1, 1]) {                                 // art pass §2b: lit base seams
      addBox(tx + fs * 3.57, 8.3, tz, 0.1, 4.0, 0.6, 's_seam', { collide: false });
      addBox(tx, 8.3, tz + fs * 3.57, 0.6, 4.0, 0.1, 's_seam', { collide: false });
    }
    addBox(tx, 17.5, tz, 3.6, 13, 3.6, 's_metal');              // shaft y 11..24
    for (const s of [-1, 1]) addBox(tx + s * 1.87, 17.5, tz, 0.12, 12, 0.12, 's_red');   // V15 audit: shaft light bars collidable
    addCollider(tx - 3.25, 24, tz - 3.25, tx + 3.25, 27.5, tz + 3.25);   // cab (walkable roof)
    storyFoot.push({ x: tx - 3.5, z: tz - 3.5, w: 7, d: 7, level: 1 });
    const intact = new THREE.Group();
    intact.position.set(tx, 25.75, tz);
    const cab = new THREE.Mesh(boxGeo(6.5, 3.5, 6.5), sMetalMat);
    cab.castShadow = true;
    const band = new THREE.Mesh(hbox(6.7, 0.9, 6.7, 0, 0.2, 0), windowMat);   // glowing ops windows
    const glow = new THREE.Mesh(hmerge([                        // antenna + roof edge lights
      hbox(0.18, 4.4, 0.18, 0, 5.8, 0),
      new THREE.SphereGeometry(0.3, 8, 6).translate(0, 8.15, 0),
      hbox(6.8, 0.14, 0.14, 0, 1.78, 3.32), hbox(6.8, 0.14, 0.14, 0, 1.78, -3.32),
      hbox(0.14, 0.14, 6.8, 3.32, 1.78, 0), hbox(0.14, 0.14, 6.8, -3.32, 1.78, 0),
    ]), campGlowMat);
    intact.add(cab, band, glow);
    addTarget.add(intact);
    const wreck = new THREE.Group();
    wreck.position.set(tx, 25.75, tz);
    wreck.add(
      new THREE.Mesh(hmerge([
        wb(6.5, 3.2, 6.5, 0, -0.2, 0, 0.05, 0.08, -0.06),       // charred cab, slight sag
        wb(0.18, 4.4, 0.18, 1.6, 2.0, 0.6, 0, 0, 1.25),         // toppled antenna
        wb(1.4, 0.8, 1.1, -2.6, -14.2, 2.6, 0.2, 0.7, 0.3),     // debris at the base (world y ≈ 11.5)
        wb(1.0, 0.6, 0.9, 2.4, -14.35, -2.2, -0.1, 0.4, 0.5),
      ]), wreckMat),
      new THREE.Mesh(hmerge([
        wb(0.5, 0.12, 0.5, -1.4, 1.5, 1.8, 0, 0.5, 0.1),
        wb(0.4, 0.1, 0.4, 1.2, 1.55, -1.5, 0, 1.0, 0),
      ]), emberMat),
    );
    wreck.visible = false;
    addTarget.add(wreck);
    return { intact, wreck, dynColliders: null, destroyed: false };
  }

  function buildCoreRig() {
    const cx = 1552, cz = -28;
    addCyl(cx, 6.225, cz, 5, 5.5, 0.45, 's_metal', { K: 6, seg: 24 });   // apron, top y 6.45
    storyFoot.push({ x: cx - 5, z: cz - 5, w: 10, d: 10, level: 1 });
    addCyl(cx, 7.15, cz, 1.6, 2, 1.4, 's_hull', { seg: 16 });            // pedestal
    // V11 §3: the core is recessed in a pylon PIT — berm walls (walkable rims,
    // top 8.2) around the apron with a north entry gap, and taller pylons.
    addBox(cx, 7.1, cz - 7.3, 14, 2.2, 1.4, 's_metal');                  // S berm
    addBox(cx - 4.3, 7.1, cz + 7.3, 5.4, 2.2, 1.4, 's_metal');           // N berm halves (entry gap)
    addBox(cx + 4.3, 7.1, cz + 7.3, 5.4, 2.2, 1.4, 's_metal');
    addBox(cx - 7.3, 7.1, cz, 1.4, 2.2, 13, 's_metal');                  // W berm
    addBox(cx + 7.3, 7.1, cz, 1.4, 2.2, 13, 's_metal');                  // E berm
    addBox(cx, 8.26, cz - 7.3, 13.4, 0.08, 0.16, 's_red');   // V15 audit: berm curb collidable
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {                // containment pylons
      addBox(cx + sx * 3.4, 10.9, cz + sz * 3.4, 0.9, 8.9, 0.9, 's_metal');
      addBox(cx + sx * 3.4, 15.5, cz + sz * 3.4, 1.1, 0.25, 1.1, 's_red', { collide: false });
    }
    addCollider(cx - 1.7, 9.1, cz - 1.7, cx + 1.7, 12.5, cz + 1.7);      // the core itself
    const intact = new THREE.Group();
    intact.position.set(cx, 10.8, cz);
    const core = new THREE.Mesh(new THREE.SphereGeometry(1.9, 20, 14), coreMat);
    const cage = new THREE.Mesh(new THREE.IcosahedronGeometry(2.35, 1), cageMat);
    const pivot = new THREE.Group();                                     // spinning containment ring
    const ringMesh = new THREE.Mesh(new THREE.TorusGeometry(3.3, 0.16, 8, 40), trimRed);
    ringMesh.rotation.x = Math.PI / 2 + 0.35;
    pivot.add(ringMesh);
    spinners.push({ obj: pivot, speed: 1.1 });
    const light = new THREE.PointLight(0xff9a4a, 220, 52, 2);
    intact.add(core, cage, pivot, light);
    addTarget.add(intact);
    coreAnim = { mat: coreMat, mesh: core, light };
    const wreck = new THREE.Group();
    wreck.position.set(cx, 10.8, cz);
    const deadCore = new THREE.Mesh(new THREE.IcosahedronGeometry(1.7, 0), wreckMat);
    deadCore.position.y = -0.9;
    deadCore.rotation.set(0.4, 0.7, 0.2);
    const fallenRing = new THREE.Mesh(new THREE.TorusGeometry(3.3, 0.16, 6, 32), emberMat);
    fallenRing.rotation.x = Math.PI / 2 - 1.25;
    fallenRing.position.set(1.2, -3.3, 0.6);
    const shards = new THREE.Mesh(hmerge([
      wb(0.8, 0.4, 0.7, -2.2, -4.0, 1.4, 0.3, 0.8, 0.2),
      wb(0.6, 0.3, 0.5, 2.0, -4.1, -1.6, 0.1, 0.3, 0.4),
      wb(0.5, 0.25, 0.4, 0.4, -4.15, 2.4, 0, 1.2, 0.1),
    ]), wreckMat);
    wreck.add(deadCore, fallenRing, shards);
    wreck.visible = false;
    addTarget.add(wreck);
    return { intact, wreck, dynColliders: null, destroyed: false };
  }

  const targetRigs = [
    buildBayRig(-22, false),    // 0 — Assembly Bay A
    buildBayRig(22, true),      // 1 — Assembly Bay B
    buildTowerRig(),            // 2 — Control Tower
    buildCoreRig(),             // 3 — Fusion Core
  ];
  const factoryTargets = [
    { position: new THREE.Vector3(1611, 8.6, -22), radius: 4.5, label: 'Assembly Bay A' },
    { position: new THREE.Vector3(1611, 8.6, 22), radius: 4.5, label: 'Assembly Bay B' },
    { position: new THREE.Vector3(1590, 25.75, 38), radius: 5, label: 'Control Tower' },
    { position: new THREE.Vector3(1552, 10.8, -28), radius: 3.8, label: 'Fusion Core' },
  ];

  // ---- V11 §3: multi-tier factory circulation + industry dressing ----
  {
    // catwalk ring linking the two bay roofs (front + back spans at roof level 15.45)
    for (const cxw of [1602, 1619]) {
      addBox(cxw, 15.2, 0, 3.2, 0.5, 25.6, 's_metal');
      addBox(cxw, 15.52, 0, 0.16, 0.08, 25.0, 's_red');   // V15 audit: catwalk curb collidable
    }
    hopNodes.push(new THREE.Vector3(1602, 15.45, 0), new THREE.Vector3(1619, 15.45, 0),
                  new THREE.Vector3(1611, 15.45, -22), new THREE.Vector3(1611, 15.45, 22));
    // bridge: bay-B roof → control-tower balcony, then hop ledges spiral to the cab roof
    addBox(1596.5, 15.2, 29, 9, 0.5, 2.6, 's_metal');
    addBox(1590, 15.2, 31.5, 2.8, 0.5, 5.6, 's_metal');
    addBox(1590, 15.2, 35, 7, 0.5, 2.4, 's_metal');              // balcony ring around the shaft
    addBox(1590, 15.2, 41, 7, 0.5, 2.4, 's_metal');
    addBox(1586.6, 15.2, 38, 2.4, 0.5, 8.4, 's_metal');
    addBox(1593.4, 15.2, 38, 2.4, 0.5, 8.4, 's_metal');
    addBox(1590, 15.52, 33.9, 6.6, 0.08, 0.14, 's_red');   // V15 audit: balcony curb collidable (flush, like the catwalk curbs)
    hopNodes.push(new THREE.Vector3(1590, 15.45, 31.5));
    const shaftLedges = [   // [cx, topY, cz] — rises ≤ 1.8 (plain-jumpable), clear of the cab above y 24
      [1590, 17.25, 35.4], [1592.6, 19.05, 38], [1590, 20.85, 40.6], [1587.4, 22.65, 38],
      [1590, 24.45, 34.0], [1594.1, 26.25, 38],
    ];
    for (const [lx, lt, lz] of shaftLedges) addBox(lx, lt - 0.25, lz, 1.6, 0.5, 1.5, 's_metal');
    // 3 exhaust stacks with emissive heat throats + rising heat motes
    for (const [szx, szz] of [[1632, -28], [1632, -4], [1632, 20]]) {
      addCyl(szx, 14.7, szz, 1.35, 1.8, 16.5, 's_metal', { seg: 14 });
      addFlatRing(szx, 23.1, szz, 1.28, 0.14, 's_ember', 18);
      const tg = cylGeo(1.02, 1.02, 0.25, 14);
      tg.translate(szx, 23.0, szz);
      push('s_ember', tg);
      addMote(szx, 23.2, szz, 9, emberCol);
      addMote(szx + 0.4, 23.2, szz - 0.3, 11, emberCol);
      addMote(szx - 0.4, 23.2, szz + 0.3, 10, emberCol);
    }
    // pipe/conduit runs (thin AABB colliders — V11 §2: touchable ⇒ collidable)
    const pipeA = new THREE.CylinderGeometry(0.32, 0.32, 42, 10).rotateZ(Math.PI / 2).translate(1575, 7.6, -28);
    const pipeB = new THREE.CylinderGeometry(0.28, 0.28, 46, 10).rotateX(Math.PI / 2).translate(1632, 8.2, -5);
    const pipeC = new THREE.CylinderGeometry(0.24, 0.24, 24, 10).rotateZ(Math.PI / 2).translate(1610, 8.2, -36);
    push('s_hull', pipeA); push('s_hull', pipeB); push('s_hull', pipeC);
    addCollider(1554, 7.28, -28.32, 1596, 7.92, -27.68);
    addCollider(1631.72, 7.92, -28, 1632.28, 8.48, 18);
    addCollider(1598, 7.96, -36.24, 1622, 8.44, -35.76);
    for (const [hx2, hz2] of [[1562, -28], [1578, -28], [1590, -28], [1632, -16], [1632, 4]]) {
      addBox(hx2, 6.9, hz2, 0.9, 1.0, 0.9, 's_hull');    // support saddles (V11 §2: touchable ⇒ collidable)
    }
    // parked dropship prop on the cargo pad (echoes the enemies.js silhouette)
    const propHull = new THREE.Mesh(hmerge([
      hbox(4.6, 1.6, 2.8, 1556, 8.1, 42),
      hbox(2.2, 1.1, 1.9, 1552.7, 7.9, 42), hbox(1.6, 0.9, 1.2, 1550.9, 7.8, 42),   // nose taper
      hbox(2.6, 0.7, 1.7, 1559.4, 8.3, 42), hbox(0.6, 1.4, 3.8, 1558.6, 8.9, 42),   // tail boom + fins
      hbox(3.0, 0.5, 1.7, 1556, 7.9, 39.9), hbox(3.0, 0.5, 1.7, 1556, 7.9, 44.1),   // engine sponsons
      hbox(0.4, 0.8, 0.4, 1554.2, 7.0, 40.6), hbox(0.4, 0.8, 0.4, 1554.2, 7.0, 43.4),  // skids
      hbox(0.4, 0.8, 0.4, 1557.8, 7.0, 40.6), hbox(0.4, 0.8, 0.4, 1557.8, 7.0, 43.4),
    ]), shipMat);
    propHull.castShadow = true;
    propHull.name = 'campDropshipProp';
    addTarget.add(propHull);
    const propGlow = new THREE.Mesh(hmerge([
      hbox(0.7, 0.2, 1.5, 1554.6, 7.9, 39.9), hbox(0.7, 0.2, 1.5, 1554.6, 7.9, 44.1),   // cold engine slits
      hbox(0.5, 0.3, 0.4, 1551.0, 8.15, 42),                                            // cockpit slit
    ]), windowMat);
    addTarget.add(propGlow);
    addCollider(1553.4, 6.6, 40.5, 1560.8, 8.9, 43.5);   // hull
    addCollider(1550.5, 7.3, 41.2, 1553.4, 8.4, 42.8);   // nose
    // enemy lighting (V11 §3: ≤ 6 modest PointLights total — 2 bays + core + these 3)
    for (const [chex, ci, cd, lx, ly, lz] of [
      [0xff4433, 90, 26, 1524, 11, 0],      // gate
      [0xff3344, 80, 30, 1590, 29.5, 38],   // control-tower crown
      [0xff8a00, 55, 20, 1556, 10, 42],     // cargo pad
    ]) {
      const L = new THREE.PointLight(chex, ci, cd, 2);
      L.position.set(lx, ly, lz);
      addTarget.add(L);
    }
  }

  // Intact visuals → wreckage (dark, tilted, emissives gone with the intact group).
  function destroyTarget(i) {
    const t = targetRigs[i];
    if (!t || t.destroyed) return;
    t.destroyed = true;
    t.intact.visible = false;
    t.wreck.visible = true;
    if (t.dynColliders) for (const b of t.dynColliders) {
      const k = colliders.indexOf(b);
      if (k >= 0) colliders.splice(k, 1);
    }
  }

  // Restore all four targets (story restart).
  function resetFactory() {
    for (let i = 0; i < targetRigs.length; i++) {
      const t = targetRigs[i];
      t.destroyed = false;
      t.intact.visible = true;
      t.wreck.visible = false;
      if (t.dynColliders) for (const b of t.dynColliders) if (!colliders.includes(b)) colliders.push(b);
    }
  }

  // ---- Distant horizon mesas ringing the playable space (decor, NO colliders) ----
  // V11 §2: pushed out ≥ 250 m past zoneMin/zoneMax (x 1170…1670, z ±140) and
  // scaled up so they still read as a horizon through the fog.
  // (V12: north/south rows pushed out to stay ≥ 250 m past the widened z ±220.)
  horizonMesa(1230, 52, -472, 62); horizonMesa(1380, 74, -502, 80); horizonMesa(1520, 58, -470, 64);
  horizonMesa(1660, 66, -494, 72);
  horizonMesa(1260, 62, 478, 68); horizonMesa(1430, 48, 468, 58); horizonMesa(1570, 70, 500, 78);
  horizonMesa(1690, 54, 474, 62);
  horizonMesa(870, 56, -90, 64); horizonMesa(860, 44, 100, 55);
  horizonMesa(1958, 60, 70, 66); horizonMesa(1966, 50, -80, 58);
  fpush('pod', 1380, 74.5, -502, 8, PALETTE.cyan, 1.6);         // faint distant glow specks
  fpush('pod', 1570, 70.5, 500, 7, PALETTE.magenta, 1.6);

  // ---- Glowing haze floor far below (~y −38): sells the canyon depth and masks
  // the skybox under the horizon. Pure decor — the kill plane (−30) sits far above.
  const hazeTex = (() => {
    const S = 256, c = document.createElement('canvas');
    c.width = c.height = S;
    const g = c.getContext('2d');
    g.fillStyle = '#031311';
    g.fillRect(0, 0, S, S);
    for (let i = 0; i < 52; i++) {
      const x = sRand() * S, y = sRand() * S, r = 10 + sRand() * 42;
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, sRand() < 0.62 ? 'rgba(58,255,198,0.55)' : 'rgba(132,255,120,0.4)');
      gr.addColorStop(1, 'rgba(0,40,32,0)');
      g.fillStyle = gr;
      g.beginPath(); g.arc(x, y, r, 0, 6.3); g.fill();
    }
    g.globalCompositeOperation = 'destination-in';   // radial falloff → soft plane edges
    const fall = g.createRadialGradient(S / 2, S / 2, S * 0.12, S / 2, S / 2, S * 0.5);
    fall.addColorStop(0, 'rgba(0,0,0,1)');
    fall.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = fall;
    g.fillRect(0, 0, S, S);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  })();
  const hazeFloor = new THREE.Mesh(   // opaque ground under everything (fog blends its rim away)
    new THREE.PlaneGeometry(660, 460),
    new THREE.MeshBasicMaterial({ color: 0x0a1c19 }),
  );
  hazeFloor.rotation.x = -Math.PI / 2;
  hazeFloor.position.set(1430, -41.5, 0);
  hazeFloor.name = 'storyHazeFloor';
  addTarget.add(hazeFloor);
  const hazeGlowMat = new THREE.MeshBasicMaterial({
    map: hazeTex, color: new THREE.Color(1.7, 1.7, 1.7), transparent: true, opacity: 0.7,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const hazeGlow = new THREE.Mesh(new THREE.PlaneGeometry(640, 440), hazeGlowMat);
  hazeGlow.rotation.x = -Math.PI / 2;
  hazeGlow.position.set(1430, -38, 0);
  hazeGlow.name = 'storyHazeGlow';
  addTarget.add(hazeGlow);
  const hazeMistMat = new THREE.MeshBasicMaterial({
    map: hazeTex, color: new THREE.Color(0.9, 1.1, 1.0), transparent: true, opacity: 0.18,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const hazeMist = new THREE.Mesh(new THREE.PlaneGeometry(700, 500), hazeMistMat);
  hazeMist.rotation.x = -Math.PI / 2;
  hazeMist.position.set(1430, -33, 0);
  hazeMist.name = 'storyHazeMist';
  addTarget.add(hazeMist);

  // ---- story route / spots / hop nodes ----
  // Main-spine breadcrumbs through the fork rejoin (V9 §4 — used loosely; story
  // progress is monotone distance-to-camp, so either road advances it).
  const route = [
    new THREE.Vector3(1163, 26, 0),     // west rim overlook (V12 spawn)
    new THREE.Vector3(1206, 0, 0),      // plaza east edge
    new THREE.Vector3(1248, 4.5, -4),   // approach hops
    new THREE.Vector3(1293, 8, -8),     // encounter cluster 1
    new THREE.Vector3(1354, 12.5, 10),  // encounter cluster 2
    new THREE.Vector3(1392, 16, 4),     // Shield islet / fork mouth
    new THREE.Vector3(1445, 10.5, 14),  // canyon low-road spine (high road runs parallel north)
    new THREE.Vector3(1478, 14, 0),     // Forward Post (fork rejoin)
    new THREE.Vector3(1513, 7.5, -2),   // gate ramp
    new THREE.Vector3(1580, 6, 0),      // enemy camp
  ];
  storyLanding.push(                    // route deliveries (≥6, one near each encounter) …
    new THREE.Vector3(1204, 0, -6),     // start plaza
    new THREE.Vector3(1293, 8, -8),     // encounter cluster 1 (E2 centre)
    new THREE.Vector3(1354, 12.5, 10),  // encounter cluster 2 (F2 centre)
    new THREE.Vector3(1379, 14.5, -3),  // cluster 2 east — the pre-shield-islet ambush lands here (on F3, campDist ~201 so the 0.45 pickAheadSpot check passes)
    new THREE.Vector3(1410, 12, 16),    // low-road canyon mouth (L1)
    new THREE.Vector3(1428, 10, 24),    // mid canyon (L2)
    new THREE.Vector3(1478, 14, -5),    // Forward Post (the 0.70 ambush)
    new THREE.Vector3(1521, 6, 0),      // camp gate mouth
    // … camp deliveries (≥3, inside campRadius so story.js flags them — unchanged)
    new THREE.Vector3(1566, 6, 28),
    new THREE.Vector3(1544, 6, -14),
    new THREE.Vector3(1580, 6, -46),
  );
  hopNodes.push(                        // walker routing across the camp (mesas push their own)
    new THREE.Vector3(1530, 6, 0), new THREE.Vector3(1550, 6, 20), new THREE.Vector3(1550, 6, -20),
    new THREE.Vector3(1580, 6, 0), new THREE.Vector3(1600, 6.45, 0), new THREE.Vector3(1580, 6, 30),
    new THREE.Vector3(1560, 6, -30),
  );

  // ---- V10 §2 dormant-pack posts (all on walkable tops; y = top + 1.2, the same
  // convention as story.js's camp-guard spawns — walkers snap to the ground) ----
  const encounterPosts = [
    [ // cluster 1 — the E1/E2/E3 mesa trio
      new THREE.Vector3(1270, 8.2, 3), new THREE.Vector3(1276, 8.2, 9),
      new THREE.Vector3(1291, 9.2, -5), new THREE.Vector3(1296, 9.2, -12),
      new THREE.Vector3(1308, 10.2, 5), new THREE.Vector3(1313, 10.2, 10),
    ],
    [ // cluster 2 — F1/F2/F3, right before the shield islet
      new THREE.Vector3(1332, 12.2, -8), new THREE.Vector3(1336, 12.2, 0),
      new THREE.Vector3(1352, 13.7, 6), new THREE.Vector3(1357, 13.7, 14),
      new THREE.Vector3(1370, 15.2, -2), new THREE.Vector3(1375, 15.2, -10),
    ],
    [ // cluster 3 — the Forward Post shelf (clear of barricades/crates/vendor pad)
      new THREE.Vector3(1474, 15.2, -2), new THREE.Vector3(1478, 15.2, 5),
      new THREE.Vector3(1482, 15.2, 1), new THREE.Vector3(1476, 15.2, -6.5),
      new THREE.Vector3(1470.5, 15.2, 0.5),
    ],
  ];
  const guardPosts = [   // ≥7 posts on the rebuilt camp's walkable ground (yard y 6,
    // factory pad y 6.45, bay roofs y 15.45) — broad surfaces only, clear of the
    // V11 structures (cargo yard, core pit, catwalk feet, stacks, prop, ramps)
    new THREE.Vector3(1560, 7.2, 8), new THREE.Vector3(1571, 7.2, -18),
    new THREE.Vector3(1590, 7.2, 26), new THREE.Vector3(1544, 7.2, 36),
    new THREE.Vector3(1604, 7.65, 10), new THREE.Vector3(1600, 7.65, -20),
    new THREE.Vector3(1611, 16.65, -22), new THREE.Vector3(1611, 16.65, 22),
    new THREE.Vector3(1548, 7.2, -14),
  ];

  // =========================================================================
  // V12 PHASE A — "BASIN ASSAULT": the open crater basin. Everything below is
  // APPENDED after the V11 build (fresh sRand draws only — the verified V11
  // terrain/collider sequence is byte-identical). The V11 corridor becomes the
  // basin's open center; walkable flank floors extend it to z ±216, and the
  // three themed pylon regions, the rim-overlook spawn, the camp barrier, the
  // updrafts and the defense-installation stubs are built on top.
  // =========================================================================

  // ---- flank floors: north (spire field) + south (canyon warren) ----------
  // Same 24 m tile grid as the V11 floor, sharing its columns so every seam
  // step at z ±96 is ≤ 0.45 by construction (row 0 clamps to the old edge row).
  const FK_NZ = 5;                          // 5 rows out to |z| = 216
  const fkN = [], fkS = [];                 // [i][j] tile tops, j outward from |z| = 96
  for (let i = 0; i < FL_NX; i++) {
    fkN.push([]); fkS.push([]);
    for (let j = 0; j < FK_NZ; j++) {
      const cx = FL_X0 + (i + 0.5) * FL_T;
      for (let fs = 0; fs < 2; fs++) {
        const arr = fs === 0 ? fkN : fkS, sg = fs === 0 ? -1 : 1;
        const cz = sg * (96 + (j + 0.5) * FL_T);
        let h = -7.3 + 1.7 * Math.sin(cx * 0.014 + sg * 0.7) * Math.cos(cz * 0.02)
                     + 1.05 * Math.sin(cz * 0.024 + cx * 0.007 + sg);
        h = Math.round(h / FL_Q) * FL_Q;
        const below = j === 0 ? flH[i][sg < 0 ? 0 : FL_NZ - 1] : arr[i][j - 1];
        h = Math.min(below + FL_Q, Math.max(below - FL_Q, h));
        if (i > 0) h = Math.min(arr[i - 1][j] + FL_Q, Math.max(arr[i - 1][j] - FL_Q, h));
        arr[i].push(h);
        sSlab(cx, h, cz, FL_T, FL_T);
      }
    }
  }
  for (let j = 0; j < FK_NZ; j++) {         // minimap: one level-0 rect per flank row
    storyFoot.push({ x: FL_X0, z: -96 - (j + 1) * FL_T, w: FL_NX * FL_T, d: FL_T, level: 0 });
    storyFoot.push({ x: FL_X0, z: 96 + j * FL_T, w: FL_NX * FL_T, d: FL_T, level: 0 });
  }
  // Ground top anywhere on the basin floor (old grid or either flank).
  function basinTop(x, z) {
    if (z >= FL_Z0 && z <= -FL_Z0) return floorTopAt(x, z);
    const arr = z < 0 ? fkN : fkS;
    const i = Math.max(0, Math.min(FL_NX - 1, Math.floor((x - FL_X0) / FL_T)));
    const j = Math.max(0, Math.min(FK_NZ - 1, Math.floor((Math.abs(z) - 96) / FL_T)));
    return arr[i][j];
  }
  // hopChain twin that roots on the widened basin floor (flanks included).
  function bHopChain(x0, z0, x1, z1, top, r = 2.3) {
    const f = basinTop(x0, z0);
    const T = top - f;
    const n = Math.max(1, Math.ceil((T - 4.6) / 4.4));
    for (let i = 0; i < n; i++) {
      const u = n === 1 ? 0.5 : i / (n - 1);
      const t = n === 1 ? f + T * 0.5 : f + 4.3 + i * ((top - 4.6 - (f + 4.3)) / (n - 1));
      sLedge(x0 + (x1 - x0) * u, t, z0 + (z1 - z0) * u, r, t - f + 1.5, { node: true });
    }
  }
  // widened rim ridges (marked perimeter — beyond them lies the horizon void)
  for (let px = 1170; px <= 1505; px += 26) {
    sRock(px + SR(-4, 4), basinTop(px, -212) + 1, -212 + SR(-3, 2), SR(4.5, 6.5), SR(1.3, 1.9), { yawOnly: true });
    sRock(px + SR(-4, 4), basinTop(px, 212) + 1, 212 + SR(-2, 3), SR(4.5, 6.5), SR(1.3, 1.9), { yawOnly: true });
  }
  for (const wz of [-200, -170, -140, -110, 110, 140, 170, 200]) {
    sRock(1162 + SR(-2, 2), basinTop(1162, wz) + 1, wz + SR(-3, 3), SR(4, 5.5), SR(1.3, 1.8), { yawOnly: true });
    sRock(1510 + SR(-2, 2), basinTop(1510, wz) + 1, wz + SR(-3, 3), SR(4.5, 6), SR(1.4, 2.0), { yawOnly: true });
  }
  // flank hop-node spines so walkers can pursue across both new regions
  for (const [nx2, nz2] of [[1210, -120], [1250, -140], [1290, -125], [1330, -150], [1370, -145],
                            [1410, -140], [1450, -120], [1490, -105],
                            [1210, 130], [1250, 150], [1290, 125], [1330, 155], [1368, 128],
                            [1420, 132], [1452, 170], [1480, 140]]) {   // V13 §5: 1420 pulled north, clear of the massif
    hopNodes.push(new THREE.Vector3(nx2, basinTop(nx2, nz2), nz2));
  }

  // ---- shared V12 rigs: pylons (ONE obelisk design, region-tinted mounts) ---
  const pylonRigs = [];
  const pylonCores = [];   // { mat, base, rig } — hum pulse in update() while intact
  const pylonBodyMat = new THREE.MeshStandardMaterial({
    color: 0x232035, metalness: 0.7, roughness: 0.4, envMap, envMapIntensity: 0.5,
  });
  function buildPylonRig(px, gy, pz, hex, trimKey, ps = 1) {
    addCyl(px, gy + 0.19, pz, 1.5 * ps + 0.4, 1.8 * ps + 0.5, 0.38, 's_metal', { seg: 16 });   // plinth (≤ 0.45 step)
    const H = 7 * ps;
    const intact = new THREE.Group();
    intact.position.set(px, gy + 0.38, pz);
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.42 * ps, 0.95 * ps, H, 6).translate(0, H / 2, 0), pylonBodyMat);
    body.castShadow = true;
    const coreMatP = new THREE.MeshBasicMaterial({ color: new THREE.Color(hex).multiplyScalar(2.4), toneMapped: false });
    const core = new THREE.Mesh(hmerge([
      hbox(0.26 * ps, H * 0.72, 0.26 * ps, 0, H * 0.5, 0),
      new THREE.SphereGeometry(0.34 * ps, 10, 8).translate(0, H + 0.3 * ps, 0),
    ]), coreMatP);
    const pivot = new THREE.Group();                       // rotating emitter rings
    pivot.position.y = H * 0.62;
    const rings = new THREE.Mesh(hmerge([
      new THREE.TorusGeometry(1.05 * ps, 0.09 * ps, 6, 22).rotateX(Math.PI / 2),
      new THREE.TorusGeometry(0.8 * ps, 0.07 * ps, 6, 20).rotateX(Math.PI / 2).translate(0, H * 0.22, 0),
    ]), trims[trimKey]);
    pivot.add(rings);
    spinners.push({ obj: pivot, speed: 1.4 });
    intact.add(body, core, pivot);
    addTarget.add(intact);
    const wreck = new THREE.Group();                       // toppled/extinguished monolith
    wreck.position.set(px, gy + 0.38, pz);
    wreck.add(
      new THREE.Mesh(hmerge([
        wb(0.9 * ps, H * 0.72, 0.9 * ps, H * 0.28, H * 0.3, 0.35 * ps, 0.12, 0.5, 1.25),
        wb(1.5 * ps, 0.5 * ps, 1.5 * ps, 0, 0.25 * ps, 0, 0, 0.4, 0.05),
      ]), wreckMat),
      new THREE.Mesh(hmerge([
        wb(0.3 * ps, 0.12 * ps, 0.3 * ps, 0.6 * ps, 0.55 * ps, 0.4 * ps, 0.2, 0.4, 0.1),
        wb(0.24 * ps, 0.1 * ps, 0.24 * ps, -0.5 * ps, 0.5 * ps, -0.5 * ps, 0, 1.0, 0.3),
      ]), emberMat),
    );
    wreck.visible = false;
    addTarget.add(wreck);
    const bb = new THREE.Box3(                             // removed with the obelisk on destroy
      new THREE.Vector3(px - 1.0 * ps, gy + 0.38, pz - 1.0 * ps),
      new THREE.Vector3(px + 1.0 * ps, gy + 0.38 + H + 0.5 * ps, pz + 1.0 * ps));
    colliders.push(bb);
    const rig = { intact, wreck, dynColliders: [bb], destroyed: false };
    pylonRigs.push(rig);
    pylonCores.push({ mat: coreMatP, base: new THREE.Color(hex).multiplyScalar(2.4), rig });
    return rig;
  }
  function destroyPylon(i) {   // intact obelisk → wreck; its collider goes with it
    const t = pylonRigs[i];
    if (!t || t.destroyed) return;
    t.destroyed = true;
    t.intact.visible = false;
    t.wreck.visible = true;
    for (const b of t.dynColliders) {
      const k = colliders.indexOf(b);
      if (k >= 0) colliders.splice(k, 1);
    }
  }
  function resetPylons() {     // story-restart path (also re-arms the barrier)
    for (const t of pylonRigs) {
      t.destroyed = false;
      t.intact.visible = true;
      t.wreck.visible = false;
      for (const b of t.dynColliders) if (!colliders.includes(b)) colliders.push(b);
    }
    setCampBarrier(true);
    resetHives();      // V13: melee/seeker hive + fabricator wrecks restore on the same restart
  }

  // ---- updrafts (player.js consumer: { x, z, radius, topY, strength }) -----
  const updrafts = [];
  const upCol = new THREE.Color(0.5, 2.3, 1.9);
  function addUpdraft(ux, uz, radius, topY, strength = 22) {
    const gy = basinTop(ux, uz);
    updrafts.push({ x: ux, z: uz, radius, topY, strength });
    addFlatRing(ux, gy + 0.06, uz, radius - 0.4, 0.1, 's_cyan', 26);   // visible base ring
    for (let k = 0; k < 6; k++) {                                      // rising mote column
      const a = (k / 6) * 6.283, rr = radius * (0.3 + sRand() * 0.55);
      addMote(ux + Math.cos(a) * rr, gy + 0.4, uz + Math.sin(a) * rr, topY - gy, upCol);
    }
  }

  // ---- WEST RIM OVERLOOK (the V12 story spawn): shelf y 26, full-basin vista ----
  sMesa(1163, 26, 0, 9, PALETTE.cyan);
  addFlatRing(1163, 26.06, 0, 6, 0.1, 's_cyan', 36);
  sCrate(1158, 26, 4, 1.4, 's_cyan');                     // drop-pod gear on the shelf
  fpush('crystal', 1168, 26, -4.5, 1.4, PALETTE.cyan, 2.4);
  // jump-pad launch line back up (floor → ledge → ledge → shelf) + walker ramp chain
  sLedge(1184, 8.6, 8, 3.4, 17, { node: true });
  sLedge(1174, 19.4, 4, 3.4, 28, { node: true });
  addJumpPad(1192, 0, 4, 26);                             // plaza edge → first ledge
  addJumpPad(1184, 8.6, 8, 26);                           // → second ledge
  addJumpPad(1174, 19.4, 4, 26);                          // → the overlook shelf
  bHopChain(1180, 20, 1170, 8, 26);                       // strata ramp steps (walkers pursue)

  // ---- SPIRE FIELD (NORTH, z −80…−200, lime/cyan): the open-flight playground ----
  sMesa(1300, 12, -105, 6, PALETTE.cyan);
  sMesa(1280, 30, -150, 6, PALETTE.lime);
  sMesa(1360, 26, -130, 6, PALETTE.cyan);
  sMesa(1246, 20, -172, 6.5, PALETTE.lime);
  sMesa(1395, 18, -168, 5.5, PALETTE.cyan);
  sMesa(1352, 38, -186, 5, PALETTE.lime);
  sMesa(1320, 45, -165, 5.5, PALETTE.lime);               // the tallest pinnacle — Pylon A summit
  buildPylonRig(1320, 45, -165, PALETTE.lime, 'lime', 1); // pylon 0 — Spire Pylon
  addUpdraft(1265, -135, 7, 40);
  addUpdraft(1316, -158, 6.5, 52);                        // rides up the Pylon A pinnacle flank
  addUpdraft(1352, -128, 6, 42);
  addUpdraft(1256, -180, 7, 46);
  addUpdraft(1428, -52, 6, 34);                           // open-center column
  addJumpPad(1288, basinTop(1288, -134), -134, 26);       // pad launch line across the field
  addJumpPad(1302, 12, -103, 26);                                // low-pinnacle relay pad
  bHopChain(1306, -150, 1316, -160, 45);                  // floor → Pylon A summit (walker pursuit)
  bHopChain(1294, -138, 1286, -144, 30);                  // floor → mid pinnacle
  // V13 §4 vendor: the Rail cylinder on the spire-field flank toward the camp
  // approach — marked by its glow (findable reward). V15 audit §2: the old
  // (1466, −90) spot sat in the rim-ridge rock line at the base of the butte
  // (same buried failure as the jet-tank vendor) — re-placed PROBE-VERIFIED on
  // open flat floor beside it (flat tile top, 2+ m clear ring, headroom; the
  // build-time spot audit below asserts this forever).
  addVendorCyl('weapon', 3, 1462, basinTop(1462, -74), -74, PALETTE.violet, 's_violet', holoRail);
  sRock(1472, basinTop(1472, -94) + 1, -94, 4, SR(1.2, 1.6), { yawOnly: true });   // the shoulder rock behind it
  fpush('crystal', 1458.5, basinTop(1458.5, -71.5), -71.5, 1.6, PALETTE.violet, 2.4);
  for (let k = 0; k < 55; k++) {                          // lime/cyan hue scatter
    const fx2 = SR(1185, 1500), fz2 = SR(-206, -100);
    if (sRand() < 0.7) fpush('tuft', fx2, basinTop(fx2, fz2), fz2, SR(0.8, 1.5), sRand() < 0.5 ? PALETTE.lime : 0x36f0c0, 1.6);
    else fpush('crystal', fx2, basinTop(fx2, fz2), fz2, SR(0.6, 1.4), sRand() < 0.6 ? PALETTE.cyan : PALETTE.lime, 2.1);
  }

  // ---- CANYON WARREN (SOUTH, z +80…+220, magenta): tunnels — jets useless inside ----
  // winding low canyon walls (gaps stay walk/hop-passable)
  for (const [rx2, rz2, rr2] of [[1376, 116, 4.5], [1358, 132, 5], [1416, 112, 5], [1436, 132, 5.5],
                                 [1352, 158, 5], [1368, 170, 4.5], [1372, 196, 5], [1444, 186, 5],
                                 [1442, 204, 4.5], [1452, 146, 5], [1462, 122, 4.5], [1340, 186, 5.5],
                                 [1300, 140, 6], [1320, 170, 5.5], [1280, 120, 5], [1260, 160, 6]]) {
    sRock(rx2, basinTop(rx2, rz2) + 1, rz2, rr2, SR(1.4, 1.9), { yawOnly: true });
  }
  // ======== V13 §5: the warren pylon MOUNTAIN massif (southern canyon wall) ========
  // The metal building is gone. A rock massif is bored with a ~4.5 m-wide tunnel
  // (3.6 m ceilings — no real flying) winding through FOUR chambers over ~100 m
  // of path to a tall terminal pylon chamber lit by a sealed LIGHT-ONLY skylight
  // shaft. Interior walls/ceilings are collidable painted-rock slabs; the
  // exterior is buried under jittered rock domes that merge south into the
  // canyon rim, so the outside reads as mountain, not box.
  const MGY = basinTop(1396, 148);
  const MFY = MGY + 0.45;                          // interior floor (one ≤ 0.45 step up at the porch)
  const MCH = 3.6;                                 // bore/chamber ceilings (jets stay useless)
  const MWT = MFY + 8.4;                           // solid-fill tops (the rock mass sits on these)
  // V15 §5b: interior wall/ceiling faces tile at the 9 m rock RTILE (see sSlab)
  const mFill = (cx, cz, w, d) => sSlab(cx, MWT, cz, w, d, MWT - MFY + 1, 's_rockA', 0, TILE / RTILE);
  const mCeil = (cx, cz, w, d, top) => sSlab(cx, top, cz, w, d, 1.6, 's_rockB', 0, TILE / RTILE);
  // foundation slab (walkable interior floor + a 1.5 m entry porch, top = MFY)
  sSlab(1411, MFY, 174, 56, 60, 6, 's_rockB', 0, TILE / RTILE);
  storyFoot.push({ x: 1385.5, z: 145.5, w: 51, d: 57, level: 1 });
  // solid rock between the bored spaces (perimeter + fills; the bores ARE the doors)
  mFill(1386.75, 174, 2.5, 57);                    // west shell
  mFill(1435.25, 174, 2.5, 57);                    // east shell
  mFill(1396, 201.25, 16, 2.5);                    // south shell (behind the terminal chamber)
  mFill(1419, 200.25, 30, 4.5);                    // south shell (behind the antechamber)
  mFill(1390.875, 146.75, 5.75, 2.5);              // north face (west of the mouth)
  mFill(1416.125, 146.75, 35.75, 2.5);             // north face (east of the mouth)
  mFill(1390.875, 154, 5.75, 12);                  // entry-bore flanks
  mFill(1416.125, 154, 35.75, 12);
  mFill(1411, 162.875, 14, 5.75);                  // chamber 1 ↔ 2 fill (bore B cuts it)
  mFill(1408, 180, 8, 19.5);                       // core fill west (bore D cuts in below)
  mFill(1415, 178.125, 6, 15.75);                  // core fill east
  mFill(1408, 197.125, 8, 5.75);                   // terminal-chamber east wall (south of bore D)
  mFill(1396, 179, 16, 10);                        // chamber 1 ↔ terminal chamber fill
  mFill(1420.875, 181, 5.75, 10);                  // chamber 2 ↔ antechamber (bore C cuts it)
  mFill(1431.125, 181, 5.75, 10);
  // ceilings at MCH over the bores + chambers 1–3 (slabs overlap into the fills)
  mCeil(1396, 153, 5.7, 15.8, MFY + MCH + 1.6);    // entry bore (mouth z 145.5 → chamber 1)
  mCeil(1396, 167, 17.2, 15.2, MFY + MCH + 1.6);   // chamber 1 — entry hall (16 × 14)
  mCeil(1411, 168, 15.2, 5.7, MFY + MCH + 1.6);    // bore B (east)
  mCeil(1426, 168, 17.2, 17.2, MFY + MCH + 1.6);   // chamber 2 (16 × 16)
  mCeil(1426, 181, 5.7, 11.2, MFY + MCH + 1.6);    // bore C (south)
  mCeil(1423, 192, 23.2, 13.2, MFY + MCH + 1.6);   // chamber 3 — antechamber (22 × 12)
  mCeil(1408, 192, 9.2, 5.7, MFY + MCH + 1.6);     // bore D (west, into the pylon chamber)
  // terminal pylon chamber (16 × 16, 7 m ceiling) with a 3×3 skylight hole at (1396, 192)
  mCeil(1390.95, 192, 7.1, 17.2, MFY + 8.6);
  mCeil(1401.05, 192, 7.1, 17.2, MFY + 8.6);
  mCeil(1396, 186.95, 3.0, 7.1, MFY + 8.6);
  mCeil(1396, 197.05, 3.0, 7.1, MFY + 8.6);
  // the skylight shaft: a sealed rock chimney — LIGHT ONLY, no way in or out
  sSlab(1393.9, MFY + 13.2, 192, 1.2, 5.4, 6.2, 's_rockA', 0, TILE / RTILE);
  sSlab(1398.1, MFY + 13.2, 192, 1.2, 5.4, 6.2, 's_rockA', 0, TILE / RTILE);
  sSlab(1396, MFY + 13.2, 189.9, 5.4, 1.2, 6.2, 's_rockA', 0, TILE / RTILE);
  sSlab(1396, MFY + 13.2, 194.1, 5.4, 1.2, 6.2, 's_rockA', 0, TILE / RTILE);
  sSlab(1396, MFY + 13.9, 192, 5.6, 5.6, 0.7, 's_rockA', 0, TILE / RTILE);   // shaft lid (sealed)
  {
    // V15 §5b: the old flat HDR pane read as a hard-edged raw-skybox rectangle
    // up the shaft — a soft radial-gradient glow pane (plus a faint halo washed
    // onto the ceiling opening) makes the skylight read as light, not a hole.
    const skc = document.createElement('canvas');
    skc.width = skc.height = 128;
    const skg = skc.getContext('2d');
    const skr = skg.createRadialGradient(64, 64, 6, 64, 64, 62);
    skr.addColorStop(0, 'rgba(255,255,255,1)');
    skr.addColorStop(0.45, 'rgba(205,235,255,0.72)');
    skr.addColorStop(0.8, 'rgba(150,200,240,0.26)');
    skr.addColorStop(1, 'rgba(120,180,230,0)');
    skg.fillStyle = skr;
    skg.fillRect(0, 0, 128, 128);
    const skTex = new THREE.CanvasTexture(skc);
    skTex.colorSpace = THREE.SRGBColorSpace;
    const skyGlow = new THREE.Mesh(                             // soft daylight glow under the lid
      new THREE.PlaneGeometry(3.4, 3.4).rotateX(Math.PI / 2).translate(1396, MFY + 13.05, 192),
      new THREE.MeshBasicMaterial({
        map: skTex, color: new THREE.Color(1.7, 2.0, 2.2), transparent: true,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      }));
    skyGlow.name = 'warrenSkylight';
    addTarget.add(skyGlow);
    const skyHalo = new THREE.Mesh(                             // faint wash around the ceiling opening
      new THREE.PlaneGeometry(6.5, 6.5).rotateX(Math.PI / 2).translate(1396, MFY + 6.92, 192),
      new THREE.MeshBasicMaterial({
        map: skTex, color: new THREE.Color(0.5, 0.65, 0.75), transparent: true, opacity: 0.55,
        blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
      }));
    skyHalo.name = 'warrenSkylightHalo';
    addTarget.add(skyHalo);
    const shaftLight = new THREE.PointLight(0xbfeaff, 140, 30, 2);   // the skylight beam
    shaftLight.position.set(1396, MFY + 10.5, 192);
    addTarget.add(shaftLight);
    const hallLight = new THREE.PointLight(0xff2bd6, 30, 16, 2);     // entry-hall accent
    hallLight.position.set(1396, MFY + 3.0, 167);
    addTarget.add(hallLight);
    const beam = new THREE.Mesh(                                     // visible light shaft down onto the pylon
      new THREE.CylinderGeometry(1.35, 2.4, 6.9, 12, 1, true).translate(1396, MFY + 3.5, 192),
      new THREE.MeshBasicMaterial({
        color: new THREE.Color(0.55, 0.75, 0.85), transparent: true, opacity: 0.13,
        blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
      }));
    beam.renderOrder = 3;
    beam.name = 'warrenSkyBeam';
    addTarget.add(beam);
  }
  // exterior: rock domes bury the roof (bottoms held above the ceiling slabs) …
  for (const [mx3, mz3, mr3] of [[1392, 153, 6], [1402, 150, 5.5], [1396, 166, 7], [1389, 175, 6],
                                 [1411, 162, 6.5], [1418, 153, 6], [1428, 152, 5.5], [1426, 167, 7],
                                 [1434, 173, 6], [1414, 177, 6.5], [1420, 186, 6], [1430, 182, 6],
                                 [1427, 195, 6.5], [1416, 197, 5.5], [1434, 194, 5.5], [1408, 184, 6]]) {
    const ys3 = SR(0.65, 0.85);
    sRock(mx3, MFY + 5.2 + mr3 * ys3, mz3, mr3, ys3, { yawOnly: true });
  }
  for (const [mx3, mz3, mr3] of [[1392, 188, 5.5], [1400, 197, 5.5], [1390, 197, 5]]) {   // over the tall chamber
    const ys3 = SR(0.65, 0.85);
    sRock(mx3, MFY + 8.6 + mr3 * ys3, mz3, mr3, ys3, { yawOnly: true });
  }
  // … base crags lean on the outer faces so the flanks read as rockfall, not
  // flat cut walls (kept clear of the mouth, the vendor and the west route) …
  for (const [bx3, bz3, br3, bys] of [[1384.5, 147, 4.5, 1.3], [1404, 144.5, 4, 1.2], [1412.5, 145, 5, 1.4],
                                      [1422, 144.5, 4.5, 1.1], [1431.5, 145.5, 4.5, 1.3],
                                      [1383.5, 166, 4.5, 1.2], [1383, 182, 4, 1.3],
                                      [1437.5, 165, 4.5, 1.2], [1438, 182, 4, 1.1]]) {
    sRock(bx3, basinTop(bx3, bz3) + 1, bz3, br3, bys, { yawOnly: true });
  }
  // … and tall crags merge the massif south into the canyon-rim wall
  sRock(1394, basinTop(1394, 205) + 2, 205, 8, SR(2.0, 2.4), { yawOnly: true });
  sRock(1412, basinTop(1412, 208) + 2, 208, 9, SR(2.2, 2.6), { yawOnly: true });
  sRock(1430, basinTop(1430, 204) + 2, 204, 8, SR(1.9, 2.3), { yawOnly: true });
  sRock(1438, basinTop(1438, 196) + 1, 196, 6, SR(1.5, 1.8), { yawOnly: true });   // flank shoulders
  sRock(1382, basinTop(1382, 198) + 1, 198, 6, SR(1.5, 1.8), { yawOnly: true });
  sRock(1384, basinTop(1384, 158) + 1, 158, 5.5, SR(1.3, 1.6), { yawOnly: true });
  sRock(1438, basinTop(1438, 158) + 1, 158, 5.5, SR(1.3, 1.6), { yawOnly: true });
  // tunnel mouth dressing: header + jamb glow so the bore is findable from the basin
  addBox(1396, MFY + MCH + 0.15, 145.4, 5.4, 0.16, 0.2, 's_magenta', { collide: false });
  addBox(1393.55, MFY + 1.6, 145.4, 0.14, 3.2, 0.2, 's_magenta', { collide: false });
  addBox(1398.45, MFY + 1.6, 145.4, 0.14, 3.2, 0.2, 's_magenta', { collide: false });
  floraTrail(1392, 128, 1396, 143, basinTop(1394, 136), PALETTE.magenta, 6);       // approach pointer
  // interior cover (boulders + supply crates) per chamber, path kept clear
  sRock(1391, MFY + 0.5, 164, 1.3, 0.9, { yawOnly: true });
  sRock(1401, MFY + 0.5, 171, 1.5, 0.9, { yawOnly: true });
  sCrate(1399.5, MFY, 162, 1.2, 's_magenta');
  sRock(1422, MFY + 0.5, 163, 1.4, 0.9, { yawOnly: true });
  sRock(1430, MFY + 0.5, 171, 1.6, 0.9, { yawOnly: true });
  sRock(1424.5, MFY + 0.4, 172.5, 1.1, 0.9, { yawOnly: true });
  sRock(1419.5, MFY + 0.5, 186.5, 1.3, 0.9, { yawOnly: true });   // V15 §5a: shifted clear of Ripper Hive J
  sRock(1430, MFY + 0.5, 194, 1.5, 0.9, { yawOnly: true });
  sCrate(1420, MFY, 195, 1.3, 's_red');
  sRock(1391.5, MFY + 0.5, 186.5, 1.2, 0.9, { yawOnly: true });
  sRock(1401.5, MFY + 0.5, 197, 1.4, 0.9, { yawOnly: true });
  // glow-flora veins: emissive wall strips + luminous growth clusters per chamber
  for (const [vx, vz, vd] of [[1388.3, 167, 10], [1403.7, 165, 7],
                              [1418.3, 168, 12], [1433.7, 166, 9],
                              [1412.3, 192, 8], [1433.7, 191, 9],
                              [1388.3, 192, 11], [1403.7, 196.5, 5]]) {
    addBox(vx, MFY + 1.9, vz, 0.12, 0.14, vd, 's_magenta', { collide: false });
  }
  // V15 §5b: the ceilings and upper walls read pitch black — glow-vein strips
  // along the ceilings (spines + crossings) and the wall tops so every room
  // reads as a room, not a void. All merged into s_magenta (no extra draws).
  for (const [vx, vz, vl, ax] of [                       // ceiling spines (underside ≈ MFY+3.6)
    [1396, 153.5, 13, 0], [1396, 167, 13, 0], [1396, 166, 14, 1],   // entry bore + chamber 1 cross
    [1411, 168, 13, 1],                                             // bore B
    [1426, 168, 15, 1], [1426, 168, 15, 0], [1426, 181, 9.5, 0],    // chamber 2 cross + bore C
    [1423, 192, 20, 1], [1408, 192, 7.5, 1],                        // antechamber spine + bore D
  ]) {
    if (ax) addBox(vx, MFY + 3.5, vz, vl, 0.1, 0.16, 's_magenta', { collide: false });
    else addBox(vx, MFY + 3.5, vz, 0.16, 0.1, vl, 's_magenta', { collide: false });
  }
  for (const [vx, vz, vl, ax] of [                       // upper-wall veins (chambers 1–3 wall tops)
    [1388.1, 167, 12, 0], [1403.9, 162.8, 5, 0], [1396, 173.9, 13, 1],
    [1418.1, 168, 14, 0], [1433.9, 168, 14, 0], [1426, 160.1, 13, 1],
    [1412.1, 190.5, 8, 0], [1417.8, 186.1, 11, 1], [1431.1, 186.1, 5.5, 1], [1423, 197.9, 20, 1],
  ]) {
    if (ax) addBox(vx, MFY + 3.34, vz, vl, 0.14, 0.12, 's_magenta', { collide: false });
    else addBox(vx, MFY + 3.34, vz, 0.12, 0.14, vl, 's_magenta', { collide: false });
  }
  for (const [vx, vz, vl, ax] of [                       // terminal-chamber wall-top ring (7 m ceiling)
    [1388.1, 192, 15, 0], [1403.9, 187, 4, 0], [1403.9, 197, 4, 0],
    [1396, 184.1, 15, 1], [1396, 199.9, 15, 1],
  ]) {
    if (ax) addBox(vx, MFY + 6.6, vz, vl, 0.14, 0.12, 's_magenta', { collide: false });
    else addBox(vx, MFY + 6.6, vz, 0.12, 0.14, vl, 's_magenta', { collide: false });
  }
  {
    // V15 §5b: two more modest interior lights — story-zone total is now 10
    // PointLights (2 bays + gate + tower + cargo + core + skylight + hall +
    // these 2), right at the ≤ 10 budget.
    const ch2Light = new THREE.PointLight(0xff2bd6, 26, 15, 2);
    ch2Light.position.set(1426, MFY + 3.1, 168);
    addTarget.add(ch2Light);
    const ch3Light = new THREE.PointLight(0xff5ae0, 24, 14, 2);
    ch3Light.position.set(1421, MFY + 3.1, 191.5);
    addTarget.add(ch3Light);
  }
  for (const [fx3, fz3] of [[1390, 162.5], [1402.5, 168.5], [1420, 165], [1431.5, 173],
                            [1415, 187.5], [1431, 190], [1390, 189], [1401, 194.5]]) {
    // V15 §5b: interior glow toned down (2.1/1.5 bloomed to white blobs indoors)
    fpush('mush', fx3 + SR(-0.7, 0.7), MFY, fz3 + SR(-0.7, 0.7), SR(0.7, 1.3), sRand() < 0.7 ? PALETTE.magenta : PALETTE.cyan, 1.6);
    if (sRand() < 0.6) fpush('tuft', fx3 + SR(-1.2, 1.2), MFY, fz3 + SR(-1.2, 1.2), SR(0.7, 1.2), 0xff5ae0, 1.3);
  }
  // V15 §5b: the pylon-chamber growths were oversized floating pink diamonds /
  // a blown-white glow blob beside the pylon — rescaled + toned to read as
  // modest crystal growths under the skylight.
  fpush('crystal', 1394.2, MFY, 189.6, 0.95, PALETTE.magenta, 1.7);
  fpush('crystal', 1398.2, MFY, 194.2, 0.8, PALETTE.magenta, 1.6);
  buildPylonRig(1396, MFY, 192, PALETTE.magenta, 'magenta', 0.62);   // pylon 1 — Warren Pylon (terminal chamber, under the shaft)
  hopNodes.push(   // mouth → bores → chambers → pylon (walkers pursue the whole way in)
    new THREE.Vector3(1396, MFY, 146.5), new THREE.Vector3(1396, MFY, 155),
    new THREE.Vector3(1396, MFY, 167), new THREE.Vector3(1411, MFY, 168),
    new THREE.Vector3(1426, MFY, 168), new THREE.Vector3(1426, MFY, 181),
    new THREE.Vector3(1424, MFY, 192), new THREE.Vector3(1408, MFY, 192),
    new THREE.Vector3(1399.5, MFY, 192), new THREE.Vector3(1393, MFY, 188.5),
  );
  // V13 §4 vendor: the Scatter cylinder is a findable reward AT the tunnel mouth
  addVendorCyl('weapon', 1, 1388, basinTop(1388, 141), 141, PALETTE.orange, 's_orange', holoScatter);
  for (let k = 0; k < 45; k++) {                          // magenta hue scatter
    const fx2 = SR(1200, 1500), fz2 = SR(100, 208);
    if (fx2 > 1380 && fx2 < 1442 && fz2 > 140 && fz2 < 208) continue;   // skip the massif footprint (V13 §5)
    if (sRand() < 0.55) fpush('mush', fx2, basinTop(fx2, fz2), fz2, SR(0.8, 1.6), sRand() < 0.75 ? PALETTE.magenta : PALETTE.cyan, 2.1);
    else fpush('tuft', fx2, basinTop(fx2, fz2), fz2, SR(0.8, 1.4), sRand() < 0.6 ? 0xff5ae0 : PALETTE.magenta, 1.6);
  }

  // ---- WRECK FIELD (WEST-CENTER, x 1200–1350 / z −40…+60, orange/gold) ----
  // crashed capital ship: bow + breached mid-hull (Pylon C arena) + stern,
  // with a dropship graveyard for dense cover among the V11 route mesas.
  const KDY = Math.max(floorTopAt(1252, 44), floorTopAt(1252, 52)) + 0.28;   // breach arena deck
  {
    addBox(1258, KDY - 2, 48, 24, 4, 15, 's_metal');      // clear arena deck plate (top = KDY)
    const fW = floorTopAt(1244, 48);
    if (KDY - fW > 0.45) addBox(1244.9, (KDY + fW) / 2 - 1.5, 48, 2.2, 3, 8, 's_metal');   // breach-lip shim step
    const hullShell = new THREE.Mesh(hmerge([             // torn flank walls, open breach west
      wb(24, 7.5, 1.8, 1258, KDY + 2.6, 40.2, 0.22, 0, 0.05),
      wb(24, 7.5, 1.8, 1258, KDY + 2.6, 55.8, -0.2, 0, -0.04),
      wb(1.8, 6.5, 9, 1270.6, KDY + 2.2, 43.4, 0.1, 0.12, 0.3),
      wb(1.8, 6.0, 8, 1270.6, KDY + 2.0, 53.2, -0.08, -0.1, -0.26),
      wb(7, 1.1, 15, 1264, KDY + 6.4, 48, 0, 0.06, 0.1),  // sagging spine plate overhead
    ]), wreckMat);
    hullShell.castShadow = true;
    hullShell.receiveShadow = true;
    addTarget.add(hullShell);
    const hullGlow = new THREE.Mesh(hmerge([              // torn-edge ember seams
      wb(24, 0.18, 0.3, 1258, KDY + 5.6, 40.6, 0.22, 0, 0.05),
      wb(24, 0.18, 0.3, 1258, KDY + 5.5, 55.4, -0.2, 0, -0.04),
    ]), emberMat);
    addTarget.add(hullGlow);
    addCollider(1246, KDY - 1, 39.2, 1270, KDY + 6.2, 41.6);          // inset flank colliders
    addCollider(1246, KDY - 1, 54.4, 1270, KDY + 6.2, 56.8);
    addCollider(1269.8, KDY - 1, 41.6, 1271.6, KDY + 5.6, 46.6);      // east ribs (crack stays open)
    addCollider(1269.8, KDY - 1, 49.8, 1271.6, KDY + 5.2, 54.4);
    addCollider(1261, KDY + 5.8, 42, 1267, KDY + 7.0, 54);            // spine plate
    const bowY = floorTopAt(1226, 30);
    const bowMesh = new THREE.Mesh(hmerge([               // bow section, half-buried
      wb(16, 5.5, 9, 1226, bowY + 2.4, 30, 0.06, 0.5, 0.14),
      wb(8, 4, 6, 1217, bowY + 1.6, 27, -0.05, 0.6, -0.2),
    ]), shipMat);
    bowMesh.castShadow = true;
    addTarget.add(bowMesh);
    addCollider(1219, bowY - 0.5, 26, 1233, bowY + 4.6, 34);
    const stY = floorTopAt(1290, 58);
    const sternMesh = new THREE.Mesh(hmerge([             // stern + dead engine bell
      wb(14, 6, 8, 1290, stY + 2.6, 58, -0.1, -0.4, 0.2),
      new THREE.CylinderGeometry(1.5, 1.9, 3, 10).rotateZ(Math.PI / 2).rotateY(-0.4).translate(1297.5, stY + 2.4, 60),
    ]), wreckMat);
    sternMesh.castShadow = true;
    addTarget.add(sternMesh);
    addCollider(1284, stY - 0.5, 54, 1296, stY + 5.2, 62);
    const yardMesh = new THREE.Mesh(hmerge([              // dropship graveyard (dense cover)
      wb(4.6, 1.6, 2.8, 1318, floorTopAt(1318, 30) + 0.7, 30, 0.15, 0.7, 0.1),
      wb(2.2, 1.1, 1.9, 1315, floorTopAt(1318, 30) + 0.5, 27.6, 0, 0.9, -0.2),
      wb(4.6, 1.6, 2.8, 1246, floorTopAt(1246, -30) + 0.7, -30, -0.12, -0.5, 0.18),
      wb(2.6, 0.7, 1.7, 1249, floorTopAt(1246, -30) + 0.4, -27.4, 0.3, 0.3, 0),
      wb(4.6, 1.6, 2.8, 1290, floorTopAt(1290, 12) + 0.7, 12, 0.1, 2.1, -0.14),
    ]), wreckMat);
    yardMesh.castShadow = true;
    addTarget.add(yardMesh);
    addCollider(1315.6, floorTopAt(1318, 30), 28.6, 1320.4, floorTopAt(1318, 30) + 2.1, 31.4);
    addCollider(1243.8, floorTopAt(1246, -30), -31.4, 1248.2, floorTopAt(1246, -30) + 2.1, -28.6);
    addCollider(1287.8, floorTopAt(1290, 12), 10.7, 1292.2, floorTopAt(1290, 12) + 2.1, 13.3);
    for (const [mx2, mz2] of [[1247, 47], [1269, 49], [1231, 33], [1289, 57]]) {
      addMote(mx2, basinTop(mx2, mz2) + 1, mz2, 8 + sRand() * 4, emberCol);
    }
  }
  buildPylonRig(1259, KDY, 48, PALETTE.orange, 'orange', 1);   // pylon 2 — Wreck Pylon (in the breach)
  hopNodes.push(new THREE.Vector3(1252, KDY, 48), new THREE.Vector3(1265, KDY, 48),
                new THREE.Vector3(1246, floorTopAt(1246, 30), 30));
  // V13 §4 vendor: the Plasma cylinder is a findable reward on Pylon C's western
  // approach, just outside the breach — tucked by the hull, marked by its glow.
  addVendorCyl('weapon', 2, 1230, floorTopAt(1230, 54), 54, PALETTE.magenta, 's_magenta', holoPlasma);
  fpush('crystal', 1233, floorTopAt(1233, 57), 57, 1.5, PALETTE.magenta, 2.2);
  for (let k = 0; k < 26; k++) {                          // orange/gold hue scatter
    const fx2 = SR(1205, 1345), fz2 = SR(-38, 58);
    if (fx2 > 1244 && fx2 < 1272 && fz2 > 39 && fz2 < 57) continue;   // keep the arena deck clear
    fpush('crystal', fx2, basinTop(fx2, fz2), fz2, SR(0.6, 1.4), sRand() < 0.55 ? PALETTE.orange : PALETTE.gold, 2.2);
  }

  // ---- V13 §1: the AA batteries are RETIRED — their towers become plain turret
  // PERCHES (static geometry only: shaft + walkable cap; no rig, no zone data,
  // no destroy path). The caps feed story.turretPosts below.
  function buildPerchTower(ax, az) {
    const gy = basinTop(ax, az);
    addCyl(ax, gy + 1.9, az, 1.7, 2.2, 3.8, 's_metal', { seg: 14 });          // tower shaft
    addCyl(ax, gy + 4.0, az, 2.35, 1.85, 0.5, 's_metal', { K: 4, seg: 18 });  // perch cap (walkable, top gy + 4.25)
    addFlatRing(ax, gy + 4.31, az, 2.1, 0.08, 's_red', 22);
    for (let k = 0; k < 3; k++) {                         // brace feet (decor)
      const a2 = (k / 3) * 6.283 + 0.5;
      addBox(ax + Math.cos(a2) * 1.9, gy + 0.6, az + Math.sin(a2) * 1.9, 0.5, 1.2, 0.5, 's_hull', { collide: false });
    }
    return gy + 4.25;
  }
  const perchTopSpire = buildPerchTower(1330, -118);      // former Spire Field AA tower
  const perchTopCamp = buildPerchTower(1472, -40);        // former Camp Approach AA tower
  // ---- V13 §2: MELEE HIVES — ~7 destroyable ripper spawners scattered across
  // the whole basin (near routes, pylon approaches, the wreck field), reusing
  // the organic nest design. story.meleeHives {position, radius 55, label} +
  // destroyMeleeHive(i) wreck swaps (base collider static, upper pods removed on destroy).
  const meleeHives = [];
  const meleeHiveRigs = [];   // { intact, wreck, dynColliders, destroyed }
  const hiveMat = new THREE.MeshStandardMaterial({        // organic-metal pods, pulsed in update()
    color: 0x2a1a10, emissive: 0xff9a22, emissiveIntensity: 1.8, metalness: 0.3, roughness: 0.7, flatShading: true,
  });
  {
    const buildMeleeHive = (nx3, nz3, label, gyO = null) => {
      const gy = gyO === null ? basinTop(nx3, nz3) : gyO;   // V15 §5a: explicit floor for interior (tunnel) hives
      const podGeos = [new THREE.IcosahedronGeometry(1.0, 0).scale(1, 1.3, 1).translate(nx3, gy + 0.9, nz3)];
      const wreckGeos = [new THREE.IcosahedronGeometry(1.02, 0).scale(1, 0.42, 1).translate(nx3, gy + 0.4, nz3)];
      const emberGeos = [];
      for (let k = 0; k < 5; k++) {
        const a = (k / 5) * 6.283 + sRand(), rr = 0.9 + sRand() * 0.9, pods = 0.5 + sRand() * 0.5;
        const px = nx3 + Math.cos(a) * rr, pz = nz3 + Math.sin(a) * rr;
        podGeos.push(new THREE.IcosahedronGeometry(pods, 0).scale(1, 1.35, 1).translate(px, gy + pods * 0.9, pz));
        wreckGeos.push(new THREE.IcosahedronGeometry(pods * 1.05, 0).scale(1, 0.4, 1)   // burst husk, collapsed + turned
          .rotateY(k * 1.9).translate(px + 0.15 * ((k % 3) - 1), gy + pods * 0.32, pz + 0.15 * (((k + 1) % 3) - 1)));
        if (k % 2 === 0) emberGeos.push(hbox(0.3, 0.1, 0.26, px, gy + pods * 0.62, pz));  // glowing tears
      }
      addCollider(nx3 - 1.6, gy, nz3 - 1.6, nx3 + 1.6, gy + 0.6, nz3 + 1.6);   // static base — the burst husks
      const bb = new THREE.Box3(                          // upper pod mass — removed with the intact hive
        new THREE.Vector3(nx3 - 1.6, gy + 0.6, nz3 - 1.6), new THREE.Vector3(nx3 + 1.6, gy + 2.0, nz3 + 1.6));
      colliders.push(bb);
      addMote(nx3, gy + 1.6, nz3, 7, emberCol);
      const intact = new THREE.Mesh(hmerge(podGeos), hiveMat);
      intact.castShadow = true;
      intact.name = 'meleeHive' + meleeHiveRigs.length;
      addTarget.add(intact);
      const wreck = new THREE.Group();                    // darkened burst pods, emissive pulse gone
      wreck.add(new THREE.Mesh(hmerge(wreckGeos), wreckMat), new THREE.Mesh(hmerge(emberGeos), emberMat));
      wreck.visible = false;
      addTarget.add(wreck);
      meleeHiveRigs.push({ intact, wreck, dynColliders: [bb], destroyed: false });
      meleeHives.push({ position: new THREE.Vector3(nx3, gy + 1, nz3), radius: 55, label });
    };
    buildMeleeHive(1238, 44, 'Ripper Hive A');       // wreck field — Pylon C approach
    buildMeleeHive(1284, 46, 'Ripper Hive B');       // wreck field — stern side
    buildMeleeHive(1266, -34, 'Ripper Hive C');      // wreck field — graveyard north
    buildMeleeHive(1258, -152, 'Ripper Hive D');     // spire field — Pylon A approach
    buildMeleeHive(1344, 124, 'Ripper Hive E');      // warren approach — before the massif
    buildMeleeHive(1212, -34, 'Ripper Hive F');      // western route — off the start plaza (clear of the 55 m spawn gate)
    buildMeleeHive(1466, -58, 'Ripper Hive G');      // camp approach flank
    // V15 §5a: three more hives INSIDE the warren massif chambers (explicit
    // interior floor MFY; pods top out at MFY+2.2 under the 3.6 m ceilings —
    // headroom + floor probe-verified by the build-time spot audit below).
    buildMeleeHive(1392.5, 170.5, 'Ripper Hive H', MFY);   // chamber 1 — entry hall, west side
    buildMeleeHive(1429.5, 164, 'Ripper Hive I', MFY);     // chamber 2 — northeast corner
    buildMeleeHive(1415.5, 190.5, 'Ripper Hive J', MFY);   // chamber 3 — antechamber, west of centre
    // V16: +5 basin hives (all probe-verified flat/clear in-game before placement)
    buildMeleeHive(1285, 100, 'Ripper Hive K');      // south basin — warren approach west
    buildMeleeHive(1360, 150, 'Ripper Hive L');      // warren exterior — massif west flank
    buildMeleeHive(1310, -90, 'Ripper Hive M');      // spire field — south fringe
    buildMeleeHive(1350, -160, 'Ripper Hive N');     // spire field — deep north
    buildMeleeHive(1430, 60, 'Ripper Hive O');       // east basin — camp approach south
  }
  function destroyMeleeHive(i) {   // pulsing pods → burst husks; the upper pod collider goes with them
    const t = meleeHiveRigs[i];
    if (!t || t.destroyed) return;
    t.destroyed = true;
    t.intact.visible = false;
    t.wreck.visible = true;
    for (const b of t.dynColliders) {
      const k = colliders.indexOf(b);
      if (k >= 0) colliders.splice(k, 1);
    }
  }

  // ---- V13 §2: SEEKER HIVES — 3, camp/boss area ONLY, visually DISTINCT from
  // the melee hives: tall violet CHIMNEY pods on a low mound, airborne motes
  // rising off the vents. story.seekerHives + destroySeekerHive(i).
  const seekerHives = [];
  const seekerHiveRigs = [];   // { intact, wreck, dynColliders, destroyed } — base collider static, upper mass removed on destroy
  const seekerHiveMat = new THREE.MeshStandardMaterial({  // violet chimney pods, pulsed in update()
    color: 0x1a1030, emissive: PALETTE.violet, emissiveIntensity: 1.6, metalness: 0.25, roughness: 0.65, flatShading: true,
  });
  const seekerTipMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(PALETTE.violet).multiplyScalar(2.6), toneMapped: false });
  const violetMoteCol = new THREE.Color(1.5, 0.8, 2.6);
  {
    const CHIMS = [[0.95, 0.1, 3.4, 0.09], [-0.75, 0.85, 2.7, -0.12], [-0.3, -1.0, 2.2, 0.14]];  // dx, dz, h, lean
    const buildSeekerHive = (sx3, gy, sz3, label) => {
      const bodyGeos = [new THREE.IcosahedronGeometry(1.5, 0).scale(1.15, 0.5, 1.15).translate(sx3, gy + 0.55, sz3)];
      const tipGeos = [], wreckGeos = [], emberGeos = [];
      for (let k = 0; k < CHIMS.length; k++) {
        const [dx, dz, ch, tl] = CHIMS[k];
        // NOTE: the mound icosahedra are non-indexed, so every cylinder merged
        // with them must be .toNonIndexed() (mergeGeometries requires either
        // all-indexed or all-non-indexed lists).
        bodyGeos.push(new THREE.CylinderGeometry(0.3, 0.72, ch, 7).toNonIndexed().translate(0, ch / 2, 0)
          .rotateZ(tl).rotateY(k * 2.1).translate(sx3 + dx, gy + 0.3, sz3 + dz));
        tipGeos.push(new THREE.CylinderGeometry(0.34, 0.28, 0.22, 7).translate(0, ch + 0.08, 0)
          .rotateZ(tl).rotateY(k * 2.1).translate(sx3 + dx, gy + 0.3, sz3 + dz));
        wreckGeos.push(new THREE.CylinderGeometry(0.36, 0.74, ch * 0.45, 7).toNonIndexed().translate(0, ch * 0.225, 0)
          .rotateZ(tl * 3).rotateY(k * 2.1).translate(sx3 + dx, gy + 0.3, sz3 + dz));   // snapped stubs
        if (k < 2) emberGeos.push(hbox(0.32, 0.1, 0.28, sx3 + dx, gy + ch * 0.42, sz3 + dz));
      }
      wreckGeos.push(new THREE.IcosahedronGeometry(1.52, 0).scale(1.15, 0.4, 1.15).translate(sx3, gy + 0.42, sz3));
      wreckGeos.push(new THREE.CylinderGeometry(0.3, 0.6, 2.4, 7).toNonIndexed().rotateX(Math.PI / 2 - 0.25)
        .translate(sx3 + 0.4, gy + 0.7, sz3 + 1.6));    // the toppled chimney
      addCollider(sx3 - 1.5, gy, sz3 - 1.5, sx3 + 1.5, gy + 1.2, sz3 + 1.5);   // static base — mound + lower stub mass
      const bb = new THREE.Box3(                          // upper chimney mass — removed with the intact hive
        new THREE.Vector3(sx3 - 1.5, gy + 1.2, sz3 - 1.5), new THREE.Vector3(sx3 + 1.5, gy + 2.6, sz3 + 1.5));
      colliders.push(bb);
      addMote(sx3 + 0.95, gy + 3.8, sz3 + 0.1, 6, violetMoteCol);      // airborne vent motes
      addMote(sx3 - 0.75, gy + 3.2, sz3 + 0.85, 7, violetMoteCol);
      const body = new THREE.Mesh(hmerge(bodyGeos), seekerHiveMat);
      body.castShadow = true;
      const intact = new THREE.Group();
      intact.name = 'seekerHive' + seekerHiveRigs.length;
      intact.add(body, new THREE.Mesh(hmerge(tipGeos), seekerTipMat));
      addTarget.add(intact);
      const wreck = new THREE.Group();
      wreck.add(new THREE.Mesh(hmerge(wreckGeos), wreckMat), new THREE.Mesh(hmerge(emberGeos), emberMat));
      wreck.visible = false;
      addTarget.add(wreck);
      seekerHiveRigs.push({ intact, wreck, dynColliders: [bb], destroyed: false });
      seekerHives.push({ position: new THREE.Vector3(sx3, gy + 1, sz3), radius: 30, label });
    };
    buildSeekerHive(1544, 6, 24, 'Seeker Hive A');    // yard NW — boss-arena rim
    buildSeekerHive(1586, 6, -40, 'Seeker Hive B');   // yard SE — off the core pit
    buildSeekerHive(1628, 6.45, 34, 'Seeker Hive C'); // factory pad NE corner
    buildSeekerHive(1572, 6, 40, 'Seeker Hive D');    // yard north — probe-verified (V16)
    buildSeekerHive(1550, 6, 8, 'Seeker Hive E');     // yard west — probe-verified (V16)
  }
  function destroySeekerHive(i) {   // chimneys → snapped stubs; the upper chimney collider goes with them
    const t = seekerHiveRigs[i];
    if (!t || t.destroyed) return;
    t.destroyed = true;
    t.intact.visible = false;
    t.wreck.visible = true;
    for (const b of t.dynColliders) {
      const k = colliders.indexOf(b);
      if (k >= 0) colliders.splice(k, 1);
    }
  }

  // ---- V13 §2: FABRICATOR PYLONS — 2 squat industrial grunt-printer rigs on
  // the factory aprons, unmistakably different from the shield-pylon obelisks
  // (open gantry frame over a glowing print bed, no monolith, no rings).
  // story.fabricators + destroyFabricator(i); the frame collider dies with it.
  const fabricators = [];
  const fabricatorRigs = [];   // { intact, wreck, dynColliders, destroyed }
  const fabGlowBase = new THREE.Color(PALETTE.orange).multiplyScalar(2.2);
  const fabGlowMat = new THREE.MeshBasicMaterial({ color: fabGlowBase.clone(), toneMapped: false });
  {
    const buildFabricator = (fx4, gy, fz4, label) => {
      addCyl(fx4, gy + 0.21, fz4, 2.0, 2.3, 0.42, 's_metal', { K: 4, seg: 18 });   // apron pad (≤ 0.45 step)
      addFlatRing(fx4, gy + 0.47, fz4, 1.75, 0.08, 's_orange', 22);
      const py = gy + 0.42;
      const intact = new THREE.Group();
      intact.name = 'fabricator' + fabricatorRigs.length;
      intact.position.set(fx4, py, fz4);
      const frame = new THREE.Mesh(hmerge([               // 4 posts + crown beams + hoist housing
        hbox(0.32, 3.0, 0.32, 1.3, 1.5, 1.3), hbox(0.32, 3.0, 0.32, -1.3, 1.5, 1.3),
        hbox(0.32, 3.0, 0.32, 1.3, 1.5, -1.3), hbox(0.32, 3.0, 0.32, -1.3, 1.5, -1.3),
        hbox(3.25, 0.34, 0.5, 0, 3.1, 1.3), hbox(3.25, 0.34, 0.5, 0, 3.1, -1.3),
        hbox(0.5, 0.34, 2.6, 1.3, 3.1, 0), hbox(0.5, 0.34, 2.6, -1.3, 3.1, 0),
        hbox(0.9, 0.55, 0.9, 0, 3.55, 0),
      ]), sMetalMat);
      frame.castShadow = true;
      const head = new THREE.Mesh(hmerge([                // printer head + nozzle stem
        hbox(1.05, 0.75, 1.05, 0, 2.5, 0), hbox(0.3, 0.55, 0.3, 0, 1.95, 0),
      ]), sHullMat);
      const glow = new THREE.Mesh(hmerge([                // print bed + nozzle tip + crown light bars
        hbox(2.15, 0.12, 2.15, 0, 0.12, 0),
        hbox(0.34, 0.1, 0.34, 0, 1.62, 0),
        hbox(3.3, 0.08, 0.1, 0, 3.32, 1.3), hbox(3.3, 0.08, 0.1, 0, 3.32, -1.3),
      ]), fabGlowMat);
      intact.add(frame, head, glow);
      addTarget.add(intact);
      const wreck = new THREE.Group();                    // buckled frame + dumped head, emissives gone
      wreck.position.set(fx4, py, fz4);
      wreck.add(
        new THREE.Mesh(hmerge([
          wb(0.32, 2.6, 0.32, 1.4, 0.9, 1.2, 0.2, 0, 0.9),
          wb(0.32, 2.8, 0.32, -1.3, 1.2, -1.1, -0.15, 0, -0.5),
          wb(3.2, 0.34, 0.5, 0.3, 1.6, 1.0, 0.1, 0.4, 0.55),
          wb(3.0, 0.34, 0.5, -0.2, 0.7, -1.2, -0.06, -0.3, -0.8),
          wb(1.05, 0.7, 1.05, 0.3, 0.45, -0.2, 0.3, 0.6, 0.2),
        ]), wreckMat),
        new THREE.Mesh(hmerge([
          wb(0.5, 0.12, 0.5, -0.6, 0.2, 0.5, 0.1, 0.4, 0.1),
          wb(0.4, 0.1, 0.4, 0.8, 0.28, -0.6, 0, 1.0, 0.3),
        ]), emberMat),
      );
      wreck.visible = false;
      addTarget.add(wreck);
      const bb = new THREE.Box3(                          // the frame — removed with the intact rig
        new THREE.Vector3(fx4 - 1.55, py, fz4 - 1.55), new THREE.Vector3(fx4 + 1.55, py + 3.4, fz4 + 1.55));
      colliders.push(bb);
      fabricatorRigs.push({ intact, wreck, dynColliders: [bb], destroyed: false });
      fabricators.push({ position: new THREE.Vector3(fx4, gy + 1.2, fz4), radius: 30, label });
    };
    buildFabricator(1610, 6.45, 0, 'Grunt Fabricator A');     // central factory apron, between the bays
    buildFabricator(1606, 6.45, 35, 'Grunt Fabricator B');    // north apron, off Bay B
    buildFabricator(1600, 6.45, -35, 'Grunt Fabricator C');   // south apron — probe-verified (V16)
  }
  function destroyFabricator(i) {   // frame → buckled wreck; the frame collider goes with it
    const t = fabricatorRigs[i];
    if (!t || t.destroyed) return;
    t.destroyed = true;
    t.intact.visible = false;
    t.wreck.visible = true;
    for (const b of t.dynColliders) {
      const k = colliders.indexOf(b);
      if (k >= 0) colliders.splice(k, 1);
    }
  }
  function resetHives() {      // story-restart path (resetPylons calls this too)
    for (const t of meleeHiveRigs) {
      t.destroyed = false;
      t.intact.visible = true;
      t.wreck.visible = false;
      for (const b of t.dynColliders) if (!colliders.includes(b)) colliders.push(b);
    }
    for (const t of seekerHiveRigs) {
      t.destroyed = false;
      t.intact.visible = true;
      t.wreck.visible = false;
      for (const b of t.dynColliders) if (!colliders.includes(b)) colliders.push(b);
    }
    for (const t of fabricatorRigs) {
      t.destroyed = false;
      t.intact.visible = true;
      t.wreck.visible = false;
      for (const b of t.dynColliders) if (!colliders.includes(b)) colliders.push(b);
    }
  }

  // ---- CAMP ENERGY BARRIER: segmented tall AABB walls + shimmer curtain ----
  const barrierCols = [];
  const BW_X = 1517.5, BE_X = 1648.5, B_Z = 62.5, BY0 = -12, BY1 = 120, BTH = 0.7;
  for (let k = 0; k < 3; k++) {                           // west + east, 3 segments each
    const z0 = -63 + k * 42, z1 = z0 + 42;
    barrierCols.push(new THREE.Box3(new THREE.Vector3(BW_X - BTH, BY0, z0), new THREE.Vector3(BW_X + BTH, BY1, z1)));
    barrierCols.push(new THREE.Box3(new THREE.Vector3(BE_X - BTH, BY0, z0), new THREE.Vector3(BE_X + BTH, BY1, z1)));
  }
  for (let k = 0; k < 3; k++) {                           // north + south, 3 segments each
    const x0 = BW_X + k * ((BE_X - BW_X) / 3), x1 = x0 + (BE_X - BW_X) / 3;
    barrierCols.push(new THREE.Box3(new THREE.Vector3(x0, BY0, -B_Z - BTH), new THREE.Vector3(x1, BY1, -B_Z + BTH)));
    barrierCols.push(new THREE.Box3(new THREE.Vector3(x0, BY0, B_Z - BTH), new THREE.Vector3(x1, BY1, B_Z + BTH)));
  }
  const barrierTex = (() => {                             // scrolling energy streaks, fading upward
    const c = document.createElement('canvas');
    c.width = 64; c.height = 256;
    const g = c.getContext('2d');
    for (let i = 0; i < 24; i++) {
      g.fillStyle = `rgba(255,120,80,${(0.2 + sRand() * 0.55).toFixed(2)})`;
      g.fillRect(sRand() * 64, 0, 1 + sRand() * 2, 256);
    }
    for (let i = 0; i < 10; i++) {
      g.fillStyle = 'rgba(255,200,160,0.16)';
      g.fillRect(0, sRand() * 256, 64, 2 + sRand() * 5);
    }
    g.globalCompositeOperation = 'destination-in';
    const fall = g.createLinearGradient(0, 256, 0, 0);
    fall.addColorStop(0, 'rgba(0,0,0,1)');
    fall.addColorStop(0.55, 'rgba(0,0,0,0.55)');
    fall.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = fall;
    g.fillRect(0, 0, 64, 256);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  })();
  const barrierMat = new THREE.MeshBasicMaterial({
    map: barrierTex, color: new THREE.Color(2.2, 0.75, 0.5), transparent: true, opacity: 0.5,
    blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, toneMapped: false,
  });
  const barrierMesh = (() => {                            // visible curtain y 4..46 (colliders run higher)
    const bH = 42, bY = 4, planes = [];
    const bplane = (len, bx2, bz2, ry) => {
      const p = new THREE.PlaneGeometry(len, bH);
      const uv = p.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, uv.getX(i) * (len / 14), uv.getY(i));
      p.rotateY(ry);
      p.translate(bx2, bY + bH / 2, bz2);
      planes.push(p);
    };
    bplane(2 * B_Z + 2, BW_X, 0, Math.PI / 2);
    bplane(2 * B_Z + 2, BE_X, 0, Math.PI / 2);
    bplane(BE_X - BW_X, (BW_X + BE_X) / 2, -B_Z, 0);
    bplane(BE_X - BW_X, (BW_X + BE_X) / 2, B_Z, 0);
    const m = new THREE.Mesh(hmerge(planes), barrierMat);
    m.name = 'campBarrier';
    m.renderOrder = 4;
    addTarget.add(m);
    return m;
  })();
  let barrierOn = false;
  function setCampBarrier(on) {                           // colliders + shimmer toggle together
    on = !!on;
    if (on === barrierOn) return;
    barrierOn = on;
    barrierMesh.visible = on;
    if (on) { for (const b of barrierCols) if (!colliders.includes(b)) colliders.push(b); }
    else { for (const b of barrierCols) { const k = colliders.indexOf(b); if (k >= 0) colliders.splice(k, 1); } }
  }
  setCampBarrier(true);                                   // ON by default

  // V13 §3: the wreck-pylon LOCKDOWN DOME is REMOVED — no setLockdown, no wall
  // colliders, no dome visuals. The breach arena floor and the guard-wave posts
  // (pylonPosts[2]) stay; the pylon's defense is story.js's plain wave ambush.

  // ---- V12 spot/post tables ----
  storyLanding.push(                                      // extra spots across the widened basin
    new THREE.Vector3(1180, basinTop(1180, -12), -12),    // overlook base
    new THREE.Vector3(1300, basinTop(1300, -130), -130),  // spire field
    new THREE.Vector3(1255, basinTop(1255, -110), -110),
    new THREE.Vector3(1395, basinTop(1395, 112), 112),    // warren mouth
    new THREE.Vector3(1456, basinTop(1456, 176), 176),    // deep warren (east of the V13 massif)
    new THREE.Vector3(1230, basinTop(1230, -6), -6),      // wreck field west
    new THREE.Vector3(1310, basinTop(1310, 36), 36),      // wreck field east
  );
  const pylonPosts = [                                    // guard packs AT each pylon (walkable ground)
    [ // Pylon A — the summit cap
      new THREE.Vector3(1317, 46.2, -163), new THREE.Vector3(1323, 46.2, -167),
      new THREE.Vector3(1320, 46.2, -161.5),
    ],
    [ // Pylon B — the massif interior (terminal chamber + antechamber, V13 §5)
      new THREE.Vector3(1392.5, MFY + 1.2, 195.5), new THREE.Vector3(1400.5, MFY + 1.2, 188),
      new THREE.Vector3(1424, MFY + 1.2, 190), new THREE.Vector3(1418, MFY + 1.2, 193.5),
    ],
    [ // Pylon C — the breach arena deck
      new THREE.Vector3(1254, KDY + 1.2, 44), new THREE.Vector3(1264, KDY + 1.2, 52),
      new THREE.Vector3(1264, KDY + 1.2, 44), new THREE.Vector3(1252, KDY + 1.2, 51),
    ],
  ];
  const regionPosts = [                                   // one patrol cluster per region (spire/warren/wreck)
    [
      new THREE.Vector3(1278, 31.2, -148), new THREE.Vector3(1283, 31.2, -152),
      new THREE.Vector3(1358, 27.2, -128), new THREE.Vector3(1363, 27.2, -132),
    ],
    [
      new THREE.Vector3(1384, basinTop(1384, 114) + 1.2, 114), new THREE.Vector3(1404, basinTop(1404, 126) + 1.2, 126),
      new THREE.Vector3(1392, basinTop(1392, 136) + 1.2, 136), new THREE.Vector3(1370, basinTop(1370, 152) + 1.2, 152),
    ],
    [
      new THREE.Vector3(1238, basinTop(1238, 22) + 1.2, 22), new THREE.Vector3(1250, basinTop(1250, -24) + 1.2, -24),
      new THREE.Vector3(1292, basinTop(1292, 20) + 1.2, 20), new THREE.Vector3(1268, basinTop(1268, -12) + 1.2, -12),
    ],
  ];
  // V13 §1: story-only turret posts (~7) — the two former AA-tower perches, the
  // camp walls/towers, and one per pylon approach (y = walkable top, the same
  // convention as the survival turretSpots; turrets never respawn within a run).
  const turretPosts = [
    new THREE.Vector3(1330, perchTopSpire, -118),         // former Spire Field AA tower perch
    new THREE.Vector3(1472, perchTopCamp, -40),           // former Camp Approach AA tower perch
    new THREE.Vector3(1524, 13, 15.5),                    // west rampart top — covers the gate mouth + yard
    new THREE.Vector3(1527, 16.6, -52),                   // SW guard-tower cap — covers the yard diagonal
    new THREE.Vector3(1297, 12, -107),                    // Pylon A approach — low pinnacle cap
    new THREE.Vector3(1380, basinTop(1380, 132), 132),    // Pylon B approach — before the massif tunnel mouth
    new THREE.Vector3(1240, floorTopAt(1240, 26), 26),    // Pylon C approach — west of the hull breach
  ];
  const pylonMarks = [                                    // story.js registers these (hp/score wiring there)
    { position: new THREE.Vector3(1320, 48.9, -165), radius: 3.4, label: 'Spire Pylon', region: 'spire' },
    { position: new THREE.Vector3(1396, MFY + 1.6, 192), radius: 2.6, label: 'Warren Pylon', region: 'warren' },
    { position: new THREE.Vector3(1259, KDY + 3.9, 48), radius: 3.4, label: 'Wreck Pylon', region: 'wreck' },
  ];
  // ======================== END V12 PHASE A BASIN ========================

  // =========================================================================
  // V15 — AUDIT-DRIVEN POLISH PASS. Everything here is APPENDED after the
  // verified V11/V12/V13 build (fresh sRand/uvRand draws only), so every rock
  // silhouette, collider and post above is byte-identical to the audited run.
  // =========================================================================

  // ---- V15 §3: six more turret posts (7 → 13), each on probe-verified
  // walkable collidable ground (asserted by auditStoryPlacements below).
  // The two mid-basin outcrops are purpose-built flat-top rock perches.
  sLedge(1372, basinTop(1372, -56) + 4.4, -56, 2.6, 5.6, { node: true });   // outcrop N (open center)
  sLedge(1352, basinTop(1352, 62) + 4.2, 62, 2.6, 5.4, { node: true });     // outcrop S (warren approach)
  // V16: +6 turret posts (probe-verified flat/clear before placement)
  turretPosts.push(
    new THREE.Vector3(1250, -8.1, -60), new THREE.Vector3(1470, -8.55, 40),
    new THREE.Vector3(1330, -6.3, -20), new THREE.Vector3(1310, -6.75, 130),
    new THREE.Vector3(1380, -8.1, 60), new THREE.Vector3(1240, -6.3, 40),
  );
  turretPosts.push(
    new THREE.Vector3(1360, 26, -130),                                  // spire-field high perch (pinnacle cap)
    new THREE.Vector3(1408, basinTop(1408, 104), 104),                  // warren canyon mouth
    new THREE.Vector3(1290, floorTopAt(1290, 58) + 5.2, 58),            // wreck stern deck
    new THREE.Vector3(1372, basinTop(1372, -56) + 4.4, -56),            // mid-basin rock outcrop N
    new THREE.Vector3(1352, basinTop(1352, 62) + 4.2, 62),              // mid-basin rock outcrop S
    new THREE.Vector3(1588, 27.5, 36),                                  // camp interior — control-tower roof
  );

  // ---- V15 §4: ORGANIC SCATTER — the zone read too regular. Seeded-random
  // rejection sampling against a jittered density field (never a grid or
  // ring): ~72 extra features across the basin floor and region fringes from
  // a varied palette, per-instance scale/rotation/tint. Solid pieces get
  // inset AABB colliders via the existing helpers; everything merges into the
  // existing batches / flora instancing (zero additional draw calls).
  {
    const anchors = [];
    const keep = (ax2, az2, rr = 8) => anchors.push({ x: ax2, z: az2, r: rr });
    for (const st of buyStations) if (st.variant === 'cylinder') keep(st.position.x, st.position.z);
    for (const pm of pylonMarks) keep(pm.position.x, pm.position.z, 10);
    for (const hv of meleeHives) keep(hv.position.x, hv.position.z);
    for (const hv of seekerHives) keep(hv.position.x, hv.position.z);
    for (const fb of fabricators) keep(fb.position.x, fb.position.z);
    for (const tp of turretPosts) keep(tp.x, tp.z);
    for (const list of encounterPosts) for (const p2 of list) keep(p2.x, p2.z);
    for (const list of pylonPosts) for (const p2 of list) keep(p2.x, p2.z);
    for (const list of regionPosts) for (const p2 of list) keep(p2.x, p2.z);
    for (const p2 of guardPosts) keep(p2.x, p2.z);
    for (const p2 of storyLanding) keep(p2.x, p2.z);
    for (const p2 of route) keep(p2.x, p2.z);
    for (const ud of updrafts) keep(ud.x, ud.z, ud.radius + 8);
    for (const jp of jumpPads) if (jp.position.x > 1100) keep(jp.position.x, jp.position.z);
    // V15 review fix: also anchor the verified traversal aids — every story-zone
    // hop node covers the hopChain/bHopChain ledge columns, the sStairs flights
    // (base/mid/top nodes), the shaft ledges and the floor spine — so scatter
    // can't legally block a climb-back or pursuit lane.
    for (const hn of hopNodes) if (hn.x > 1150) keep(hn.x, hn.z, 6);
    keep(1565, 8, 35.5);            // boss arena (radius 27.5 + 8)
    keep(1258, 48, 14);             // wreck breach arena deck
    keep(1163, 0, 14);              // spawn overlook footprint
    const clearOf = (qx, qz) => {
      for (let i = 0; i < anchors.length; i++) {
        const dx = qx - anchors[i].x, dz = qz - anchors[i].z;
        if (dx * dx + dz * dz < anchors[i].r * anchors[i].r) return false;
      }
      return true;
    };
    const nearChasm = (qx, qz) => {
      for (const [ox, oz] of [[0, 0], [8, 0], [-8, 0], [0, 8], [0, -8], [6, 6], [-6, 6], [6, -6], [-6, -6]]) {
        if (inChasmXZ(qx + ox, qz + oz)) return true;
      }
      return false;
    };
    // lumpy, phase-jittered density field — organic clumps, no axis alignment
    const density = (qx, qz) =>
      0.46 + 0.3 * Math.sin(qx * 0.043 + Math.sin(qz * 0.031) * 2.1) * Math.cos(qz * 0.037 + Math.sin(qx * 0.027) * 1.7)
           + 0.26 * Math.sin(qx * 0.011 + qz * 0.017 + 2.4);
    const PEB2 = [0x8f84a8, 0x7d95a0, 0x9a8fa0, 0x6f7f92, 0xa89fb8];
    const hueAt = (qz) => qz < -80 ? (sRand() < 0.5 ? PALETTE.lime : PALETTE.cyan)       // region hue coding
                        : qz > 80 ? (sRand() < 0.65 ? PALETTE.magenta : 0xff5ae0)
                        : (sRand() < 0.5 ? PALETTE.orange : PALETTE.gold);
    let placed = 0, tries = 0;
    while (placed < 72 && tries++ < 4000) {
      const x = SR(1164, 1510), z = SR(-206, 206);
      if (sRand() > density(x, z)) continue;                      // jittered density gate
      if (x > 1380 && x < 1442 && z > 138 && z < 210) continue;   // warren massif + mouth stays clear
      if (nearChasm(x, z) || !clearOf(x, z)) continue;
      const gy = basinTop(x, z);
      if (pointInSolid(_p.set(x, gy + 1.3, z))) continue;         // inside a mesa/deck/slab
      const roll = sRand();
      if (roll < 0.3) {                                           // boulder cluster of 2–5
        const n2 = 2 + Math.floor(sRand() * 4);
        for (let k = 0; k < n2; k++) {
          const a2 = SR(0, 6.283), rr2 = SR(0.6, 3.2);
          const bx = x + Math.cos(a2) * rr2, bz = z + Math.sin(a2) * rr2;
          if (!clearOf(bx, bz)) continue;
          sRock(bx, basinTop(bx, bz) + 0.35, bz, SR(0.9, 2.0), SR(0.7, 1.25), { yawOnly: true });
        }
      } else if (roll < 0.46) {                                   // lone monolith / spire, 3–9 m
        const mh = SR(3, 9), mr = SR(0.9, 1.6);
        sRock(x, gy + mh * 0.36, z, mr, Math.min(4.2, Math.max(1.4, mh / (2.2 * mr))), { yawOnly: true });
        if (sRand() < 0.5) fpush('tuft', x + SR(-2, 2), gy, z + SR(-2, 2), SR(0.8, 1.3), hueAt(z), 1.5);
      } else if (roll < 0.6) {                                    // crystal outcrop (big spires collide via fpush)
        const hue = hueAt(z);
        fpush('crystal', x, gy, z, SR(1.6, 2.5), hue, 2.2);
        fpush('crystal', x + SR(-1.6, 1.6), gy, z + SR(-1.6, 1.6), SR(1.6, 2.1), hue, 2.0);
        fpush('crystal', x + SR(-1.8, 1.8), gy, z + SR(-1.8, 1.8), SR(0.6, 1.2), hue, 2.1);
        fpush('pebble', x + SR(-2, 2), gy + 0.02, z + SR(-2, 2), SR(0.6, 1.6), PEB2[Math.floor(sRand() * PEB2.length)], 0.72, 0.5);
      } else if (roll < 0.68) {                                   // small rock arch (collidable band boxes)
        sArch2(x, gy + 0.2, z, SR(2.4, 3.6), sRand() < 0.5, SR(0.45, 0.62), SR(-0.08, 0.08));
      } else if (roll < 0.84) {                                   // walkable soil mound/hillock (risers ≤ 0.45)
        const w2 = SR(4.5, 7), d2 = SR(4.5, 7);
        sSlab(x, gy + 0.42, z, w2, d2, 1.6);
        sSlab(x + SR(-0.8, 0.8), gy + 0.84, z + SR(-0.8, 0.8), w2 * SR(0.5, 0.62), d2 * SR(0.5, 0.62), 0.9);
        if (sRand() < 0.6) fpush('tuft', x, gy + 0.84, z, SR(0.8, 1.3), hueAt(z), 1.5);
      } else {                                                    // broken ruin wall segment (cover)
        const ry = sRand() < 0.5, L = SR(3, 5.5), Hh = SR(1.4, 2.2);
        addBox(x, gy + Hh / 2, z, ry ? 0.55 : L, Hh, ry ? L : 0.55, 's_metal');
        const ox = ry ? SR(0.5, 0.9) : SR(-L * 0.3, L * 0.3), oz = ry ? SR(-L * 0.3, L * 0.3) : SR(0.5, 0.9);
        addBox(x + ox, gy + SR(0.35, 0.6), z + oz, ry ? 0.55 : L * SR(0.35, 0.55), SR(0.7, 1.2), ry ? L * SR(0.35, 0.55) : 0.55, 's_metal');
        addBox(x, gy + Hh + 0.03, z, ry ? 0.35 : L * 0.7, 0.06, ry ? L * 0.7 : 0.35, 's_red', { collide: false });
        fpush('pebble', x + SR(-2.4, 2.4), gy + 0.02, z + SR(-2.4, 2.4), SR(0.5, 1.4), PEB2[Math.floor(sRand() * PEB2.length)], 0.6, 0.5);
      }
      keep(x, z, 6);   // features also keep ≥ 6 m from each other
      placed++;
    }
  }

  // ---- V15 §2: build-time placement assertions ----------------------------
  // Probe-verifies every cylinder vendor, story turret post, hive and
  // fabricator at build time: a flat walkable collider top under it, a clear
  // ring around it, headroom, not buried in solid. Failures console.warn — so
  // the "vendor buried at a butte base" class of bug self-reports forever.
  const _aDir = new THREE.Vector3();
  function auditSpot(tag, x, y, z, { clearR = 2.0, head = 2.5, drop = 3.5, ring = true } = {}) {
    let ok = true, why = '';
    const g = raycast(_p.set(x, y + 1.6, z), _aDir.set(0, -1, 0), drop + 1.6);
    if (!g) { ok = false; why = 'no ground within ' + drop.toFixed(1) + ' m below'; }
    else if (g.normal.y < 0.9) { ok = false; why = 'ground under it is not a flat walkable top'; }
    else {
      const gy = g.point.y;
      if (pointInSolid(_p.set(x, gy + 1.2, z))) { ok = false; why = 'buried in solid geometry'; }
      if (ok && ring) {
        for (let k = 0; k < 8; k++) {
          const a = k * Math.PI / 4;
          const h = raycast(_p.set(x, gy + 1.2, z), _aDir.set(Math.cos(a), 0, Math.sin(a)), clearR);
          if (h) { ok = false; why = 'blocked at ' + h.distance.toFixed(1) + ' m (bearing ' + Math.round(a * 57.3) + ' deg)'; break; }
        }
      }
      if (ok && head > 0) {
        const up = raycast(_p.set(x, gy + 0.5, z), _aDir.set(0, 1, 0), head + 0.5);
        if (up && up.distance < head) { ok = false; why = 'headroom only ' + up.distance.toFixed(1) + ' m'; }
      }
    }
    if (!ok) console.warn('[world] SPOT AUDIT FAIL — ' + tag + ' at (' + x.toFixed(1) + ', ' + y.toFixed(1) + ', ' + z.toFixed(1) + '): ' + why);
    return ok;
  }
  function auditStoryPlacements() {
    for (const st of buyStations) {
      if (st.variant !== 'cylinder') continue;
      const vTag = 'vendor ' + (st.kind === 'weapon' ? 'weapon#' + st.weaponIndex : st.kind);
      auditSpot(vTag, st.position.x, st.position.y, st.position.z, { head: 3.2 });
      // V15 review fix: auditSpot's centre down-ray always lands on the
      // vendor's OWN pedestal collider (addVendorCyl's 0.32 m addCyl exists
      // wherever the vendor was placed), so a vendor floating above the real
      // floor still passed. Probe the TERRAIN: four compass down-rays just
      // outside the 1.55 m pedestal footprint must each find a flat top
      // within ~0.6 m of the pedestal base.
      const vBaseY = st.position.y - 1.0;   // addVendorCyl: station y = gy + 1.0
      for (let k = 0; k < 4; k++) {
        const a = k * Math.PI / 2;
        const gp = raycast(_p.set(st.position.x + Math.cos(a) * 1.8, vBaseY + 1.5, st.position.z + Math.sin(a) * 1.8),
          _aDir.set(0, -1, 0), 2.4);
        if (!gp || gp.normal.y < 0.9 || Math.abs(gp.point.y - vBaseY) > 0.6) {
          console.warn('[world] SPOT AUDIT FAIL — ' + vTag + ' at (' + st.position.x.toFixed(1) + ', ' +
            st.position.z.toFixed(1) + '): no flat terrain within 0.6 m of the pedestal base at bearing ' +
            Math.round(a * 57.3) + ' deg (floating vendor?)');
          break;
        }
      }
    }
    for (let i = 0; i < turretPosts.length; i++) {
      auditSpot('turret post ' + i, turretPosts[i].x, turretPosts[i].y + 1.0, turretPosts[i].z, { clearR: 1.6, head: 2.4 });
    }
    for (const hv of meleeHives) auditSpot(hv.label, hv.position.x, hv.position.y + 0.4, hv.position.z, { ring: false, head: 1.0, drop: 3.0 });
    for (const hv of seekerHives) auditSpot(hv.label, hv.position.x, hv.position.y + 2.9, hv.position.z, { ring: false, head: 1.0, drop: 6.5 });
    for (const fb of fabricators) auditSpot(fb.label, fb.position.x, fb.position.y + 2.6, fb.position.z, { ring: false, head: 0, drop: 6.0 });
  }
  auditStoryPlacements();

  const story = {
    spawn: new THREE.Vector3(1163, 26, 0),                 // feet — the west rim overlook shelf
    spawnYaw: STORY_SPAWN_YAW,
    zoneMin: { x: 1150, z: -220 }, zoneMax: { x: 1700, z: 220 },
    route,
    landingSpots: storyLanding,
    campCenter: new THREE.Vector3(1580, 6, 0), campRadius: 62,
    factoryTargets,
    mapFootprint: storyFoot,                               // {x,z} = min corner, w/d = extents
    encounterPosts, guardPosts,                            // V10 §2 dormant-pack posts
    destroyTarget, resetFactory,                           // V8 factory targets stay as camp scenery
    // ---- V12/V13 "Basin Assault" contract ----
    pylons: pylonMarks,                                    // ×3 {position, radius, label, region}
    destroyPylon, resetPylons,                             // wreck swap / restart restore (barrier re-arms, hives restore)
    pylonPosts, regionPosts,                               // guard packs at each pylon + per-region patrols
    meleeHives, seekerHives, fabricators,                  // V13 §2 spawner rigs {position, radius, label}
    destroyMeleeHive, destroySeekerHive, destroyFabricator,   // V13 §2 wreck swaps (story.js owns hp/production)
    resetHives,                                            // V13 §2 restart restore (resetPylons calls it too)
    turretPosts,                                           // V13 §1 + V15 §3 story turret posts (13: perches, camp, pylon approaches, outcrops, stern deck, tower roof)
    bossArena: { center: new THREE.Vector3(1565, 6, 8), radius: 27.5 },   // flat chasm-free camp yard (Phase C)
  };

  // V13.1 per-mode zone visibility: only the active zone renders — the other
  // zone's distant silhouettes otherwise read as unreachable islands through
  // the fog. Visibility ONLY: colliders, spot tables and buy stations are
  // untouched (prompts already gate by distance). Any non-playing phase (menu,
  // attract, death/victory screens) shows the arena, because main.js's attract
  // camera orbits the survival hub.
  function applyZoneVisibility() {
    const inStory = ctx.state?.mode === 'story' && ctx.state?.phase === 'playing';
    storyGroup.visible = inStory;
    arenaGroup.visible = !inStory;
  }
  applyZoneVisibility();

  // gameStart is the label-reset path (weapons repaints stations then): vendor holograms
  // back to ghostly (V9 §1), zone visibility per mode (V13.1), and the soft
  // enemy bounds pointed at the active zone.
  ctx.events?.on?.('gameStart', () => {
    applyZoneVisibility();
    for (let i = 0; i < storyCyls.length; i++) {
      const c = storyCyls[i];
      c.energized = false;
      c.flashT = Infinity;
      c.holoMat.color.copy(c.ghost);
      c.holoMat.opacity = 0.24;
      c.holo.scale.setScalar(1);
    }
    if (ctx.state?.mode === 'story') { bounds.min.set(-110, 0, -212); bounds.max.set(1696, 90, 212); }   // V12: z kept over the widened basin floor (±216) so flyers can't kite the player out over the void
    else { bounds.min.set(-110, 0, -110); bounds.max.set(110, 90, 110); }   // the original survival box
  });

  // =========================== END V8 STORY ZONE ===========================

  // V11 §1: rising spark motes over the chasm rims / exhaust throats — one Points
  // draw, fully GPU-animated (the CPU only bumps the time uniform).
  const moteMat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 } },
    vertexShader: /* glsl */`
      attribute vec3 aCol;
      attribute float aRand;
      attribute float aSpeed;
      attribute float aH;
      attribute float aSize;
      uniform float time;
      varying vec3 vCol;
      varying float vA;
      void main() {
        float t = fract(aRand + time * aSpeed / aH);
        vec3 p = position;
        p.y += t * aH;
        p.x += sin(t * 6.0 + aRand * 6.283) * 0.35;
        p.z += cos(t * 5.0 + aRand * 9.4) * 0.3;
        vCol = aCol;
        vA = (1.0 - t) * smoothstep(0.0, 0.12, t);
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        gl_PointSize = min(26.0, aSize * 260.0 / max(1.0, -mv.z));
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */`
      precision mediump float;
      varying vec3 vCol;
      varying float vA;
      void main() {
        float d = length(gl_PointCoord - 0.5);
        float a = smoothstep(0.5, 0.12, d) * vA;
        gl_FragColor = vec4(vCol * a, a);
      }`,
    transparent: true, depthWrite: false, blending: THREE.AdditiveBlending,
  });

  // ---- Merge batches / build instanced meshes ----
  // V13.1: every finalized mesh lands in its zone's toggleable group — story
  // batches are the 's_' keys; flora + spark motes are story-only; the crystal
  // shards and holo panels are arena-only.
  function finalize() {
    for (const [key, b] of batches) {
      const zone = key.startsWith('s_') ? storyGroup : arenaGroup;
      if (b.geoms.length === 0) continue;
      let merged = null;
      try { merged = mergeGeometries(b.geoms, false); } catch (e) { merged = null; }
      if (!merged) {
        console.warn('[world] merge failed for batch', key, '— adding meshes individually');
        for (const g of b.geoms) { const m = new THREE.Mesh(g, b.material); m.castShadow = b.cast; m.receiveShadow = b.receive; zone.add(m); }
        b.geoms.length = 0;
        continue;
      }
      for (const g of b.geoms) g.dispose();
      b.geoms.length = 0;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, b.material);
      mesh.name = 'batch_' + key;
      mesh.castShadow = b.cast;
      mesh.receiveShadow = b.receive;
      zone.add(mesh);
    }
    const shardGeo = new THREE.OctahedronGeometry(1, 0);
    shardGeo.scale(0.45, 1, 0.45);
    shardGeo.translate(0, 0.7, 0);
    for (const k of ['violet', 'cyan']) {
      const list = shardMatrices[k];
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(shardGeo, shardMats[k], list.length);
      for (let i = 0; i < list.length; i++) im.setMatrixAt(i, list[i]);
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      im.name = 'shards_' + k;
      arenaGroup.add(im);
      list.length = 0;
    }
    // V10 story-zone flora: one InstancedMesh per kind, per-instance HDR colours.
    for (const k in flora) {
      const f = flora[k];
      if (!f.mats.length) continue;
      const im = new THREE.InstancedMesh(f.geo, f.mat, f.mats.length);
      for (let i = 0; i < f.mats.length; i++) { im.setMatrixAt(i, f.mats[i]); im.setColorAt(i, f.cols[i]); }
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      im.name = 'flora_' + k;
      storyGroup.add(im);
      f.mats.length = 0;
      f.cols.length = 0;
    }
    if (moteEmitters.length) {   // V11 spark motes → one Points draw
      const n = moteEmitters.length;
      const posArr = new Float32Array(n * 3), colArr = new Float32Array(n * 3);
      const rndArr = new Float32Array(n), spdArr = new Float32Array(n), hArr = new Float32Array(n), szArr = new Float32Array(n);
      for (let i = 0; i < n; i++) {
        const e = moteEmitters[i];
        posArr[i * 3] = e.x; posArr[i * 3 + 1] = e.y; posArr[i * 3 + 2] = e.z;
        colArr[i * 3] = e.col.r; colArr[i * 3 + 1] = e.col.g; colArr[i * 3 + 2] = e.col.b;
        rndArr[i] = sRand(); spdArr[i] = 1.1 + sRand() * 1.6; hArr[i] = e.h; szArr[i] = 0.55 + sRand() * 0.8;
      }
      moteEmitters.length = 0;
      const mg = new THREE.BufferGeometry();
      mg.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
      mg.setAttribute('aCol', new THREE.BufferAttribute(colArr, 3));
      mg.setAttribute('aRand', new THREE.BufferAttribute(rndArr, 1));
      mg.setAttribute('aSpeed', new THREE.BufferAttribute(spdArr, 1));
      mg.setAttribute('aH', new THREE.BufferAttribute(hArr, 1));
      mg.setAttribute('aSize', new THREE.BufferAttribute(szArr, 1));
      mg.boundingSphere = new THREE.Sphere(new THREE.Vector3(1430, 0, 0), 430);   // V12: covers the widened basin
      const mm = new THREE.Points(mg, moteMat);
      mm.name = 'storyMotes';
      storyGroup.add(mm);
    }
    if (holoGeoms.length) {
      const hg = mergeGeometries(holoGeoms, false);
      holoGeoms.forEach((g) => g.dispose());
      holoGeoms.length = 0;
      if (hg) {
        hg.computeBoundingSphere();
        const hm = new THREE.Mesh(hg, holoMat);
        hm.renderOrder = 5;
        hm.name = 'holoPanels';
        arenaGroup.add(hm);
      }
    }
  }
  finalize();

  // ---------------- collision queries ----------------
  function pointInSolid(p) {
    for (let i = 0; i < colliders.length; i++) if (colliders[i].containsPoint(p)) return true;
    return false;
  }

  function clearance(p) {   // distance from p to the nearest collider surface
    let m = Infinity;
    for (let i = 0; i < colliders.length; i++) { const d = colliders[i].distanceToPoint(p); if (d < m) m = d; }
    return m;
  }

  // Nearest collider hit along a ray. Returns a shared result object (no allocation); copy point/normal if you need them past the next call.
  function raycast(origin, dir, maxDist = 1000) {
    if (!origin || !dir || !(maxDist > 0)) return null;
    const l2 = dir.lengthSq();
    if (!(l2 > 1e-12)) return null;
    _ray.origin.copy(origin);
    _ray.direction.copy(dir);
    if (Math.abs(l2 - 1) > 1e-4) _ray.direction.normalize();
    _end.copy(origin).addScaledVector(_ray.direction, maxDist);
    _rayBox.min.set(Math.min(origin.x, _end.x), Math.min(origin.y, _end.y), Math.min(origin.z, _end.z));
    _rayBox.max.set(Math.max(origin.x, _end.x), Math.max(origin.y, _end.y), Math.max(origin.z, _end.z));
    let best = Infinity, bestBox = null;
    for (let i = 0; i < colliders.length; i++) {
      const b = colliders[i];
      if (!b.intersectsBox(_rayBox)) continue;
      if (_ray.intersectBox(b, _hit) === null) continue;
      const d = _hit.distanceTo(origin);
      if (d < best && d <= maxDist) { best = d; bestBox = b; _best.copy(_hit); }
    }
    if (!bestBox) return null;
    // Normal = the face the hit point lies on (nearest face, no epsilon needed).
    const normal = _res.normal;
    const mn = bestBox.min, mx = bestBox.max;
    let m = Math.abs(_best.x - mn.x); normal.set(-1, 0, 0);
    let t = Math.abs(_best.x - mx.x); if (t < m) { m = t; normal.set(1, 0, 0); }
    t = Math.abs(_best.y - mn.y); if (t < m) { m = t; normal.set(0, -1, 0); }
    t = Math.abs(_best.y - mx.y); if (t < m) { m = t; normal.set(0, 1, 0); }
    t = Math.abs(_best.z - mn.z); if (t < m) { m = t; normal.set(0, 0, -1); }
    t = Math.abs(_best.z - mx.z); if (t < m) { m = t; normal.set(0, 0, 1); }
    if (best < 1e-6) normal.copy(_ray.direction).negate();   // started on/inside a face
    _res.point.copy(_best);
    _res.distance = best;
    return _res;
  }

  // Sum of push-out vectors from every collider within `radius` of p. Because
  // discs are built from overlapping strips, the summed length is capped at the
  // largest single contribution (direction still blends, magnitude doesn't stack).
  function pushOut(p, radius, out = new THREE.Vector3()) {
    out.set(0, 0, 0);
    if (!p || !(radius > 0)) return out;
    let maxMag = 0;
    for (let i = 0; i < colliders.length; i++) {
      const b = colliders[i];
      const mn = b.min, mx = b.max;
      if (p.x < mn.x - radius || p.x > mx.x + radius || p.y < mn.y - radius || p.y > mx.y + radius ||
          p.z < mn.z - radius || p.z > mx.z + radius) continue;
      b.clampPoint(p, _closest);
      _delta.subVectors(p, _closest);
      const d2 = _delta.lengthSq();
      if (d2 > 1e-9) {
        const d = Math.sqrt(d2);
        if (d < radius) { out.addScaledVector(_delta, (radius - d) / d); if (radius - d > maxMag) maxMag = radius - d; }
      } else {
        // inside the box: escape along the axis of least penetration
        let pen = p.x - mn.x, axis = 0, sign = -1, t;
        t = mx.x - p.x; if (t < pen) { pen = t; axis = 0; sign = 1; }
        t = p.y - mn.y; if (t < pen) { pen = t; axis = 1; sign = -1; }
        t = mx.y - p.y; if (t < pen) { pen = t; axis = 1; sign = 1; }
        t = p.z - mn.z; if (t < pen) { pen = t; axis = 2; sign = -1; }
        t = mx.z - p.z; if (t < pen) { pen = t; axis = 2; sign = 1; }
        const mag = pen + radius;
        if (mag > maxMag) maxMag = mag;
        if (axis === 0) out.x += sign * mag; else if (axis === 1) out.y += sign * mag; else out.z += sign * mag;
      }
    }
    const l2 = out.lengthSq();
    if (l2 > maxMag * maxMag && l2 > 1e-12) out.multiplyScalar(maxMag / Math.sqrt(l2));
    return out;
  }

  // ---- Enemy spawns: open air around the arena, 10–68 m up, clear of solids ----
  {
    const N = 16;
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2;
      let placed = false;
      for (let k = 0; k < 24 && !placed; k++) {
        const a = a0 + R(-0.2, 0.2);
        const d = R(50, 100);
        const y = ctx.clamp(10 + 58 * ((i % 4) / 3) + R(-4, 4), 9, 68);
        _p.set(Math.cos(a) * d, y, Math.sin(a) * d);
        if (pointInSolid(_p) || clearance(_p) < 4) continue;
        enemySpawns.push(_p.clone());
        placed = true;
      }
      if (!placed) enemySpawns.push(new THREE.Vector3(Math.cos(a0) * 104, 45 + i, Math.sin(a0) * 104));
    }
  }

  const bounds = new THREE.Box3(new THREE.Vector3(-110, 0, -110), new THREE.Vector3(110, 90, 110));

  // ---------------- animation ----------------
  // V11 §4 zone atmosphere: the arena palette is captured on the first update and
  // restored EXACTLY (snap once converged) whenever the player is back in the
  // arena — survival must never drift. Alien teal-green set while x > 700.
  let atmoInit = false, atmoDenA = 0.0028;
  const atmoFogA = new THREE.Color(), atmoSkyA = new THREE.Color(), atmoGndA = new THREE.Color();
  // Art pass §4: story targets ~20% brighter (same teal-green hue) so shadowed
  // flanks read as dark violet-teal instead of crushing to black.
  const ATMO_FOG_S = new THREE.Color(0x10322b), ATMO_SKY_S = new THREE.Color(0x58c6a8), ATMO_GND_S = new THREE.Color(0x1a4032);
  const ATMO_DEN_S = 0.0033;
  let time = 0;
  function update(dt) {
    if (!(dt > 0)) return;
    time += dt;
    applyZoneVisibility();   // V13.1: tracks mode/phase every frame (quit-to-menu emits no event)
    holoMat.uniforms.time.value = time;
    for (let i = 0; i < spinners.length; i++) spinners[i].obj.rotation.y += spinners[i].speed * dt;
    for (let i = 0; i < bobbers.length; i++) {
      const b = bobbers[i];
      b.obj.position.y = b.baseY + b.amp * Math.sin(time * b.rate + b.phase);
    }
    const pulse = 0.5 + 0.5 * Math.sin(time * 4.0);
    padMat.emissiveIntensity = 1.6 + 2.0 * pulse;
    trims.cyan.emissiveIntensity = 2.5 + 0.3 * Math.sin(time * 1.3);
    trims.magenta.emissiveIntensity = 2.5 + 0.35 * Math.sin(time * 1.7 + 1.0);
    trims.orange.emissiveIntensity = 2.3 + 0.4 * Math.sin(time * 2.3 + 2.0);
    trims.violet.emissiveIntensity = 2.4 + 0.4 * Math.sin(time * 0.8 + 0.5);
    const bp = 0.5 + 0.5 * Math.sin(time * 2.2);
    beaconMat.emissiveIntensity = 3.2 + 1.8 * bp;
    beaconLight.intensity = 260 + 200 * bp;
    beacon.scale.setScalar(1 + 0.06 * bp);
    shardMats.violet.emissiveIntensity = 1.5 + 0.5 * Math.sin(time * 0.9);
    shardMats.cyan.emissiveIntensity = 1.5 + 0.5 * Math.sin(time * 1.1 + 2.0);
    for (let i = 0; i < stationPulse.length; i++) {   // subtle buy-station frame pulse
      const s = stationPulse[i];
      s.mat.emissiveIntensity = 2.1 + 0.5 * Math.sin(time * 2.0 + s.phase);
    }
    // ---- V8 story zone (a few material writes + holo spins; nothing arena-side) ----
    trimRed.emissiveIntensity = 2.4 + 0.5 * Math.sin(time * 2.6 + 1.1);
    // V10 alien-planet ambience: haze breathes, flora shimmers (material-level, no per-instance writes)
    hazeGlowMat.opacity = 0.62 + 0.12 * Math.sin(time * 0.5);
    hazeMistMat.opacity = 0.15 + 0.05 * Math.sin(time * 0.33 + 2.0);
    hazeMist.position.x = 1430 + 6 * Math.sin(time * 0.05);
    floraMats.crystal.color.setScalar(0.88 + 0.12 * Math.sin(time * 1.9));
    floraMats.pod.color.setScalar(0.85 + 0.15 * Math.sin(time * 1.3 + 1.0));
    floraMats.mush.color.setScalar(0.9 + 0.1 * Math.sin(time * 0.8 + 0.4));
    for (let i = 0; i < storyCyls.length; i++) {
      const c = storyCyls[i];
      c.tubeMat.opacity = 0.22 + 0.1 * Math.sin(time * 1.7 + c.phase);
      c.holo.rotation.y += (c.energized ? 1.6 : 0.7) * dt;   // the ad holo always spins (V9 §1)
      if (c.flashT < 0.5) {                            // purchase flash: bright pop, then settle
        c.flashT += dt;
        const t = Math.min(1, c.flashT / 0.5);
        c.holo.scale.setScalar(1 + 0.4 * Math.sin(Math.PI * t));
        c.holoMat.opacity = 0.95 - 0.13 * t;
      } else if (c.energized) {                        // solid/energized idle
        c.holoMat.opacity = 0.78 + 0.08 * Math.sin(time * 2.4 + c.phase);
      } else {                                         // ghostly idle (low opacity, accent colour)
        c.holoMat.opacity = 0.2 + 0.07 * Math.sin(time * 1.3 + c.phase);
      }
    }
    if (coreAnim && !targetRigs[3].destroyed) {        // fusion core throb (light + HDR colour)
      const cp = 0.5 + 0.5 * Math.sin(time * 3.1);
      coreAnim.mat.color.setRGB(2.0 + 1.2 * cp, 1.1 + 0.6 * cp, 0.5 + 0.3 * cp);
      coreAnim.light.intensity = 170 + 130 * cp;
      coreAnim.mesh.scale.setScalar(1 + 0.06 * cp);
    }
    // ---- V12/V13: pylon hum, hive/fabricator pulses, barrier shimmer scroll ----
    for (let i = 0; i < pylonCores.length; i++) {
      const pc = pylonCores[i];
      if (pc.rig.destroyed) continue;
      pc.mat.color.copy(pc.base).multiplyScalar(0.82 + 0.24 * Math.sin(time * 2.6 + i * 2.1));
    }
    hiveMat.emissiveIntensity = 1.5 + 0.8 * Math.sin(time * 2.2 + 0.5);            // melee hives breathe
    seekerHiveMat.emissiveIntensity = 1.3 + 0.7 * Math.sin(time * 3.0 + 1.3);      // seeker chimneys, faster
    fabGlowMat.color.copy(fabGlowBase).multiplyScalar(0.78 + 0.3 * Math.sin(time * 3.4 + 0.9));   // print beds strobe
    if (barrierOn) {
      barrierTex.offset.x = (time * 0.06) % 1;
      barrierMat.opacity = 0.42 + 0.1 * Math.sin(time * 2.3);
    }
    // ---- V11: chasm/exhaust ember pulse + GPU spark motes ----
    sEmberMat.emissiveIntensity = 2.3 + 0.8 * Math.sin(time * 2.9);
    seamMat.emissiveIntensity = 0.95 + 0.15 * Math.sin(time * 1.8 + 0.7);   // art pass: camp seams breathe, stay sub-bloom
    moteMat.uniforms.time.value = time;
    // ---- V11 §4 zone atmosphere (fog + hemisphere lerp; exact arena restore) ----
    const fog = scene.fog, hemi = ctx.hemi, cam = ctx.camera;
    if (fog && cam) {
      if (!atmoInit) {
        atmoFogA.copy(fog.color);
        if (fog.density !== undefined) atmoDenA = fog.density;
        if (hemi) { atmoSkyA.copy(hemi.color); atmoGndA.copy(hemi.groundColor); }
        atmoInit = true;
      }
      const inStory = cam.position.x > 700;
      const k = 1 - Math.exp(-2.4 * dt);
      fog.color.lerp(inStory ? ATMO_FOG_S : atmoFogA, k);
      if (fog.density !== undefined) fog.density += ((inStory ? ATMO_DEN_S : atmoDenA) - fog.density) * k;
      if (hemi) {
        hemi.color.lerp(inStory ? ATMO_SKY_S : atmoSkyA, k);
        hemi.groundColor.lerp(inStory ? ATMO_GND_S : atmoGndA, k);
      }
      if (!inStory &&
          Math.abs(fog.color.r - atmoFogA.r) + Math.abs(fog.color.g - atmoFogA.g) + Math.abs(fog.color.b - atmoFogA.b) < 0.004) {
        fog.color.copy(atmoFogA);              // snap: the arena palette restores exactly
        if (fog.density !== undefined) fog.density = atmoDenA;
        if (hemi) { hemi.color.copy(atmoSkyA); hemi.groundColor.copy(atmoGndA); }
      }
    }
  }

  return {
    group, colliders, playerSpawn, enemySpawns, pickupSpots, turretSpots, jumpPads, bounds,
    killY: KILL_Y, platforms,
    buyStations, landingSpots, hopNodes,
    // Spawn yaw tracks the active mode (survival value unchanged; story faces down the route).
    get playerSpawnYaw() { return ctx.state?.mode === 'story' ? STORY_SPAWN_YAW : playerSpawnYaw; },
    // V8 story mode: survival spawn snapshot + the story-zone contract (main mutates playerSpawn per mode).
    defaultSpawn, story,
    // V17 §1: survival minimap contract — mirrors story's zone + footprint shape (±110 soft bounds → ±120 zone).
    survival: { zoneMin: { x: -120, z: -120 }, zoneMax: { x: 120, z: 120 }, mapFootprint: arenaFoot },
    // V12 Basin Assault: updraft columns (player.js consumer) + the camp barrier
    // toggle. (V13 §3 removed the wreck-pylon lockdown dome and its setLockdown.)
    updrafts, setCampBarrier,
    update, raycast, pointInSolid, pushOut,
  };
}
