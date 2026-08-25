// world.js — "Halcyon Station": the arena for Nebula Strike.
//
// Everything is procedural. The station is built from AXIS-ALIGNED boxes and
// cylinders so the Box3 colliders match the visuals; anything rotated is decor
// only (no collider). Static geometry is merged per material into a handful of
// draw calls (BufferGeometryUtils.mergeGeometries); repeated things (crystal
// shards) are InstancedMeshes. Total draw calls ≈ 30.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';

const TILE = 4;            // metres per repeat of the panel texture
const RISER = 0.45;        // stair riser height (player step-up is 0.5)
const PAD_IMPULSE = 22;    // jump pad launch speed (m/s)
const KILL_Y = -30;
const RING_A = { r: 38, y: 36, tilt: 0.35 };   // the two big rotating decor rings
const RING_B = { r: 52, y: 52, tilt: -0.25 };

// ---- module-level scratch (no per-frame allocations) ----
const UP = new THREE.Vector3(0, 1, 0);
const _ray = new THREE.Ray();
const _rayBox = new THREE.Box3();
const _hit = new THREE.Vector3();
const _best = new THREE.Vector3();
const _end = new THREE.Vector3();
const _res = { point: new THREE.Vector3(), normal: new THREE.Vector3(), distance: 0 };   // shared raycast result — valid only until the next raycast() call; callers must consume or copy immediately
const _closest = new THREE.Vector3();
const _delta = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _p = new THREE.Vector3();
const _d = new THREE.Vector3();

// Integer hash → [0,1). Used to jitter rock vertices consistently across duplicated verts.
function hash3(x, y, z, seed) {
  let n = (Math.imul(x | 0, 73856093) ^ Math.imul(y | 0, 19349663) ^ Math.imul(z | 0, 83492791) ^ (seed | 0)) | 0;
  n = Math.imul(n ^ (n >>> 13), 0x5bd1e995);
  n ^= n >>> 15;
  return (n >>> 0) / 4294967296;
}

// ---------------------------------------------------------------------------
// Procedural panel texture: dark hull with thin lighter seams, rivets, vents.
// ---------------------------------------------------------------------------
function makePanelTexture(renderer, rand) {
  const S = 512, CELL = 128;
  const c = document.createElement('canvas');
  c.width = c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = '#1b2030';
  g.fillRect(0, 0, S, S);
  // grime / tonal variation
  for (let i = 0; i < 700; i++) {
    const v = rand() < 0.5 ? 0 : 255;
    g.fillStyle = `rgba(${v},${v},${v},${(0.02 + rand() * 0.035).toFixed(3)})`;
    g.fillRect(rand() * S, rand() * S, 2 + rand() * 22, 2 + rand() * 22);
  }
  for (let cy = 0; cy < 4; cy++) {
    for (let cx = 0; cx < 4; cx++) {
      const x0 = cx * CELL, y0 = cy * CELL;
      const roll = rand();
      if (roll < 0.3) { g.fillStyle = 'rgba(0,0,0,0.2)'; g.fillRect(x0, y0, CELL, CELL); }
      else if (roll < 0.45) { g.fillStyle = 'rgba(120,150,200,0.05)'; g.fillRect(x0, y0, CELL, CELL); }
      // sub-panel seams
      if (rand() < 0.5) {
        g.fillStyle = '#232a3a';
        g.fillRect(x0 + CELL / 2 - 1, y0, 2, CELL);
        if (rand() < 0.6) g.fillRect(x0, y0 + CELL / 2 - 1, CELL, 2);
      }
      // vent slats
      if (rand() < 0.25) {
        g.fillStyle = '#12161f';
        for (let k = 0; k < 5; k++) g.fillRect(x0 + 28, y0 + 34 + k * 12, CELL - 56, 4);
      }
      // rivets
      g.fillStyle = '#3b4356';
      for (const [rx, ry] of [[9, 9], [CELL - 12, 9], [9, CELL - 12], [CELL - 12, CELL - 12]]) g.fillRect(x0 + rx, y0 + ry, 3, 3);
    }
  }
  // main seams with a bevel highlight
  g.fillStyle = '#2b3346';
  for (let i = 0; i <= 4; i++) { g.fillRect(i * CELL - 2, 0, 4, S); g.fillRect(0, i * CELL - 2, S, 4); }
  g.fillStyle = '#39425a';
  for (let i = 0; i <= 4; i++) { g.fillRect(i * CELL - 2, 0, 1, S); g.fillRect(0, i * CELL - 2, S, 1); }

  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = Math.min(8, renderer?.capabilities?.getMaxAnisotropy?.() ?? 1);
  tex.needsUpdate = true;
  return tex;
}

// ---------------------------------------------------------------------------
// Tiny procedural environment map (PMREM) so the metals have something to
// reflect. Assigned only to this module's materials, not to scene.environment.
// ---------------------------------------------------------------------------
function makeEnvMap(ctx) {
  try {
    if (!ctx.renderer) return null;
    const pmrem = new THREE.PMREMGenerator(ctx.renderer);
    const s = new THREE.Scene();
    const geo = new THREE.SphereGeometry(100, 24, 12);
    const pos = geo.attributes.position;
    const col = new Float32Array(pos.count * 3);
    const top = new THREE.Color(0x3a66d0), mid = new THREE.Color(0x3a1a70), bot = new THREE.Color(0x6a1850);
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i++) {
      const t = pos.getY(i) / 100;
      if (t >= 0) tmp.lerpColors(mid, top, t); else tmp.lerpColors(mid, bot, -t);
      col[i * 3] = tmp.r; col[i * 3 + 1] = tmp.g; col[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const dome = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({ vertexColors: true, side: THREE.BackSide }));
    s.add(dome);
    const sunDir = ctx.sky?.sunDirection ? ctx.sky.sunDirection.clone() : new THREE.Vector3(0.45, 0.38, -0.8);
    if (sunDir.lengthSq() > 1e-6) sunDir.normalize(); else sunDir.set(0, 1, 0);
    const blobs = [
      [sunDir.clone().multiplyScalar(80), 6, new THREE.Color(6, 5, 4)],
      [new THREE.Vector3(-60, 10, 50), 24, new THREE.Color(1.2, 0.3, 1.0)],
      [new THREE.Vector3(50, -15, 45), 20, new THREE.Color(0.2, 1.0, 1.2)],
      [new THREE.Vector3(20, 40, -60), 18, new THREE.Color(1.1, 0.5, 0.2)],
    ];
    for (const [p, r, color] of blobs) {
      const m = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color }));
      m.position.copy(p);
      s.add(m);
    }
    const rt = pmrem.fromScene(s, 0.035);
    pmrem.dispose();
    s.traverse((o) => { if (o.isMesh) { o.geometry.dispose(); o.material.dispose(); } });
    return rt.texture;
  } catch (e) {
    console.warn('[world] env map unavailable', e);
    return null;
  }
}

// ---------------------------------------------------------------------------
// Holographic panel shader (additive, animated; all panels merged into one mesh
// with per-vertex colour + phase attributes so they differ without extra draws).
// ---------------------------------------------------------------------------
const HOLO_VERT = /* glsl */`
  attribute vec3 hcolor;
  attribute float phase;
  varying vec2 vUv; varying vec3 vColor; varying float vPhase;
  void main() {
    vUv = uv; vColor = hcolor; vPhase = phase;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }`;
