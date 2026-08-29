// story.js — Story-mode mission controller: "Basin Assault" (V12 Phases A+B+C, V13 iteration 2).
//
// V13 supersedes the V12 defense/delivery layer. The mission still runs on the open
// crater basin: three region-themed SHIELD PYLONS (spire field north, canyon warren
// south, wreck field west) must be destroyed IN ANY ORDER; while any pylon lives an
// energy barrier seals the Foundry camp. All three down → the barrier drops, the
// player crosses into the camp mesa and the factory assembles the FOUNDRY WARDEN:
// a 3 s telegraphed assembly beat (IRIS + alarm + fx at world.story.bossArena.center),
// then enemies.spawnWarden raises the boss. Enemies own the walker itself (movement,
// attacks, the three tracked weak-point structures at 500/500/1000 score); this module
// sequences the encounter:
//  - drives hud.showBossHealth EVERY frame from the current weak-point hp fraction
//    (label per phase: LEG ARMOR → THRUSTERS → CORE),
//  - onPhase → IRIS coaching lines ONLY (V13 §2: NO dropship adds — the camp's
//    seeker hives + fabricators ARE the add mechanic; they keep producing during the
//    fight while they live, and destroying them quiets the arena),
//  - onDefeated → collapse beat, then the STAGED FACTORY DETONATION (destroyTarget
//    0..3 staggered ~0.8 s, pylon-style triple blasts + 'explosionBig' each), IRIS
//    closers, ~5 s → storyComplete,
//  - death/abort mid-fight: warden.abort(), factory intact, camp-entry re-armed on
//    restart (the boss bar is dropped by hud's own screen/restart clears + fade).
//
// V13 §1/§2/§3 (the whole V12 Phase B defense layer is REBUILT):
//  - FLAK IS DEAD: no AA lock-on/burst logic, no setFlakWarning/setAAActive calls,
//    no 'flakWarn'/'flakFire', no AA battery structure registration. Anti-air is now
//    TURRET enemies: dormant story-only spawns on world.story.turretPosts at begin().
//    Turrets NEVER respawn within a run — destroyed post indices go into a
//    RUN-PERSISTENT set (untouched by reset()/abort(), cleared only by begin(), i.e.
//    a full restart; §6: begin() is NOT re-run on a life loss, so dead turrets stay
//    dead across lives for free — the set is the explicit contract + belt-and-braces
//    should any future flow ever re-spawn posts mid-run).
//  - HIVE SPAWNERS replace every dropship delivery (patrol pressure, escalation, boss
//    adds — spawnShipSquad is gone from story; the dropship code stays for survival).
//    Three spawner kinds, each registered as a destructible structure (world owns the
//    visuals; guarded destroy calls) with health bars + a one-time IRIS telegraph
//    line per KIND on first production:
//      melee hives   (hp 300, score 200): player within ~55 m → 1 ripper /~7 s, ≤3
//                    of its rippers alive at once, spawned AWAKE;
//      seeker hives  (hp 300, score 250): player inside the camp → 1 seeker /~8 s,
//                    ≤2 alive each (camp/boss area only);
//      fabricators   (hp 500, score 300): player inside the camp → 1 grunt /~9 s,
//                    ≤2 alive each.
//    Spawned-ref tracking is pooling-safe (id compare — see pruneCount).
//  - LOCKDOWN DOME REMOVED (V13.1): no world.setLockdown, no dome. The wreck pylon
//    keeps a plain two-wave guard AMBUSH: player within ~20 m of the live pylon →
//    wave 1 (4 rippers + 1 brute, awake); wave 1 dead → wave 2 (5 rippers). Once per
//    run, no walls — the player may retreat freely.
//  - ENFORCER stays: after the SECOND pylon, one awake sentinel (spawnAt {hpMul:1.6})
//    hunts the player from the camp; killed → stays dead (score ×1.5, restored on
//    release so the pooled sentinel can never leak the boost into survival).
//
// V13 §6 lives interplay: NOTHING here listens to the death→revive flow — a life loss
// resets nothing in story (main calls player.revive() only; begin()/abort() run solely
// on full restart/quit paths). Spawner gating simply pauses while the player is dead.
//
// World owns every visual (`ctx.world.story.pylons`, `destroyPylon(i)`, the barrier
// via `ctx.world.setCampBarrier(on)`, the hive/fabricator rigs + their destroy swaps);
// enemies own the structure hit-proxies, dormancy and pooling — this module only
// sequences them:
//  - registers the 3 pylons via enemies.registerStructure (hp 1200, score 400),
//    boss-bar feedback on EVERY hit (hud.showObjectiveHealth) + 66/33 % fx pulses,
//  - `objectives` lists ALL live pylons from the briefing on (region key + tint per
//    entry for the hud's multi-marker compass/minimap), then the camp objective,
//  - waypoint() = NEAREST live pylon, then campCenter,
//  - dormant guard packs at each pylon + per-region patrol packs from the world post
//    tables (V10 dormancy — one IRIS contact line per pack on first wake) + the camp
//    garrison and its drone patrol.
//
// Inert in survival: main.js calls begin()/update() in story mode only, and update()
// additionally gates on `active` + `state.mode`. begin()/abort()/restart are clean:
// barrier back ON, pylon/hive visuals reset (guarded resetFactory/resetPylons/
// resetDefenses/resetHives — whichever the world exports), every timer/queue/ref
// cleared, and a generation counter orphans any structure callback enemies might
// still hold (the structures themselves are wiped by enemies.clear(), which main
// calls around every abort()/begin()).
// All timers are dt-driven seconds; no per-frame allocations in update().
import * as THREE from 'three';

