// hud.js — DOM overlay inside #hud: health/fuel bars, weapon + ammo, score/wave/enemies, FPS,
// crosshair (dynamic spread), hit markers, rail charge meter, damage + low-health vignettes,
// directional damage indicators, center messages, toast queue, and the start/pause/game-over overlays.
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

@keyframes hudPulse{0%,100%{opacity:1}50%{opacity:.45}}
@keyframes hudShimmer{0%{transform:translateX(-100%)}100%{transform:translateX(100%)}}
@keyframes hudShieldBreak{0%{filter:saturate(0) brightness(3)}60%{filter:saturate(.15) brightness(1.3)}100%{filter:none}}
@keyframes hudShieldBreakBar{0%{border-color:#fff;box-shadow:0 0 24px rgba(255,255,255,.85)}
  100%{border-color:rgba(47,155,255,.5);box-shadow:0 0 14px rgba(47,123,255,.22)}}
@keyframes hudFlash{0%{color:#fff;text-shadow:0 0 22px #fff}100%{color:var(--wcol);text-shadow:0 0 12px var(--wcol)}}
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

  const dirs = [];
  for (let i = 0; i < DIR_POOL; i++) {
    const d = make('div', 'h g dir', root);
    make('i', '', d);
    dirs.push({ el: d, t: 0 });
  }

  // bottom-left: shield + health + fuel (shield sits directly above health, hidden until purchased)
  const bl = make('div', 'h g bl', root);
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
  const waveStat = make('div', 'stat', row, 'Wave');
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

  // overlays (pre-existing in index.html)
  const overlay = document.getElementById('overlay');
  const screens = {
    start: document.getElementById('screen-start'),
    paused: document.getElementById('screen-paused'),
    dead: document.getElementById('screen-dead'),
  };
  const statScore = document.getElementById('stat-score');
  const statKills = document.getElementById('stat-kills');
  const statWave = document.getElementById('stat-wave');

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
    if (!overlay) return;
    overlay.classList.add('hidden');
    for (const k in screens) screens[k]?.classList.remove('active');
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

    // Wave / enemies remaining
    setText(waveNum, pad(st.wave, 2));
    const alive = ctx.enemies?.aliveCount?.() ?? 0;
    setText(enNum, pad(alive, 2));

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
  };
}
