// hud.js — DOM overlay inside #hud: health/fuel bars, weapon + ammo, score/wave/enemies, FPS,
// crosshair (dynamic spread), hit markers, rail charge meter, damage + low-health vignettes,
// directional damage indicators, center messages, toast queue, and the start/pause/game-over overlays.
// V8 story mode: IRIS transmission chips (aiMessage), compass strip + fog-of-war minimap canvases
// (setCompass/setMinimap — each fully hidden and idle while off), victory screen (showVictory), and
// a TARGETS-remaining readout replacing WAVE while state.mode === 'story'.
// V9: boss-style objective health bar (showObjectiveHealth — below the compass, fades 3 s after the
// last call), and the minimap now rotates with the player (facing is UP, arrow fixed; footprints,
// objectives, blips and the fog composite share one canvas translate/rotate — the fog MASK stays
// world-aligned, only its drawImage goes through the rotated transform with overscan).
// V12 Phase A: M-key expanded minimap (V17: any mode — 168 px corner ↔ 440 px centered panel with a
// ~520 m window; ONE shared draw path parameterized by mapS/mapWin, collapses on pause/menu/mode-off)
// and multi-objective markers: ALL live objectives at once with per-objective region tints
// (objective.color) + the gold camp ring, done ones drop off, nearest-waypoint marker emphasized —
// on both the compass strip and the minimap.
// V12 Phase B: setFlakWarning(level) — AA defense warning chip under the compass (0 none,
// 1 amber '⚠ AA LOCK' pulse, 2 red '⚠ FLAK' fast pulse + a slight amber screen-edge vignette
// tick). Story-only, fully class-driven (CSS animations), memoized, cleared by
// hideOverlays/restart and auto-cleared the moment state.mode leaves 'story'.
// V12 Phase C: showBossHealth(label, frac) — WIDE boss bar (top-center beneath the compass, ~2× the
// objective bar width, segmented, boss-red, e.g. "FOUNDRY WARDEN — THRUSTERS"). Shown while story
// calls it each frame, auto-hides ~1 s after calls stop, torn down by hideOverlays/restart/mode-off,
// and suppresses the normal objective health bar while active. Memoized like everything else.
// V13 §6/§7: LIVES pip row (3 pips above the shield/health bars, story only, reads ctx.state.lives,
// memoized); the IRIS chip sits TOP-CENTER directly under the compass in a FIXED vertical stack:
// compass (top 14–50px) → IRIS chip (top 56px, ≤ ~3 wrapped lines ends by ~136px) → objective/boss
// bar (top 146/144px) — so the chip and either bar are simultaneously readable with no overlap.
// setFlakWarning remains defined (V13 §1 retired the flak system) but is never called; its chip is
// parked below the whole stack (top 192px).
// V17 §1: the fog-of-war minimap (M-key expand included) runs in BOTH modes — ensureMask and
// drawMinimap select the active zone by state.mode (story → world.story, else world.survival),
// the fog mask fully resets on a zone change (dimension OR origin move), vendor dots drop the
// cylinder-only filter so survival wall stations show, and objective diamonds / waypoint emphasis /
// camp ring draw ONLY in story. The compass strip stays story-only (it points at story objectives).
//
// All DOM writes go through small cached setters so the DOM is only touched when a value changes.
import * as THREE from 'three';

// ---------- module-level scratch (no per-frame allocations) ----------
const _dir = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

// ---------- timings (seconds) ----------
const HIT_LIFE = 0.12;        // hit marker
const HIT_LIFE_KILL = 0.16;   // kill marker lingers a touch longer
const DMG_LIFE = 0.5;         // damage vignette pulse
const DIR_LIFE = 0.9;         // directional damage indicator
const TOAST_LIFE = 2.2;       // each toast
const TOAST_SLOTS = 3;        // simultaneous toasts
const BANNER_LIFE = 1.2;      // weapon switch banner
const FPS_INTERVAL = 0.25;    // FPS text refresh (4x/s)
const DIR_POOL = 4;           // directional indicator pool
const AI_GAP = 0.3;           // pause between queued IRIS transmissions
const AI_QUEUE_MAX = 12;      // oldest transmissions dropped beyond this
const OBJ_HOLD = 3;           // objective health bar lingers 3 s after the last call…
const OBJ_FADE = 0.35;        // …then fades out over this
const BOSS_HOLD = 1;          // Phase C boss bar lingers ~1 s after the last showBossHealth call…
const BOSS_FADE = 0.3;        // …then fades out over this

// ---------- story compass / minimap geometry (CSS px / meters / seconds) ----------
const RAD2DEG = 180 / Math.PI;
const COMPASS_W = 620, COMPASS_H = 36;
const COMPASS_FOV = 120;                       // degrees of heading visible across the strip
const PX_PER_DEG = COMPASS_W / COMPASS_FOV;
const CARDS = ['N', 'E', 'S', 'W'];
const INTERCARDS = ['NE', 'SE', 'SW', 'NW'];
const MAP_S = 168, MAP_C = MAP_S / 2;          // minimap canvas size / center (CSS px)
const MAP_WIN = 240;                           // meters of world shown across the minimap
const MAP_SCALE = MAP_S / MAP_WIN;
const MAP_BIG_S = 440;                         // V12: M-key expanded panel size (CSS px, centered)
const MAP_BIG_WIN = 520;                       // …and its wider world window (m)
const CAMP_COLOR = '#ffd23f';                  // gold camp marker (minimap ring + compass chevron)
const OBJ_FALLBACK = '#ff2bd6';                // objective tint when the objective carries no color
const MAP_BLIP_R2 = 60 * 60;                   // enemy blips within 60 m (squared)
const FOG_COLOR = 'rgba(3,5,12,0.94)';         // unexplored areas are near-black
const FOG_REVEAL_R = 50;                       // reveal stamp radius (m)
const FOG_OVERSCAN = 1.45;                     // rotated fog-window overscan (≥ √2 keeps corners covered)
const FOG_WIN = MAP_WIN * FOG_OVERSCAN;        // overscanned fog window (m of world)
const FOG_DRAW = MAP_S * FOG_OVERSCAN;         // overscanned fog draw size on the map (px)
const MAP_CULL = MAP_C * 1.45;                 // footprint cull radius (px; safe in the rotated frame)
const FOG_STAMP_DT = 0.25;                     // reveal stamps ≤ 4 Hz
const MAP_REDRAW_DT = 0;                       // composite redraws every frame — it rotates with the
                                               // player's view, so any throttle reads as stutter; the
                                               // 168 px canvas composite is ~0.1 ms (fog stamps stay 4 Hz)
const FONT_STACK = '"Avenir Next","Helvetica Neue",Helvetica,Arial,sans-serif';
const FONT_CARD = '600 12px ' + FONT_STACK;    // compass cardinal letters
const FONT_SMALL = '500 9px ' + FONT_STACK;    // compass intercardinals
const FONT_N = '600 9px ' + FONT_STACK;        // minimap north tag

