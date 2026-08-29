// weapons.js — player arsenal for Nebula Strike.
//
// Four procedural weapons (Pulse Blaster, Scatter Gun, Plasma Launcher, Arc Rail), each with a low-poly
// viewmodel parented to the camera; hitscan / pellet / projectile / piercing-beam firing; switching with a
// lower-raise animation; recoil, mouse sway, walk bob, jet vibration; ammo management.
// V2: weapons 2-4 start locked and are bought at world.buyStations with points (ctx.state.score); the same
// station then sells ammo refills. KeyE buys; the HUD prompt (hud.setPrompt) is driven per-frame here.
// V4: stations carry `kind` ('weapon'|'shield'); the shield station sells the Aegis Shield (60 cap) and two
// +25 upgrades (85 → 110) via ctx.player.grantShield — same prompt/deny/purchase/label flow as the guns.
// V5: a 'fuel' station sells two +25 jet tank upgrades (100 → 125 → 150) via ctx.player.grantFuelCap.
// V4 also buffs the paid guns (scatter 12×14 in 10°, 1.5/s; plasma 100/140 r 5.5 speed 46; rail 280).
// V6: scatter becomes flak — pellet range 220 m, cone split into a 4° core (pellets 0-5) + full 10° outer
// zone (6-11); plasma bolts pierce every enemy on their path (inflated +0.35 hitbox, once each per shot via
// a reused per-projectile hit set) and explode only on world hit / life end, with a bigger 0.30 core.
// Contract: SPEC.md → "weapons.js" + the V2/V4 addenda. The factory only touches ctx.camera / ctx.scene;
// everything else is reached at runtime through ctx.<module> with optional chaining.
import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------------------
// Module-level scratch — per-frame code never allocates.
// ---------------------------------------------------------------------------------------------------------
const _ray = new THREE.Ray();        // player aim ray
const _ray2 = new THREE.Ray();       // pellet / projectile-step ray
const _sphere = new THREE.Sphere();
const _q = new THREE.Quaternion();
const _muzzle = new THREE.Vector3(); // current weapon muzzle in world space
const _end = new THREE.Vector3();
const _hit = new THREE.Vector3();
const _normal = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _prev = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const X_AXIS = new THREE.Vector3(1, 0, 0);
const WORLD_UP = new THREE.Vector3(0, 1, 0);
const WHITE_HDR = new THREE.Color(4, 4, 4);

const BASE_POS = new THREE.Vector3(0.32, -0.28, -0.55); // viewmodel anchor in camera space
const SWITCH_HALF = 0.15;       // lower and raise each take this long (0.3 s total)
const SWITCH_DROP = 0.35;       // how far the gun drops while switching
const EMPTY_SWITCH_DELAY = 0.5; // dry fire → auto-switch to blaster after this
const RAIL_CHARGE_TIME = 0.6;
const RAIL_MIN_CHARGE = 0.15;   // release below this = cancelled, no ammo spent
const PROJECTILE_POOL = 12;
const DEG = Math.PI / 180;

// Aegis Shield wall-buy (V4 §1, tuned down). Capacity path: 60 → 85 → 110 (base + two +25 upgrades, then MAX).
const SHIELD_PRICE = 1500;         // first purchase
const SHIELD_UPGRADE_PRICE = 1200; // each +35 capacity upgrade
const SHIELD_BASE = 60;
const SHIELD_STEP = 25;
const SHIELD_CAP = 110;

// Jet fuel tank wall-buy (V5 §2). Capacity path: 100 → 125 → 150 (two +25 upgrades, then MAX).
const FUEL_UPGRADE_PRICE = 800;    // each +25 capacity upgrade
const FUEL_STEP = 25;
const FUEL_CAP = 150;

// Shared unit geometries; every viewmodel part is a scaled instance of one of these.
const GEO_BOX = new THREE.BoxGeometry(1, 1, 1);
const GEO_CYL = new THREE.CylinderGeometry(1, 1, 1, 14, 1);
const GEO_SPHERE = new THREE.SphereGeometry(1, 18, 12);
const GEO_TORUS = new THREE.TorusGeometry(1, 0.2, 8, 22);
const GEO_PLANE = new THREE.PlaneGeometry(1, 1);

// ---------------------------------------------------------------------------------------------------------
// Viewmodel helpers
// ---------------------------------------------------------------------------------------------------------
// Weapons layer: no depth test so the gun never clips into walls, renderOrder ≥ 999 so it draws last.
// Body parts use 999 (sorted back-to-front among themselves); surface accents use 999.5 so they always
// draw over the body they sit on (the gun is only ever seen from the camera side, so this is correct).
function vmMat(color, emissive = 0x000000, emissiveIntensity = 0, metalness = 0.8, roughness = 0.35, opacity = 1) {
  return new THREE.MeshStandardMaterial({
    color, emissive, emissiveIntensity, metalness, roughness,
    depthTest: false, depthWrite: false, transparent: true, opacity,
  });
}

function part(geo, mat, px, py, pz, sx, sy, sz, rx = 0, ry = 0, rz = 0, order = 999) {
  const m = new THREE.Mesh(geo, mat);
  m.position.set(px, py, pz);
  m.scale.set(sx, sy, sz);
  m.rotation.set(rx, ry, rz);
  m.renderOrder = order;
  m.frustumCulled = false;
  m.castShadow = false;
  m.receiveShadow = false;
  return m;
}

// Cylinder along the local Z axis (barrels), length `len`, radius `r`.
const barrel = (mat, x, y, z, r, len, order = 999) => part(GEO_CYL, mat, x, y, z, r, len, r, Math.PI / 2, 0, 0, order);
// Thin ring hugging the lip of a barrel tip (torus radius = barrel radius, tube 0.2·r). Its material is held
// under the bloom threshold, so at rest it reads as a tinted muzzle rim rather than a glowing ball.
const muzzleRim = (mat, x, y, z, r) => part(GEO_TORUS, mat, x, y, z, r, r, r, 0, 0, 0, 999.5);
// Rear sight: two short posts with a notch between them, standing on a top surface at height `y`.
function addRearSight(g, mat, x, y, z, gap = 0.022, h = 0.018) {
  g.add(part(GEO_BOX, mat, x - gap / 2, y + h / 2, z, 0.007, h, 0.012, 0, 0, 0, 999.3));
  g.add(part(GEO_BOX, mat, x + gap / 2, y + h / 2, z, 0.007, h, 0.012, 0, 0, 0, 999.3));
}
// Front sight blade standing on a top surface at height `y`.
function addFrontSight(g, mat, x, y, z, h = 0.018) {
  g.add(part(GEO_BOX, mat, x, y + h / 2 - 0.003, z, 0.007, h, 0.012, 0, 0, 0, 999.3));
}

// Per-gun material set. The arena is dark, so the body is a light gunmetal with a faint emissive self-light
// (reads as a solid object without any scene light); the grip/furniture is a darker secondary for contrast;
// `glow` strips bloom in the weapon color; `rim` is the same hue kept below the bloom threshold.
function gunMats(accent) {
  return {
    body: vmMat(0x9aa6bb, 0x5a6a88, 0.35, 0.6, 0.35),
    grip: vmMat(0x3a4358, 0x1a2030, 0.3, 0.5, 0.5),
    glow: vmMat(0x101820, accent, 2.2, 0.2, 0.6),
    rim: vmMat(0x202838, accent, 1.1, 0.3, 0.5),
  };
}

