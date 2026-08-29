// player.js — first-person controller for Nebula Strike.
//
// Responsibilities: mouse look, WASD ground/air movement, jump (input buffer + coyote time), jetpack
// (hold Space while airborne, fuel with cut-out/re-engage hysteresis), the air dash (Shift press
// while airborne, V5), AABB collision against
// ctx.world.colliders (per-axis sweep & resolve, step-up ≤ 0.5 m, ground snap), jump pads, kill plane,
// health/fuel regen, the Aegis shield (absorb-then-spill + recharge), damage/death, and all camera "feel" (head bob, landing dip, strafe roll, FOV,
// damage shake, death slump).
//
// Only `three` is imported; every other module is reached through ctx at runtime.
import * as THREE from 'three';

// ---------------------------------------------------------------------------------------------
// Tuning
// ---------------------------------------------------------------------------------------------
const SENS = 0.0022;                                  // rad / px
const MAX_PITCH = THREE.MathUtils.degToRad(89);
const EYE_HEIGHT = 1.6, HEIGHT = 1.8, RADIUS = 0.4;   // player AABB = 0.8 × 1.8 × 0.8 (feet-anchored)

const GRAVITY = 28, TERMINAL = 55;
const WALK_SPEED = 9, SPRINT_SPEED = 13;
const GROUND_ACCEL = 60;                              // m/s² toward wish velocity
const GROUND_ACCEL_EXCESS = 30;                       // gentler when bleeding speed above target (landing momentum)
const GROUND_FRICTION = 12;                           // exponential damp lambda when no input
const AIR_ACCEL = 14, AIR_ACCEL_JET = 28;
const AIR_MAX_SPEED = 13;                             // horizontal cap in air unless already faster
const AIR_DRAG = 0.25;                                // tiny horizontal bleed in air

const JUMP_VY = 10.5, COYOTE_TIME = 0.12, JUMP_BUFFER = 0.15;
const JET_ACCEL = 48, JET_VY_CAP = 15, JET_DRAIN = 34, JET_REENGAGE_FUEL = 8;
const FUEL_REGEN_GROUND = 28, FUEL_REGEN_AIR = 10, FUEL_REGEN_DELAY = 0.35;
const MAX_FUEL_BASE = 100;                            // reset() capacity; raised in-run via grantFuelCap (V5)
const DASH_FUEL = 12, DASH_COOLDOWN = 0.35;           // V5 air dash (tuned): cheap + chainable in quick succession
const DASH_SPEED_MIN = 22, DASH_SPEED_BONUS = 6;      // horizontal speed becomes max(22, current + 6)
const DASH_VY = 3.5;                                  // upward kick on dash (m/s) — see the launch-angle note below
const DASH_FOV_PUNCH = 6;                             // deg added to the FOV target on dash, decays over ~0.3 s
const DASH_ROLL_KICK = THREE.MathUtils.degToRad(3.5); // camera roll kick in the dash direction
const HEALTH_REGEN_DELAY = 4, HEALTH_REGEN_RATE = 5;   // after 4 s without damage, +5 hp/s up to maxHealth (V4)
const SHIELD_REGEN_DELAY = 5, SHIELD_REGEN_RATE = 20;   // Aegis shield: refill 20/s after 5 s without ANY damage (V4, tuned down)

const STEP_HEIGHT = 0.5;                              // max riser the player walks up
const SNAP_DOWN = 0.55;                               // keep grounded across small drops (>= STEP_HEIGHT; stair risers are 0.45)
const SKIN = 0.001;                                   // epsilon gap left between player and colliders
const BROAD = 6;                                      // broadphase radius around the feet
const PAD_COOLDOWN = 0.4;

const FOV_BASE = 75, FOV_FAST = 84;
const STRAFE_ROLL = THREE.MathUtils.degToRad(1.5);
const DIP_K = 170, DIP_C = 16;                        // landing-dip spring stiffness / damping
const DEATH_TIME = 0.8;
const DEATH_ROLL = THREE.MathUtils.degToRad(25);
const DEATH_PITCH = 0.45;                             // rad, camera pitches down by this while slumping
const DEATH_EYE = 0.55;                               // eye height at the end of the slump

// ---------------------------------------------------------------------------------------------
// Module-level scratch (no per-frame allocations)
// ---------------------------------------------------------------------------------------------
const _wish = new THREE.Vector3();
const _dashDir = new THREE.Vector3();
const _jetPos = new THREE.Vector3();
const _jetDir = new THREE.Vector3();
const nearby = [];            // colliders within BROAD of the feet this frame (rebuilt each update)
let nearbyCount = 0;