const CSS = `
#hud{--cyan:#00f0ff;--magenta:#ff2bd6;--orange:#ff8a00;--violet:#8a4dff;--lime:#b4ff3a;--red:#ff3355;--gold:#ffd23f;
  --wcol:#00f0ff;--gap:6px;
  font-family:"Avenir Next","Helvetica Neue",Helvetica,Arial,sans-serif;letter-spacing:.12em;text-transform:uppercase;color:#e8f4ff;
  overflow:hidden;}
#hud .h{position:absolute;}
#hud .g{transition:opacity .35s ease;}
#hud .vig,#hud .dir{transition:none;will-change:opacity;}
#hud.hud-off .g{opacity:0 !important;transition:opacity .2s ease;}
#hud .lbl{font-size:10px;letter-spacing:.32em;color:#9fb3c8;display:flex;justify-content:space-between;align-items:baseline;}
#hud .lbl b{font-size:17px;font-weight:600;letter-spacing:.05em;color:#fff;text-shadow:0 0 10px rgba(0,240,255,.8);}

/* ---- bottom-left: health + fuel ---- */
#hud .bl{left:28px;bottom:26px;width:300px;}
/* V13 §6: LIVES pip row (story only; display:none in survival — no layout gap) */
#hud .lives{display:none;margin-bottom:10px;align-items:center;gap:10px;}
#hud .lives.show{display:flex;}
#hud .lives .llbl{font-size:10px;letter-spacing:.32em;color:#9fb3c8;}
#hud .lives .pips{display:flex;gap:5px;transform:skewX(-16deg);}
#hud .lives .pip{width:11px;height:14px;border:1px solid rgba(0,240,255,.4);background:rgba(0,240,255,.07);
  box-shadow:inset 0 0 6px rgba(0,240,255,.1);transition:background .25s,box-shadow .25s;}
#hud .lives .pip.on{background:var(--cyan);box-shadow:0 0 10px var(--cyan);}
#hud .bar{position:relative;height:11px;margin-top:5px;border:1px solid rgba(0,240,255,.4);background:rgba(0,240,255,.07);
  transform:skewX(-16deg);overflow:hidden;box-shadow:0 0 14px rgba(0,240,255,.18),inset 0 0 8px rgba(0,240,255,.12);
  transition:border-color .3s,box-shadow .3s;}
#hud .fill{position:absolute;inset:0;transform-origin:0 50%;background:linear-gradient(90deg,#00a6ff,var(--cyan) 70%,#b8ffff);
  box-shadow:0 0 12px var(--cyan);transition:background .3s;}
#hud .fill::after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(90deg,transparent 0 18px,rgba(0,0,0,.22) 18px 20px);}
#hud .hp.warn .fill{background:linear-gradient(90deg,#ff5a00,var(--orange) 70%,#ffe0a0);box-shadow:0 0 12px var(--orange);}
#hud .hp.warn .bar{border-color:rgba(255,138,0,.55);box-shadow:0 0 14px rgba(255,138,0,.2);}
#hud .hp.warn .lbl b{text-shadow:0 0 10px rgba(255,138,0,.9);}
#hud .hp.low .fill{background:linear-gradient(90deg,#c8002e,var(--red) 70%,#ffb0c0);box-shadow:0 0 16px var(--red);animation:hudPulse .55s ease-in-out infinite;}
#hud .hp.low .bar{border-color:rgba(255,51,85,.7);box-shadow:0 0 18px rgba(255,51,85,.35);animation:hudPulse .55s ease-in-out infinite;}
#hud .hp.low .lbl b{color:#ffd0d8;text-shadow:0 0 12px var(--red);animation:hudPulse .55s ease-in-out infinite;}
#hud .hp.low .lbl span{color:var(--red);}
#hud .fuel{margin-top:12px;}

/* ---- shield (directly above health; display:none until purchased — no layout gap) ---- */
#hud .sh{display:none;margin-bottom:12px;}
#hud .sh.show{display:block;}
#hud .sh .lbl b{text-shadow:0 0 10px rgba(47,123,255,.9);}
#hud .sh .bar{border-color:rgba(47,155,255,.5);background:rgba(47,123,255,.08);
  box-shadow:0 0 14px rgba(47,123,255,.22),inset 0 0 8px rgba(47,123,255,.14);}
#hud .sh .fill{background:linear-gradient(90deg,#2f7bff,#00c6ff 70%,#c8f4ff);box-shadow:0 0 12px #2f9bff;}
#hud .sh .fill::before{content:"";position:absolute;inset:0;opacity:0;
  background:linear-gradient(105deg,transparent 25%,rgba(255,255,255,.45) 50%,transparent 75%);}
#hud .sh.chg .fill::before{opacity:1;animation:hudShimmer 1.1s linear infinite;}
#hud .sh.broke .fill{animation:hudShieldBreak .55s ease-out;}
#hud .sh.broke .bar{animation:hudShieldBreakBar .55s ease-out;}
#hud .segs{display:flex;gap:3px;margin-top:5px;height:7px;transform:skewX(-16deg);}
#hud .seg{flex:1;border:1px solid rgba(0,240,255,.3);background:rgba(0,240,255,.06);transition:background .12s,box-shadow .12s;}
#hud .seg.on{background:var(--cyan);box-shadow:0 0 8px var(--cyan);}
#hud .fuel.low .seg.on{background:var(--orange);box-shadow:0 0 8px var(--orange);}
#hud .fuel.low .lbl b{text-shadow:0 0 10px rgba(255,138,0,.9);}

/* ---- bottom-right: weapon + ammo ---- */
#hud .br{right:28px;bottom:26px;text-align:right;min-width:200px;}
#hud .wname{font-size:13px;letter-spacing:.34em;color:var(--wcol);text-shadow:0 0 12px var(--wcol);}
#hud .br.switch .wname{animation:hudFlash .5s ease-out;}
#hud .ammo{font-size:54px;font-weight:700;letter-spacing:.04em;line-height:1;margin-top:4px;color:#fff;
  text-shadow:0 0 18px var(--wcol),0 0 2px #fff;}
#hud .ammo small{font-size:16px;font-weight:500;color:#9fb3c8;letter-spacing:.1em;text-shadow:none;margin-left:6px;}
#hud .ammo.empty{color:var(--red);text-shadow:0 0 18px var(--red);animation:hudPulse .5s ease-in-out infinite;}
#hud .wkey{font-size:10px;letter-spacing:.4em;color:#9fb3c8;margin-top:6px;}
#hud .wkey i{display:inline-block;position:relative;font-style:normal;border:1px solid rgba(159,179,200,.5);padding:1px 5px;margin-left:4px;
  transition:opacity .2s ease;}
#hud .wkey i.cur{color:var(--wcol);border-color:var(--wcol);text-shadow:0 0 8px var(--wcol);}
#hud .wkey i.lock{opacity:.3;border-color:rgba(159,179,200,.3);}
#hud .wkey i.lock::after{content:"";position:absolute;left:50%;bottom:-5px;width:3px;height:3px;margin-left:-1.5px;border-radius:50%;
  background:rgba(159,179,200,.8);}

/* ---- top-left: score / wave / enemies ---- */
#hud .tl{left:28px;top:24px;}
#hud .score{font-size:36px;font-weight:700;letter-spacing:.08em;line-height:1;color:#fff;
  text-shadow:0 0 16px rgba(0,240,255,.75),0 0 2px #fff;transform-origin:0 50%;}
#hud .score.pop{animation:hudPop .3s ease-out;}
#hud .slbl{font-size:10px;letter-spacing:.4em;color:#9fb3c8;margin-bottom:4px;}
#hud .row{display:flex;gap:22px;margin-top:10px;}
#hud .stat{font-size:10px;letter-spacing:.32em;color:#9fb3c8;}
#hud .stat b{display:block;font-size:22px;font-weight:600;letter-spacing:.06em;color:#fff;margin-top:2px;
  text-shadow:0 0 10px rgba(255,43,214,.7);}
#hud .stat.en b{text-shadow:0 0 10px rgba(255,138,0,.8);}

/* ---- top-right: FPS ---- */
#hud .tr{right:28px;top:24px;font-size:10px;letter-spacing:.3em;color:rgba(159,179,200,.7);text-align:right;}

/* ---- crosshair ---- */
#hud .xh{left:50%;top:50%;width:0;height:0;}
#hud .xh i{position:absolute;background:#fff;box-shadow:0 0 6px var(--cyan),0 0 1px #fff;}
#hud .xh .t{width:2px;height:8px;left:-1px;top:calc(-1 * var(--gap) - 8px);}
#hud .xh .b{width:2px;height:8px;left:-1px;top:var(--gap);}
#hud .xh .l{height:2px;width:8px;top:-1px;left:calc(-1 * var(--gap) - 8px);}
#hud .xh .r{height:2px;width:8px;top:-1px;left:var(--gap);}
#hud .xh .c{width:3px;height:3px;left:-1.5px;top:-1.5px;border-radius:50%;}

/* ---- hit marker (4 diagonal ticks) ---- */
#hud .hit{left:50%;top:50%;width:0;height:0;opacity:0;}
#hud .hit i{position:absolute;width:2px;height:9px;left:-1px;top:-4.5px;background:#fff;box-shadow:0 0 6px #fff;transform-origin:50% 50%;}
#hud .hit i:nth-child(1){transform:rotate(45deg) translateY(-14px);}
#hud .hit i:nth-child(2){transform:rotate(135deg) translateY(-14px);}
#hud .hit i:nth-child(3){transform:rotate(225deg) translateY(-14px);}
#hud .hit i:nth-child(4){transform:rotate(315deg) translateY(-14px);}
#hud .hit.kill i{background:var(--red);box-shadow:0 0 8px var(--red),0 0 2px #fff;height:11px;}

/* ---- rail charge meter ---- */
#hud .rail{left:50%;top:50%;width:72px;height:4px;margin-left:-36px;margin-top:24px;opacity:0;
  border:1px solid rgba(138,77,255,.55);background:rgba(138,77,255,.1);box-shadow:0 0 10px rgba(138,77,255,.3);}
#hud .rail .rf{position:absolute;inset:0;transform-origin:0 50%;background:linear-gradient(90deg,var(--violet),#fff);box-shadow:0 0 10px var(--violet);}
#hud .rail.full{border-color:#fff;box-shadow:0 0 16px #fff,0 0 30px var(--violet);}

/* ---- vignettes ---- */
#hud .vig{inset:0;opacity:0;}
#hud .vdmg{background:radial-gradient(ellipse at center,rgba(255,40,70,0) 42%,rgba(255,30,60,.65) 100%);}
#hud .vlow{background:radial-gradient(ellipse at center,rgba(200,0,40,0) 38%,rgba(230,0,50,.6) 100%);}

/* ---- directional damage indicators (arc on a ring around the crosshair) ---- */
#hud .dir{left:50%;top:50%;width:0;height:0;opacity:0;}
#hud .dir i{position:absolute;width:240px;height:240px;left:-120px;top:-120px;border-radius:50%;
  border:5px solid transparent;border-top-color:var(--red);filter:drop-shadow(0 0 8px var(--red));}

/* ---- center message ---- */
#hud .msg{left:0;right:0;top:30%;text-align:center;opacity:0;transform-origin:50% 50%;}
#hud .mm{display:inline-block;position:relative;font-size:46px;font-weight:700;letter-spacing:.32em;padding:0 .32em 0 .64em;color:#fff;
  text-shadow:0 0 24px var(--cyan),0 0 2px #fff;}
#hud .mm::before,#hud .mm::after{content:"";position:absolute;top:50%;width:120px;height:1px;
  background:linear-gradient(90deg,transparent,var(--cyan));box-shadow:0 0 8px var(--cyan);}
#hud .mm::before{right:100%;}
#hud .mm::after{left:100%;background:linear-gradient(90deg,var(--cyan),transparent);}
#hud .ms{font-size:14px;letter-spacing:.45em;color:var(--magenta);margin-top:10px;text-shadow:0 0 12px rgba(255,43,214,.8);}

/* ---- buy/interact prompt (chip below the crosshair) ---- */
#hud .prompt{left:0;right:0;top:50%;margin-top:48px;text-align:center;opacity:0;transition:opacity .15s ease;}
#hud .prompt .pc{display:inline-block;font-size:13px;letter-spacing:.3em;padding:7px 22px 7px 26px;color:#fff;
  border:1px solid rgba(0,240,255,.45);background:rgba(4,3,16,.6);text-shadow:0 0 10px var(--cyan);
  box-shadow:0 0 16px rgba(0,240,255,.18),inset 0 0 10px rgba(0,240,255,.08);
  transition:color .2s,border-color .2s,box-shadow .2s,text-shadow .2s,opacity .2s;}
#hud .prompt.dim .pc{opacity:.75;color:#ffb8c4;border-color:rgba(255,51,85,.5);text-shadow:0 0 10px rgba(255,51,85,.6);
  box-shadow:0 0 14px rgba(255,51,85,.15),inset 0 0 10px rgba(255,51,85,.08);}
#hud .prompt.deny .pc{animation:hudDeny .32s ease-out;}

/* ---- weapon switch banner ---- */
#hud .banner{left:0;right:0;top:57%;text-align:center;font-size:14px;letter-spacing:.55em;opacity:0;
  color:var(--wcol);text-shadow:0 0 14px var(--wcol);}

/* ---- toasts ---- */
#hud .toasts{left:0;right:0;bottom:112px;display:flex;flex-direction:column;align-items:center;gap:6px;}
#hud .toast{display:none;font-size:13px;letter-spacing:.32em;padding:6px 20px;color:#fff;opacity:0;
  border:1px solid rgba(0,240,255,.35);background:rgba(4,3,16,.55);text-shadow:0 0 10px var(--cyan);
  box-shadow:0 0 14px rgba(0,240,255,.15);}
#hud .toast.on{display:block;}

/* ---- IRIS transmission chip (V13 §7: TOP-CENTER, directly under the compass; fixed vertical
   stack compass → IRIS chip → objective/boss bar — the bars sit below the chip's reserved band) ---- */
#hud .ai{left:0;right:0;top:56px;display:flex;justify-content:center;opacity:0;}
#hud .aic{max-width:560px;text-align:left;font-size:13px;letter-spacing:.14em;line-height:1.55;
  padding:9px 16px;color:#e6f0ff;text-transform:none;
  border:1px solid rgba(138,77,255,.55);border-left:3px solid var(--magenta);background:rgba(10,4,26,.72);
  box-shadow:0 0 18px rgba(138,77,255,.22),inset 0 0 12px rgba(138,77,255,.1);}
#hud .aic b{color:var(--magenta);font-weight:700;letter-spacing:.28em;text-transform:uppercase;margin-right:10px;
  text-shadow:0 0 10px rgba(255,43,214,.8);}

/* ---- compass strip (story) + minimap (both modes) — display:none & idle entirely while off ---- */
#hud .cmp{left:50%;top:14px;width:620px;height:36px;margin-left:-310px;display:none;}
#hud .cmp.on{display:block;}
#hud .map{right:28px;top:24px;width:168px;height:168px;display:none;border:1px solid rgba(0,240,255,.35);
  background:rgba(4,6,16,.5);box-shadow:0 0 16px rgba(0,240,255,.15),inset 0 0 12px rgba(0,240,255,.08);}
#hud .map.on{display:block;}
#hud .map.big{width:440px;height:440px;right:auto;left:50%;top:50%;margin:-220px 0 0 -220px;
  background:rgba(4,6,16,.72);box-shadow:0 0 28px rgba(0,240,255,.22),inset 0 0 16px rgba(0,240,255,.08);}
#hud.mini .tr{top:206px;}

/* ---- objective (boss-style) health bar — story targets; V13 §7 stack slot BELOW the IRIS
   chip's reserved band (top 56px + up to ~3 wrapped lines ends ~136px) so chip + bar never overlap ---- */
#hud .obj{left:50%;top:146px;width:360px;margin-left:-180px;opacity:0;}
#hud .obj.pop{animation:hudObjPop .28s ease-out;}
#hud .obj .olbl{display:flex;justify-content:space-between;align-items:baseline;font-size:11px;letter-spacing:.3em;
  color:#ffb8c4;text-shadow:0 0 10px rgba(255,51,85,.6);}
#hud .obj .olbl b{font-size:13px;font-weight:600;letter-spacing:.08em;color:#fff;text-shadow:0 0 10px rgba(255,138,0,.8);}
#hud .obj .obar{position:relative;height:9px;margin-top:4px;border:1px solid rgba(255,51,85,.55);background:rgba(255,51,85,.08);
  overflow:hidden;box-shadow:0 0 14px rgba(255,51,85,.2),inset 0 0 8px rgba(255,51,85,.12);}
#hud .obj .ofill{position:absolute;inset:0;transform-origin:0 50%;
  background:linear-gradient(90deg,#c8002e,var(--red) 60%,var(--orange));box-shadow:0 0 12px var(--red);}
#hud .obj .obar::after{content:"";position:absolute;inset:0;
  background:repeating-linear-gradient(90deg,transparent 0 20px,rgba(0,0,0,.35) 20px 22px);}

/* ---- Phase C boss health bar — WIDE "WARDEN" variant (same slot as .obj, which it suppresses) ---- */
#hud .boss{left:50%;top:144px;width:720px;margin-left:-360px;opacity:0;}
#hud .boss.pop{animation:hudObjPop .28s ease-out;}
#hud .boss .blbl{display:flex;justify-content:space-between;align-items:baseline;font-size:12px;
  letter-spacing:.34em;color:#ffb8c4;text-shadow:0 0 10px rgba(255,51,85,.7);}
#hud .boss .blbl b{font-size:15px;font-weight:700;letter-spacing:.14em;color:#fff;
  text-shadow:0 0 14px var(--red),0 0 2px #fff;}
#hud .boss .bbar{position:relative;height:12px;margin-top:5px;border:1px solid rgba(255,51,85,.65);
  background:rgba(255,51,85,.08);overflow:hidden;
  box-shadow:0 0 20px rgba(255,51,85,.3),inset 0 0 10px rgba(255,51,85,.15);}
#hud .boss .bfill{position:absolute;inset:0;transform-origin:0 50%;
  background:linear-gradient(90deg,#8e0020,#c8002e 45%,var(--red) 80%,#ff7a8c);box-shadow:0 0 14px var(--red);}
#hud .boss .bbar::after{content:"";position:absolute;inset:0;
  background:repeating-linear-gradient(90deg,transparent 0 34px,rgba(0,0,0,.45) 34px 36px);}

/* ---- AA flak warning chip (V13 §1: RETIRED — setFlakWarning stays defined but is never
   called; parked below the whole top-center stack so it can't overlap anything if it ever shows) ---- */
#hud .flak{left:0;right:0;top:192px;text-align:center;display:none;}
#hud .flak.on{display:block;}
#hud .flak .fc{display:inline-block;font-size:12px;letter-spacing:.34em;padding:4px 16px 4px 20px;
  background:rgba(4,3,16,.55);border:1px solid transparent;}
#hud .flak.lock .fc{color:#ffce6a;border-color:rgba(255,190,60,.55);text-shadow:0 0 10px rgba(255,190,60,.85);
  box-shadow:0 0 14px rgba(255,190,60,.18);animation:hudFlakLock .9s ease-in-out infinite;}
#hud .flak.hit .fc{color:#ffd0d8;border-color:rgba(255,51,85,.7);text-shadow:0 0 12px var(--red);
  box-shadow:0 0 16px rgba(255,51,85,.28);animation:hudFlakHit .32s ease-in-out infinite;}
#hud .vflak{background:radial-gradient(ellipse at center,rgba(255,160,30,0) 58%,rgba(255,150,30,.38) 100%);}
#hud .vflak.on{animation:hudFlakVig .32s ease-in-out infinite;}

@keyframes hudFlakLock{0%,100%{opacity:1}50%{opacity:.4}}
@keyframes hudFlakHit{0%,100%{opacity:1}50%{opacity:.3}}
@keyframes hudFlakVig{0%,100%{opacity:0}55%{opacity:.3}}
@keyframes hudPulse{0%,100%{opacity:1}50%{opacity:.45}}
@keyframes hudShimmer{0%{transform:translateX(-100%)}100%{transform:translateX(100%)}}
@keyframes hudShieldBreak{0%{filter:saturate(0) brightness(3)}60%{filter:saturate(.15) brightness(1.3)}100%{filter:none}}
@keyframes hudShieldBreakBar{0%{border-color:#fff;box-shadow:0 0 24px rgba(255,255,255,.85)}
  100%{border-color:rgba(47,155,255,.5);box-shadow:0 0 14px rgba(47,123,255,.22)}}
@keyframes hudFlash{0%{color:#fff;text-shadow:0 0 22px #fff}100%{color:var(--wcol);text-shadow:0 0 12px var(--wcol)}}
@keyframes hudObjPop{0%{transform:scale(1.1)}100%{transform:scale(1)}}
@keyframes hudPop{0%{transform:scale(1.18);text-shadow:0 0 26px #fff}100%{transform:scale(1)}}
@keyframes hudDeny{
  0%{transform:translateX(0);border-color:var(--red);color:#ffd0d8;box-shadow:0 0 22px rgba(255,51,85,.6);}
  20%{transform:translateX(-7px);}
  40%{transform:translateX(6px);border-color:var(--red);box-shadow:0 0 18px rgba(255,51,85,.45);}
  60%{transform:translateX(-4px);}
  80%{transform:translateX(2px);}
  100%{transform:translateX(0);}
}
`;