// Soft star-shaped sprite used by the additive muzzle flash (shared by all weapons).
let flashTexture = null;
function getFlashTexture() {
  if (flashTexture) return flashTexture;
  const size = 64;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const half = size / 2;
  const grad = g.createRadialGradient(half, half, 0, half, half, half);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(0.25, 'rgba(255,255,255,0.7)');
  grad.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  // Four-point glint.
  g.globalCompositeOperation = 'lighter';
  g.fillStyle = 'rgba(255,255,255,0.55)';
  for (let i = 0; i < 2; i++) {
    g.save();
    g.translate(half, half);
    g.rotate(i * Math.PI / 2);
    g.beginPath();
    g.moveTo(-half, 0); g.lineTo(0, -3); g.lineTo(half, 0); g.lineTo(0, 3); g.closePath();
    g.fill();
    g.restore();
  }
  flashTexture = new THREE.CanvasTexture(c);
  flashTexture.colorSpace = THREE.SRGBColorSpace;
  return flashTexture;
}

function makeFlash(colorHDR) {
  const m = new THREE.Mesh(GEO_PLANE, new THREE.MeshBasicMaterial({
    map: getFlashTexture(), color: colorHDR, transparent: true, blending: THREE.AdditiveBlending,
    depthTest: false, depthWrite: false, toneMapped: false, side: THREE.DoubleSide,
  }));
  m.renderOrder = 1000;
  m.frustumCulled = false;
  m.visible = false;
  return m;
}

// ---------- the four guns (rig-local space: -Z forward, camera sits up-left-behind the gun) ----------
// Every glowing strip is half-embedded in the surface it sits on, so nothing floats. Body parts share
// renderOrder 999 and sort back-to-front by depth; accents (999.5) and sights (999.3) draw over them.
// Each gun gets a slight inward yaw / cant so it points toward the crosshair like a held weapon.
function buildBlaster(P) {
  const g = new THREE.Group();
  const M = gunMats(P.cyan);
  g.add(part(GEO_BOX, M.body, 0, 0, 0.02, 0.07, 0.08, 0.3));                        // receiver block
  g.add(part(GEO_BOX, M.grip, 0, 0.05, -0.02, 0.05, 0.022, 0.22));                  // top cover / rail
  g.add(part(GEO_BOX, M.grip, 0, -0.095, 0.1, 0.045, 0.13, 0.06, 0.35));            // grip (raked back)
  g.add(part(GEO_BOX, M.grip, 0, -0.052, 0.02, 0.028, 0.008, 0.07));                // trigger guard
  g.add(part(GEO_BOX, M.body, 0, 0, -0.24, 0.05, 0.045, 0.2));                      // barrel shroud
  g.add(barrel(M.grip, 0, 0, -0.3, 0.016, 0.3));                                    // slim barrel (-0.15 .. -0.45)
  g.add(part(GEO_BOX, M.glow, -0.035, 0.012, 0.0, 0.006, 0.008, 0.24, 0, 0, 0, 999.5)); // left receiver strip
  g.add(part(GEO_BOX, M.glow, 0, 0.061, -0.02, 0.01, 0.004, 0.16, 0, 0, 0, 999.5));     // top cover strip
  g.add(part(GEO_BOX, M.glow, -0.025, 0, -0.24, 0.004, 0.006, 0.16, 0, 0, 0, 999.5));   // shroud strip
  addRearSight(g, M.grip, 0, 0.061, 0.07);
  addFrontSight(g, M.grip, 0, 0.0225, -0.32);
  g.add(muzzleRim(M.rim, 0, 0, -0.45, 0.016));
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0, -0.465);
  g.add(muzzle);
  g.rotation.set(0, 0.05, 0.04);
  return { group: g, muzzle };
}

function buildScatter(P) {
  const g = new THREE.Group();
  const M = gunMats(P.orange);
  g.add(part(GEO_BOX, M.body, 0, 0, 0.04, 0.12, 0.1, 0.32));                        // wide receiver
  g.add(part(GEO_BOX, M.grip, 0, -0.01, 0.26, 0.09, 0.085, 0.14));                  // stock
  g.add(part(GEO_BOX, M.grip, 0, -0.1, 0.12, 0.05, 0.13, 0.06, 0.35));              // grip
  g.add(part(GEO_BOX, M.grip, 0, -0.058, 0.04, 0.03, 0.008, 0.07));                 // trigger guard
  g.add(part(GEO_BOX, M.body, 0, 0.02, -0.3, 0.016, 0.04, 0.3));                    // web joining the twin tubes
  g.add(barrel(M.body, -0.036, 0.02, -0.32, 0.03, 0.36));                           // twin wide barrels (-0.14 .. -0.5)
  g.add(barrel(M.body, 0.036, 0.02, -0.32, 0.03, 0.36));
  g.add(part(GEO_BOX, M.grip, 0, -0.035, -0.28, 0.11, 0.05, 0.14));                 // pump / foregrip
  g.add(part(GEO_BOX, M.glow, 0, 0.053, -0.16, 0.008, 0.005, 0.56, 0, 0, 0, 999.5));      // top vent rib (receiver → tubes)
  g.add(part(GEO_BOX, M.glow, -0.06, 0, 0.04, 0.005, 0.01, 0.24, 0, 0, 0, 999.5));        // left receiver strip
  g.add(part(GEO_BOX, M.glow, -0.055, -0.035, -0.28, 0.004, 0.008, 0.1, 0, 0, 0, 999.5)); // pump strip
  addRearSight(g, M.grip, 0, 0.05, 0.14, 0.026);
  addFrontSight(g, M.grip, 0, 0.05, -0.46);
  g.add(muzzleRim(M.rim, -0.036, 0.02, -0.5, 0.03));
  g.add(muzzleRim(M.rim, 0.036, 0.02, -0.5, 0.03));
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.02, -0.51);
  g.add(muzzle);
  g.rotation.set(0, 0.05, 0.04);
  return { group: g, muzzle };
}

function buildPlasma(P) {
  const g = new THREE.Group();
  const M = gunMats(P.magenta);
  const coreMat = vmMat(0x3a0a30, P.magenta, 3.2, 0.1, 0.8);
  g.add(part(GEO_BOX, M.body, 0, -0.02, 0.06, 0.09, 0.08, 0.28));                   // receiver
  g.add(part(GEO_BOX, M.grip, 0, -0.11, 0.14, 0.05, 0.13, 0.06, 0.35));             // grip
  g.add(part(GEO_BOX, M.grip, 0, -0.068, 0.06, 0.03, 0.008, 0.07));                 // trigger guard
  g.add(part(GEO_BOX, M.body, 0, 0, -0.14, 0.1, 0.09, 0.12));                       // barrel housing
  g.add(barrel(M.body, 0, 0, -0.28, 0.045, 0.2));                                   // short wide barrel (-0.18 .. -0.38)
  // Tank on top of the receiver: a glowing core cylinder caged by two end caps and five ribs on the camera
  // side; the magenta core shows through the slots between the ribs (coreMat pulses in updateViewmodel).
  g.add(barrel(coreMat, 0, 0.06, 0, 0.045, 0.2));
  g.add(barrel(M.body, 0, 0.06, -0.105, 0.06, 0.03));                               // front cap
  g.add(barrel(M.body, 0, 0.06, 0.105, 0.06, 0.03));                                // rear cap
  for (let i = 0; i < 5; i++) {
    const a = (60 + 40 * i) * DEG;                                                  // visible arc (top-right → bottom-left)
    g.add(part(GEO_BOX, M.grip, 0.05 * Math.cos(a), 0.06 + 0.05 * Math.sin(a), 0, 0.016, 0.014, 0.2, 0, 0, a));
  }
  g.add(part(GEO_TORUS, M.glow, 0, 0, -0.195, 0.05, 0.05, 0.05, 0, 0, 0, 999.5));    // glowing collar at the barrel base
  g.add(part(GEO_BOX, M.glow, -0.046, 0, -0.3, 0.004, 0.01, 0.12, 0, 0, 0, 999.5));     // barrel side slit
  g.add(part(GEO_BOX, M.glow, -0.045, -0.03, 0.06, 0.004, 0.008, 0.2, 0, 0, 0, 999.5)); // receiver strip
  g.add(part(GEO_BOX, M.grip, 0, 0.055, -0.14, 0.02, 0.02, 0.1));                   // sight rail on the housing
  addRearSight(g, M.grip, 0, 0.065, -0.1);
  addFrontSight(g, M.grip, 0, 0.045, -0.34);
  g.add(muzzleRim(M.rim, 0, 0, -0.38, 0.045));
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0, -0.395);
  g.add(muzzle);
  g.rotation.set(0, 0.05, 0.04);
  return { group: g, muzzle, coreMat };
}

