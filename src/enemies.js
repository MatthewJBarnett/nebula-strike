// enemies.js — wave-driven enemy AI for Nebula Strike (V2 walker + dropship redesign).
//
// Ground walkers (grunt/brute) are the backbone of every wave: dropships fly in, hover over a
// landing spot and unload squads that march on the player (gravity + ground snap, edge probes,
// jetpack hops between platforms).  Flying types (drone/seeker/sentinel/wraith) are rare specials
// that still warp in from the staggered spawn queue.  (V3: the stationary turret type is removed —
// every enemy moves; world.turretSpots still exists but is unused here.)  All enemy
// types share one flying steering core, one pooled InstancedMesh projectile system, and pooled
// per-type meshes (merged hulls + shared trim materials).  Dropships are NOT enemies: no health,
// not raycastable, never in `list` — but their undelivered squads count toward aliveCount() so
// waveClear can never fire early.  Mesh convention: every enemy's local +Z is "forward".
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

// ---------------------------------------------------------------- constants
const WARP_TIME = 0.6;        // seconds to scale in; invulnerable meanwhile
const FLASH_TIME = 0.08;      // hit-flash duration
const BODY_EMISSIVE = 0.55;   // resting body self-illumination (below the bloom threshold)
const TRIM_HDR = 2.5;         // HDR multiplier for edge/trim glow (blooms)
const BOLT_POOL = 128;        // more shooters in V2 (walker hordes) — still one draw call
const BOLT_RADIUS = 0.18;
const BOLT_LIFE = 3;
const SEPARATION = 4;         // metres — flying enemies repel each other inside this distance
const FLOOR_Y = 1;            // flying enemies never go below this height
const WAVE_SPAWN_SPAN = 5;    // seconds over which a wave's warp-in specials appear

// ---- V2 walker / dropship tuning
const GRAVITY = 28;           // walker gravity (matches the player)
const TERMINAL = 55;
const SNAP_DIST = 0.35;       // max downward ground-snap while descending
const EDGE_PROBE = 1.6;       // metres ahead a walker checks for floor
const EDGE_DROP = 3;          // no floor within this far below the probe = an edge
const WALK_SEP = 2.6;         // walkers pack tighter than flyers (marching-horde feel)
// Walker jetpack caps (V3 §3) — design rule: walker jetpacks are ALWAYS weaker than the player's
// sustained, fuel-fed jetpack.  A hop is a single ballistic thrust burst: launch vy is clamped to
// ≤ HOP_VY_MAX = 17 (apex = vy²/2g ≈ 5.2 m, vs the player's unlimited sustained climb at 15 m/s),
// there is NO mid-air re-thrust (updateHop only applies light horizontal steering, never vertical
// thrust), and hops are rate-limited by HOP_CD ≥ 5 s.  Keep it that way.
const HOP_CD = 5;             // min seconds between jet hops (≥ 5 s — do not lower)
const HOP_VY_MIN = 13;        // ballistic launch vy clamp (m/s)
const HOP_VY_MAX = 17;        // hard vy cap → apex ≈ 5 m; never exceed (player must out-fly walkers)
const HOP_RANGE = 30;         // max horizontal hop distance (m)
const HOP_APEX = 4.9;         // max climb a hop can clear (vy 17, g 28 → 5.16 m, minus margin)
const HOVER_H = 2.2;          // dropship hover height above its landing spot
const UNLOAD_DT = 0.7;        // seconds between squad drops from the hatch
const SHIP_STAGGER = 8;       // seconds between dropship launches

// Per-type tuning. `explode` = particles.explode scale, `sound` = death sound.
// V2: walkers (grunt/brute) are the wave backbone; flyers are rare specials and worth more.
const DEFS = {
  drone:    { radius: 0.9,  hp: 40,  score: 150, color: 0xff8a00, speed: 16,  accel: 5,   explode: 1,   sound: 'explosion' },
  seeker:   { radius: 0.7,  hp: 25,  score: 100, color: 0xff3355, speed: 22,  accel: 6,   explode: 0.8, sound: 'explosion' },
  sentinel: { radius: 2.2,  hp: 220, score: 500, color: 0xff2bd6, speed: 6,   accel: 2.5, explode: 3,   sound: 'explosionBig' },
  // (V3: turret type removed — every enemy moves)
  wraith:   { radius: 1.0,  hp: 60,  score: 200, color: 0x8a4dff, speed: 11,  accel: 5,   explode: 1.2, sound: 'explosion' },
  // walkers: `speed` = walk speed (m/s), `accel` = horizontal steering gain (1/s), `knock` = knockback mul
  grunt:    { radius: 0.75, hp: 55,  score: 100, color: 0xff8a00, speed: 5.5, accel: 8,   explode: 1,   sound: 'explosion' },
  brute:    { radius: 1.15, hp: 170, score: 250, color: 0xff2bd6, speed: 3.6, accel: 6,   explode: 1.8, sound: 'explosionBig', knock: 0.35 },
};
const clamp = (x, a, b) => (x < a ? a : x > b ? b : x);
const damp = (a, b, lambda, dt) => a + (b - a) * (1 - Math.exp(-lambda * dt));
const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const easeOutBack = (t) => { const u = t - 1; return 1 + 2.70158 * u * u * u + 1.70158 * u * u; };

// ---------------------------------------------------------------- module scratch (no per-frame allocations)
const UP = new THREE.Vector3(0, 1, 0);
const DOWN = new THREE.Vector3(0, -1, 0);
const _probe = new THREE.Vector3(), _jetP = new THREE.Vector3(), _dropV = new THREE.Vector3();
const _acc = new THREE.Vector3(), _push = new THREE.Vector3(), _dir = new THREE.Vector3();
const _diff = new THREE.Vector3(), _clampP = new THREE.Vector3(), _steer = new THREE.Vector3();
const _aim = new THREE.Vector3(), _spread = new THREE.Vector3(), _muzzle = new THREE.Vector3(), _fdir = new THREE.Vector3();
const _cand = new THREE.Vector3(), _bdir = new THREE.Vector3();
const _prev = new THREE.Vector3(), _step = new THREE.Vector3(), _pdir = new THREE.Vector3();
const _sa = new THREE.Vector3(), _sb = new THREE.Vector3(), _dd = new THREE.Vector3();
const _hitPoint = new THREE.Vector3(), _bestPoint = new THREE.Vector3(), _spawnPos = new THREE.Vector3();
const _sphere = new THREE.Sphere();
const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
// shared raycast result — valid only until the next raycast() call; callers must consume or copy immediately
const _eres = { enemy: null, point: new THREE.Vector3(), distance: 0, normal: new THREE.Vector3() };
// bolt InstancedMesh scratch
const _boltM = new THREE.Matrix4(), _zeroM = new THREE.Matrix4().makeScale(0, 0, 0);
const _boltQ = new THREE.Quaternion(), _boltS = new THREE.Vector3(), _boltC = new THREE.Color();

/** Distance from point p to segment a→b (scratch-only). */
function segPointDist(a, b, p) {
  _sa.subVectors(b, a);
  const l2 = _sa.lengthSq();
  const t = l2 > 1e-8 ? clamp(_sb.subVectors(p, a).dot(_sa) / l2, 0, 1) : 0;
  _sb.copy(a).addScaledVector(_sa, t);
  return _sb.distanceTo(p);
}

