# NEBULA STRIKE — Module Contract (read fully before writing any module)

A Doom-style arena FPS in the browser: **Three.js r170, ES modules, zero build step.**
Space-station arena floating in a colorful nebula; jetpack movement; waves of enemies.
Served with `python3 -m http.server`. Three.js comes from an import map (`three`, `three/addons/`).

## Ground rules (all modules)

- One file per module in `src/`. Export exactly one factory: `export function createX(ctx)`.
  The factory returns a plain object whose methods are listed in its contract below. Every module has `update(dt)`.
- `dt` is seconds, already clamped to ≤ 0.05. Never create your own render loop, scene, camera, or renderer.
- `import * as THREE from 'three'` at the top of your module (same instance as `ctx.THREE`).
- **Do not import other game modules.** Reach them via `ctx.<name>`. Creation order is
  `audio → particles → hud → sky → world → pickups → player → enemies → weapons`.
  Inside `update()` and any method called at runtime, every `ctx.*` module exists. Inside your *factory*, only
  modules created before yours exist — do not touch later ones there (register event listeners instead).
- Defensive access: if you call an optional helper, guard it (`ctx.audio?.play(...)`). Never throw from `update`.
- **No external assets.** No texture/model/audio files. Everything is procedural (geometry, CanvasTexture, shaders, WebAudio synthesis).
- Units are meters, Y is up. Gravity 28 m/s² (arcadey). Player eye height 1.6 m.
- Performance: target 60 fps on a laptop. No per-frame allocations in hot paths (reuse Vector3s — keep module-level scratch
  vectors). Pool meshes/particles. Keep draw calls sane (merge / InstancedMesh for repeated things).
- Guard against NaN (e.g. normalizing zero vectors). Clamp lengths.
- Rendering: HDR pipeline with bloom (`UnrealBloomPass`, threshold ≈ 1.0). Anything with emissive intensity ≥ ~1.5 glows.
  Use `MeshStandardMaterial` with `emissive` + `emissiveIntensity` for neon; `MeshBasicMaterial` with color values > 1
  (e.g. `new THREE.Color(2, 6, 8)`) for pure-glow things (bolts, beams). Additive blending for particles/beams.
- Shadows are on (`PCFSoftShadowMap`). Set `castShadow/receiveShadow` on significant solid geometry only.
- Style: neon sci-fi. Use `ctx.PALETTE` colors (cyan, magenta, orange, violet, lime, gold, red, blue, white).
- When done: run `bash tools/check.sh src/<yourfile>.js` (syntax check with JavaScriptCore). Fix anything it reports.

## Shared context object `ctx`

```js
ctx = {
  THREE, scene, camera, renderer, canvas, clock,
  input,      // see Input
  events,     // see Events
  state: { score, wave, kills, time, phase: 'start'|'playing'|'dead', paused },
  rand(),                 // seeded uniform [0,1)   (use for level gen; Math.random is fine for fx)
  randRange(a, b), randInt(a, b /*inclusive*/), randPick(array),
  clamp(x, a, b), lerp(a, b, t), damp(a, b, lambda, dt) /* frame-rate independent lerp */, smoothstep(a, b, x),
  PALETTE: { cyan:0x00f0ff, magenta:0xff2bd6, orange:0xff8a00, violet:0x8a4dff, lime:0xb4ff3a,
             gold:0xffd23f, red:0xff3355, blue:0x2f7bff, white:0xffffff },
  // modules (null until created, in this order):
  audio, particles, hud, sky, world, pickups, player, enemies, weapons
}
```

### Input (`ctx.input`)
```js
input.keys            // Set of KeyboardEvent.code currently held ('KeyW','Space','ShiftLeft','Digit1'…)
input.isDown(code)    // bool
input.justPressed(code)      // true only on the frame the key went down
input.buttons         // [left, middle, right] currently held
input.buttonJustPressed(i)   // true only on the frame pressed
input.mouse           // { dx, dy } pixels moved this frame (pointer-locked only)
input.wheel           // integer: +1 per notch down, -1 per notch up, accumulated this frame
input.locked          // pointer lock active
```

### Events (`ctx.events`)
`events.on(name, fn)`, `events.off(name, fn)`, `events.emit(name, payload)`. Listener errors are caught and logged.

| event | payload | emitted by |
|---|---|---|
| `gameStart` | — | main (new game / restart, after modules reset) |
| `playerDamaged` | `{ amount, from: Vector3\|null, health }` | player |
| `playerDied` | — | player |
| `playerRespawn` | — | player (on `reset()`) |
| `playerJump` / `playerLand` | `{ speed }` on land | player |
| `enemyDamaged` | `{ enemy, amount, point, killed }` | enemies |
| `enemyKilled` | `{ enemy, position: Vector3, scoreValue }` | enemies |
| `waveStart` | `{ wave, count }` | enemies (in `startWave`) |
| `waveClear` | `{ wave }` | enemies (when all spawned & all dead) |
| `pickup` | `{ type, value, position }` | pickups |
| `weaponSwitch` | `{ weapon }` | weapons |
| `weaponFired` | `{ weapon }` | weapons |
| `score` | `{ delta, total }` | main (owns `state.score`; listens to enemyKilled + pickup) |

---

## `audio.js` — `createAudio(ctx)`   (WebAudio, fully synthesized)

```js
{
  update(dt),
  resume(),                         // called by main on first user gesture; create/resume AudioContext lazily here
  play(name, { volume = 1, pitch = 1, pos = null } = {}),  // pos: Vector3 → distance attenuation + stereo pan
                                                          // relative to ctx.camera. Unknown names must NOT throw.
  setJet(intensity),                // 0..1 continuous jetpack loop (filtered noise + hum); 0 = silent. Called every frame.
  setAmbient(on),                   // slow evolving space pad, very quiet
  setMasterVolume(v),
}
```
Sound names to implement (distinct, punchy, short): `blaster` (zappy laser), `scatter` (boomy shotgun), `plasma` (low wobbly launch),
`railCharge` (rising whine ~0.6 s), `rail` (crack + shimmer), `emptyClick`, `switch`, `explosion`, `explosionBig`, `hitEnemy` (tick),
`kill` (satisfying chime), `hurt`, `die`, `pickupHealth`, `pickupFuel`, `pickupAmmo`, `pickupScore` (arpeggio), `enemyShoot`,
`enemyShootHeavy`, `seekerBeep`, `warpIn`, `waveStart` (fanfare), `waveClear`, `jump`, `land`, `jumpPad`, `shieldLow` (warning).
Randomize pitch slightly per play. Cap simultaneous voices (~24) to avoid clipping; master compressor. Never throw if the
context isn't running yet (queue nothing, just return).

## `particles.js` — `createParticles(ctx)`

CPU-simulated, GPU-drawn via ONE `THREE.Points` (additive, vertex colors, per-particle size, soft round sprite from a
CanvasTexture) with a pool of ~6000; plus small pools for beams (stretched boxes/planes, additive), rings (expanding
torus/ring planes) and point-light flashes (max 6 simultaneous `PointLight`s, pooled — lights are expensive).

```js
{
  update(dt),
  emit({ pos, vel = null, count = 10, spread = 1 /*random dir magnitude*/, speed = 5, life = 0.8, size = 0.3,
         color, colorEnd = null, gravity = 0, drag = 0, sizeEnd = 0 }),
  explode(pos, color, scale = 1),        // burst + flash + ring + embers. scale 1 ≈ drone death, 3 ≈ sentinel
  sparks(pos, normal, color),            // impact sparks bouncing off surface normal
  jet(pos, dir, intensity),              // jetpack exhaust, call every frame while thrusting (dir = exhaust direction)
  trail(pos, color, size = 0.25),        // single puff (for projectile trails)
  beam(from, to, color, width = 0.08, life = 0.12),   // additive beam fading out
  ring(pos, color, radius = 3, life = 0.4),           // expanding shockwave ring (faces camera or lies flat — your call)
  flash(pos, color, intensity = 8, life = 0.15, distance = 25),  // pooled point light flash
  warp(pos, color)                       // enemy warp-in effect (converging particles + ring)
}
```
Particle colors should be HDR (multiply by 2–4) so they bloom. Particles must not collide with anything (cheap).

## `hud.js` — `createHUD(ctx)`

DOM overlay inside `#hud` (exists in `index.html`, `pointer-events:none`). Build all in-game HUD elements in the factory.
The start / pause / game-over overlays already exist in `index.html` (`#overlay` with children `#screen-start`,
`#screen-paused`, `#screen-dead`); you control their visibility and fill in stats. Main handles clicks on `#overlay`.

```js
{
  update(dt),
  hitMarker(kill),                 // crosshair hit marker; kill = bigger/red with sound cue handled elsewhere
  damageFlash(fromDir = null),     // red vignette pulse; optional directional indicator
  message(text, duration = 2.5, sub = ''),  // big centered message (wave start/clear)
  toast(text),                     // small bottom message (pickups)
  setCrosshairSpread(t),           // 0..1 widens crosshair (weapons call this)
  showStart(), showPaused(), showGameOver(), hideOverlays()
}
```
Shows: health bar (color shifts to red when low + pulsing warning), jet fuel bar (segmented, cyan), weapon name + ammo
(∞ for blaster), score, wave number, enemies remaining (`ctx.enemies.aliveCount()`), crosshair (dynamic spread), low-health
vignette, damage direction indicators, rail charge meter (`ctx.weapons.current.charge` 0..1 when defined), FPS counter
(small, corner). Listens to events: `playerDamaged` → damageFlash; `waveStart`/`waveClear` → message; `pickup` → toast;
`weaponSwitch` → brief weapon banner. Only touch the DOM when values change (cache last values). Style: sleek sci-fi,
thin lines, cyan/magenta accents, `Orbitron`-like look using system fonts (no webfonts): e.g.
`font-family: "Avenir Next", "Helvetica Neue", Arial, sans-serif; letter-spacing: 0.12em; text-transform: uppercase`.
Game-over screen must show score, kills, wave (fill `#stat-score`, `#stat-kills`, `#stat-wave`).

## `sky.js` — `createSky(ctx)`   ← the showcase; make it spectacular