function buildRail(P) {
  const g = new THREE.Group();
  const M = gunMats(P.violet);
  const ringMat = vmMat(0x180a30, P.violet, 0.7, 0.3, 0.5);                         // driven by charge in updateViewmodel
  g.add(part(GEO_BOX, M.body, 0, -0.01, 0.06, 0.065, 0.09, 0.3));                   // receiver (-0.09 .. 0.21)
  g.add(part(GEO_BOX, M.grip, 0, -0.02, 0.26, 0.05, 0.07, 0.14));                   // stock
  g.add(part(GEO_BOX, M.grip, 0, -0.11, 0.12, 0.045, 0.13, 0.06, 0.35));            // grip
  g.add(part(GEO_BOX, M.grip, 0, -0.059, 0.04, 0.028, 0.008, 0.07));                // trigger guard
  g.add(part(GEO_BOX, M.grip, 0, -0.025, -0.19, 0.04, 0.035, 0.2));                 // foregrip under the barrel
  g.add(barrel(M.grip, 0, 0.01, -0.34, 0.017, 0.64));                               // long thin barrel (-0.02 .. -0.66)
  g.add(part(GEO_BOX, M.body, 0, 0.037, -0.3, 0.014, 0.022, 0.5));                  // barrel spine, resting on the barrel
  const rings = [];
  for (const z of [-0.2, -0.36, -0.52]) {
    g.add(barrel(M.body, 0, 0.01, z, 0.034, 0.03));                                 // hub each ring is mounted on
    const r = part(GEO_TORUS, ringMat, 0, 0.01, z, 0.042, 0.042, 0.042, 0, 0, 0, 999.5); // scale 0.042 is pulsed in updateViewmodel
    rings.push(r);
    g.add(r);
  }
  g.add(part(GEO_BOX, M.glow, -0.033, 0, 0.06, 0.005, 0.01, 0.24, 0, 0, 0, 999.5));  // receiver side strip
  g.add(part(GEO_BOX, M.glow, 0, 0.049, -0.3, 0.004, 0.003, 0.46, 0, 0, 0, 999.5));  // glow line along the spine
  addRearSight(g, M.grip, 0, 0.035, 0.14, 0.02);
  addFrontSight(g, M.grip, 0, 0.048, -0.53);
  g.add(muzzleRim(M.rim, 0, 0.01, -0.66, 0.017));
  const muzzle = new THREE.Object3D();
  muzzle.position.set(0, 0.01, -0.67);
  g.add(muzzle);
  g.rotation.set(0, 0.05, 0.04);
  return { group: g, muzzle, rings, ringMat };
}

// ---------------------------------------------------------------------------------------------------------
// Weapon
// ---------------------------------------------------------------------------------------------------------
class Weapon {
  constructor(def) {
    this.name = def.name;
    this.key = def.key;                 // KeyboardEvent.code that selects it
    this.maxAmmo = def.maxAmmo;         // Infinity for the blaster
    this.startAmmo = def.startAmmo;     // ammo granted when the gun is bought (or on reset, if baseOwned)
    this.baseOwned = def.owned === true; // owned from the start (blaster only); reset() restores this
    this.owned = this.baseOwned;
    this.price = def.price ?? 0;         // wall-buy price in points
    this.ammoPrice = def.ammoPrice ?? 0; // ammo refill price in points
    this.ammoBuyRounds = def.ammoBuyRounds ?? 0; // rounds per ammo purchase
    this.ammo = this.owned ? def.startAmmo : 0;
    this.fireInterval = def.fireInterval; // seconds between shots (rail: post-shot cooldown)
    this.color = def.color;             // hex from ctx.PALETTE
    this.colorHDR = new THREE.Color(def.color).multiplyScalar(def.hdr ?? 3); // bloom-friendly fx color
    this.auto = def.auto;               // keeps firing while LMB held
    this.kick = def.kick;               // recoil: viewmodel pushback (m)
    this.kickPitch = def.kickPitch;     // recoil: viewmodel pitch (rad)
    this.viewKick = def.viewKick;       // recoil: camera pitch (rad)
    this.spread = def.spread;           // crosshair spread added per shot
    this.flashSize = def.flashSize;
    this.flashLight = def.flashLight;
    this.fire = def.fire;               // (weapon, strength) => bool  — true if a shot was actually fired
    this.cooldownLeft = 0;
    this.flashT = 0;
    // `charge` is intentionally undefined except on the rail (HUD shows a meter only when defined).
    const vm = def.build();
    this.group = vm.group;
    this.muzzle = vm.muzzle;
    this.rings = vm.rings || null;
    this.ringMat = vm.ringMat || null;
    this.coreMat = vm.coreMat || null;
    this.flash = makeFlash(this.colorHDR);
    this.muzzle.add(this.flash);
    this.group.visible = false;
  }
  consume() { if (Number.isFinite(this.ammo)) this.ammo = Math.max(0, this.ammo - 1); }
}