// ---------------------------------------------------------------- shared geometry / material templates
function buildAssets() {
  const g = {};
  g.droneBody = new THREE.OctahedronGeometry(0.85, 0); g.droneBody.scale(1, 0.42, 1.35);
  g.fin = new THREE.BoxGeometry(1.1, 0.05, 0.55);
  g.eye = new THREE.SphereGeometry(0.22, 12, 10);
  g.seekerBody = new THREE.IcosahedronGeometry(0.5, 0);
  g.spike = new THREE.ConeGeometry(0.11, 0.55, 5);
  g.shard = new THREE.TetrahedronGeometry(0.2, 0);
  g.seekerCore = new THREE.SphereGeometry(0.3, 12, 10);
  g.sentinelCore = new THREE.DodecahedronGeometry(1.5, 0);
  g.ringA = new THREE.TorusGeometry(2.0, 0.09, 8, 48);
  g.ringB = new THREE.TorusGeometry(2.35, 0.07, 8, 48);
  g.pod = new THREE.CylinderGeometry(0.16, 0.24, 0.9, 8); g.pod.rotateX(Math.PI / 2);   // axis → +Z
  g.sentinelEye = new THREE.SphereGeometry(0.5, 14, 12);
  g.barrel = new THREE.CylinderGeometry(0.07, 0.09, 1.3, 8); g.barrel.rotateX(Math.PI / 2);
  g.wraithBody = new THREE.ConeGeometry(0.42, 2.0, 6);
  g.wraithTail = new THREE.ConeGeometry(0.42, 1.2, 6); g.wraithTail.rotateX(Math.PI);   // apex down
  g.wraithCore = new THREE.SphereGeometry(0.32, 12, 10);
  g.bolt = new THREE.SphereGeometry(BOLT_RADIUS, 8, 6);
  g.engine = new THREE.SphereGeometry(0.22, 10, 8);        // additive exhaust glow (scaled per instance)

  // ---- HDR trim geometry: the static glow strips/rings of each type are baked into ONE merged
  // geometry per type (one extra draw call per enemy), transformed into the enemy's local space.
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
  // `s` = uniform scale; `sy`/`sz` override for non-uniform parts (applyMatrix4 fixes normals up).
  const part = (geo, x, y, z, rx = 0, ry = 0, rz = 0, s = 1, sy = s, sz = s) => {
    _e.set(rx, ry, rz); _q.setFromEuler(_e); _p.set(x, y, z); _s.set(s, sy, sz);
    return geo.clone().applyMatrix4(_m.compose(_p, _q, _s));
  };
  // mergeGeometries rejects a mix of indexed (Box/Cone/Cylinder/Torus/Sphere) and non-indexed (polyhedra)
  // parts, so normalise to non-indexed whenever the set is mixed.
  const merge = (parts) => {
    const mixed = parts.some((p) => !p.index) && parts.some((p) => !!p.index);
    const norm = mixed ? parts.map((p) => (p.index ? p.toNonIndexed() : p)) : parts;
    let merged = null;
    try { merged = mergeGeometries(norm, false); } catch (e) { merged = null; }
    if (!merged) {
      if (norm !== parts) for (const p of norm) if (!parts.includes(p)) p.dispose();
      return parts[0];
    }
    for (const p of parts) p.dispose();
    if (norm !== parts) for (const p of norm) if (!parts.includes(p)) p.dispose();
    return merged;
  };
  const HALF = Math.PI / 2;

  // ---- merged body hulls: every static part of a type that shares the enemy's body material is baked
  // into one geometry so each enemy costs a handful of draw calls instead of 6–13.
  g.droneHull = merge([
    part(g.droneBody, 0, 0, 0),
    part(g.fin, -0.95, 0, -0.1, 0, 0, 0.35), part(g.fin, 0.95, 0, -0.1, 0, 0, -0.35),
  ]);
  // spikes: cone axis is +Y; rotations equivalent to setFromUnitVectors(UP, dir), placed at dir * 0.62
  g.seekerHull = merge([
    part(g.seekerBody, 0, 0, 0),
    part(g.spike, 0.62, 0, 0, 0, 0, -HALF), part(g.spike, -0.62, 0, 0, 0, 0, HALF),
    part(g.spike, 0, 0.62, 0), part(g.spike, 0, -0.62, 0, Math.PI),
    part(g.spike, 0, 0, 0.62, HALF), part(g.spike, 0, 0, -0.62, -HALF),
  ]);
  g.seekerShards = merge([0, 1, 2].map((i) => {
    const a = (i / 3) * Math.PI * 2;
    return part(g.shard, Math.cos(a) * 0.95, 0, Math.sin(a) * 0.95);
  }));
  g.sentinelHull = merge([
    part(g.sentinelCore, 0, 0, 0),
    part(g.pod, 1.5, 0.55, 0.7), part(g.pod, -1.5, 0.55, 0.7),
    part(g.pod, 1.5, -0.55, 0.7), part(g.pod, -1.5, -0.55, 0.7),
  ]);
  g.wraithLower = merge([
    part(g.wraithTail, 0, -1.0, 0),
    part(g.fin, -0.6, -0.2, 0, 0, 0, 0.6, 0.9, 1, 0.5), part(g.fin, 0.6, -0.2, 0, 0, 0, -0.6, 0.9, 1, 0.5),
  ]);
  const strip = new THREE.BoxGeometry(1.0, 0.08, 0.07);
  const tip = new THREE.SphereGeometry(0.09, 7, 6);
  const eyeRing = new THREE.TorusGeometry(0.32, 0.035, 6, 24);
  const podTip = new THREE.TorusGeometry(0.2, 0.035, 6, 16);
  // drone: wing leading-edge strips (fins sit at x = ±0.95, rolled ±0.35; leading edge is +Z) + eye ring
  g.droneTrim = merge([
    part(strip, -0.95, 0, 0.19, 0, 0, 0.35), part(strip, 0.95, 0, 0.19, 0, 0, -0.35),
    part(eyeRing, 0, 0.12, 0.8),
  ]);
  // seeker: glowing spike tips (spikes reach 0.9 from centre)
  g.seekerTrim = merge([
    part(tip, 0.9, 0, 0), part(tip, -0.9, 0, 0), part(tip, 0, 0.9, 0),
    part(tip, 0, -0.9, 0), part(tip, 0, 0, 0.9), part(tip, 0, 0, -0.9),
  ]);
  // sentinel: equatorial belt, ring around the eye, pod muzzle rings
  g.sentinelTrim = merge([
    part(new THREE.TorusGeometry(1.62, 0.06, 6, 40), 0, 0, 0, HALF),
    part(new THREE.TorusGeometry(0.78, 0.06, 6, 32), 0, 0, 1.25),
    part(podTip, 1.5, 0.55, 1.17), part(podTip, -1.5, 0.55, 1.17),
    part(podTip, 1.5, -0.55, 1.17), part(podTip, -1.5, -0.55, 1.17),
  ]);
  // wraith: vertical seams hugging the front of the body/tail cones + waist ring at the join
  g.wraithTrim = merge([
    part(new THREE.BoxGeometry(0.07, 2.04, 0.07), 0, 0.6, 0.21, -0.207),
    part(new THREE.BoxGeometry(0.07, 1.27, 0.07), 0, -1.0, 0.21, 0.337),
    part(new THREE.TorusGeometry(0.46, 0.045, 6, 24), 0, -0.4, 0, HALF),
  ]);
  strip.dispose(); tip.dispose(); eyeRing.dispose(); podTip.dispose();

  // ---- V2 walkers + dropship: same asset-table pattern — one merged hull, one merged HDR trim,
  // one shared leg geometry per walker type (legs are separate meshes so they can swing).
  const _tmpGeos = [];
  const boxPart = (w, h, d, x, y, z, rx = 0, ry = 0, rz = 0) => {
    const b = new THREE.BoxGeometry(w, h, d);
    _tmpGeos.push(b);
    return part(b, x, y, z, rx, ry, rz);
  };
  const gunRing = new THREE.TorusGeometry(0.07, 0.022, 6, 12);
  const heavyRing = new THREE.TorusGeometry(0.12, 0.03, 6, 14);
  const podGeo = new THREE.CylinderGeometry(0.42, 0.55, 1.1, 10);
  const podDisc = new THREE.CylinderGeometry(0.48, 0.34, 0.16, 10);
  _tmpGeos.push(gunRing, heavyRing, podGeo, podDisc);

  // grunt: stubby bipedal mech, boxy torso + arm gun + jet backpack (feet ≈ 0.88 below origin)
  g.gruntHull = merge([
    boxPart(0.72, 0.6, 0.5, 0, 0.12, 0),                 // torso
    boxPart(0.34, 0.26, 0.34, 0, 0.55, 0.02),            // head
    boxPart(0.5, 0.24, 0.38, 0, -0.26, 0),               // pelvis
    boxPart(0.24, 0.24, 0.26, 0.45, 0.3, 0),             // gun shoulder
    boxPart(0.17, 0.2, 0.6, 0.48, 0.1, 0.24),            // arm-gun housing
    part(g.barrel, 0.48, 0.1, 0.62, 0, 0, 0, 0.75, 0.75, 0.4),   // barrel (tip ≈ z 0.88)
    boxPart(0.15, 0.42, 0.18, -0.45, 0.12, 0),           // off arm
    boxPart(0.44, 0.42, 0.2, 0, 0.18, -0.33),            // jet backpack
    boxPart(0.12, 0.3, 0.12, 0.13, -0.08, -0.36),        // thruster nozzles
    boxPart(0.12, 0.3, 0.12, -0.13, -0.08, -0.36),
  ]);
  g.gruntLeg = merge([                                   // hip at origin, extends down (both legs share it)
    boxPart(0.18, 0.3, 0.24, 0, -0.13, 0),               // thigh
    boxPart(0.14, 0.28, 0.18, 0, -0.36, 0.02),           // shin
    boxPart(0.2, 0.09, 0.34, 0, -0.5, 0.06),             // foot
  ]);
  g.gruntTrim = merge([
    boxPart(0.26, 0.06, 0.05, 0, 0.56, 0.2),             // visor
    boxPart(0.4, 0.05, 0.04, 0, 0.24, 0.26),             // chest strip
    boxPart(0.14, 0.04, 0.14, 0.13, -0.24, -0.36),       // thruster tips
    boxPart(0.14, 0.04, 0.14, -0.13, -0.24, -0.36),
    part(gunRing, 0.48, 0.1, 0.87),                      // muzzle ring
  ]);
  // brute: bigger silhouette — wide torso, pauldrons, heavy gun (feet ≈ 1.22 below origin)
  g.bruteHull = merge([
    boxPart(1.1, 0.85, 0.72, 0, 0.16, 0),                // torso
    boxPart(0.42, 0.4, 0.55, 0.73, 0.44, 0),             // pauldrons
    boxPart(0.42, 0.4, 0.55, -0.73, 0.44, 0),
    boxPart(0.42, 0.26, 0.42, 0, 0.7, 0.12),             // head
    boxPart(0.8, 0.32, 0.55, 0, -0.42, 0),               // pelvis
    boxPart(0.3, 0.32, 0.95, 0.73, 0.02, 0.3),           // heavy gun housing
    part(g.barrel, 0.73, 0.02, 0.95, 0, 0, 0, 1.3, 1.3, 0.5),    // barrel (tip ≈ z 1.28)
    boxPart(0.26, 0.62, 0.32, -0.73, 0, 0.02),           // off arm
    boxPart(0.72, 0.55, 0.26, 0, 0.25, -0.5),            // jet backpack
    boxPart(0.16, 0.34, 0.16, 0.22, -0.12, -0.52),       // thruster nozzles
    boxPart(0.16, 0.34, 0.16, -0.22, -0.12, -0.52),
  ]);
  g.bruteLeg = merge([
    boxPart(0.28, 0.36, 0.34, 0, -0.16, 0),
    boxPart(0.22, 0.34, 0.26, 0, -0.46, 0.03),
    boxPart(0.3, 0.12, 0.48, 0, -0.64, 0.08),
  ]);
  g.bruteTrim = merge([
    boxPart(0.32, 0.06, 0.05, 0, 0.71, 0.34),            // visor
    boxPart(0.6, 0.06, 0.05, 0, 0.34, 0.38),             // chest strip
    boxPart(0.18, 0.04, 0.18, 0.22, -0.31, -0.52),       // thruster tips
    boxPart(0.18, 0.04, 0.18, -0.22, -0.31, -0.52),
    part(heavyRing, 0.73, 0.02, 1.28),                   // muzzle ring
  ]);
  // dropship (~7–8 m angular hull, +Z forward, belly at local y ≈ 0.2)
  g.shipHull = merge([
    boxPart(2.6, 1.5, 6.2, 0, 0.95, -0.4),               // fuselage
    boxPart(1.7, 1.0, 1.8, 0, 0.85, 3.1),                // nose
    boxPart(1.0, 0.6, 1.0, 0, 0.72, 4.2),                // nose tip
    boxPart(0.26, 1.1, 1.5, 0, 2.0, -2.6),               // tail fin
    boxPart(2.1, 0.5, 3.4, 2.25, 1.1, -0.5),             // sponsons
    boxPart(2.1, 0.5, 3.4, -2.25, 1.1, -0.5),
    part(podGeo, 2.9, 0.7, 0.9), part(podGeo, -2.9, 0.7, 0.9),    // engine pods
    part(podGeo, 2.9, 0.7, -1.9), part(podGeo, -2.9, 0.7, -1.9),
  ]);
  g.shipGlow = merge([                                   // HDR: pod exhausts + belly hatch glow
    part(podDisc, 2.9, 0.28, 0.9), part(podDisc, -2.9, 0.28, 0.9),
    part(podDisc, 2.9, 0.28, -1.9), part(podDisc, -2.9, 0.28, -1.9),
    boxPart(1.3, 0.08, 2.2, 0, 0.16, 0.3),
  ]);
  g.shipLights = merge([                                 // blinking landing lights
    boxPart(0.14, 0.14, 0.14, 3.32, 1.1, -0.5), boxPart(0.14, 0.14, 0.14, -3.32, 1.1, -0.5),
    boxPart(0.14, 0.14, 0.14, 0, 2.58, -2.6), boxPart(0.14, 0.14, 0.14, 0, 1.0, 4.72),
  ]);
  for (const t of _tmpGeos) t.dispose();

  const bodyMat = {}, coreMat = {}, trimMat = {}, engineMat = {};
  const steel = new THREE.Color(0x202838);
  for (const type in DEFS) {
    const accent = DEFS[type].color;
    // body: mid-dark tint of the type colour + self-lit emissive so the silhouette reads against deep space
    const tint = new THREE.Color(accent).multiplyScalar(0.35).lerp(steel, 0.5);
    bodyMat[type] = new THREE.MeshStandardMaterial({
      color: tint, metalness: 0.7, roughness: 0.4, emissive: accent, emissiveIntensity: BODY_EMISSIVE,
    });
    coreMat[type] = new THREE.MeshBasicMaterial({ color: new THREE.Color(accent).multiplyScalar(3), toneMapped: false });
    // trims: shared per type (pulsed once per frame by the system), HDR so they bloom
    trimMat[type] = new THREE.MeshBasicMaterial({ color: new THREE.Color(accent).multiplyScalar(TRIM_HDR), toneMapped: false });
    engineMat[type] = new THREE.MeshBasicMaterial({
      color: new THREE.Color(accent).multiplyScalar(2.2), toneMapped: false,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
    });
  }
  const ringMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(DEFS.sentinel.color).multiplyScalar(TRIM_HDR), toneMapped: false });
  // dropship materials (shared by every ship — ships never flash, so no per-instance clones)
  const shipHullMat = new THREE.MeshStandardMaterial({
    color: 0x1c2433, metalness: 0.85, roughness: 0.42, emissive: 0x16213a, emissiveIntensity: 0.5,
  });
  const shipGlowMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0x00f0ff).multiplyScalar(2.6), toneMapped: false,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
  });
  const shipLightMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0xff3355).multiplyScalar(4), toneMapped: false });
  return { g, bodyMat, coreMat, trimMat, engineMat, ringMat, shipHullMat, shipGlowMat, shipLightMat };
}

// ---------------------------------------------------------------- base enemy
class Enemy {
  constructor(sys, type) {
    const def = DEFS[type];
    this.sys = sys;
    this.ctx = sys.ctx;
    this.def = def;
    this.id = 0;
    this.type = type;
    this.radius = def.radius;
    this.maxHealth = def.hp;
    this.health = def.hp;
    this.scoreValue = def.score;
    this.alive = false;
    this.spawned = false;
    this.warping = false;
    this.warpT = 0;
    this.flashT = 0;
    this.fireTimer = 1;
    this.maxSpeed = def.speed;
    this.color = new THREE.Color(def.color);          // plain accent (for particles/events)
    this.mesh = new THREE.Group();
    this.position = this.mesh.position;               // contract: position === mesh.position
    this.velocity = new THREE.Vector3();
    this.accel = new THREE.Vector3();                 // last frame's steering accel (for banking)
    this.facing = new THREE.Vector3(0, 0, 1);
    this.toPlayer = new THREE.Vector3(0, 0, 1);       // unit vector enemy → player eye
    this.dist = 0;                                    // distance to player eye
    this.roll = 0;
    this.bodyMat = sys.assets.bodyMat[type].clone();
    this.coreMat = sys.assets.coreMat[type].clone();
    this.baseEmissive = BODY_EMISSIVE;                // unflash() restores exactly the resting value
    this.engine = null;                               // optional exhaust glow mesh (flying types)
    this.build(sys.assets);
    this.mesh.visible = false;
    this.ctx.scene.add(this.mesh);
  }