export function createPlayer(ctx) {
  const { camera, events, input, clamp, damp, lerp } = ctx;
  const padColor = new THREE.Color(ctx.PALETTE.cyan).multiplyScalar(3);
  const dustColor = new THREE.Color(0x9fb3c8).multiplyScalar(1.6);

  // ----- public object -----
  const P = {
    position: new THREE.Vector3(),        // eye (== camera.position after each update)
    feet: new THREE.Vector3(),            // physics-authoritative feet position
    velocity: new THREE.Vector3(),
    forward: new THREE.Vector3(0, 0, -1), // unit, horizontal
    right: new THREE.Vector3(1, 0, 0),
    yaw: 0, pitch: 0,
    health: 100, maxHealth: 100,
    shield: 0, maxShield: 0,              // Aegis shield (V4): 0 until bought at the shield station
    fuel: 100, maxFuel: 100,
    alive: true, onGround: false, jetActive: false, sprinting: false,
    jetIntensity: 0,                      // 0..1 smoothed (extra, handy for weapons/HUD)
    radius: RADIUS, height: HEIGHT, eyeHeight: EYE_HEIGHT,
    get speed() { const v = P.velocity; return Math.sqrt(v.x * v.x + v.z * v.z); },
    update, takeDamage, heal, addFuel, grantShield, grantFuelCap, reset, revive, getAimRay,
  };

  // ----- private state -----
  let jumpBuffer = 0, coyote = 0, justJumped = false;
  let jetCutoff = false, regenDelay = 0;
  let sinceDamage = 999;
  let shieldCharging = false;   // true while the shield is actively refilling ('shieldCharge' fired once)
  let padCooldown = 0;
  let dashCooldown = 0;                    // V5 air dash cooldown timer
  let deathT = 0;
  // camera feel
  let bobPhase = 0, bobAmp = 0;
  let dipY = 0, dipVel = 0;
  let roll = 0, rollTarget = 0;
  let stepSmooth = 0;                      // eye offset that eases out after step-up / snap-down
  let shakeAmp = 0, shakeYaw = 0, shakePitch = 0;
  let fov = FOV_BASE;
  let dashFov = 0, dashRoll = 0;           // V5 dash feel: short-lived FOV punch + roll kick, both decay

  // =========================================================================================
  // Helpers
  // =========================================================================================
  function updateBasis() {
    const s = Math.sin(P.yaw), c = Math.cos(P.yaw);
    P.forward.set(-s, 0, -c);
    P.right.set(c, 0, -s);
  }

  function placeAtSpawn() {
    const s = ctx.world?.playerSpawn;
    if (s) P.feet.copy(s); else P.feet.set(0, 0, 0);
    P.feet.y += SKIN + 0.02;
    // Face away from the arena centre (out over the hub) unless spawning at the very centre.
    const d = Math.sqrt(P.feet.x * P.feet.x + P.feet.z * P.feet.z);
    const w = ctx.world;
    P.yaw = (w && typeof w.playerSpawnYaw === 'number') ? w.playerSpawnYaw : (d > 3 ? Math.atan2(-P.feet.x, -P.feet.z) : 0);
    P.pitch = 0;
    updateBasis();
  }

  // Gather colliders near the feet once per frame; every sweep/probe below iterates this list only.
  function gatherNearby() {
    nearbyCount = 0;
    const cols = ctx.world?.colliders;
    if (!cols) return;
    const f = P.feet;
    const x0 = f.x - BROAD, x1 = f.x + BROAD;
    const y0 = f.y - BROAD, y1 = f.y + BROAD + HEIGHT;
    const z0 = f.z - BROAD, z1 = f.z + BROAD;
    for (let i = 0, n = cols.length; i < n; i++) {
      const c = cols[i];
      if (!c || !c.min) continue;
      const mn = c.min, mx = c.max;
      if (mn.x > x1 || mx.x < x0 || mn.y > y1 || mx.y < y0 || mn.z > z1 || mx.z < z0) continue;
      nearby[nearbyCount++] = c;
    }
  }

  // Player AABB at feet (x, y, z) vs one collider (strict overlap so touching = no hit).
  function overlapsBox(c, x, y, z) {
    return x - RADIUS < c.max.x && x + RADIUS > c.min.x &&
           y < c.max.y && y + HEIGHT > c.min.y &&
           z - RADIUS < c.max.z && z + RADIUS > c.min.z;
  }

  function overlapAt(x, y, z) {
    for (let i = 0; i < nearbyCount; i++) if (overlapsBox(nearby[i], x, y, z)) return nearby[i];
    return null;
  }

  // Resolve the player out of any collider along one horizontal axis ('x' | 'z') after moving by
  // `delta`. Returns the last blocking collider or null.
  function sweepHorizontal(key, delta) {
    const f = P.feet;
    let hit = null;
    for (let pass = 0; pass < 2; pass++) {
      let any = false;
      for (let i = 0; i < nearbyCount; i++) {
        const c = nearby[i];
        if (!overlapsBox(c, f.x, f.y, f.z)) continue;
        any = true; hit = c;
        if (delta > 0) f[key] = c.min[key] - RADIUS - SKIN;
        else if (delta < 0) f[key] = c.max[key] + RADIUS + SKIN;
        else {
          // Not moving on this axis yet overlapping (spawned inside?) — push out the short way.
          const a = (f[key] + RADIUS) - c.min[key], b = c.max[key] - (f[key] - RADIUS);
          f[key] += a < b ? -(a + SKIN) : (b + SKIN);
        }
      }
      if (!any) break;
    }
    return hit;
  }

  // Blocked horizontally while grounded: if the blocker's top is ≤ STEP_HEIGHT above the feet and
  // the full intended position is clear at that height, pop up onto it (eye eases via stepSmooth).
  function tryStepUp(hit, targetX, targetZ) {
    const f = P.feet;
    const rise = hit.max.y - f.y;
    if (rise <= 0 || rise > STEP_HEIGHT + SKIN) return false;
    const ny = hit.max.y + SKIN;
    if (overlapAt(targetX, ny, targetZ)) return false;
    f.x = targetX; f.z = targetZ; f.y = ny;
    stepSmooth -= rise;
    return true;
  }

  // Vertical resolve after moving by dy. Returns 1 = landed on something, 2 = hit a ceiling, 0 = free.
  function sweepVertical(dy) {
    const f = P.feet;
    let result = 0;
    for (let pass = 0; pass < 2; pass++) {
      let any = false;
      for (let i = 0; i < nearbyCount; i++) {
        const c = nearby[i];
        if (!overlapsBox(c, f.x, f.y, f.z)) continue;
        any = true;
        if (dy < 0) { f.y = c.max.y + SKIN; result = 1; }
        else if (dy > 0) { f.y = c.min.y - HEIGHT - SKIN; if (result !== 1) result = 2; }
        else {
          const up = c.max.y - f.y, down = (f.y + HEIGHT) - c.min.y;
          if (up <= down) { f.y = c.max.y + SKIN; result = 1; }
          else { f.y = c.min.y - HEIGHT - SKIN; if (result !== 1) result = 2; }
        }
      }
      if (!any) break;
    }
    return result;
  }

  // Highest collider top directly under the feet within maxDrop (or -Infinity).
  function probeGround(maxDrop) {
    const f = P.feet;
    const x0 = f.x - RADIUS, x1 = f.x + RADIUS, z0 = f.z - RADIUS, z1 = f.z + RADIUS;
    const yHi = f.y + SKIN * 2, yLo = f.y - maxDrop;
    let best = -Infinity;
    for (let i = 0; i < nearbyCount; i++) {
      const c = nearby[i], top = c.max.y;
      if (top > yHi || top < yLo || top <= best) continue;
      if (x0 < c.max.x && x1 > c.min.x && z0 < c.max.z && z1 > c.min.z) best = top;
    }
    return best;
  }

  // Move by velocity*dt with per-axis collision (X, Z, then Y). Returns vy before the vertical resolve
  // (so the caller can compute landing impact speed).
  function moveAndCollide(dt, wasGround) {
    const f = P.feet, v = P.velocity;
    const canStep = wasGround && v.y <= 0.01;
    gatherNearby();

    const dx = v.x * dt;
    if (dx !== 0) {
      const tx = f.x + dx;
      f.x = tx;
      const hit = sweepHorizontal('x', dx);
      if (hit && !(canStep && tryStepUp(hit, tx, f.z))) v.x = 0;
    }
    const dz = v.z * dt;
    if (dz !== 0) {
      const tz = f.z + dz;
      f.z = tz;
      const hit = sweepHorizontal('z', dz);
      if (hit && !(canStep && tryStepUp(hit, f.x, tz))) v.z = 0;
    }

    const vyBefore = v.y;
    const dy = v.y * dt;
    f.y += dy;
    const res = sweepVertical(dy);
    P.onGround = false;
    if (res === 1) { P.onGround = true; v.y = 0; }
    else if (res === 2 && v.y > 0) v.y = 0;

    // Stay glued across tiny drops (stair descent, collider seams) — never right after a jump.
    if (!P.onGround && wasGround && !justJumped && v.y <= 0) {
      const top = probeGround(SNAP_DOWN);
      if (top > -Infinity) {
        const ny = top + SKIN;
        stepSmooth += f.y - ny;
        f.y = ny; v.y = 0; P.onGround = true;
      }
    }
    if (stepSmooth > 0.6) stepSmooth = 0.6; else if (stepSmooth < -0.6) stepSmooth = -0.6;
    return vyBefore;
  }

  function onLand(speed) {
    events.emit('playerLand', { speed });
    dipVel -= clamp(speed, 0, 35) * 0.1;
    if (speed > 6) ctx.audio?.play?.('land', { volume: clamp(speed / 25, 0.35, 1), pitch: 1 - Math.min(speed, 30) * 0.006 });
    if (speed > 14) shakeAmp = Math.min(0.07, shakeAmp + 0.008);
    if (speed > 10) {
      ctx.particles?.emit?.({ pos: P.feet, count: 10, spread: 1, speed: 3, life: 0.4, size: 0.25, color: dustColor, drag: 2 });
    }
  }

  function checkJumpPads() {
    const pads = ctx.world?.jumpPads;
    if (!pads || padCooldown > 0 || !P.alive) return;
    const f = P.feet, v = P.velocity;
    for (let i = 0, n = pads.length; i < n; i++) {
      const pad = pads[i], p = pad && pad.position;
      if (!p) continue;
      const r = pad.radius ?? 2;
      const ddx = f.x - p.x, ddz = f.z - p.z;
      if (ddx * ddx + ddz * ddz > r * r) continue;
      if (Math.abs(f.y - p.y) >= 0.6) continue;
      v.y = pad.impulse ?? 22;
      P.onGround = false;
      padCooldown = PAD_COOLDOWN;
      coyote = 0; jumpBuffer = 0; jetCutoff = false;
      dipVel += 0.6;
      ctx.audio?.play?.('jumpPad', { pos: p });
      ctx.particles?.emit?.({ pos: p, count: 30, spread: 0.6, speed: 9, life: 0.6, size: 0.35, color: padColor, gravity: -12, sizeEnd: 0 });
      break;
    }
  }

  function die() {
    if (!P.alive) return;
    P.alive = false;
    P.health = 0;
    P.jetActive = false;
    P.sprinting = false;
    deathT = 0;
    events.emit('playerDied');
    ctx.audio?.play?.('die');
    ctx.audio?.setJet?.(0);
  }

  // =========================================================================================
  // Camera
  // =========================================================================================
  function updateCamera(dt) {
    const f = P.feet;
    const speed = P.speed;

    // Head bob: only on the ground while moving; amplitude eases in/out, phase advances with speed.
    const bobTarget = (P.alive && P.onGround && speed > 0.4) ? clamp(speed / WALK_SPEED, 0, 1.4) : 0;
    bobAmp = damp(bobAmp, bobTarget, bobTarget > bobAmp ? 8 : 12, dt);
    if (bobTarget > 0) bobPhase += dt * Math.PI * 2 * (0.9 + speed * 0.16);   // ≈2.3 Hz stride at walk
    if (bobPhase > 1e4) bobPhase -= 1e4;
    const bobY = Math.sin(bobPhase * 2) * 0.03 * bobAmp;
    const bobX = Math.sin(bobPhase) * 0.02 * bobAmp;

    // Landing dip: damped spring on the eye height.
    dipVel += (-DIP_K * dipY - DIP_C * dipVel) * dt;
    dipY = clamp(dipY + dipVel * dt, -0.45, 0.15);

    // Step-up / snap-down smoothing, strafe roll (+ decaying dash roll kick, V5).
    stepSmooth = damp(stepSmooth, 0, 15, dt);
    dashRoll = damp(dashRoll, 0, 10, dt);
    if (Math.abs(dashRoll) < 1e-4) dashRoll = 0;
    roll = damp(roll, rollTarget + dashRoll, 9, dt);

    // Damage shake: small random angular offset that decays.
    if (shakeAmp > 0.0004) {
      shakeYaw = (Math.random() * 2 - 1) * shakeAmp;
      shakePitch = (Math.random() * 2 - 1) * shakeAmp;
      shakeAmp = damp(shakeAmp, 0, 10, dt);
    } else { shakeAmp = 0; shakeYaw = 0; shakePitch = 0; }

    // Death slump: roll + pitch down + eye drops over DEATH_TIME.
    let eyeH = EYE_HEIGHT, deathRoll = 0, deathPitch = 0;
    if (!P.alive) {
      const t = clamp(deathT / DEATH_TIME, 0, 1);
      const e = t * t * (3 - 2 * t);
      eyeH = lerp(EYE_HEIGHT, DEATH_EYE, e);
      deathRoll = DEATH_ROLL * e;
      deathPitch = -DEATH_PITCH * e;
    }

    camera.position.set(
      f.x + P.right.x * bobX,
      f.y + eyeH + stepSmooth + dipY + bobY,
      f.z + P.right.z * bobX,
    );
    camera.rotation.set(
      clamp(P.pitch + deathPitch, -MAX_PITCH, MAX_PITCH) + shakePitch,
      P.yaw + shakeYaw,
      roll + deathRoll,
    );
    P.position.copy(camera.position);

    // FOV: widen while sprinting or jetting (damped). The dash punch (V5) is a purely additive,
    // self-decaying term — the sprint/jet target logic is untouched, so landing a dash while still
    // holding Shift simply hands over to the normal sprint target with no glitch.
    dashFov = damp(dashFov, 0, 10, dt);
    if (dashFov < 0.01) dashFov = 0;
    const fovTarget = ((P.alive && (P.jetActive || P.sprinting)) ? FOV_FAST : FOV_BASE) + dashFov;
    fov = damp(fov, fovTarget, 6, dt);
    if (Math.abs(camera.fov - fov) > 0.01) { camera.fov = fov; camera.updateProjectionMatrix(); }
  }

  // =========================================================================================
  // Update
  // =========================================================================================
  function update(dt) {
    if (!(dt > 0)) return;
    if (dt > 0.1) dt = 0.1;
    const f = P.feet, v = P.velocity;

    // Safety net: never let a NaN poison the simulation.
    if (!Number.isFinite(f.x + f.y + f.z + v.x + v.y + v.z)) { v.set(0, 0, 0); placeAtSpawn(); }

    const active = P.alive && input.locked;     // no input while unlocked or dead
    const wasGround = P.onGround;
    sinceDamage += dt;
    if (padCooldown > 0) padCooldown -= dt;
    if (dashCooldown > 0) dashCooldown -= dt;
    if (!P.alive) deathT += dt;

    // ---- look ----
    if (active) {
      P.yaw -= input.mouse.dx * SENS;
      P.pitch = clamp(P.pitch - input.mouse.dy * SENS, -MAX_PITCH, MAX_PITCH);
      if (P.yaw > Math.PI) P.yaw -= Math.PI * 2; else if (P.yaw < -Math.PI) P.yaw += Math.PI * 2;
    }
    updateBasis();

    // ---- wish direction (WASD relative to yaw) ----
    let fw = 0, st = 0;
    if (active) {
      if (input.isDown('KeyW')) fw += 1;
      if (input.isDown('KeyS')) fw -= 1;
      if (input.isDown('KeyD')) st += 1;
      if (input.isDown('KeyA')) st -= 1;
    }
    _wish.set(P.forward.x * fw + P.right.x * st, 0, P.forward.z * fw + P.right.z * st);
    const wl = _wish.length();
    const hasWish = wl > 1e-6;
    if (hasWish) _wish.divideScalar(wl);
    rollTarget = -st * STRAFE_ROLL;
    P.sprinting = active && hasWish && input.isDown('ShiftLeft');

    // ---- gravity (applied before jump/jet so launch velocities are exact) ----
    v.y -= GRAVITY * dt;
    if (v.y < -TERMINAL) v.y = -TERMINAL;

    // ---- jump: buffered press + coyote time ----
    if (active && input.justPressed('Space')) jumpBuffer = JUMP_BUFFER;
    else if (jumpBuffer > 0) jumpBuffer -= dt;
    if (P.onGround) coyote = COYOTE_TIME; else if (coyote > 0) coyote -= dt;
    justJumped = false;
    if (P.alive && jumpBuffer > 0 && (P.onGround || coyote > 0)) {
      v.y = Math.max(v.y, JUMP_VY);
      P.onGround = false;
      coyote = 0; jumpBuffer = 0; justJumped = true;
      events.emit('playerJump', { speed: JUMP_VY });
      ctx.audio?.play?.('jump', { volume: 0.7 });
    }

    // ---- jetpack: airborne + Space held + fuel, with cut-out hysteresis ----
    if (P.onGround || P.fuel >= JET_REENGAGE_FUEL) jetCutoff = false;
    const holdJet = active && !P.onGround && !justJumped && input.isDown('Space');
    P.jetActive = holdJet && P.fuel > 0 && !jetCutoff;
    if (P.jetActive) {
      P.fuel -= JET_DRAIN * dt;
      if (P.fuel <= 0) { P.fuel = 0; jetCutoff = true; }
      if (v.y < JET_VY_CAP) v.y = Math.min(v.y + JET_ACCEL * dt, JET_VY_CAP);
      regenDelay = FUEL_REGEN_DELAY;
    } else {
      regenDelay -= dt;
      if (regenDelay <= 0 && P.fuel < P.maxFuel) {
        P.fuel = Math.min(P.maxFuel, P.fuel + (P.onGround ? FUEL_REGEN_GROUND : FUEL_REGEN_AIR) * dt);
      }
    }

    // ---- updrafts (V12 Basin Assault): rising columns give free vertical accel ----
    // While airborne inside any world.updrafts column (horizontal dist < radius, feet below topY):
    // upward accel `strength`, capped at the jet's vertical speed cap. Runs after the jet block so
    // the two stack under the same JET_VY_CAP; costs no fuel. Inert when the array is absent/empty
    // (survival's world exposes none) and outside story mode. Zero allocations — scalar math only.
    const updrafts = ctx.world?.updrafts;
    if (updrafts && updrafts.length > 0 && P.alive && !P.onGround && ctx.state?.mode === 'story') {
      for (let i = 0, n = updrafts.length; i < n; i++) {
        const u = updrafts[i];
        if (!u) continue;
        const ux = f.x - u.x, uz = f.z - u.z, ur = u.radius;
        if (!(ux * ux + uz * uz < ur * ur)) continue;   // outside the column (or bad radius)
        if (!(f.y < u.topY)) continue;                  // above the column top
        if (v.y < JET_VY_CAP) v.y = Math.min(v.y + (u.strength ?? 22) * dt, JET_VY_CAP);
        break;                                          // columns don't stack with each other
      }
    }

    // ---- jetpack air dash (V5): Shift PRESS while airborne only ----
    // Ground sprint keeps reading isDown above; a Shift held over from sprinting never dashes
    // (justPressed fires only on the frame the key goes down). Dashing does not touch the jet.
    // (!justJumped: a Shift pressed on the very frame a jump fires happened while grounded — sprint intent,
    // not a dash; without the guard it would burn fuel and halve the fresh jump's launch velocity.)
    if (active && !P.onGround && !justJumped && input.justPressed('ShiftLeft') && dashCooldown <= 0) {
      if (P.fuel >= DASH_FUEL) {
        // Direction: WASD wish (horizontal, camera-relative); no movement key → horizontal facing.
        _dashDir.copy(hasWish ? _wish : P.forward);
        _dashDir.y = 0;
        const dLen = _dashDir.length();
        if (dLen > 1e-6) {
          _dashDir.divideScalar(dLen);
          const horiz = Math.sqrt(v.x * v.x + v.z * v.z);
          const dashSpeed = Math.max(DASH_SPEED_MIN, horiz + DASH_SPEED_BONUS);  // never slows a faster player
          v.x = _dashDir.x * dashSpeed;
          v.z = _dashDir.z * dashSpeed;
          // Slight upward launch angle: never arc straight down out of a dash — downward momentum
          // becomes a small climb, upward momentum keeps half (jump→dash still feels launchy).
          v.y = Math.max(v.y * 0.5, DASH_VY);
          P.fuel -= DASH_FUEL;
          if (P.fuel <= 0) { P.fuel = 0; jetCutoff = true; }     // same depletion hysteresis as the jet drain
          regenDelay = FUEL_REGEN_DELAY;
          dashCooldown = DASH_COOLDOWN;
          // Feel: FOV punch + roll kick in the dash direction (decay in updateCamera).
          dashFov = DASH_FOV_PUNCH;
          dashRoll = -(_dashDir.x * P.right.x + _dashDir.z * P.right.z) * DASH_ROLL_KICK;
          // One-frame strong exhaust burst opposite the dash + sound.
          _jetPos.copy(f).addScaledVector(_dashDir, -0.3);
          _jetPos.y += 0.9;
          _jetDir.copy(_dashDir).negate();
          ctx.particles?.jet?.(_jetPos, _jetDir, 1);
          // jet() is rate-based (~2 particles in a single frame) — add a count-based burst so the
          // one-frame exhaust actually reads as a strong burst.
          _jetDir.multiplyScalar(12);
          ctx.particles?.emit?.({ pos: _jetPos, vel: _jetDir, count: 16, spread: 1.5, speed: 10, life: 0.3, size: 0.28, color: padColor, sizeEnd: 0 });
          ctx.audio?.play?.('dash');
        }
      } else {
        // Hard 18-fuel gate: quiet click, no partial dash. keepCharge tells audio.js this is not a
        // weapon dry-fire, so it must not fade a live Arc Rail charge whine (audio.js honors the flag).
        ctx.audio?.play?.('emptyClick', { volume: 0.3, keepCharge: true });
      }
    }

    // ---- horizontal acceleration ----
    if (P.onGround) {
      if (hasWish && P.alive) {
        const target = P.sprinting ? SPRINT_SPEED : WALK_SPEED;
        const cur = Math.sqrt(v.x * v.x + v.z * v.z);
        const along = v.x * _wish.x + v.z * _wish.z;
        // Bleed excess (landing) momentum more gently when still pushing in that direction.
        const accel = (cur > target + 0.5 && along > 0) ? GROUND_ACCEL_EXCESS : GROUND_ACCEL;
        let ddx = _wish.x * target - v.x, ddz = _wish.z * target - v.z;
        const dl = Math.sqrt(ddx * ddx + ddz * ddz), maxD = accel * dt;
        if (dl > maxD && dl > 0) { const s = maxD / dl; ddx *= s; ddz *= s; }
        v.x += ddx; v.z += ddz;
      } else {
        const fr = Math.exp(-GROUND_FRICTION * dt);
        v.x *= fr; v.z *= fr;
        if (v.x * v.x + v.z * v.z < 0.0025) { v.x = 0; v.z = 0; }
      }
    } else {
      if (hasWish && P.alive) {
        const accel = P.jetActive ? AIR_ACCEL_JET : AIR_ACCEL;
        const pre = Math.sqrt(v.x * v.x + v.z * v.z);
        v.x += _wish.x * accel * dt;
        v.z += _wish.z * accel * dt;
        const post = Math.sqrt(v.x * v.x + v.z * v.z);
        const cap = Math.max(AIR_MAX_SPEED, pre);          // preserve momentum if already faster
        if (post > cap && post > 0) { const s = cap / post; v.x *= s; v.z *= s; }
      }
      const dr = Math.exp(-AIR_DRAG * dt);
      v.x *= dr; v.z *= dr;
    }

    // ---- move & collide ----
    const vyBefore = moveAndCollide(dt, wasGround);
    if (P.onGround) P.jetActive = false;            // touchdown cuts the jet immediately
    if (P.onGround && !wasGround) onLand(Math.max(0, -vyBefore));

    // ---- jump pads, kill plane ----
    checkJumpPads();
    const killY = ctx.world?.killY ?? -30;
    if (P.alive && f.y < killY) { P.health = 0; die(); }
    if (!P.alive && f.y < killY - 150) v.set(0, 0, 0);   // dead and long gone: stop integrating

    // ---- health regen ----
    if (P.alive && sinceDamage >= HEALTH_REGEN_DELAY && P.health < P.maxHealth) {
      P.health = Math.min(P.maxHealth, P.health + HEALTH_REGEN_RATE * dt);
    }

    // ---- shield recharge (no shield logic at all while maxShield is 0) ----
    if (P.alive && P.maxShield > 0 && sinceDamage >= SHIELD_REGEN_DELAY && P.shield < P.maxShield) {
      if (!shieldCharging) {
        shieldCharging = true;
        ctx.audio?.play?.('shieldCharge', { volume: 0.8 });
      }
      P.shield = Math.min(P.maxShield, P.shield + SHIELD_REGEN_RATE * dt);
      if (P.shield >= P.maxShield) {
        P.shield = P.maxShield;
        shieldCharging = false;
        events.emit('shieldFull');
      }
    }

    // ---- camera ----
    updateCamera(dt);

    // ---- jet exhaust fx + audio (every frame; intensity 0 when off) ----
    const jetTarget = P.jetActive ? (P.fuel < 12 ? 0.55 + 0.45 * Math.random() : 1) : 0;
    P.jetIntensity = damp(P.jetIntensity, jetTarget, P.jetActive ? 14 : 7, dt);
    if (P.jetIntensity < 0.01) P.jetIntensity = 0;
    ctx.audio?.setJet?.(P.jetIntensity);
    if (P.jetIntensity > 0.02) {
      _jetPos.copy(f).addScaledVector(P.forward, -0.35);
      _jetPos.y += 0.75;
      _jetDir.copy(P.forward).multiplyScalar(-0.35);
      _jetDir.y = -1;
      _jetDir.normalize();
      ctx.particles?.jet?.(_jetPos, _jetDir, P.jetIntensity);
    }
  }

  // =========================================================================================
  // Public methods
  // =========================================================================================
  function takeDamage(amount, fromPos = null) {
    amount = +amount;
    if (!P.alive || !(amount > 0)) return;
    shieldCharging = false;                // any damage interrupts an active recharge (re-arms 'shieldCharge')

    // ---- Aegis shield: absorb first, spill the excess into health (Borderlands behaviour). ----
    if (P.maxShield > 0 && P.shield > 0) {
      const absorbed = Math.min(P.shield, amount);
      P.shield -= absorbed;
      amount -= absorbed;
      sinceDamage = 0;                     // shared timer: shield hits also delay health regen + recharge
      events.emit('shieldDamaged', { amount: absorbed, remaining: P.shield });
      ctx.audio?.play?.('shieldHit', { volume: clamp(0.5 + absorbed / 40, 0.5, 1) });
      if (P.shield <= 0) {
        P.shield = 0;
        events.emit('shieldBroken');
        ctx.audio?.play?.('shieldBreak');
      }
      if (!(amount > 0)) return;           // fully absorbed — no health damage this hit
    }

    // ---- health portion (unchanged — hud damage flash reads playerDamaged) ----
    const prevHealth = P.health;
    P.health -= amount;
    sinceDamage = 0;
    shakeAmp = Math.min(0.07, shakeAmp + 0.012 + clamp(amount / 40, 0, 1) * 0.03);
    const died = P.health <= 0;
    if (died) P.health = 0;
    events.emit('playerDamaged', { amount, from: fromPos || null, health: P.health });
    if (died) { die(); return; }
    ctx.audio?.play?.('hurt', { volume: clamp(0.5 + amount / 40, 0.5, 1) });
    // Audible low-health warning: fires once per downward crossing (regen/heal re-arms it).
    const LOW_HP = 30, CRIT_HP = 15;         // match hud.js 'low' threshold / faster pulse
    if ((prevHealth >= LOW_HP && P.health < LOW_HP) || (prevHealth >= CRIT_HP && P.health < CRIT_HP)) {
      ctx.audio?.play?.('shieldLow', { volume: 0.9 });
    }
  }

  function heal(n) {
    n = +n;
    if (!(n > 0) || !P.alive) return;
    P.health = Math.min(P.maxHealth, P.health + n);
  }

  // Buy/upgrade the Aegis shield: capacity is the new TOTAL; always fills to full.
  function grantShield(capacity) {
    capacity = +capacity;
    if (!(capacity > 0)) return;
    P.maxShield = capacity;
    P.shield = capacity;
    shieldCharging = false;
  }

  // Buy a jet tank upgrade (V5): newTotal is the new CAPACITY; always refills to full
  // (same pattern as grantShield).
  function grantFuelCap(newTotal) {
    newTotal = +newTotal;
    if (!(newTotal > 0)) return;
    P.maxFuel = newTotal;
    P.fuel = newTotal;
    jetCutoff = false;
  }

  function addFuel(n) {
    n = +n;
    if (!(n > 0)) return;
    P.fuel = Math.min(P.maxFuel, P.fuel + n);
    if (P.fuel >= JET_REENGAGE_FUEL) jetCutoff = false;
  }

  function reset() {
    P.health = P.maxHealth;
    P.shield = 0; P.maxShield = 0; shieldCharging = false;   // shield is re-bought each run
    P.maxFuel = MAX_FUEL_BASE;             // jet tank upgrades are re-bought each run (V5)
    P.fuel = P.maxFuel;
    P.alive = true;
    P.velocity.set(0, 0, 0);
    P.onGround = false; P.jetActive = false; P.sprinting = false; P.jetIntensity = 0;
    jumpBuffer = 0; coyote = 0; justJumped = false;
    jetCutoff = false; regenDelay = 0; sinceDamage = 999; padCooldown = 0; deathT = 0;
    dashCooldown = 0; dashFov = 0; dashRoll = 0;
    bobPhase = 0; bobAmp = 0; dipY = 0; dipVel = 0; roll = 0; rollTarget = 0;
    stepSmooth = 0; shakeAmp = 0; shakeYaw = 0; shakePitch = 0;
    placeAtSpawn();
    camera.rotation.order = 'YXZ';
    fov = FOV_BASE;
    camera.fov = FOV_BASE;
    camera.updateProjectionMatrix();
    updateCamera(0.016);                   // put the camera in place for the very first frame
    ctx.audio?.setJet?.(0);
    events.emit('playerRespawn');
  }

  // V13 §6 — respawn with lives remaining (story mode). Refills health/shield/fuel to their CURRENT
  // maxima and repositions at the spawn, but KEEPS maxShield/maxFuel (purchases persist across lives)
  // and touches no weapon state. Plays no sound itself — main.js owns the death/respawn messaging.
  function revive() {
    P.health = P.maxHealth;
    P.shield = P.maxShield;                // refill to whatever capacity was bought (0 if none)
    shieldCharging = false;
    P.fuel = P.maxFuel;
    P.alive = true;
    P.velocity.set(0, 0, 0);
    P.onGround = false; P.jetActive = false; P.sprinting = false; P.jetIntensity = 0;
    jumpBuffer = 0; coyote = 0; justJumped = false;
    jetCutoff = false; regenDelay = 0; sinceDamage = 999; padCooldown = 0;
    deathT = 0;                            // clears the death slump (alive again → slump terms are 0)
    dashCooldown = 0; dashFov = 0; dashRoll = 0;
    bobPhase = 0; bobAmp = 0; dipY = 0; dipVel = 0; roll = 0; rollTarget = 0;
    stepSmooth = 0; shakeAmp = 0; shakeYaw = 0; shakePitch = 0;
    placeAtSpawn();                        // feet at ctx.world.playerSpawn, facing per spawn yaw
    camera.rotation.order = 'YXZ';
    fov = FOV_BASE;
    camera.fov = FOV_BASE;
    camera.updateProjectionMatrix();
    updateCamera(0.016);                   // snap the camera cleanly out of the slump this frame
    ctx.audio?.setJet?.(0);
    events.emit('playerRespawn');
  }

  function getAimRay(out = new THREE.Ray()) {
    out.origin.copy(camera.position);
    camera.getWorldDirection(out.direction);
    return out;
  }

  // ----- factory-time setup (only earlier modules exist; world is allowed) -----
  camera.rotation.order = 'YXZ';
  placeAtSpawn();
  P.position.copy(P.feet).setY(P.feet.y + EYE_HEIGHT);

  return P;
}
