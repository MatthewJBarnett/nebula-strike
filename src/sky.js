// sky.js — "Nebula Strike" procedural skybox (the showcase).
//
// One big BackSide sphere, one ShaderMaterial, zero assets. Per view direction the fragment shader paints:
//   deep-space gradient → domain-warped FBM nebula (HDR cores, dust lanes, dark voids) → galactic band haze →
//   three hash-based star layers (cube-projected, twinkling, plus large colored glint stars) → horizon aurora →
//   cratered moon → ringed gas giant (terminator, ring shadow in both directions) → sun (HDR disc, corona,
//   halos, lens streak) → ordered dither.
// The nebula / star / band layers drift very slowly around Y. The sun, planet and moon stay fixed in world
// space so `sunDirection` always matches the drawn sun (main aims the DirectionalLight along it at startup).
import * as THREE from 'three';

const UP = new THREE.Vector3(0, 1, 0);

// ------------------------------------------------------------------------------------------------ shaders

const VERT = /* glsl */ `
varying vec3 vWorldDir;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldDir = wp.xyz - cameraPosition;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const FRAG = /* glsl */ `
precision highp float;

uniform float uTime;
uniform vec2  uRot;          // (cos, sin) of the slow background drift angle around Y
uniform vec3  uSunDir;
uniform vec3  uSunColor;
uniform vec3  uPlanetDir;
uniform float uPlanetRad;    // sin(angular radius) — sphere radius when the centre sits at distance 1
uniform float uPlanetAng;    // angular radius in radians
uniform vec3  uRingNormal;   // planet spin axis == ring-plane normal
uniform vec3  uMoonDir;
uniform float uMoonRad;      // sin(angular radius)
uniform vec3  uBandNormal;   // galactic plane normal (in the drifting background frame)

varying vec3 vWorldDir;

// ------------------------------------------------------------------ hashing / noise
float hash11(float p) { p = fract(p * 0.1031); p *= p + 33.33; p *= p + p; return fract(p); }
float hash12(vec2 p)  { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float hash13(vec3 p3) { p3 = fract(p3 * 0.1031); p3 += dot(p3, p3.zyx + 31.32); return fract((p3.x + p3.y) * p3.z); }
vec3  hash23(vec2 p)  { vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yzz) * p3.zyx); }
vec3  hash33(vec3 p3) { p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973)); p3 += dot(p3, p3.yxz + 33.33); return fract((p3.xxy + p3.yxx) * p3.zyx); }

float valueNoise1(float x) {
  float i = floor(x); float f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(hash11(i), hash11(i + 1.0), f);
}

// 3D value noise with quintic interpolation (smooth enough for nebula work once warped).
float valueNoise3(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = hash13(i);
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y),
             mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}

float fbm3(vec3 p) {
  float v = 0.0; float a = 0.5;
  for (int i = 0; i < 3; i++) { v += a * valueNoise3(p); p = p * 2.07 + vec3(3.1, 1.7, 5.3); a *= 0.5; }
  return v / 0.875;
}
float fbm5(vec3 p) {
  float v = 0.0; float a = 0.5;
  for (int i = 0; i < 5; i++) { v += a * valueNoise3(p); p = p * 2.07 + vec3(3.1, 1.7, 5.3); a *= 0.5; }
  return v / 0.96875;
}

// Rodrigues rotation of v around unit axis ax.
vec3 rotateAxis(vec3 v, vec3 ax, float a) {
  float c = cos(a); float s = sin(a);
  return v * c + cross(ax, v) * s + ax * dot(ax, v) * (1.0 - c);
}