  // ---- subclass hooks
  build() {}
  onSpawn() {}
  think() {}
  animate() {}

  /** `drop = true` skips the warp-in (dropship deliveries just step out of the hatch, full scale). */
  spawn(pos, drop = false) {
    this.id = ++this.sys.nextId;
    this.health = this.maxHealth;
    this.alive = true; this.spawned = true; this.warping = !drop;
    this.hasLOS = true; this.losTimer = Math.random() * 0.2; this.noLosT = 0;
    this.warpT = 0; this.flashT = 0;
    this.position.copy(pos);
    this.velocity.set(0, 0, 0);
    this.accel.set(0, 0, 0);
    this.roll = 0;
    this.maxSpeed = this.def.speed;
    this.mesh.quaternion.identity();
    this.mesh.scale.setScalar(drop ? 1 : 0.001);
    this.mesh.visible = true;
    this.unflash();
    const pl = this.ctx.player;
    if (pl) {
      this.facing.subVectors(pl.position, pos);
      const l = this.facing.length();
      if (l > 1e-4) this.facing.divideScalar(l); else this.facing.set(0, 0, 1);
    }
    this.fireTimer = 1.2 + Math.random() * 1.2;
    this.onSpawn();
    if (!drop) {
      // pass the persistent position vector (not the caller's scratch) to fx/audio
      this.ctx.particles?.warp?.(this.position, this.color);
      this.ctx.audio?.play?.('warpIn', { pos: this.position });
    }
  }

  update(dt) {
    if (!this.alive) return;
    const pl = this.ctx.player;
    this.toPlayer.subVectors(pl.position, this.position);
    this.dist = this.toPlayer.length();
    if (this.dist > 1e-4) this.toPlayer.divideScalar(this.dist); else this.toPlayer.set(0, 0, 1);

    // Line of sight to the player, sampled a few times a second (cheap AABB raycast). Enemies that lose
    // sight re-route instead of orbiting behind cover, and hold fire instead of shooting into walls.
    this.losTimer -= dt;
    if (this.losTimer <= 0) {
      this.losTimer = 0.15 + Math.random() * 0.1;
      const world = this.ctx.world;
      this.hasLOS = !(world?.raycast && world.raycast(this.position, this.toPlayer, this.dist));
    }
    this.noLosT = this.hasLOS ? 0 : this.noLosT + dt;

    if (this.warping) {
      this.warpT += dt;
      const t = Math.min(1, this.warpT / WARP_TIME);
      this.mesh.scale.setScalar(Math.max(0.001, easeOutBack(t)));
      if (t >= 1) { this.warping = false; this.mesh.scale.setScalar(1); }
    }
    if (this.flashT > 0) {
      this.flashT -= dt;
      if (this.flashT <= 0) this.unflash();
    }
    this.think(dt);
    this.animate(dt);
  }

  /** True when this enemy may shoot: materialised, player alive, within range. */
  canFire(range) {
    const pl = this.ctx.player;
    return !this.warping && this.hasLOS && pl && pl.alive !== false && this.dist < range;
  }

  // ---- damage / death
  takeDamage(amount, point = null, dir = null) {
    if (!this.alive || this.warping || !(amount > 0)) return;
    this.health -= amount;
    this.flashT = FLASH_TIME;
    this.bodyMat.emissive.setRGB(1, 1, 1);
    this.bodyMat.emissiveIntensity = 3;
    if (dir && this.def.speed > 0) {
      const l = dir.length();
      // tiny knockback (brutes resist via def.knock)
      if (l > 1e-4) this.velocity.addScaledVector(dir, Math.min(amount, 40) * 0.12 * (this.def.knock ?? 1) / l);
    }
    const killed = this.health <= 0;
    this.ctx.events.emit('enemyDamaged', { enemy: this, amount, point, killed });
    if (killed) this.die(dir);
  }

  die() {
    if (!this.alive) return;
    this.alive = false;
    this.sys.finishDeath(this, true);
  }

  unflash() {
    this.bodyMat.emissive.set(this.def.color);
    this.bodyMat.emissiveIntensity = this.baseEmissive;
  }

  /** Add the additive engine-glow sphere at local `(x, y, z)` (rear of the craft). `base` = resting scale. */
  addEngine({ g, engineMat }, x, y, z, base) {
    this.engine = new THREE.Mesh(g.engine, engineMat[this.type]);
    this.engine.position.set(x, y, z);
    this.engineBase = base;
    this.engine.scale.setScalar(base);
    this.mesh.add(this.engine);
  }

  /** Visual only: engine glow swells and stretches with speed, with a fast flicker. */
  animateEngine() {
    const e = this.engine;
    if (!e) return;
    const k = this.def.speed > 0 ? clamp(this.velocity.length() / this.def.speed, 0, 1.2) : 0;
    const s = this.engineBase * (0.45 + 0.85 * k + Math.sin(this.sys.time * 23 + this.id * 1.3) * 0.06);
    e.scale.set(s, s, s * (1 + k * 0.8));
  }

  // ---- shared steering for flying types.
  // `desired` is the wanted velocity (m/s); `faceDir` a unit vector to face, or null to face velocity.
  moveFlying(dt, desired, faceDir) {
    const world = this.ctx.world;
    const pos = this.position, vel = this.velocity;

    // 1. steer toward the desired velocity
    _acc.subVectors(desired, vel).multiplyScalar(this.def.accel);

    // 2. collider repulsion (probe = body radius + 1.5 m margin); hard-resolve real penetration
    if (world?.pushOut) {
      world.pushOut(pos, this.radius + 1.5, _push);
      const pl = _push.length();
      if (pl > 1e-5) {
        _acc.addScaledVector(_push, 6);
        if (pl > 1.5) {
          pos.addScaledVector(_push, (pl - 1.5) / pl);
          const into = vel.dot(_push) / pl;
          if (into < 0) vel.addScaledVector(_push, -into / pl);
        }
      }
    }

    // 3. look-ahead raycast along the velocity; push off the surface normal
    const speed = vel.length();
    if (speed > 2 && world?.raycast) {
      _dir.copy(vel).divideScalar(speed);
      const look = 6 + this.radius;
      const hit = world.raycast(pos, _dir, look);
      if (hit && hit.normal) _acc.addScaledVector(hit.normal, 14 + 40 * (1 - clamp(hit.distance / look, 0, 1)));
    }

    // 4. separation from other live enemies
    const list = this.sys.list;
    for (let i = 0, n = list.length; i < n; i++) {
      const o = list[i];
      if (o === this || !o.alive || !o.spawned) continue;
      _diff.subVectors(pos, o.position);
      const d2 = _diff.lengthSq();
      if (d2 > SEPARATION * SEPARATION || d2 < 1e-6) continue;
      const d = Math.sqrt(d2);
      _acc.addScaledVector(_diff, 14 * (1 - d / SEPARATION) / d);
    }

    // 5. soft arena bounds + floor
    if (world?.bounds) {
      world.bounds.clampPoint(pos, _clampP);
      _clampP.sub(pos);
      if (_clampP.lengthSq() > 1e-6) _acc.addScaledVector(_clampP, 4);
    }
    if (pos.y < FLOOR_Y + 1) _acc.y += (FLOOR_Y + 1 - pos.y) * 25;

    // 6. integrate with a per-type speed cap
    vel.addScaledVector(_acc, dt);
    const sp = vel.length();
    if (sp > this.maxSpeed && sp > 0) vel.multiplyScalar(this.maxSpeed / sp);
    pos.addScaledVector(vel, dt);
    if (pos.y < FLOOR_Y) { pos.y = FLOOR_Y; if (vel.y < 0) vel.y = 0; }
    this.accel.copy(_acc);
    this.orient(dt, faceDir);
  }

  /** Face `faceDir` (or the velocity) with damped yaw/pitch and bank by lateral acceleration. */
  orient(dt, faceDir) {
    let f = faceDir;
    if (!f || f.lengthSq() < 1e-6) {
      const sp = this.velocity.length();
      if (sp > 0.5) { _dir.copy(this.velocity).divideScalar(sp); f = _dir; } else f = null;
    }
    if (f) {
      this.facing.lerp(f, 1 - Math.exp(-8 * dt));
      const l = this.facing.length();
      if (l > 1e-5) this.facing.divideScalar(l); else this.facing.set(0, 0, 1);
    }
    const fx = this.facing.x, fz = this.facing.z;
    const hl = Math.hypot(fx, fz);
    // lateral accel = accel · right, right = (fz, 0, -fx) / |horizontal facing|
    const lateral = hl > 1e-4 ? (this.accel.x * fz - this.accel.z * fx) / hl : 0;
    this.roll = damp(this.roll, clamp(-lateral * 0.05, -0.6, 0.6), 6, dt);
    const pitch = -Math.asin(clamp(this.facing.y, -1, 1));
    const yaw = Math.atan2(fx, fz);
    _euler.set(pitch, yaw, this.roll);
    this.mesh.quaternion.setFromEuler(_euler);
  }

  /** Orbit-style desired velocity around the player (shared by drone / sentinel / wraith). */
  orbitDesired(out, orbitR, band, tangentW, heightOff, speed) {
    const pp = this.ctx.player.position;
    let radial;
    if (this.dist > orbitR + band) radial = 1;
    else if (this.dist < orbitR - band) radial = -1;
    else radial = (this.dist - orbitR) / band * 0.4;
    if (this.noLosT > 0.6) {
      // Occluded for a while: close in, strafe harder and climb to come around the obstacle.
      radial = Math.max(radial, 0.9);
      tangentW *= 1.7;
      heightOff += 6;
    }
    out.copy(this.toPlayer).multiplyScalar(radial);
    // tangent = UP × toPlayer (horizontal strafing)
    out.x += this.toPlayer.z * this.orbitDir * tangentW;
    out.z += -this.toPlayer.x * this.orbitDir * tangentW;
    out.y += clamp((pp.y + heightOff - this.position.y) * 0.15, -1, 1) + Math.sin(this.sys.time * 1.7 + this.id) * 0.25;
    const l = out.length();
    if (l > 1e-4) out.multiplyScalar(speed / l); else out.set(0, 0, 0);
    return out;
  }

  /** Fire one bolt from `muzzleObj`'s world position at the (led) player. */
  shoot(muzzleObj, speed, damage, inaccuracy, heavy) {
    muzzleObj.getWorldPosition(_muzzle);
    this.sys.aim(_muzzle, speed, inaccuracy, _fdir);
    this.sys.fireBolt(_muzzle, _fdir, speed, damage, this.color, heavy);
  }
}

// ---------------------------------------------------------------- drone: fast orbiting strafer
class Drone extends Enemy {
  build(assets) {
    const { g, trimMat } = assets;
    const body = new THREE.Mesh(g.droneHull, this.bodyMat);      // body + both fins (merged)
    body.castShadow = true;
    this.eye = new THREE.Mesh(g.eye, this.coreMat);
    this.eye.position.set(0, 0.12, 0.8);
    const trim = new THREE.Mesh(g.droneTrim, trimMat.drone);     // wing leading edges + eye ring
    this.mesh.add(body, this.eye, trim);
    this.addEngine(assets, 0, 0, -1.2, 1.2);
  }
  onSpawn() {
    this.orbitDir = Math.random() < 0.5 ? 1 : -1;
    this.orbitR = 12 + Math.random() * 10;
    this.heightOff = 2 + Math.random() * 6;
    this.strafeTimer = 2 + Math.random() * 2;
  }
  think(dt) {
    this.strafeTimer -= dt;
    if (this.strafeTimer <= 0) {
      this.strafeTimer = 2 + Math.random() * 2.5;
      this.orbitDir = -this.orbitDir;
      this.orbitR = 12 + Math.random() * 10;
      this.heightOff = 2 + Math.random() * 6;
    }
    this.orbitDesired(_steer, this.orbitR, 2, 1, this.heightOff, this.def.speed);
    this.moveFlying(dt, _steer, this.toPlayer);

    this.fireTimer -= dt;
    if (this.fireTimer <= 0 && this.canFire(60)) {
      this.fireTimer = (1.1 + (Math.random() - 0.5) * 0.3) / this.sys.fireMul;
      this.shoot(this.eye, 40, 7, 0.8, false);
    }
  }
  animate() {
    this.coreMat.color.set(this.def.color).multiplyScalar(2.5 + Math.sin(this.sys.time * 6 + this.id) * 0.8);
    this.animateEngine();
  }
}