const HOLO_FRAG = /* glsl */`
  precision highp float;
  uniform float time;
  varying vec2 vUv; varying vec3 vColor; varying float vPhase;
  float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  void main() {
    vec2 uv = vUv;
    float t = time * 0.9 + vPhase;
    vec2 b = min(uv, 1.0 - uv);
    float frame = 1.0 - smoothstep(0.012, 0.03, min(b.x, b.y));
    vec2 g = abs(fract(uv * vec2(10.0, 6.0)) - 0.5);
    float gm = max(g.x, g.y);
    float grid = 1.0 - smoothstep(0.44, 0.48, gm);
    vec2 cell = floor(vec2(uv.x * 10.0, uv.y * 6.0 - t * 1.2));
    float blk = step(0.62, hash(cell + vec2(0.0, floor(t * 2.0) * 0.13)));
    blk *= 1.0 - smoothstep(0.30, 0.36, gm);
    float sw = fract(t * 0.35);
    float sweep = smoothstep(0.08, 0.0, abs(uv.y - sw)) * 0.9;
    float scan = 0.85 + 0.15 * sin(uv.y * 120.0 + t * 8.0);
    float fl = 0.9 + 0.1 * hash(vec2(floor(t * 24.0), 1.0));
    float a = (0.10 + grid * 0.25 + blk * 0.55 + frame * 1.0 + sweep) * scan * fl;
    a *= smoothstep(0.0, 0.02, b.x) * smoothstep(0.0, 0.02, b.y);
    gl_FragColor = vec4(vColor * a * 1.8, 1.0);
  }`;

