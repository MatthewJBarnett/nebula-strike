// pickups.js — pooled floating pickups (health / fuel / ammo / score).
//
// Each pickup is a Group: a spinning emissive core (icosahedron, or an elongated
// octahedron "crystal" for score) plus two thin glowing torus rings rotating on
// different axes. No lights — emissive only (bloom does the glow).
//
// Lifecycle of a pool slot:
//   FREE    → available for spawn()
//   ACTIVE  → visible in the world, bobbing/spinning, collectable
// Pickups come from enemy drops ONLY (V3 §4): no map-placed orbs, no respawning
// station pickups. Every pickup expires after DROP_LIFE seconds and blinks for
// the last BLINK_TIME seconds. Everything in update() is allocation-free.
import * as THREE from 'three';

const POOL_SIZE = 40;
const COLLECT_RADIUS = 1.7;
const COLLECT_R2 = COLLECT_RADIUS * COLLECT_RADIUS;
const DROP_LIFE = 25;       // s, enemy drops
const BLINK_TIME = 5;       // s, blink before expiry
const BLINK_HZ = 6;         // visibility toggles per second while blinking
const BOB_AMP = 0.25;
const BOB_SPEED = 2;
const POP_TIME = 0.3;       // scale-in time on spawn
const VALUE_SCORE = 250;
const VALUE_HEALTH = 35;
const VALUE_AMMO = 0.5;     // fraction of max ammo (weapons.addAmmo)

const FREE = 0, ACTIVE = 1;

// Module-level scratch (no per-frame allocations).
const _v = new THREE.Vector3();