// ---------------------------------------------------------------- seeker: kamikaze
class Seeker extends Enemy {
  build(assets) {
    const { g, trimMat } = assets;
    const body = new THREE.Mesh(g.seekerHull, this.bodyMat);     // body + six spikes (merged)
    body.castShadow = true;
    this.mesh.add(body, new THREE.Mesh(g.seekerTrim, trimMat.seeker));   // glowing spike tips
    this.addEngine(assets, 0, 0, -1.0, 0.9);
    this.core = new THREE.Mesh(g.seekerCore, this.coreMat);
    this.shardPivot = new THREE.Group();
    this.shardPivot.rotation.x = 0.5;
    this.shardPivot.add(new THREE.Mesh(g.seekerShards, this.coreMat));   // three orbiting shards (merged)
    this.mesh.add(this.core, this.shardPivot);
  }
  onSpawn() {
    this.maxSpeed = 9;            // ramps up to def.speed
    this.beepTimer = 0.4;
  }
  think(dt) {
    const pl = this.ctx.player;
    this.maxSpeed = Math.min(this.def.speed, this.maxSpeed + 6 * dt);
    _steer.copy(this.toPlayer).multiplyScalar(this.maxSpeed);
    this.moveFlying(dt, _steer, null);

    // beep faster as it closes in
    this.beepTimer -= dt;
    if (this.beepTimer <= 0) {
      const near = 1 - clamp(this.dist / 40, 0, 1);
      this.beepTimer = clamp(this.dist * 0.035, 0.1, 1.1);
      this.ctx.audio?.play?.('seekerBeep', { pos: this.position, pitch: 1 + near * 0.8, volume: 0.6 });
    }
    // contact detonation
    if (!this.warping && pl.alive !== false) {
      const d = Math.min(this.dist, this.position.distanceTo(pl.feet));
      if (d < this.radius + 0.9) this.detonate();
    }
  }
  animate(dt) {
    const near = 1 - clamp(this.dist / 40, 0, 1);
    const pulse = 0.5 + 0.5 * Math.sin(this.sys.time * (6 + near * 14) + this.id);
    this.coreMat.color.set(this.def.color).multiplyScalar(1.5 + pulse * 3);
    this.shardPivot.rotation.y += dt * 4;
    this.animateEngine();
  }
  /** Splash to player + other enemies. `alive` is already false here, so chain reactions terminate. */
  blast(full) {
    const pos = this.position, pl = this.ctx.player;
    const r = full ? 4 : 3;
    if (pl && pl.alive !== false) {
      const d = Math.min(pos.distanceTo(pl.position), pos.distanceTo(pl.feet));
      if (d < r) pl.takeDamage((full ? 25 : 12) * (1 - 0.5 * d / r), pos);
    }
    this.sys.damageRadius(pos, r, full ? 28 : 16, this);
    this.ctx.particles?.ring?.(pos, this.color, r, 0.35);
  }
  detonate() {
    if (!this.alive) return;
    this.alive = false;
    this.blast(true);
    this.sys.finishDeath(this, false, 1.4);     // kamikaze hit: no score, no drops
  }
  die() {
    if (!this.alive) return;
    this.alive = false;
    this.blast(false);
    this.sys.finishDeath(this, true);
  }
}

// ---------------------------------------------------------------- sentinel: heavy plasma platform
class Sentinel extends Enemy {
  build(assets) {
    const { g, ringMat, trimMat } = assets;
    const core = new THREE.Mesh(g.sentinelHull, this.bodyMat);   // core + four pods (merged)
    core.castShadow = true;
    this.eye = new THREE.Mesh(g.sentinelEye, this.coreMat);
    this.eye.position.set(0, 0, 1.3);
    this.ringA = new THREE.Mesh(g.ringA, ringMat);                 // HDR rings (rotate in animate)
    this.ringB = new THREE.Mesh(g.ringB, ringMat);
    this.ringB.rotation.x = Math.PI / 2;
    const trim = new THREE.Mesh(g.sentinelTrim, trimMat.sentinel); // bright belt + eye ring + pod muzzles
    this.mesh.add(core, this.eye, this.ringA, this.ringB, trim);
    this.addEngine(assets, 0, 0, -1.95, 2.4);
    this.muzzles = [];
    const podPos = [[1.5, 0.55], [-1.5, 0.55], [1.5, -0.55], [-1.5, -0.55]];
    for (const [x, y] of podPos) {
      const muzzle = new THREE.Object3D();                // pod tip: pod at z 0.7 + 0.5
      muzzle.position.set(x, y, 1.2);
      this.mesh.add(muzzle);
      this.muzzles.push(muzzle);
    }
  }
  onSpawn() {
    this.orbitDir = Math.random() < 0.5 ? 1 : -1;
    this.hoverOff = 6 + Math.random() * 6;
    this.volleyLeft = 0; this.volleyTimer = 0; this.podIndex = 0;
    this.fireTimer = 2.5 + Math.random();
  }
  think(dt) {
    this.orbitDesired(_steer, 30, 5, 0.5, this.hoverOff, this.def.speed);
    this.moveFlying(dt, _steer, this.toPlayer);

    this.fireTimer -= dt;
    if (this.fireTimer <= 0 && this.volleyLeft === 0 && this.canFire(75)) {
      this.volleyLeft = 3; this.volleyTimer = 0;
      this.fireTimer = (2.6 + Math.random() * 0.6) / this.sys.fireMul;
    }
    if (this.volleyLeft > 0) {
      this.volleyTimer -= dt;
      if (this.volleyTimer <= 0 && !this.warping) {
        this.volleyTimer = 0.14; this.volleyLeft--;
        const m = this.muzzles[this.podIndex++ & 3];
        this.shoot(m, 38, 12, 0.6, true);
        this.ctx.particles?.flash?.(_muzzle, this.color, 4, 0.1, 12);
      }
    }
  }
  animate(dt) {
    this.ringA.rotation.x += dt * 0.8; this.ringA.rotation.y += dt * 0.35;
    this.ringB.rotation.z += dt * 1.1; this.ringB.rotation.x -= dt * 0.5;
    this.coreMat.color.set(this.def.color).multiplyScalar(2.5 + Math.sin(this.sys.time * 3 + this.id) * 0.7);
    this.animateEngine();
  }
}

// ---------------------------------------------------------------- wraith: blinking harasser
class Wraith extends Enemy {
  build(assets) {
    const { g, trimMat } = assets;
    const body = new THREE.Mesh(g.wraithBody, this.bodyMat);
    body.position.y = 0.6; body.castShadow = true;
    const lower = new THREE.Mesh(g.wraithLower, this.bodyMat);   // tail + both fins (merged; body stays separate: it spins)
    this.core = new THREE.Mesh(g.wraithCore, this.coreMat);
    this.core.position.set(0, 0.1, 0.2);
    this.spinner = body;
    const trim = new THREE.Mesh(g.wraithTrim, trimMat.wraith);     // vertical seam + waist ring
    this.mesh.add(body, lower, this.core, trim);
    this.addEngine(assets, 0, -0.5, -0.45, 1.0);
  }
  onSpawn() {
    this.orbitDir = Math.random() < 0.5 ? 1 : -1;
    this.orbitR = 14 + Math.random() * 10;
    this.heightOff = 1 + Math.random() * 5;
    this.blinkTimer = 2 + Math.random() * 1.5;
    this.blinkPhase = Math.random() * 10;
  }
  think(dt) {
    this.orbitDesired(_steer, this.orbitR, 3, 0.7, this.heightOff, this.def.speed);
    this.moveFlying(dt, _steer, this.toPlayer);

    this.blinkTimer -= dt;
    if (this.blinkTimer <= 0 && !this.warping) {
      this.blinkTimer = 2.6 + Math.random() * 0.9;
      this.blink();
    }
    this.fireTimer -= dt;
    if (this.fireTimer <= 0 && this.canFire(55)) {
      this.fireTimer = (0.5 + Math.random() * 0.15) / this.sys.fireMul;
      this.shoot(this.core, 55, 7, 0.9, false);
    }
  }
  animate(dt) {
    this.spinner.rotation.y += dt * 1.5;
    const on = Math.sin(this.sys.time * 9 + this.blinkPhase) > 0.55;   // hard blink
    this.coreMat.color.set(this.def.color).multiplyScalar(on ? 4.5 : 0.8);
    this.animateEngine();
  }
  /** Teleport 8–14 m to a free spot around the player, with particle effects at both ends. */
  blink() {
    const ctx = this.ctx, world = ctx.world, pl = ctx.player, particles = ctx.particles;
    for (let i = 0; i < 8; i++) {
      const side = Math.random() < 0.5 ? 1 : -1;
      _bdir.set(this.toPlayer.z * side + (Math.random() - 0.5) * 1.2, (Math.random() - 0.3) * 0.8,
        -this.toPlayer.x * side + (Math.random() - 0.5) * 1.2);
      const l = _bdir.length();
      if (l < 1e-4) continue;
      _bdir.divideScalar(l);
      _cand.copy(this.position).addScaledVector(_bdir, 8 + Math.random() * 6);
      if (_cand.y < FLOOR_Y + 1) continue;
      if (world?.bounds && !world.bounds.containsPoint(_cand)) continue;
      if (world?.pointInSolid?.(_cand)) continue;
      if (world?.pushOut) { world.pushOut(_cand, this.radius + 0.5, _push); if (_push.lengthSq() > 1e-4) continue; }
      if (_cand.distanceTo(pl.position) < 5) continue;

      particles?.emit?.({ pos: this.position, count: 24, spread: 1, speed: 5, life: 0.5, size: 0.35, color: this.color, drag: 2 });
      particles?.ring?.(this.position, this.color, 2.5, 0.3);
      this.position.copy(_cand);
      this.velocity.multiplyScalar(0.2);
      particles?.emit?.({ pos: this.position, count: 24, spread: 1, speed: 5, life: 0.5, size: 0.35, color: this.color, drag: 2 });
      particles?.flash?.(this.position, this.color, 5, 0.12, 18);
      ctx.audio?.play?.('warpIn', { pos: this.position, volume: 0.4, pitch: 1.6 });
      return;
    }
  }
}

// ---------------------------------------------------------------- walkers: ground troops (V2)
// Ground physics: gravity + downward snap, edge probes, pushOut + separation, jetpack hops that
// route via world.hopNodes.  `position` is the torso centre; feet sit `footOffset` below it.
class Walker extends Enemy {
  constructor(sys, type) {
    super(sys, type);
    this.hopTarget = new THREE.Vector3();
    this.navAnchor = new THREE.Vector3();
    this.escapeDir = new THREE.Vector3();
  }

  onSpawn() {
    this.hopping = false;
    this.hopCd = 1 + Math.random() * 2;
    this.rescueUsed = false;      // V4 §4b: one jetpack self-rescue per airborne episode
    this.stuckT = 0;
    this.grounded = false;
    this.airT = 0;
    this.walkPhase = Math.random() * Math.PI * 2;
    this.yawA = Math.atan2(this.facing.x, this.facing.z);
    this.burstLeft = 0; this.burstTimer = 0;
    this.strafeSide = Math.random() < 0.5 ? 1 : -1;
    this.navT = 0; this.escapeT = 0;
    this.navAnchor.copy(this.position);
    this.fireTimer = 1 + Math.random();
    this.legL.rotation.x = 0; this.legR.rotation.x = 0;
    this.hull.position.y = 0;
  }