export function createStory(ctx) {
  // ---------- tuning ----------
  const PYLON_HP = 1200, PYLON_SCORE = 400;   // V12: per-pylon registerStructure wiring
  const AGGRO_GUARD = 38, AGGRO_CAMP = 45;    // dormant-pack aggro ranges (m)
  const BRIEF_START = 1.2, BRIEF_GAP = 3.5;   // IRIS briefing stagger (s)
  const COMPLETE_DELAY = 7.0;                 // DEGRADED-BUILD fallback only (no spawnWarden export):
                                              // placeholder victory → storyComplete (s)
  const STAGE_AT = [0.05, 0.4, 0.85];         // staged pylon-death explosions (s offsets)
  const STAGE_SCALE = [1.7, 1.4, 2.6];        // …their particles.explode scales (last = biggest)
  const CAMP_GUARDS = ['ripper', 'ripper', 'ripper', 'ripper', 'grunt', 'grunt', 'brute'];

  // ---------- V13 §2 hive spawner tuning (all story-only, all dt-based) ----------
  // One config per spawner KIND. `arrays`/`destroys` are candidate world export names
  // (checked in order — guarded, so a world build without the V13 rigs simply has no
  // spawners; the V12 world's wreck-field `seekerNests` degrade into melee hives).
  const SPAWNER_KINDS = [
    { key: 'melee', labelBase: 'Ripper Hive',
      arrays: ['meleeHives', 'ripperHives', 'hives', 'seekerNests'],
      destroys: ['destroyMeleeHive', 'destroyHive', 'destroyNest'],
      hp: 300, score: 200, type: 'ripper', period: 5, maxAlive: 3,   // V16: faster
      gate: 'near', gateR: 55, hitR: 2.4, spawnY: 1.0,
      contact: 'Hive spawner active — it will keep birthing rippers until you burn it out.',
      down: 'Hive burned out — that spawner is done.' },
    { key: 'seeker', labelBase: 'Seeker Hive',
      arrays: ['seekerHives'],
      destroys: ['destroySeekerHive', 'destroyHive'],
      hp: 300, score: 250, type: 'seeker', period: 6, maxAlive: 2,   // V16: faster
      gate: 'camp', hitR: 2.4, spawnY: 2.5,
      contact: 'Seeker hives in the yard are launching — kill the chimney pods or keep dodging.',
      down: 'Seeker hive down — clearer skies over the yard.' },
    { key: 'fab', labelBase: 'Grunt Fabricator',
      arrays: ['fabricators', 'fabricatorPylons', 'fabPylons'],
      destroys: ['destroyFabricator', 'destroyFab'],
      hp: 500, score: 300, type: 'grunt', period: 7, maxAlive: 2,    // V16: faster
      gate: 'camp', hitR: 3.2, spawnY: 1.0,
      contact: 'Fabricator rig online — it will keep printing walkers until you wreck it.',
      down: 'Fabricator destroyed — no more fresh walkers from that rig.' },
  ];
  const SPAWNER_RETRY = 1.0;                  // s until re-check when a hive is at its alive cap

  // ---------- V13 §3 wreck-pylon ambush (plain trigger — the lockdown dome is CUT) ----------
  const AMBUSH_RANGE = 20;                    // approach to the live wreck pylon that trips it (m)
  const AMBUSH_WAVES = [                      // awake guard waves, once per run, no walls
    ['ripper', 'ripper', 'ripper', 'ripper', 'brute'],
    ['ripper', 'ripper', 'ripper', 'ripper', 'ripper'],
  ];
  const ENFORCER_HP_MUL = 1.6, ENFORCER_SCORE_MUL = 1.5;

  // ---------- V12 Phase C finale tuning (the Warden itself lives in enemies.js) ----------
  const ASSEMBLY_TIME = 3.0;                  // camp entry → the Warden rises (telegraphed warning, s)
  const BOSS_LABELS = ['WARDEN — LEG ARMOR', 'WARDEN — THRUSTERS', 'WARDEN — CORE'];
  const DETONATE_LEAD = 1.4;                  // Warden down → first factory target blows (s)
  const DETONATE_GAP = 0.8;                   // stagger between the four destroyTarget(i) beats (s)
  const CLOSER_1_AT = 5.6, CLOSER_2_AT = 8.6; // IRIS closers after the defeat (s offsets)
  const ENDING_COMPLETE = 13.6;               // defeat → storyComplete (~5 s after the closers begin)

  // ---------- phase enum ----------
  const PH_IDLE = 0;      // not running
  const PH_PYLONS = 1;    // any-order pylon hunt, barrier up (hives/turrets/ambush live here)
  const PH_BREACH = 2;    // all pylons down, barrier dropped — get inside the camp
  const PH_CAMP = 3;      // player inside: 3 s assembly warning → the Warden rises
  const PH_BOSS = 4;      // Phase C: the Foundry Warden fight (boss bar driven every frame;
                          //          camp hives/fabricators keep producing — they ARE the adds)
  const PH_FALL = 5;      // Warden dead: collapse + staged factory detonation + IRIS closers
  const PH_COMPLETE = 6;  // storyComplete emitted

  // ---------- per-region tables ----------
  const REGION_ORDER = ['spire', 'warren', 'wreck'];
  const REGIONS = {
    spire: {    // NORTH spire field — lime/cyan hue, open-flight playground
      color: ctx.PALETTE.lime,
      guards: ['ripper', 'ripper', 'grunt'],                       // dormant pack at the pylon
      patrol: ['grunt', 'grunt', 'ripper', 'ripper'],              // dormant pack on the region posts
      contactGuard: 'Contact — the summit guard is waking up. They will not give up that pinnacle quietly.',
      contactPatrol: 'Patrol pack coming online in the spire field. Watch the pinnacles above you.',
      down: 'Spire pylon down — that summit is dark.',
    },
    warren: {   // SOUTH canyon warren — magenta hue, tunnel fight (no jets inside)
      color: ctx.PALETTE.magenta,
      guards: ['ripper', 'ripper', 'grunt', 'grunt'],
      patrol: ['ripper', 'ripper', 'ripper', 'grunt'],
      contactGuard: 'Contact in the pylon chamber — tight quarters, no jets. Make every shot count.',
      contactPatrol: 'Sleepers waking in the canyon warren. They know those tunnels better than you do.',
      down: 'Warren pylon down. Nice tunnel work, Striker.',
    },
    wreck: {    // WEST-CENTER wreck field — orange/gold hue, dense cover (ambush arena)
      color: ctx.PALETTE.orange,
      guards: ['ripper', 'ripper', 'ripper', 'brute'],
      patrol: ['ripper', 'ripper', 'grunt', 'brute'],
      contactGuard: 'Contact at the hull breach — the wreck guard is live. Heavy signature among them.',
      contactPatrol: 'Movement in the wreck field — a patrol pack just lit up between the hulls.',
      down: 'Wreck-field pylon down — the graveyard is quiet again.',
    },
  };

  // ---------- IRIS dialogue (hud prefixes "IRIS ▸") ----------
  const BRIEFING = [
    'Clean drop, Striker. That glow on the eastern mesa is the Foundry — and it\'s shielded.',
    'Three pylons feed the camp barrier: the spire summit north, the warren tunnels south, the wreck field west.',
    'Kill all three — any order. The barrier dies with the last one. Waypoints are live.',
    'Every pylon is guarded — hive spawners seed the routes and turret posts cover the air lanes. All of it can burn.',
  ];
  const BARRIER_2 = 'Camp barrier is degrading. Two emitters still feeding it.';
  const BARRIER_1 = 'Barrier is critical — one pylon between you and the Foundry.';
  const BARRIER_DOWN = 'Barrier is DOWN. Get inside the camp and end this, Striker.';
  const GUARD_LINE = 'Camp garrison is live — every gun in the yard just lit up.';
  // V13 §3 ambush beats (once per run) + the enforcer beats.
  const AMBUSH_ON = 'Ambush! The wreck guard is up — two waves, and they are coming to you.';
  const AMBUSH_W2 = 'Second wave moving in through the hulls — hold or fall back, your call.';
  const AMBUSH_CLEAR = 'Wreck guard is down. That pylon is all that is left in there.';
  const ENFORCER_LINE = 'Warning — the Foundry just launched an ENFORCER. Heavy sentinel, reinforced hull, and it is hunting YOU.';
  const ENFORCER_DOWN = 'Enforcer destroyed. That was the meanest thing on their rack — keep moving.';
  // Phase C: the Foundry Warden encounter (assembly warning → phase coaching → finale).
  const ASSEMBLY_LINE = 'Massive power spike — the factory floor is opening. They are assembling something BIG. Stand ready!';
  const WARDEN_RISE = 'Contact — FOUNDRY WARDEN. Six meters of walker armor. Strip its LEG PLATING — and when it raises a foot, JUMP the shockwave.';
  const BOSS_P2_LINE = 'Leg armor stripped! Its back THRUSTERS are exposed — flank it or take the high line. Careful: hover too long and its tracking beam will burn you out of the sky.';
  const BOSS_P3_LINE = 'Thrusters are dead — it is limping. The CORE in its chest is glowing wide open. Jump the ring-novas and finish it!';
  const BOSS_HIVE_LINE = 'Its escorts are coming out of the hives and fabricators — burn the spawners and the yard goes quiet.';
  const BOSS_DOWN_LINE = 'Warden core breach — it is coming apart! Clear the pad, the cascade is jumping to the factory!';
  const CLOSER_1 = 'Confirmed — every assembly bay is burning. The Foundry is a crater, Striker.';
  const CLOSER_2 = 'Outstanding work. Halcyon breathes easier tonight — exfil is spinning up. Stand by.';
  // Degraded-build fallback ONLY (no enemies.spawnWarden / no arena): placeholder victory beat.
  const VICTORY_1 = 'You\'re inside the wire — the Foundry\'s defenses are broken.';
  const VICTORY_2 = 'Outstanding, Striker. Halcyon breathes easier tonight — exfil is spinning up. Stand by.';

  // ---------- state (fully reset by abort()) ----------
  const objectives = [];      // PUBLIC: [{ label, position, done, region, color }] — the live pylons
                              // (the camp is the hud's own dedicated gold marker, not an objective entry)
  const pylons = [];          // the same 3 entries, held privately (+ fxStage/index/radius)
  const msgQueue = [];        // scheduled IRIS lines { at, text, dur? }, ascending; head index avoids shifts
  let msgHead = 0;
  const fxQueue = [];         // staged explosions { at, x, y, z, scale, color, ring, snd }
  const clusters = [];        // V10 dormant packs: { members: Enemy[], line, fired } — refs polled
                              // in update() for the first wake; forgotten by abort()/on firing
  let storyZone = null;       // ctx.world.story, captured in begin()
  let phase = PH_IDLE;
  let missionTime = 0;
  let pylonsLeft = 0;
  let completeAt = Infinity;  // missionTime at which to emit storyComplete
  let generation = 0;         // bumped by begin()/abort(); stale structure callbacks bail out
  let errorLogged = false;

  // ---------- V13 spawner/defense state (fully reset by abort()) ----------
  const spawners = [];        // per hive/fabricator: { kind (SPAWNER_KINDS entry), pos, index,
                              //   dead, timer, gateR, spawned: [{e,id}], label }
  const spawnerContactSent = [false, false, false];   // one-time telegraph per KIND (index-aligned)
  const turretRefs = [];      // live story turrets: [{e, id, index}] — id-checked (pooling-safe)
  const destroyedTurrets = new Set();   // RUN-persistent destroyed turret post indices — NOT
                              // touched by reset()/abort(); cleared ONLY in begin() (= a full
                              // restart). §6: begin() never re-runs on a life loss, so a dead
                              // turret can never come back mid-run.
  const ambush = { fired: false, stage: 0, wave: [] };  // stage 0 idle → 1/2 waves → 3 done;
                              // `fired` never rearms within a run. wave = [{e,id}] refs
  let wreckPylon = null;      // the 'wreck' region pylon entry (ambush anchor)
  let enforcer = null;        // { e, id, baseScore } — watched for death (score restore + IRIS line)
  let enforcerSpawned = false;// once per run, after the SECOND pylon falls

  // ---------- Phase C boss state (fully reset by abort()) ----------
  let warden = null;          // enemies.spawnWarden handle ({ warden, abort } — see wardenFrac)
  let wardenAt = Infinity;    // missionTime at which the assembly warning ends and the Warden rises
  let bossPhase = 0;          // 0 none, 1..3 = current weak-point phase (label + bar source)

  const _v = new THREE.Vector3();   // module scratch

  // ---------- helpers ----------
  function queueMsg(at, text, dur) {
    let i = msgQueue.length;                  // sorted insert (queue is ≤ ~6 entries)
    while (i > msgHead && msgQueue[i - 1].at > at) i--;
    msgQueue.splice(i, 0, { at, text, dur });
  }

  /** Horizontal distance from (px, pz) to campCenter; Infinity when the camp is unknown. */
  function campDistAt(px, pz) {
    const c = storyZone?.campCenter;
    return c ? Math.hypot(px - c.x, pz - c.z) : Infinity;
  }

  /** Canonical region key for a pylon from its world `region`/`label` string
   *  (accepts theme or cardinal names); index order is the spec fallback. */
  function regionKey(str, idx) {
    const s = typeof str === 'string' ? str.toLowerCase() : '';
    if (s.includes('spire') || s.includes('north')) return 'spire';
    if (s.includes('warren') || s.includes('canyon') || s.includes('south')) return 'warren';
    if (s.includes('wreck') || s.includes('west')) return 'wreck';
    return REGION_ORDER[idx % REGION_ORDER.length];
  }

  /** Region key for an arbitrary point: nearest pylon's region (index fallback). */
  function regionForPos(p, fallbackIdx) {
    let best = REGION_ORDER[fallbackIdx % REGION_ORDER.length], bd = Infinity;
    for (let i = 0; i < pylons.length; i++) {
      const t = pylons[i];
      const d = Math.hypot(t.position.x - p.x, t.position.z - p.z);
      if (d < bd) { bd = d; best = t.region; }
    }
    return best;
  }

  /** n jittered posts ringing `c` at ~radius r (begin()-time only — not a hot path).
   *  Plain {x,y,z} objects: walkers ground-snap after spawnAt copies them. */
  function ringPosts(c, r, n) {
    const posts = [];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + (Math.random() - 0.5) * 0.6;
      const rr = r * (0.8 + Math.random() * 0.35);
      posts.push({ x: c.x + Math.cos(a) * rr, y: c.y + 1, z: c.z + Math.sin(a) * rr });
    }
    return posts;
  }

  /** Count the live tracked spawns in `refs` ([{e, id}]), pruning dead/recycled entries in
   *  place (swap-remove, no allocations). Pooled enemies get a fresh `id` on every spawn,
   *  so an id mismatch means the ref was recycled — never miscounted as ours. */
  function pruneCount(refs) {
    for (let i = refs.length - 1; i >= 0; i--) {
      const r = refs[i].e;
      if (r && r.alive && r.id === refs[i].id) continue;
      refs[i] = refs[refs.length - 1];
      refs.pop();
    }
    return refs.length;
  }

  /** First world export from `names` that is a non-empty array (guarded contract probe). */
  function firstArray(sz, names) {
    for (let i = 0; i < names.length; i++) {
      const a = sz?.[names[i]];
      if (Array.isArray(a) && a.length) return a;
    }
    return null;
  }

  /** Call the first world destroy-visual export from `names` (event-scale, guarded). */
  function callDestroy(names, idx) {
    const sz = storyZone;
    if (!sz) return;
    for (let i = 0; i < names.length; i++) {
      if (typeof sz[names[i]] === 'function') { sz[names[i]](idx); return; }
    }
  }

  // ---------- pylon feedback ----------
  /** Battle-damage pulse at a pylon (66 % / 33 % hp milestones). */
  function damagePulse(t, heavy) {
    const P = ctx.particles, C = ctx.PALETTE;
    P?.emit?.({ pos: t.position, count: heavy ? 30 : 18, spread: 1, speed: heavy ? 10 : 6,
      life: 0.9, size: 0.4, sizeEnd: 0.05, color: t.color ?? C.orange, colorEnd: C.red, drag: 1.5 });
    P?.flash?.(t.position, heavy ? C.red : C.orange, heavy ? 9 : 6, 0.2, 22);
    if (heavy) P?.ring?.(t.position, t.color ?? C.orange, Math.max(3, t.radius), 0.45);
    ctx.audio?.play?.('explosion', { pos: t.position, volume: heavy ? 0.9 : 0.55 });
  }

  function onPylonDamaged(gen, t, hpFraction) {
    if (gen !== generation || t.done) return;
    // Boss-style objective health bar refreshed on EVERY hit (killing blow shows 0 %).
    ctx.hud?.showObjectiveHealth?.(t.label, hpFraction);
    if (t.fxStage < 1 && hpFraction <= 0.66) { t.fxStage = 1; damagePulse(t, false); }
    if (t.fxStage < 2 && hpFraction <= 0.33) { t.fxStage = 2; damagePulse(t, true); }
  }

  function onPylonDestroyed(gen, t) {
    if (gen !== generation || t.done) return;
    t.done = true;
    pylonsLeft--;
    storyZone?.destroyPylon?.(t.index);       // intact obelisk → wreck/extinguish (world owns it)
    // Staged triple blast around the pylon (first bang + sting land immediately).
    const r = Math.max(2.5, t.radius * 0.9);
    for (let k = 0; k < 3; k++) {
      fxQueue.push({
        at: missionTime + STAGE_AT[k],
        x: t.position.x + (Math.random() - 0.5) * r,
        y: t.position.y + Math.random() * r * 0.9 + 1,
        z: t.position.z + (Math.random() - 0.5) * r,
        scale: STAGE_SCALE[k],
        color: k === 1 ? ctx.PALETTE.red : (t.color ?? ctx.PALETTE.orange),
        ring: k === 2,
        snd: k > 0,
      });
    }
    ctx.audio?.play?.('explosionBig', { pos: t.position });
    ctx.audio?.play?.('objective');
    // The SECOND pylon kill launches the roaming enforcer (once per run).
    if (!enforcerSpawned && pylonsLeft === 1) spawnEnforcer();
    queueMsg(missionTime + 1.0, REGIONS[t.region].down);
    if (pylonsLeft > 0) {
      queueMsg(missionTime + 3.0, pylonsLeft === 2 ? BARRIER_2 : BARRIER_1, 3);
    } else {
      dropBarrier();
    }
  }

  // ---------- mission beats ----------
  /** All pylons down: kill the barrier. The camp itself is NOT pushed into `objectives`
   *  — the hud draws its own dedicated gold camp marker from world.story.campCenter,
   *  and waypoint() already points there in PH_BREACH. */
  function dropBarrier() {
    phase = PH_BREACH;
    ctx.world?.setCampBarrier?.(false);       // colliders + shimmer visuals toggle together
    ctx.audio?.play?.('alarm', { pos: storyZone?.campCenter ?? null, volume: 0.9 });
    queueMsg(missionTime + 3.0, BARRIER_DOWN, 4);
  }

  /** Player crossed into the camp mesa area (barrier already down).
   *  V12 PHASE C: a ~3 s telegraphed ASSEMBLY WARNING (IRIS + 'alarm' + fx pulses at
   *  the arena center), then the Foundry Warden rises (startBossFight, update()-timed). */
  function enterCamp() {
    phase = PH_CAMP;
    const a = storyZone?.bossArena?.center ?? storyZone?.campCenter ?? null;
    ctx.audio?.play?.('alarm', { pos: a, volume: 1.0 });
    ctx.hud?.aiMessage?.(ASSEMBLY_LINE, { duration: 3 });
    if (a) {
      for (let k = 0; k < 3; k++) {           // rising warning pulses over the assembly beat
        fxQueue.push({ at: missionTime + 0.4 + k * 0.9, x: a.x, y: a.y + 1.2, z: a.z,
          scale: 0.8 + k * 0.2, color: ctx.PALETTE.red, ring: true, snd: k > 0 });
      }
    }
    wardenAt = missionTime + ASSEMBLY_TIME;
  }

  // ================================================================ V12 PHASE C finale
  // Enemies own the Warden (movement, attacks, the three tracked weak-point structures,
  // scores 500/500/1000); story sequences the encounter around it. Everything guarded —
  // a build without spawnWarden degrades to the Phase A placeholder victory, never a
  // stuck mission. V13 §2: the Warden gets NO dropship adds — the camp's live seeker
  // hives + fabricators keep producing through the whole fight (updateDefenses runs in
  // PH_BOSS) and ARE the add mechanic.

  /** Degraded-build fallback (no enemies.spawnWarden / no arena data): the Phase A
   *  placeholder victory beat so the mission can still be finished. */
  function fallbackVictory() {
    ctx.audio?.play?.('objective');
    queueMsg(missionTime + 0.6, VICTORY_1, 2.4);
    queueMsg(missionTime + 3.4, VICTORY_2, 3.2);
    completeAt = missionTime + COMPLETE_DELAY;
  }

  /** Current weak-point structure hp fraction from the spawnWarden handle. Binding
   *  contract (enemies.js): { warden, abort } where warden.weakPoint is the CURRENT
   *  phase's structure ({health, maxHealth}) or null between phases — null reads as 1
   *  (the incoming weak point is full; never NaN). Tolerant fallbacks: an hpFraction
   *  function/number or a structure field directly on the handle. */
  function wardenFrac() {
    const h = warden;
    if (!h) return 0;
    const w = h.warden ?? h;
    const s = w.weakPoint ?? w.structure ?? w.phaseStructure;
    if (s && s.maxHealth > 0) return Math.min(1, Math.max(0, s.health / s.maxHealth));
    const f = typeof w.hpFraction === 'function' ? w.hpFraction() : w.hpFraction;
    if (Number.isFinite(f)) return Math.min(1, Math.max(0, f));
    return 1;
  }

  /** Assembly warning over: raise the Warden. Callbacks carry the generation so a
   *  restart orphans them exactly like the structure callbacks. */
  function startBossFight() {
    phase = PH_BOSS;
    const arena = storyZone?.bossArena ?? null;
    if (!arena || typeof ctx.enemies?.spawnWarden !== 'function') { fallbackVictory(); return; }
    const gen = generation;
    warden = ctx.enemies.spawnWarden({
      center: arena.center,
      radius: arena.radius,
      onPhase: (n) => onWardenPhase(gen, n),
      onDefeated: () => onWardenDefeated(gen),
    }) ?? null;
    if (!warden) { fallbackVictory(); return; }
    bossPhase = 1;
    const c = arena.center;
    ctx.particles?.explode?.(c, ctx.PALETTE.red, 1.6);      // rise punch (enemies add their own fx)
    ctx.particles?.ring?.(c, ctx.PALETTE.red, 9, 0.6);
    ctx.audio?.play?.('explosionBig', { pos: c });
    queueMsg(missionTime + 1.2, WARDEN_RISE, 4);
    // V13 §2: one coaching line about the add mechanic — IF any camp spawner survives.
    for (let i = 0; i < spawners.length; i++) {
      const s = spawners[i];
      if (!s.dead && s.kind.gate === 'camp') { queueMsg(missionTime + 6.0, BOSS_HIVE_LINE, 3.5); break; }
    }
  }

  /** Warden weak-point phase transition (enemies call it at each phase START; a call
   *  with n=1 at the rise is tolerated — no line). Boss-bar label + IRIS coaching.
   *  V13 §2: NO dropship adds here — the camp hives/fabricators are the adds. */
  function onWardenPhase(gen, n) {
    if (gen !== generation || phase !== PH_BOSS) return;
    bossPhase = Math.min(3, Math.max(1, n | 0));
    if (bossPhase === 2) queueMsg(missionTime + 0.8, BOSS_P2_LINE, 4);
    else if (bossPhase === 3) queueMsg(missionTime + 0.8, BOSS_P3_LINE, 4);
  }

  /** Core destroyed: collapse beat → staged FACTORY DETONATION (destroyTarget(0..3)
   *  staggered DETONATE_GAP with pylon-style triple blasts — the first staged entry of
   *  each target carries the destroyTarget swap + 'explosionBig' sting via fxQueue's
   *  `det` field) → IRIS closers → storyComplete ~5 s later. */
  function onWardenDefeated(gen) {
    if (gen !== generation || phase !== PH_BOSS) return;
    phase = PH_FALL;
    ctx.hud?.showBossHealth?.(BOSS_LABELS[2], 0);   // killing blow reads 0 % before the bar fades out
    bossPhase = 0;
    const w = warden;
    warden = null;                                  // enemies own the collapse visuals; drop the handle
    const c = (w?.warden?.position ?? w?.position) ?? storyZone?.bossArena?.center ?? storyZone?.campCenter ?? null;
    if (c) {
      ctx.particles?.explode?.(c, ctx.PALETTE.orange, 2.4);
      ctx.particles?.ring?.(c, ctx.PALETTE.orange, 10, 0.6);
      ctx.audio?.play?.('explosionBig', { pos: c });
    }
    ctx.audio?.play?.('objective');
    queueMsg(missionTime + 0.8, BOSS_DOWN_LINE, 3);
    const targets = storyZone?.factoryTargets ?? [];
    for (let i = 0; i < 4; i++) {
      const t = targets[i];
      const base = missionTime + DETONATE_LEAD + i * DETONATE_GAP;
      if (!t) {                                     // no target data: still run the swap on schedule
        fxQueue.push({ at: base, x: c?.x ?? 0, y: (c?.y ?? 0) + 2, z: c?.z ?? 0,
          scale: 1.5, color: ctx.PALETTE.orange, ring: true, snd: false, det: i });
        continue;
      }
      const r = Math.max(2.5, (t.radius ?? 4) * 0.9);
      for (let k = 0; k < 3; k++) {
        fxQueue.push({
          at: base + STAGE_AT[k],
          x: t.position.x + (Math.random() - 0.5) * r,
          y: t.position.y + Math.random() * r * 0.9 + 1,
          z: t.position.z + (Math.random() - 0.5) * r,
          scale: STAGE_SCALE[k],
          color: k === 1 ? ctx.PALETTE.red : ctx.PALETTE.orange,
          ring: k === 2,
          snd: k > 0,
          det: k === 0 ? i : undefined,             // first blast carries the destroyTarget + big sting
        });
      }
    }
    queueMsg(missionTime + CLOSER_1_AT, CLOSER_1, 3);
    queueMsg(missionTime + CLOSER_2_AT, CLOSER_2, 3.5);
    completeAt = missionTime + ENDING_COMPLETE;
  }

  // ================================================================ V13 §2 hive spawners
  // All story-only. World owns every rig visual; these register the hit-proxies
  // (begin()-time) and run the production logic (update()-time, no allocations outside
  // spawn/destroy events). Every world export is probed through guarded candidate-name
  // lists — a world build without the V13 rigs simply has no spawners, never a crash.

  /** Register every hive/fabricator as a destructible structure (begin() only). */
  function registerSpawners(gen) {
    const sz = storyZone;
    if (!sz || !ctx.enemies?.registerStructure) return;
    for (let k = 0; k < SPAWNER_KINDS.length; k++) {
      const kind = SPAWNER_KINDS[k];
      const arr = firstArray(sz, kind.arrays);
      if (!arr) continue;
      for (let i = 0; i < arr.length; i++) {
        const m = arr[i];
        if (!m || !m.position) continue;
        const label = m.label ?? (kind.labelBase + ' ' + String.fromCharCode(65 + i));
        const s = {
          kind, pos: m.position, index: i, dead: false, label,
          gateR: kind.gate === 'near' ? (m.radius ?? kind.gateR) : 0,
          timer: kind.period * (0.4 + Math.random() * 0.3),   // first spawn lands soon after gating
          spawned: [],
        };
        spawners.push(s);
        ctx.enemies.registerStructure({
          position: m.position, radius: kind.hitR, hp: kind.hp, scoreValue: kind.score, label,
          onDamaged: (f) => onSpawnerDamaged(gen, s, f),
          onDestroyed: () => onSpawnerDestroyed(gen, s),
        });
      }
    }
  }

  /** Spawner hit feedback: the boss-style objective bar, like the pylons. */
  function onSpawnerDamaged(gen, s, hpFraction) {
    if (gen !== generation || s.dead) return;
    ctx.hud?.showObjectiveHealth?.(s.label, hpFraction);
  }

  function onSpawnerDestroyed(gen, s) {
    if (gen !== generation || s.dead) return;
    s.dead = true;
    s.spawned.length = 0;                     // already-spawned enemies live on; stop tracking them
    callDestroy(s.kind.destroys, s.index);    // world swaps in the wreck/husk visual (guarded)
    ctx.particles?.explode?.(s.pos, ctx.PALETTE.orange, s.kind.key === 'fab' ? 1.6 : 1.2);
    ctx.particles?.ring?.(s.pos, ctx.PALETTE.orange, 5, 0.4);
    ctx.audio?.play?.('explosionBig', { pos: s.pos, volume: 0.85 });
    queueMsg(missionTime + 0.8, s.kind.down);
  }

  /** One production tick from spawner `s` (event-scale; the ref pair is the only
   *  allocation). Spawned AWAKE — the pressure IS the mechanic. */
  function spawnFromSpawner(s) {
    if (!ctx.enemies?.spawnAt) return;
    _v.set(
      s.pos.x + (Math.random() - 0.5) * 3,
      s.pos.y + s.kind.spawnY,
      s.pos.z + (Math.random() - 0.5) * 3,
    );
    const e = ctx.enemies.spawnAt(s.kind.type, _v);   // awake (walkers ground-snap after copy)
    if (!e) return;
    s.spawned.push({ e, id: e.id });
    s.timer = s.kind.period * (0.85 + Math.random() * 0.3);
    ctx.particles?.flash?.(s.pos, ctx.PALETTE.orange, 6, 0.2, 16);
    const k = SPAWNER_KINDS.indexOf(s.kind);
    if (k >= 0 && !spawnerContactSent[k]) {
      spawnerContactSent[k] = true;           // one-time IRIS telegraph per spawner TYPE
      queueMsg(missionTime + 0.2, s.kind.contact);
    }
  }

  // ================================================================ V13 §1 story turrets
  /** Dormant story-only turrets on world.story.turretPosts (begin() only). Posts whose
   *  index is in the run-persistent destroyed set are SKIPPED — a destroyed turret never
   *  comes back within a run (begin() clears the set, so a full restart restores all). */
  function spawnTurrets() {
    const tposts = storyZone?.turretPosts;
    if (!tposts || !ctx.enemies?.spawnAt) return;
    _turretOpts.aggroRange = AGGRO_GUARD;
    for (let i = 0; i < tposts.length; i++) {
      if (destroyedTurrets.has(i)) continue;
      _v.copy(tposts[i]);
      _v.y += 1.0;   // turret contract (enemies.js): base plate bottom sits 1.0 below position — posts are walkable tops
      const e = ctx.enemies.spawnAt('turret', _v, _turretOpts);
      if (e) turretRefs.push({ e, id: e.id, index: i });
    }
  }
  const _turretOpts = { dormant: true, aggroRange: AGGRO_GUARD };

  /** Record turret deaths into the run-persistent set (id-checked — pooling-safe).
   *  Mid-run an id mismatch can only mean our turret died and its pooled object was
   *  recycled; abort()/reset() drop the refs BEFORE enemies.clear() can confuse this. */
  function watchTurrets() {
    for (let i = turretRefs.length - 1; i >= 0; i--) {
      const r = turretRefs[i];
      const e = r.e;
      if (e && e.alive && e.id === r.id) continue;
      destroyedTurrets.add(r.index);
      turretRefs[i] = turretRefs[turretRefs.length - 1];
      turretRefs.pop();
    }
  }

  // ================================================================ ambush + enforcer
  /** Spawn ambush wave `k` AWAKE on the wreck-pylon posts (ring fallback). */
  function spawnAmbushWave(k) {
    ambush.wave.length = 0;
    if (!ctx.enemies?.spawnAt || !wreckPylon) return;
    const types = AMBUSH_WAVES[k];
    let posts = storyZone?.pylonPosts?.[wreckPylon.index];
    if (!posts || !posts.length) posts = ringPosts(wreckPylon.position, Math.max(5, wreckPylon.radius + 3.5), types.length);
    for (let i = 0; i < types.length; i++) {
      _v.copy(posts[i % posts.length]);
      if (i >= posts.length) {                // shared post: offset so members don't stack
        _v.x += (Math.random() - 0.5) * 2.6;
        _v.z += (Math.random() - 0.5) * 2.6;
      }
      const e = ctx.enemies.spawnAt(types[i], _v);
      if (e) ambush.wave.push({ e, id: e.id });
    }
  }

  /** Second-pylon beat: ONE reinforced awake sentinel from the camp that hunts the player
   *  (its normal orbit AI does the hunting). hpMul rides the spawnAt opts (enemies applies
   *  it per-spawn so pooling stays clean); the score boost is a watched override that
   *  updateDefenses()/reset() ALWAYS restore before the pooled sentinel can be reused. */
  const _enfOpts = { hpMul: ENFORCER_HP_MUL };
  function spawnEnforcer() {
    enforcerSpawned = true;
    const c = storyZone?.campCenter;
    if (!c || !ctx.enemies?.spawnAt) return;
    const p = ctx.player;
    let dx = p ? p.feet.x - c.x : -1, dz = p ? p.feet.z - c.z : 0;
    const l = Math.hypot(dx, dz) || 1;
    dx /= l; dz /= l;
    // The barrier is a RECTANGLE (half-extents ~65.5 x 62.5 around campCenter), not a circle:
    // divide by the Chebyshev norm of the normalized bearing so the dominant-axis offset is
    // always 78 > 68.5 — the spawn clears the walls on every bearing, diagonals included.
    const cheb = Math.max(Math.abs(dx), Math.abs(dz)) || 1;   // || 1 guards player-at-campCenter (dx=dz=0)
    const r = ((storyZone.campRadius ?? 30) + 16) / cheb;     // just outside the barrier, high up
    _v.set(c.x + dx * r, c.y + 18, c.z + dz * r);
    const e = ctx.enemies.spawnAt('sentinel', _v, _enfOpts);
    if (e) {
      const base = typeof e.scoreValue === 'number' ? e.scoreValue : 0;
      if (base > 0) e.scoreValue = Math.round(base * ENFORCER_SCORE_MUL);
      enforcer = { e, id: e.id, baseScore: base };
    }
    queueMsg(missionTime + 1.6, ENFORCER_LINE, 3);
  }

  /** Restore the enforcer's pooled scoreValue and forget the ref (death or abort). spawn()
   *  never resets scoreValue, so skipping this would leak the ×1.5 into survival sentinels. */
  function releaseEnforcer() {
    if (!enforcer) return;
    const e = enforcer.e;
    if (e && enforcer.baseScore > 0 && typeof e.scoreValue === 'number') e.scoreValue = enforcer.baseScore;
    enforcer = null;
  }

  /** Per-frame V13 defense layer (PH_PYLONS..PH_FALL): hive production, the wreck
   *  ambush, the enforcer death watch and the turret death watch. Tiny fixed loops,
   *  zero allocations outside spawn events. */
  function updateDefenses(dt) {
    const p = ctx.player;
    const alive = !!p && p.alive !== false;
    // Camp gating shared by seeker hives + fabricators: the player is inside the camp.
    // The camp is the barrier RECTANGLE (world.js: BW_X 1517.5, BE_X 1648.5, |z| < 62.5
    // → center x 1583, half-extents 65.5 x 62.5), NOT the 62 m campRadius circle — the
    // reachable yard corners sit 64–81 m from campCenter and must keep production live
    // (V13 §2 gates on "while the player is in the camp"). Guarded on campCenter so a
    // world without camp data stays ungated, like campDistAt's Infinity fallback did.
    // A dead player gates every spawner shut (no farming a corpse across a life loss).
    const inCamp = alive && !!storyZone?.campCenter &&
      Math.abs(p.feet.x - 1583) < 66 && Math.abs(p.feet.z) < 63;

    // ---- hive spawners (production pauses during the PH_FALL/PH_COMPLETE ending) ----
    if (phase < PH_FALL) {
      for (let i = 0; i < spawners.length; i++) {
        const s = spawners[i];
        if (s.dead) continue;
        let gated = false;
        if (s.kind.gate === 'camp') {
          gated = inCamp;
        } else if (alive) {                    // 'near': player within the hive's radius
          const dx = p.feet.x - s.pos.x, dz = p.feet.z - s.pos.z;
          gated = dx * dx + dz * dz < s.gateR * s.gateR;
        }
        if (!gated) continue;                  // timer holds while un-gated ("while within…")
        s.timer -= dt;
        if (s.timer <= 0) {
          if (pruneCount(s.spawned) < s.kind.maxAlive) spawnFromSpawner(s);
          else s.timer = SPAWNER_RETRY;        // at cap: re-check soon, no instant replace
        }
      }
    }

    // ---- wreck-pylon ambush (plain trigger, once per run — no dome, no walls) ----
    if (!ambush.fired && wreckPylon && !wreckPylon.done && alive) {
      const w = wreckPylon.position;
      const dx = p.position.x - w.x, dy = p.position.y - w.y, dz = p.position.z - w.z;
      if (dx * dx + dy * dy + dz * dz < AMBUSH_RANGE * AMBUSH_RANGE) {
        ambush.fired = true;
        ambush.stage = 1;
        ctx.audio?.play?.('alarm', { pos: w, volume: 0.8 });
        ctx.hud?.aiMessage?.(AMBUSH_ON);
        spawnAmbushWave(0);
      }
    }
    // Wave progression keeps running even across a life loss (the waves persist, §6).
    if (ambush.stage === 1 || ambush.stage === 2) {
      if (pruneCount(ambush.wave) === 0) {
        if (ambush.stage === 1) {
          ambush.stage = 2;
          spawnAmbushWave(1);
          queueMsg(missionTime + 0.4, AMBUSH_W2);
        } else {
          ambush.stage = 3;
          ctx.audio?.play?.('objective');
          queueMsg(missionTime + 0.5, AMBUSH_CLEAR);
        }
      }
    }

    // ---- turret death watch (feeds the run-persistent no-respawn set) ----
    watchTurrets();

    // ---- enforcer death watch (score restore + the one-time IRIS confirmation) ----
    if (enforcer) {
      const e = enforcer.e;
      if (!e || e.alive === false || e.id !== enforcer.id) {
        if (e && e.alive === false && e.id === enforcer.id) queueMsg(missionTime + 1.2, ENFORCER_DOWN);
        releaseEnforcer();                   // stays dead — nothing ever respawns it
      }
    }
  }

  // ---------- dormant encounter pre-spawn (begin() only — not a hot path) ----------
  const _opts = { dormant: true, aggroRange: AGGRO_GUARD };   // reused; spawnAt reads it synchronously

  /** Spawn ONE dormant pack on `posts` (wrapping around with a small jitter when the squad
   *  outnumbers the posts) and register it for the once-per-cluster contact-line poll.
   *  Returns the cluster record, or null when spawning was impossible. */
  function spawnPack(types, posts, aggroRange, line) {
    if (!ctx.enemies?.spawnAt || !posts || !posts.length) return null;
    _opts.aggroRange = aggroRange;
    const members = [];
    for (let i = 0; i < types.length; i++) {
      _v.copy(posts[i % posts.length]);
      if (i >= posts.length) {              // shared post: offset so members don't stack
        _v.x += (Math.random() - 0.5) * 2.6;
        _v.z += (Math.random() - 0.5) * 2.6;
      }
      const e = ctx.enemies.spawnAt(types[i], _v, _opts);
      if (e) members.push(e);
    }
    const cl = { members, line, fired: members.length === 0 };   // empty pack → nothing to announce
    clusters.push(cl);
    return cl;
  }

  /** V12 garrison layout, all dormant: a guard pack AT each pylon (world per-pylon post
   *  tables preferred, ring fallback on the mounting), a patrol pack per region from the
   *  world's encounterPosts-style tables, and the camp garrison + drone patrol.
   *  (V13: turrets moved to spawnTurrets() — they need per-post index tracking.) */
  function spawnEncounters() {
    const sz = storyZone;
    if (!ctx.enemies?.spawnAt) return;
    // (a) pylon guard packs.
    const pposts = sz?.pylonPosts ?? sz?.pylonGuardPosts ?? null;   // world may name either; both optional
    for (let i = 0; i < pylons.length; i++) {
      const t = pylons[i], R = REGIONS[t.region];
      let posts = pposts?.[i];
      if (!posts || !posts.length) posts = ringPosts(t.position, Math.max(3.2, t.radius + 2.5), R.guards.length);
      spawnPack(R.guards, posts, AGGRO_GUARD, R.contactGuard);
    }
    // (b) region patrol packs from the world tables (Vector3[][] — one cluster per region).
    const rposts = sz?.regionPosts ?? sz?.patrolPosts ?? sz?.encounterPosts;
    if (rposts) {
      for (let k = 0; k < rposts.length && k < REGION_ORDER.length; k++) {
        const posts = rposts[k];
        if (!posts || !posts.length) continue;
        const R = REGIONS[regionForPos(posts[0], k)];
        spawnPack(R.patrol, posts, AGGRO_GUARD, R.contactPatrol);
      }
    }
    // (c) camp garrison on guardPosts; if that export is missing, a ring of computed
    // posts around campCenter keeps the camp defended.
    let gposts = sz?.guardPosts;
    const c = sz?.campCenter;
    if ((!gposts || !gposts.length) && c) {
      const campR = sz.campRadius ?? 20;
      gposts = ringPosts(c, Math.max(5, Math.min(campR * 0.55, campR - 3)), CAMP_GUARDS.length);
    }
    const guards = spawnPack(CAMP_GUARDS, gposts, AGGRO_CAMP, GUARD_LINE);
    // The drone patrol loiters over the yard, dormant like the rest; it joins the guard
    // cluster so the whole garrison shares ONE contact line.
    if (c) {
      _opts.aggroRange = AGGRO_CAMP;
      _v.set(c.x, c.y + 14, c.z);
      const d = ctx.enemies.spawnAt('drone', _v, _opts);
      if (d) {
        if (guards) { guards.members.push(d); guards.fired = false; }
        else clusters.push({ members: [d], line: GUARD_LINE, fired: false });
      }
    }
  }

  /** Fire each pack's IRIS contact line ONCE, on the first member observed awake.
   *  A member observed DEAD counts too — damage always wakes before death, so the poll
   *  merely missed the transition frame (and a pack silently lost while dormant stops
   *  being tracked either way). Once fired, the refs are dropped so pooled enemy
   *  objects can be recycled without stale reads. No allocations; ≤7 tiny clusters. */
  function pollClusters() {
    for (let k = 0; k < clusters.length; k++) {
      const cl = clusters[k];
      if (cl.fired) continue;
      const ms = cl.members;
      for (let i = 0; i < ms.length; i++) {
        const m = ms[i];
        if (m && m.alive !== false && m.dormant !== false) continue;   // still asleep
        cl.fired = true;
        ms.length = 0;                        // forget the member refs
        ctx.hud?.aiMessage?.(cl.line);
        break;
      }
    }
  }

  // ---------- lifecycle ----------
  function reset() {
    api.active = false;
    phase = PH_IDLE;
    generation++;             // orphan any structure callbacks enemies might still hold
    missionTime = 0;
    pylonsLeft = 0;
    completeAt = Infinity;
    storyZone = null;
    objectives.length = 0; pylons.length = 0;
    msgQueue.length = 0; msgHead = 0;
    fxQueue.length = 0;
    // Forget every stored dormant-pack member ref (the enemies themselves are wiped
    // by enemies.clear(), which main calls around every abort()/begin()).
    for (let i = 0; i < clusters.length; i++) clusters[i].members.length = 0;
    clusters.length = 0;
    // V13 defense state: restore the enforcer's pooled score FIRST (survival must never
    // see the ×1.5), then drop every spawner/turret/ambush record and re-arm the
    // one-shot telegraphs. NOTE: destroyedTurrets is deliberately NOT cleared here —
    // it is run-persistent (§1/§6) and only begin() (a full restart) clears it.
    releaseEnforcer();
    enforcerSpawned = false;
    for (let i = 0; i < spawners.length; i++) spawners[i].spawned.length = 0;
    spawners.length = 0;
    spawnerContactSent[0] = spawnerContactSent[1] = spawnerContactSent[2] = false;
    turretRefs.length = 0;    // refs dropped BEFORE enemies.clear() runs (main's order)
    ambush.fired = false; ambush.stage = 0; ambush.wave.length = 0;
    wreckPylon = null;
    // Phase C boss state (the Warden itself was already aborted by abort() / wiped by
    // enemies.clear(); the camp-entry trigger re-arms via phase = PH_PYLONS in begin()).
    warden = null; wardenAt = Infinity; bossPhase = 0;
  }

  /** Any exit (quit/menu/new run/mission restart) puts the world back — barrier ON,
   *  pylon + hive visuals intact — before wiping local state. Structure hit-proxies
   *  are wiped by enemies.clear() (main calls it); the generation bump orphans their
   *  callbacks. NOT called on a life loss (§6) — main only aborts on restart/quit. */
  function abort() {
    if (api.active) {
      const sz = storyZone;
      sz?.resetFactory?.(); sz?.resetPylons?.();   // whichever reset the world exports (guarded)
      sz?.resetDefenses?.(); sz?.resetHives?.();   // V13: hive/fabricator visuals back to intact (guarded)
      ctx.world?.setCampBarrier?.(true);
      // Phase C: mid-fight exit — Warden gone, its structures unregistered (enemies-side),
      // factory intact (resetFactory above). The boss bar drops via hud's own screen/
      // restart clears (and its ~1 s fade once showBossHealth calls stop).
      warden?.abort?.();
      warden = null;
    }
    reset();
  }

  function begin() {
    abort();                      // main aborts first, but begin() must stand alone
    destroyedTurrets.clear();     // V13 §1: a NEW RUN restores every turret post — within a
                                  // run nothing ever calls this again (begin() runs once per
                                  // run; life losses never re-enter here, verified in main).
    api.active = true;
    phase = PH_PYLONS;
    const gen = generation;
    storyZone = ctx.world?.story ?? null;
    const sz = storyZone;
    sz?.resetFactory?.(); sz?.resetPylons?.();     // restore pylon visuals (world's reset-equivalent)
    sz?.resetDefenses?.(); sz?.resetHives?.();     // V13: intact hive/fabricator visuals (guarded)
    ctx.world?.setCampBarrier?.(true);             // barrier is ON while any pylon lives

    // The three shield pylons become invisible hit-proxies in the enemy list; the
    // objectives list shows ALL of them from the start (any order — hud multi-markers).
    const marks = sz?.pylons ?? [];
    for (let i = 0; i < marks.length; i++) {
      const m = marks[i];
      const key = regionKey(m.region ?? m.label, i);
      const t = {
        label: m.label ?? ('Shield Pylon ' + String.fromCharCode(65 + i)),
        position: m.position, done: false, region: key, color: REGIONS[key].color,
        fxStage: 0, index: i, radius: m.radius ?? 3,
      };
      pylons.push(t);
      objectives.push(t);
      ctx.enemies?.registerStructure?.({
        position: m.position, radius: t.radius, hp: PYLON_HP, scoreValue: PYLON_SCORE, label: t.label,
        onDamaged: (hpFraction) => onPylonDamaged(gen, t, hpFraction),
        onDestroyed: () => onPylonDestroyed(gen, t),
      });
    }
    pylonsLeft = pylons.length;

    // The ambush anchors on the 'wreck' region pylon (index fallback = last).
    for (let i = 0; i < pylons.length; i++) if (pylons[i].region === 'wreck') { wreckPylon = pylons[i]; break; }
    if (!wreckPylon && pylons.length) wreckPylon = pylons[pylons.length - 1];

    // V13 §2: hives + fabricators become destructible spawner structures.
    registerSpawners(gen);

    // Every encounter is pre-spawned DORMANT — idling at its post until the player
    // comes into aggro range (or it takes damage).
    spawnEncounters();

    // V13 §1: dormant story-only turrets on turretPosts (skips the — just cleared —
    // destroyed set; the anti-air pressure the flak system used to provide).
    spawnTurrets();

    if (pylonsLeft > 0) {
      for (let i = 0; i < BRIEFING.length; i++) queueMsg(BRIEF_START + i * BRIEF_GAP, BRIEFING[i]);
    } else {
      // Degraded-world fallback: no pylon exports → the mission can still be finished
      // (barrier straight down, waypoint = camp). Never expected with the V12+ world.
      // Only the drop line plays — the pylon briefing would contradict dropBarrier()'s
      // BARRIER_DOWN (queued at missionTime + 3.0, cleanly after this single opener).
      queueMsg(BRIEF_START, BRIEFING[0]);
      dropBarrier();
    }
  }

  /** Current objective for the compass/minimap: NEAREST live pylon while any lives,
   *  then campCenter (breach), then the boss arena (assembly + Warden fight); null when
   *  idle or once the Warden falls. (hud draws ALL live objectives from `objectives` —
   *  this is the single primary chevron / next-target pointer.) */
  function waypoint() {
    if (!api.active || !storyZone || phase === PH_IDLE) return null;
    if (phase >= PH_FALL) return null;                     // finale beat — nothing left to point at
    if (phase >= PH_CAMP) return storyZone.bossArena?.center ?? storyZone.campCenter ?? null;
    if (phase === PH_BREACH) return storyZone.campCenter ?? null;
    const p = ctx.player;
    let best = null, bd = Infinity;
    for (let i = 0; i < pylons.length; i++) {
      const t = pylons[i];
      if (t.done) continue;
      let d = 0;
      if (p) {
        const dx = t.position.x - p.position.x, dy = t.position.y - p.position.y, dz = t.position.z - p.position.z;
        d = dx * dx + dy * dy + dz * dz;
      }
      if (d < bd) { bd = d; best = t.position; }
    }
    return best ?? storyZone.campCenter ?? null;
  }

  function update(dt) {
    if (!api.active || phase === PH_IDLE || ctx.state.mode !== 'story') return;
    try {
      missionTime += dt;

      // Scheduled IRIS transmissions.
      while (msgHead < msgQueue.length && msgQueue[msgHead].at <= missionTime) {
        const m = msgQueue[msgHead++];
        ctx.hud?.aiMessage?.(m.text, m.dur ? { duration: m.dur } : undefined);
      }
      if (msgHead > 0 && msgHead >= msgQueue.length) { msgQueue.length = 0; msgHead = 0; }

      // Staged explosions — pylon deaths, the assembly warning, and the Phase C factory
      // detonation (a `det` entry also swaps destroyTarget(i) + the big sting). Order
      // irrelevant — swap-remove.
      for (let i = fxQueue.length - 1; i >= 0; i--) {
        const f = fxQueue[i];
        if (f.at > missionTime) continue;
        _v.set(f.x, f.y, f.z);
        ctx.particles?.explode?.(_v, f.color, f.scale);
        if (f.ring) ctx.particles?.ring?.(_v, f.color, 7, 0.5);
        if (f.snd) ctx.audio?.play?.('explosion', { pos: _v, volume: 0.9 });
        if (f.det != null) {
          storyZone?.destroyTarget?.(f.det);
          ctx.audio?.play?.('explosionBig', { pos: _v });
        }
        fxQueue[i] = fxQueue[fxQueue.length - 1];
        fxQueue.pop();
      }

      // Dormant-pack contact-line poll — runs in every phase (packs can be woken late).
      pollClusters();

      // V13 defense layer: hive production (which keeps running THROUGH the Warden fight
      // — the camp spawners are the boss adds), the wreck ambush, and the turret/enforcer
      // death watches. Production alone pauses inside for the PH_FALL/COMPLETE ending.
      if (phase >= PH_PYLONS && phase < PH_COMPLETE) updateDefenses(dt);

      // Camp-entry detection (barrier already down — its colliders blocked entry before).
      const p = ctx.player;
      if (phase === PH_BREACH && p) {
        if (campDistAt(p.feet.x, p.feet.z) < (storyZone?.campRadius ?? 24) - 2) enterCamp();
      }

      // Phase C: assembly warning over → the Warden rises.
      if (phase === PH_CAMP && missionTime >= wardenAt) {
        wardenAt = Infinity;
        startBossFight();
      }

      // Phase C: the boss bar tracks the CURRENT weak-point phase every frame (hud
      // memoizes; it fades on its own ~1 s after the calls stop — death/abort/defeat).
      if (phase === PH_BOSS && warden) {
        ctx.hud?.showBossHealth?.(BOSS_LABELS[bossPhase - 1] ?? BOSS_LABELS[0], wardenFrac());
      }

      // A player who dies during the ending beat still gets the full mission restart —
      // the victory is only emitted over a live Striker.
      if (missionTime >= completeAt && (!p || p.alive !== false)) {
        completeAt = Infinity;
        phase = PH_COMPLETE;
        const st = ctx.state;
        ctx.events.emit('storyComplete', { score: st.score, kills: st.kills, time: st.time });
      }
    } catch (e) {
      if (!errorLogged) { errorLogged = true; console.error('[story] update error', e); }
    }
  }

  const api = { active: false, objectives, update, begin, abort, waypoint };
  return api;
}