// ------------------------------------------------------------------ nebula palettes
vec3 paletteA(float t) {          // indigo → violet → magenta → orange
  vec3 c = mix(vec3(0.30, 0.12, 0.75), vec3(0.54, 0.30, 1.00), smoothstep(0.0, 0.30, t));
  c = mix(c, vec3(1.00, 0.17, 0.84), smoothstep(0.30, 0.60, t));
  c = mix(c, vec3(1.00, 0.54, 0.10), smoothstep(0.65, 1.00, t));
  return c;
}
vec3 paletteB(float t) {          // deep blue → cyan → violet → magenta
  vec3 c = mix(vec3(0.10, 0.20, 0.70), vec3(0.00, 0.94, 1.00), smoothstep(0.0, 0.35, t));
  c = mix(c, vec3(0.54, 0.30, 1.00), smoothstep(0.40, 0.70, t));
  c = mix(c, vec3(1.00, 0.17, 0.84), smoothstep(0.75, 1.00, t));
  return c;
}

// ------------------------------------------------------------------ background: gradient + nebula + galactic band
// rd: drifting background direction, wd: fixed world direction.
vec3 background(vec3 rd, vec3 wd) {
  // (1) deep-space gradient — indigo glow near the horizon, near-black overhead, warm toward the sun.
  vec3 col = vec3(0.012, 0.008, 0.030);
  col += vec3(0.09, 0.05, 0.22) * exp(-abs(wd.y) * 3.5) * 0.6;
  float sunWarm = pow(max(dot(wd, uSunDir), 0.0), 3.0);
  col += vec3(0.20, 0.09, 0.025) * sunWarm;

  // (2) nebula — two-pass domain-warped FBM.
  vec3 p = rd * 2.3 + vec3(uTime * 0.0015);
  float qa = fbm3(p);
  float qb = fbm3(p + vec3(5.2, 1.3, 2.8));
  vec3 q = vec3(qa - 0.5, qb - 0.5, (qa - qb) * 0.7);
  vec3 p2 = p + 2.2 * q;
  float ra = fbm3(p2 + vec3(1.7, 9.2, 0.4));
  float rb = fbm3(p2 + vec3(8.3, 2.8, 6.5));
  vec3 r = vec3(ra - 0.5, rb - 0.5, (ra - rb) * 0.7);
  float n = fbm5(p + 2.6 * r);

  // Large-scale mask → clear dark voids, and a region selector that swaps palettes across the sky.
  float big = valueNoise3(rd * 1.4 + vec3(11.0, 3.0, 7.0)) * 0.65 + valueNoise3(rd * 2.9 + vec3(5.0, 13.0, 2.0)) * 0.35;
  float mask = smoothstep(0.40, 0.74, big);
  float region = smoothstep(0.35, 0.65, valueNoise3(rd * 1.1 + vec3(21.0, 8.0, 4.0)));

  float t = clamp((n - 0.28) * 2.2, 0.0, 1.0);
  float hueT = clamp(t * 0.75 + r.x * 0.5 + 0.12, 0.0, 1.0);
  vec3 nebCol = mix(paletteA(hueT), paletteB(hueT), region);
  float dens = smoothstep(0.10, 0.85, t) * (0.06 + 0.94 * mask);

  // Dust lanes: a thin high-contrast band of the warp field, plus fine filaments from the detail noise.
  float dust  = 1.0 - smoothstep(0.015, 0.075, abs(r.y - 0.05));
  float dust2 = 1.0 - smoothstep(0.0, 0.05, abs(n - 0.55));
  float dustK = max(1.0 - 0.85 * dust * mask - 0.4 * dust2 * mask, 0.05);

  vec3 neb = nebCol * dens * 0.50 * dustK;
  // Bright HDR cores (rare): push toward white-hot, up to ~2.2.
  float core = pow(smoothstep(0.62, 0.86, n), 1.6) * mask * dustK;
  neb += mix(nebCol, vec3(1.0), 0.35) * core * 1.5;
  neb *= 1.0 + 0.35 * sunWarm;
  col += neb;

  // (4) galactic band — soft haze along a tilted great circle with a dark dust lane down the middle.
  float bd = dot(rd, uBandNormal);
  float band = exp(-bd * bd * 55.0);
  float lane = exp(-bd * bd * 700.0) * smoothstep(0.35, 0.6, rb);
  vec3 haze = vec3(0.55, 0.60, 0.85) * 0.14 * band * (0.35 + 0.65 * smoothstep(0.3, 0.7, ra));
  haze += vec3(0.9, 0.75, 0.6) * 0.05 * band * band;
  haze *= 1.0 - 0.7 * lane;
  col += haze;
  return col;
}