// ===========================================================================
export function createWorld(ctx) {
  const { scene, PALETTE } = ctx;
  const rand = ctx.rand;
  const R = (a, b) => a + (b - a) * rand();
  const RI = (a, b) => a + Math.floor(rand() * (b - a + 1));

  const group = new THREE.Group();
  group.name = 'HalcyonStation';
  scene.add(group);

  const colliders = [];
  const jumpPads = [];
  const pickupSpots = [];
  const turretSpots = [];
  const enemySpawns = [];
  const spinners = [];      // { obj, speed } — rotated in update()
  const bobbers = [];       // { obj, baseY, amp, rate, phase }

  // ---------------- materials ----------------
  const panelTex = makePanelTexture(ctx.renderer, rand);
  const envMap = makeEnvMap(ctx);
  // Dark metal (#1b2030 comes from the panel map). Metalness a touch under the
  // spec's .85 so the panel pattern still reads without a real environment.
  const metalMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, map: panelTex, metalness: 0.78, roughness: 0.5, envMap, envMapIntensity: 0.5,
  });
  const hullMat = new THREE.MeshStandardMaterial({
    color: 0xd0dcf0, map: panelTex, metalness: 0.65, roughness: 0.55, envMap, envMapIntensity: 0.45,
  });
  const rockMat = new THREE.MeshStandardMaterial({
    color: 0x2b2634, metalness: 0.1, roughness: 0.95, flatShading: true, envMap, envMapIntensity: 0.25,
  });
  const trims = {};
  for (const name of ['cyan', 'magenta', 'orange', 'violet', 'lime', 'gold']) {
    const hex = PALETTE[name];
    trims[name] = new THREE.MeshStandardMaterial({
      color: hex, emissive: hex, emissiveIntensity: 2.5, metalness: 0.3, roughness: 0.45,
    });
  }
  const padMat = new THREE.MeshStandardMaterial({
    color: 0x06313b, emissive: PALETTE.cyan, emissiveIntensity: 2.5, metalness: 0.2, roughness: 0.3,
  });
  const beaconMat = new THREE.MeshStandardMaterial({
    color: 0xffffff, emissive: 0x9ff8ff, emissiveIntensity: 4, roughness: 0.3, metalness: 0,
  });
  // Crystals. NOTE: transmission is deliberately 0 — any transmission > 0 makes
  // three render a full extra "transmission pass" of all opaque objects (incl.
  // the expensive sky shader) every frame. Clearcoat + emissive gives the look.
  const crystalMat = (hex, tint) => new THREE.MeshPhysicalMaterial({
    color: tint, emissive: hex, emissiveIntensity: 1.6, roughness: 0.15, metalness: 0,
    transmission: 0, clearcoat: 1, clearcoatRoughness: 0.08, envMap, envMapIntensity: 1.2, flatShading: true,
  });
  const shardMats = { violet: crystalMat(PALETTE.violet, 0x3a2a80), cyan: crystalMat(PALETTE.cyan, 0x1a5a70) };
  const holoMat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 } },
    vertexShader: HOLO_VERT, fragmentShader: HOLO_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide,
  });

  // ---------------- geometry batches (merged at finalize) ----------------
  const batches = new Map();
  const defBatch = (key, material, cast = false, receive = false) => batches.set(key, { material, geoms: [], cast, receive });
  defBatch('metal', metalMat, true, true);
  defBatch('hull', hullMat, true, true);
  defBatch('rock', rockMat, true, true);          // non-indexed batch (polyhedra only)
  for (const k of Object.keys(trims)) defBatch('trim_' + k, trims[k]);
  defBatch('pad', padMat);
  const push = (key, geo) => { const b = batches.get(key); if (b) b.geoms.push(geo); else geo.dispose(); };

  const shardMatrices = { violet: [], cyan: [] };  // crystal shards (instanced)
  const holoGeoms = [];

  // ---------------- low-level helpers ----------------
  function addCollider(x0, y0, z0, x1, y1, z1) {
    colliders.push(new THREE.Box3(new THREE.Vector3(x0, y0, z0), new THREE.Vector3(x1, y1, z1)));
  }

  // BoxGeometry with UVs scaled so the panel texture tiles every TILE metres.
  function boxGeo(w, h, d) {
    const g = new THREE.BoxGeometry(w, h, d);
    const uv = g.attributes.uv;
    const dims = [[d, h], [d, h], [w, d], [w, d], [w, h], [w, h]];   // px,nx,py,ny,pz,nz
    for (let f = 0; f < 6; f++) {
      const su = dims[f][0] / TILE, sv = dims[f][1] / TILE;
      for (let k = 0; k < 4; k++) { const i = f * 4 + k; uv.setXY(i, uv.getX(i) * su, uv.getY(i) * sv); }
    }
    return g;
  }

  // CylinderGeometry with torso/cap UVs scaled to the TILE size.
  function cylGeo(rTop, rBot, h, seg = 32) {
    const g = new THREE.CylinderGeometry(rTop, rBot, h, seg, 1);
    const uv = g.attributes.uv;
    const torso = (seg + 1) * 2;
    const rMax = Math.max(rTop, rBot);
    for (let i = 0; i < uv.count; i++) {
      if (i < torso) uv.setXY(i, uv.getX(i) * (2 * Math.PI * rMax / TILE), uv.getY(i) * (h / TILE));
      else uv.setXY(i, uv.getX(i) * (2 * rMax / TILE), uv.getY(i) * (2 * rMax / TILE));
    }
    return g;
  }

  // Axis-aligned box (centre x,y,z). Collides by default.
  function addBox(x, y, z, w, h, d, key, { collide = true } = {}) {
    const g = boxGeo(w, h, d);
    g.translate(x, y, z);
    push(key, g);
    if (collide) addCollider(x - w / 2, y - h / 2, z - d / 2, x + w / 2, y + h / 2, z + d / 2);
  }

  // Disc collider: K axis-aligned rectangles inscribed in the circle (corners on
  // the circle, slightly scaled so the stair-step edge straddles the rim).
  // Approximation error ≈ ±4 % of r (±1 m on the hub, ±0.3 m on small pads).
  function addDiscColliders(cx, y0, y1, cz, r, K) {
    const dth = (Math.PI / 2) / K;
    const ta = Math.PI / 4 - dth / 2, tb = Math.PI / 4 + dth / 2;
    const under = 1 - Math.sqrt(Math.cos(tb) ** 2 + Math.sin(ta) ** 2);
    const s = 1 + under * 0.5;
    for (let k = 0; k < K; k++) {
      const th = (k + 0.5) * dth;
      const hx = r * s * Math.cos(th), hz = r * s * Math.sin(th);
      addCollider(cx - hx, y0, cz - hz, cx + hx, y1, cz + hz);
    }
  }

  // Vertical cylinder (centre x,y,z). Collider: disc approximation when K > 0, else one inset AABB.
  function addCyl(x, y, z, rTop, rBot, h, key, { collide = true, K = 0, seg = 32 } = {}) {
    const g = cylGeo(rTop, rBot, h, seg);
    g.translate(x, y, z);
    push(key, g);
    if (!collide) return;
    const r = Math.max(rTop, rBot);
    if (K > 0) addDiscColliders(x, y - h / 2, y + h / 2, z, r, K);
    else addCollider(x - r * 0.85, y - h / 2, z - r * 0.85, x + r * 0.85, y + h / 2, z + r * 0.85);
  }

  // Flat (horizontal) torus ring — decor, no collider.
  function addFlatRing(cx, y, cz, r, tube, key, seg = 64) {
    const g = new THREE.TorusGeometry(r, tube, 6, seg);
    g.rotateX(Math.PI / 2);
    g.translate(cx, y, cz);
    push(key, g);
  }

  // Thin rotated strip between two floor points — decor (conduits), no collider.
  function addStrip(x0, z0, x1, z1, y, w, h, key) {
    const dx = x1 - x0, dz = z1 - z0, len = Math.hypot(dx, dz);
    if (len < 0.01) return;
    const g = new THREE.BoxGeometry(w, h, len);
    g.rotateY(Math.atan2(dx, dz));
    g.translate((x0 + x1) / 2, y, (z0 + z1) / 2);
    push(key, g);
  }

  // Straight flight of stairs: stacked slabs (each slab runs from its riser to the
  // end of the flight, so the wedge is solid underneath). axis 'x'|'z', dir ±1.
  function addStairs(sx, sz, y0, axis, dir, length, y1, width, trimKey) {
    const rise = y1 - y0;
    const n = Math.max(1, Math.ceil(Math.abs(rise) / RISER));
    const riser = rise / n, tread = length / n;
    const ax = axis === 'x';
    for (let i = 0; i < n; i++) {
      const top = y0 + (i + 1) * riser;
      const from = i * tread, len = length - from, mid = from + len / 2;
      if (ax) addBox(sx + dir * mid, top - riser / 2, sz, len, riser, width, 'metal');
      else addBox(sx, top - riser / 2, sz + dir * mid, width, riser, len, 'metal');
      // nosing light strip on every 2nd step
      if (i % 2 === 0) {
        const f = from + 0.08;
        if (ax) addBox(sx + dir * f, top + 0.02, sz, 0.12, 0.05, width - 0.3, trimKey, { collide: false });
        else addBox(sx, top + 0.02, sz + dir * f, width - 0.3, 0.05, 0.12, trimKey, { collide: false });
      }
    }
    // support pylon under the middle of the flight (decor)
    const mx = ax ? sx + dir * length * 0.5 : sx, mz = ax ? sz : sz + dir * length * 0.5;
    addBox(mx, y0 - 3, mz, 0.8, 6, 0.8, 'hull', { collide: false });
    addArch(sx + (ax ? dir * 1.2 : 0), y0, sz + (ax ? 0 : dir * 1.2), width * 0.8, ax, 'trim_magenta');
  }

  // Half-torus arch standing across a path (decor).
  function addArch(x, y, z, radius, alongX, key) {
    const g = new THREE.TorusGeometry(radius, 0.2, 8, 28, Math.PI);
    if (alongX) g.rotateY(Math.PI / 2);
    g.translate(x, y, z);
    push(key, g);
  }

  // Flat bridge between two points sharing x or z (axis-aligned).
  function addBridge(ax, az, bx, bz, y, width, trimKey) {
    const alongX = Math.abs(bx - ax) > Math.abs(bz - az);
    const len = alongX ? Math.abs(bx - ax) : Math.abs(bz - az);
    const cx = (ax + bx) / 2, cz = (az + bz) / 2;
    const w2 = width / 2 - 0.1;
    if (alongX) {
      addBox(cx, y - 0.3, cz, len, 0.6, width, 'metal');
      addBox(cx, y + 0.04, cz - w2, len, 0.08, 0.16, trimKey, { collide: false });
      addBox(cx, y + 0.04, cz + w2, len, 0.08, 0.16, trimKey, { collide: false });
      for (let x = Math.min(ax, bx) + 4; x < Math.max(ax, bx) - 2; x += 8) addBox(x, y - 1.2, cz, 0.6, 1.4, width * 0.6, 'hull', { collide: false });
    } else {
      addBox(cx, y - 0.3, cz, width, 0.6, len, 'metal');
      addBox(cx - w2, y + 0.04, cz, 0.16, 0.08, len, trimKey, { collide: false });
      addBox(cx + w2, y + 0.04, cz, 0.16, 0.08, len, trimKey, { collide: false });
      for (let z = Math.min(az, bz) + 4; z < Math.max(az, bz) - 2; z += 8) addBox(cx, y - 1.2, z, width * 0.6, 1.4, 0.6, 'hull', { collide: false });
    }
  }

  // Round platform: tapered disc + glowing rim + pedestal with thruster glow.
  function addDisc(cx, top, cz, r, { thick = 2.2, rim = 'trim_cyan', inner = 'trim_magenta', pedestal = true, K = 0, seg = 48 } = {}) {
    const g = cylGeo(r, r * 0.94, thick, seg);
    g.translate(cx, top - thick / 2, cz);
    push('metal', g);
    addDiscColliders(cx, top - thick, top, cz, r, K || Math.max(6, Math.min(16, Math.round(r / 1.5))));
    addFlatRing(cx, top + 0.06, cz, r - 0.05, 0.22, rim, seg);
    addFlatRing(cx, top + 0.04, cz, r * 0.55, 0.1, inner, seg);
    addFlatRing(cx, top - thick * 0.5, cz, r * 0.985, 0.12, inner, seg);
    if (pedestal) {
      const pr = r * 0.42, ph = 5;
      addCyl(cx, top - thick - ph / 2, cz, pr, pr * 0.8, ph, 'hull', { seg: 24 });
      const tg = cylGeo(pr * 0.6, pr * 0.6, 0.4, 20);
      tg.translate(cx, top - thick - ph - 0.2, cz);
      push('trim_orange', tg);
    }
    return { x: cx, y: top, z: cz, r };
  }

  // Square platform with edge light strips.
  function addSquare(cx, top, cz, half, { thick = 2.2, trim = 'trim_cyan' } = {}) {
    addBox(cx, top - thick / 2, cz, half * 2, thick, half * 2, 'metal');
    const e = half - 0.1;
    addBox(cx, top + 0.04, cz - e, half * 2, 0.08, 0.16, trim, { collide: false });
    addBox(cx, top + 0.04, cz + e, half * 2, 0.08, 0.16, trim, { collide: false });
    addBox(cx - e, top + 0.04, cz, 0.16, 0.08, half * 2, trim, { collide: false });
    addBox(cx + e, top + 0.04, cz, 0.16, 0.08, half * 2, trim, { collide: false });
    const pr = half * 0.5, ph = 5;
    addCyl(cx, top - thick - ph / 2, cz, pr, pr * 0.8, ph, 'hull', { seg: 24 });
    addBox(cx, top - thick - ph - 0.2, cz, pr, 0.4, pr, 'trim_orange', { collide: false });
    return { x: cx, y: top, z: cz, r: half };
  }

  // Jump pad: solid base + pulsing glow disc; entry position = top surface.
  function addJumpPad(x, top, z) {
    addCyl(x, top + 0.15, z, 1.8, 1.9, 0.3, 'hull', { seg: 28 });
    const g = cylGeo(1.5, 1.5, 0.12, 28);
    g.translate(x, top + 0.36, z);
    push('pad', g);
    const padTop = top + 0.42;
    addCollider(x - 1.4, top + 0.3, z - 1.4, x + 1.4, padTop, z + 1.4);   // the glow disc is what you stand on
    const pivot = new THREE.Group();
    pivot.position.set(x, padTop + 0.7, z);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(1.9, 0.07, 6, 40), trims.cyan);
    ring.rotation.x = Math.PI / 2 + 0.22;
    pivot.add(ring);
    group.add(pivot);
    spinners.push({ obj: pivot, speed: 1.6 });
    bobbers.push({ obj: pivot, baseY: padTop + 0.7, amp: 0.15, rate: 2.5, phase: rand() * 6.28 });
    jumpPads.push({ position: new THREE.Vector3(x, padTop, z), radius: 1.8, impulse: PAD_IMPULSE });
  }

  function addMast(x, yBase, z, h, tipKey) {
    addBox(x, yBase + h / 2, z, 0.35, h, 0.35, 'hull');
    addBox(x, yBase + h * 0.7, z, 2.4, 0.12, 0.12, 'hull', { collide: false });
    addBox(x, yBase + h * 0.85, z, 0.12, 0.12, 1.6, 'hull', { collide: false });
    const tip = new THREE.SphereGeometry(0.32, 10, 8);
    tip.translate(x, yBase + h + 0.2, z);
    push(tipKey, tip);
  }

  // Holographic panel facing (dx, dz). Decor, no collider.
  function addHolo(x, y, z, w, h, dx, dz, hex, phase) {
    const g = new THREE.PlaneGeometry(w, h);
    const n = g.attributes.position.count;
    const cArr = new Float32Array(n * 3), pArr = new Float32Array(n);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { cArr[i * 3] = c.r; cArr[i * 3 + 1] = c.g; cArr[i * 3 + 2] = c.b; pArr[i] = phase; }
    g.setAttribute('hcolor', new THREE.BufferAttribute(cArr, 3));
    g.setAttribute('phase', new THREE.BufferAttribute(pArr, 1));
    g.rotateY(Math.atan2(dx, dz));
    g.translate(x, y, z);
    holoGeoms.push(g);
  }

  // Crystal asteroid: jittered dodecahedron rock + instanced octahedron shards.
  function addAsteroid(x, y, z, r) {
    const seed = RI(1, 1e9);
    const g = new THREE.DodecahedronGeometry(r, 1);   // non-indexed → 'rock' batch only
    const pos = g.attributes.position;
    for (let i = 0; i < pos.count; i++) {
      const px = pos.getX(i), py = pos.getY(i), pz = pos.getZ(i);
      const h = hash3(Math.round(px * 100), Math.round(py * 100), Math.round(pz * 100), seed);
      const sc = 0.78 + 0.42 * h;
      pos.setXYZ(i, px * sc, py * sc, pz * sc);
    }
    g.computeVertexNormals();
    _m.makeRotationFromEuler(new THREE.Euler(R(0, 6.28), R(0, 6.28), R(0, 6.28)));
    g.applyMatrix4(_m);
    g.translate(x, y, z);
    g.computeBoundingBox();
    const bb = g.boundingBox;
    _p.addVectors(bb.min, bb.max).multiplyScalar(0.5);
    _s.subVectors(bb.max, bb.min).multiplyScalar(0.8);
    colliders.push(new THREE.Box3().setFromCenterAndSize(_p, _s));
    push('rock', g);
    // shards
    const n = RI(3, 7);
    for (let i = 0; i < n; i++) {
      const u = R(-1, 1), ph = R(0, 6.28), sr = Math.sqrt(1 - u * u);
      _d.set(sr * Math.cos(ph), u, sr * Math.sin(ph));
      _p.set(x, y, z).addScaledVector(_d, r * 0.78);
      _q.setFromUnitVectors(UP, _d);
      _q2.setFromAxisAngle(UP, R(0, 6.28));
      _q.multiply(_q2);
      const s = R(0.35, 0.9) * (r / 4);
      _m.compose(_p, _q, _s.set(s, s * R(2.0, 3.8), s));
      shardMatrices[rand() < 0.6 ? 'violet' : 'cyan'].push(_m.clone());
    }
  }

  // Large slowly-rotating decor ring (tilted torus + pods) around the spire.
  function addBigRing({ r, y, tilt }, tube, key, speed, pods) {
    const pivot = new THREE.Group();
    pivot.position.set(0, y, 0);
    const ring = new THREE.Mesh(new THREE.TorusGeometry(r, tube, 10, 160), trims[key]);
    ring.rotation.x = Math.PI / 2 + tilt;
    ring.castShadow = true;
    pivot.add(ring);
    const geoms = [];
    for (let i = 0; i < pods; i++) {
      const a = (i / pods) * Math.PI * 2;
      const g = boxGeo(2.4, 1.6, 3.2);
      g.rotateZ(a + Math.PI / 2);
      g.translate(Math.cos(a) * r, Math.sin(a) * r, 0);
      geoms.push(g);
    }
    const podMesh = new THREE.Mesh(mergeGeometries(geoms, false), hullMat);
    geoms.forEach((g) => g.dispose());
    podMesh.rotation.x = ring.rotation.x;
    podMesh.castShadow = true;
    pivot.add(podMesh);
    group.add(pivot);
    spinners.push({ obj: pivot, speed });
  }

  // ======================= BUILD THE STATION =======================
  const reserved = [];   // hub floor points crates must avoid
  const reserve = (x, z, rr) => reserved.push({ x, z, r: rr });

  // ---- Central hub: disc r26 at y=0 ----
  addDisc(0, 0, 0, 26, { thick: 3, pedestal: false, K: 16, seg: 72 });
  addFlatRing(0, 0.04, 0, 10, 0.1, 'trim_magenta', 72);
  addFlatRing(0, 0.04, 0, 17.5, 0.1, 'trim_cyan', 72);
  for (let k = 0; k < 8; k++) {   // radial conduits between the stair lanes
    const a = k * Math.PI / 4 + Math.PI / 8;
    addStrip(Math.cos(a) * 9, Math.sin(a) * 9, Math.cos(a) * 24.5, Math.sin(a) * 24.5, 0.04, 0.16, 0.06, k % 2 ? 'trim_cyan' : 'trim_magenta');
  }
  // underside: stacked hull cylinders + keel
  addCyl(0, -6, 0, 20, 18.5, 6, 'hull', { seg: 48 });
  addCyl(0, -13, 0, 13, 10.5, 8, 'hull', { seg: 36 });
  addBox(0, -26, 0, 6, 18, 6, 'hull');
  addFlatRing(0, -3.3, 0, 20.6, 0.25, 'trim_orange', 72);
  addCyl(0, -35.2, 0, 2.6, 2.6, 0.4, 'trim_orange', { collide: false, seg: 20 });
  // pillars with light caps
  for (let k = 0; k < 6; k++) {
    const a = Math.PI / 6 + k * Math.PI / 3;
    const x = Math.cos(a) * 21, z = Math.sin(a) * 21;
    addBox(x, 2.75, z, 1.5, 5.5, 1.5, 'hull');
    addBox(x, 5.65, z, 1.9, 0.2, 1.9, k % 2 ? 'trim_cyan' : 'trim_orange', { collide: false });
    reserve(x, z, 2.2);
  }

  // ---- Central spire (~70 m) ----
  addBox(0, 0.225, 0, 16, 0.45, 16, 'hull');      // ziggurat base steps
  addBox(0, 0.675, 0, 13, 0.45, 13, 'hull');
  addBox(0, 1.125, 0, 10.5, 0.45, 10.5, 'hull');
  reserve(0, 0, 10);
  const sections = [[4.5, 1.35, 13], [3.75, 13, 30], [3.0, 30, 48], [2.3, 48, 64], [1.5, 64, 71]];
  sections.forEach(([hw, y0, y1], i) => {
    addBox(0, (y0 + y1) / 2, 0, hw * 2, y1 - y0, hw * 2, 'metal');
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      addBox(sx * (hw + 0.06), (y0 + y1) / 2, sz * (hw + 0.06), 0.18, (y1 - y0) - 0.8, 0.18, i % 2 ? 'trim_magenta' : 'trim_cyan', { collide: false });
    }
    addFlatRing(0, y1 + 0.02, 0, hw * 1.4, 0.16, 'trim_orange', 40);
  });
  function addCatwalk(y, inner) {
    const outer = inner + 4, t = 0.5, mid = (inner + outer) / 2, wdt = outer - inner;
    addBox(0, y - t / 2, -mid, outer * 2, t, wdt, 'metal');
    addBox(0, y - t / 2, mid, outer * 2, t, wdt, 'metal');
    addBox(-mid, y - t / 2, 0, wdt, t, inner * 2, 'metal');
    addBox(mid, y - t / 2, 0, wdt, t, inner * 2, 'metal');
    const e = outer - 0.1;
    addBox(0, y + 0.04, -e, outer * 2, 0.08, 0.14, 'trim_cyan', { collide: false });
    addBox(0, y + 0.04, e, outer * 2, 0.08, 0.14, 'trim_cyan', { collide: false });
    addBox(-e, y + 0.04, 0, 0.14, 0.08, outer * 2, 'trim_cyan', { collide: false });
    addBox(e, y + 0.04, 0, 0.14, 0.08, outer * 2, 'trim_cyan', { collide: false });
    addFlatRing(0, y + 0.55, 0, outer * 1.12, 0.06, 'trim_violet', 48);   // floating light halo
    for (let k = 0; k < 4; k++) {   // diagonal braces under the walkway (decor)
      const a = k * Math.PI / 2 + Math.PI / 4;
      addBox(Math.cos(a) * mid * 0.9, y - 1.6, Math.sin(a) * mid * 0.9, 0.5, 2.6, 0.5, 'hull', { collide: false });
    }
  }
  addCatwalk(20, 3.75);
  addCatwalk(40, 3.0);
  addCatwalk(60, 2.3);
  // beacon on top
  const beacon = new THREE.Mesh(new THREE.SphereGeometry(1.6, 24, 16), beaconMat);
  beacon.position.set(0, 72.8, 0);
  group.add(beacon);
  addCollider(-1.4, 71.4, -1.4, 1.4, 74.2, 1.4);
  const beaconLight = new THREE.PointLight(0x9ff8ff, 350, 60, 2);
  beaconLight.position.set(0, 72.8, 0);
  group.add(beaconLight);
  addFlatRing(0, 71.2, 0, 3.2, 0.12, 'trim_cyan', 40);
  {
    const haloPivot = new THREE.Group();
    haloPivot.position.set(0, 72.8, 0);
    const halo = new THREE.Mesh(new THREE.TorusGeometry(3.4, 0.1, 6, 48), trims.magenta);
    halo.rotation.x = Math.PI / 2 + 0.6;
    haloPivot.add(halo);
    group.add(haloPivot);
    spinners.push({ obj: haloPivot, speed: 0.9 });
  }
  for (let k = 0; k < 4; k++) {   // fins
    const a = k * Math.PI / 2;
    addBox(Math.cos(a) * 1.2, 66, Math.sin(a) * 1.2, k % 2 ? 0.1 : 1.6, 4, k % 2 ? 1.6 : 0.1, 'trim_orange', { collide: false });
  }

  // ---- Stairs from the hub to the first ring ----
  addStairs(26, 0, 0, 'x', 1, 15, 6, 4, 'trim_cyan');        // → P1 East Dock
  addStairs(-26, 0, 0, 'x', -1, 20, 8, 4, 'trim_magenta');   // → P5 West Dock
  addStairs(0, -26, 0, 'z', -1, 24, 12, 4, 'trim_orange');   // → P3 North Deck
  addStairs(0, 26, 0, 'z', 1, 21, 9, 4, 'trim_lime');        // → P6 South Deck

  // ---- Satellite platforms (distances 50–80 m, heights 6–46 m) ----
  const P1 = addDisc(50, 6, 0, 9, { rim: 'trim_cyan', inner: 'trim_orange' });
  const P5 = addDisc(-54, 8, 0, 8, { rim: 'trim_magenta', inner: 'trim_cyan' });
  const P3 = addSquare(0, 12, -58, 8, { trim: 'trim_orange' });
  const P6 = addDisc(0, 9, 56, 9, { rim: 'trim_lime', inner: 'trim_cyan' });
  const P2 = addDisc(48, 12, -58, 6, { rim: 'trim_cyan', inner: 'trim_violet' });
  const P4 = addDisc(-44, 22, -58, 7, { rim: 'trim_violet', inner: 'trim_magenta' });
  const P7 = addDisc(56, 24, 56, 7, { rim: 'trim_orange', inner: 'trim_cyan' });
  const P8 = addDisc(-62, 34, 50, 6, { rim: 'trim_magenta', inner: 'trim_gold' });
  const P9 = addDisc(70, 46, -30, 5, { rim: 'trim_gold', inner: 'trim_cyan' });
  const platforms = [P1, P2, P3, P4, P5, P6, P7, P8, P9];

  // ---- Bridges / stairs between satellites ----
  addBridge(8, -58, 42, -58, 12, 4, 'trim_cyan');            // P3 ↔ P2
  addStairs(-8, -58, 12, 'x', -1, 29, 22, 4, 'trim_violet'); // P3 → P4
  addStairs(9, 56, 9, 'x', 1, 40, 24, 4, 'trim_orange');     // P6 → P7

  // ---- Platform furniture: crates, consoles, masts ----
  addBox(46, 6.9, -5, 2.2, 1.8, 2.2, 'hull');
  addBox(-50, 9, 4, 2.4, 2.0, 1.6, 'hull');
  addBox(-5, 12.95, -54, 3, 1.9, 1.4, 'hull');
  addBox(5, 9.8, 52, 1.8, 1.6, 1.8, 'hull');
  addBox(-59, 34.8, 47, 1.6, 1.6, 1.6, 'hull');
  addMast(46, 12, -61, 10, 'trim_orange');
  addMast(-47, 22, -61, 12, 'trim_magenta');
  addMast(-65, 34, 48, 9, 'trim_gold');
  addMast(72, 46, -33, 8, 'trim_cyan');
  addMast(17, 0, -17, 14, 'trim_magenta');
  addMast(-17, 0, 17, 14, 'trim_orange');
  reserve(17, -17, 1.5); reserve(-17, 17, 1.5);

  // ---- Jump pads (entries carry the TOP surface position) ----
  addJumpPad(-14, 0, 14); addJumpPad(14, 0, -14);
  reserve(-14, 14, 3.2); reserve(14, -14, 3.2);
  addJumpPad(50, 6, 5);
  addJumpPad(-54, 8, -4);
  addJumpPad(2, 9, 50);   // clear of the P6 Plasma buy station at (-4, 52) and the landing spot at (2, 58)
  addJumpPad(-3, 12, -63);
  addJumpPad(56, 24, 60);

  // ---- Buy stations (V2): glowing wall panels with CanvasTexture labels ----
  // Decor only — NO colliders, NO lights. weapons.js drives the label text via
  // setLabel(title, sub); the accent colour matches the weapon each panel sells.
  const buyStations = [];
  const stationPulse = [];   // { mat, phase } — frame emissive pulsed in update()
  const stationGlassMat = new THREE.MeshStandardMaterial({
    color: 0x05070c, metalness: 0.9, roughness: 0.18, envMap, envMapIntensity: 0.9,
  });
  const LABEL_FONT = '"Avenir Next", "Helvetica Neue", Arial, sans-serif';

  // 256x160 label canvas drawn in the HUD's sci-fi style (uppercase, letter-spaced).
  function makeStationLabel(accentCss) {
    const W = 256, H = 160;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const g = c.getContext('2d');
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = Math.min(8, ctx.renderer?.capabilities?.getMaxAnisotropy?.() ?? 1);
    let lastTitle = null, lastSub = null;

    function lineW(text, size, weight) {
      g.font = `${weight} ${size}px ${LABEL_FONT}`;
      const sp = size * 0.16;
      let w = -sp;
      for (const ch of text) w += g.measureText(ch).width + sp;
      return Math.max(w, 1);
    }
    // Letter-spaced centred line, auto-sized toward ~220 px wide (≥ half the panel).
    function drawLine(text, cy, baseSize, fill, weight) {
      if (!text) return;
      let size = baseSize;
      let w = lineW(text, size, weight);
      size = Math.max(11, Math.min(40, size * Math.min(220 / w, 1.3)));
      w = lineW(text, size, weight);
      while (w > 232 && size > 10) { size -= 1; w = lineW(text, size, weight); }
      const sp = size * 0.16;
      g.fillStyle = fill;
      g.textBaseline = 'middle';
      let x = (W - w) / 2;
      for (const ch of text) { g.fillText(ch, x, cy); x += g.measureText(ch).width + sp; }
    }

    function setLabel(title, sub) {
      const t = String(title ?? '').toUpperCase();
      const s = String(sub ?? '').toUpperCase();
      if (t === lastTitle && s === lastSub) return;   // memoized — skip redraw when unchanged
      lastTitle = t; lastSub = s;
      g.clearRect(0, 0, W, H);
      g.fillStyle = 'rgba(5,10,20,0.92)';
      g.fillRect(0, 0, W, H);
      g.fillStyle = accentCss;
      g.globalAlpha = 0.9;
      g.fillRect(16, 16, W - 32, 3);
      g.fillRect(16, H - 19, W - 32, 3);
      g.globalAlpha = 0.45;
      g.fillRect(W / 2 - 56, 91, 112, 2);   // divider between the two lines
      g.globalAlpha = 1;
      drawLine(t, 58, 27, accentCss, '700');
      drawLine(s, 120, 19, '#d8e6ff', '600');
      g.globalAlpha = 0.14;                 // faint scanlines
      g.fillStyle = '#000000';
      for (let yy = 0; yy < H; yy += 4) g.fillRect(0, yy, W, 1);
      g.globalAlpha = 1;
      tex.needsUpdate = true;
    }
    return { tex, setLabel };
  }

  // Wall panel ~1.5×1.1 m at (x,y,z) facing (nx, 0, nz). standY = platform-top
  // world y for the free-standing pedestal variant (adds a small stand + base
  // plate so the panel doesn't float). Rotated decor — no collider.
  // kind: 'weapon' (weaponIndex set) | 'shield' | 'fuel' (weaponIndex null).
  function addBuyStation(kind, weaponIndex, x, y, z, nx, nz, accentHex, standY = null) {
    const accentCss = '#' + accentHex.toString(16).padStart(6, '0');
    const st = new THREE.Group();
    st.name = 'buyStation_' + (kind === 'weapon' ? weaponIndex : kind);
    st.position.set(x, y, z);
    st.rotation.y = Math.atan2(nx, nz);
    const fw = 1.5, fh = 1.1, ft = 0.07;
    const back = new THREE.Mesh(boxGeo(fw, fh, 0.2), metalMat);   // backplate (into the wall behind)
    back.position.z = -0.11;
    st.add(back);
    const frameMat = new THREE.MeshStandardMaterial({
      color: accentHex, emissive: accentHex, emissiveIntensity: 2.2, metalness: 0.3, roughness: 0.4,
    });
    const bars = [
      new THREE.BoxGeometry(fw, ft, ft).translate(0, (fh - ft) / 2, 0),
      new THREE.BoxGeometry(fw, ft, ft).translate(0, -(fh - ft) / 2, 0),
      new THREE.BoxGeometry(ft, fh - 2 * ft, ft).translate((fw - ft) / 2, 0, 0),
      new THREE.BoxGeometry(ft, fh - 2 * ft, ft).translate(-(fw - ft) / 2, 0, 0),
    ];
    const frame = new THREE.Mesh(mergeGeometries(bars, false), frameMat);
    bars.forEach((b) => b.dispose());
    st.add(frame);
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(fw - 2 * ft, fh - 2 * ft), stationGlassMat);
    glass.position.z = 0.012;
    st.add(glass);
    const { tex, setLabel } = makeStationLabel(accentCss);
    const label = new THREE.Mesh(
      new THREE.PlaneGeometry(1.28, 0.8),   // matches the 256x160 canvas aspect
      new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, toneMapped: false }),
    );
    label.position.z = 0.03;
    label.renderOrder = 2;
    st.add(label);
    if (standY !== null) {   // pedestal stand down to the platform top
      const gap = (y - fh / 2) - standY;
      const stand = new THREE.Mesh(boxGeo(0.22, gap + 0.1, 0.22), metalMat);
      stand.position.set(0, -fh / 2 - gap / 2 + 0.05, -0.11);
      st.add(stand);
      const base = new THREE.Mesh(boxGeo(0.7, 0.08, 0.7), metalMat);
      base.position.set(0, standY - y + 0.04, -0.11);
      st.add(base);
    }
    group.add(st);
    stationPulse.push({ mat: frameMat, phase: (weaponIndex ?? (kind === 'fuel' ? 5 : 4)) * 2.1 });
    buyStations.push({ kind, weaponIndex, position: new THREE.Vector3(x, y, z), facing: new THREE.Vector3(nx, 0, nz), radius: 3.2, setLabel });
    setLabel(kind === 'shield' ? 'SHIELD STATION' : kind === 'fuel' ? 'FUEL STATION' : 'WEAPON STATION', 'ONLINE');   // placeholder; weapons.js sets the real text at startup
  }
  addBuyStation('weapon', 1, 0, 1.55, 20.15, 0, -1, PALETTE.orange);              // Scatter — hub pillar at (0,*,21)
  addBuyStation('weapon', 2, -4, 10.5, 52, 0.7071, 0.7071, PALETTE.magenta, 9);   // Plasma — P6 pedestal, faces platform centre
  addBuyStation('weapon', 3, 0, 21.55, 3.95, 0, 1, PALETTE.violet);               // Rail — spire wall at the y=20 catwalk
  addBuyStation('shield', null, 0, 1.55, -20.15, 0, 1, PALETTE.cyan);             // Aegis Shield — hub pillar at (0,*,-21)
  addBuyStation('fuel', null, -17.42, 1.55, 10.5, 1, 0, PALETTE.lime);            // Jet fuel (V5) — hub pillar at (-18.19,*,10.5), +x face

  // ---- Dropship landing spots: flat platform-top points, ~6 m clearance ----
  // (hub ring ×2, P1, P3, P6, P7 — nudged off exact centres where pads/crates sit)
  const landingSpots = [
    new THREE.Vector3(10, 0, 18), new THREE.Vector3(-10, 0, -18),   // hub ring ×2
    new THREE.Vector3(52, 6, -1),                                   // P1 East Dock
    new THREE.Vector3(2, 12, -56),                                  // P3 North Deck
    new THREE.Vector3(2, 9, 58),                                    // P6 South Deck
    new THREE.Vector3(54, 24, 54),                                  // P7
  ];
  reserve(10, 18, 4); reserve(-10, -18, 4);   // keep the hub crate scatter clear of the pads

  // ---- Walker jet-hop waypoints: hub, every satellite platform top, y≈20 catwalk ----
  const hopNodes = [
    new THREE.Vector3(0, 0, 12),       // hub floor (offset south, off the spire base)
    ...platforms.map((p) => new THREE.Vector3(p.x, p.y, p.z)),
    new THREE.Vector3(0, 20, 5.75),    // y≈20 catwalk (south walkway, by the rail station)
  ];

  // ---- Spawn / spot tables ----
  const playerSpawn = new THREE.Vector3(0, 0, 16);   // feet on the hub top
  // Spawn facing out over the hub toward the gas giant (sky.planetDirection ≈ (-0.75, 0.5, 0.43)) so the first
  // frame shows the planet, the nebula and the west platforms.  yaw convention: forward = (-sin, 0, -cos).
  const playerSpawnYaw = Math.atan2(0.75, -0.43);
  reserve(0, 16, 3);
  const hubPickups = [[14, 4], [-13, -5], [5, -16], [-6, 15]];
  for (const [x, z] of hubPickups) { pickupSpots.push(new THREE.Vector3(x, 1, z)); reserve(x, z, 2); }
  pickupSpots.push(
    new THREE.Vector3(48, 7, -3), new THREE.Vector3(48, 13, -55), new THREE.Vector3(0, 13, -55),
    new THREE.Vector3(-44, 23, -55), new THREE.Vector3(-52, 9, 3), new THREE.Vector3(3, 10, 60),
    new THREE.Vector3(54, 25, 54), new THREE.Vector3(-62, 35, 48), new THREE.Vector3(70, 47, -30),
    new THREE.Vector3(0, 21, -5.75), new THREE.Vector3(5, 41, 0), new THREE.Vector3(0, 61, 4.3),
    new THREE.Vector3(25, 13, -58),
  );
  turretSpots.push(
    new THREE.Vector3(54, 6, -4), new THREE.Vector3(-58, 8, 4), new THREE.Vector3(5, 12, -62),
    new THREE.Vector3(-5, 9, 60), new THREE.Vector3(50, 12, -61), new THREE.Vector3(-41, 22, -61),
    new THREE.Vector3(59, 24, 53), new THREE.Vector3(-62, 34, 53),
  );

  // ---- Hub cover crates (deterministic, avoiding lanes and reserved spots) ----
  {
    let placed = 0, tries = 0;
    while (placed < 10 && tries++ < 120) {
      const a = R(0, Math.PI * 2), d = R(10, 19);
      const x = Math.cos(a) * d, z = Math.sin(a) * d;
      const lane = Math.abs(Math.sin(2 * a)) < 0.45;   // near the 4 stair lanes (multiples of 90°)
      if (lane && d > 11) continue;
      let ok = true;
      for (const q of reserved) if (Math.hypot(q.x - x, q.z - z) < q.r + 1.8) { ok = false; break; }
      if (!ok) continue;
      const s = R(1.2, 2.2);
      addBox(x, s / 2, z, s, s, s, 'hull');
      addBox(x, s + 0.03, z, s * 0.7, 0.06, s * 0.7, rand() < 0.5 ? 'trim_cyan' : 'trim_orange', { collide: false });
      if (rand() < 0.5) addBox(x + s * 0.8, s * 0.3, z - s * 0.3, s * 0.7, s * 0.6, s * 0.7, 'hull');
      reserve(x, z, s);
      placed++;
    }
  }

  // ---- Holographic panels ----
  addHolo(4.66, 8, 0, 4.2, 2.4, 1, 0, PALETTE.cyan, 0);
  addHolo(-4.66, 8, 0, 4.2, 2.4, -1, 0, PALETTE.magenta, 1.3);
  addHolo(0, 8, 4.66, 4.2, 2.4, 0, 1, PALETTE.cyan, 2.1);
  addHolo(0, 8, -4.66, 4.2, 2.4, 0, -1, PALETTE.violet, 0.7);
  addHolo(3.16, 44, 0, 3, 1.8, 1, 0, PALETTE.orange, 4.0);
  addHolo(-3.16, 44, 0, 3, 1.8, -1, 0, PALETTE.cyan, 2.6);
  addHolo(0, 15.5, -66.5, 9, 4, 0, 1, PALETTE.cyan, 3.0);     // P3 billboard facing the hub
  addHolo(58.6, 8.6, 0, 5, 2.8, -1, 0, PALETTE.magenta, 0.4); // P1 edge
  addHolo(-62.6, 10.6, 0, 5, 2.8, 1, 0, PALETTE.cyan, 1.9);   // P5 edge
  addHolo(16.2, 3.6, 9.4, 3, 1.8, -0.866, -0.5, PALETTE.lime, 5.1);   // hub pillar faces
  addHolo(-16.2, 3.6, -9.4, 3, 1.8, 0.866, 0.5, PALETTE.orange, 1.1);

  // ---- Big rotating rings ----
  addBigRing(RING_A, 0.6, 'magenta', 0.05, 6);
  addBigRing(RING_B, 0.5, 'cyan', -0.035, 8);

  // ---- Crystal asteroids (placed last so they avoid every collider) ----
  {
    const N = 14, placed = [];
    const tmpBox = new THREE.Box3();
    for (let i = 0; i < N; i++) {
      for (let attempt = 0; attempt < 16; attempt++) {
        const a = (i / N) * Math.PI * 2 + R(-0.22, 0.22);
        const d = R(44, 100), y = R(12, 64), r = R(2.8, 6.5);
        if (Math.abs(d - 37) < r + 3.5 || Math.abs(d - 51) < r + 3.5) continue;   // clear of the ring orbits
        const x = Math.cos(a) * d, z = Math.sin(a) * d;
        let ok = true;
        for (const o of placed) if (Math.hypot(o.x - x, o.y - y, o.z - z) < o.r + r + 5) { ok = false; break; }
        if (!ok) continue;
        tmpBox.min.set(x - r - 3, y - r - 3, z - r - 3);
        tmpBox.max.set(x + r + 3, y + r + 3, z + r + 3);
        for (let c = 0; c < colliders.length; c++) if (colliders[c].intersectsBox(tmpBox)) { ok = false; break; }
        if (!ok) continue;
        addAsteroid(x, y, z, r);
        placed.push({ x, y, z, r });
        break;
      }
    }
  }

  // ---- Merge batches / build instanced meshes ----
  function finalize() {
    for (const [key, b] of batches) {
      if (b.geoms.length === 0) continue;
      let merged = null;
      try { merged = mergeGeometries(b.geoms, false); } catch (e) { merged = null; }
      if (!merged) {
        console.warn('[world] merge failed for batch', key, '— adding meshes individually');
        for (const g of b.geoms) { const m = new THREE.Mesh(g, b.material); m.castShadow = b.cast; m.receiveShadow = b.receive; group.add(m); }
        b.geoms.length = 0;
        continue;
      }
      for (const g of b.geoms) g.dispose();
      b.geoms.length = 0;
      merged.computeBoundingSphere();
      const mesh = new THREE.Mesh(merged, b.material);
      mesh.name = 'batch_' + key;
      mesh.castShadow = b.cast;
      mesh.receiveShadow = b.receive;
      group.add(mesh);
    }
    const shardGeo = new THREE.OctahedronGeometry(1, 0);
    shardGeo.scale(0.45, 1, 0.45);
    shardGeo.translate(0, 0.7, 0);
    for (const k of ['violet', 'cyan']) {
      const list = shardMatrices[k];
      if (!list.length) continue;
      const im = new THREE.InstancedMesh(shardGeo, shardMats[k], list.length);
      for (let i = 0; i < list.length; i++) im.setMatrixAt(i, list[i]);
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      im.name = 'shards_' + k;
      group.add(im);
      list.length = 0;
    }
    if (holoGeoms.length) {
      const hg = mergeGeometries(holoGeoms, false);
      holoGeoms.forEach((g) => g.dispose());
      holoGeoms.length = 0;
      if (hg) {
        hg.computeBoundingSphere();
        const hm = new THREE.Mesh(hg, holoMat);
        hm.renderOrder = 5;
        hm.name = 'holoPanels';
        group.add(hm);
      }
    }
  }
  finalize();

  // ---------------- collision queries ----------------
  function pointInSolid(p) {
    for (let i = 0; i < colliders.length; i++) if (colliders[i].containsPoint(p)) return true;
    return false;
  }

  function clearance(p) {   // distance from p to the nearest collider surface
    let m = Infinity;
    for (let i = 0; i < colliders.length; i++) { const d = colliders[i].distanceToPoint(p); if (d < m) m = d; }
    return m;
  }

  // Nearest collider hit along a ray. Returns a shared result object (no allocation); copy point/normal if you need them past the next call.
  function raycast(origin, dir, maxDist = 1000) {
    if (!origin || !dir || !(maxDist > 0)) return null;
    const l2 = dir.lengthSq();
    if (!(l2 > 1e-12)) return null;
    _ray.origin.copy(origin);
    _ray.direction.copy(dir);
    if (Math.abs(l2 - 1) > 1e-4) _ray.direction.normalize();
    _end.copy(origin).addScaledVector(_ray.direction, maxDist);
    _rayBox.min.set(Math.min(origin.x, _end.x), Math.min(origin.y, _end.y), Math.min(origin.z, _end.z));
    _rayBox.max.set(Math.max(origin.x, _end.x), Math.max(origin.y, _end.y), Math.max(origin.z, _end.z));
    let best = Infinity, bestBox = null;
    for (let i = 0; i < colliders.length; i++) {
      const b = colliders[i];
      if (!b.intersectsBox(_rayBox)) continue;
      if (_ray.intersectBox(b, _hit) === null) continue;
      const d = _hit.distanceTo(origin);
      if (d < best && d <= maxDist) { best = d; bestBox = b; _best.copy(_hit); }
    }
    if (!bestBox) return null;
    // Normal = the face the hit point lies on (nearest face, no epsilon needed).
    const normal = _res.normal;
    const mn = bestBox.min, mx = bestBox.max;
    let m = Math.abs(_best.x - mn.x); normal.set(-1, 0, 0);
    let t = Math.abs(_best.x - mx.x); if (t < m) { m = t; normal.set(1, 0, 0); }
    t = Math.abs(_best.y - mn.y); if (t < m) { m = t; normal.set(0, -1, 0); }
    t = Math.abs(_best.y - mx.y); if (t < m) { m = t; normal.set(0, 1, 0); }
    t = Math.abs(_best.z - mn.z); if (t < m) { m = t; normal.set(0, 0, -1); }
    t = Math.abs(_best.z - mx.z); if (t < m) { m = t; normal.set(0, 0, 1); }
    if (best < 1e-6) normal.copy(_ray.direction).negate();   // started on/inside a face
    _res.point.copy(_best);
    _res.distance = best;
    return _res;
  }

  // Sum of push-out vectors from every collider within `radius` of p. Because
  // discs are built from overlapping strips, the summed length is capped at the
  // largest single contribution (direction still blends, magnitude doesn't stack).
  function pushOut(p, radius, out = new THREE.Vector3()) {
    out.set(0, 0, 0);
    if (!p || !(radius > 0)) return out;
    let maxMag = 0;
    for (let i = 0; i < colliders.length; i++) {
      const b = colliders[i];
      const mn = b.min, mx = b.max;
      if (p.x < mn.x - radius || p.x > mx.x + radius || p.y < mn.y - radius || p.y > mx.y + radius ||
          p.z < mn.z - radius || p.z > mx.z + radius) continue;
      b.clampPoint(p, _closest);
      _delta.subVectors(p, _closest);
      const d2 = _delta.lengthSq();
      if (d2 > 1e-9) {
        const d = Math.sqrt(d2);
        if (d < radius) { out.addScaledVector(_delta, (radius - d) / d); if (radius - d > maxMag) maxMag = radius - d; }
      } else {
        // inside the box: escape along the axis of least penetration
        let pen = p.x - mn.x, axis = 0, sign = -1, t;
        t = mx.x - p.x; if (t < pen) { pen = t; axis = 0; sign = 1; }
        t = p.y - mn.y; if (t < pen) { pen = t; axis = 1; sign = -1; }
        t = mx.y - p.y; if (t < pen) { pen = t; axis = 1; sign = 1; }
        t = p.z - mn.z; if (t < pen) { pen = t; axis = 2; sign = -1; }
        t = mx.z - p.z; if (t < pen) { pen = t; axis = 2; sign = 1; }
        const mag = pen + radius;
        if (mag > maxMag) maxMag = mag;
        if (axis === 0) out.x += sign * mag; else if (axis === 1) out.y += sign * mag; else out.z += sign * mag;
      }
    }
    const l2 = out.lengthSq();
    if (l2 > maxMag * maxMag && l2 > 1e-12) out.multiplyScalar(maxMag / Math.sqrt(l2));
    return out;
  }

  // ---- Enemy spawns: open air around the arena, 10–68 m up, clear of solids ----
  {
    const N = 16;
    for (let i = 0; i < N; i++) {
      const a0 = (i / N) * Math.PI * 2;
      let placed = false;
      for (let k = 0; k < 24 && !placed; k++) {
        const a = a0 + R(-0.2, 0.2);
        const d = R(50, 100);
        const y = ctx.clamp(10 + 58 * ((i % 4) / 3) + R(-4, 4), 9, 68);
        _p.set(Math.cos(a) * d, y, Math.sin(a) * d);
        if (pointInSolid(_p) || clearance(_p) < 4) continue;
        enemySpawns.push(_p.clone());
        placed = true;
      }
      if (!placed) enemySpawns.push(new THREE.Vector3(Math.cos(a0) * 104, 45 + i, Math.sin(a0) * 104));
    }
  }

  const bounds = new THREE.Box3(new THREE.Vector3(-110, 0, -110), new THREE.Vector3(110, 90, 110));

  // ---------------- animation ----------------
  let time = 0;
  function update(dt) {
    if (!(dt > 0)) return;
    time += dt;
    holoMat.uniforms.time.value = time;
    for (let i = 0; i < spinners.length; i++) spinners[i].obj.rotation.y += spinners[i].speed * dt;
    for (let i = 0; i < bobbers.length; i++) {
      const b = bobbers[i];
      b.obj.position.y = b.baseY + b.amp * Math.sin(time * b.rate + b.phase);
    }
    const pulse = 0.5 + 0.5 * Math.sin(time * 4.0);
    padMat.emissiveIntensity = 1.6 + 2.0 * pulse;
    trims.cyan.emissiveIntensity = 2.5 + 0.3 * Math.sin(time * 1.3);
    trims.magenta.emissiveIntensity = 2.5 + 0.35 * Math.sin(time * 1.7 + 1.0);
    trims.orange.emissiveIntensity = 2.3 + 0.4 * Math.sin(time * 2.3 + 2.0);
    trims.violet.emissiveIntensity = 2.4 + 0.4 * Math.sin(time * 0.8 + 0.5);
    const bp = 0.5 + 0.5 * Math.sin(time * 2.2);
    beaconMat.emissiveIntensity = 3.2 + 1.8 * bp;
    beaconLight.intensity = 260 + 200 * bp;
    beacon.scale.setScalar(1 + 0.06 * bp);
    shardMats.violet.emissiveIntensity = 1.5 + 0.5 * Math.sin(time * 0.9);
    shardMats.cyan.emissiveIntensity = 1.5 + 0.5 * Math.sin(time * 1.1 + 2.0);
    for (let i = 0; i < stationPulse.length; i++) {   // subtle buy-station frame pulse
      const s = stationPulse[i];
      s.mat.emissiveIntensity = 2.1 + 0.5 * Math.sin(time * 2.0 + s.phase);
    }
  }

  return {
    group, colliders, playerSpawn, playerSpawnYaw, enemySpawns, pickupSpots, turretSpots, jumpPads, bounds,
    killY: KILL_Y, platforms,
    buyStations, landingSpots, hopNodes,
    update, raycast, pointInSolid, pushOut,
  };
}
