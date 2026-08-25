// particles.js — CPU-simulated, GPU-drawn particle system plus small pools for
// beams, shockwave rings and point-light flashes.
//
// Design:
//   • ONE THREE.Points (6000 pool) with a custom ShaderMaterial. Per-particle
//     attributes: position, color (HDR vec3), size (world-space diameter), alpha.
//     The sprite is a procedural soft disc computed from gl_PointCoord — no texture.
//   • Simulation state lives in structure-of-arrays typed arrays. Live particles
//     occupy [0, count); dead ones are swap-removed so the update loop and the
//     GPU upload (setDrawRange + addUpdateRange) only ever touch the live range.
//   • Beams: 32 pooled unit boxes (core + halo child), oriented with lookAt and
//     scaled (width, width, length); fade by shrinking width + opacity.
//   • Rings: 16 pooled RingGeometry planes, camera-billboarded, expanding + fading.
//   • Flashes: 6 pooled PointLights that stay in the scene at intensity 0 when idle
//     (toggling light visibility forces shader recompiles); exhausted pool steals
//     the oldest flash.
//
// Colors: callers may pass a hex number, a THREE.Color, a CSS string or [r,g,b].
// LDR inputs (all channels ≤ 1) are boosted by an `hdr` multiplier so they bloom;
// already-HDR colors (any channel > 1) are used as-is.
import * as THREE from 'three';

const MAX_PARTICLES = 6000;
const BEAM_POOL = 32;
const RING_POOL = 16;
const FLASH_POOL = 6;
const FLASH_GAIN = 4;          // PointLight intensity is in candela (physical units); spec values are "artistic"
const DEFAULT_HDR = 2.5;       // LDR → HDR boost for particle colors
const MAX_POINT_PX = 220.0;    // clamp for gl_PointSize

// ---------- module-level scratch ----------
const _v1 = new THREE.Vector3();
const _v2 = new THREE.Vector3();
const _v3 = new THREE.Vector3();
const _dir = new THREE.Vector3();
const _c = new THREE.Color();
const _c2 = new THREE.Color();
const _size2 = new THREE.Vector2();
const UP = new THREE.Vector3(0, 1, 0);

// Random unit vector into `out` (uniform on the sphere).
function randomDir(out) {
  const z = Math.random() * 2 - 1;
  const phi = Math.random() * Math.PI * 2;
  const s = Math.sqrt(Math.max(0, 1 - z * z));
  return out.set(Math.cos(phi) * s, Math.sin(phi) * s, z);
}

// Resolve any color-ish input into the scratch `target` Color, boosting LDR values by `hdr`.
function resolveColor(c, hdr, target) {
  if (c == null) target.setRGB(1, 1, 1);
  else if (typeof c === 'number' || typeof c === 'string' || c.isColor) target.set(c);
  else if (Array.isArray(c) && c.length >= 3) target.setRGB(+c[0] || 0, +c[1] || 0, +c[2] || 0);
  else if (typeof c.r === 'number') target.setRGB(c.r, c.g, c.b);
  else target.setRGB(1, 1, 1);
  const m = Math.max(target.r, target.g, target.b);
  if (m <= 1.0001 && hdr !== 1) target.multiplyScalar(hdr);
  // NaN guard
  if (target.r !== target.r || target.g !== target.g || target.b !== target.b) target.setRGB(1, 1, 1);
  return target;
}

function finiteVec(v) {
  return v && v.x === v.x && v.y === v.y && v.z === v.z &&
    Math.abs(v.x) < 1e6 && Math.abs(v.y) < 1e6 && Math.abs(v.z) < 1e6;
}

// ---------- shaders ----------
const VERT = /* glsl */`
  uniform float uScale;        // pixels per world unit at 1 m (drawingBufferHeight / (2 tan(fov/2)))
  attribute vec3 color;
  attribute float size;
  attribute float alpha;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    vColor = color;
    vAlpha = alpha;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    float depth = max(-mvPosition.z, 0.05);
    float px = size * uScale / depth;
    gl_PointSize = (alpha <= 0.001 || size <= 0.0) ? 0.0 : clamp(px, 0.0, ${MAX_POINT_PX.toFixed(1)});
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const FRAG = /* glsl */`
  precision highp float;
  varying vec3 vColor;
  varying float vAlpha;
  void main() {
    if (vAlpha <= 0.001) discard;
    vec2 p = gl_PointCoord - 0.5;
    float d = dot(p, p) * 4.0;             // 0 at centre → 1 at the disc edge
    if (d > 1.0) discard;
    float soft = 1.0 - d;
    soft *= soft;                          // soft radial falloff
    float core = exp(-d * 7.0) * 0.6;      // hot centre
    gl_FragColor = vec4(vColor * (soft + core), vAlpha * soft);
  }