```js
{
  update(dt),
  mesh,
  sunDirection: THREE.Vector3,   // unit vector FROM origin TOWARD the sun (main aims the DirectionalLight along it)
  sunColor: THREE.Color,
}
```
A large sphere (radius 3000, `BackSide`), `ShaderMaterial`, `depthWrite:false`, `fog:false`, `frustumCulled:false`,
`renderOrder:-1`; re-centered on `ctx.camera.position` every update. Fragment shader must render, from the view
direction (world space), all of: (1) deep-space gradient; (2) multi-octave FBM **nebula** with 3–4 vivid color bands
(magenta/violet/cyan/orange — colorful, not muddy) with bright HDR cores (values up to ~2.0) and dark dust lanes; (3)
two star layers (hash-based, different densities, twinkle over time, a few larger colored stars with cross glints);
(4) a galactic band (dense faint stars + haze) tilted across the sky; (5) a **ringed gas giant** (banded, lit from the sun
direction with terminator, rings with shadow gap, casting shadow on planet is optional) occupying ~25° of sky; (6) a
smaller cratered **moon**; (7) the **sun**: hot disc (HDR ~8) + corona + lens-style glow; (8) slow aurora-like drifting
streaks near the horizon; (9) very slow overall drift/rotation (`time` uniform). Avoid visible tiling/banding; use a
bit of dithering. Use `precision highp float`. Keep the fragment shader reasonably cheap (one fullscreen-ish pass — ok).
`sunDirection` must match where the sun is drawn. Choose something like `normalize(0.45, 0.38, -0.8)`.

## `world.js` — `createWorld(ctx)`   ("Halcyon Station")

```js
{
  group,                         // THREE.Group added to scene
  colliders: THREE.Box3[],       // world-space AABBs for ALL solid geometry (player + projectiles collide with these)
  playerSpawn: Vector3,          // FEET position on the hub
  enemySpawns: Vector3[],        // ≥ 12 points in open air around/above the arena, various heights (8–70 m)
  pickupSpots: Vector3[],        // ≥ 14 points 1 m above platform tops, spread across heights (reward jetpack use)
  turretSpots: Vector3[],        // ≥ 6 points ON platform tops (feet level) for stationary turrets
  jumpPads: [{ position: Vector3 /*top surface*/, radius, impulse /*m/s upward*/ }],  // ≥ 4 glowing boost pads
  bounds: THREE.Box3,            // soft arena bounds for enemies (≈ ±110 m horizontally, y 0..90)
  killY: number,                 // -30: below this the player dies
  update(dt),                    // animate decor (spinning rings, holo panels, strip-light pulses)
  raycast(origin, dir /*unit*/, maxDist) -> { point, normal, distance } | null,  // nearest collider hit
  pointInSolid(p) -> bool,
  pushOut(p, radius, out = new Vector3()) -> out,  // sum of push-out vectors from colliders within `radius`
}
```
Layout (verticality is the point — the jetpack must matter):
- Central hub: disc radius ~26 at y=0 with a glowing rim ring, concentric floor trim, a few pillars/cover crates.
- A **central spire** rising to ~70 m with 3 catwalk rings (y≈20, 40, 60) and a beacon on top.
- 7–9 satellite platforms at distances 45–95 m, heights 6–50 m, varied sizes (8–18 m), some connected by bridges /
  stair-steps (stacked boxes, ≤0.5 m risers) so ground movement is possible but jetpack is faster.
- 10+ floating crystal asteroids (collidable via 1–2 boxes each) at y 10–65, emissive crystal shards on them.
- Railings (thin boxes), arches (non-colliding decor ok), antenna masts, energy conduits (emissive strips), holographic
  panels (animated emissive, no collision), 2 large slowly-rotating ring structures (decor).
- Jump pads on several platforms (glowing cyan discs, pulsing) — `impulse` ≈ 22.
- Everything a player can stand on MUST have a collider. Colliders are AXIS-ALIGNED boxes only (no rotation) — build the
  level from axis-aligned boxes/cylinders so collision matches visuals; decor may be rotated if non-colliding.
Materials: dark metal (`#1b2030`, metalness .85, roughness .35) with colored emissive trims (cyan/magenta/orange),
procedural CanvasTexture grid/panel pattern on floors, crystals (`MeshPhysicalMaterial`, emissive violet/cyan,
transmission optional). Use `InstancedMesh` for repeated railings/crystal shards. Keep total draw calls < ~500.

## `pickups.js` — `createPickups(ctx)`

```js
{ list, update(dt), spawn(pos, type, { respawn = false } = {}), spawnInitial(), clear() }
// type: 'health' (+35 hp) | 'fuel' (fuel → max) | 'ammo' (weapons.addAmmo(0.5)) | 'score' (+250)
```
`spawnInitial()` clears then places a mix on `ctx.world.pickupSpots` (respawn 20 s after collection). Enemy drops
(`respawn:false`) vanish after 25 s (blink last 5 s). Visual: floating, bobbing, spinning emissive icosahedron/capsule
with a rotating ring, color by type (health lime, fuel cyan, ammo orange, score gold). Collect when within 1.7 m of
`ctx.player.position` OR `ctx.player.feet`. Apply effect via player/weapons, then `ctx.events.emit('pickup', {...})`,
`ctx.audio.play('pickup…')`, `ctx.particles.emit(...)`. Pooled/cheap.

## `player.js` — `createPlayer(ctx)`

```js
{
  position: Vector3,     // EYE position (== ctx.camera.position each frame)
  feet: Vector3,         // position - (0, eyeHeight, 0), kept in sync
  velocity: Vector3,
  yaw, pitch,
  health, maxHealth = 100, fuel, maxFuel = 100, alive, onGround, jetActive, sprinting,
  radius = 0.4, height = 1.8, eyeHeight = 1.6,
  update(dt), takeDamage(amount, fromPos = null), heal(n), addFuel(n), reset(),
  getAimRay(out = new THREE.Ray()) -> Ray,   // origin = eye, dir = camera forward
  forward: Vector3 (unit, horizontal), right: Vector3,
}
```
Feel (tune for fun): mouse look sensitivity 0.0022 rad/px (pitch clamped ±89°). WASD, `ShiftLeft` sprint (ground 9 → 13 m/s,
accel fast, friction snappy). `Space`: jump (vy 10.5) with coyote time 0.12 s and 0.15 s input buffer; **holding Space while
airborne fires the jetpack**: upward accel ~48 m/s² (net > gravity), vertical speed capped at 15, fuel drain 34/s, plus air
control accel boosted while thrusting. Fuel regen: 28/s on ground, 10/s in air when not thrusting, after 0.35 s delay.
Gravity 28, terminal velocity 55. `KeyQ`/`KeyE` or `ControlLeft`: optional dash — skip unless trivial.
Collision: player AABB (0.8 × 1.8 × 0.8) vs `ctx.world.colliders`, per-axis move & resolve (X, Z, then Y), step-up ≤ 0.5 m,
ground detection via Y-resolution. Jump pads: when feet within pad radius and |feet.y − pad.position.y| < 0.6 → vy = impulse,
`audio.play('jumpPad')`, particle burst. Below `world.killY` → instant death.
Camera: set `ctx.camera.position` = eye, rotation from yaw/pitch (YXZ order), head bob on ground (subtle), landing dip,
strafe roll (±1.5°), FOV 75 → 84 while sprinting/jetting (damped), small shake on damage. Jet exhaust: call
`ctx.particles.jet(pos, dir, intensity)` (pos ≈ behind & below eye) and `ctx.audio.setJet(intensity)` every frame
(intensity 0 when off). Damage: `health -= amount`, emit `playerDamaged`, `audio.play('hurt')`; at 0 → `alive=false`,
emit `playerDied`, `audio.play('die')`, slump camera. Regen: +4 hp/s after 6 s without damage (up to 60).
`reset()`: full health/fuel, position = `world.playerSpawn` feet, velocity 0, emit `playerRespawn`.
Do not move when `!ctx.input.locked`.

## `enemies.js` — `createEnemies(ctx)`

```js
{
  list: Enemy[], update(dt),
  startWave(n), clear(), aliveCount(),
  raycast(ray, maxDist) -> { enemy, point, distance, normal } | null,  // sphere test (enemy.radius) vs alive enemies, nearest
  damageRadius(center, radius, damage)   // splash with linear falloff, applies takeDamage to each enemy in range
}
Enemy: { id, type, mesh: Object3D, position /* === mesh.position */, velocity, radius, health, maxHealth, alive,
         scoreValue, takeDamage(amount, point = null, dir = null) }
```
Types (procedural meshes, distinct silhouettes, emissive "eye"/core that blooms; they bank/tilt with velocity):
- `drone` (r 0.9, hp 40, score 100): fast, orbits player at 12–22 m with lateral strafing, red-orange bolt every ~1.1 s.
- `seeker` (r 0.7, hp 25, score 75): kamikaze; accelerates toward player, beeps faster as it nears, explodes on contact
  (`damageRadius` to player: 30 dmg within 4 m) or when killed (smaller blast, can damage other enemies).
- `sentinel` (r 2.2, hp 220, score 400): heavy, slow, keeps 25–35 m, fires 3-bolt plasma volleys (magenta), rotating rings.
- `turret` (r 1.2, hp 120, score 200): stationary on `world.turretSpots`; base + rotating head; tracks player; fires
  2-shot bursts when it has line of sight (`world.raycast` check). Appears from wave 2.
- `wraith` (r 1.0, hp 60, score 150): blinks (teleports 8–14 m with particle effect) every ~3 s, fires fast violet bolts.
  Appears from wave 4.
Wave `n`: drones `3+n`, seekers `max(0,n-1)*2`, sentinels `floor(n/3)`, turrets `min(n-1, turretSpots.length)` (n≥2),
wraiths `n≥4 ? n-2 : 0`. Spawn staggered over ~5 s from random `world.enemySpawns` with `particles.warp` + `audio.play('warpIn')`
and a scale-up; emit `waveStart {wave, count}` immediately. When all spawned and `aliveCount()==0` → emit `waveClear` (once).
Movement: flying types steer with seek/orbit + `world.pushOut` repulsion + forward `world.raycast` avoidance, separation
from other enemies, stay inside `world.bounds`, never below y = 1. Enemy projectiles: pooled glowing spheres (+ trail),
speed 38–55, life 3 s, lead the player slightly with some inaccuracy; hit player when within `0.6 + radius` of
`player.position` or `player.feet` → `player.takeDamage(dmg, pos)`; hit world via `world.raycast` along the step → sparks.
Damage feedback: flash material emissive white ~0.08 s, tiny knockback. Death: `particles.explode(pos, color, scale)`,
`audio.play('explosion'|'explosionBig', {pos})`, emit `enemyKilled`, 22 % drop a pickup (`health`/`fuel`/`ammo`) and
40 % drop a `score` crystal via `ctx.pickups.spawn(pos, type)`. `clear()` removes everything (also projectiles).