  think(dt) {
    const world = this.ctx.world, pl = this.ctx.player, pos = this.position, vel = this.velocity;
    // fell off the station → silent removal (no fx/score/drops; still decrements the wave)
    if (pos.y - this.footOffset < (world?.killY ?? -30)) { this.alive = false; this.mesh.visible = false; return; }
    if (this.hopCd > 0) this.hopCd -= dt;

    // ---- ground: snap down ≤ SNAP_DIST while descending; otherwise gravity
    const wasGrounded = this.grounded;
    this.grounded = false;
    if (vel.y <= 0.01 && world?.raycast) {
      // sweep the ray over this frame's full fall distance (gravity is applied AFTER this ray and
      // integrated at the addScaledVector below) so fast falls can't tunnel through a platform slab
      const fall = (-vel.y + GRAVITY * dt) * dt;
      const hit = world.raycast(pos, DOWN, this.footOffset + Math.max(SNAP_DIST, fall));
      // the same ray also steps UP ≤ ~0.55 m (stair risers); deeper overlaps are left to pushOut.
      // normal.y > 0.5 rejects from-inside exit-face (bottom) hits and side-wall grazes so a walker
      // can never be snapped onto a collider's bottom face (normal is shared scratch — read it here)
      const stepUpMax = this.escapeT > 0 ? 0.12 : 0.58;   // no stair-climbing mid-detour (re-climbing is what trapped them)
      if (hit && hit.normal.y > 0.5 && hit.distance >= this.footOffset - stepUpMax) {
        pos.y = hit.point.y + this.footOffset;
        this.grounded = true;
      }
    }
    if (this.grounded) {
      if (!wasGrounded) this.land();
      if (vel.y < 0) vel.y = 0;
    } else {
      vel.y = Math.max(vel.y - GRAVITY * dt, -TERMINAL);
      this.airT += dt;
    }

    // horizontal bearing to the player's feet (height differences shouldn't skew ground steering)
    _dir.set(pl.feet.x - pos.x, 0, pl.feet.z - pos.z);
    const hd = _dir.length();
    if (hd > 1e-4) _dir.divideScalar(hd); else _dir.set(0, 0, 1);

    if (this.hopping) { this.updateHop(dt, world); return; }

    // ---- walking: converge on the player, respecting platform edges
    let moveDir = null, edge = false;
    if (this.grounded) {
      // Displacement-based stuck detection: grinding against a big obstacle (e.g. the spire) keeps
      // speed high while position stalls — when net movement dies, hop out or commit to a detour.
      this.navT += dt;
      if (this.escapeT > 0) this.escapeT -= dt;
      if (this.navT >= 2.5) {
        const moved = Math.hypot(pos.x - this.navAnchor.x, pos.z - this.navAnchor.z);
        if (moved < 2 && hd > 4 && this.escapeT <= 0 && !this.warping) this.startEscape(_dir, pl, hd);
        this.navAnchor.copy(pos);
        this.navT = 0;
        // startEscape may have launched a hop (tryHop sets hopping + the ballistic launch velocity):
        // bail to updateHop NOW (mirrors the hopping bail-out at the top of think) so this frame's
        // walk steering, speed cap, separation and V4 ledge guard never touch the launch velocity.
        if (this.hopping) { this.updateHop(dt, world); return; }
      }
      moveDir = _dir;
      edge = hd > 2 && this.edgeAhead(world, _dir);
      if (edge) {
        // no floor ahead — strafe along the rim instead of walking off
        _cand.set(_dir.z * this.strafeSide, 0, -_dir.x * this.strafeSide);
        if (this.edgeAhead(world, _cand)) {
          this.strafeSide = -this.strafeSide;
          _cand.negate();
          if (this.edgeAhead(world, _cand)) moveDir = null; else moveDir = _cand;
        } else moveDir = _cand;
      }
      if (hd < 2.2) moveDir = null;                      // close enough — stand and shoot
      if (this.escapeT > 0) {
        // Committed detour walk: override the seek direction; respect rims (flip once, else abort).
        if (!this.edgeAhead(world, this.escapeDir)) moveDir = this.escapeDir;
        else {
          this.escapeDir.negate();
          if (!this.edgeAhead(world, this.escapeDir)) moveDir = this.escapeDir;
          else this.escapeT = 0;
        }
      }
      _steer.set(0, 0, 0);
      if (moveDir) _steer.set(moveDir.x * this.def.speed, 0, moveDir.z * this.def.speed);

      _acc.set((_steer.x - vel.x) * this.def.accel, 0, (_steer.z - vel.z) * this.def.accel);
      // collider avoidance — probed at chest height with a radius that clears both the floor
      // underfoot and ≤0.55 m stair risers (the snap ray steps up those), so only real walls repel
      if (world?.pushOut) {
        _probe.set(pos.x, pos.y + 0.45, pos.z);
        world.pushOut(_probe, this.footOffset - 0.13, _push);
        const plen = _push.length();
        if (plen > 1e-5) {
          _acc.x += _push.x * 10; _acc.z += _push.z * 10;
          // tangential slide so walkers skirt walls (e.g. the spire) instead of grinding into them
          _acc.x += -_push.z * this.strafeSide * 6;
          _acc.z += _push.x * this.strafeSide * 6;
          if (plen > 0.5) {
            const k = (plen - 0.5) / plen;
            pos.x += _push.x * k; pos.z += _push.z * k;  // horizontal resolve only — snap owns Y
          }
        }
      }
      // tight separation: squads stay grouped without overlapping
      const listArr = this.sys.list;
      for (let i = 0, n = listArr.length; i < n; i++) {
        const o = listArr[i];
        if (o === this || !o.alive || !o.spawned) continue;
        _diff.set(pos.x - o.position.x, 0, pos.z - o.position.z);
        const d2 = _diff.lengthSq();
        if (d2 > WALK_SEP * WALK_SEP || d2 < 1e-6) continue;
        const d = Math.sqrt(d2);
        _acc.addScaledVector(_diff, 10 * (1 - d / WALK_SEP) / d);
      }
      vel.x += _acc.x * dt; vel.z += _acc.z * dt;
      const hs = Math.hypot(vel.x, vel.z);
      let cap = this.def.speed * 1.15;
      if (hs > cap) {                                    // decay hop momentum smoothly after landing
        cap = Math.max(cap, hs - 30 * dt);
        vel.x *= cap / hs; vel.z *= cap / hs;
      }
      // stuck when it wants to move but can't
      if (moveDir && hs < 0.7) this.stuckT += dt; else this.stuckT = 0;
      // V4 §4a ledge guard: moveDir already respects edges, but separation pushes, wall slides
      // and knockback still drift walkers sideways off rims — probe the floor below the point
      // ~0.7 m ahead ALONG THE VELOCITY (edgeAhead's ray pattern) and cancel the outward drift.
      // Stair risers ≤ 0.55 m still read as floor within footOffset + EDGE_DROP, and this path
      // never runs while hopping — both hop bail-outs above (top of think, and right after the
      // startEscape call) return before it — so hop launch velocities are never zeroed here.
      const gs = Math.hypot(vel.x, vel.z);
      if (gs > 1 && world?.raycast) {
        const gx = vel.x / gs, gz = vel.z / gs;
        _probe.set(pos.x + gx * 0.7, pos.y, pos.z + gz * 0.7);
        if (!world.raycast(_probe, DOWN, this.footOffset + EDGE_DROP)) {
          pos.x -= gx * 0.05; pos.z -= gz * 0.05;      // ~5 cm nudge back inward
          vel.x = 0; vel.z = 0;                        // probe dir == vel dir, so the whole horizontal velocity is the outward component
        }
      }
    } else {
      if (world?.pushOut) {
        // airborne (non-hopping) recovery: a torso that clips a corner or spawns overlapped is pushed
        // back out (as updateHop does) instead of tunneling into the collider
        world.pushOut(pos, this.radius, _push);
        const plen = _push.length();
        if (plen > 1e-5) {
          pos.addScaledVector(_push, 0.5);
          const into = vel.dot(_push) / plen;
          if (into < 0) vel.addScaledVector(_push, -into / plen * 0.8);
        }
      }
      // V4 §4b jetpack self-rescue: falling fast past the station with no floor anywhere below —
      // ONE attempt per airborne episode (flag reset on landing); if no node is reachable, they fall.
      if (!this.rescueUsed && vel.y < -4 && world?.raycast
          && !world.raycast(pos, DOWN, this.footOffset + 8)) {
        this.rescueUsed = true;
        this.rescueHop();
      }
    }
    pos.addScaledVector(vel, dt);

    // ---- jetpack hop triggers
    if (this.grounded && !this.warping && this.hopCd <= 0) {
      const playerAbove = pl.feet.y - (pos.y - this.footOffset) > 5;
      if (playerAbove || (edge && hd > 8) || this.stuckT > 2 || Math.random() < 0.02 * dt) this.tryHop(pl, hd);
    }

    this.orientWalker(dt);
    if (this.grounded && !this.hopping) this.updateFire(dt);   // never shoot mid-hop
  }

  /** True when there is no floor within EDGE_DROP below a point EDGE_PROBE ahead along `dir`. */
  edgeAhead(world, dir) {
    if (!world?.raycast) return false;
    _probe.set(this.position.x + dir.x * EDGE_PROBE, this.position.y, this.position.z + dir.z * EDGE_PROBE);
    return !world.raycast(_probe, DOWN, this.footOffset + EDGE_DROP);
  }

  /** Touch-down: dust puff (skipped for trivial steps). */
  land() {
    this.rescueUsed = false;      // V4 §4b: the self-rescue re-arms on every landing
    if (this.airT >= 0.15) {
      _jetP.set(this.position.x, this.position.y - this.footOffset + 0.1, this.position.z);
      this.ctx.particles?.emit?.({ pos: _jetP, count: 10, spread: 1, speed: 3.5, life: 0.35, size: 0.28, color: this.color, drag: 3 });
    }
    this.airT = 0;
  }

  /** Stuck against a big obstacle: prefer a clear jetpack hop; else commit to a tangential detour walk. */
  startEscape(dirToPlayer, pl, hd) {
    if (this.hopCd <= 0) this.tryHop(pl, hd);
    if (this.hopping) return;
    this.escapeT = 2.6 + Math.random() * 1.2;
    // Each walker keeps its spawn-assigned circling side, so successive detours make net progress
    // around convex obstacles instead of ping-ponging.
    this.escapeDir.set(dirToPlayer.z * this.strafeSide, 0, -dirToPlayer.x * this.strafeSide);
  }

  /** True when the ballistic arc from here to (tx,ty,tz) clips solid geometry (4 parabola samples). */
  hopBlocked(world, tx, ty, tz) {
    if (!world?.pointInSolid) return false;
    const dy = ty + this.footOffset - this.position.y;
    const vy = clamp((dy > 0 ? Math.sqrt(2 * GRAVITY * dy) : 0) + 1.5, HOP_VY_MIN, HOP_VY_MAX);
    const t = (vy + Math.sqrt(Math.max(0.5, vy * vy - 2 * GRAVITY * dy))) / GRAVITY;
    const dx = tx - this.position.x, dz = tz - this.position.z;
    const dist = Math.hypot(dx, dz);
    const hs = Math.min(dist / Math.max(t, 0.2), 14);
    const vx = dist > 1e-4 ? (dx / dist) * hs : 0;
    const vz = dist > 1e-4 ? (dz / dist) * hs : 0;
    for (let k = 1; k <= 4; k++) {
      const f = (t * k) / 5;
      _probe.set(
        this.position.x + vx * f,
        this.position.y + vy * f - 0.5 * GRAVITY * f * f,
        this.position.z + vz * f,
      );
      if (world.pointInSolid(_probe)) return true;
    }
    return false;
  }