// ------------------------------------------------------------------ stars (cube-face projection, no pole pinching)
void cubeFace(vec3 d, out vec2 uv, out float face) {
  vec3 a = abs(d);
  if (a.x >= a.y && a.x >= a.z) { uv = d.yz / a.x; face = d.x > 0.0 ? 0.0 : 1.0; }
  else if (a.y >= a.z)          { uv = d.xz / a.y; face = d.y > 0.0 ? 2.0 : 3.0; }
  else                          { uv = d.xy / a.z; face = d.z > 0.0 ? 4.0 : 5.0; }
}
vec3 faceDir(vec2 uv, float face) {
  if (face < 0.5) return normalize(vec3( 1.0, uv.x, uv.y));
  if (face < 1.5) return normalize(vec3(-1.0, uv.x, uv.y));
  if (face < 2.5) return normalize(vec3(uv.x,  1.0, uv.y));
  if (face < 3.5) return normalize(vec3(uv.x, -1.0, uv.y));
  if (face < 4.5) return normalize(vec3(uv.x, uv.y,  1.0));
  return normalize(vec3(uv.x, uv.y, -1.0));
}

// One star per occupied grid cell, jittered inside the cell so the gaussian never crosses a cell edge.
// Density is boosted inside the galactic band. Returns HDR rgb.
vec3 starLayer(vec3 d, float cells, float density, float sigma, float bright, float seed) {
  vec2 uv; float face;
  cubeFace(d, uv, face);
  vec2 g = (uv * 0.5 + 0.5) * cells;
  vec2 cell = floor(g);
  vec3 h = hash23(cell + vec2(face * 191.0 + seed, face * 71.0 + seed * 3.0));
  vec2 sp = ((cell + 0.5 + (h.xy - 0.5) * 0.72) / cells) * 2.0 - 1.0;
  vec3 sd = faceDir(sp, face);
  float bb = dot(sd, uBandNormal);
  float thr = density * (1.0 + 1.6 * exp(-bb * bb * 55.0));
  if (h.z > thr) return vec3(0.0);
  vec3 dv = d - sd;
  float d2 = dot(dv, dv);                       // ≈ angular distance squared
  float g1 = exp(-d2 / (2.0 * sigma * sigma));
  float h2 = hash12(cell * 1.7 + face * 3.3 + seed);
  float tw = 0.75 + 0.25 * sin(uTime * (1.5 + 4.0 * h2) + h2 * 40.0);
  float mag = h.z / thr;
  float amp = bright * (0.25 + 0.75 * mag * mag) * tw;
  vec3 tint = mix(vec3(0.65, 0.78, 1.0), vec3(1.0, 0.85, 0.65), h2);
  tint = mix(tint, vec3(1.0), 0.5);
  return tint * amp * g1;
}

vec3 starTint(float k) {
  if (k < 0.2) return vec3(0.35, 0.95, 1.00);   // cyan
  if (k < 0.4) return vec3(1.00, 0.40, 0.88);   // magenta
  if (k < 0.6) return vec3(1.00, 0.85, 0.40);   // gold
  if (k < 0.8) return vec3(0.70, 0.55, 1.00);   // violet
  return vec3(1.0);
}