## `weapons.js` — `createWeapons(ctx)`

```js
{
  list: Weapon[], current: Weapon, index,
  update(dt), switchTo(i), addAmmo(fraction), reset()
}
Weapon: { name, key, ammo, maxAmmo /* Infinity for blaster */, color, charge /* 0..1, rail only */ }
```
1. **Pulse Blaster** (Digit1) — hitscan, 9 shots/s auto-fire, 12 dmg, ∞ ammo, cyan tracer (`particles.beam`) + muzzle flash.
2. **Scatter Gun** (Digit2) — 10 pellets, 7° cone, 9 dmg each, 1.3 shots/s, ammo 40 (start 24), orange, strong kick.
3. **Plasma Launcher** (Digit3) — projectile (speed 42, slight gravity 6, trail), direct 60 + splash r 4.5 dmg 90 via
   `enemies.damageRadius`; also hurts player if within 3 m (20 dmg). 1.6/s, ammo 25 (start 12), magenta. Explodes on world hit.
4. **Arc Rail** (Digit4) — hold LMB to charge 0.6 s (`charge` 0..1, `audio.play('railCharge')` on start), release → instant
   piercing beam through ALL enemies along the ray up to 300 m (160 dmg each), white-violet beam with ring at each hit, ammo 10
   (start 5), 0.9 s cooldown, screen kick. Release early (<100 %) = weak shot (charge × dmg).
Mouse wheel cycles weapons; number keys select; switching takes 0.3 s (lower/raise animation). Firing with 0 ammo →
`audio.play('emptyClick')`, auto-switch to blaster after 0.5 s.
Hit resolution: cast `player.getAimRay()`, get `enemies.raycast` and `world.raycast`, take the nearer. On enemy hit:
`enemy.takeDamage(dmg, point, dir)`, `particles.sparks`, `hud.hitMarker(enemy died?)` (check `enemy.alive` after damage),
`audio.play('hitEnemy')`. On world hit: `particles.sparks(point, normal, color)` + tiny flash.
**Viewmodel**: procedural low-poly gun for each weapon (group of boxes/cylinders; emissive accents in weapon color;
a glowing muzzle), parented to `ctx.camera` at ≈ (0.32, −0.28, −0.55), with mouse sway, walk bob (use
`ctx.player.velocity` & `onGround`), recoil kick + recovery, jet vibration, switch lower/raise. Muzzle flash: additive
plane/sprite + `particles.flash` (short). Weapons layer must render above world: set the viewmodel materials
`depthTest:false`, `renderOrder: 999` (and `transparent:true`) so it never clips into walls. Shots originate from the
camera (ray), but tracer beams start at the muzzle world position.
Call `hud.setCrosshairSpread(t)` based on recoil/movement. Emit `weaponFired`, `weaponSwitch`.

## `main.js` (already written) — what it does for you
Creates renderer/scene/camera/lights/composer, `ctx`, all modules (order above), owns `state.score/kills/wave`, game
flow (start → waves → death → retry), pointer lock, pause, resize. Next wave starts 6 s after `waveClear`; first wave 3 s
after `gameStart`. Scores: listens `enemyKilled` (+scoreValue) and `pickup` with `type==='score'` (+value).

---

# V2 GAMEPLAY REDESIGN (binding addendum — overrides anything above that conflicts)

Design goals: waves are now delivered by **dropships** that land on platforms and unload **walker** enemies
(ground troops with occasional jetpack hops). Flying enemies become **rare specials**. The score is a spendable
**points** currency: extra guns are bought at **wall stations** (then ammo refills at the same station).
Health regenerates slowly and the HUD says HEALTH (not hull integrity) and POINTS (not score).

## Economy (main.js owns `state.score` = current spendable points)
- Kills award points (values below); `pickup` type `score` awards 250, as before.
- NEW event `purchase` `{ cost, weapon, kind: 'weapon'|'ammo' }` emitted by weapons.js when a wall-buy succeeds;
  main.js (already implemented) deducts: `state.score -= cost` (floored at 0) and emits `score { delta: -cost, total }`.
  weapons.js must CHECK affordability by reading `ctx.state.score` BEFORE emitting (never emit if unaffordable).

## world.js additions
```js
buyStations: [{ weaponIndex, position: Vector3, radius: 3.2, setLabel(title, sub) }]
landingSpots: Vector3[]   // ≥ 6 dropship landing points: flat platform-top centers with ~6 m clearance
                          // (hub ring x2, P1, P3, P6, P7 tops), y = the platform top surface
hopNodes: Vector3[]       // walker jet-hop waypoints: top-surface centers of hub, every satellite platform,
                          // and the y≈20 catwalk; used to route walkers toward the player platform-to-platform
```
Buy stations are physical glowing wall panels (~1.5 × 1.1 m, emissive frame in the weapon color, CanvasTexture
label; NO extra lights): `setLabel(title, sub)` redraws the label texture (memoize — skip redraw if unchanged).
Default labels are set by weapons.js at startup — world just renders whatever was set last.
Placement (exact):
- station weaponIndex 1 (Scatter): on the hub pillar at (0, *, 21) — panel center (0, 1.55, 20.15), facing (0,0,-1).
- station weaponIndex 2 (Plasma): pedestal panel on platform P6 (South Deck, top y=9) at (-4, 10.5, 52), facing the platform centre.
- station weaponIndex 3 (Rail): mounted on the spire wall at the y=20 catwalk — panel center (0, 21.55, 3.95), facing (0,0,1)
  (reachable by stairs is NOT required; jetpack trip is intended).
Panels must not add colliders (decor), must be visibly readable (text ≥ panel half width), and pulse subtly.

## weapons.js — ownership + wall-buy + buffs
Weapon gains fields: `owned` (Pulse Blaster true, others false), `price`, `ammoPrice`, `ammoBuyRounds`.
Prices/buffs (extra guns are stronger now that they cost points):
| weapon | price | ammo buy | new damage | maxAmmo (start on buy) |
|---|---|---|---|---|
| Pulse Blaster | free | — | 12 (unchanged) | ∞ |
| Scatter Gun | 1000 | 16 shells / 500 | 12 per pellet ×10 | 48 (24) |
| Plasma Launcher | 1750 | 8 rounds / 600 | direct 80 + splash 120 r 5 | 30 (12) |
| Arc Rail | 2500 | 4 rounds / 700 | 220 pierce | 12 (6) |
Behaviour:
- Switching (keys/wheel) skips unowned weapons entirely. `reset()` re-locks 2–4 (and clears their ammo).
- Each frame in `update()`: find the nearest `world.buyStations` entry with `player.feet` within `radius`
  (and |Δy| < 2.5). If none → `ctx.hud.setPrompt(null)`. If near one for weapon w:
  - not owned →   prompt `[E]  BUY <NAME> — <price>`  (affordable = state.score ≥ price)
  - owned, ammo < maxAmmo → prompt `[E]  AMMO +<rounds> — <ammoPrice>`
  - owned, full → prompt `<NAME> — AMMO FULL` (affordable=true, not actionable)
  Call `ctx.hud.setPrompt(text, affordable)`. On `input.justPressed('KeyE')` while near:
  - affordable buy → `owned = true`, ammo = start, switch to it, `audio.play('purchase')`, emit `purchase {cost, weapon, kind:'weapon'}`, update the station label to the ammo offer via `station.setLabel`.
  - affordable ammo → ammo = min(max, ammo + rounds), `audio.play('purchase')`, emit `purchase {…kind:'ammo'}`.
  - unaffordable → `audio.play('denied')`, `ctx.hud.denyPrompt()`.
- On `gameStart` (listen once in factory): reset station labels: unowned → `BUY <NAME>` / `<price> PTS`;
  after purchase → `<NAME> AMMO +<rounds>` / `<ammoPrice> PTS`.
- `addAmmo(fraction)` (ammo orbs) refills OWNED finite guns only.

## enemies.js — walkers, dropships, rare flyers
NEW ground types (the backbone of every wave — must feel like a horde marching at you):
- `grunt`  — r 0.75, hp 55,  walk 5.5 m/s, score 100, orange accents. Bipedal mech: boxy torso, 2 stubby legs with a
  simple swing animation, arm gun, small back thrusters (glow only during hops). Fires a 2-bolt burst
  (dmg 6, speed 45, inaccuracy 0.5) every 1.4–1.9 s when it has LOS within 55 m.
- `brute`  — r 1.15, hp 170, walk 3.6 m/s, score 250, magenta. Bigger silhouette, heavy single bolt (dmg 16, speed 40)
  every 2.4–3.0 s, small knockback resistance. From wave 3.