  /** Ballistic jetpack hop: at the player when near (and visible), else via the best hop node. */
  tryHop(pl, hd) {
    const world = this.ctx.world;
    let tx = 0, ty = 0, tz = 0, ok = false;
    if (hd <= 28 && this.hasLOS) {     // no LOS → hopping straight at the player just hits the wall
      const dy = pl.feet.y + this.footOffset - this.position.y;
      if (dy <= HOP_APEX && !this.hopBlocked(world, pl.feet.x, pl.feet.y, pl.feet.z)) {
        tx = pl.feet.x; ty = pl.feet.y; tz = pl.feet.z; ok = true;
      }
    }
    if (!ok) {
      // hop node within range that most reduces distance-to-player (must actually improve on us)
      const nodes = this.sys.hopNodes;
      let bestScore = hd - 2;
      for (let i = 0, n = nodes.length; i < n; i++) {
        const nd = nodes[i];
        const reach = Math.hypot(nd.x - this.position.x, nd.z - this.position.z);
        if (reach > HOP_RANGE || reach < 3) continue;
        if (nd.y + this.footOffset - this.position.y > HOP_APEX) continue;   // beyond ballistic reach
        const toPl = Math.hypot(pl.feet.x - nd.x, pl.feet.z - nd.z);
        if (toPl >= bestScore) continue;
        if (this.hopBlocked(world, nd.x, nd.y, nd.z)) continue;   // arc would clip geometry
        bestScore = toPl; tx = nd.x; ty = nd.y; tz = nd.z; ok = true;
      }
    }
    if (!ok) { this.hopCd = 1.2; return; }
    // Single ballistic thrust burst (V3 §3): all the jetpack's impulse is spent HERE, at launch.
    // vy is hard-capped at HOP_VY_MAX = 17 (apex ≈ 5 m) and updateHop never re-thrusts, so a
    // walker's hop is always weaker than the player's sustained, fuel-fed jetpack.
    const dy = ty + this.footOffset - this.position.y;
    const vyMin = dy > 0 ? Math.sqrt(2 * GRAVITY * dy) : 0;
    if (vyMin > HOP_VY_MAX) { this.hopCd = 1.2; return; }
    const vy = clamp(vyMin + 1.5, HOP_VY_MIN, HOP_VY_MAX);
    const t = (vy + Math.sqrt(Math.max(0.5, vy * vy - 2 * GRAVITY * dy))) / GRAVITY;
    const dx = tx - this.position.x, dz = tz - this.position.z;
    const dist = Math.hypot(dx, dz);
    const hs = Math.min(dist / Math.max(t, 0.2), 14);
    if (dist > 1e-4) { this.velocity.x = dx / dist * hs; this.velocity.z = dz / dist * hs; }
    this.velocity.y = vy;
    this.hopTarget.set(tx, ty + this.footOffset, tz);
    this.hopping = true;
    this.grounded = false;
    this.hopCd = HOP_CD + Math.random() * 3;
    this.burstLeft = 0;
    this.ctx.audio?.play?.('enemyJet', { pos: this.position, volume: 0.8 });
  }

  /** V4 §4b: emergency jetpack self-rescue while falling into the void — one ballistic hop to the
   *  nearest `hopNodes` entry within HOP_RANGE horizontally and ≤ HOP_APEX climb.  The launch is
   *  EXACTLY tryHop's arc (same HOP_VY_MIN/MAX clamps, no re-thrust — the weaker-than-the-player
   *  rule of V3 §3 still holds).  Ignores hopCd (it is an emergency) but sets it afterwards.
   *  If no node is reachable, does nothing — they fall (rare). */
  rescueHop() {
    const pos = this.position, vel = this.velocity;
    const nodes = this.sys.hopNodes;
    let tx = 0, ty = 0, tz = 0, best = Infinity;
    for (let i = 0, n = nodes.length; i < n; i++) {
      const nd = nodes[i];
      const reach = Math.hypot(nd.x - pos.x, nd.z - pos.z);
      if (reach > HOP_RANGE || reach >= best) continue;
      if (nd.y + this.footOffset - pos.y > HOP_APEX) continue;   // beyond ballistic climb
      best = reach; tx = nd.x; ty = nd.y; tz = nd.z;
    }
    if (best === Infinity) return;
    // launch arc identical to tryHop (single thrust burst, hard vy cap)
    const dy = ty + this.footOffset - pos.y;
    const vy = clamp((dy > 0 ? Math.sqrt(2 * GRAVITY * dy) : 0) + 1.5, HOP_VY_MIN, HOP_VY_MAX);
    const t = (vy + Math.sqrt(Math.max(0.5, vy * vy - 2 * GRAVITY * dy))) / GRAVITY;
    const dx = tx - pos.x, dz = tz - pos.z;
    const dist = Math.hypot(dx, dz);
    const hs = Math.min(dist / Math.max(t, 0.2), 14);
    if (dist > 1e-4) { vel.x = dx / dist * hs; vel.z = dz / dist * hs; }
    vel.y = vy;
    this.hopTarget.set(tx, ty + this.footOffset, tz);
    this.hopping = true;
    this.hopCd = HOP_CD + Math.random() * 3;
    this.burstLeft = 0;
    _jetP.set(pos.x, pos.y - this.footOffset * 0.5, pos.z);      // launch burst fx (updateHop keeps it going while ascending)
    this.ctx.particles?.jet?.(_jetP, DOWN, 0.8);
    this.ctx.audio?.play?.('enemyJet', { pos: this.position, volume: 0.8 });
  }

  updateHop(dt, world) {
    const pos = this.position, vel = this.velocity;
    // NO mid-air re-thrust (V3 §3): the hop is purely ballistic after launch — only light
    // HORIZONTAL steering below; vel.y is never increased here. The jet fx during ascent is
    // visual/audio dressing for the launch burst, not extra thrust.
    // light mid-air steering toward the hop target
    _diff.set(this.hopTarget.x - pos.x, 0, this.hopTarget.z - pos.z);
    const d = _diff.length();
    if (d > 0.3) { vel.x += _diff.x / d * 6 * dt; vel.z += _diff.z / d * 6 * dt; }
    const hs = Math.hypot(vel.x, vel.z);
    if (hs > 15) { vel.x *= 15 / hs; vel.z *= 15 / hs; }
    if (world?.pushOut) {
      world.pushOut(pos, this.radius, _push);
      const plen = _push.length();
      if (plen > 1e-5) {
        pos.addScaledVector(_push, 0.5);
        const into = vel.dot(_push) / plen;
        if (into < 0) vel.addScaledVector(_push, -into / plen * 0.8);
      }
    }
    pos.addScaledVector(vel, dt);
    if (vel.y > 0) {                                     // thrust fx while ascending
      _jetP.set(pos.x, pos.y - this.footOffset * 0.5, pos.z);
      this.ctx.particles?.jet?.(_jetP, DOWN, 0.8);
    }
    if (this.grounded) this.hopping = false;             // snap (in think) caught the landing
    this.orientWalker(dt);
  }

  /** Yaw toward travel (or the player when standing), slight forward lean; no banking. */
  orientWalker(dt) {
    const vel = this.velocity;
    const hs = Math.hypot(vel.x, vel.z);
    const ty = hs > 0.6 ? Math.atan2(vel.x, vel.z) : Math.atan2(this.toPlayer.x, this.toPlayer.z);
    this.yawA = wrapAngle(this.yawA + wrapAngle(ty - this.yawA) * (1 - Math.exp(-9 * dt)));
    const lean = this.hopping ? clamp(-vel.y * 0.012, -0.22, 0.28) : clamp(hs / this.def.speed, 0, 1) * 0.08;
    _euler.set(lean, this.yawA, 0);
    this.mesh.quaternion.setFromEuler(_euler);
  }

  updateFire() {}   // per-type override

  animate(dt) {
    const hs = Math.hypot(this.velocity.x, this.velocity.z);
    if (this.grounded && !this.hopping) {
      // leg-swing walk cycle + torso bob, scaled by speed
      this.walkPhase += dt * (2.2 + hs * this.strideRate);
      const amp = clamp(hs / this.def.speed, 0, 1) * 0.55;
      const s = Math.sin(this.walkPhase);
      this.legL.rotation.x = s * amp;
      this.legR.rotation.x = -s * amp;
      this.hull.position.y = Math.abs(Math.cos(this.walkPhase)) * 0.05 * amp;
    } else {
      // tuck the legs mid-air
      this.legL.rotation.x = damp(this.legL.rotation.x, -0.55, 6, dt);
      this.legR.rotation.x = damp(this.legR.rotation.x, 0.35, 6, dt);
    }
    // back thrusters glow only while the jetpack burns (hop ascent)
    if (this.engine) {
      const s = this.hopping && this.velocity.y > 0
        ? this.engineBase * (1 + Math.sin(this.sys.time * 28 + this.id) * 0.18) : 0.001;
      this.engine.scale.set(s, s, s);
    }
  }
}

// grunt: fast stubby walker, 2-bolt bursts
class Grunt extends Walker {
  build(assets) {
    const { g, trimMat } = assets;
    this.footOffset = 0.88;
    this.hull = new THREE.Mesh(g.gruntHull, this.bodyMat);
    this.hull.castShadow = true;
    this.legL = new THREE.Mesh(g.gruntLeg, this.bodyMat);
    this.legL.position.set(-0.17, -0.34, 0);
    this.legR = new THREE.Mesh(g.gruntLeg, this.bodyMat);
    this.legR.position.set(0.17, -0.34, 0);
    this.legL.castShadow = this.legR.castShadow = true;
    this.muzzle = new THREE.Object3D();
    this.muzzle.position.set(0.48, 0.1, 0.95);
    this.hull.add(new THREE.Mesh(g.gruntTrim, trimMat.grunt), this.muzzle);
    this.mesh.add(this.hull, this.legL, this.legR);
    this.addEngine(assets, 0, -0.1, -0.44, 0.7);
    this.engine.scale.setScalar(0.001);
    this.strideRate = 1.8;
  }
  updateFire(dt) {
    this.fireTimer -= dt;
    if (this.fireTimer <= 0 && this.burstLeft === 0 && this.canFire(55)) {
      this.burstLeft = 2; this.burstTimer = 0;
      this.fireTimer = (1.4 + Math.random() * 0.5) / this.sys.fireMul;
    }
    if (this.burstLeft > 0) {
      this.burstTimer -= dt;
      if (this.burstTimer <= 0) {
        this.burstTimer = 0.13; this.burstLeft--;
        this.shoot(this.muzzle, 45, 6, 0.5, false);
      }
    }
  }
}

// brute: slow heavy walker, single hard-hitting bolt, knockback-resistant
class Brute extends Walker {
  build(assets) {
    const { g, trimMat } = assets;
    this.footOffset = 1.22;
    this.hull = new THREE.Mesh(g.bruteHull, this.bodyMat);
    this.hull.castShadow = true;
    this.legL = new THREE.Mesh(g.bruteLeg, this.bodyMat);
    this.legL.position.set(-0.28, -0.52, 0);
    this.legR = new THREE.Mesh(g.bruteLeg, this.bodyMat);
    this.legR.position.set(0.28, -0.52, 0);
    this.legL.castShadow = this.legR.castShadow = true;
    this.muzzle = new THREE.Object3D();
    this.muzzle.position.set(0.73, 0.02, 1.34);
    this.hull.add(new THREE.Mesh(g.bruteTrim, trimMat.brute), this.muzzle);
    this.mesh.add(this.hull, this.legL, this.legR);
    this.addEngine(assets, 0, -0.05, -0.62, 1.0);
    this.engine.scale.setScalar(0.001);
    this.strideRate = 1.3;
  }
  updateFire(dt) {
    this.fireTimer -= dt;
    if (this.fireTimer <= 0 && this.canFire(60)) {
      this.fireTimer = (2.4 + Math.random() * 0.6) / this.sys.fireMul;
      this.shoot(this.muzzle, 40, 16, 0.45, true);
      this.ctx.particles?.flash?.(_muzzle, this.color, 4, 0.1, 10);   // _muzzle still holds the shot origin
    }
  }
}

// ---------------------------------------------------------------- dropship (V2)
// NOT an enemy: no health, not raycastable, never in `list`.  Flies in from ~280 m out, hovers
// over a landing spot, unloads its squad one walker at a time, then climbs out and despawns.
class Dropship {
  constructor(sys) {
    const assets = sys.assets;
    this.sys = sys;
    this.ctx = sys.ctx;
    this.group = new THREE.Group();
    const hull = new THREE.Mesh(assets.g.shipHull, assets.shipHullMat);
    hull.castShadow = true;
    this.lights = new THREE.Mesh(assets.g.shipLights, assets.shipLightMat);
    this.group.name = 'dropship';
    this.group.add(hull, new THREE.Mesh(assets.g.shipGlow, assets.shipGlowMat), this.lights);
    this.group.visible = false;
    this.position = this.group.position;
    this.velocity = new THREE.Vector3();
    this.hoverPos = new THREE.Vector3();
    this.outDir = new THREE.Vector3();
    this.squad = [];
    this.unloadIdx = 0;
    this.active = false;
    this.state = 'in';
    this.phase = Math.random() * 10;
    this.yawA = 0; this.roll = 0; this.t = 0; this.dropT = 0; this.doneT = 0;
    this.announced = false;
    this.ctx.scene.add(this.group);
  }