export function createPickups(ctx) {
  const { scene, PALETTE } = ctx;

  // ---------- per-type shared resources (materials, fx colors, sounds) ----------
  const TYPES = {
    health: { color: 0x2eff62, sound: 'pickupHealth', value: VALUE_HEALTH },   // green (V2)
    fuel: { color: PALETTE.blue, sound: 'pickupFuel', value: 100 },            // blue 0x2f7bff (V2)
    ammo: { color: PALETTE.orange, sound: 'pickupAmmo', value: VALUE_AMMO },
    score: { color: PALETTE.gold, sound: 'pickupScore', value: VALUE_SCORE },
  };
  for (const key in TYPES) {
    const t = TYPES[key];
    t.name = key;
    t.coreMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(t.color).multiplyScalar(0.35),
      emissive: new THREE.Color(t.color),
      emissiveIntensity: 2.2,
      roughness: 0.3,
      metalness: 0.5,
      flatShading: true,
    });
    // Pure HDR glow ring: values > 1 so it blooms; not tone-mapped.
    t.ringMat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(t.color).multiplyScalar(2.6),
      toneMapped: false,
    });
    t.fxColor = new THREE.Color(t.color).multiplyScalar(3);
  }

  // ---------- shared geometry ----------
  const icoGeo = new THREE.IcosahedronGeometry(0.42, 0);
  const crystalGeo = new THREE.OctahedronGeometry(0.36, 0);
  crystalGeo.scale(1, 1.7, 1);
  const ringGeo = new THREE.TorusGeometry(0.72, 0.035, 8, 36);

  // ---------- pool ----------
  const root = new THREE.Group();
  root.name = 'pickups';
  scene.add(root);

  /** @type {Pickup[]} */
  const pool = [];
  /** @type {Pickup[]} active pickups only (swap-removed; public `list`) */
  const list = [];

  function makePickup(i) {
    const group = new THREE.Group();
    group.visible = false;

    // Core mesh — geometry/material are swapped per type on spawn.
    const core = new THREE.Mesh(icoGeo, TYPES.health.coreMat);
    group.add(core);

    const ring1 = new THREE.Mesh(ringGeo, TYPES.health.ringMat);
    ring1.rotation.x = Math.PI * 0.5;          // starts horizontal, spins about X
    group.add(ring1);

    const ring2 = new THREE.Mesh(ringGeo, TYPES.health.ringMat);
    ring2.rotation.y = Math.PI * 0.5;          // vertical, spins about Y
    ring2.scale.setScalar(0.82);
    group.add(ring2);

    root.add(group);

    return {
      id: i,
      state: FREE,
      type: 'health',
      def: TYPES.health,
      group,
      core,
      ring1,
      ring2,
      position: group.position,      // world position (root is at origin)
      baseY: 0,
      phase: (i * 0.618) * Math.PI * 2,   // desynchronised bob
      age: 0,
      life: DROP_LIFE,
      blinkOn: true,
    };
  }
  for (let i = 0; i < POOL_SIZE; i++) pool.push(makePickup(i));

  let time = 0;

  // ---------- helpers ----------
  function applyType(p, type) {
    const def = TYPES[type] || TYPES.score;
    p.type = def.name;
    p.def = def;
    p.core.geometry = def.name === 'score' ? crystalGeo : icoGeo;
    p.core.material = def.coreMat;
    p.ring1.material = def.ringMat;
    p.ring2.material = def.ringMat;
  }

  function activate(p, x, y, z) {
    p.state = ACTIVE;
    p.age = 0;
    p.baseY = y;
    p.position.set(x, y, z);
    p.group.scale.setScalar(0.001);
    p.group.visible = true;
    p.blinkOn = true;
    p.core.rotation.set(0, p.phase, 0);
    list.push(p);
  }

  function removeFromList(p) {
    const i = list.indexOf(p);
    if (i < 0) return;
    const last = list.length - 1;
    if (i !== last) list[i] = list[last];
    list.length = last;
  }

  function deactivate(p) {
    p.group.visible = false;
    removeFromList(p);
    p.state = FREE;
  }

  function findFree() {
    for (let i = 0; i < pool.length; i++) if (pool[i].state === FREE) return pool[i];
    // Pool exhausted: recycle the oldest active drop so spawns never fail silently.
    let oldest = null;
    for (let i = 0; i < list.length; i++) {
      const p = list[i];
      if (!oldest || p.age > oldest.age) oldest = p;
    }
    if (oldest) { deactivate(oldest); return oldest; }
    return null;
  }

  // ---------- collection ----------
  function collect(p) {
    const def = p.def;
    const player = ctx.player;
    const weapons = ctx.weapons;
    let value = def.value;

    try {
      switch (p.type) {
        case 'health':
          player?.heal?.(VALUE_HEALTH);
          break;
        case 'fuel':
          value = player?.maxFuel ?? 100;
          player?.addFuel?.(value);
          break;
        case 'ammo':
          weapons?.addAmmo?.(VALUE_AMMO);
          break;
        case 'score':
          value = VALUE_SCORE;   // main.js adds it to state.score on the 'pickup' event
          break;
      }
    } catch (e) {
      console.error('[pickups] effect failed', e);
    }

    // Copy the position so listeners that keep the payload aren't aliased to the pooled Vector3.
    const position = p.position.clone();
    ctx.events.emit('pickup', { type: p.type, value, position });
    ctx.audio?.play?.(def.sound, { volume: 0.9, pos: position });
    ctx.particles?.emit?.({
      pos: position, count: 26, spread: 1, speed: 6.5, life: 0.7, size: 0.32,
      color: def.fxColor, gravity: -3, drag: 2, sizeEnd: 0,
    });
    ctx.particles?.ring?.(position, def.fxColor, 2.2, 0.35);

    deactivate(p);
  }

  // ---------- public API ----------
  // Every spawned pickup is a timed drop (DROP_LIFE expiry); the old `respawn`
  // option is gone — enemy drops are the only source.
  function spawn(pos, type = 'score') {
    if (!pos) return null;
    const p = findFree();
    if (!p) return null;
    applyType(p, type);
    p.life = DROP_LIFE;
    const x = Number.isFinite(pos.x) ? pos.x : 0;
    const y = Number.isFinite(pos.y) ? pos.y : 0;
    const z = Number.isFinite(pos.z) ? pos.z : 0;
    activate(p, x, y, z);
    return p;
  }

  function clear() {
    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      p.state = FREE;
      p.group.visible = false;
      p.group.scale.setScalar(1);
    }
    list.length = 0;
  }

  // V3 §4: no map-placed orbs — round start just clears any leftover drops.
  function spawnInitial() {
    clear();
  }

  function update(dt) {
    if (!(dt > 0)) return;
    time += dt;

    const player = ctx.player;
    const canCollect = !!(player && player.alive && player.position && player.feet);
    const bobPhaseBase = time * BOB_SPEED;
    const blinkOn = Math.sin(time * Math.PI * 2 * BLINK_HZ) >= 0;

    for (let i = 0; i < pool.length; i++) {
      const p = pool[i];
      if (p.state !== ACTIVE) continue;

      p.age += dt;

      // Expiry.
      if (p.age >= p.life) { deactivate(p); continue; }

      // Scale-in pop with a slight overshoot.
      let s = 1;
      if (p.age < POP_TIME) {
        const t = p.age / POP_TIME;
        s = 1 + (1 - t) * Math.sin(t * Math.PI) * 0.35;
        s *= t;
        if (s < 0.001) s = 0.001;
      }
      p.group.scale.setScalar(s);

      // Bob + spin.
      p.position.y = p.baseY + Math.sin(bobPhaseBase + p.phase) * BOB_AMP;
      p.core.rotation.y += dt * 1.9;
      p.core.rotation.x += dt * 0.55;
      p.ring1.rotation.x += dt * 1.3;
      p.ring1.rotation.z += dt * 0.4;
      p.ring2.rotation.y += dt * 1.1;

      // Blink during the final seconds before the drop expires.
      if (p.life - p.age <= BLINK_TIME) {
        if (p.blinkOn !== blinkOn) { p.blinkOn = blinkOn; p.group.visible = blinkOn; }
      } else if (!p.group.visible) {
        p.group.visible = true;
      }

      // Collection test vs eye and feet.
      if (canCollect) {
        const pos = p.position;
        let d2 = _v.subVectors(player.position, pos).lengthSq();
        if (d2 > COLLECT_R2) d2 = _v.subVectors(player.feet, pos).lengthSq();
        if (d2 <= COLLECT_R2) collect(p);
      }
    }
  }

  return { list, update, spawn, spawnInitial, clear };
}
