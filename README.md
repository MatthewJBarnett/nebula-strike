# Nebula Strike

A Doom-style shooter in the browser with two modes — **Survival** (endless dropship waves on Halcyon Station)
and **Story: Basin Assault** (an open alien crater — destroy three shield pylons in any order across three themed
regions, guided by your AI handler IRIS, then breach the camp and bring down the Foundry Warden boss; three lives
per run, destroyable enemy hives, findable gun vendors, a scrolling compass, and a fog-of-war minimap (M expands it) — with a Skyrim-style compass, a fog-of-war minimap, and teleporter vendors along
the route). A shooter — space station floating in a painted nebula, a jetpack, four weapons,
and escalating waves of drones, seekers, sentinels, turrets and wraiths. Built with Three.js (r170, loaded from a CDN);
everything else — level, enemies, weapons, particles, sky shader, HUD and all sound effects — is procedural. No build step.

## Play

**macOS:** double-click `play.command` (starts a local server and opens the game in your browser).

Or start any static server — the game has to be served over HTTP (ES modules don't load from `file://`):

```bash
python3 tools/serve.py 8765
```

then open <http://127.0.0.1:8765/> in Chrome/Edge/Firefox/Safari and click **Click to launch**.
Pick **Survival** or **Story** from the menu. The menu keeps your **top-5 survival high scores** (points/kills/wave,
stored in the browser); you can quit to the menu from the pause, death, and victory screens.
(Any static server works, e.g. `npx serve .` — the game needs an internet connection the first time so the browser
can fetch Three.js.)

## Controls

| Input | Action |
|---|---|
| `W A S D` | Move |
| Mouse | Look · **LMB** fire |
| `Space` | Jump — **hold in the air to fire the jetpack** (fuel bar bottom-left, refills on the ground) |
| `Shift` | Sprint on the ground · **jet dash** mid-air (costs a little fuel) |
| `1` – `4` / wheel | Pulse Blaster (∞) · Scatter Gun · Plasma Launcher · Arc Rail (hold to charge, release to fire) |
| `E` | Buy weapons, ammo, the Aegis Shield, and jet tank upgrades at glowing wall stations (spend points from kills) |
| `Esc` | Pause (click to resume) |

Glowing cyan discs are **jump pads**. Destroyed enemies sometimes drop pickups: orange = ammo,
gold = points crystal (health regenerates on its own; jet fuel recharges on the ground). Dropships deliver walker troops — they have short-burst jetpacks (yours is
stronger) — and the rare flyers are the dangerous ones. A procedural synthwave soundtrack follows the combat intensity.
Falling off the station is fatal.

## Project layout

```
index.html        shell, overlays, import map
src/main.js       renderer, HDR bloom pipeline, lights, game flow, main loop
src/core.js       input (pointer lock), events, seeded random, math helpers
src/sky.js        procedural skybox shader (nebula, stars, galactic band, ringed gas giant, moon, sun, aurora)
src/world.js      "Halcyon Station" level geometry + AABB colliders, raycast, jump pads, spawn tables
src/player.js     FPS controller: movement, jetpack, collision, camera feel
src/enemies.js    enemy types, AI (orbit / seek / blink / turret), projectiles, waves
src/weapons.js    four weapons, procedural viewmodels, hit resolution
src/particles.js  pooled GPU point particles, beams, rings, light flashes
src/pickups.js    floating pickups and drops
src/hud.js        DOM HUD, crosshair, damage feedback, overlays
src/audio.js      fully synthesized WebAudio sound effects, jetpack loop, ambient pad
SPEC.md           the module contract the code was built against
tools/check.sh    ES-module syntax check using macOS JavaScriptCore (no Node needed)
tools/serve.py    tiny no-cache static server
```

Debugging: `window.NS` exposes the game context in the console (`NS.tick(dt)` steps the simulation, `NS.bloom.enabled`
toggles bloom, `NS.player`, `NS.enemies.list`, …).