  launch(spot, squad) {
    this.active = true;
    this.group.visible = true;
    this.squad = squad;
    this.unloadIdx = 0;
    this.state = 'in';
    this.t = 0; this.dropT = 0.5; this.doneT = 0;
    this.announced = false;
    this.hoverPos.set(spot.x, spot.y + HOVER_H, spot.z);
    const ol = Math.hypot(spot.x, spot.z);
    if (ol > 1) this.outDir.set(spot.x / ol, 0, spot.z / ol);
    else { const a = Math.random() * Math.PI * 2; this.outDir.set(Math.cos(a), 0, Math.sin(a)); }
    this.position.set(this.hoverPos.x + this.outDir.x * 280, this.hoverPos.y + 45, this.hoverPos.z + this.outDir.z * 280);
    this.velocity.set(-this.outDir.x * 12, -1.5, -this.outDir.z * 12);
    this.yawA = Math.atan2(-this.outDir.x, -this.outDir.z);
    this.roll = 0;
  }

  /** Walkers still on board (counted by aliveCount so waveClear can't fire early). */
  remaining() { return this.active ? this.squad.length - this.unloadIdx : 0; }

  update(dt) {
    const sys = this.sys, pos = this.position, vel = this.velocity;
    this.t += dt;
    if (this.state === 'in') {
      _dir.subVectors(this.hoverPos, pos);
      const d = _dir.length();
      if (d > 1e-4) _dir.divideScalar(d);
      if (!this.announced && d < 150) { this.announced = true; this.ctx.audio?.play?.('dropship', { pos }); }
      // ease in (speed ramp) + ease out (arrival braking), cruise ≈ 40 m/s
      const speed = Math.min(40 * Math.min(1, this.t / 2.5 + 0.25), Math.max(3.5, d * 0.45));
      _steer.copy(_dir).multiplyScalar(speed);
      const k = 1 - Math.exp(-2.0 * dt);
      vel.x += (_steer.x - vel.x) * k; vel.y += (_steer.y - vel.y) * k; vel.z += (_steer.z - vel.z) * k;
      pos.addScaledVector(vel, dt);
      if (d < 2.2 && vel.lengthSq() < 40) { this.state = 'hover'; this.t = 0; }
    } else if (this.state === 'hover') {
      const k = 1 - Math.exp(-3 * dt);
      pos.x += (this.hoverPos.x - pos.x) * k;
      pos.z += (this.hoverPos.z - pos.z) * k;
      pos.y += (this.hoverPos.y + Math.sin(sys.time * 1.7 + this.phase) * 0.2 - pos.y) * k;
      vel.multiplyScalar(Math.max(0, 1 - 3 * dt));
      if (this.unloadIdx < this.squad.length) {
        this.dropT -= dt;
        if (this.dropT <= 0) { this.dropT = UNLOAD_DT; this.drop(); }
      } else {
        this.doneT += dt;
        if (this.doneT > 1.1) {
          this.state = 'out';
          this.t = 0;
          this.ctx.audio?.play?.('dropshipOut', { pos });
        }
      }
    } else {   // 'out': climb away and despawn
      _steer.set(this.outDir.x * 46, 14, this.outDir.z * 46);
      const k = 1 - Math.exp(-0.9 * dt);
      vel.x += (_steer.x - vel.x) * k; vel.y += (_steer.y - vel.y) * k; vel.z += (_steer.z - vel.z) * k;
      pos.addScaledVector(vel, dt);
      if (this.t > 12 || Math.hypot(pos.x, pos.z) > 320) { this.active = false; this.group.visible = false; }
    }
    // face travel, bank into turns
    const hs = Math.hypot(vel.x, vel.z);
    if (hs > 2) {
      const dy = wrapAngle(Math.atan2(vel.x, vel.z) - this.yawA);
      this.yawA = wrapAngle(this.yawA + dy * (1 - Math.exp(-2.5 * dt)));
      this.roll = damp(this.roll, clamp(-dy * 1.4, -0.45, 0.45), 4, dt);
    } else {
      this.roll = damp(this.roll, 0, 4, dt);
    }
    const pitch = clamp(-vel.y * 0.01, -0.3, 0.25) + (this.state === 'in' ? 0.04 : 0);
    _euler.set(pitch, this.yawA, this.roll);
    this.group.quaternion.setFromEuler(_euler);
    // landing lights: double-blink
    const b = (sys.time * 1.4 + this.phase) % 1;
    this.lights.visible = b < 0.08 || (b > 0.16 && b < 0.24);
  }

  /** Unload the next walker out of the belly hatch. */
  drop() {
    const type = this.squad[this.unloadIdx];
    const a = this.unloadIdx * 2.4 + this.phase;
    this.unloadIdx++;
    _spawnPos.set(this.position.x + Math.cos(a) * 0.7, this.position.y + 0.1, this.position.z + Math.sin(a) * 0.7);
    _dropV.set(Math.cos(a) * 2.4, -1.5, Math.sin(a) * 2.4);
    this.sys.deliver(type, _spawnPos, _dropV);
    this.ctx.particles?.flash?.(_spawnPos, this.sys.hatchColor, 3, 0.12, 8);
  }
}

const CTORS = { drone: Drone, seeker: Seeker, sentinel: Sentinel, wraith: Wraith, grunt: Grunt, brute: Brute };