// ---------- tiny cached DOM setters ----------
function make(tag, cls, parent, text) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text !== undefined) { n.textContent = text; n._t = text; }
  if (parent) parent.appendChild(n);
  return n;
}
function setText(n, s) { if (n._t !== s) { n._t = s; n.textContent = s; } }
function setAlpha(n, a) {
  a = a <= 0 ? 0 : a >= 1 ? 1 : Math.round(a * 100) / 100;
  if (n._a !== a) { n._a = a; n.style.opacity = a; }
}
function setTransform(n, s) { if (n._tf !== s) { n._tf = s; n.style.transform = s; } }
function setClass(n, cls, on) {
  const c = n._cls || (n._cls = {});
  if (c[cls] === on) return;
  c[cls] = on;
  n.classList.toggle(cls, on);
}
function setVar(n, name, v) {
  const c = n._vars || (n._vars = {});
  if (c[name] === v) return;
  c[name] = v;
  n.style.setProperty(name, v);
}
function hexOf(color, fallback) {
  if (typeof color === 'number') return '#' + (color >>> 0).toString(16).padStart(6, '0').slice(-6);
  if (color && typeof color.getHexString === 'function') return '#' + color.getHexString();
  if (typeof color === 'string') return color;
  return fallback;
}
const pad = (n, w) => String(Math.max(0, n | 0)).padStart(w, '0');

// Memoized color → CSS hex for the marker draw loops (hexOf allocates a string; markers are drawn
// every composite). Keyed by the raw color value/object — story reuses stable color values, so the
// cache stays tiny (bounded at 64 just in case). A mutated THREE.Color would go stale — pass
// numbers/strings for dynamic tints.
const _tintCache = new Map();
function tintOf(color, fallback) {
  if (color == null) return fallback;
  let t = _tintCache.get(color);
  if (t === undefined) {
    t = hexOf(color, fallback);
    if (_tintCache.size < 64) _tintCache.set(color, t);
  }
  return t;
}

// Bearing of world point (wx,wz) from (px,pz) relative to heading h, wrapped to [-180, 180).
function relBearing(wx, wz, px, pz, h) {
  const r = Math.atan2(wx - px, -(wz - pz)) * RAD2DEG - h;
  return ((r + 180) % 360 + 360) % 360 - 180;
}

// Is this objective the current waypoint (nearest live target)? Identity first, tolerance fallback.
function isWp(o, wp) {
  const q = o.position;
  if (!wp || !q) return false;
  return q === wp || (Math.abs(q.x - wp.x) < 0.5 && Math.abs(q.z - wp.z) < 0.5);
}

