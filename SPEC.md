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