// ---------------------------------------------------------------------------------------------------------
// Factory
// ---------------------------------------------------------------------------------------------------------
export function createWeapons(ctx) {
  const { camera, scene, PALETTE: P, clamp, damp } = ctx;

  // Viewmodel rig: all four guns live under one group parented to the camera.
  const rig = new THREE.Group();
  rig.position.copy(BASE_POS);
  camera.add(rig);
  // Hidden until a game starts: main orbits the camera around the hub for the start / game-over attract
  // backdrop and never calls update() there, so an unhidden gun would float in the corner of the menu.
  rig.visible = false;
  // Registered ONCE here: fresh game → show the rig and repaint every buy-station label for the
  // re-locked arsenal (main emits gameStart after all resets, so ownership state is final).
  ctx.events.on('gameStart', () => { rig.visible = true; initStationLabels(); });

  // Lost focus / pointer lock: drop any in-progress rail charge so it can't auto-fire on resume.
  // (main pauses the sim on lock loss, so updateFiring's !canAct path never sees it.)
  const dropCharge = () => { if (railCharging) cancelRail(); };
  document.addEventListener('pointerlockchange', () => { if (!document.pointerLockElement) dropCharge(); });
  window.addEventListener('blur', dropCharge);

  // ---------- runtime state ----------
  let index = 0;
  let current = null;
  let switchPhase = 'idle';   // 'idle' | 'lower' | 'raise'
  let switchT = 0;            // progress 0..1 within the current phase
  let switchTarget = 0;
  let switchY = 0;            // vertical offset from the switch animation
  let emptyTimer = 0;         // >0 while waiting to auto-switch after a dry fire
  let recoilZ = 0, recoilPitch = 0, viewKick = 0, spreadV = 0;
  let swayX = 0, swayY = 0, bobX = 0, bobY = 0, bobT = 0, bobAmp = 0, deathDrop = 0;
  let railCharging = false, railSparkT = 0;
  let time = 0;
  let errCount = 0;

  // Result of the last hit resolution (filled by resolveHit; copies, never references into other modules).
  const hitRes = { kind: 0 /* 0 miss, 1 world, 2 enemy */, enemy: null, distance: 0, point: new THREE.Vector3(), normal: new THREE.Vector3() };

  // ---------- small helpers ----------
  function aimRay() {
    const r = ctx.player?.getAimRay ? ctx.player.getAimRay(_ray) : null;
    if (r && r !== _ray) _ray.copy(r);
    if (!r) { _ray.origin.copy(camera.position); camera.getWorldDirection(_ray.direction); }
    if (!(_ray.direction.lengthSq() > 1e-8)) camera.getWorldDirection(_ray.direction);
    _ray.direction.normalize();
    return _ray;
  }

  function muzzleWorld(w) { return w.muzzle.getWorldPosition(_muzzle); }

  // Orthonormal basis (_right, _up) perpendicular to `dir`.
  function basisFrom(dir) {
    _right.crossVectors(dir, WORLD_UP);
    if (_right.lengthSq() < 1e-6) _right.set(1, 0, 0); else _right.normalize();
    _up.crossVectors(_right, dir).normalize();
  }

  // Nearest of enemies.raycast / world.raycast along `ray`. Fills hitRes; on a miss hitRes.point is the ray end.
  function resolveHit(ray, maxDist) {
    hitRes.kind = 0; hitRes.enemy = null; hitRes.distance = maxDist;
    const eh = ctx.enemies?.raycast?.(ray, maxDist);
    if (eh && eh.enemy && eh.distance <= maxDist) {
      hitRes.kind = 2; hitRes.enemy = eh.enemy; hitRes.distance = eh.distance;
      if (eh.point) hitRes.point.copy(eh.point); else ray.at(eh.distance, hitRes.point);
      if (eh.normal) hitRes.normal.copy(eh.normal); else hitRes.normal.copy(ray.direction).negate();
    }
    const wh = ctx.world?.raycast?.(ray.origin, ray.direction, hitRes.distance);
    if (wh && wh.distance < hitRes.distance) {
      hitRes.kind = 1; hitRes.enemy = null; hitRes.distance = wh.distance;
      if (wh.point) hitRes.point.copy(wh.point); else ray.at(wh.distance, hitRes.point);
      if (wh.normal) hitRes.normal.copy(wh.normal); else hitRes.normal.copy(ray.direction).negate();
    }
    if (hitRes.kind === 0) ray.at(maxDist, hitRes.point);
    return hitRes;
  }

  // Damage + sparks for an enemy hit. Returns true if the enemy died from it.
  function applyEnemyHit(res, dmg, dir, colorHDR) {
    const e = res.enemy;
    e.takeDamage?.(dmg, res.point, dir);
    ctx.particles?.sparks?.(res.point, res.normal, colorHDR);
    return !e.alive;
  }

  function applyWorldHit(res, colorHDR) {
    ctx.particles?.sparks?.(res.point, res.normal, colorHDR);
    ctx.particles?.flash?.(res.point, colorHDR, 2.5, 0.08, 8);
  }

  function hitFeedback(killed) {
    ctx.hud?.hitMarker?.(killed);
    ctx.audio?.play?.('hitEnemy', { volume: 0.7 });
    if (killed) ctx.audio?.play?.('kill', { volume: 0.9 });
  }

  // ---------- firing: Pulse Blaster (hitscan, auto) ----------
  function fireBlaster(w) {
    const ray = aimRay();
    const res = resolveHit(ray, 200);
    muzzleWorld(w);
    ctx.particles?.beam?.(_muzzle, res.point, w.colorHDR, 0.045, 0.08);
    if (res.kind === 2) hitFeedback(applyEnemyHit(res, 12, ray.direction, w.colorHDR));
    else if (res.kind === 1) applyWorldHit(res, w.colorHDR);
    ctx.audio?.play?.('blaster', { volume: 0.8 });
    return true;
  }

  // ---------- firing: Scatter Gun (12 pellets: 6 in a 4° core + 6 in the full 10° cone, 220 m) ----------
  function fireScatter(w) {
    const ray = aimRay();
    muzzleWorld(w);
    basisFrom(ray.direction);
    let hits = 0, kills = 0, worldFx = 0;
    for (let i = 0; i < 12; i++) {
      // Two-zone cone (V6 flak): pellets 0-5 sample a tight 4° core so 3-5 pellets land on
      // drone-sized flyers at 20-40 m; pellets 6-11 the full 10° spread for the point-blank wall.
      // Within each zone: angle ∝ sqrt(u) for an even disc distribution.
      const a = (i < 6 ? 4 : 10) * DEG * Math.sqrt(Math.random());
      const phi = Math.random() * Math.PI * 2;
      const s = Math.sin(a);
      _ray2.origin.copy(ray.origin);
      _ray2.direction.copy(ray.direction).multiplyScalar(Math.cos(a))
        .addScaledVector(_right, Math.cos(phi) * s)
        .addScaledVector(_up, Math.sin(phi) * s)
        .normalize();
      const res = resolveHit(_ray2, 220);   // flak range (V6): its job is swatting flyers
      // Tracers sample BOTH zones (3 core + 2 outer) so the rendered spread matches the real 10° cone.
      if (i < 3 || i === 6 || i === 9) ctx.particles?.beam?.(_muzzle, res.point, w.colorHDR, 0.03, 0.06);
      if (res.kind === 2) {
        hits++;
        if (applyEnemyHit(res, 14, _ray2.direction, w.colorHDR)) kills++;
      } else if (res.kind === 1 && worldFx++ < 4) {
        applyWorldHit(res, w.colorHDR);
      }
    }
    if (hits > 0) hitFeedback(kills > 0);   // one combined hit marker
    ctx.audio?.play?.('scatter', { volume: 1 });
    return true;
  }

  // ---------- firing: Plasma Launcher (pooled piercing projectile) ----------
  const projectiles = [];
  function makeProjectile(colorHDR, haloColor) {
    const core = new THREE.Mesh(GEO_SPHERE, new THREE.MeshBasicMaterial({ color: colorHDR, toneMapped: false }));
    core.scale.setScalar(0.30);            // V6: reads bigger to match the piercing bolt
    const halo = new THREE.Mesh(GEO_SPHERE, new THREE.MeshBasicMaterial({
      color: haloColor, transparent: true, opacity: 0.3, blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    }));
    halo.scale.setScalar(2.0); // relative to the core → ~0.6 m
    core.add(halo);
    core.visible = false;
    scene.add(core);
    // `hitSet`: enemies this bolt has already pierced (allocated once per pool slot, cleared per shot).
    return { mesh: core, vel: new THREE.Vector3(), life: 0, active: false, hitSet: new Set() };
  }

  function firePlasma(w) {
    let p = null;
    for (let i = 0; i < projectiles.length; i++) if (!projectiles[i].active) { p = projectiles[i]; break; }
    if (!p) return false; // pool exhausted: no shot, no ammo spent
    const ray = aimRay();
    const res = resolveHit(ray, 200);     // where the crosshair points → projectile converges on it
    muzzleWorld(w);
    if (ctx.world?.pointInSolid?.(_muzzle)) _muzzle.copy(ray.origin); // muzzle buried in a wall
    _dir.subVectors(res.point, _muzzle);
    if (_dir.lengthSq() > 1e-6) _dir.normalize(); else _dir.copy(ray.direction);
    p.active = true;
    p.life = 4;
    p.hitSet.clear();                     // fresh shot: nobody pierced yet (no per-shot allocation)
    p.mesh.position.copy(_muzzle);
    p.vel.copy(_dir).multiplyScalar(46);
    p.mesh.visible = true;
    ctx.audio?.play?.('plasma', { volume: 0.9 });
    return true;
  }

  function plasmaExplode(point) {
    const w = plasma;
    const list = ctx.enemies?.list;
    const r2 = 5.5 * 5.5;
    let before = 0, after = 0;
    if (list) for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (e && e.alive && !e.warping && e.position && e.position.distanceToSquared(point) <= r2) before++;
    }
    ctx.enemies?.damageRadius?.(point, 5.5, 140);
    if (list) for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (e && e.alive && !e.warping && e.position && e.position.distanceToSquared(point) <= r2) after++;
    }
    if (before > 0) hitFeedback(after < before);
    ctx.particles?.explode?.(point, w.colorHDR, 1.6);
    // Self-damage when standing too close.
    const pl = ctx.player;
    if (pl && pl.alive && pl.position) {
      let d = pl.position.distanceTo(point);
      if (pl.feet) d = Math.min(d, pl.feet.distanceTo(point));
      if (d < 3) pl.takeDamage?.(20, point);
    }
    ctx.audio?.play?.('explosion', { pos: point, volume: 0.9 });
  }

  function updateProjectiles(dt) {
    const w = plasma;
    const floorY = (ctx.world?.killY ?? -30) - 30;
    for (let i = 0; i < projectiles.length; i++) {
      const p = projectiles[i];
      if (!p.active) continue;
      // Enemies are pooled: a pierced enemy that died can be recycled and respawned as a NEW enemy while
      // this bolt still flies, and identity-based dedup would wrongly shield it. Drop dead members (a dead
      // enemy can't be re-damaged anyway; still-alive pierced enemies stay, so dedup holds). No allocation
      // beyond the Set iterator; deleting the current entry during iteration is safe for Set.
      if (p.hitSet.size) for (const m of p.hitSet) if (!m.alive) p.hitSet.delete(m);
      p.life -= dt;
      _prev.copy(p.mesh.position);
      p.vel.y -= 6 * dt;                       // slight gravity
      p.mesh.position.addScaledVector(p.vel, dt);
      _dir.subVectors(p.mesh.position, _prev);
      const len = _dir.length();
      if (len > 1e-6) {
        _dir.divideScalar(len);
        _ray2.origin.copy(_prev);
        _ray2.direction.copy(_dir);
        // (1) World stop for this step (+ a little so it can't tunnel). world.raycast returns a SHARED
        // result object that is only valid until the next raycast() call — consume it NOW, before the
        // pierce loop's takeDamage side effects (event listeners) get a chance to raycast and clobber it.
        // (_end / _normal are untouched by the pierce loop; reach caches wh.distance as a plain number.)
        const wh = ctx.world?.raycast?.(_ray2.origin, _ray2.direction, len + 0.2);
        if (wh) {
          if (wh.point) _end.copy(wh.point); else _ray2.at(wh.distance, _end);
          if (wh.normal) _normal.copy(wh.normal); else _normal.copy(_ray2.direction).negate();
        }
        // (2) Pierce (V6): sweep the step against EVERY alive, non-warping enemy with an inflated
        // sphere (radius + 0.35 — fatter hitbox); enemies beyond the wall hit are shielded by it.
        // Each takes the full 100 direct damage once per shot (p.hitSet) and the bolt FLIES ON.
        // Iterate backwards so a synchronous removal inside takeDamage can't skip entries.
        const reach = Math.min(len + 0.2, wh ? wh.distance : Infinity);
        const list = ctx.enemies?.list;
        if (list) for (let j = list.length - 1; j >= 0; j--) {
          const e = list[j];
          if (!e || !e.alive || e.warping || !e.position || p.hitSet.has(e)) continue;
          _sphere.set(e.position, (e.radius || 1) + 0.35);
          let d;
          if (_sphere.containsPoint(_ray2.origin)) { _hit.copy(_ray2.origin); d = 0; } // origin inside → hit now
          else if (_ray2.intersectSphere(_sphere, _hit)) d = _hit.distanceTo(_ray2.origin);
          else continue;
          if (d > reach) continue;
          p.hitSet.add(e);
          _tmp.subVectors(_hit, e.position);                        // spark normal: outward from the core
          if (_tmp.lengthSq() > 1e-8) _tmp.normalize(); else _tmp.copy(_ray2.direction).negate();
          e.takeDamage?.(100, _hit, _ray2.direction);
          ctx.particles?.sparks?.(_hit, _tmp, w.colorHDR);
          ctx.particles?.ring?.(_hit, w.colorHDR, 0.9, 0.25);       // small punch-through ring
          ctx.audio?.play?.('hitEnemy', { volume: 0.7 });
          if (!e.alive) { ctx.hud?.hitMarker?.(true); ctx.audio?.play?.('kill', { volume: 0.9 }); } // kill sting, matching hitFeedback
        }
        // (3) Explode ONLY on a world hit (the 140 splash there may re-damage pierced enemies — intended).
        if (wh) {
          _hit.copy(_end).addScaledVector(_normal, 0.15);           // lift off the surface a touch
          p.active = false;
          p.mesh.visible = false;
          plasmaExplode(_hit);
          continue;
        }
      }
      ctx.particles?.trail?.(p.mesh.position, w.colorHDR, 0.3);
      if (p.life <= 0 || p.mesh.position.y < floorY) {
        p.active = false;
        p.mesh.visible = false;
        if (p.life <= 0) plasmaExplode(p.mesh.position);
      }
    }
  }

  // ---------- firing: Arc Rail (charged piercing beam) ----------
  function fireRail(w, charge) {
    const ray = aimRay();
    const dmg = Math.max(1, Math.round(280 * charge));
    const wh = ctx.world?.raycast?.(ray.origin, ray.direction, 300);
    let limit = 300;
    if (wh) {
      limit = wh.distance;
      if (wh.point) _end.copy(wh.point); else ray.at(limit, _end);
      if (wh.normal) _normal.copy(wh.normal); else _normal.copy(ray.direction).negate();
    } else {
      ray.at(300, _end);
    }
    muzzleWorld(w);
    // Pierce every alive enemy whose sphere the ray crosses before the world hit (iterate backwards so a
    // synchronous removal inside takeDamage can't skip entries).
    let hits = 0, kills = 0;
    const list = ctx.enemies?.list;
    if (list) for (let i = list.length - 1; i >= 0; i--) {
      const e = list[i];
      if (!e || !e.alive || e.warping || !e.position) continue; // warping = warp-in invulnerable
      _sphere.set(e.position, e.radius || 1);
      if (!ray.intersectSphere(_sphere, _hit)) continue;
      if (_hit.distanceTo(ray.origin) > limit) continue;
      hits++;
      _tmp.subVectors(_hit, e.position);
      if (_tmp.lengthSq() > 1e-8) _tmp.normalize(); else _tmp.copy(ray.direction).negate();
      e.takeDamage?.(dmg, _hit, ray.direction);
      ctx.particles?.sparks?.(_hit, _tmp, w.colorHDR);
      ctx.particles?.ring?.(_hit, w.colorHDR, 1.4, 0.3);
      if (!e.alive) kills++;
    }
    ctx.particles?.beam?.(_muzzle, _end, w.colorHDR, 0.12 + 0.12 * charge, 0.28);  // wide violet
    ctx.particles?.beam?.(_muzzle, _end, WHITE_HDR, 0.05, 0.2);                      // thin white core
    if (wh) {
      ctx.particles?.sparks?.(_end, _normal, w.colorHDR);
      ctx.particles?.ring?.(_end, w.colorHDR, 1.2, 0.3);
      ctx.particles?.flash?.(_end, w.colorHDR, 6, 0.12, 14);
    }
    if (hits > 0) hitFeedback(kills > 0);
    ctx.audio?.play?.('rail', { volume: 0.7 + 0.3 * charge });
    return true;
  }

  // ---------- weapon definitions ----------
  const blaster = new Weapon({
    name: 'Pulse Blaster', key: 'Digit1', maxAmmo: Infinity, startAmmo: Infinity, fireInterval: 1 / 9,
    owned: true, price: 0,
    color: P.cyan, auto: true, kick: 0.035, kickPitch: 0.01, viewKick: 0.0025, spread: 0.18,
    flashSize: 0.2, flashLight: 5, build: () => buildBlaster(P), fire: fireBlaster,
  });
  const scatter = new Weapon({
    name: 'Scatter Gun', key: 'Digit2', maxAmmo: 48, startAmmo: 24, fireInterval: 1 / 1.5,
    price: 1000, ammoPrice: 500, ammoBuyRounds: 16,
    color: P.orange, auto: true, kick: 0.16, kickPitch: 0.06, viewKick: 0.03, spread: 0.7,
    flashSize: 0.36, flashLight: 9, build: () => buildScatter(P), fire: fireScatter,
  });
  const plasma = new Weapon({
    name: 'Plasma Launcher', key: 'Digit3', maxAmmo: 30, startAmmo: 12, fireInterval: 1 / 1.6,
    price: 1750, ammoPrice: 600, ammoBuyRounds: 8,
    color: P.magenta, auto: true, kick: 0.1, kickPitch: 0.035, viewKick: 0.015, spread: 0.45,
    flashSize: 0.3, flashLight: 7, build: () => buildPlasma(P), fire: firePlasma,
  });
  const rail = new Weapon({
    name: 'Arc Rail', key: 'Digit4', maxAmmo: 12, startAmmo: 6, fireInterval: 0.9,
    price: 2500, ammoPrice: 700, ammoBuyRounds: 4,
    color: P.violet, auto: false, kick: 0.2, kickPitch: 0.08, viewKick: 0.045, spread: 0.9,
    flashSize: 0.4, flashLight: 12, build: () => buildRail(P), fire: fireRail,
  });
  rail.charge = 0;

  const list = [blaster, scatter, plasma, rail];
  for (const w of list) rig.add(w.group);
  current = blaster;
  current.group.visible = true;

  const haloColor = new THREE.Color(P.magenta).multiplyScalar(1.2);
  for (let i = 0; i < PROJECTILE_POOL; i++) projectiles.push(makeProjectile(plasma.colorHDR, haloColor));

  // Default station labels for the attract backdrop (world is created before weapons, so it exists here).
  initStationLabels();

  // ---------- common post-shot effects ----------
  function afterShot(w, strength = 1) {
    w.consume();
    w.cooldownLeft = w.fireInterval;
    w.flashT = 0.06;
    w.flash.visible = true;
    w.flash.rotation.z = Math.random() * Math.PI * 2;
    w.flash.scale.setScalar(w.flashSize * (0.8 + 0.4 * Math.random()) * (0.6 + 0.4 * strength));
    muzzleWorld(w);
    ctx.particles?.flash?.(_muzzle, w.colorHDR, w.flashLight * strength, 0.07, 12);
    recoilZ += w.kick * strength;
    recoilPitch += w.kickPitch * strength;
    viewKick += w.viewKick * strength;
    spreadV = Math.min(1, spreadV + w.spread * strength);
    ctx.events.emit('weaponFired', { weapon: w });
  }

  function dryFire() {
    if (emptyTimer > 0) return;
    ctx.audio?.play?.('emptyClick', { volume: 0.8 });
    emptyTimer = EMPTY_SWITCH_DELAY;
  }

  function cancelRail() {
    if (railCharging) ctx.audio?.stop?.('railCharge');   // cut the rising whine when a charge is abandoned
    railCharging = false;
    rail.charge = 0;
  }

  // ---------- switching ----------
  function switchTo(i) {
    i = i | 0;
    if (i < 0 || i >= list.length) return;
    if (!list[i].owned) return;          // locked weapons can't be raised
    const logical = switchPhase === 'idle' ? index : switchTarget;
    if (i === logical) return;
    emptyTimer = 0;
    cancelRail();
    switchTarget = i;
    if (switchPhase === 'idle') { switchPhase = 'lower'; switchT = 0; }
    else if (switchPhase === 'raise') { switchPhase = 'lower'; switchT = 1 - switchT; } // keep height continuous
    // phase 'lower': just retargeted, keep lowering
  }

  function swapTo(i) {
    current.group.visible = false;
    current.flash.visible = false;
    current.flashT = 0;
    index = i;
    current = list[i];
    current.group.visible = true;
    ctx.audio?.play?.('switch', { volume: 0.6 });
    ctx.events.emit('weaponSwitch', { weapon: current });
  }

  function handleSwitchInput() {
    const inp = ctx.input;
    for (let i = 0; i < list.length; i++) {
      if (inp.justPressed(list[i].key) && list[i].owned) switchTo(i);
    }
    const wheel = inp.wheel | 0;
    if (wheel !== 0) {
      // Step one owned weapon per notch, skipping locked slots entirely.
      const n = list.length;
      const base = switchPhase === 'idle' ? index : switchTarget;
      const step = wheel > 0 ? 1 : -1;
      let j = base;
      for (let k = Math.min(Math.abs(wheel), n); k > 0; k--) {
        for (let s = 0; s < n; s++) {
          j = (((j + step) % n) + n) % n;
          if (list[j].owned) break;
        }
      }
      if (j !== base) switchTo(j);
    }
  }

  function updateSwitch(dt) {
    if (switchPhase === 'idle') { switchY = 0; return; }
    switchT += dt / SWITCH_HALF;
    if (switchPhase === 'lower') {
      if (switchT >= 1) {
        swapTo(switchTarget);
        switchPhase = 'raise';
        switchT = 0;
        switchY = -SWITCH_DROP;
      } else {
        switchY = -SWITCH_DROP * ctx.smoothstep(0, 1, switchT);
      }
    } else { // raise
      if (switchT >= 1) { switchPhase = 'idle'; switchT = 0; switchY = 0; }
      else switchY = -SWITCH_DROP * (1 - ctx.smoothstep(0, 1, switchT));
    }
  }

  // ---------- firing control ----------
  function updateRail(dt, w) {
    const inp = ctx.input;
    const held = inp.buttons[0] === true;
    if (railCharging) {
      if (held) {
        w.charge = Math.min(1, w.charge + dt / RAIL_CHARGE_TIME);
        railSparkT -= dt;
        if (railSparkT <= 0) {       // little motes gathering at the muzzle while charging
          railSparkT = 0.05;
          muzzleWorld(w);
          ctx.particles?.emit?.({
            pos: _muzzle, count: 2, spread: 1, speed: 0.4 + w.charge, life: 0.2,
            size: 0.05 + 0.07 * w.charge, color: w.colorHDR,
          });
        }
      } else {
        const c = w.charge;
        cancelRail();
        if (c > RAIL_MIN_CHARGE && fireRail(w, c)) afterShot(w, c);
      }
      return;
    }
    if (!held && !inp.buttonJustPressed(0)) return;
    if (w.cooldownLeft > 0) return;
    if (w.ammo <= 0) { dryFire(); return; }
    railCharging = true;
    w.charge = 0;
    railSparkT = 0;
    ctx.audio?.play?.('railCharge', { volume: 0.8 });
  }

  function updateFiring(dt) {
    const w = current;
    if (w.cooldownLeft > 0) w.cooldownLeft -= dt;
    if (emptyTimer > 0) {
      emptyTimer -= dt;
      if (emptyTimer <= 0 && current.ammo <= 0 && index !== 0) switchTo(0);
    }
    const pl = ctx.player;
    const inp = ctx.input;
    const canAct = inp.locked && (pl ? pl.alive !== false : true) && switchPhase === 'idle';
    if (!canAct) { if (railCharging) cancelRail(); return; }

    if (w === rail) { updateRail(dt, w); return; }

    const held = inp.buttons[0] === true;
    const pressed = inp.buttonJustPressed(0);
    if (!held && !pressed) return;
    if (w.cooldownLeft > 0) return;
    if (w.ammo <= 0) { dryFire(); return; }
    if (!w.auto && !pressed) return;
    if (w.fire(w, 1)) afterShot(w, 1);
  }

  // ---------- wall-buy stations ----------
  // V4: stations carry `kind` ('weapon'|'shield'); a missing kind is treated as a weapon station.
  function stationWeapon(st) {
    if (!st || (st.kind && st.kind !== 'weapon')) return null;
    const i = st.weaponIndex | 0;
    return i >= 0 && i < list.length ? list[i] : null;
  }

  // Shield station label mirrors the gun flow: BUY offer → upgrade offer → MAX (reads player.maxShield).
  function setShieldLabel(st) {
    if (!st?.setLabel) return;
    const ms = ctx.player?.maxShield ?? 0;
    if (ms === 0) st.setLabel('BUY AEGIS SHIELD', `${SHIELD_PRICE} PTS`);
    else if (ms < SHIELD_CAP) st.setLabel(`SHIELD CAPACITY +${SHIELD_STEP}`, `${SHIELD_UPGRADE_PRICE} PTS`);
    else st.setLabel('AEGIS SHIELD', 'MAX');
  }

  // Fuel station label mirrors the shield flow: upgrade offer → MAX (reads player.maxFuel).
  function setFuelLabel(st) {
    if (!st?.setLabel) return;
    const mf = ctx.player?.maxFuel ?? 100;
    if (mf < FUEL_CAP) st.setLabel(`JET TANK +${FUEL_STEP}`, `${FUEL_UPGRADE_PRICE} PTS`);
    else st.setLabel('JET TANK', 'MAX');
  }

  // (Re)paint every station label to match current ownership. Called from the factory (attract screen)
  // and on 'gameStart' (after resets have re-locked weapons 2-4 AND zeroed player.maxShield, so the
  // shield station falls back to its BUY label). world.setLabel memoizes redraws.
  function initStationLabels() {
    const stations = ctx.world?.buyStations;
    if (!stations) return;
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      if (!st || !st.setLabel) continue;
      if (st.kind === 'shield') { setShieldLabel(st); continue; }
      if (st.kind === 'fuel') { setFuelLabel(st); continue; }
      const w = stationWeapon(st);
      if (!w) continue;
      const name = w.name.toUpperCase();
      if (!w.owned) st.setLabel(`BUY ${name}`, `${w.price} PTS`);
      else st.setLabel(`${name} AMMO +${w.ammoBuyRounds}`, `${w.ammoPrice} PTS`);
    }
  }

  // KeyE at a station. Affordability is checked against ctx.state.score BEFORE any 'purchase' emit
  // (main.js owns the deduction); an unaffordable press never emits.
  function tryPurchase(st, w) {
    const score = ctx.state?.score ?? 0;
    if (!w.owned) {
      if (score >= w.price) {
        w.owned = true;
        w.ammo = w.startAmmo;
        ctx.audio?.play?.('purchase', { volume: 0.9 });
        ctx.events.emit('purchase', { cost: w.price, weapon: w, kind: 'weapon' });
        st.setLabel?.(`${w.name.toUpperCase()} AMMO +${w.ammoBuyRounds}`, `${w.ammoPrice} PTS`);
        st.onPurchased?.();             // optional station hook (V8 vendor cylinders)
        switchTo(list.indexOf(w));      // raise the new gun immediately
      } else {
        ctx.audio?.play?.('denied', { volume: 0.8 });
        ctx.hud?.denyPrompt?.();
      }
    } else if (w.ammo < w.maxAmmo) {
      if (score >= w.ammoPrice) {
        w.ammo = Math.min(w.maxAmmo, w.ammo + w.ammoBuyRounds);
        ctx.audio?.play?.('purchase', { volume: 0.9 });
        ctx.events.emit('purchase', { cost: w.ammoPrice, weapon: w, kind: 'ammo' });
        st.onPurchased?.();             // optional station hook (V8 vendor cylinders)
      } else {
        ctx.audio?.play?.('denied', { volume: 0.8 });
        ctx.hud?.denyPrompt?.();
      }
    }
    // owned & full: the prompt is informational only — E does nothing.
  }

  // KeyE at the shield station. Same affordability/deny/purchase-event/label flow as the guns;
  // capacity steps 60 → 85 → 110 via player.grantShield(newTotal) (fills the shield too).
  function tryShieldPurchase(st) {
    const pl = ctx.player;
    if (!pl?.grantShield) return;
    const ms = pl.maxShield ?? 0;
    if (ms >= SHIELD_CAP) return;       // MAX: informational only — E does nothing.
    const cost = ms === 0 ? SHIELD_PRICE : SHIELD_UPGRADE_PRICE;
    if ((ctx.state?.score ?? 0) >= cost) {
      pl.grantShield(ms === 0 ? SHIELD_BASE : Math.min(SHIELD_CAP, ms + SHIELD_STEP));
      ctx.audio?.play?.('purchase', { volume: 0.9 });
      ctx.events.emit('purchase', { cost, kind: 'shield' });
      setShieldLabel(st);               // advance to the upgrade offer (or MAX)
      st.onPurchased?.();               // optional station hook (V8 vendor cylinders)
    } else {
      ctx.audio?.play?.('denied', { volume: 0.8 });
      ctx.hud?.denyPrompt?.();
    }
  }

  // KeyE at the fuel station. Same affordability/deny/purchase-event/label flow; capacity steps
  // 100 → 125 → 150 via player.grantFuelCap(newTotal) (refills the fuel too).
  function tryFuelPurchase(st) {
    const pl = ctx.player;
    if (!pl?.grantFuelCap) return;
    const mf = pl.maxFuel ?? 100;
    if (mf >= FUEL_CAP) return;         // MAX: informational only — E does nothing.
    if ((ctx.state?.score ?? 0) >= FUEL_UPGRADE_PRICE) {
      pl.grantFuelCap(Math.min(FUEL_CAP, mf + FUEL_STEP));
      ctx.audio?.play?.('purchase', { volume: 0.9 });
      ctx.events.emit('purchase', { cost: FUEL_UPGRADE_PRICE, kind: 'fuel' });
      setFuelLabel(st);                 // advance to the next offer (or MAX)
      st.onPurchased?.();               // optional station hook (V8 vendor cylinders)
    } else {
      ctx.audio?.play?.('denied', { volume: 0.8 });
      ctx.hud?.denyPrompt?.();
    }
  }

  // Per-frame proximity scan → HUD prompt + purchase input. hud.setPrompt memoizes, so calling it
  // every frame (including with null) is cheap and guarantees no stale prompt after death / lock loss.
  function updateStations() {
    const hud = ctx.hud;
    const pl = ctx.player;
    const stations = ctx.world?.buyStations;
    const feet = pl?.feet;
    if (!stations || !feet || pl.alive === false || !ctx.input.locked) {
      hud?.setPrompt?.(null);
      return;
    }
    let best = null, bestD2 = Infinity;
    for (let i = 0; i < stations.length; i++) {
      const st = stations[i];
      const p = st?.position;
      if (!p) continue;
      if (Math.abs(feet.y - p.y) >= 2.5) continue;
      const dx = feet.x - p.x, dz = feet.z - p.z;
      const r = st.radius ?? 3.2;
      const d2 = dx * dx + dz * dz;
      if (d2 <= r * r && d2 < bestD2) { best = st; bestD2 = d2; }
    }
    const score = ctx.state?.score ?? 0;
    if (best && best.kind === 'shield') {
      const ms = pl.maxShield ?? 0;
      if (ms === 0) hud?.setPrompt?.(`[E]  BUY AEGIS SHIELD — ${SHIELD_PRICE}`, score >= SHIELD_PRICE);
      else if (ms < SHIELD_CAP) hud?.setPrompt?.(`[E]  SHIELD CAPACITY +${SHIELD_STEP} — ${SHIELD_UPGRADE_PRICE}`, score >= SHIELD_UPGRADE_PRICE);
      else hud?.setPrompt?.(`AEGIS SHIELD — MAX`, true);
      if (ctx.input.justPressed('KeyE')) tryShieldPurchase(best);
      return;
    }
    if (best && best.kind === 'fuel') {
      const mf = pl.maxFuel ?? 100;
      if (mf < FUEL_CAP) hud?.setPrompt?.(`[E]  JET TANK +${FUEL_STEP} — ${FUEL_UPGRADE_PRICE}`, score >= FUEL_UPGRADE_PRICE);
      else hud?.setPrompt?.(`JET TANK — MAX`, true);
      if (ctx.input.justPressed('KeyE')) tryFuelPurchase(best);
      return;
    }
    const w = stationWeapon(best);
    if (!best || !w) { hud?.setPrompt?.(null); return; }
    const name = w.name.toUpperCase();
    if (!w.owned) hud?.setPrompt?.(`[E]  BUY ${name} — ${w.price}`, score >= w.price);
    else if (w.ammo < w.maxAmmo) hud?.setPrompt?.(`[E]  AMMO +${w.ammoBuyRounds} — ${w.ammoPrice}`, score >= w.ammoPrice);
    else hud?.setPrompt?.(`${name} — AMMO FULL`, true);
    if (ctx.input.justPressed('KeyE')) tryPurchase(best, w);
  }

  // ---------- viewmodel animation ----------
  function updateViewmodel(dt) {
    const pl = ctx.player;
    const inp = ctx.input;
    const w = current;
    const alive = pl ? pl.alive !== false : true;

    // Mouse sway: impulse from this frame's look delta, damped back to center.
    swayX = clamp(damp(swayX - inp.mouse.dx * 0.0006, 0, 8, dt), -0.06, 0.06);
    swayY = clamp(damp(swayY + inp.mouse.dy * 0.0006, 0, 8, dt), -0.06, 0.06);

    // Walk bob from horizontal speed while grounded.
    const vel = pl?.velocity;
    const speed = vel ? Math.hypot(vel.x, vel.z) : 0;
    const s = clamp(speed / 9, 0, 1.4);
    const moving = !!pl?.onGround && speed > 0.5 && alive;
    if (moving) bobT += dt * (0.8 + 0.25 * s);
    bobAmp = damp(bobAmp, moving ? s : 0, 8, dt);
    bobX = Math.sin(bobT * 10) * 0.012 * bobAmp;
    bobY = Math.abs(Math.sin(bobT * 10)) * 0.01 * bobAmp;

    // Jetpack vibration.
    let jx = 0, jy = 0;
    if (pl?.jetActive) { jx = (Math.random() - 0.5) * 0.006; jy = (Math.random() - 0.5) * 0.006; }

    // Recoil recovery, camera kick, crosshair spread, death slump.
    recoilZ = damp(recoilZ, 0, 14, dt);
    recoilPitch = damp(recoilPitch, 0, 14, dt);
    viewKick = damp(viewKick, 0, 12, dt);
    spreadV = damp(spreadV, 0, 6, dt);
    deathDrop = damp(deathDrop, alive ? 0 : -0.5, 4, dt);
    // Once the death slump has carried the gun off-screen, hide it so it can't reappear behind the
    // game-over attract orbit (reset() / 'gameStart' restore it on retry).
    if (!alive && deathDrop < -0.45) rig.visible = false;
    else if (alive && !rig.visible && ctx.state?.phase === 'playing') rig.visible = true;   // V13 lives: revive restores the gun
    const idleY = Math.sin(time * 1.7) * 0.0025;

    rig.position.set(
      BASE_POS.x + swayX + bobX + jx,
      BASE_POS.y + swayY + bobY + switchY + deathDrop + idleY + jy,
      BASE_POS.z + recoilZ,
    );
    rig.rotation.set(
      recoilPitch + swayY * 1.4 + (switchY + deathDrop) * 1.2,
      -swayX * 1.1,
      swayX * 0.9,
    );

    // Visual-only camera kick about the camera's local X axis (the player rebuilds the camera rotation
    // from yaw/pitch every frame, so this never accumulates and never affects aim).
    if (Math.abs(viewKick) > 1e-5) camera.quaternion.multiply(_q.setFromAxisAngle(X_AXIS, viewKick));

    // Muzzle flash lifetime.
    if (w.flashT > 0) { w.flashT -= dt; if (w.flashT <= 0) w.flash.visible = false; }

    // Per-weapon glow animation.
    if (rail.ringMat) {
      const c = rail.charge || 0;
      rail.ringMat.emissiveIntensity = 0.7 + 5.5 * c;
      const pulse = 1 + 0.12 * c * Math.sin(time * 40);
      if (rail.rings) for (let i = 0; i < rail.rings.length; i++) rail.rings[i].scale.setScalar(0.042 * pulse);
    }
    if (plasma.coreMat) plasma.coreMat.emissiveIntensity = 2.8 + 0.6 * Math.sin(time * 6);

    ctx.hud?.setCrosshairSpread?.(clamp(spreadV + speed / 20, 0, 1));
  }

  // ---------- public API ----------
  function update(dt) {
    if (!(dt > 0)) dt = 0;
    try {
      time += dt;
      handleSwitchInput();
      updateSwitch(dt);
      updateFiring(dt);
      updateStations();
      updateProjectiles(dt);
      updateViewmodel(dt);
    } catch (e) {
      if (errCount++ < 5) console.error('[weapons] update failed', e);
    }
  }

  function addAmmo(fraction = 0.5) {
    const f = Number.isFinite(fraction) ? Math.max(0, fraction) : 0;
    for (const w of list) {
      if (!w.owned || !Number.isFinite(w.maxAmmo)) continue; // ammo orbs only feed guns you own
      w.ammo = Math.min(w.maxAmmo, w.ammo + Math.round(w.maxAmmo * f));
    }
  }

  function reset() {
    for (const w of list) {
      w.owned = w.baseOwned;              // re-lock weapons 2-4
      w.ammo = w.owned ? w.startAmmo : 0; // and clear their ammo
      w.cooldownLeft = 0;
      w.flashT = 0;
      w.flash.visible = false;
      w.group.visible = false;
    }
    cancelRail();
    for (const p of projectiles) { p.active = false; p.mesh.visible = false; }
    switchPhase = 'idle'; switchT = 0; switchY = 0; switchTarget = 0; emptyTimer = 0;
    recoilZ = recoilPitch = viewKick = spreadV = 0;
    swayX = swayY = bobX = bobY = bobAmp = deathDrop = 0;
    index = 0;
    current = blaster;
    rig.visible = true;
    current.group.visible = true;
    ctx.hud?.setPrompt?.(null);           // no stale buy prompt across death / restart
    ctx.events.emit('weaponSwitch', { weapon: current });
  }

  return {
    list,
    get current() { return current; },
    get index() { return index; },
    update, switchTo, addAmmo, reset,
  };
}