export function createHUD(ctx) {
  const { clamp, damp } = ctx;
  const root = document.getElementById('hud') || make('div', '', document.body);
  root.id = 'hud';
  if (!document.getElementById('hud-style')) {
    const style = make('style', '', document.head);
    style.id = 'hud-style';
    style.textContent = CSS;
  }

  // ---------- build DOM ----------
  // Vignettes first so everything else layers on top.
  const vigDmg = make('div', 'h g vig vdmg', root);
  const vigLow = make('div', 'h g vig vlow', root);
  const vigFlak = make('div', 'h g vig vflak', root);   // Phase B: amber flak edge tick (level 2)

  const dirs = [];
  for (let i = 0; i < DIR_POOL; i++) {
    const d = make('div', 'h g dir', root);
    make('i', '', d);
    dirs.push({ el: d, t: 0 });
  }

  // bottom-left: lives + shield + health + fuel (shield sits directly above health, hidden until
  // purchased; V13 §6 LIVES pip row above it all, story mode only, hidden in survival)
  const bl = make('div', 'h g bl', root);
  const livesEl = make('div', 'lives', bl);
  make('span', 'llbl', livesEl, 'Lives');
  const livesPips = make('div', 'pips', livesEl);
  const pips = [];
  for (let i = 0; i < 3; i++) pips.push(make('div', 'pip', livesPips));
  const sh = make('div', 'sh', bl);
  const shLbl = make('div', 'lbl', sh);
  make('span', '', shLbl, 'Shield');
  const shNum = make('b', '', shLbl, '0');
  const shBar = make('div', 'bar', sh);
  const shFill = make('div', 'fill', shBar);
  const hp = make('div', 'hp', bl);
  const hpLbl = make('div', 'lbl', hp);
  make('span', '', hpLbl, 'Health');
  const hpNum = make('b', '', hpLbl, '100');
  const hpBar = make('div', 'bar', hp);
  const hpFill = make('div', 'fill', hpBar);
  const fuel = make('div', 'fuel', bl);
  const fuelLbl = make('div', 'lbl', fuel);
  make('span', '', fuelLbl, 'Jet fuel');
  const fuelNum = make('b', '', fuelLbl, '100');
  const segsEl = make('div', 'segs', fuel);
  const segs = [];
  for (let i = 0; i < 10; i++) segs.push(make('div', 'seg', segsEl));

  // bottom-right: weapon + ammo
  const br = make('div', 'h g br', root);
  const wname = make('div', 'wname', br, 'Pulse Blaster');
  const ammoEl = make('div', 'ammo', br);
  const ammoNum = make('span', '', ammoEl, '∞');
  const ammoMax = make('small', '', ammoEl, '');
  const wkey = make('div', 'wkey', br);
  make('span', '', wkey, 'Weapon');
  const keyTags = [];
  for (let i = 1; i <= 4; i++) keyTags.push(make('i', '', wkey, String(i)));

  // top-left: score / wave / enemies
  const tl = make('div', 'h g tl', root);
  make('div', 'slbl', tl, 'Points');
  const scoreEl = make('div', 'score', tl, '000000');
  const row = make('div', 'row', tl);
  const waveStat = make('div', 'stat', row);
  const waveLbl = make('span', '', waveStat, 'Wave');   // flips to 'Targets' in story mode
  const waveNum = make('b', '', waveStat, '00');
  const enStat = make('div', 'stat en', row, 'Hostiles');
  const enNum = make('b', '', enStat, '00');

  // top-right: FPS
  const fpsEl = make('div', 'h g tr', root, '-- FPS');

  // crosshair + hit marker + rail meter
  const xh = make('div', 'h g xh', root);
  for (const c of ['t', 'b', 'l', 'r', 'c']) make('i', c, xh);
  const hit = make('div', 'h hit', root);
  for (let i = 0; i < 4; i++) make('i', '', hit);
  const rail = make('div', 'h g rail', root);
  const railFill = make('div', 'rf', rail);

  // buy/interact prompt (chip below the crosshair)
  const promptEl = make('div', 'h g prompt', root);
  const promptChip = make('div', 'pc', promptEl, '');

  // center message + weapon banner
  const msg = make('div', 'h msg', root);
  const msgMain = make('div', 'mm', msg, '');
  const msgSub = make('div', 'ms', msg, '');
  const banner = make('div', 'h banner', root, '');

  // toasts
  const toastsEl = make('div', 'h toasts', root);
  const toastSlots = [];
  for (let i = 0; i < TOAST_SLOTS; i++) toastSlots.push({ el: make('div', 'toast', toastsEl, ''), t: 0 });
  const toastQueue = [];

  // IRIS transmission chip (story mode; one visible at a time, queued)
  const aiEl = make('div', 'h g ai', root);
  const aiChip = make('div', 'aic', aiEl);
  make('b', '', aiChip, 'IRIS ▸');
  const aiText = make('span', '', aiChip, '');

  // objective (boss-style) health bar — story targets, below the compass ('g' → hud-off hiding)
  const objEl = make('div', 'h g obj', root);
  const objLbl = make('div', 'olbl', objEl);
  const objName = make('b', '', objLbl, '');
  const objPct = make('span', '', objLbl, '');
  const objBar = make('div', 'obar', objEl);
  const objFill = make('div', 'ofill', objBar);

  // Phase C: WIDE boss health bar (e.g. "FOUNDRY WARDEN — THRUSTERS") — same slot as the objective
  // bar, which it suppresses while active ('g' → hud-off hiding)
  const bossEl = make('div', 'h g boss', root);
  const bossLbl = make('div', 'blbl', bossEl);
  const bossName = make('b', '', bossLbl, '');
  const bossPct = make('span', '', bossLbl, '');
  const bossBar = make('div', 'bbar', bossEl);
  const bossFill = make('div', 'bfill', bossBar);

  // AA flak warning chip (story Phase B; under the compass/objective bar, 'g' → hud-off hiding)
  const flakEl = make('div', 'h g flak', root);
  const flakChip = make('div', 'fc', flakEl, '');

  // compass strip (story) + minimap (both modes) — canvases; devicePixelRatio-aware, hidden until enabled
  const DPR = Math.min(Math.max(window.devicePixelRatio || 1, 1), 2);
  const cmpCanvas = make('canvas', 'h g cmp', root);
  cmpCanvas.width = COMPASS_W * DPR; cmpCanvas.height = COMPASS_H * DPR;
  const cc = cmpCanvas.getContext('2d');
  cc.setTransform(DPR, 0, 0, DPR, 0, 0);
  const cmpGrad = cc.createLinearGradient(0, 0, 0, COMPASS_H);
  cmpGrad.addColorStop(0, 'rgba(4,8,24,0)');
  cmpGrad.addColorStop(0.45, 'rgba(6,10,28,.6)');
  cmpGrad.addColorStop(1, 'rgba(4,8,24,0)');
  const mapCanvas = make('canvas', 'h g map', root);
  mapCanvas.width = MAP_S * DPR; mapCanvas.height = MAP_S * DPR;
  const mc = mapCanvas.getContext('2d');
  mc.setTransform(DPR, 0, 0, DPR, 0, 0);
  // fog-of-war composite scratch (CSS-resolution is plenty for fog edges) + zone mask, built lazily
  const fogCanvas = document.createElement('canvas');
  fogCanvas.width = MAP_S; fogCanvas.height = MAP_S;
  const fogCtx = fogCanvas.getContext('2d');
  let maskCanvas = null, maskCtx = null, maskW = 0, maskH = 0, maskScale = 1;
  let fogSample = null, fogSampleDirty = true;   // cached mask pixels for marker fog-gating (refreshed per stamp)
  let maskMinX = 0, maskMinZ = 0, fogReady = false;
  let stampCanvas = null;

  // overlays (pre-existing in index.html)
  const overlay = document.getElementById('overlay');
  const screens = {
    start: document.getElementById('screen-start'),
    paused: document.getElementById('screen-paused'),
    dead: document.getElementById('screen-dead'),
    victory: document.getElementById('screen-victory'),
  };
  const statScore = document.getElementById('stat-score');
  const statKills = document.getElementById('stat-kills');
  const statWave = document.getElementById('stat-wave');
  const statVScore = document.getElementById('stat-v-score');
  const statVKills = document.getElementById('stat-v-kills');
  const statVTime = document.getElementById('stat-v-time');

  // ---------- runtime state ----------
  let time = 0;
  let fpsEma = 60, fpsTimer = 0;
  let dispScore = 0, scorePopT = 0;
  let spread = 0, spreadTarget = 0, lastGapQ = -1;
  let hitT = 0, hitLife = HIT_LIFE, hitKill = false;
  let dmgT = 0, dmgPeak = 0.85;
  let msgT = 0, msgDur = 0, msgVisible = false;
  let bannerT = 0, switchT = 0;
  let lastHpQ = -1, lastFuelLit = -1, lastRailQ = -1;
  let lastShQ = -1, prevShield = -1, shimT = 0; // prevShield tracks last frame's value to detect recharge
  let promptText = null, promptAfford = true;
  let warned = false;
  const aiQueue = [];                                     // pending IRIS transmissions {text, dur}
  let aiT = 0, aiDur = 0, aiGap = 0;
  let objT = 0, lastObjQ = -1, lastObjName = null;        // objective health bar (fades after OBJ_HOLD)
  let lastLivesQ = -2;                                    // V13 §6 lives pips memo (-1 = hidden)
  let bossT = 0, lastBossQ = -1, lastBossName = null;     // Phase C boss bar (fades after BOSS_HOLD)
  let compassOn = false, minimapOn = false;
  let compassDirty = true, lastHeadQ = 1e9, lastMarkQ = 1e9; // heading (0.5°) + marker-set redraw memo
  // V12 expanded-minimap parameters — ONE shared draw path; these swap between the 168 px corner
  // map and the 440 px centered panel (setMapSize). All draw code reads these, never the consts.
  let mapBig = false;
  let mapS = MAP_S, mapC = MAP_C, mapWin = MAP_WIN, mapScale = MAP_SCALE;
  let fogWin = FOG_WIN, fogDraw = FOG_DRAW, mapCull = MAP_CULL;
  let _mx = 0, _my = 0;                                   // mapXY scratch outputs (no allocations)
  let fogStampT = 0;                                      // ≤4 Hz fog-stamp timer
  let lastStampX = NaN, lastStampZ = NaN;                 // skip stamps when barely moved

  function showScreen(which) {
    if (!overlay) return;
    overlay.classList.remove('hidden');
    for (const k in screens) screens[k]?.classList.toggle('active', k === which);
  }

  // ---------- public methods ----------
  function hitMarker(kill) {
    hitKill = !!kill;
    hitLife = hitKill ? HIT_LIFE_KILL : HIT_LIFE;
    hitT = hitLife;
    setClass(hit, 'kill', hitKill);
  }

  // fromDir: world-space direction (or offset) from the player toward the damage source; null = no indicator.
  // strength scales the vignette peak (optional, default 1).
  function damageFlash(fromDir = null, strength = 1) {
    dmgPeak = clamp(0.45 + 0.45 * strength, 0.3, 1);
    dmgT = DMG_LIFE;
    if (!fromDir) return;
    _dir.copy(fromDir); _dir.y = 0;
    if (_dir.lengthSq() < 1e-6) return;
    _dir.normalize();
    const p = ctx.player;
    if (p?.forward) _fwd.copy(p.forward);
    else _fwd.set(0, 0, -1).applyQuaternion(ctx.camera.quaternion);
    _fwd.y = 0;
    if (_fwd.lengthSq() < 1e-6) return;
    _fwd.normalize();
    if (p?.right) { _right.copy(p.right); _right.y = 0; }
    if (!p?.right || _right.lengthSq() < 1e-6) _right.crossVectors(_fwd, UP);
    _right.normalize();
    // Screen angle, clockwise from "ahead" (top of screen).
    const deg = Math.atan2(_dir.dot(_right), _dir.dot(_fwd)) * 180 / Math.PI;
    // Pick the indicator with the least remaining life (free or oldest).
    let best = dirs[0];
    for (let i = 1; i < dirs.length; i++) if (dirs[i].t < best.t) best = dirs[i];
    best.t = DIR_LIFE;
    setTransform(best.el, `rotate(${Math.round(deg)}deg)`);
  }

  function message(text, duration = 2.5, sub = '') {
    setText(msgMain, String(text ?? ''));
    setText(msgSub, String(sub ?? ''));
    msgDur = Math.max(0.6, +duration || 2.5);
    msgT = msgDur;
    msgVisible = true;
  }

  function toast(text) {
    if (text == null) return;
    if (toastQueue.length > 8) toastQueue.shift();
    toastQueue.push(String(text));
  }

  function setCrosshairSpread(t) {
    spreadTarget = Number.isFinite(t) ? clamp(t, 0, 1) : 0;
  }

  // text|null; affordable=false dims the chip with a red tint. Memoized — DOM touched only on change.
  function setPrompt(text, affordable = true) {
    const t = text == null ? null : String(text);
    const a = affordable !== false;
    if (t === promptText && a === promptAfford) return;
    promptText = t;
    promptAfford = a;
    if (t === null) { setAlpha(promptEl, 0); return; }
    setText(promptChip, t);
    setClass(promptEl, 'dim', !a);
    setAlpha(promptEl, 1);
  }

  // Brief shake + red flash of the prompt chip. Class handled outside setClass's cache so the
  // CSS animation re-triggers safely on every call (remove → forced reflow → re-add).
  function denyPrompt() {
    promptEl.classList.remove('deny');
    void promptEl.offsetWidth; // force reflow so the animation restarts
    promptEl.classList.add('deny');
  }

  function showStart() { showScreen('start'); }
  function showPaused() { showScreen('paused'); }
  function showGameOver() {
    const s = ctx.state;
    if (statScore) statScore.textContent = String(s.score | 0);
    if (statKills) statKills.textContent = String(s.kills | 0);
    if (statWave) statWave.textContent = String(s.wave | 0);
    showScreen('dead');
  }
  function hideOverlays() {
    setFlakWarning(0);                                    // Phase B: any menu transition clears it
    clearBossBar();                                       // Phase C: …and drops the boss bar
    if (!overlay) return;
    overlay.classList.add('hidden');
    for (const k in screens) screens[k]?.classList.remove('active');
  }

  function fmtTime(t) {
    const s = Math.max(0, Math.floor(Number(t) || 0));
    return `${(s / 60) | 0}:${pad(s % 60, 2)}`;
  }

  function showVictory(stats) {
    const s = ctx.state;
    if (statVScore) statVScore.textContent = String((stats?.score ?? s.score) | 0);
    if (statVKills) statVKills.textContent = String((stats?.kills ?? s.kills) | 0);
    if (statVTime) statVTime.textContent = fmtTime(stats?.time ?? s.time);
    showScreen('victory');
  }

  // Queued "IRIS ▸" transmission chip. Rare calls — the per-call allocation is fine (not a hot path).
  function aiMessage(text, opts) {
    if (text == null) return;
    const duration = Math.max(1.2, Number(opts?.duration) || 5);
    if (aiQueue.length >= AI_QUEUE_MAX) aiQueue.shift();
    aiQueue.push({ text: String(text), dur: duration });
  }

  // Boss-style target bar below the compass: name + segmented bar + percent. Pops when it
  // (re)appears or the target changes, refreshes on every call, fades OBJ_FADE after OBJ_HOLD
  // without a call. Memoized — DOM/canvas untouched unless the shown value actually changed.
  function showObjectiveHealth(label, frac) {
    const f = clamp(Number.isFinite(+frac) ? +frac : 0, 0, 1);
    const name = String(label ?? '');
    const appearing = objT <= 0;
    objT = OBJ_HOLD + OBJ_FADE;
    setText(objName, name);
    const q = Math.round(f * 100);
    if (q !== lastObjQ) {
      lastObjQ = q;
      setTransform(objFill, `scaleX(${(q / 100).toFixed(2)})`);
      setText(objPct, `${q}%`);
    }
    if (appearing || name !== lastObjName) {
      // re-trigger the pop animation outside setClass's cache (remove → forced reflow → re-add)
      objEl.classList.remove('pop');
      void objEl.offsetWidth;
      objEl.classList.add('pop');
    }
    lastObjName = name;
  }

  // Phase C boss bar: wide top-center variant of the objective bar ("FOUNDRY WARDEN — THRUSTERS").
  // Story calls it every frame while the Warden lives; it holds BOSS_FADE + BOSS_HOLD after the last
  // call, then fades, and suppresses the normal objective bar while active (see tick). Pops when it
  // (re)appears or the label changes (phase transitions). Memoized — DOM untouched unless the shown
  // value actually changed.
  function showBossHealth(label, frac) {
    const f = clamp(Number.isFinite(+frac) ? +frac : 0, 0, 1);
    const name = String(label ?? '');
    const appearing = bossT <= 0;
    bossT = BOSS_HOLD + BOSS_FADE;
    setText(bossName, name);
    const q = Math.round(f * 100);
    if (q !== lastBossQ) {
      lastBossQ = q;
      setTransform(bossFill, `scaleX(${(q / 100).toFixed(2)})`);
      setText(bossPct, `${q}%`);
    }
    if (appearing || name !== lastBossName) {
      // re-trigger the pop animation outside setClass's cache (remove → forced reflow → re-add)
      bossEl.classList.remove('pop');
      void bossEl.offsetWidth;
      bossEl.classList.add('pop');
    }
    lastBossName = name;
  }

  // Instant boss-bar teardown (restart / menu transitions / mode-off / story off).
  function clearBossBar() {
    if (bossT <= 0 && lastBossQ === -1) return;
    bossT = 0; lastBossQ = -1; lastBossName = null;
    setAlpha(bossEl, 0);
    bossEl.classList.remove('pop');
  }

  // Phase B AA warning: 0 none, 1 lock-on (amber '⚠ AA LOCK' pulse), 2 taking flak (red '⚠ FLAK'
  // fast pulse + slight amber screen-edge vignette tick). Pure class toggles (CSS animates the
  // pulses) and fully memoized — story calls this every frame; DOM is only touched on level change.
  let flakLevel = 0;
  function setFlakWarning(level) {
    const l = level >= 2 ? 2 : level >= 1 ? 1 : 0;
    if (l === flakLevel) return;
    flakLevel = l;
    if (l > 0) setText(flakChip, l === 2 ? '⚠ FLAK' : '⚠ AA LOCK');
    setClass(flakEl, 'on', l > 0);
    setClass(flakEl, 'lock', l === 1);
    setClass(flakEl, 'hit', l === 2);
    setClass(vigFlak, 'on', l === 2);
  }

  function setCompass(on) {
    on = !!on;
    if (on === compassOn) return;
    compassOn = on;
    setClass(cmpCanvas, 'on', on);
    if (on) compassDirty = true;
  }

  function setMinimap(on) {
    on = !!on;
    if (on === minimapOn) return;
    minimapOn = on;
    setClass(mapCanvas, 'on', on);
    setClass(root, 'mini', on);          // shift the FPS readout below the minimap
    if (on) { ensureMask(); fogStampT = 0; }
    else {                                                // off (quit to menu) → drop the target bar + collapse
      setMapSize(false);
      objT = 0; setAlpha(objEl, 0); objEl.classList.remove('pop');
      clearBossBar();                                     // Phase C: …and the boss bar with it
    }
  }

  // V12 M-key expanded minimap: swap the shared draw path's size/scale params and resize the two
  // canvases (rare — toggle only; a canvas resize resets its context state, so re-apply the DPR
  // transform). Fog MASK is world-aligned and untouched — fog/rotation/markers stay identical.
  function setMapSize(big) {
    big = !!big;
    if (big === mapBig) return;
    mapBig = big;
    mapS = big ? MAP_BIG_S : MAP_S;
    mapC = mapS / 2;
    mapWin = big ? MAP_BIG_WIN : MAP_WIN;
    mapScale = mapS / mapWin;
    fogWin = mapWin * FOG_OVERSCAN;
    fogDraw = mapS * FOG_OVERSCAN;
    mapCull = mapC * FOG_OVERSCAN;
    mapCanvas.width = mapS * DPR; mapCanvas.height = mapS * DPR;
    mc.setTransform(DPR, 0, 0, DPR, 0, 0);
    fogCanvas.width = mapS; fogCanvas.height = mapS;      // composite scratch tracks the map size
    setClass(mapCanvas, 'big', big);
  }

  // ---------- story compass ----------
  // One chevron at bearing rel (deg, relative to heading); clamped to the strip edges when
  // behind / off-strip. emph = current-waypoint emphasis (bigger + white outline).
  function chevron(rel, color, emph) {
    if (rel !== rel) return;                               // NaN guard
    const cx = COMPASS_W / 2;
    let x = cx + rel * PX_PER_DEG, clamped = false;
    if (x < 10) { x = 10; clamped = true; } else if (x > COMPASS_W - 10) { x = COMPASS_W - 10; clamped = true; }
    cc.globalAlpha = clamped ? 0.55 : 1;
    cc.fillStyle = color;
    const s = emph ? 6.5 : 4.5;
    cc.beginPath();
    cc.moveTo(x, emph ? 22 : 24);
    cc.lineTo(x + s, 33);
    cc.lineTo(x - s, 33);
    cc.closePath();
    cc.fill();
    if (emph && !clamped) {
      cc.strokeStyle = 'rgba(255,255,255,.85)';
      cc.lineWidth = 1;
      cc.stroke();
    }
    cc.globalAlpha = 1;
  }

  function drawCompass(h) {
    const cx = COMPASS_W / 2;
    cc.clearRect(0, 0, COMPASS_W, COMPASS_H);
    cc.fillStyle = cmpGrad;
    cc.fillRect(0, 0, COMPASS_W, COMPASS_H);
    cc.textAlign = 'center';
    cc.textBaseline = 'middle';
    const half = COMPASS_FOV / 2;
    for (let d = Math.ceil((h - half) / 15) * 15; d <= h + half; d += 15) {
      const x = cx + (d - h) * PX_PER_DEG;
      const t = Math.abs(x - cx) / cx;
      const a = 1 - t * t * 0.75;                          // fade toward the strip edges
      const dd = ((d % 360) + 360) % 360;
      if (dd % 90 === 0) {
        cc.globalAlpha = a;
        cc.fillStyle = '#e8f4ff';
        cc.font = FONT_CARD;
        cc.fillText(CARDS[dd / 90], x, 11);
        cc.fillStyle = 'rgba(0,240,255,.9)';
        cc.fillRect(x - 0.75, 21, 1.5, 9);
      } else if (dd % 45 === 0) {
        cc.globalAlpha = a * 0.85;
        cc.fillStyle = 'rgba(159,179,200,.9)';
        cc.font = FONT_SMALL;
        cc.fillText(INTERCARDS[(dd - 45) / 90], x, 11);
        cc.fillStyle = 'rgba(159,179,200,.7)';
        cc.fillRect(x - 0.5, 23, 1, 7);
      } else {
        cc.globalAlpha = a * 0.8;
        cc.fillStyle = 'rgba(159,179,200,.55)';
        cc.fillRect(x - 0.5, 25, 1, 5);
      }
    }
    cc.globalAlpha = 1;
    // center heading notch
    cc.fillStyle = '#ffffff';
    cc.fillRect(cx - 0.75, 19, 1.5, 13);
    // V12 multi-objective chevrons: ALL live objectives at once (region tints via objective.color),
    // the gold camp chevron, and the nearest-waypoint one emphasized; done objectives drop off.
    const p = ctx.player;
    if (!p?.position) return;
    const px = p.position.x, pz = p.position.z;
    const wp = ctx.story?.waypoint?.();
    const objs = ctx.story?.objectives;
    let drew = false;
    if (objs) {
      for (let i = 0; i < objs.length; i++) {
        const o = objs[i];
        if (!o || o.done || !o.position) continue;
        chevron(relBearing(o.position.x, o.position.z, px, pz, h),
          tintOf(o.color, OBJ_FALLBACK), isWp(o, wp));
        drew = true;
      }
    }
    const camp = ctx.world?.story?.campCenter;
    if (camp) chevron(relBearing(camp.x, camp.z, px, pz, h), CAMP_COLOR, !!wp && camp === wp);
    // waypoint fallback (e.g. a phase whose objective list is empty but a waypoint is set)
    if (!drew && wp && wp !== camp) chevron(relBearing(wp.x, wp.z, px, pz, h), OBJ_FALLBACK, true);
  }

  // ---------- fog-of-war mask (offscreen, active-zone extents, ~220 px long side) ----------
  function ensureMask() {
    // V17: zone by mode — story → world.story, anything else → world.survival
    const zone = ctx.state?.mode === 'story' ? ctx.world?.story : ctx.world?.survival;
    const mn = zone?.zoneMin, mx = zone?.zoneMax;
    const zw = mn && mx ? mx.x - mn.x : 0;
    const zd = mn && mx ? mx.z - mn.z : 0;
    if (!(zw > 0 && zd > 0)) { fogReady = false; return; }
    // V17: origin move = zone swap — reset even when the mask dimensions happen to match
    const originMoved = maskCanvas && (mn.x !== maskMinX || mn.z !== maskMinZ);
    maskMinX = mn.x; maskMinZ = mn.z;
    maskScale = 220 / Math.max(zw, zd);
    const w = Math.max(8, Math.ceil(zw * maskScale));
    const h = Math.max(8, Math.ceil(zd * maskScale));
    if (!maskCanvas) {
      maskCanvas = document.createElement('canvas');
      maskCtx = maskCanvas.getContext('2d');
    }
    if (maskCanvas.width !== w || maskCanvas.height !== h) {
      maskCanvas.width = w; maskCanvas.height = h;
      maskW = w; maskH = h;
      resetFog();
    } else if (originMoved) resetFog();
    maskW = w; maskH = h;
    if (!stampCanvas) {                                    // soft-edged reveal stamp, rendered once
      stampCanvas = document.createElement('canvas');
      stampCanvas.width = 64; stampCanvas.height = 64;
      const sc = stampCanvas.getContext('2d');
      const g = sc.createRadialGradient(32, 32, 0, 32, 32, 32);
      g.addColorStop(0, 'rgba(255,255,255,1)');
      g.addColorStop(0.65, 'rgba(255,255,255,1)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      sc.fillStyle = g;
      sc.fillRect(0, 0, 64, 64);
    }
    fogReady = true;
  }

  function resetFog() {
    if (!maskCtx) return;
    maskCtx.globalCompositeOperation = 'source-over';
    maskCtx.clearRect(0, 0, maskCanvas.width, maskCanvas.height);
    maskCtx.fillStyle = FOG_COLOR;
    maskCtx.fillRect(0, 0, maskCanvas.width, maskCanvas.height);
    lastStampX = NaN; lastStampZ = NaN;
    fogSampleDirty = true;                                 // V17: a zone swap must drop the cached sample too
  }

  function stampFog(px, pz) {
    if (!fogReady || !maskCtx || !stampCanvas) return;
    const mdx = px - lastStampX, mdz = pz - lastStampZ;
    const moved = mdx * mdx + mdz * mdz;
    if (moved === moved && moved < 2.25) return;           // < 1.5 m since last stamp — nothing new
    lastStampX = px; lastStampZ = pz;
    const r = FOG_REVEAL_R * maskScale;
    const x = (px - maskMinX) * maskScale;
    const y = (pz - maskMinZ) * maskScale;
    maskCtx.globalCompositeOperation = 'destination-out';
    maskCtx.drawImage(stampCanvas, x - r, y - r, r * 2, r * 2);
    maskCtx.globalCompositeOperation = 'source-over';
    fogSampleDirty = true;
  }

  /** True when the fog mask is revealed (stamped transparent) at world (wx, wz). Samples a cached
   *  copy of the mask pixels, refreshed only after a stamp (≤4 Hz) — no per-frame readback. */
  function fogRevealedAt(wx, wz) {
    if (!maskCtx || !maskW) return true;                  // no mask yet → don't hide anything
    if (fogSampleDirty) {
      try { fogSample = maskCtx.getImageData(0, 0, maskW, maskH).data; } catch (e) { fogSample = null; }
      fogSampleDirty = false;
    }
    if (!fogSample) return true;
    const mx2 = Math.floor((wx - maskMinX) * maskScale);
    const my2 = Math.floor((wz - maskMinZ) * maskScale);
    if (mx2 < 0 || my2 < 0 || mx2 >= maskW || my2 >= maskH) return false;
    return fogSample[(my2 * maskW + mx2) * 4 + 3] < 140;  // low alpha = fog punched out = explored
  }

  // ---------- minimap composite (canvas ops only, zero allocations) ----------
  // Marker placement: world offset → ROTATED screen frame, THEN edge-clamped, so off-window
  // markers hug the edge nearest their true bearing. Result in _mx/_my (scratch, no allocations).
  function mapXY(wx, wz, px, pz, cosr, sinr, inset) {
    const dx = (wx - px) * mapScale, dy = (wz - pz) * mapScale;
    const x = mapC + dx * cosr + dy * sinr;
    const y = mapC - dx * sinr + dy * cosr;
    _mx = x < inset ? inset : x > mapS - inset ? mapS - inset : x;
    _my = y < inset ? inset : y > mapS - inset ? mapS - inset : y;
  }

  // Objective diamond, drawn on the unrotated context. emph = current-waypoint (bigger + outline).
  function diamondAt(wx, wz, px, pz, cosr, sinr, color, emph) {
    const r = emph ? 6 : 4.5;
    mapXY(wx, wz, px, pz, cosr, sinr, r + 1.5);
    mc.fillStyle = color;
    mc.beginPath();
    mc.moveTo(_mx, _my - r);
    mc.lineTo(_mx + r, _my);
    mc.lineTo(_mx, _my + r);
    mc.lineTo(_mx - r, _my);
    mc.closePath();
    mc.fill();
    if (emph) {
      mc.strokeStyle = 'rgba(255,255,255,.9)';
      mc.lineWidth = 1;
      mc.stroke();
    }
  }

  // Camp marker: gold ring + center dot (distinct from objective diamonds), same edge-clamping.
  function campAt(wx, wz, px, pz, cosr, sinr) {
    mapXY(wx, wz, px, pz, cosr, sinr, 6.5);
    mc.strokeStyle = CAMP_COLOR;
    mc.lineWidth = 1.5;
    mc.beginPath();
    mc.arc(_mx, _my, 4, 0, Math.PI * 2);
    mc.stroke();
    mc.fillStyle = CAMP_COLOR;
    mc.fillRect(_mx - 1, _my - 1, 2, 2);
  }

  function drawMinimap() {
    const p = ctx.player;
    if (!p?.position) return;
    const px = p.position.x, pz = p.position.z;
    // Rotated window centered on the player: the whole map turns by camera yaw so FACING IS UP
    // (arrow fixed). One translate/rotate transform carries footprints, blips and the fog composite.
    _fwd.set(0, 0, -1).applyQuaternion(ctx.camera.quaternion);
    const rot = Math.atan2(_fwd.x, -_fwd.z);               // heading (0 = north = -Z world)
    const cosr = Math.cos(rot), sinr = Math.sin(rot);
    mc.clearRect(0, 0, mapS, mapS);
    mc.fillStyle = 'rgba(6,10,22,.85)';
    mc.fillRect(0, 0, mapS, mapS);
    mc.save();
    mc.translate(mapC, mapC);
    mc.rotate(-rot);
    // walkable-top footprints (x/z = min corner, w/d = extents, world-aligned rects drawn in the
    // rotated frame; circular cull with a conservative half-diagonal so rotation can't clip them).
    // V11: entries carry level 0 (canyon floor) | 1 (mesa top; missing = 1) — two passes so the
    // darker floor rects always sit BENEATH the brighter mesa rects and the heights read at a glance.
    // V17: footprint comes from the active zone (same mode rule as ensureMask).
    const isStory = ctx.state?.mode === 'story';
    const fp = (isStory ? ctx.world?.story : ctx.world?.survival)?.mapFootprint;
    if (fp) {
      mc.lineWidth = 1;
      for (let pass = 0; pass < 2; pass++) {               // pass 0 = floor (dark), pass 1 = mesa
        mc.fillStyle = pass === 0 ? '#0a1326' : '#13223f';
        mc.strokeStyle = pass === 0 ? 'rgba(0,240,255,.16)' : 'rgba(0,240,255,.35)';
        for (let i = 0; i < fp.length; i++) {
          const r = fp[i];
          if ((r.level === 0 ? 0 : 1) !== pass) continue;  // missing level → 1 (compat)
          const x = (r.x - px) * mapScale;
          const y = (r.z - pz) * mapScale;
          const w = r.w * mapScale, d = r.d * mapScale;
          const cx = x + w * 0.5, cy = y + d * 0.5;
          const cr = mapCull + (w + d) * 0.5;              // (w+d)/2 ≥ half-diagonal
          if (cx * cx + cy * cy > cr * cr) continue;
          mc.fillRect(x, y, w, d);
          mc.strokeRect(x, y, w, d);
        }
      }
    }
    // enemy blips: alive, non-structure, within 60 m
    const list = ctx.enemies?.list;
    if (list) {
      mc.fillStyle = '#ff3355';
      for (let i = 0; i < list.length; i++) {
        const e = list[i];
        if (!e || !e.alive || e.type === 'structure' || !e.position) continue;
        const dx = e.position.x - px, dz = e.position.z - pz;
        if (dx * dx + dz * dz > MAP_BLIP_R2) continue;
        mc.fillRect(dx * mapScale - 1.5, dz * mapScale - 1.5, 3, 3);
      }
    }
    // fog of war: the MASK stays world-aligned — only this drawImage goes through the rotated
    // transform, overscanned (FOG_OVERSCAN ≥ √2) so the window corners stay covered at any yaw.
    if (fogReady && maskCanvas) {
      fogCtx.clearRect(0, 0, mapS, mapS);
      fogCtx.fillStyle = FOG_COLOR;
      fogCtx.fillRect(0, 0, mapS, mapS);
      const sw = fogWin * maskScale;                       // overscanned world window in mask px
      const sx = (px - fogWin / 2 - maskMinX) * maskScale;
      const sy = (pz - fogWin / 2 - maskMinZ) * maskScale;
      const sx0 = Math.max(sx, 0), sy0 = Math.max(sy, 0);
      const sx1 = Math.min(sx + sw, maskW), sy1 = Math.min(sy + sw, maskH);
      if (sx1 > sx0 && sy1 > sy0) {                        // manual clip: keeps drawImage in-bounds
        const k = mapS / sw;
        const dx0 = (sx0 - sx) * k, dy0 = (sy0 - sy) * k;
        const dw = (sx1 - sx0) * k, dh = (sy1 - sy0) * k;
        fogCtx.clearRect(dx0, dy0, dw, dh);
        fogCtx.drawImage(maskCanvas, sx0, sy0, sx1 - sx0, sy1 - sy0, dx0, dy0, dw, dh);
      }
      mc.drawImage(fogCanvas, -fogDraw / 2, -fogDraw / 2, fogDraw, fogDraw);
    }
    mc.restore();
    // V12 markers above the fog (navigation must survive fog): ALL live objectives at once with
    // region tints (objective.color), the gold camp ring, nearest-waypoint diamond emphasized;
    // done objectives drop off. mapXY rotates + edge-clamps each marker in the ROTATED frame.
    // V17: story ONLY — survival has no objectives/camp (null sources make the fallback no-op too).
    const objs = isStory ? ctx.story?.objectives : null;
    const wp = isStory ? ctx.story?.waypoint?.() : null;
    let drewObj = false;
    if (objs) {
      for (let i = 0; i < objs.length; i++) {
        const o = objs[i];
        if (!o || o.done || !o.position) continue;
        diamondAt(o.position.x, o.position.z, px, pz, cosr, sinr,
          tintOf(o.color, OBJ_FALLBACK), isWp(o, wp));
        drewObj = true;
      }
    }
    const camp = isStory ? ctx.world?.story?.campCenter : null;
    if (camp) campAt(camp.x, camp.z, px, pz, cosr, sinr);
    // V14.1: vendor dots (Borderlands-style) — small kind-colored squares, shown when nearby so the
    // starter shop and the findable gun cylinders are locatable without giving the whole map away.
    // V17: no variant filter (survival wall stations show); the 130 m gate excludes the other zone's.
    const stations = ctx.world?.buyStations;
    if (stations) {
      for (let i = 0; i < stations.length; i++) {
        const st = stations[i];
        if (!st || !st.position) continue;
        const dxv = st.position.x - px, dzv = st.position.z - pz;
        if (dxv * dxv + dzv * dzv > 130 * 130) continue;
        mapXY(st.position.x, st.position.z, px, pz, cosr, sinr, 4);
        mc.fillStyle = st.kind === 'shield' ? '#00f0ff' : st.kind === 'fuel' ? '#b4ff3a'
          : st.weaponIndex === 1 ? '#ff8a00' : st.weaponIndex === 2 ? '#ff2bd6' : '#8a4dff';
        mc.fillRect(_mx - 2, _my - 2, 4, 4);
        mc.strokeStyle = 'rgba(255,255,255,.55)';
        mc.lineWidth = 0.8;
        mc.strokeRect(_mx - 2, _my - 2, 4, 4);
      }
    }
    // V16.1: spawner markers — alive hives/fabricators as hollow rings in their spawn-type color,
    // nearby-gated like the vendor dots (destroyed ones vanish automatically — we read live structures).
    const elist = ctx.enemies?.list;
    if (elist) {
      for (let i = 0; i < elist.length; i++) {
        const e = elist[i];
        if (!e || !e.alive || e.type !== 'structure' || !e.label) continue;
        let col = null;
        if (e.label.startsWith('Ripper Hive')) col = '#ff3355';
        else if (e.label.startsWith('Seeker Hive')) col = '#ff8a5a';
        else if (e.label.startsWith('Grunt Fabricator')) col = '#ffb03a';
        if (!col) continue;
        const dxh = e.position.x - px, dzh = e.position.z - pz;
        if (dxh * dxh + dzh * dzh > 130 * 130) continue;
        if (!fogRevealedAt(e.position.x, e.position.z)) continue;   // V16.2: hives honor the fog of war
        mapXY(e.position.x, e.position.z, px, pz, cosr, sinr, 4);
        mc.strokeStyle = col;
        mc.lineWidth = 1.4;
        mc.beginPath();
        mc.arc(_mx, _my, 3, 0, Math.PI * 2);
        mc.stroke();
      }
    }
    // waypoint fallback (empty objective list but a waypoint is set)
    if (!drewObj && wp && wp !== camp) diamondAt(wp.x, wp.z, px, pz, cosr, sinr, OBJ_FALLBACK, true);
    // player arrow: fixed at center pointing UP (the map rotates instead)
    mc.fillStyle = '#e8f4ff';
    mc.beginPath();
    mc.moveTo(mapC, mapC - 5.5);
    mc.lineTo(mapC + 4, mapC + 4.5);
    mc.lineTo(mapC, mapC + 2.2);
    mc.lineTo(mapC - 4, mapC + 4.5);
    mc.closePath();
    mc.fill();
    // north tag rides the rim at its rotated bearing (text stays upright)
    mc.fillStyle = 'rgba(0,240,255,.8)';
    mc.font = FONT_N;
    mc.textAlign = 'center';
    mc.textBaseline = 'middle';
    mc.fillText('N', mapC - sinr * (mapC - 10), mapC - cosr * (mapC - 10));
  }

  function resetTransient() {
    dispScore = 0; scorePopT = 0; setText(scoreEl, pad(0, 6)); setClass(scoreEl, 'pop', false);
    hitT = 0; dmgT = 0; msgT = 0; bannerT = 0; switchT = 0;
    spread = 0; spreadTarget = 0;
    setPrompt(null);
    promptEl.classList.remove('deny');
    prevShield = -1; shimT = 0;
    sh.classList.remove('broke');
    setClass(sh, 'chg', false);
    for (const d of dirs) d.t = 0;
    toastQueue.length = 0;
    for (const s of toastSlots) s.t = 0;
    // story/minimap transients: drop queued IRIS lines, reset the fog-of-war mask, force redraws
    aiQueue.length = 0;
    aiT = 0; aiGap = 0;
    setAlpha(aiEl, 0);
    objT = 0; lastObjQ = -1; lastObjName = null;
    setAlpha(objEl, 0);
    objEl.classList.remove('pop');
    clearBossBar();                                       // Phase C: restart drops the boss bar
    setFlakWarning(0);                                    // Phase B: restart clears the AA warning
    setMapSize(false);                                    // V12: restart collapses the expanded map
    if (minimapOn) ensureMask();
    resetFog();
    fogStampT = 0;
    compassDirty = true;
  }

  // ---------- events ----------
  const ev = ctx.events;
  ev.on('gameStart', () => {
    resetTransient();
    // weapons.reset() emits weaponSwitch *before* gameStart; re-arm the banner so the
    // transient wipe above doesn't suppress the intended weapon banner at (re)start.
    const w = ctx.weapons?.current;
    if (!w) return;
    setText(banner, String(w.name ?? ''));
    setVar(banner, '--wcol', hexOf(w.color, '#00f0ff'));
    bannerT = BANNER_LIFE;
    switchT = 0.5;
    setClass(br, 'switch', false);
  });
  ev.on('playerDamaged', (e) => {
    const amount = e?.amount ?? 10;
    const p = ctx.player;
    if (e?.from && p?.position) {
      _dir.subVectors(e.from, p.position);
      damageFlash(_dir, amount / 25);
    } else {
      damageFlash(null, amount / 25);
    }
  });
  ev.on('waveStart', (e) => {
    const w = e?.wave ?? ctx.state.wave;
    const n = e?.count ?? 0;
    message(`Wave ${pad(w, 2)}`, 2.6, n > 0 ? `${n} hostiles inbound` : 'Hostiles inbound');
  });
  ev.on('waveClear', (e) => {
    message('Sector Clear', 2.4, `Wave ${pad(e?.wave ?? ctx.state.wave, 2)} neutralized`);
  });
  ev.on('pickup', (e) => {
    switch (e?.type) {
      case 'fuel': toast('Jet fuel replenished'); break;
      case 'ammo': toast('Ammunition resupplied'); break;
      case 'score': toast(`Data crystal +${e.value ?? 250}`); break;
      default: toast(String(e?.type ?? 'Pickup'));
    }
  });
  ev.on('weaponSwitch', (e) => {
    const w = e?.weapon;
    if (!w) return;
    setText(banner, String(w.name ?? ''));
    setVar(banner, '--wcol', hexOf(w.color, '#00f0ff'));
    bannerT = BANNER_LIFE;
    switchT = 0.5;
    setClass(br, 'switch', false); // restart the CSS animation next frame
  });
  ev.on('score', () => { scorePopT = 0.3; });
  // Brief flash + desaturate of the shield bar. Handled outside setClass's cache so the
  // one-shot CSS animation re-triggers on every break (remove → forced reflow → re-add).
  ev.on('shieldBroken', () => {
    sh.classList.remove('broke');
    void sh.offsetWidth; // force reflow so the animation restarts
    sh.classList.add('broke');
  });

  // ---------- per-frame ----------
  function tick(dt) {
    time += dt;
    const st = ctx.state;
    const playing = st.phase === 'playing';
    setClass(root, 'hud-off', !playing);

    // FPS (EMA of instantaneous rate, text refreshed 4x/s)
    if (dt > 1e-4) fpsEma += (1 / dt - fpsEma) * 0.08;
    fpsTimer += dt;
    if (fpsTimer >= FPS_INTERVAL) {
      fpsTimer = 0;
      setText(fpsEl, `${Math.round(fpsEma)} FPS`);
    }

    // Score: animated count-up toward state.score.
    const target = st.score | 0;
    if (dispScore !== target) {
      const diff = target - dispScore;
      const step = Math.max(Math.abs(diff) * Math.min(1, dt * 10), dt * 150);
      dispScore = Math.abs(diff) <= step ? target : dispScore + Math.sign(diff) * step;
      setText(scoreEl, pad(Math.round(dispScore), 6));
    }
    if (scorePopT > 0) { scorePopT -= dt; setClass(scoreEl, 'pop', true); }
    else setClass(scoreEl, 'pop', false);

    // Wave / enemies remaining (story mode: TARGETS remaining instead of wave)
    if (st.mode === 'story') {
      setText(waveLbl, 'Targets');
      const objs = ctx.story?.objectives;
      let remaining = 0;
      if (objs) for (let i = 0; i < objs.length; i++) if (objs[i] && !objs[i].done) remaining++;
      setText(waveNum, pad(remaining, 2));
    } else {
      setText(waveLbl, 'Wave');
      setText(waveNum, pad(st.wave, 2));
    }
    const alive = ctx.enemies?.aliveCount?.() ?? 0;
    setText(enNum, pad(alive, 2));

    // Phase B: the AA flak warning is story-only — mode-off clears it immediately (hud-off only
    // fades; a stale chip must not survive into survival or the next run).
    if (flakLevel !== 0 && st.mode !== 'story') setFlakWarning(0);

    // V13 §6: LIVES pip row (story only; lit = remaining). Memoized — DOM touched on change only.
    const lv = st.mode === 'story' && Number.isFinite(st.lives)
      ? Math.max(0, Math.min(pips.length, st.lives | 0)) : -1;
    if (lv !== lastLivesQ) {
      lastLivesQ = lv;
      setClass(livesEl, 'show', lv >= 0);
      if (lv >= 0) for (let i = 0; i < pips.length; i++) setClass(pips[i], 'on', i < lv);
    }

    // Shield (fully hidden while maxShield === 0 — display:none, no layout gap)
    const p = ctx.player;
    const maxSh = p?.maxShield > 0 ? p.maxShield : 0;
    if (maxSh > 0) {
      setClass(sh, 'show', true);
      const shVal = clamp(p.shield ?? 0, 0, maxSh);
      const shQ = Math.round((shVal / maxSh) * 200);
      if (shQ !== lastShQ) {
        lastShQ = shQ;
        setTransform(shFill, `scaleX(${(shQ / 200).toFixed(3)})`);
      }
      setText(shNum, String(Math.ceil(shVal)));
      // Shimmer while actively recharging: value rising this frame and below max (short linger
      // so the class doesn't flicker between frames).
      if (prevShield >= 0 && shVal > prevShield + 1e-4 && shVal < maxSh) shimT = 0.3;
      else if (shimT > 0) shimT -= dt;
      if (shVal >= maxSh) shimT = 0;
      setClass(sh, 'chg', shimT > 0);
      prevShield = shVal;
    } else {
      setClass(sh, 'show', false);
      setClass(sh, 'chg', false);
      prevShield = -1; lastShQ = -1; shimT = 0;
    }

    // Health
    const maxHp = p?.maxHealth > 0 ? p.maxHealth : 100;
    const hpVal = clamp(p?.health ?? maxHp, 0, maxHp);
    const hpQ = Math.round((hpVal / maxHp) * 200);
    if (hpQ !== lastHpQ) {
      lastHpQ = hpQ;
      setTransform(hpFill, `scaleX(${(hpQ / 200).toFixed(3)})`);
    }
    setText(hpNum, String(Math.ceil(hpVal)));
    const low = hpVal < 30, warn = !low && hpVal < 55;
    setClass(hp, 'low', low);
    setClass(hp, 'warn', warn);

    // Fuel (10 segments)
    const maxFuel = p?.maxFuel > 0 ? p.maxFuel : 100;
    const fuelVal = clamp(p?.fuel ?? maxFuel, 0, maxFuel);
    const lit = Math.ceil((fuelVal / maxFuel) * 10 - 1e-3);
    if (lit !== lastFuelLit) {
      lastFuelLit = lit;
      for (let i = 0; i < 10; i++) setClass(segs[i], 'on', i < lit);
    }
    setText(fuelNum, String(Math.round(fuelVal)));
    setClass(fuel, 'low', fuelVal < maxFuel * 0.25);

    // Weapon + ammo
    const w = ctx.weapons?.current;
    if (w) {
      setText(wname, String(w.name ?? ''));
      setVar(br, '--wcol', hexOf(w.color, '#00f0ff'));
      const infinite = !Number.isFinite(w.maxAmmo) || !Number.isFinite(w.ammo);
      if (infinite) {
        setText(ammoNum, '∞');
        setText(ammoMax, '');
        setClass(ammoEl, 'empty', false);
      } else {
        setText(ammoNum, String(Math.max(0, w.ammo | 0)));
        setText(ammoMax, `/ ${Math.max(0, w.maxAmmo | 0)}`);
        setClass(ammoEl, 'empty', w.ammo <= 0);
      }
      const idx = ctx.weapons.index ?? ctx.weapons.list?.indexOf(w) ?? -1;
      for (let i = 0; i < keyTags.length; i++) setClass(keyTags[i], 'cur', i === idx);
    }
    // Slot lock state: dim unowned weapons (setClass caches, so DOM only changes on transitions).
    const wlist = ctx.weapons?.list;
    if (wlist) {
      for (let i = 0; i < keyTags.length; i++) setClass(keyTags[i], 'lock', wlist[i]?.owned === false);
    }
    if (switchT > 0) { switchT -= dt; setClass(br, 'switch', true); }
    else setClass(br, 'switch', false);

    // Rail charge meter
    const charge = clamp(Number(w?.charge) || 0, 0, 1);
    const railQ = Math.round(charge * 100);
    if (railQ !== lastRailQ) {
      lastRailQ = railQ;
      setTransform(railFill, `scaleX(${(railQ / 100).toFixed(2)})`);
      setClass(rail, 'full', railQ >= 100);
    }
    setAlpha(rail, charge > 0 ? 1 : 0);

    // Crosshair spread (damped), gap = 6 + spread*14 px
    spread = damp(spread, spreadTarget, 18, dt);
    const gapQ = Math.round((6 + spread * 14) * 2) / 2;
    if (gapQ !== lastGapQ) {
      lastGapQ = gapQ;
      root.style.setProperty('--gap', `${gapQ}px`);
    }

    // Hit marker
    if (hitT > 0) {
      hitT -= dt;
      const a = clamp(hitT / hitLife, 0, 1);
      setAlpha(hit, a);
      const sc = (hitKill ? 1.5 : 1) + (1 - a) * 0.35;
      setTransform(hit, `scale(${(Math.round(sc * 20) / 20).toFixed(2)})`);
    } else setAlpha(hit, 0);

    // Damage vignette: pulses down over DMG_LIFE
    if (dmgT > 0) {
      dmgT -= dt;
      const k = clamp(dmgT / DMG_LIFE, 0, 1);
      setAlpha(vigDmg, dmgPeak * k * k);
    } else setAlpha(vigDmg, 0);

    // Low-health vignette: breathes when health < 30
    if (playing && p && p.alive !== false && hpVal < 30) {
      const base = 0.25 + (1 - hpVal / 30) * 0.55;
      const rate = hpVal < 15 ? 7 : 4.5;
      const breathe = 0.6 + 0.4 * (0.5 + 0.5 * Math.sin(time * rate));
      setAlpha(vigLow, base * breathe);
    } else if (playing && p && p.alive === false) {
      setAlpha(vigLow, 0.7);
    } else setAlpha(vigLow, 0);

    // Directional damage indicators
    for (let i = 0; i < dirs.length; i++) {
      const d = dirs[i];
      if (d.t > 0) { d.t -= dt; setAlpha(d.el, clamp(d.t / DIR_LIFE, 0, 1)); }
      else setAlpha(d.el, 0);
    }

    // Center message: fade in 0.25 s, hold, fade out 0.45 s
    if (msgT > 0) {
      msgT -= dt;
      const elapsed = msgDur - msgT;
      const a = Math.min(1, elapsed / 0.25, msgT / 0.45);
      setAlpha(msg, a);
      const sc = 1 + 0.08 * (1 - Math.min(1, elapsed / 0.3));
      setTransform(msg, `scale(${(Math.round(sc * 100) / 100).toFixed(2)})`);
    } else if (msgVisible) {
      msgVisible = false;
      setAlpha(msg, 0);
    }

    // Weapon banner
    if (bannerT > 0) {
      bannerT -= dt;
      const elapsed = BANNER_LIFE - bannerT;
      setAlpha(banner, Math.min(1, elapsed / 0.12, bannerT / 0.4));
    } else setAlpha(banner, 0);

    // Toasts: tick active slots, then fill free slots from the queue.
    for (let i = 0; i < toastSlots.length; i++) {
      const s = toastSlots[i];
      if (s.t > 0) {
        s.t -= dt;
        const elapsed = TOAST_LIFE - s.t;
        setAlpha(s.el, Math.min(1, elapsed / 0.2, s.t / 0.4));
        const lift = Math.round((1 - Math.min(1, elapsed / 0.25)) * 10);
        setTransform(s.el, lift ? `translateY(${lift}px)` : 'none');
        if (s.t <= 0) setClass(s.el, 'on', false);
      }
    }
    while (toastQueue.length) {
      let free = null;
      for (let i = 0; i < toastSlots.length; i++) if (toastSlots[i].t <= 0) { free = toastSlots[i]; break; }
      if (!free) break;
      setText(free.el, toastQueue.shift());
      free.t = TOAST_LIFE;
      setAlpha(free.el, 0);
      toastsEl.appendChild(free.el); // newest at the bottom of the stack
      setClass(free.el, 'on', true);
    }

    // IRIS transmission chip: one at a time, short gap between queued lines (frozen while paused)
    const running = playing && !st.paused;
    if (aiT > 0) {
      if (running) aiT -= dt;
      const elapsed = aiDur - aiT;
      setAlpha(aiEl, Math.min(1, elapsed / 0.18, aiT / 0.35));
      const slide = Math.round((1 - Math.min(1, elapsed / 0.25)) * -10);
      setTransform(aiEl, slide ? `translateY(${slide}px)` : 'none'); // V13 §7: centered chip settles down from the compass
      if (aiT <= 0) aiGap = AI_GAP;
    } else {
      setAlpha(aiEl, 0);
      if (aiGap > 0) { if (running) aiGap -= dt; }
      else if (running && aiQueue.length) {
        const m = aiQueue.shift();
        setText(aiText, m.text);
        aiDur = m.dur; aiT = m.dur;
        ctx.audio?.play?.('aiChirp');
      }
    }

    // Phase C boss bar: story-only — mode-off tears it down instantly (same rule as the flak chip).
    if (bossT > 0 && st.mode !== 'story') clearBossBar();

    // Objective health bar: holds OBJ_HOLD after the last showObjectiveHealth call, then fades.
    // While the boss bar is active it owns the slot — the objective bar is suppressed (alpha 0),
    // but objT still ticks so it reappears/fades normally once the boss bar is gone.
    if (objT > 0) {
      objT -= dt;
      setAlpha(objEl, bossT > 0 ? 0 : Math.min(1, objT / OBJ_FADE)); // ≤ 0 clamps to 0 in setAlpha
    }

    // Phase C boss bar: holds BOSS_HOLD after the last showBossHealth call, then fades BOSS_FADE
    if (bossT > 0) {
      bossT -= dt;
      setAlpha(bossEl, Math.min(1, bossT / BOSS_FADE));    // ≤ 0 clamps to 0 in setAlpha
    }

    // Story compass: redraw only when the 0.5°-quantized heading or the quantized marker set
    // (bearings, doneness, emphasis) changed. Integer hash — no allocations; the marker loop
    // mirrors drawCompass's so any visible change flips the hash.
    if (compassOn) {
      _fwd.set(0, 0, -1).applyQuaternion(ctx.camera.quaternion);
      const heading = Math.atan2(_fwd.x, -_fwd.z) * RAD2DEG;   // N = -Z world
      const hNorm = ((heading % 360) + 360) % 360;
      let mq = 1;
      if (p?.position) {
        const px = p.position.x, pz = p.position.z;
        const wp = ctx.story?.waypoint?.();
        const objs = ctx.story?.objectives;
        let n = 0;
        if (objs) {
          for (let i = 0; i < objs.length; i++) {
            const o = objs[i];
            if (!o || o.done || !o.position) continue;
            n++;
            mq = (mq * 131 + Math.round(relBearing(o.position.x, o.position.z, px, pz, hNorm) * 2)
              + (isWp(o, wp) ? 37 : 0) + i) | 0;
          }
        }
        const camp = ctx.world?.story?.campCenter;
        if (camp) mq = (mq * 131 + Math.round(relBearing(camp.x, camp.z, px, pz, hNorm) * 2)) | 0;
        if (!n && wp && wp !== camp)
          mq = (mq * 131 + Math.round(relBearing(wp.x, wp.z, px, pz, hNorm) * 2)) | 0;
      }
      const hq = Math.round(heading * 2);
      if (compassDirty || hq !== lastHeadQ || mq !== lastMarkQ) {
        compassDirty = false; lastHeadQ = hq; lastMarkQ = mq;
        drawCompass(hNorm);
      }
    }

    // V12 M-key expanded minimap: toggle while actually playing (V17: any mode); pause/menu
    // collapse it (mode-off collapse lives in setMinimap).
    if (minimapOn && running && ctx.input?.justPressed?.('KeyM')) {
      setMapSize(!mapBig);
    } else if (mapBig && !running) {
      setMapSize(false);
    }

    // Minimap: fog reveal stamps ≤4 Hz (only while actually playing), composite every frame
    if (minimapOn) {
      if (running) {
        fogStampT -= dt;
        if (fogStampT <= 0) {
          fogStampT = FOG_STAMP_DT;
          if (!fogReady) ensureMask();                         // active zone may build after enable
          if (p?.position) stampFog(p.position.x, p.position.z);
        }
      }
      drawMinimap();                                       // per-frame: smooth rotation/tracking
    }
  }

  function update(dt) {
    try {
      tick(Number.isFinite(dt) ? dt : 0);
    } catch (e) {
      if (!warned) { warned = true; console.error('[hud] update error', e); }
    }
  }

  return {
    update,
    hitMarker,
    damageFlash,
    message,
    toast,
    setCrosshairSpread,
    setPrompt, denyPrompt,
    showStart, showPaused, showGameOver, hideOverlays,
    aiMessage, setCompass, setMinimap, showVictory,
    showObjectiveHealth,
    showBossHealth,
    setFlakWarning,
  };
}