Walker movement: gravity 28; ground snap via `world.raycast` straight down (snap ≤ 0.35 m while descending);
steer horizontally toward the player (pushOut avoidance + separation as the flyers do); face travel direction;
**edge awareness**: probe the ground 1.6 m ahead — if there is no floor within 3 m below, do not walk off (strafe or hop).
**Jetpack hop** (cooldown ≥ 5 s, at most one active at a time per walker): triggered when (a) the player is > 5 m above,
(b) the path ahead is an edge/blocked and the player is farther than the gap, (c) no movement progress for > 2 s, or
(d) rarely at random (~2 %/s) for flavour. Target = player position when horizontal distance ≤ 28 m, else the
`world.hopNodes` entry that most reduces distance-to-player within hop range (≤ 30 m horizontal). Ballistic launch
(vy 13–17, horizontal ≤ 14 m/s toward target), light mid-air steering, thrust fx: `particles.jet(pos, DOWN, 0.8)`
each frame while ascending + `audio.play('enemyJet', {pos})` once; landing puff on touchdown. No shooting during a hop.
Below `world.killY` → silently remove (no score, no drops, but still decrements the wave).
DROPSHIPS (not enemies: no health, not raycastable, not in `list`): angular ~7 m hull, dark metal, HDR engine pods,
blinking landing lights, belly hatch glow. Flight: spawn ~280 m out at altitude, fly in (≈40 m/s, ease in/out, banking),
hover ~2.2 m above a `world.landingSpots` point, unload its squad (1 walker every 0.7 s dropping from the hatch),
then climb out and despawn. `audio.play('dropship', {pos})` on approach, `'dropshipOut'` on departure. First ship of a
wave lands near the player; later ships pick spread-out spots.
WAVE COMPOSITION (wave n):
- grunts `5 + 3n`, brutes (n≥3) `floor(n/2)` — ALL delivered by dropships in squads of 4–5, ships staggered ~8 s.
- turrets (n≥2): `min(n-1, turretSpots.length)` — warp in on spots as before.
- flying specials (n≥2): `1 + floor(n/3)` total, cycling [drone, wraith, drone, …]; every 5th wave +1 sentinel;
  (n≥4) 35 % chance of one pack of 3 seekers. Flyers warp in as before — they are the scary rare ones now.
Score values (flyers are rarer → worth more): drone 150, wraith 200, seeker 100, sentinel 500, turret 200 (unchanged).
`aliveCount()` now returns alive + still-queued/undelivered (so the HUD "hostiles" and waveClear stay truthful).
`clear()` also removes ships & queues. `waveClear` fires once when everything is delivered AND dead.

## player.js
Passive regen replaces the old capped regen: after 5 s without damage, +3 hp/s up to maxHealth (100). Nothing else.

## pickups.js
Colors: `health` → green 0x2eff62, `fuel` → blue (PALETTE.blue 0x2f7bff). Ammo stays orange, score stays gold.

## hud.js
- Rename labels: "HULL INTEGRITY" → "HEALTH"; the score readout label → "POINTS" (it is spendable currency now).
- Weapon slots 1–4: render unowned weapons dimmed/locked (read `ctx.weapons.list[i].owned`); update when it changes.
- NEW `setPrompt(text | null, affordable = true)`: centered prompt just below the crosshair area
  (sci-fi chip style; dim/red tint when `affordable` is false). Memoize — only touch the DOM on change.
- NEW `denyPrompt()`: brief shake/red flash of the prompt.
- Points readout must animate down smoothly on purchase (verify negative deltas work).

## audio.js
NEW sounds (same conventions): `purchase` (bright two-note confirm + coin shimmer), `denied` (short low buzz),
`dropship` (2 s descending engine rumble/whoosh), `dropshipOut` (rising), `enemyJet` (0.5 s thrust burst).

## main.js / index.html (already done — do not edit)
`purchase` deduction listener; dead-screen stat label says "Points"; start screen lists the E key.

---

# V3 ADDENDUM (binding — overrides anything above that conflicts)

## 1. Background music (audio.js)
`setAmbient(on)` (still what main.js calls on gameStart) no longer plays a drone pad — it starts/stops a full
**procedural synthwave music system** (1.5 s fades). Everything synthesized in WebAudio, created lazily after
`resume()`; scheduled with a look-ahead sequencer (top up while `nextNoteTime < ac.currentTime + 0.25`, driven from
`update()`); ~108 BPM, 16th grid; A-minor; an 8-bar calm section and an 8-bar driving section alternating.
Layers, gated & ramped by a smoothed **intensity** value computed inside `update()` (no new cross-module API):
`0.15` menu / no hostiles, `0.5` in combat (aliveCount ≥ 1), `0.85` heavy (aliveCount ≥ 8 or wave ≥ 5),
`+0.15` when player health < 35, damped ~0.3/s:
- **Bass**: sub triangle+sine, 8th-note root/octave pattern, lowpass ~300 Hz.
- **Pads**: detuned saw pairs per chord tone, slow attack/release, common LFO'd lowpass (~900 Hz), quiet — always on.
- **Arp**: plucky 16ths cycling chord tones over 2 octaves through a 3/16 feedback delay, highpassed (intensity ≥ 0.3).
- **Drums**: kick (sine 150→45 Hz drop) — half-time at mid, four-on-floor at high; hats (short HP noise, accented
  16ths, intensity ≥ 0.35); snare (bandpassed noise, beats 2 & 4, intensity ≥ 0.6).
- **Lead** (intensity ≥ 0.7): sparse pentatonic phrases every 2 bars, saw with vibrato, shares the delay.
Chords A: Am9–Fmaj7–Cmaj7–G6; B: Am–G–F–Em (voicings your call — make it *good*, cohesive, not random bleeps).
Mix: music bus ≈ 0.16 into the master chain (clearly audible under SFX, never ducking them); every source is
gain-ramped in AND out (zero clicks); persistent filters/delay, transient sources; bounded node count.
On `playerDied` → intensity floor 0.2 until `gameStart`. Extend the existing `visibilitychange` handler: fade the
music out when the tab hides, back in when visible. Keep every existing SFX exactly as is.

## 2. Turrets removed (enemies.js)
Delete the `turret` type entirely (DEFS entry, Turret class, CTORS entry, assets, wave lines, turretSpots usage —
every enemy must move). world.js keeps exporting `turretSpots` (now unused) — do not edit world.js.
New wave `n` composition: grunts `6 + 3n`, brutes (n≥3) `floor(n/2)`, flying specials unchanged
((n≥2) `1 + floor(n/3)` cycling drone/wraith, +1 sentinel every 5th wave, (n≥4) 35 % chance of a 3-seeker pack).

## 3. Walker jetpacks are weaker than the player's (enemies.js)
Already ballistic-hop-only; make the cap explicit and documented: single thrust burst per hop, apex ≤ ~5–6 m
(vy clamp stays ≤ 17), cooldown ≥ 5 s, no sustained flight and no mid-air re-thrust — the player's sustained,
fuel-fed jetpack must always out-fly them. Comment the constants accordingly. No other AI changes.

## 4. Pickups drop from enemies only (pickups.js + enemies.js)
- pickups.js: `spawnInitial()` now only clears (NO map-placed orbs, no respawning station pickups — delete that
  path). Enemy-drop behaviour (25 s expiry, blink last 5 s) unchanged. Keep the method signatures so main.js works.
- enemies.js `finishDeath` drop rates rise to compensate: utility drop 30 % (weights: health .40, fuel .30,
  ammo .30) and score crystal 45 %.

---

# V4 ADDENDUM (binding — overrides anything above that conflicts)