`;

export function createParticles(ctx) {
  const scene = ctx.scene;
  const camera = ctx.camera;
  const renderer = ctx.renderer;

  // =====================================================================
  // Particles (structure of arrays)
  // =====================================================================
  const N = MAX_PARTICLES;
  const pos = new Float32Array(N * 3);      // also the GPU position attribute
  const colA = new Float32Array(N * 3);     // GPU color attribute (interpolated each frame)
  const sizeA = new Float32Array(N);        // GPU size attribute
  const alphaA = new Float32Array(N);       // GPU alpha attribute
  const vel = new Float32Array(N * 3);
  const life = new Float32Array(N);
  const maxLife = new Float32Array(N);
  const size0 = new Float32Array(N);
  const size1 = new Float32Array(N);
  const col0 = new Float32Array(N * 3);
  const col1 = new Float32Array(N * 3);
  const grav = new Float32Array(N);
  const drag = new Float32Array(N);
  let count = 0;          // live particles occupy [0, count)
  let lastUploaded = 0;   // live count at the previous upload (so a fully-empty frame still clears the range once)
  let frameDt = 1 / 60;   // last update dt, used by rate-based emitters (jet) called before update()

  const geometry = new THREE.BufferGeometry();
  const posAttr = new THREE.BufferAttribute(pos, 3).setUsage(THREE.DynamicDrawUsage);
  const colAttr = new THREE.BufferAttribute(colA, 3).setUsage(THREE.DynamicDrawUsage);
  const sizeAttr = new THREE.BufferAttribute(sizeA, 1).setUsage(THREE.DynamicDrawUsage);
  const alphaAttr = new THREE.BufferAttribute(alphaA, 1).setUsage(THREE.DynamicDrawUsage);
  geometry.setAttribute('position', posAttr);
  geometry.setAttribute('color', colAttr);
  geometry.setAttribute('size', sizeAttr);
  geometry.setAttribute('alpha', alphaAttr);
  geometry.setDrawRange(0, 0);
  // Never let three compute a bounding sphere over 6000 moving points — we disable culling instead.
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);

  const material = new THREE.ShaderMaterial({
    uniforms: { uScale: { value: 300.0 } },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    depthTest: true,
    blending: THREE.AdditiveBlending,
    vertexColors: false,
    fog: false,
  });
  const points = new THREE.Points(geometry, material);
  points.frustumCulled = false;
  points.renderOrder = 20;
  points.name = 'particles';
  scene.add(points);

  // Low-level spawn. All args are plain numbers; colors are already HDR-resolved.
  function spawn(x, y, z, vx, vy, vz, lifeS, sz0, sz1, r0, g0, b0, r1, g1, b1, g, dr) {
    if (lifeS <= 0) return;
    let i;
    if (count < N) i = count++;
    else i = (Math.random() * N) | 0;       // pool exhausted: overwrite a random live particle
    const i3 = i * 3;
    pos[i3] = x; pos[i3 + 1] = y; pos[i3 + 2] = z;
    vel[i3] = vx; vel[i3 + 1] = vy; vel[i3 + 2] = vz;
    life[i] = lifeS; maxLife[i] = lifeS;
    size0[i] = sz0; size1[i] = sz1;
    col0[i3] = r0; col0[i3 + 1] = g0; col0[i3 + 2] = b0;
    col1[i3] = r1; col1[i3 + 1] = g1; col1[i3 + 2] = b1;
    grav[i] = g; drag[i] = dr;
    // Make it drawable immediately (update() recomputes these each frame).
    colA[i3] = r0; colA[i3 + 1] = g0; colA[i3 + 2] = b0;
    sizeA[i] = sz0; alphaA[i] = 1;
  }

  // Swap-remove particle i with the last live one.
  function removeAt(i) {
    const last = count - 1;
    if (i !== last) {
      const a = i * 3, b = last * 3;
      pos[a] = pos[b]; pos[a + 1] = pos[b + 1]; pos[a + 2] = pos[b + 2];
      vel[a] = vel[b]; vel[a + 1] = vel[b + 1]; vel[a + 2] = vel[b + 2];
      col0[a] = col0[b]; col0[a + 1] = col0[b + 1]; col0[a + 2] = col0[b + 2];
      col1[a] = col1[b]; col1[a + 1] = col1[b + 1]; col1[a + 2] = col1[b + 2];
      life[i] = life[last]; maxLife[i] = maxLife[last];
      size0[i] = size0[last]; size1[i] = size1[last];
      grav[i] = grav[last]; drag[i] = drag[last];
    }
    sizeA[last] = 0; alphaA[last] = 0;   // dead slot: invisible even if ever drawn
    count = last;
  }

  function updateParticles(dt) {
    let i = 0;
    while (i < count) {
      const l = life[i] - dt;
      if (l <= 0) { removeAt(i); continue; }   // the swapped-in particle is processed next iteration
      life[i] = l;
      const ml = maxLife[i];
      const t = ml > 0 ? 1 - l / ml : 1;        // 0 = born, 1 = dead
      const i3 = i * 3;

      // integrate
      let vx = vel[i3], vy = vel[i3 + 1], vz = vel[i3 + 2];
      vy -= grav[i] * dt;
      const dr = drag[i];
      if (dr > 0) {
        const k = 1 - dr * dt;
        const f = k > 0 ? k : 0;
        vx *= f; vy *= f; vz *= f;
      }
      vel[i3] = vx; vel[i3 + 1] = vy; vel[i3 + 2] = vz;
      pos[i3] += vx * dt; pos[i3 + 1] += vy * dt; pos[i3 + 2] += vz * dt;

      // derived visuals
      sizeA[i] = size0[i] + (size1[i] - size0[i]) * t;
      colA[i3] = col0[i3] + (col1[i3] - col0[i3]) * t;
      colA[i3 + 1] = col0[i3 + 1] + (col1[i3 + 1] - col0[i3 + 1]) * t;
      colA[i3 + 2] = col0[i3 + 2] + (col1[i3 + 2] - col0[i3 + 2]) * t;
      alphaA[i] = 1 - t * t;                   // full at birth, accelerating fade
      i++;
    }

    // Upload only the live range.
    const n = count;
    if (n > 0 || lastUploaded > 0) {
      const up = Math.max(n, 1);
      posAttr.clearUpdateRanges(); posAttr.addUpdateRange(0, up * 3); posAttr.needsUpdate = true;
      colAttr.clearUpdateRanges(); colAttr.addUpdateRange(0, up * 3); colAttr.needsUpdate = true;
      sizeAttr.clearUpdateRanges(); sizeAttr.addUpdateRange(0, up); sizeAttr.needsUpdate = true;
      alphaAttr.clearUpdateRanges(); alphaAttr.addUpdateRange(0, up); alphaAttr.needsUpdate = true;
    }
    geometry.setDrawRange(0, n);
    points.visible = n > 0;
    lastUploaded = n;

    // Point-size scale: pixels per meter at 1 m depth, in drawing-buffer pixels.
    renderer.getDrawingBufferSize(_size2);
    const fov = (camera.fov || 75) * Math.PI / 180;
    const tanHalf = Math.tan(fov * 0.5);
    material.uniforms.uScale.value = tanHalf > 1e-4 ? (_size2.y || 600) / (2 * tanHalf) : 300;
  }

  // Public generic emitter.
  function emit(opts) {
    if (!opts) return;
    const {
      pos: p, vel: v = null, count: n = 10, spread = 1, speed = 5, life: lifeS = 0.8, size = 0.3,
      color, colorEnd = null, gravity = 0, drag: dragK = 0, sizeEnd = 0,
      hdr = DEFAULT_HDR, radius = 0,
    } = opts;
    if (!finiteVec(p)) return;
    const total = Math.min(1500, Math.max(0, Math.round(n)));
    if (total === 0 || !(lifeS > 0)) return;

    resolveColor(color, hdr, _c);
    if (colorEnd == null) _c2.copy(_c); else resolveColor(colorEnd, hdr, _c2);
    const r0 = _c.r, g0 = _c.g, b0 = _c.b, r1 = _c2.r, g1 = _c2.g, b1 = _c2.b;
    const bvx = finiteVec(v) ? v.x : 0, bvy = finiteVec(v) ? v.y : 0, bvz = finiteVec(v) ? v.z : 0;
    const converge = spread < 0;
    const mag = Math.abs(spread);

    for (let k = 0; k < total; k++) {
      randomDir(_dir);
      const lj = lifeS * (0.7 + Math.random() * 0.6);
      const sj = size * (0.7 + Math.random() * 0.6);
      let x = p.x, y = p.y, z = p.z, vx, vy, vz;
      if (converge) {
        // Negative spread: spawn on a shell of radius |spread| and fly inward toward `pos`.
        const rr = mag * (0.6 + Math.random() * 0.4);
        x += _dir.x * rr; y += _dir.y * rr; z += _dir.z * rr;
        const s = speed * (0.8 + Math.random() * 0.4);
        vx = bvx - _dir.x * s; vy = bvy - _dir.y * s; vz = bvz - _dir.z * s;
      } else {
        if (radius > 0) {
          const rr = radius * Math.cbrt(Math.random());
          x += _dir.x * rr; y += _dir.y * rr; z += _dir.z * rr;
          randomDir(_dir);
        }
        const s = speed * mag * (0.35 + Math.random() * 0.65);
        vx = bvx + _dir.x * s; vy = bvy + _dir.y * s; vz = bvz + _dir.z * s;
      }
      spawn(x, y, z, vx, vy, vz, lj, sj, sizeEnd * (sj / Math.max(size, 1e-6)), r0, g0, b0, r1, g1, b1, gravity, dragK);
    }
  }

  // =====================================================================
  // Beams
  // =====================================================================
  const beamGeo = new THREE.BoxGeometry(1, 1, 1);
  const beams = [];
  for (let i = 0; i < BEAM_POOL; i++) {
    const coreMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending,
      depthWrite: false, toneMapped: false, fog: false,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending,
      depthWrite: false, toneMapped: false, fog: false,
    });
    const core = new THREE.Mesh(beamGeo, coreMat);
    const halo = new THREE.Mesh(beamGeo, haloMat);
    halo.scale.set(3, 3, 1);
    core.add(halo);
    core.visible = false;
    core.frustumCulled = false;
    core.renderOrder = 15;
    halo.renderOrder = 14;
    scene.add(core);
    beams.push({ mesh: core, halo, coreMat, haloMat, life: 0, maxLife: 1, width: 0.08 });
  }

  function acquire(pool) {
    let best = null, bestRatio = Infinity;
    for (let i = 0; i < pool.length; i++) {
      const e = pool[i];
      if (e.life <= 0) return e;                   // free slot
      const ratio = e.life / (e.maxLife || 1);
      if (ratio < bestRatio) { bestRatio = ratio; best = e; }
    }
    return best;                                   // steal the one closest to expiring
  }

  function beam(from, to, color, width = 0.08, life = 0.12) {
    if (!finiteVec(from) || !finiteVec(to)) return;
    _v1.subVectors(to, from);
    const len = _v1.length();
    if (!(len > 1e-4) || !(life > 0)) return;
    const b = acquire(beams);
    if (!b) return;
    const w = Math.max(0.005, width);
    b.life = life; b.maxLife = life; b.width = w;
    const m = b.mesh;
    m.position.copy(from).addScaledVector(_v1, 0.5);
    m.lookAt(to);                                   // +Z of a Mesh faces the target
    m.scale.set(w, w, len);
    resolveColor(color, 1, _c);
    // Core: white-hot tint of the color; halo: the color itself (both HDR for bloom).
    b.coreMat.color.copy(_c).multiplyScalar(2.5).lerp(_c2.setRGB(6, 6, 6), 0.35);
    b.haloMat.color.copy(_c).multiplyScalar(2.0);
    b.coreMat.opacity = 1; b.haloMat.opacity = 0.35;
    m.visible = true;
  }

  function updateBeams(dt) {
    for (let i = 0; i < beams.length; i++) {
      const b = beams[i];
      if (b.life <= 0) continue;
      b.life -= dt;
      if (b.life <= 0) { b.life = 0; b.mesh.visible = false; continue; }
      const t = b.life / b.maxLife;               // 1 → 0
      const w = b.width * (0.25 + 0.75 * t);
      b.mesh.scale.x = w; b.mesh.scale.y = w;
      b.coreMat.opacity = t;
      b.haloMat.opacity = 0.35 * t * t;
    }
  }

  // =====================================================================
  // Rings
  // =====================================================================
  const ringGeo = new THREE.RingGeometry(0.62, 1, 64, 1);
  const rings = [];
  for (let i = 0; i < RING_POOL; i++) {
    const mat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 1, blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide, depthWrite: false, toneMapped: false, fog: false,
    });
    const mesh = new THREE.Mesh(ringGeo, mat);
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.renderOrder = 16;
    scene.add(mesh);
    rings.push({ mesh, mat, life: 0, maxLife: 1, radius: 3 });
  }

  function ring(pos, color, radius = 3, life = 0.4) {
    if (!finiteVec(pos) || !(life > 0)) return;
    const r = acquire(rings);
    if (!r) return;
    r.life = life; r.maxLife = life; r.radius = Math.max(0.05, radius);
    r.mesh.position.copy(pos);
    r.mesh.quaternion.copy(camera.quaternion);
    r.mesh.scale.setScalar(0.05);
    resolveColor(color, 3, _c);
    r.mat.color.copy(_c);
    r.mat.opacity = 1;
    r.mesh.visible = true;
  }

  function updateRings(dt) {
    for (let i = 0; i < rings.length; i++) {
      const r = rings[i];
      if (r.life <= 0) continue;
      r.life -= dt;
      if (r.life <= 0) { r.life = 0; r.mesh.visible = false; continue; }
      const t = 1 - r.life / r.maxLife;           // 0 → 1
      const inv = 1 - t;
      const ease = 1 - inv * inv * inv;           // ease-out cubic expansion
      const s = Math.max(0.05, r.radius * ease);
      r.mesh.scale.set(s, s, s);
      r.mesh.quaternion.copy(camera.quaternion);  // billboard toward the camera
      r.mat.opacity = inv * Math.sqrt(inv);
    }
  }

  // =====================================================================
  // Flashes (pooled PointLights)
  // =====================================================================
  const flashes = [];
  for (let i = 0; i < FLASH_POOL; i++) {
    const light = new THREE.PointLight(0xffffff, 0, 25, 2);
    light.castShadow = false;
    light.position.set(0, -1000, 0);
    scene.add(light);                             // always in scene → stable light count, no recompiles
    flashes.push({ light, life: 0, maxLife: 1, intensity: 0 });
  }

  function flash(pos, color, intensity = 8, life = 0.15, distance = 25) {
    if (!finiteVec(pos) || !(life > 0) || !(intensity > 0)) return;
    const f = acquire(flashes);
    if (!f) return;
    f.life = life; f.maxLife = life; f.intensity = intensity * FLASH_GAIN;
    const L = f.light;
    L.position.copy(pos);
    L.distance = Math.max(1, distance);
    resolveColor(color, 1, _c);
    // Lights want LDR color; intensity carries the brightness.
    const m = Math.max(_c.r, _c.g, _c.b, 1e-3);
    L.color.copy(_c).multiplyScalar(1 / m).lerp(_c2.setRGB(1, 1, 1), 0.25);
    L.intensity = f.intensity;
  }

  function updateFlashes(dt) {
    for (let i = 0; i < flashes.length; i++) {
      const f = flashes[i];
      if (f.life <= 0) continue;
      f.life -= dt;
      if (f.life <= 0) { f.life = 0; f.light.intensity = 0; continue; }
      const t = f.life / f.maxLife;
      f.light.intensity = f.intensity * t * Math.sqrt(t);
    }
  }

  // =====================================================================
  // Composite effects
  // =====================================================================
  function explode(pos, color, scale = 1) {
    if (!finiteVec(pos)) return;
    const s = Math.max(0.2, Math.min(scale, 6));
    const sq = Math.sqrt(s);
    resolveColor(color, 1, _c);
    const cr = _c.r, cg = _c.g, cb = _c.b;

    flash(pos, color, 7 + 5 * s, 0.18 + 0.06 * s, 18 + 12 * s);
    ring(pos, color, 2.6 * s, 0.35 + 0.1 * s);
    if (s >= 2) ring(pos, 0xffffff, 1.4 * s, 0.25);

    // White-hot core: big, brief, shrinking.
    _v1.set(0, 0, 0);
    emit({ pos, count: Math.round(8 + 5 * s), spread: 1, speed: 2.5 * sq, life: 0.22 + 0.05 * s,
      size: 1.2 * sq, sizeEnd: 0.2, color: [6, 6, 6], colorEnd: [cr * 3, cg * 3, cb * 3], hdr: 1, drag: 3 });
    // Main colored burst.
    _c2.setRGB(cr, cg, cb).multiplyScalar(3.2);
    emit({ pos, count: Math.round(45 * s), spread: 1, speed: 7 + 4 * s, life: 0.55 + 0.15 * s,
      size: 0.32 * sq, sizeEnd: 0.04, color: [_c2.r, _c2.g, _c2.b],
      colorEnd: [cr * 0.9 + 0.6, cg * 0.45, cb * 0.3], hdr: 1, gravity: 4, drag: 1.8, radius: 0.3 * s });
    // Embers: small, long-lived, falling.
    emit({ pos, count: Math.round(26 * s), spread: 1, speed: 5 + 3 * s, life: 1.1 + 0.3 * s,
      size: 0.12 * sq, sizeEnd: 0.02, color: [3.5, 2.2, 0.6], colorEnd: [cr * 2, cg * 2, cb * 2], hdr: 1,
      gravity: 14, drag: 0.9 });
    // A few slow soft puffs for volume.
    emit({ pos, count: Math.round(5 + 3 * s), spread: 1, speed: 1.5 * sq, life: 0.8 + 0.2 * s,
      size: 1.0 * sq, sizeEnd: 2.2 * sq, color: [cr * 0.8, cg * 0.8, cb * 0.8], colorEnd: [0, 0, 0], hdr: 1, drag: 1 });
  }

  function sparks(pos, normal, color) {
    if (!finiteVec(pos)) return;
    if (finiteVec(normal) && normal.lengthSq() > 1e-8) _v1.copy(normal).normalize();
    else _v1.copy(UP);
    resolveColor(color, 3, _c);
    const r0 = _c.r, g0 = _c.g, b0 = _c.b;
    // Sparks: hemisphere around the surface normal, fast, gravity-affected.
    const n = 10 + ((Math.random() * 5) | 0);
    for (let k = 0; k < n; k++) {
      randomDir(_dir);
      if (_dir.dot(_v1) < 0) _dir.negate();
      const s = 4 + Math.random() * 7;
      const vx = _v1.x * 3 + _dir.x * s, vy = _v1.y * 3 + _dir.y * s, vz = _v1.z * 3 + _dir.z * s;
      const l = 0.25 + Math.random() * 0.3;
      spawn(pos.x + _v1.x * 0.05, pos.y + _v1.y * 0.05, pos.z + _v1.z * 0.05, vx, vy, vz, l,
        0.07 + Math.random() * 0.05, 0.01, r0 * 1.3, g0 * 1.3, b0 * 1.3, r0 * 0.5, g0 * 0.5, b0 * 0.5, 18, 1.2);
    }
    // Impact puff + tiny light.
    spawn(pos.x + _v1.x * 0.08, pos.y + _v1.y * 0.08, pos.z + _v1.z * 0.08, _v1.x * 0.5, _v1.y * 0.5, _v1.z * 0.5,
      0.14, 0.5, 0.9, 4, 4, 4, r0 * 0.6, g0 * 0.6, b0 * 0.6, 0, 0);
    flash(pos, color, 2.2, 0.07, 7);
  }

  let jetAcc = 0;
  function jet(pos, dir, intensity) {
    const k = +intensity;
    if (!(k > 0.001) || !finiteVec(pos) || !finiteVec(dir)) return;
    const ii = Math.min(k, 1);
    if (dir.lengthSq() < 1e-8) _dir.set(0, -1, 0); else _dir.copy(dir).normalize();
    jetAcc += (30 + 110 * ii) * frameDt;
    let n = jetAcc | 0;
    if (n <= 0) return;
    jetAcc -= n;
    if (n > 40) n = 40;
    for (let i = 0; i < n; i++) {
      randomDir(_v2);
      const s = (9 + 7 * ii) * (0.7 + Math.random() * 0.5);
      const spread = 1.4 + 1.2 * ii;
      const x = pos.x + _v2.x * 0.1, y = pos.y + _v2.y * 0.1, z = pos.z + _v2.z * 0.1;
      const vx = _dir.x * s + _v2.x * spread, vy = _dir.y * s + _v2.y * spread, vz = _dir.z * s + _v2.z * spread;
      const hot = Math.random() < 0.25;
      const l = 0.18 + Math.random() * 0.22;
      if (hot) spawn(x, y, z, vx, vy, vz, l, 0.22, 0.04, 5, 6, 6, 0.4, 2, 3.5, 0, 3.5);          // white-cyan core
      else spawn(x, y, z, vx, vy, vz, l * 1.3, 0.3 + 0.2 * ii, 0.06, 0.4, 3.2, 4, 1.2, 0.3, 2.5, 0, 3); // cyan → violet
    }
  }

  function trail(pos, color, size = 0.25) {
    if (!finiteVec(pos)) return;
    resolveColor(color, 2.5, _c);
    randomDir(_dir);
    const sz = Math.max(0.01, size) * (0.85 + Math.random() * 0.3);
    spawn(pos.x, pos.y, pos.z, _dir.x * 0.4, _dir.y * 0.4, _dir.z * 0.4, 0.28 + Math.random() * 0.12,
      sz, sz * 0.15, _c.r, _c.g, _c.b, _c.r * 0.25, _c.g * 0.25, _c.b * 0.25, 0, 2);
  }

  function warp(pos, color) {
    if (!finiteVec(pos)) return;
    resolveColor(color, 1, _c);
    const cr = _c.r, cg = _c.g, cb = _c.b;
    ring(pos, color, 4.5, 0.6);
    ring(pos, 0xffffff, 2.2, 0.35);
    flash(pos, color, 6, 0.45, 22);
    // Vertical warp column.
    _v2.set(pos.x, pos.y - 7, pos.z);
    _v3.set(pos.x, pos.y + 7, pos.z);
    beam(_v2, _v3, color, 0.35, 0.45);
    // Particles converge from a 4 m shell onto the spawn point (negative spread).
    emit({ pos, count: 90, spread: -4, speed: 8, life: 0.5, size: 0.16, sizeEnd: 0.36,
      color: [cr * 3, cg * 3, cb * 3], colorEnd: [5, 5, 5], hdr: 1 });
    // Second, tighter and faster shell of white-violet motes.
    emit({ pos, count: 40, spread: -2.2, speed: 7, life: 0.32, size: 0.1, sizeEnd: 0.25,
      color: [4, 3, 6], colorEnd: [cr * 4, cg * 4, cb * 4], hdr: 1 });
    // Faint slow outward puff for volume.
    emit({ pos, count: 10, spread: 1, speed: 1.2, life: 0.7, size: 0.9, sizeEnd: 2.4,
      color: [cr * 0.7, cg * 0.7, cb * 0.7], colorEnd: [0, 0, 0], hdr: 1, drag: 1 });
  }

  // Kill everything (not required by the contract; handy for restarts/debugging).
  function clear() {
    count = 0;
    sizeA.fill(0); alphaA.fill(0);
    geometry.setDrawRange(0, 0);
    points.visible = false;
    for (const b of beams) { b.life = 0; b.mesh.visible = false; }
    for (const r of rings) { r.life = 0; r.mesh.visible = false; }
    for (const f of flashes) { f.life = 0; f.light.intensity = 0; }
    jetAcc = 0;
  }

  function update(dt) {
    if (!(dt > 0)) dt = 0;
    if (dt > 0.05) dt = 0.05;
    if (dt > 0) frameDt = dt;
    try {
      updateParticles(dt);
      updateBeams(dt);
      updateRings(dt);
      updateFlashes(dt);
    } catch (e) {
      // Never propagate out of update(); log once per frame at most.
      console.error('[particles]', e);
    }
  }

  return {
    update, emit, explode, sparks, jet, trail, beam, ring, flash, warp,
    clear,
    points,                         // exposed for debugging
    get count() { return count; },
  };
}