// ================================================================ factory
export function createEnemies(ctx) {
  const assets = buildAssets();
  const list = [];
  const pools = { drone: [], seeker: [], sentinel: [], wraith: [], grunt: [], brute: [] };

  // ---- spawn queue / wave state
  const queue = [];
  let queueHead = 0, queueTimer = 0, waveActive = false;
  let frame = 0, errorLogged = false;

  // ---- dropship fleet + delivery schedule (ships are NOT enemies: no health, never in `list`)
  const ships = [], shipPool = [];
  const shipSchedule = [];                 // [{ delay, squad: ['grunt', …], first }]
  let scheduleHead = 0, shipTimer = 0;
  const recentSpots = [];                  // landing spots used this wave, so later ships spread out

  // V2 world data, with platform-top fallbacks so the module tolerates an older world build.
  const landingSpots = (ctx.world?.landingSpots?.length ? ctx.world.landingSpots : null) ?? (() => {
    const s = [new THREE.Vector3(11, 0, 11), new THREE.Vector3(-11, 0, -11)];   // hub ring x2
    const plats = ctx.world?.platforms ?? [];
    for (const i of [0, 2, 5, 6]) if (plats[i]) s.push(new THREE.Vector3(plats[i].x, plats[i].y, plats[i].z));
    return s;
  })();
  const hopNodes = (ctx.world?.hopNodes?.length ? ctx.world.hopNodes : null) ?? (() => {
    const s = [
      new THREE.Vector3(0, 0, 12), new THREE.Vector3(12, 0, 0), new THREE.Vector3(0, 0, -12), new THREE.Vector3(-12, 0, 0),
      new THREE.Vector3(0, 20, 5.6), new THREE.Vector3(5.6, 20, 0), new THREE.Vector3(0, 20, -5.6), new THREE.Vector3(-5.6, 20, 0),
    ];
    for (const p of (ctx.world?.platforms ?? [])) s.push(new THREE.Vector3(p.x, p.y, p.z));
    return s;
  })();

  // ---- projectile pool: ONE InstancedMesh (one draw call for every active bolt). Inactive slots are
  // hidden with a zero-scale matrix; per-bolt HDR colour lives in instanceColor.
  const boltMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
  const boltIM = new THREE.InstancedMesh(assets.g.bolt, boltMat, BOLT_POOL);
  boltIM.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  boltIM.frustumCulled = false;
  for (let i = 0; i < BOLT_POOL; i++) { boltIM.setMatrixAt(i, _zeroM); boltIM.setColorAt(i, _boltC.setRGB(0, 0, 0)); }
  boltIM.instanceMatrix.needsUpdate = true; boltIM.instanceColor.needsUpdate = true;
  ctx.scene.add(boltIM);
  const bolts = [], freeBolts = [];
  for (let i = 0; i < BOLT_POOL; i++) {
    const b = { active: false, index: i, pos: new THREE.Vector3(), vel: new THREE.Vector3(), life: 0, damage: 0, radius: BOLT_RADIUS, scale: 1, tint: new THREE.Color() };
    bolts.push(b); freeBolts.push(b);
  }
  function releaseBolt(b) {
    if (!b.active) return;
    b.active = false;
    boltIM.setMatrixAt(b.index, _zeroM);
    boltIM.instanceMatrix.needsUpdate = true;
    freeBolts.push(b);
  }

  // ---- shared services handed to every enemy
  const sys = {
    ctx, list, assets, nextId: 0, wave: 0, fireMul: 1, time: 0,
    hopNodes,
    hatchColor: new THREE.Color(0x00f0ff),

    /** Dropship hatch delivery: spawn a walker mid-air (no warp fx — it steps out and falls). */
    deliver(type, pos, vel) {
      const e = acquire(type);
      e.spawn(pos, true);
      e.velocity.copy(vel);
      list.push(e);
    },

    /** Unit aim direction from `origin` toward the player, leading by velocity and adding spread. */
    aim(origin, speed, inaccuracy, out) {
      const pl = ctx.player;
      _aim.copy(pl.position);
      const dist = _aim.distanceTo(origin);
      if (speed > 0) _aim.addScaledVector(pl.velocity, (dist / speed) * 0.6);
      _spread.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).multiplyScalar(inaccuracy * (0.6 + dist * 0.05));
      _aim.add(_spread);
      out.subVectors(_aim, origin);
      const l = out.length();
      if (l > 1e-5) out.divideScalar(l); else out.set(0, 0, 1);
      return out;
    },

    fireBolt(origin, dir, speed, damage, tint, heavy) {
      const b = freeBolts.pop();
      if (!b) return;
      b.active = true;
      b.pos.copy(origin);
      b.vel.copy(dir).multiplyScalar(speed);
      b.life = BOLT_LIFE;
      b.damage = damage;
      b.radius = heavy ? BOLT_RADIUS * 1.6 : BOLT_RADIUS;
      b.tint.copy(tint);
      b.scale = heavy ? 1.6 : 1;
      _boltC.copy(tint).multiplyScalar(3);
      boltIM.setColorAt(b.index, _boltC); boltIM.instanceColor.needsUpdate = true;
      _boltM.compose(b.pos, _boltQ, _boltS.setScalar(b.scale));
      boltIM.setMatrixAt(b.index, _boltM); boltIM.instanceMatrix.needsUpdate = true;
      ctx.audio?.play?.(heavy ? 'enemyShootHeavy' : 'enemyShoot', { pos: b.pos, volume: 0.65 });
    },

    /** Splash damage with linear falloff (distance measured to the enemy's surface). */
    damageRadius(center, radius, damage, exclude = null) {
      if (!(radius > 0) || !(damage > 0)) return;
      for (let i = 0, n = list.length; i < n; i++) {
        const e = list[i];
        if (e === exclude || !e.alive || !e.spawned) continue;
        const d = Math.max(0, center.distanceTo(e.position) - e.radius);
        if (d >= radius) continue;
        _dd.subVectors(e.position, center);
        const l = _dd.length();
        e.takeDamage(damage * (1 - d / radius), null, l > 1e-4 ? _dd.divideScalar(l) : null);
      }
    },

    /** Common death: fx, sound, event, drops. `alive` must already be false. */
    finishDeath(enemy, scored, explodeScale = enemy.def.explode) {
      const pos = enemy.position;
      enemy.unflash();
      ctx.particles?.explode?.(pos, enemy.color, explodeScale);
      ctx.audio?.play?.(enemy.def.sound, { pos });
      if (scored) {
        ctx.events.emit('enemyKilled', { enemy, position: pos.clone(), scoreValue: enemy.scoreValue });
        // V3 §4: enemies are the ONLY pickup source. V7: health AND fuel orbs removed —
        // passive regen + ground fuel recharge cover both. Ammo 15 %, points crystal 45 %.
        const pickups = ctx.pickups;
        if (pickups?.spawn) {
          if (Math.random() < 0.15) pickups.spawn(pos.clone(), 'ammo');
          if (Math.random() < 0.45) pickups.spawn(pos.clone(), 'score');
        }
      }
      enemy.mesh.visible = false;            // recycled into the pool at the end of the frame
    },
  };

  function acquire(type) {
    const pool = pools[type];
    return pool.length ? pool.pop() : new CTORS[type](sys, type);
  }
  function recycle(e) {
    e.alive = false; e.spawned = false; e.warping = false;
    e.mesh.visible = false;
    e.unflash();
    pools[e.type].push(e);
  }

  function spawnEntry(entry) {
    const world = ctx.world;
    const spawns = world?.enemySpawns;
    if (spawns && spawns.length) _spawnPos.copy(spawns[Math.floor(Math.random() * spawns.length)]);
    else _spawnPos.set((Math.random() - 0.5) * 80, 25 + Math.random() * 20, (Math.random() - 0.5) * 80);
    _spawnPos.x += (Math.random() - 0.5) * 4;
    _spawnPos.z += (Math.random() - 0.5) * 4;
    if (_spawnPos.y < FLOOR_Y + 1) _spawnPos.y = FLOOR_Y + 1;
    const e = acquire(entry.type);
    e.spawn(_spawnPos);
    list.push(e);
  }

  /** Alive enemies PLUS everything still queued/undelivered (warp queue, scheduled ships, walkers
   *  on board) — so the HUD "hostiles" readout and waveClear stay truthful from the moment a wave
   *  is scheduled. */
  function aliveCount() {
    let n = queue.length - queueHead;
    for (let i = scheduleHead; i < shipSchedule.length; i++) n += shipSchedule[i].squad.length;
    for (let i = 0; i < ships.length; i++) n += ships[i].remaining();
    for (let i = 0; i < list.length; i++) if (list[i].alive && list[i].spawned) n++;
    return n;
  }

  // ---- dropship launching
  function pickSpot(first) {
    const pl = ctx.player;
    let best = landingSpots[0], bestScore = first ? Infinity : -Infinity;
    for (let i = 0; i < landingSpots.length; i++) {
      const s = landingSpots[i];
      let occupied = false;
      for (let j = 0; j < ships.length; j++) {
        const h = ships[j].hoverPos;
        if (ships[j].active && Math.hypot(h.x - s.x, h.z - s.z) < 4) { occupied = true; break; }
      }
      if (occupied) continue;
      if (first) {
        // first ship of a wave lands near the player
        const d = pl ? Math.hypot(pl.feet.x - s.x, pl.feet.z - s.z) : 0;
        if (d < bestScore) { bestScore = d; best = s; }
      } else {
        // later ships spread out: maximise distance to spots already used this wave
        let mind = 1e9;
        for (let j = 0; j < recentSpots.length; j++) {
          const r = recentSpots[j];
          const d = Math.hypot(r.x - s.x, r.z - s.z);
          if (d < mind) mind = d;
        }
        const score = mind + Math.random() * 10;
        if (score > bestScore) { bestScore = score; best = s; }
      }
    }
    recentSpots.push(best);
    if (recentSpots.length > 4) recentSpots.shift();
    return best;
  }

  function launchShip(entry) {
    const ship = shipPool.pop() ?? new Dropship(sys);
    ship.launch(pickSpot(entry.first), entry.squad);
    ships.push(ship);
  }

  function clearShipSchedule() { shipSchedule.length = 0; scheduleHead = 0; shipTimer = 0; }

  function clearShips() {
    clearShipSchedule();
    recentSpots.length = 0;
    for (let i = 0; i < ships.length; i++) { ships[i].active = false; ships[i].group.visible = false; shipPool.push(ships[i]); }
    ships.length = 0;
  }

  function updateBolts(dt) {
    const world = ctx.world, pl = ctx.player, particles = ctx.particles;
    const playerAlive = pl && pl.alive !== false;
    for (let i = 0; i < BOLT_POOL; i++) {
      const b = bolts[i];
      if (!b.active) continue;
      b.life -= dt;
      if (b.life <= 0) { releaseBolt(b); continue; }
      _prev.copy(b.pos);
      _step.copy(b.vel).multiplyScalar(dt);
      const stepLen = _step.length();
      if (stepLen > 1e-6 && world?.raycast) {
        _pdir.copy(_step).divideScalar(stepLen);
        const hit = world.raycast(_prev, _pdir, stepLen + b.radius);
        if (hit) {
          particles?.sparks?.(hit.point, hit.normal, b.tint);
          releaseBolt(b);
          continue;
        }
      }
      b.pos.add(_step);
      if (playerAlive) {
        const hitR = 0.6 + b.radius;
        if (segPointDist(_prev, b.pos, pl.position) < hitR || segPointDist(_prev, b.pos, pl.feet) < hitR) {
          pl.takeDamage(b.damage, b.pos);
          particles?.emit?.({ pos: b.pos, count: 8, spread: 1, speed: 4, life: 0.3, size: 0.25, color: b.tint });
          releaseBolt(b);
          continue;
        }
      }
      _boltS.setScalar(b.scale);
      _boltM.compose(b.pos, _boltQ, _boltS);
      boltIM.setMatrixAt(b.index, _boltM);
      if (((frame + i) & 1) === 0) particles?.trail?.(b.pos, b.tint, b.radius * 1.3);
    }
    boltIM.instanceMatrix.needsUpdate = true;
  }

  function update(dt) {
    try {
      frame++;
      sys.time += dt;
      // threat shimmer: the shared per-type trim materials pulse slowly (5 colour writes per frame)
      let k = 0;
      for (const type in assets.trimMat) {
        assets.trimMat[type].color.set(DEFS[type].color).multiplyScalar(TRIM_HDR + Math.sin(sys.time * 2.4 + k++ * 1.9) * 0.45);
      }
      assets.shipGlowMat.color.set(0x00f0ff).multiplyScalar(2.4 + Math.sin(sys.time * 5.2) * 0.7);
      if (queueHead < queue.length) {
        queueTimer += dt;
        while (queueHead < queue.length && queue[queueHead].delay <= queueTimer) spawnEntry(queue[queueHead++]);
        if (queueHead >= queue.length) { queue.length = 0; queueHead = 0; }
      }
      // dropships: staggered launches, then fly/hover/unload/depart
      if (scheduleHead < shipSchedule.length) {
        shipTimer += dt;
        while (scheduleHead < shipSchedule.length && shipSchedule[scheduleHead].delay <= shipTimer) launchShip(shipSchedule[scheduleHead++]);
        if (scheduleHead >= shipSchedule.length) { shipSchedule.length = 0; scheduleHead = 0; }
      }
      for (let i = ships.length - 1; i >= 0; i--) {
        const s = ships[i];
        s.update(dt);
        if (!s.active) { ships.splice(i, 1); shipPool.push(s); }
      }
      for (let i = 0; i < list.length; i++) list[i].update(dt);
      // compact: recycle dead enemies (swap-remove, order is irrelevant)
      for (let i = list.length - 1; i >= 0; i--) {
        const e = list[i];
        if (e.alive) continue;
        recycle(e);
        list[i] = list[list.length - 1];
        list.pop();
      }
      updateBolts(dt);
      // waveClear only once EVERYTHING is delivered AND dead (aliveCount counts the undelivered)
      if (waveActive && aliveCount() === 0) {
        waveActive = false;
        ctx.events.emit('waveClear', { wave: sys.wave });
        ctx.audio?.play?.('waveClear');
      }
    } catch (e) {
      if (!errorLogged) { errorLogged = true; console.error('[enemies] update error', e); }
    }
  }

  function startWave(n) {
    clearQueue();
    clearShipSchedule();
    recentSpots.length = 0;

    // ---- walkers: the backbone of every wave, ALL delivered by dropship
    // (wave 1 = 9 grunts in 2 ships, nothing else — the calm teaching wave)
    const walkers = [];
    for (let i = 0, g = 6 + 3 * n; i < g; i++) walkers.push('grunt');
    if (n >= 3) for (let i = 0, b = Math.floor(n / 2); i < b; i++) walkers.push('brute');
    for (let i = walkers.length - 1; i > 0; i--) {          // shuffle brutes through the squads
      const j = Math.floor(Math.random() * (i + 1));
      const t = walkers[i]; walkers[i] = walkers[j]; walkers[j] = t;
    }
    // squads of ~4–5, one ship each, staggered ~8 s; the first ship lands near the player
    const nShips = Math.max(1, Math.ceil(walkers.length / 5));
    const base = Math.floor(walkers.length / nShips);
    const extra = walkers.length % nShips;
    let cursor = 0;
    for (let i = 0; i < nShips; i++) {
      const size = base + (i < extra ? 1 : 0);
      shipSchedule.push({ delay: i * SHIP_STAGGER + Math.random() * 1.5, squad: walkers.slice(cursor, cursor + size), first: i === 0 });
      cursor += size;
    }
    scheduleHead = 0; shipTimer = 0;

    // ---- rare specials: flyers cycle [drone, wraith, …] from wave 2, +1 sentinel every 5th wave,
    // 35 % chance of a 3-seeker pack from wave 4.  (V3: no turrets — every enemy moves.)
    let droneN = 0, wraithN = 0, sentinelN = 0, seekerN = 0;
    if (n >= 2) {
      const m = 1 + Math.floor(n / 3);
      for (let i = 0; i < m; i++) { if (i % 2 === 0) droneN++; else wraithN++; }
      if (n % 5 === 0) sentinelN = 1;
      if (n >= 4 && Math.random() < 0.35) seekerN = 3;
    }
    const counts = { drone: droneN, wraith: wraithN, sentinel: sentinelN, seeker: seekerN };
    const entries = [];
    for (const type in counts) for (let i = 0; i < counts[type]; i++) entries.push({ type, delay: 0 });
    // Fisher–Yates shuffle so types interleave
    for (let i = entries.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const t = entries[i]; entries[i] = entries[j]; entries[j] = t;
    }
    const spacing = entries.length > 1 ? WAVE_SPAWN_SPAN / (entries.length - 1) : 0;
    for (let i = 0; i < entries.length; i++) { entries[i].delay = i * spacing + Math.random() * 0.15; queue.push(entries[i]); }
    queue.sort((a, b) => a.delay - b.delay);
    queueHead = 0; queueTimer = 0;
    sys.wave = n;
    sys.fireMul = 1 + 0.05 * n;
    waveActive = true;
    // count includes every scheduled walker, so the HUD and waveClear are truthful from frame one
    ctx.events.emit('waveStart', { wave: n, count: entries.length + walkers.length });
    ctx.audio?.play?.('waveStart');
  }

  function clearQueue() { queue.length = 0; queueHead = 0; queueTimer = 0; }

  function clear() {
    clearQueue();
    clearShips();               // dropships + delivery schedule too
    waveActive = false;
    for (let i = 0; i < list.length; i++) recycle(list[i]);
    list.length = 0;
    for (let i = 0; i < BOLT_POOL; i++) releaseBolt(bolts[i]);
  }

  /** Nearest alive enemy along `ray` (sphere test), or null. The returned object is SHARED and only
   *  valid until the next raycast() call — consume or copy `point`/`normal` immediately. */
  function raycast(ray, maxDist = Infinity) {
    let best = null, bestDist = maxDist;
    for (let i = 0, n = list.length; i < n; i++) {
      const e = list[i];
      if (!e.alive || !e.spawned || e.warping) continue;
      _sphere.center.copy(e.position);
      _sphere.radius = e.radius;
      if (!ray.intersectSphere(_sphere, _hitPoint)) continue;
      const d = ray.origin.distanceTo(_hitPoint);
      if (d > bestDist) continue;
      bestDist = d; best = e; _bestPoint.copy(_hitPoint);
    }
    if (!best) return null;
    _eres.enemy = best;
    _eres.point.copy(_bestPoint);
    _eres.distance = bestDist;
    _eres.normal.subVectors(_bestPoint, best.position);
    if (_eres.normal.lengthSq() > 1e-8) _eres.normal.normalize(); else _eres.normal.copy(ray.direction).negate();
    return _eres;
  }

  return {
    list,
    update,
    startWave,
    clear,
    aliveCount,
    raycast,
    damageRadius: (center, radius, damage) => sys.damageRadius(center, radius, damage, null),
  };
}