## 1. Aegis Shield — Borderlands-style, purchasable (player.js + world.js + weapons.js + hud.js + audio.js)
**player.js** owns the shield: new fields `shield`, `maxShield` (0 until purchased — no shield bar logic runs at 0),
plus `grantShield(capacity)` (sets maxShield = capacity, fills to full; used for both first purchase and upgrades —
capacity is the new TOTAL). Damage flow in `takeDamage`: shield absorbs first, the excess spills into health
(Borderlands behaviour); while any damage is absorbed emit `shieldDamaged { amount, remaining }` and play
`audio.play('shieldHit')`; when it crosses to 0 also emit `shieldBroken` + `audio.play('shieldBreak')`.
Recharge: after **5 s** without ANY damage (shared timer with health regen's sinceDamage), refill at **20/s**;
play `'shieldCharge'` once when recharging starts; emit `shieldFull` when it tops out. `reset()` → maxShield = 0
(each run you buy it again). ALSO in player.js: health regen buff — delay 5 s → **4 s**, rate 3/s → **5/s**.
**world.js**: a 4th buy station on the hub pillar at (0, *, −21): `{ kind: 'shield', position: (0, 1.55, −20.15),
facing (0,0,1), radius: 3.2, setLabel }` — same panel construction as the gun stations, cyan/blue accent.
Weapon stations gain `kind: 'weapon'` (keep `weaponIndex`).
**weapons.js** (owns the station-scan UX): generalize `updateStations` for `kind === 'shield'`:
- not owned (`ctx.player.maxShield === 0`): `[E]  BUY AEGIS SHIELD — 1500` → `grantShield(60)`
- owned, capacity < 110: `[E]  SHIELD CAPACITY +25 — 1200` → `grantShield(maxShield + 25)` (60 → 85 → 110)
- at 110: `AEGIS SHIELD — MAX` (not actionable)
(Numbers tuned down post-release: base 75→60, step 35→25, cap 145→110, recharge 26→20/s, delay 4.5→5 s.)
Same affordability/deny/purchase-event/label-update flow as gun stations (`purchase` payload kind: 'shield').
**hud.js**: SHIELD bar directly above the HEALTH bar, cyan/blue, with numeric — hidden entirely while
maxShield = 0; flash/desaturate on `shieldBroken`; subtle shimmer while it is actively recharging
(shield < maxShield and rising). **audio.js**: three new synthesized sounds — `shieldHit` (glassy tick),
`shieldBreak` (shatter + downward sweep), `shieldCharge` (soft rising hum, ~0.5 s).

## 2. Paid guns hit harder (weapons.js)
| weapon | change |
|---|---|
| Scatter Gun | pellets 10 → **12**, damage/pellet 12 → **14**, cone 7° → **10°**, fire rate 1.3 → **1.5**/s |
| Plasma Launcher | direct 80 → **100**, splash 120 → **140**, radius 5 → **5.5**, projectile speed 42 → **46** |
| Arc Rail | full-charge damage 220 → **280** |
Prices/ammo economy unchanged. (Blaster untouched — paid guns must clearly out-perform it.)

## 3. Fences removed (world.js)
Delete every railing/fence (the thin non-colliding rails + their posts: `addRail` and its uses on catwalks,
bridges, platform rims, and any railing InstancedMesh). Nothing else about the level changes; edge light-strips
and glowing trim STAY — only the fence/railing geometry goes.

## 4. Walkers must not walk off edges (enemies.js)
Two additions to the Walker class, no other AI changes:
- **Ledge guard** (grounded, not hopping): every frame with horizontal speed > 1, probe the floor below the point
  ~0.7 m ahead ALONG THE VELOCITY (not just the commanded moveDir — separation pushes, wall slides and knockback all
  move walkers sideways off rims today). If there is no floor within footOffset + 3 m: cancel the outward velocity
  component (and nudge 5 cm back inward). The existing moveDir edge logic stays (it picks the detour direction).
- **Jetpack self-rescue** (airborne, not hopping, once per airborne episode): if falling (vel.y < −4) with no floor
  within footOffset + 8 m straight below, fire ONE recovery hop toward the nearest `hopNodes` entry that is within
  HOP_RANGE horizontally and reachable (≤ HOP_APEX climb): set an arc exactly like tryHop (same clamps — the
  weaker-than-player rule still applies) with thrust fx + 'enemyJet'; if no node is reachable they fall (rare).
  Reset the once-per-episode flag on landing. Knockback off a rim therefore usually ends with a dramatic jet save.

## 5. main.js / index.html — no changes needed ('purchase' deduction is already generic).

---

# V5 ADDENDUM (binding — overrides anything above that conflicts)

## 1. Jetpack air dash (player.js + audio.js)
Pressing **Shift while airborne** (`input.justPressed('ShiftLeft')` && !onGround && alive) fires a jetpack dash:
- **Direction**: current WASD wish direction (horizontal, camera-relative); with no movement key held, horizontal facing.
- **Effect**: horizontal velocity becomes `dashDir × max(22, currentHorizontalSpeed + 6)` (never slows an already
  faster player); vertical velocity becomes `max(vy × 0.5, +3.5)` — a slight upward launch angle so a dash never
  arcs straight down (tuned post-release from "vy halved"). No change to look controls.
- **Cost/limits**: **12 fuel** (tuned from 18), hard gate (no partial dash; a gated press plays 'emptyClick'
  at low volume instead), cooldown **0.35 s** (tuned from 0.8 — quick chain dashes are intended).
  Ground Shift stays exactly what it is (sprint hold).
- **Feel/FX**: brief FOV punch (reuse the existing damped FOV system — add a short-lived dash term ~+6° decaying
  over ~0.3 s), small camera roll kick in the dash direction, `particles.jet` burst opposite the dash direction
  (a one-frame strong burst, ~intensity 1) plus `audio.play('dash')`.
- **audio.js**: new sound `'dash'` — a punchy 0.3 s air-whoosh burst (filtered noise sweep down + soft thump),
  conventions as ever. Touch nothing else in audio.
- Jetpack thrust (hold Space) is unchanged and independent; dashing does not interrupt it.

## 2. Purchasable jet fuel capacity (world.js + weapons.js + player.js)
- **player.js**: `grantFuelCap(newTotal)` — sets `maxFuel = newTotal` AND refills `fuel` to max (same pattern as
  grantShield). `reset()` → maxFuel back to 100.
- **world.js**: a 5th buy station `{ kind: 'fuel', position: (-17.42, 1.55, 10.5), facing (1,0,0), radius: 3.2,
  setLabel }` on the +x face of the hub pillar at (−18.19, *, 10.5) — same panel construction, **lime/green** accent.
- **weapons.js** (station-UX owner): `kind === 'fuel'` branch. Ladder: maxFuel 100 → **125** → **150**, each step
  `[E]  JET TANK +25 — 800` → `ctx.player.grantFuelCap(maxFuel + 25)`; at 150: `JET TANK — MAX` (not actionable).
  Same affordability/deny/'purchase' ({cost, kind:'fuel'})/label flow; gameStart label reset covers it.
- hud needs no change (the fuel bar/numeric already read fuel/maxFuel).

## 3. index.html / README — already updated (do not edit).

---

# V6 ADDENDUM (binding — weapons.js only)

## Scatter Gun: flak range (its job is swatting flyers)
In `fireScatter`: pellet ray cap 90 → **220 m**, and split the cone: pellets 0–5 sample a tight **4°** inner cone,
pellets 6–11 the full **10°** (same sqrt-uniform disc sampling per zone). Point-blank feel is unchanged (all 12
still connect); at 20–40 m the concentrated core reliably lands 3–5 pellets on drone-sized flyers.

## Plasma Launcher: piercing bolt with a fatter hitbox
- Each projectile keeps a per-shot hit set (reused/cleared in `firePlasma` — no allocation per shot).
- `updateProjectiles` no longer stops at the first enemy: per step, test the swept segment against EVERY alive,
  non-warping enemy using an **inflated radius `enemy.radius + 0.35`** (Ray.intersectSphere over the step window;
  handle origin-inside). Every enemy not yet in the hit set takes the full **100 direct damage** (mirror
  applyEnemyHit's feedback: takeDamage with direction, sparks, small ring, 'hitEnemy' sound, hitMarker on kill),
  is added to the set, and the bolt FLIES ON.
- The bolt now explodes only on a WORLD hit (world.raycast over the step — enemies beyond the wall-hit distance
  in the same step are not pierced), on life end, or below the floor. The 140/r 5.5 splash there may re-damage
  pierced enemies — intended payoff for lining up a shot.
- Make the bolt read bigger to match: core scale 0.22 → 0.30 (halo scales with it).

---

# V8 ADDENDUM — STORY MODE "Operation Foundry" (binding — overrides conflicts)

The existing game becomes **Survival** (unchanged). A new **Story** mode shares every mechanic (movement, jetpack,
dash, weapons, shield, points, purchases) but replaces waves with a scripted mission across a new environment.
`ctx.state.mode` is `'survival' | 'story'` (set by main.js before each run; default 'survival').
Module creation order gains one entry at the END: … → weapons → **story**.

## world.js — the story zone ("Foundry Approach"), built alongside the arena
One scene, two zones: the survival arena stays at the origin; the story zone lives at **x ≈ +1400** (fog hides each
from the other). Same colliders array, same raycast/pushOut (they scan everything). Story hop nodes are merged into
`hopNodes`. New export `world.story`:
```js
story: {
  spawn: Vector3,                    // story spawn (feet), west end of the zone
  zoneMin: {x,z}, zoneMax: {x,z},    // bounds of the whole zone (minimap)
  route: Vector3[],                  // ~8 breadcrumbs start → camp (ambush milestones)
  landingSpots: Vector3[],           // ≥6 along the route, ≥3 inside the camp (dropship deliveries)
  campCenter: Vector3, campRadius,   // the enemy camp
  factoryTargets: [{ position, radius, label }],  // exactly 4: 'Assembly Bay A', 'Assembly Bay B',
                                                  // 'Control Tower', 'Fusion Core'
  mapFootprint: [{x, z, w, d}],      // axis-aligned walkable-top rects, story zone only (minimap)
  destroyTarget(i),                  // intact visuals → wreckage (dark, broken, smoking emissives off)
  resetFactory(),                    // restore all 4 intact (called on story restart)
}
```
Also export `defaultSpawn` (a clone of the survival `playerSpawn`; main.js mutates `playerSpawn` per mode).
Layout (west → east, ~450 m journey, verticality + dash/jet gaps): start plaza (vendor-free, safe) → 3–4 island
hops (y 0–25, some gaps needing dash or jetpack) → **Waypoint Relay** (mid, safe ledge) → asteroid canyon →
**Forward Post** → walled **enemy camp** (guard towers, red/orange enemy accents vs the cyan station style)
containing the **Ship Factory**: a large industrial structure — two open assembly bays with part-built dropship
hulls, a control tower, a glowing fusion core; each of the four `factoryTargets` sits on its visible substructure.
All walkable tops have colliders; kill plane applies. Keep the zone < ~350 extra draw calls (merge aggressively).

**Vendor teleporter cylinders** (replace wall panels in the story zone; the survival panels stay untouched):
station entries appended to `buyStations`, each with `variant: 'cylinder'` and an added `onPurchased()` method.
- Waypoint Relay: THREE gun cylinders (kind 'weapon', weaponIndex 1/2/3) grouped as a small tele-pad camp.
- Forward Post: TWO support cylinders (kind 'shield' and kind 'fuel') — support sells at a DIFFERENT waypoint
  than guns, per design.
Visual: a glowing translucent tube (open top, additive), pedestal base ring, idle slow pulse; **`onPurchased()`
materializes a small rotating holographic model of the bought item inside the tube** (scale-up + particles.warp)
— "the teleporter spawns in the weapon". Labels float as the same CanvasTexture panels, smaller, above the tube.
setLabel/radius (3.2)/positions per the existing station contract.

## enemies.js — story spawning + destructible structures
New public API (wave system untouched; story never calls startWave):
```js
spawnShipSquad(types, landingSpot)   // one dropship delivery OUTSIDE the wave system (no waveStart/waveClear;
                                     // delivered enemies count in aliveCount and behave normally)
spawnAt(type, pos)                   // warp-in one enemy at pos (returns it)
registerStructure({ position, radius, hp, scoreValue, label, onDamaged, onDestroyed })
```
`registerStructure` creates a static type-`'structure'` entry in `list`: an invisible hit-proxy (no mesh of its
own — world owns the visuals) with health; all weapons hit it via the existing raycast/splash/pierce paths;
`takeDamage` emits `enemyDamaged` (call `onDamaged(hpFraction)`) and on death `enemyKilled` (with scoreValue,
→ points via main) + `onDestroyed()`; structures never drop pickups, never think/move, are EXCLUDED from
`aliveCount()`, and are cleared by `clear()` like everything else. Guard every AI loop that iterates `list`
(separation, damageRadius chain, hud counts) against the new type where behaviour would be wrong.

## story.js — NEW module, `createStory(ctx)`
```js
{ active, update(dt), begin(), abort(), waypoint(),   // waypoint(): Vector3|null — current objective for compass/minimap
  objectives }                                        // [{ label, position, done }] — the 4 targets once revealed
```
Mission script (first mission, "Operation Foundry"):
1. `begin()` (called by main after resets; player already at `world.story.spawn`): reset fog-of-war? (hud owns it),
   `world.story.resetFactory()`, register the 4 structures (hp 900 each, scoreValue 500), pre-spawn camp guards
   (5 grunts + 1 brute at camp posts via `spawnAt`, 1 drone patrol). IRIS briefing — 4 staggered
   `hud.aiMessage(...)` lines (~3.5 s apart) explaining: enemy dropship factory at the far edge, destroy its four
   marked systems; waypoint set. Objective phase A: "Reach the Foundry" — `waypoint()` = campCenter.
2. En-route ambushes: when the player first passes 30 % / 55 % / 80 % of the route distance, `spawnShipSquad`
   (4 grunts; the 80 % one 3 grunts + 1 brute) at the landing spot nearest AHEAD of the player, with an IRIS
   warning line ("Contact — dropship inbound").
3. Camp phase: on first entry (dist to campCenter < campRadius): IRIS line, objectives switch to the four targets
   (`waypoint()` = nearest un-destroyed target). While ≥1 target lives: a factory ship delivers 3–4 grunts to a
   camp landing spot every ~40 s (this is the fiction: the factory keeps making ships — audio 'alarm' the first
   time). Structure damage feedback: at 66 %/33 % hp call `world`-agnostic fx (particles at the target) via
   onDamaged; on destroy: `world.story.destroyTarget(i)`, staged triple `particles.explode`, 'structureDown'-style
   audio (use 'explosionBig' + 'objective' sting), IRIS confirmation line.
4. All four down → stop deliveries, IRIS victory lines (2), then after ~4 s emit `ctx.events.emit('storyComplete',
   { score, kills, time })` — main handles the victory screen. `abort()` (quit/menu/new run) cancels timers and
   forgets registered structures (enemies.clear() is done by main).
No per-frame allocations; all timers in seconds via update(dt).

## hud.js — compass, minimap, AI transmissions, victory + story readouts
```js
aiMessage(text, { duration = 5 } = {})   // "IRIS ▸ …" transmission chip (distinct styling, top-center-left),
                                         // queued, plays audio 'aiChirp'
setCompass(on) / setMinimap(on)          // main toggles per mode
showVictory({ score, kills, time })      // #screen-victory overlay (markup exists in index.html)
```
- **Compass** (story only): top-center canvas strip (~620×36 CSS px): cardinal letters + 15° ticks scrolling with
  camera yaw (N = −Z world); the objective chevron (magenta) at its bearing, clamped to the strip edges when
  behind; subtle backing gradient. Redraw only when yaw/waypoint changed meaningfully (~0.5°).
- **Minimap** (story only): ~168 px canvas, top-right (shift/hide the FPS readout in story mode): north-up
  scrolling window (~240 m across) centered on the player; draws `world.story.mapFootprint` rects, objective
  diamonds (clamped to the edge when outside), enemy blips (red, alive non-structure enemies within 60 m),
  player arrow with facing. **Fog of war**: offscreen mask over `zoneMin..zoneMax` (~220² px), circles (r≈50 m)
  stamped at the player position ≤4 Hz; unexplored areas near-black. Reset the mask on `gameStart`. Composite at
  ≤5 Hz redraw; canvas ops only, no allocations in the loop.
- Story readout: in story mode the top-left WAVE/HOSTILES block shows **TARGETS remaining / HOSTILES** instead of
  wave (read `ctx.story.objectives`).
- Victory screen behaves like the other overlays (`showVictory` fills `#stat-v-score/-kills/-time`, shows
  `#screen-victory`), hidden by `hideOverlays()`.

## audio.js — new sounds
`aiChirp` (soft two-tone data blip), `objective` (short bright confirmation sting, distinct from 'kill'),
`victory` (~2 s triumphant mini-fanfare, used by main on story completion), `alarm` (distant camp klaxon, ~2 loops).

## weapons.js — one line
After a successful purchase (weapon, ammo, shield, or fuel), call `station.onPurchased?.()` (optional hook; wall
panels don't define it, cylinders do).

## main.js / index.html — already implemented by the maintainer (do not edit)
Menu gains SURVIVAL / STORY buttons (background click no longer launches from the menu); victory screen markup;
startGame(mode) sets `state.mode`, mutates `world.playerSpawn` (story spawn vs `defaultSpawn`), skips waves and
calls `story.begin()` in story mode, toggles compass/minimap; 'storyComplete' → phase 'victory' + showVictory +
audio 'victory'; death in story redeploys the mission; high-score board records SURVIVAL runs only; quit paths
call `story.abort()`.

---

# V9 ADDENDUM — story-mode iteration (binding — overrides conflicts, esp. parts of V8)

## 1. Vendor holograms show BEFORE purchase (world.js)
Cylinder stations always display the small rotating holographic model of what they sell, from creation — it is the
advertisement. `onPurchased()` now: bright flash/particle pulse + the holo turns from ghostly (low opacity, station
accent) to solid/energized. Reset to ghostly on the gameStart label-reset path.

## 2. Factory target health bars (hud.js + story.js)
`hud.showObjectiveHealth(label, frac)` — a boss-style bar top-center (just below the compass): target name +
segmented bar + percent, pops on call, refreshes on every call, fades out 3 s after the last one. Story wires it:
`onDamaged` of each structure calls it on EVERY hit (keep the existing 66/33 % fx pulses too). Memoized DOM writes.

## 3. NEW story-only melee enemy: `ripper` (enemies.js)
DEFS: `ripper: { radius 0.7, hp 40, score 75, color 0xff3355 crimson, speed 7 (fast walk), accel 10 }`.
A Walker subclass: blade-armed rush-down mech (thin agile silhouette, twin glowing blade fins, hunched);
**melee only** — no ranged fire: within 2.3 m it swipes (12 dmg to the player, 0.8 s cooldown, small forward lunge
+ blade flash fx; reuse existing sounds — e.g. 'dash' at low volume/pitch for the swipe whoosh, guarded).
Mobility: primarily walking but hops platforms readily — per-type hop override: cooldown **2.5 s** (V3's ≥5 s rule
is hereby amended for this type only), same HOP_VY/APEX clamps (still always weaker than the player's jetpack).
NOT in any survival wave table — story.js spawns them explicitly. Everything else (drops, LOS, ledge guard,
self-rescue, pooling) inherits from Walker.

## 4. Story zone redesign — less linear, vendors spread out (world.js + story.js)
Rebuild the route between the start plaza and the camp (camp + factory + targets stay as-is):
- Start plaza → **encounter islands** (2 clusters) → **Shield cylinder** on its own waypoint islet placed right
  AFTER the second encounter (the player should afford 1500 by then) → a **FORK**: HIGH ROAD (jet/dash island
  chain, with the **Scatter cylinder** on a perch) and LOW ROAD (canyon floor route, with the **Plasma cylinder**
  in a side alcove) — visibly parallel paths that REJOIN at the **Forward Post** (the **Jet-Tank cylinder** +
  third encounter) → camp approach with the **Rail cylinder** on a flanking tower near the gate. Add 1–2 optional
  side islets off the main flow (a vantage perch, a scenic dead-end) so the space reads open, not a corridor.
  Purchase order along the flow: shield → scatter/plasma (player's choice of road) → jet tank → rail.
- `world.story.route` = main-spine breadcrumbs through the rejoin points (used loosely); story progress switches to
  **monotone distance-based progress**: `maxProgress = max(maxProgress, 1 − distToCamp/initialDist)` — branch-proof.
- Keep hopNodes updated for the new islands; landingSpots re-placed for the new encounters (≥6 route + ≥3 camp).
- story.js: ambushes now at maxProgress **0.25** (4 rippers), **0.45** (3 rippers + 3 grunts — right before the
  shield islet; tuned +1 grunt so ≥90 % of runs afford the 1500-pt shield on arrival), **0.70** at the Forward Post (4 rippers + 1 brute). Camp guards: 4 rippers + 2 grunts + 1 brute
  (rippers are THE common story enemy); factory deliveries: 3 rippers + 1 grunt per ship. Briefing/waypoint/victory
  flow unchanged.

## 5. Minimap rotates with the player (hud.js)
The minimap window now rotates so the player's facing is UP (player arrow fixed pointing up); footprints,
objectives, blips, and the fog mask sample all rotate through the same yaw transform (canvas translate/rotate —
the fog mask itself stays world-aligned). North-up mode is gone. Edge-clamping of objective markers still works
in the rotated frame.

---

# V10 ADDENDUM — pre-spawned proximity-aggro enemies + alien-planet story setting (binding)

## 1. Dormant / proximity-aggro enemies (enemies.js + audio.js)
`spawnAt(type, pos, opts)` gains `{ dormant = false, aggroRange = 38 }`. A dormant enemy:
- Idles at its post (`post` = spawn pos): walkers stand/shuffle slowly within ~3 m of the post (slow leg cadence,
  facing drifts); flyers loiter-hover near it. No pursuit, no firing, no hops, LOS sampling skipped (cheap).
- WAKES when the player comes within `aggroRange` of it, or when it takes ANY damage. Waking also wakes every
  dormant enemy within 15 m (pack aggro). Wake fx: brief emissive flare + a guarded existing sound
  (e.g. 'seekerBeep' at low pitch/volume). Once awake it is a normal enemy forever (no de-aggro).
- Survival never sets dormant — zero survival changes.
New export `threatCount()`: alive, spawned, non-structure, NON-DORMANT count. **audio.js**: the music-intensity
combat/heavy tiers read `ctx.enemies?.threatCount?.() ?? aliveCount()` so a field of sleeping enemies keeps the
calm mix. (aliveCount itself is unchanged — survival waveClear/hud semantics untouched.)

## 2. Story encounters are pre-spawned, not shipped (world.js + story.js)
world.story additionally exports:
- `encounterPosts: Vector3[][]` — 3 clusters of ≥5 posts each on the new terrain (route encounters)
- `guardPosts: Vector3[]` — ≥7 posts inside the camp
story.js `begin()`: REMOVE the three progress-triggered ambush dropships; instead pre-spawn dormant packs via
`spawnAt(..., { dormant: true, aggroRange })`: cluster 1 = 4 rippers, cluster 2 = 3 rippers + 3 grunts,
cluster 3 = 4 rippers + 1 brute (aggroRange 38); camp guards = 4 rippers + 2 grunts + 1 brute at guardPosts +
the drone patrol (aggroRange 45). IRIS "contact" warning line fires ONCE per pack, on the first member waking
(poll a dormant→awake transition per cluster in update; no new events needed). The in-camp factory ship
deliveries STAY (they are reinforcements, not skippable ambushes). The progress metric may remain for flavor
lines but no longer gates spawns.

## 3. The story zone becomes an ALIEN PLANET (world.js — visual/level re-theme, same contracts)
Re-theme "Foundry Approach" into a planet surface — all V8/V9 exported contracts keep their shapes (spawn, route,
fork with high/low roads, vendor cylinder placements/order, landingSpots, campCenter/factoryTargets, mapFootprint,
hopNodes, encounterPosts/guardPosts):
- **Terrain instead of station platforms**: rocky mesas, buttes and plateaus (organic silhouettes — jittered
  cylinder/dodecahedron stacks, layered strata tints), connected by natural rock arches, ridges and land bridges
  across **deep canyons** — falling remains lethal (kill plane unchanged; add a faintly glowing haze/floor far
  below ~y −38, emissive teal/green, purely decorative, that sells depth and masks the skybox under the horizon).
- **Alien palette & flora**: terrain in muted violet/teal rock tones; bioluminescent accents — glowing mushroom
  clusters, spore pods, crystal growths, luminous tendrils/grass tufts (instanced, cheap) in cyan/magenta/lime;
  a handful of tall alien "trees". Distant non-walkable mesa silhouettes ring the playable space as a horizon.
- The **enemy camp** re-grounds onto a broad mesa: keep the factory/targets/walls but they now sit on rock
  (enemy red/orange contrast intact). Vendor cylinders sit on natural rock shelves along the same flow
  (shield islet → fork guns → jet tank at the rejoin → rail at the gate).
- Colliders stay axis-aligned boxes inset within the organic visuals (the established disc-collider technique);
  every walkable top collidable; draw-call budget for the zone ≤ ~420 (instancing for flora). Survival arena
  and the shared skybox untouched.

---

# V11 ADDENDUM — story-zone ground rebuild, camp overhaul, graphics pass (binding)

## 1. Real ground: the zone becomes continuous terrain (world.js)
- A walkable, collidable **canyon-floor layer** (y ≈ −12…−4, gently varied) spans the whole story zone beneath and
  between the mesas. Falling off a mesa now LANDS you on real ground — the cost is the climb back (provide rock
  ramps / stacked strata steps ≤ 0.55 m risers, and hop-friendly ledges, from the floor back up to every major
  mesa group; add hopNodes on the floor and ramps so fallen walkers can pursue back up).
- Lethal drops become the EXCEPTION: exactly 2–3 **deep chasms** that pierce the floor (one crossed by the route's
  arch bridges at the fork so "falling is a risk" stays true there, one near the camp approach). Chasms are
  clearly marked: emissive vent-glow rims, rising spark motes, darkness below. killY unchanged.
- `mapFootprint` entries gain `level: 0` (floor) | `1` (mesa tops); **hud.js** shades floor rects darker so the
  minimap reads the two heights.

## 2. Collision integrity (world.js)
Everything touchable is collidable: rock arches (band boxes), crystal spires, tree trunks, boulders, camp
structures — audit every story-zone mesh a player can reach with jet+dash. Soft flora (mushroom caps, tufts,
grass, spore pods) stays pass-through by design. Distant horizon mesas move out beyond plausible reach
(≥ 250 m past zoneMin/zoneMax) and stay collider-free.

## 3. Final area rebuilt (world.js — camp mesa)
Replace the simplistic camp with a proper industrial complex (factoryTargets keep labels; positions may move —
they are data-driven): perimeter wall with a gate + WALKABLE ramparts (stairs up), climbable guard towers, and
the factory as a multi-tier structure: an assembly hall with the two bays (part-built dropship hulls under
gantry frames), an elevated catwalk ring connecting bays → control tower (taller, with a bridge), pipe/conduit
runs, 2–3 exhaust stacks with emissive heat glow, the fusion core recessed in a pylon pit, a cargo yard (crate
stacks, a landing pad with one parked dropship prop), red/orange enemy lighting (≤ 6 modest PointLights).
guardPosts/landingSpots/turret-free as before; verticality: ramparts/catwalks/towers are all playable ground.

## 4. Graphics pass — story zone only (world.js; survival arena and sky untouched)
The flat single-color look is the problem. Required techniques:
- **Procedural CanvasTextures**: layered-noise rock texture with strata banding (used on all mesas/boulders with
  sane per-mesh repeats), mottled alien-soil floor texture with faint luminous speckles, and a darker/rustier
  metal-panel variant for the camp. sRGB color space, RepeatWrapping.
- **Vertex variation**: per-rock tint jitter (vertex colors or per-mesh material color scalar), noised/displaced
  silhouettes (keep colliders as inset AABBs), bevel-ish top edges on mesas; fake AO: darker strata toward bases
  and crevices (gradient in the texture or a second darker band material).
- **Denser detail scatter** (all InstancedMesh): pebbles/rubble, crystal shard clusters, glowing tuft patches —
  denser near paths, sparse elsewhere; keep the zone's draw calls ≤ ~650 total.
- **Zone atmosphere**: in `world.update`, lerp `scene.fog.color` (and optionally hemisphere tint) toward an
  alien teal-green set while the player is in the story zone (x > ~700), back to the arena palette otherwise
  (damped, cheap, exact restore in survival).
Quality bar: judged from in-game screenshots — cohesive, textured, painterly; no flat untextured slabs.

---

# V12 ADDENDUM — STORY REDESIGN "Basin Assault" (binding; supersedes the V8–V11 story MISSION structure;
# survival mode and all shared mechanics stay untouched. Built in three phases — each task states its phase.)

## Mission structure (the whole picture)
Open crater basin. Spawn on the west rim overlook — the whole basin and the shielded Foundry camp (far east) are
visible from spawn. **Three shield pylons** in three themed regions must be destroyed IN ANY ORDER; while any pylon
lives, an impassable energy barrier surrounds the camp. When all three fall, the barrier drops, the player enters
the camp, and the factory assembles its final product: **the Foundry Warden**, a three-phase boss. Warden dies →
factory goes up in a staged detonation → victory. Death = full mission restart (unchanged). The four V8 factory
targets are RETIRED as objectives (the camp buildings remain as scenery/cover; the Warden is the finale).
Flight doctrine: free, joyful flying for TRAVERSAL across the open basin (updrafts, pad launch lines); each
OBJECTIVE forces its region's combat style via defenses (below). No global flight nerfs. No storm ceilings or
invisible kill fields — every danger is visible and attackable.

## The basin (world.js — Phase A)
Zone footprint widens: x ≈ 1150–1700, z ≈ −220…+220 (update zoneMin/zoneMax, bounds, mapFootprint, hopNodes,
landingSpots, posts). Continuous walkable basin floor (V11 rules: falls land, only marked chasms kill — keep ≤2,
clearly vented). Landmarks and color-coding are mandatory: the camp glow always visible, each region has a
distinct bioluminescent hue.
- **West rim overlook (spawn)**: high shelf (~y 26) with ramps + a jump-pad line down; full-basin vista.
- **Spire field (NORTH, z −80…−200, lime/cyan hue)**: rock pinnacles up to ~y 45, **updrafts** (see player) and
  pad launch lines — the open-flight playground. Pylon A on the tallest pinnacle summit.
- **Canyon warren (SOUTH, z +80…+220, magenta hue)**: winding low canyons; a **pylon building** — an enemy
  structure whose only access is a ground **tunnel** (interior ceiling ≤ 3.2 m: jets are useless inside); Pylon B
  stands in its inner chamber. Interior needs cover, 2–3 rooms, and lighting.
- **Wreck field (WEST-CENTER, x 1200–1350 / z −40…+60, orange/gold hue)**: crashed capital-ship wreck + dropship
  graveyard, dense cover; Pylon C inside a hull breach with a clear arena floor around it (lockdown fight, Phase B).
- **Open center**: rolling floor, scattered mesas, free flight, sight lines to everything.
- **Camp (EAST, on its mesa)**: keep the V11 fortress/factory scenery; clear a large BOSS ARENA yard (~55 m
  across, mostly flat, some cover blocks, no chasms). **Camp barrier**: a visually shimmering energy wall ringing
  the camp (segmented tall AABB wall colliders + an additive shield shader look, subtle scroll); world exposes
  `setCampBarrier(on)` (colliders + visuals toggle together; ON by default, reset by resetFactory-equivalent).
- **Pylons**: ONE shared obelisk design (tall tapered monolith, rotating emitter rings, humming glow) with
  region-tinted variants and different mountings. World exposes `story.pylons: [{ position, radius, label,
  region }]` ×3 plus `destroyPylon(i)` (wreck/extinguish visuals) and reset. Pylon hp/structure wiring is
  story.js's job via registerStructure (hp ≈ 1200 each).
- **Vendors relocate** (cylinders, same station system): Shield — center-west crossroads (reachable in ~60 s);
  Scatter — spire-field edge; Plasma — warren mouth; Jet Tank — center crossroads; Rail — camp approach.
- **Defense installations (Phase B geometry may be stubbed in A, finished in B)**: 2 **AA batteries** (radar-dish
  flak towers, hp 600): one covering the spire field, one the camp approach; world exposes their zone data
  `{ position, radius, label }`. 3 **seeker nests** (organic-metal pod clusters, hp 300) in the wreck field.
  Visuals must telegraph function (dish sweep, nest pulsing).
- **Updrafts**: `world.updrafts: [{ x, z, radius, topY, strength }]` (≥4 in the spire field / center), with rising
  mote particles so they're visible.

## player.js (Phase A, small)
While airborne inside an updraft column (horizontal dist < radius, feet.y < topY): apply upward accel `strength`
(≈ 22 m/s², caps at the jet's vertical speed cap; stacks with jet but never exceeds the cap; no fuel cost).

## hud.js (Phase A)
- **M-key expanded minimap**: `justPressed('KeyM')` toggles (handled inside hud, story mode only): normal 168 px
  corner ↔ expanded ~440 px centered panel with a wider window (~520 m across), same fog/rotation/marker logic
  (shared code path, different size/scale params). Esc/pause/quit collapse it. Add M to the index.html controls
  list (maintainer note: already done — do not edit index.html).
- **Multi-objective compass & minimap**: show ALL live pylons (region-tinted chevrons/diamonds) simultaneously
  plus the camp marker; done pylons drop off. `story.objectives` remains the data source (now the pylons, then
  the Warden phase objective).
- Boss bar (Phase C): reuse showObjectiveHealth with a wider "WARDEN" variant driven by story.

## story.js (Phase A core; B/C hooks noted)
Full mission rewrite: briefing (IRIS: barrier, three pylons, any order — keep it terse); register the 3 pylons as
structures (hp 1200, score 400 each) with waypoints = all three live pylons (waypoint() returns the NEAREST live
one; objectives lists all); pylon destroyed → IRIS line + `world.story.destroyPylon(i)` + fx + barrier status
line; all three down → `world.setCampBarrier(false)`, IRIS "barrier down — get inside", waypoint = camp; player
crosses into the camp → PHASE A PLACEHOLDER: victory (storyComplete) — replaced in Phase C by the Warden fight.
Guards: dormant packs at each pylon + region patrol posts (use encounterPosts-style tables from world); camp
garrison as before. Dropship patrol pressure escalates per pylon destroyed (+1 squad frequency step; Phase B adds
the roaming enforcer). Restart/abort must reset the barrier, pylons, and everything else cleanly.

## Phase B (defenses — separate tasks later): AA flak zones (warning beeps ~1 s → flak bursts ~12 dmg/0.7 s vs
airborne players above ~4 m inside the radius, stops when the battery dies), seeker nests (sustained airborne
player in the wreck field → nest launches seekers, ≤3 alive per nest), wreck-pylon lockdown dome (entering the
arena seals it — segmented wall colliders + visual — until its guard waves die), **Turret enemy returns as a
STORY-ONLY spawnable** (the V3 "all enemies move" rule is survival-only per the design owner; resurrect the class,
story spawns them at AA/camp posts), escalating patrols.
## Phase C (finale): the Foundry Warden — giant walker boss (~6 m), three weak-point phases via registerStructure
(leg armor → back thrusters → core), arm-cannon volleys, stomp shockwave, charge, jet-hop slam (phase 2), and an
ANTI-HOVER tracking beam (locks onto players airborne > ~1 s in the arena, ramping damage — grounded play is
safe from it); dropship adds per phase; staged factory detonation on death → victory. Boss audio suite.

---

# V13 ADDENDUM — Basin Assault iteration 2 (binding; overrides V12 where they conflict)

## 1. Flak is DEAD; turrets are the anti-air (story.js + world.js)
Remove the AA flak auto-damage system entirely (lock-on, bursts, setFlakWarning usage, 'flakWarn'/'flakFire' calls —
audio defs may remain unused). The AA battery structures and their zones are RETIRED: world removes the battery
rigs (reuse the towers as plain turret perches). Anti-air/area pressure now comes from TURRET enemies firing their
normal dodgeable bolts: pre-placed (dormant) from mission start at ~7 posts — the two former AA towers, the camp
walls/towers, and one per pylon approach. Turrets NEVER respawn: once destroyed they are gone for the whole run
(including across lives, §6). hud.setFlakWarning may remain but must never be called.

## 2. Hives are the spawner mechanic (world.js + story.js)
Dropship patrols, escalation deliveries, and boss dropship adds are ALL RETIRED (the dropship code stays for
survival). Instead, destroyable SPAWNER structures (registerStructure, health bars, IRIS-telegraphed):
- **Melee hives** (current nest look; hp 300, score 200): ~7 scattered across the whole basin — near routes,
  pylon approaches, the wreck field. While alive and the player is within ~55 m: spawn 1 ripper every ~7 s
  (≤3 of its rippers alive at once, spawned AWAKE).
- **Seeker hives** (hp 300, score 250): 3, ONLY in the camp/boss area, VISUALLY DISTINCT from melee hives
  (taller chimney-like pods, different hue/silhouette, airborne motes). Same logic but spawn seekers
  (≤2 alive each, every ~8 s) while the player is in the camp.
- **Fabricator pylons** (hp 500, score 300): 2, in the camp, visually distinct from the SHIELD pylons (squat
  industrial spawner rigs on the factory aprons): spawn 1 grunt every ~9 s (≤2 alive each) while the player is
  in the camp. In the main area ONLY hives/fabricators spawn enemies — during the Warden fight they ARE the add
  mechanic (destroying them quiets the arena; the Warden itself gains no other adds).
Enforcer (post-2nd-pylon sentinel) stays. Pre-placed dormant packs stay.

## 3. Lockdown dome: REMOVED (V13.1 design-owner decision — world.js + story.js)
The wreck-pylon shield dome is cut entirely (it was glitchy): world DELETES setLockdown, the wall colliders, and
the dome visuals. The wreck pylon keeps its two-wave guard AMBUSH as a plain trigger (player within ~20 m of the
pylon → wave 1: 4 rippers + 1 brute, awake; wave 1 dead → wave 2: 5 rippers; once per run) — no walls, no dome,
the player may retreat freely.

## 4. Vendor placement rework (world.js)
- **Shield** and **Jet Tank** cylinders move NEAR THE SPAWN overlook (on the descent path / first floor shelf —
  visible from the pad line down).
- Gun cylinders become FINDABLE rewards near the pylons (tucked but discoverable — behind/beside, on a ledge,
  marked by their glow): **Scatter at the warren tunnel ENTRANCE area** (before going in), **Plasma** in the
  wreck field near Pylon C's approach, **Rail** on the spire-field flank near Pylon A / camp approach.

## 5. The tunnel becomes a mountain (world.js)
The warren pylon building is re-themed and enlarged: a proper MOUNTAIN/HILL massif (organic rock, part of the
southern canyon wall) with the tunnel bored into it: wider/taller bore (~4.5 m wide, ~3.6 m ceiling — still no
real flying), a larger interior: 3–4 chambers over ~40+ m of path with cover, glow flora veins, and the pylon in
a tall terminal chamber (ceiling can open into a small skylight shaft — no exterior access, light only).
Exterior reads as a mountain, not a box. Interior posts/hopNodes updated.

## 6. THREE LIVES (main.js — maintainer — plus small player.js/hud.js tasks)
Story mode only: `state.lives` starts at 3. Death with lives remaining: big overlay beat (~3 s, hud message
"SIGNAL LOST — n LIVES REMAINING"), then AUTO-respawn: `player.revive()` (NEW small player.js API: refill
health/shield-to-max/fuel, clear velocity/jet state, reposition at world.playerSpawn, emit 'playerRespawn' —
KEEPS maxShield/maxFuel/weapons), `state.score = 0` (points lost), world state persists (enemies, destroyed
things, hives, turrets, purchases all stay as they are). Third death → the normal dead screen → redeploy = full
mission restart (lives back to 3). hud.js: a small LIVES pip row (▮▮▮) beside the health bar, story only.
Survival is untouched (single death, unchanged).

## 7. IRIS chip moves to TOP-CENTER (hud.js)
Directly under the compass strip (stacking above/with the objective/boss bars without overlap — define a fixed
vertical stack order: compass → IRIS chip → objective/boss bar).

## 8. Dash sound rework (audio.js)
Replace 'dash' with a JETPACK-THRUST burst: ~0.3 s of the jet-loop character compressed into a punch — filtered
pink-noise blast (lowpass sweep 2.2k→500 Hz) over a low sine/saw rumble thump, fast attack, tight release. It
should sound like a rocket burst, not moving air. Same conventions (cap, ramps, jitter).

## V14 mini-addendum
- The AA battery system is fully retired (already covered by V13 §1; towers remain as plain perches).
- **Rippers join SURVIVAL waves** (amending V3/V9's story-only note): wave n ≥ 2 adds `min(2 + n, 12)` rippers,
  delivered by the same dropships (shuffled through the squads like brutes). Everything else unchanged.

## V16.2 mini-addendum — minimap spawner rings honor fog of war
- The hive/fabricator rings added in V16.1 draw only where the fog mask has been revealed: `drawMinimap`
  samples a cached copy of the mask pixels (`fogRevealedAt(wx, wz)`, refreshed at most once per fog stamp,
  never per frame) and skips any spawner whose world position is still under fog (alpha ≥ 140).
- Vendors, objective diamonds, and the camp ring keep their always-visible above-fog behavior — only
  spawner rings are gated. Destroyed spawners still drop off immediately (alive-list read is unchanged).

## V17 addendum — survival minimap + pause-screen controls

### 1. Minimap in survival (amends V8's story-only minimap)
The rotating fog-of-war minimap — M-key expand included — runs in BOTH modes. The compass strip stays
story-only (it exists to point at story objectives).

- **world.js** exports a `survival` object mirroring the story map contract:
  `survival: { zoneMin: {x,z}, zoneMax: {x,z}, mapFootprint }` covering the survival arena
  (soft enemy bounds are ±110 m; use zoneMin (-120,-120) / zoneMax (120,120)). `mapFootprint`
  uses the exact story rect convention — `{x, z}` = MIN corner, `w/d` = extents, `level` 0|1 —
  derived from the ACTUAL constructed geometry (the `platforms` array entries carry `{x, y, z, r}`;
  a disc of radius r becomes its bounding square). Include the hub main deck, the satellite
  platforms, and any other large walkable decks. `level`: platform top y < 15 → 0 (darker),
  else 1 (brighter) — elevation reads at a glance, same as the story mesa convention.
- **hud.js**: the mask bounds (`ensureMask`) and the footprint source in `drawMinimap` select by
  `ctx.state?.mode` — story → `world.story`, anything else → `world.survival`. The fog mask must
  fully reset when the active zone changes (a mask-dimension change already calls `resetFog`;
  also reset when `maskMinX/maskMinZ` move so equal-sized zones can never leak fog). The M-key
  expand gate drops its `mode === 'story'` check (any mode, while playing, minimap on).
  Objective diamonds, the waypoint emphasis, and the gold camp ring draw ONLY in story mode.
  Vendor dots drop the cylinder-only variant filter so survival wall stations show — the existing
  130 m gate already excludes the other zone's stations. Enemy blips, spawner rings (fog-gated),
  north tag and player arrow are already mode-agnostic and stay unchanged.
- **main.js**: `hud.setMinimap(true)` for both modes (the menu/quit off-path stays as is);
  `setCompass` keeps its story gate.
- **index.html**: the start-screen controls line for M drops its "(story)" qualifier.

### 2. Pause screen shows the controls
`#screen-paused` shows the same `.controls` grid as the start screen — identical markup and
classes, placed between the "Click to resume" line and the Quit button. Duplicated static markup
is fine (no build step); keep the two lists content-identical.