// Sparse large colored stars with a soft halo and a 4-point diffraction glint.
vec3 bigStars(vec3 d, float cells, float density, float seed) {
  vec2 uv; float face;
  cubeFace(d, uv, face);
  vec2 g = (uv * 0.5 + 0.5) * cells;
  vec2 cell = floor(g);
  vec3 h = hash23(cell + vec2(face * 131.0 + seed, face * 53.0 + seed * 2.0));
  if (h.z > density) return vec3(0.0);
  vec2 sp = ((cell + 0.5 + (h.xy - 0.5) * 0.6) / cells) * 2.0 - 1.0;
  vec3 sd = faceDir(sp, face);
  vec3 dv = d - sd;
  float d2 = dot(dv, dv);
  float dist = sqrt(d2);
  float core = exp(-d2 / (2.0 * 0.0035 * 0.0035));
  float glow = exp(-dist * 90.0) * 0.35;
  vec3 upv = abs(sd.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
  vec3 t1 = normalize(cross(sd, upv));
  vec3 t2 = cross(sd, t1);
  vec2 o = vec2(dot(dv, t1), dot(dv, t2));
  float glint = exp(-abs(o.x) * 120.0) * exp(-abs(o.y) * 900.0) + exp(-abs(o.y) * 120.0) * exp(-abs(o.x) * 900.0);
  glint *= 1.0 - smoothstep(0.0, 0.05, dist);
  float h2 = hash12(cell * 2.3 + face * 5.1 + seed);
  float tw = 0.8 + 0.2 * sin(uTime * 1.3 + h2 * 50.0);
  return starTint(h2) * (core * 3.5 + glow * 0.6 + glint * 1.2) * tw;
}

vec3 stars(vec3 rd) {
  vec3 acc = starLayer(rd, 140.0, 0.07, 0.0016, 1.0, 0.0);   // dense, tiny
  acc += starLayer(rd, 52.0, 0.11, 0.0026, 1.9, 7.0);         // sparser, brighter
  acc += bigStars(rd, 11.0, 0.11, 31.0);                      // rare, colored, glinting
  return acc;
}

// ------------------------------------------------------------------ aurora (horizon streaks)
float auroraStreak(float y, float az, float yc0, float w, float ph, float nm) {
  float yc = yc0 + 0.03 * sin(az * 3.0 + uTime * 0.11 + ph) + 0.015 * sin(az * 7.0 - uTime * 0.19 + ph * 1.7);
  float s = (y - yc) / w;
  float shape = exp(-s * s);
  float m = 0.5 + 0.5 * sin(az * 5.0 + uTime * 0.16 + ph * 2.0);
  m *= 0.55 + 0.45 * nm;
  m *= 0.8 + 0.2 * sin(az * 45.0 + uTime * 0.4 + ph);          // fine curtain striations
  return shape * m;
}
vec3 aurora(vec3 d) {
  float y = d.y;
  if (y < -0.04 || y > 0.34) return vec3(0.0);
  float az = atan(d.z, d.x);                                     // all az multipliers are integers → seamless
  float nm = valueNoise3(vec3(d.x * 3.0, d.z * 3.0, uTime * 0.06));
  vec3 acc = auroraStreak(y, az, 0.05, 0.022, 0.0, nm) * vec3(0.15, 0.85, 1.00);
  acc += auroraStreak(y, az, 0.12, 0.028, 2.1, nm) * vec3(0.35, 1.00, 0.45);
  acc += auroraStreak(y, az, 0.20, 0.034, 4.2, nm) * vec3(1.00, 0.25, 0.85);
  float env = smoothstep(-0.04, 0.03, y) * (1.0 - smoothstep(0.26, 0.34, y));
  return acc * env * 0.7;
}

// ------------------------------------------------------------------ moon
// Crater field: nearest 2x2x2 cells each own one bowl-with-rim crater; plus fine noise.
float moonHeight(vec3 p) {
  vec3 q = p * 6.5;
  vec3 i = floor(q); vec3 f = fract(q);
  vec3 base = i + step(vec3(0.5), f) - 1.0;
  float h = 0.0;
  for (int x = 0; x < 2; x++) {
    for (int y = 0; y < 2; y++) {
      for (int z = 0; z < 2; z++) {
        vec3 cell = base + vec3(float(x), float(y), float(z));
        vec3 c = cell + hash33(cell);
        float r = 0.25 + 0.45 * hash13(cell + 7.0);
        float dd = length(q - c) / r;
        if (dd < 1.25) {
          float bowl = 1.0 - smoothstep(0.0, 1.0, dd);
          float rim = exp(-(dd - 1.0) * (dd - 1.0) * 25.0);
          h += r * (-0.8 * bowl + 0.3 * rim);
        }
      }
    }
  }
  h += (valueNoise3(q * 1.7) - 0.5) * 0.12;
  return h;
}
vec3 shadeMoon(vec3 N, vec3 dir) {
  float spin = uTime * 0.01;
  vec3 Y = vec3(0.0, 1.0, 0.0);
  vec3 upv = abs(N.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : Y;
  vec3 t1 = normalize(cross(N, upv));
  vec3 t2 = cross(N, t1);
  float e = 0.012;
  vec3 Nr = rotateAxis(N, Y, spin);
  float h0 = moonHeight(Nr);
  float h1 = moonHeight(rotateAxis(normalize(N + t1 * e), Y, spin));
  float h2 = moonHeight(rotateAxis(normalize(N + t2 * e), Y, spin));
  float k = 0.16;                                   // bump strength (craters shade, but stay readable)
  vec3 Np = normalize(N - t1 * ((h1 - h0) / e) * k - t2 * ((h2 - h0) / e) * k);
  float maria = smoothstep(0.5, 0.68, valueNoise3(Nr * 2.3 + vec3(4.0, 2.0, 9.0)));
  vec3 alb = mix(vec3(0.68, 0.72, 0.82), vec3(0.36, 0.39, 0.48), maria);
  alb *= 0.92 + 0.16 * valueNoise3(Nr * 9.0);
  float ndl = dot(Np, uSunDir);
  float diff = smoothstep(-0.05, 0.45, ndl) * smoothstep(-0.12, 0.12, dot(N, uSunDir));
  vec3 c = alb * (0.02 + 1.15 * diff) * uSunColor;
  float fres = pow(1.0 - max(dot(N, -dir), 0.0), 4.0);
  c += vec3(0.5, 0.6, 0.9) * fres * 0.08;
  return c;
}

// ------------------------------------------------------------------ gas giant + rings
float ringDensity(float rr) {           // rr: distance from planet centre in planet radii
  float env = smoothstep(1.38, 1.50, rr) * (1.0 - smoothstep(2.22, 2.40, rr));
  float bands = 0.45 + 0.55 * valueNoise1(rr * 26.0);
  bands *= 0.7 + 0.3 * valueNoise1(rr * 90.0 + 5.0);
  float gap1 = 1.0 - 0.92 * (1.0 - smoothstep(0.0, 0.050, abs(rr - 1.93)));   // big Cassini-style gap
  float gap2 = 1.0 - 0.60 * (1.0 - smoothstep(0.0, 0.025, abs(rr - 1.66)));
  float gap3 = 1.0 - 0.50 * (1.0 - smoothstep(0.0, 0.020, abs(rr - 2.12)));
  return clamp(env * bands * gap1 * gap2 * gap3, 0.0, 1.0) * 0.95;
}

vec3 shadePlanet(vec3 N, vec3 dir, float ringShadow) {
  vec3 ax = uRingNormal;
  vec3 Nr = rotateAxis(N, ax, uTime * 0.012);       // slow spin of the cloud deck
  float lat = dot(N, ax);
  float turb = fbm3(Nr * 4.0 + vec3(3.0, 1.0, 7.0));
  float y = lat + (turb - 0.5) * 0.22;
  float b1 = sin(y * 13.0 + 0.6);
  float b2 = sin(y * 29.0 + turb * 5.0);
  float b3 = sin(y * 57.0 + 2.0);
  vec3 cream = vec3(0.96, 0.84, 0.64);
  vec3 rust  = vec3(0.70, 0.28, 0.12);
  vec3 tanC  = vec3(0.84, 0.58, 0.33);
  vec3 teal  = vec3(0.26, 0.52, 0.60);
  vec3 alb = mix(cream, rust, smoothstep(-0.45, 0.65, b1));
  alb = mix(alb, tanC, 0.5 * smoothstep(0.1, 0.8, b2));
  alb = mix(alb, cream, 0.25 * smoothstep(0.3, 0.9, b3));
  alb = mix(alb, teal, 0.45 * smoothstep(0.58, 0.8, turb) * (1.0 - smoothstep(0.0, 0.6, abs(lat))));
  // A violet storm (elliptical, fixed in the rotating frame).
  vec3 e1 = normalize(cross(ax, vec3(0.0, 0.0, 1.0)));
  vec3 e2 = cross(ax, e1);
  vec3 spotDir = normalize(e1 * 0.85 + e2 * 0.35 - ax * 0.30);
  vec3 sT1 = normalize(cross(spotDir, ax));
  vec3 sT2 = cross(spotDir, sT1);
  vec3 dv = Nr - spotDir;
  float ex = dot(dv, sT1) / 0.20;
  float ey = dot(dv, sT2) / 0.11;
  float ell = ex * ex + ey * ey;
  float spot = (1.0 - smoothstep(0.55, 1.0, ell + (turb - 0.5) * 0.5)) * step(0.0, dot(Nr, spotDir));
  alb = mix(alb, vec3(0.62, 0.30, 0.92), spot * 0.85);
  alb += vec3(0.5, 0.2, 0.7) * (1.0 - smoothstep(0.0, 0.3, ell)) * 0.5 * spot;
  // Lighting with a soft terminator; ring shadow only darkens the lit side.
  float ndl = dot(N, uSunDir);
  float diff = smoothstep(-0.06, 0.4, ndl);
  diff *= 1.0 - ringShadow * smoothstep(0.0, 0.2, ndl);
  vec3 c = alb * (0.035 + 1.1 * diff) * uSunColor;
  float fres = pow(1.0 - max(dot(N, -dir), 0.0), 3.5);
  c += vec3(1.0, 0.5, 0.30) * fres * (0.15 + 0.9 * diff) * 1.3;   // warm atmosphere rim
  c += vec3(0.35, 0.45, 1.0) * fres * 0.12;                        // faint blue scattering
  c += alb * 0.03 * (1.0 - diff);                                  // night side: ring-shine
  return c;
}

// Composites the moon, then the planet + rings, over the incoming background colour.
vec3 celestial(vec3 dir, vec3 col) {
  // ---- moon ----
  float mb = dot(dir, uMoonDir);
  if (mb > 0.99) {
    float disc = mb * mb - (1.0 - uMoonRad * uMoonRad);
    if (disc > 0.0) {
      float t = mb - sqrt(disc);
      vec3 N = (dir * t - uMoonDir) / uMoonRad;
      col = mix(col, shadeMoon(N, dir), smoothstep(0.0, uMoonRad * 0.0016, disc));
    }
  }
  // ---- planet + rings ----
  float b = dot(dir, uPlanetDir);
  if (b > 0.78) {
    float pr = uPlanetRad;
    float disc = b * b - (1.0 - pr * pr);
    float tS = -1.0; vec3 N = vec3(0.0); float pAlpha = 0.0;
    if (disc > 0.0) {
      tS = b - sqrt(disc);
      N = (dir * tS - uPlanetDir) / pr;
      pAlpha = smoothstep(0.0, pr * 0.0016, disc);           // ~1 px limb anti-aliasing
    }
    // Ring plane hit.
    float dn = dot(dir, uRingNormal);
    float tR = -1.0;
    if (abs(dn) > 1e-5) tR = dot(uPlanetDir, uRingNormal) / dn;
    vec4 ring = vec4(0.0);
    if (tR > 0.0) {
      vec3 oc = dir * tR - uPlanetDir;
      float rr = length(oc) / pr;
      if (rr > 1.35 && rr < 2.45) {
        float dens = ringDensity(rr);
        // Planet shadow on the rings: does the sun ray from this ring point hit the sphere?
        float bq = dot(oc, uSunDir);
        float cq = dot(oc, oc) - pr * pr;
        float dq = bq * bq - cq;
        float sh = (bq < 0.0) ? smoothstep(0.0, 0.12 * pr * pr, dq) : 0.0;
        float nl = dot(uRingNormal, uSunDir);
        float viewSide = -dot(uPlanetDir, uRingNormal);
        float sameSide = (nl * viewSide > 0.0) ? 1.0 : 0.75;      // rings are particulate: unlit face still glows
        float lit = (0.3 + 0.7 * abs(nl)) * sameSide * (1.0 - 0.85 * sh);
        lit *= 0.85 + 0.35 * dot(normalize(oc), uSunDir);
        vec3 rcol = mix(vec3(0.92, 0.80, 0.62), vec3(0.62, 0.52, 0.78), valueNoise1(rr * 7.0 + 3.0));
        rcol = mix(rcol, vec3(0.95, 0.72, 0.45), valueNoise1(rr * 13.0 + 9.0) * 0.5);
        ring = vec4(rcol * lit * 1.4, dens);
      }
    }
    if (tS > 0.0) {
      // Ring shadow on the planet: march the sun ray from the surface point to the ring plane.
      float ringShadow = 0.0;
      vec3 P = dir * tS;
      float ln = dot(uSunDir, uRingNormal);
      if (abs(ln) > 1e-4) {
        float s = dot(uPlanetDir - P, uRingNormal) / ln;
        if (s > 0.0) {
          float rs = length(P + uSunDir * s - uPlanetDir) / pr;
          ringShadow = ringDensity(rs) * 0.7;
        }
      }
      col = mix(col, shadePlanet(N, dir, ringShadow), pAlpha);
    }
    // Atmosphere limb glow just outside the disc, brighter on the sun-facing side.
    float ang = acos(clamp(b, -1.0, 1.0));
    float limb = exp(-max(ang - uPlanetAng, 0.0) * 55.0);
    float sideLit = 0.25 + 0.75 * smoothstep(-0.25, 0.35, dot(dir - uPlanetDir * b, uSunDir));
    col += vec3(1.0, 0.55, 0.35) * limb * sideLit * 0.55 * (1.0 - pAlpha);
    // Rings in front of the planet (or over empty space). Behind the planet they are hidden.
    if (ring.a > 0.0 && (tS < 0.0 || tR < tS)) col = mix(col, ring.rgb, ring.a);
  }
  return col;
}

// ------------------------------------------------------------------ sun
vec3 sunGlow(vec3 d) {
  float sd = dot(d, uSunDir);
  float sa = acos(clamp(sd, -1.0, 1.0));
  float disc = 1.0 - smoothstep(0.019, 0.024, sa);              // ~1.2° hot disc
  vec3 c = uSunColor * disc * 8.0;
  float s0 = max(sd, 0.0);
  float corona = pow(s0, 500.0) * 2.6 + pow(s0, 60.0) * 0.55 + pow(s0, 9.0) * 0.16;
  vec3 t1 = normalize(cross(uSunDir, vec3(0.0, 1.0, 0.0)));
  vec3 t2 = cross(t1, uSunDir);
  vec2 o = vec2(dot(d, t1), dot(d, t2));
  float th = atan(o.y, o.x);
  float rays = 0.75 + 0.25 * sin(th * 11.0 + uTime * 0.15) * sin(th * 5.0 - uTime * 0.1);
  c += vec3(1.0, 0.72, 0.42) * corona * rays;
  float h1 = sa - 0.11;  float h2 = sa - 0.205;                   // two faint lens halos
  c += vec3(1.0, 0.5, 0.2) * exp(-h1 * h1 * 1600.0) * 0.14;
  c += vec3(0.55, 0.35, 1.0) * exp(-h2 * h2 * 900.0) * 0.08;
  float front = smoothstep(0.0, 0.5, sd);                          // keep the streak off the anti-sun point
  float streak = exp(-abs(o.y) * 220.0) * exp(-abs(o.x) * 10.0) * front;
  c += vec3(1.0, 0.8, 0.6) * streak * 0.8;
  return c;
}

// ------------------------------------------------------------------ main
void main() {
  vec3 dir = normalize(vWorldDir);
  // Background layers drift slowly around Y; celestial bodies stay put.
  vec3 rd = vec3(uRot.x * dir.x + uRot.y * dir.z, dir.y, -uRot.y * dir.x + uRot.x * dir.z);

  vec3 col = background(rd, dir);
  col += stars(rd);
  col += aurora(dir);
  col = celestial(dir, col);
  col += sunGlow(dir);

  col += (hash12(gl_FragCoord.xy) - 0.5) / 255.0;                 // dither against banding
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}
`;

// ------------------------------------------------------------------------------------------------ factory

export function createSky(ctx) {
  // Sun: matches the SPEC suggestion; main aims the DirectionalLight along this once at startup.
  const sunDirection = new THREE.Vector3(0.45, 0.38, -0.8).normalize();
  const sunColor = new THREE.Color(0xfff1dc);

  // Gas giant ~30° above the horizon, 12.5° angular radius (25° of sky), rings in its equatorial plane.
  // Placed ~120° from the sun so the disc is ~75% lit (gibbous) with a visible terminator from the arena.
  const planetDirection = new THREE.Vector3(-0.75, 0.5, 0.43).normalize();
  const PLANET_ANG = THREE.MathUtils.degToRad(12.5);
  const right = new THREE.Vector3().crossVectors(planetDirection, UP).normalize();
  const ringNormal = new THREE.Vector3(0, 0.9, 0)
    .addScaledVector(right, 0.35)
    .addScaledVector(planetDirection, -0.1)
    .normalize();                                   // ≈ 21° ring opening as seen from the arena

  // Moon: ~4° radius, roughly half-lit from this sun direction.
  const moonDirection = new THREE.Vector3(0.6, 0.45, 0.66).normalize();
  const MOON_ANG = THREE.MathUtils.degToRad(4.0);

  // Galactic plane normal (background frame) — band crosses the sky diagonally.
  const bandNormal = new THREE.Vector3(0.6, 0.55, -0.58).normalize();

  const uniforms = {
    uTime:       { value: 0 },
    uRot:        { value: new THREE.Vector2(1, 0) },
    uSunDir:     { value: sunDirection },
    uSunColor:   { value: sunColor },
    uPlanetDir:  { value: planetDirection },
    uPlanetRad:  { value: Math.sin(PLANET_ANG) },
    uPlanetAng:  { value: PLANET_ANG },
    uRingNormal: { value: ringNormal },
    uMoonDir:    { value: moonDirection },
    uMoonRad:    { value: Math.sin(MOON_ANG) },
    uBandNormal: { value: bandNormal },
  };

  const material = new THREE.ShaderMaterial({
    name: 'NebulaSky',
    uniforms,
    vertexShader: VERT,
    fragmentShader: FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: true,       // drawn after opaques (renderOrder 10) so early-Z rejects fragments the arena covers
    fog: false,
    transparent: false,
  });
  // The shader writes linear HDR; the composer's OutputPass tone-maps after bloom.
  material.toneMapped = false;

  const mesh = new THREE.Mesh(new THREE.SphereGeometry(3000, 48, 32), material);
  mesh.name = 'sky';
  mesh.frustumCulled = false;
  mesh.renderOrder = 10;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  ctx.scene.add(mesh);

  let time = 0;

  function update(dt) {
    if (dt > 0) time += dt;                 // NaN-safe: (NaN > 0) is false
    uniforms.uTime.value = time;
    const a = time * 0.004;                 // very slow background drift (one turn ≈ 26 min)
    uniforms.uRot.value.set(Math.cos(a), Math.sin(a));
    mesh.position.copy(ctx.camera.position);
  }

  return {
    update,
    mesh,
    sunDirection,
    sunColor,
    // extras (not in the contract, harmless):
    material,
    uniforms,
    planetDirection,
    moonDirection,
  };
}
