// Robin's atom cloud: the orb drawn live with WebGL2 as a silver cloud of grains with a web of firing neurons inside.
//
// Adapted from the "neural orb" of Open Ultron (https://github.com/codeWithNitish01/OpenUltron,
// frontend/src/lib/neuralOrb.ts and orbStates.ts, Apache-2.0, Copyright 2026 Nitish), itself a derivative of
// OpenJarvis (Apache-2.0). Changed for Robin: silver/graphite palette instead of red, a dark core that Robin's
// eyes sit on, green/amber tints for Robin's success and alert moods, a sleep state, fewer grains and a frame cap
// (the owner watches the graphics card), and no build step. See NOTICE.
//
// The page keeps Robin's classic CSS sphere when WebGL2 or float render targets are missing.
(() => {
  const TAU = Math.PI * 2;
  const LOOP_S = 24.2;
  const REF_GRAIN_DENSITY = 288000 / (1080 * 1080);
  const REF_DUST_DENSITY = 12000 / (1080 * 1080);

  // ---------------------------------------------------------------- states
  // morph: dust folds into sheets; ring: tool gyroscope; spin/flow/pulse: speeds; fire: synapses firing;
  // heat/ember: hot core; ripple: voice ripples; glitch: error bands; bright/core: light; energy: moonlight swirl;
  // flush: light over the surface; scatter: wisps; green/amber: Robin's success and alert tints.
  const NAMES = ['morph', 'ring', 'spin', 'flow', 'fire', 'pulse', 'heat', 'ember', 'ripple', 'glitch', 'bright', 'core', 'energy', 'flush', 'scatter', 'green', 'amber'];
  const I = Object.fromEntries(NAMES.map((n, i) => [n, i]));
  //            morph ring spin  flow  fire  pulse heat  ember ripple glitch bright core energy flush scatter green amber
  const ROWS = {
    sleep:   [0.00, 0.0, 0.10, 0.04, 0.02, 0.2, 0.00, 0.00, 0.0, 0, 0.40, 0.04, 0.00, 0.00, 0.00, 0, 0],
    idle:    [0.00, 0.0, 0.35, 0.10, 0.10, 0.5, 0.00, 0.00, 0.0, 0, 0.85, 0.15, 0.05, 0.00, 0.00, 0, 0],
    wake:    [0.04, 0.0, 0.70, 0.20, 0.35, 1.0, 0.15, 0.00, 0.3, 0, 1.15, 0.45, 0.60, 1.00, 0.00, 0, 0],
    listen:  [0.08, 0.0, 0.45, 0.20, 0.20, 0.8, 0.05, 0.00, 1.0, 0, 1.00, 0.30, 0.20, 0.00, 0.12, 0, 0],
    easy:    [0.40, 0.0, 0.60, 0.35, 0.25, 1.0, 0.12, 0.00, 0.0, 0, 1.00, 0.35, 0.30, 0.00, 0.00, 0, 0],
    normal:  [0.70, 0.0, 1.00, 0.60, 0.50, 1.6, 0.35, 0.15, 0.0, 0, 1.10, 0.50, 0.55, 0.00, 0.00, 0, 0],
    hard:    [1.00, 0.0, 2.00, 1.10, 0.97, 2.8, 0.95, 1.00, 0.0, 0, 1.30, 1.00, 0.80, 0.00, 0.00, 0, 0],
    tool:    [0.35, 0.9, 1.20, 0.80, 0.45, 2.0, 0.35, 0.00, 0.0, 0, 1.10, 0.55, 0.45, 0.00, 0.00, 0, 0],
    speak:   [0.62, 0.0, 0.80, 0.50, 0.60, 1.6, 0.30, 0.10, 0.0, 0, 1.15, 0.60, 0.60, 0.00, 0.00, 0, 0],
    success: [0.04, 0.0, 0.60, 0.30, 0.30, 1.0, 0.20, 0.00, 0.0, 0, 1.30, 0.70, 0.80, 0.60, 0.00, 1, 0],
    alert:   [0.10, 0.0, 0.70, 0.25, 0.35, 1.4, 0.10, 0.00, 0.2, 0, 1.10, 0.40, 0.50, 0.50, 0.00, 0, 1],
    error:   [0.20, 0.0, 0.20, 0.10, 0.05, 0.3, 0.00, 0.00, 0.0, 1, 0.70, 0.10, 0.00, 0.00, 1.00, 0, 1],
  };
  const WAKE_MS = 700, DONE_MS = 1800, ERROR_MS = 2600;

  // ---------------------------------------------------------------- shaders
  const GRAIN_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 a0;
layout(location=1) in vec4 a1;
layout(location=2) in vec4 a2;
uniform int uKind;
uniform float uTh, uPhi, uYaw, uPitch, uRingAng, uSwirl, uTime, uVl, uAmp, uWk, uBreathe;
uniform float uMorph, uRing, uHeat, uBright, uRipple, uScatter, uEnergy, uFlush, uEmber, uEmberPhase;
uniform float uR, uGain, uPS;
uniform vec2 uC, uRes;
out vec4 vW;
const float TAU = 6.28318530718;
const float PI = 3.14159265359;
float sstep(float x) { x = clamp(x, 0.0, 1.0); return x * x * x * (x * (6.0 * x - 15.0) + 10.0); }
vec3 rot(vec3 p, float yaw, float pitch) {
  float x1 = p.x * cos(yaw) + p.z * sin(yaw);
  float z1 = -p.x * sin(yaw) + p.z * cos(yaw);
  return vec3(x1, p.y * cos(pitch) - z1 * sin(pitch), p.y * sin(pitch) + z1 * cos(pitch));
}
vec3 warp(vec3 p, float phi, float T, float th) {
  float ax = cos(th * 2.0 + 0.6), az = sin(th * 2.0 + 0.6);
  float d = p.x * ax + p.z * az;
  float k = 1.0 - 0.5 * T;
  float x = p.x - d * ax * (1.0 - k), y = p.y, z = p.z - d * az * (1.0 - k);
  float a = T * (2.6 * y + 1.1 * sin(phi + 1.8 * x));
  float ca = cos(a), sa = sin(a);
  float x2 = x * ca + z * sa; z = -x * sa + z * ca; x = x2;
  float b = T * (1.5 * sin(phi + 1.4 * y) + 0.9 * x);
  float cb = cos(b), sb = sin(b);
  x2 = x * cb - y * sb; y = x * sb + y * cb; x = x2;
  x = x + T * 0.42 * sin(1.3 * y + phi + 0.7 * z);
  y = y + T * 0.22 * sin(1.1 * z - phi + x);
  z = z + T * 0.42 * sin(1.2 * x + phi * 2.0 + 0.5);
  return vec3(x, y, z);
}
vec3 scatterf(vec3 p, float phi, float s) {
  float dx = sin(3.1 * p.y + 1.7 * p.z + phi) + 0.5 * sin(7.3 * p.z - 5.1 * p.x + 2.0 * phi);
  float dy = sin(2.7 * p.z + 2.3 * p.x - phi) + 0.5 * sin(6.7 * p.x + 4.3 * p.y - phi);
  float dz = sin(3.3 * p.x + 1.9 * p.y + 0.5 * phi) + 0.5 * sin(5.9 * p.y - 6.1 * p.z + phi);
  return p + s * 0.22 * vec3(dx, dy, dz);
}
void place(vec3 P, float w) {
  float pp = 3.4 / (3.4 - P.z);
  vec2 s = uC + P.xy * uR * pp;
  gl_Position = vec4(s.x / uRes.x * 2.0 - 1.0, 1.0 - s.y / uRes.y * 2.0, 0.0, 1.0);
  gl_PointSize = uPS;
  if (w <= 0.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
}
void main() {
  float th = uTh;
  if (uKind == 1) {
    float dr = a0.x, dth = a0.y, dph = a0.z, dsp = a0.w;
    float ph = dph + dsp * th * 2.0;
    vec3 P = rot(vec3(dr * sin(dth) * cos(ph), dr * cos(dth), dr * sin(dth) * sin(ph)), uYaw, uPitch);
    float w = (0.12 + 0.12 * uAmp) * uBright * uGain;
    vW = vec4(w, 0.0, 0.0, 0.0);
    place(P, w);
    return;
  }
  if (uKind == 2) {
    float dth = a0.y, dph = a0.z, eph = a1.x, ereach = a1.y;
    float u = fract(eph + uEmberPhase);
    float er = 0.2 + u * ereach * (0.55 + 0.35 * uEmber);
    vec3 P = rot(vec3(sin(dth) * cos(dph) * er, cos(dth) * er - u * u * 0.25, sin(dth) * sin(dph) * er), uYaw * 0.5, uPitch);
    float w = uEmber * pow(4.0 * u * (1.0 - u), 1.2) * pow(1.0 - u, 0.5) * 0.9 * uGain;
    vW = vec4(w, 0.0, 0.0, 0.0);
    place(P, w);
    return;
  }
  vec3 bd = a0.xyz;
  float bdep = a0.w, pbright = a1.x, lag = a1.y, lagw = a1.z, s0 = a1.w;
  float even = a2.x, rdelay = a2.y, vv = a2.z, uu = a2.w;
  float T = uMorph;
  float ripple = uRipple * (0.25 + uVl);
  float nzb = 0.10 * sin(2.1 * bd.x + 1.3 * bd.y + th * 3.0) * cos(1.7 * bd.z - 2.0 * th * 3.0)
    + 0.065 * sin(3.3 * bd.y - 2.2 * bd.z + 2.0 * th * 4.0 + 1.0)
    + 0.045 * sin(4.1 * bd.z + 2.7 * bd.x - 3.0 * th * 3.0)
    + 0.10 * (1.0 - 0.6 * T) * cos(5.0 * atan(bd.z, bd.x) + 2.0 * th + 1.3 * bd.y) * (1.0 - bd.y * bd.y)
    + 0.04 * (1.0 - 0.6 * T) * cos(3.0 * acos(clamp(bd.y, -1.0, 1.0)) - th)
    + ripple * 0.05 * sin(6.0 * bd.y + 4.0 * bd.x + uTime * 9.0)
    + ripple * 0.03 * sin(8.0 * bd.z - 5.0 * bd.y - uTime * 12.0);
  if (uWk >= 0.0) nzb += 0.12 * sin(PI * uWk) * sin(10.0 * bd.y - uWk * 20.0);
  float br = 0.86 * (1.0 + nzb + 0.02 * uBreathe + 0.06 * uAmp) * (1.0 - bdep);
  vec3 p = bd * br;
  float phi = uPhi - lag * (0.12 + 0.55 * T);
  p = warp(p, phi, T * (0.85 + 0.3 * lagw), th);
  if (uScatter > 0.001) p = scatterf(p, uPhi, uScatter * (0.45 + 0.9 * lagw));
  float ri = sstep(uRing * 1.5 - rdelay * 0.5);
  if (uRing > 0.001) {
    float ang = TAU * s0 + uRingAng * (even > 0.5 ? 1.0 : -1.0) - lag * 0.6;
    float rr = 1.08 + 0.035 * vv;
    vec3 g = even > 0.5 ? vec3(rr * cos(ang), 0.025 * uu, rr * sin(ang)) : vec3(rr * cos(ang), rr * sin(ang), 0.025 * uu);
    p = mix(p, g, ri);
  }
  vec3 P = rot(p, uYaw, uPitch);
  float depth = clamp((P.z + 1.2) / 2.4, 0.0, 1.0);
  vec3 n = rot(bd, uYaw, uPitch);
  float lit = clamp(-0.55 * n.x - 0.5 * n.y + 0.67 * n.z, 0.0, 1.0);
  float shadow = clamp(0.6 * n.x + 0.45 * n.y - 0.2 * n.z, 0.0, 1.0) * pow(1.0 - abs(n.z), 1.5);
  float solid = 1.0 - 0.65 * T;
  float w = (0.05 + 0.75 * pow(lit, 1.4) * solid + 0.35 * depth * depth * (1.0 - solid)) * (0.55 + 0.45 * pbright);
  w *= (1.0 - 0.55 * lag * T) * uBright * (1.0 + 0.5 * uAmp + 0.35 * uHeat) * 0.62;
  float en = uEnergy * (1.0 + 0.8 * uAmp);
  float r_ = length(P.xy), a_ = atan(P.y, P.x);
  float arms = 0.5 + 0.5 * cos(2.0 * a_ + 5.5 * r_ - TAU * uSwirl + 0.8 * sin(3.0 * r_ - th));
  float ew = en * exp(-pow(r_ / (0.62 + 0.18 * T), 2.0)) * arms * arms * arms * (0.35 + 0.65 * depth);
  ew += uFlush * (0.25 + 0.75 * lit) * (0.5 + 0.5 * sin(4.0 * bd.y - 3.0 * bd.x + 6.0 * th));
  ew *= (0.55 + 0.45 * pbright) * 1.6 * (1.0 - 0.4 * lag * T);
  float rim = (shadow * 0.55 + 0.25 * pow(1.0 - abs(n.z), 5.0)) * (1.0 - ri) * (1.0 + 1.5 * ripple) * 0.5;
  vW = vec4(w, 0.0, rim, ew) * uGain;
  place(P, 1.0);
}`;

  const ADD_FS = `#version 300 es
precision highp float;
in vec4 vW;
out vec4 o;
void main() { o = vW; }`;

  const POINT_VS = `#version 300 es
precision highp float;
layout(location=0) in vec4 a;
uniform vec2 uRes;
uniform float uPS;
out vec4 vW;
void main() {
  gl_Position = vec4(a.x / uRes.x * 2.0 - 1.0, 1.0 - a.y / uRes.y * 2.0, 0.0, 1.0);
  gl_PointSize = uPS;
  vW = vec4(a.z, a.w, 0.0, 0.0);
}`;

  const QUAD_VS = `#version 300 es
out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}`;

  const COPY_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uT;
out vec4 o;
void main() { o = texture(uT, vUv); }`;

  const BLUR_FS = `#version 300 es
precision highp float;
in vec2 vUv;
uniform sampler2D uT;
uniform vec2 uDir;
uniform float uSigma;
out vec4 o;
void main() {
  float step = max(1.0, uSigma / 3.0);
  vec4 acc = vec4(0.0);
  float tot = 0.0;
  for (int i = -7; i <= 7; i++) {
    float x = float(i) * step;
    float w = exp(-0.5 * x * x / (uSigma * uSigma));
    acc += texture(uT, vUv + uDir * x) * w;
    tot += w;
  }
  o = acc / tot;
}`;

  // Robin's palette: graphite -> steel -> silver -> moonlight, and a dark core under the eyes.
  const COMPOSITE_FS = `#version 300 es
precision highp float;
uniform sampler2D uA, uM, uW;
uniform vec2 uRes, uC;
uniform float uR, uSC, uHeat, uCore, uBreathe, uAmp, uGlitch, uTime, uWakeU, uDoneU, uGreen, uAmber, uFace;
out vec4 o;
vec3 ramp(float v) {
  const vec3 c0 = vec3(0.0), c1 = vec3(30.0, 33.0, 40.0), c2 = vec3(92.0, 100.0, 116.0),
             c3 = vec3(158.0, 168.0, 186.0), c4 = vec3(214.0, 222.0, 236.0), c5 = vec3(250.0, 252.0, 255.0);
  if (v < 0.18) return mix(c0, c1, v / 0.18);
  if (v < 0.42) return mix(c1, c2, (v - 0.18) / 0.24);
  if (v < 0.68) return mix(c2, c3, (v - 0.42) / 0.26);
  if (v < 0.86) return mix(c3, c4, (v - 0.68) / 0.18);
  return mix(c4, c5, clamp((v - 0.86) / 0.14, 0.0, 1.0));
}
float sstep(float x) { x = clamp(x, 0.0, 1.0); return x * x * x * (x * (6.0 * x - 15.0) + 10.0); }
float shockAt(float d, float imp, float strength) {
  if (imp < 0.0 || imp > 1.0) return 0.0;
  float rad = (1.0 + 1.4 * sstep(imp)) * uR;
  float dd = d - rad;
  float wdt = 6.0 * uSC + 20.0 * uSC * imp;
  return strength * pow(1.0 - imp, 1.5) * exp(-(dd / wdt) * (dd / wdt));
}
vec3 colorAt(vec2 p) {
  vec2 uv = vec2(p.x, uRes.y - p.y) / uRes;
  vec4 A = texture(uA, uv), M = texture(uM, uv), W = texture(uW, uv);
  float I = 1.3 * A.r + 0.45 * M.r + 3.0 * A.g + 4.0 * M.g + 0.08 * (W.r + W.g);
  vec2 d = p - uC;
  float rr2 = dot(d, d) / (uR * uR);
  I += (0.12 + 0.6 * uCore + 0.06 * uBreathe) * exp(-rr2 / (0.010 + 0.008 * uHeat)) * 2.6 * (1.0 - uFace);
  I += (0.2 + 0.4 * uCore) * exp(-rr2 / 0.35) * 0.9;
  float v = 1.0 - exp(-I * 0.55 * (1.0 + 1.3 * uHeat));
  vec3 rgb = ramp(v);
  float rimI = A.b * 1.4 + M.b * 3.0;
  rgb += (1.0 - exp(-rimI * 0.35)) * vec3(96.0, 128.0, 176.0);
  float eI = A.a * 2.2 + M.a * 1.8;
  vec3 eCol = mix(vec3(176.0, 208.0, 255.0), vec3(52.0, 211.0, 153.0), uGreen);
  eCol = mix(eCol, vec3(251.0, 191.0, 36.0), uAmber);
  rgb += (1.0 - exp(-eI * 0.45)) * eCol;
  rgb += (1.0 - exp(-eI * 0.10)) * vec3(80.0, 90.0, 110.0);
  float dist = sqrt(dot(d, d));
  vec3 shockCol = mix(vec3(214.0, 228.0, 255.0), vec3(110.0, 231.0, 183.0), uGreen);
  rgb += (shockAt(dist, uWakeU, 1.0) + shockAt(dist, uDoneU, 1.3)) * shockCol;
  float haze = exp(-rr2 / 2.4);
  rgb += vec3(8.0, 10.0, 15.0) * haze * (1.0 + 0.6 * uAmp + 0.8 * uHeat);
  rgb *= 1.0 - uFace * 0.78 * exp(-rr2 / 0.30);
  return rgb;
}
void main() {
  vec2 p = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y);
  vec3 rgb;
  float gl = uGlitch;
  if (gl > 0.01) {
    float shift = (sin(p.y / (37.0 * uSC) + uTime * 5.0) * 0.6 + sin(p.y / (11.0 * uSC) - uTime * 3.0) * 0.4) * 10.0 * uSC * gl;
    vec2 q = vec2(p.x + shift, p.y);
    rgb = colorAt(q);
    rgb.r = colorAt(q - vec2(floor(gl * 4.0 * uSC + 0.5), 0.0)).r;
    rgb *= 1.0 - gl * (0.22 + 0.06 * sin(uTime * 6.0));
    float grey = (rgb.r + rgb.g + rgb.b) / 3.0;
    rgb = rgb * (1.0 - 0.3 * gl) + grey * vec3(1.1, 0.8, 0.3) * 0.3 * gl;
  } else {
    rgb = colorAt(p);
  }
  vec3 c = clamp(rgb / 255.0, 0.0, 1.0);
  float a = max(c.r, max(c.g, c.b));
  vec2 d = p - uC;
  a = max(a, uFace * 0.82 * exp(-dot(d, d) / (uR * uR) / 0.30));
  o = vec4(c, a);
}`;

  // ---------------------------------------------------------------- helpers
  function mulberry32(seed) {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  const gauss = (rnd) => Math.sqrt(-2 * Math.log(Math.max(1e-9, rnd()))) * Math.cos(TAU * rnd());
  const smooth = (x) => { x = Math.min(1, Math.max(0, x)); return x * x * x * (x * (6 * x - 15) + 10); };

  function makeWeb(rnd) {
    const NN = 230, pos = new Float32Array(NN * 3);
    for (let i = 0; i < NN; i++) {
      const r = 0.25 + 0.72 * Math.pow(rnd(), 0.6), th = Math.acos(rnd() * 2 - 1), ph = rnd() * TAU;
      pos.set([r * Math.sin(th) * Math.cos(ph), r * Math.cos(th), r * Math.sin(th) * Math.sin(ph)], i * 3);
    }
    const seen = new Set(), edges = [];
    for (let i = 0; i < NN; i++) {
      const near = [];
      for (let j = 0; j < NN; j++) if (j !== i) near.push([Math.hypot(pos[j * 3] - pos[i * 3], pos[j * 3 + 1] - pos[i * 3 + 1], pos[j * 3 + 2] - pos[i * 3 + 2]), j]);
      near.sort((a, b) => a[0] - b[0]);
      for (const [d, j] of near.slice(0, 3)) {
        const key = Math.min(i, j) * NN + Math.max(i, j);
        if (d < 0.45 && !seen.has(key)) { seen.add(key); edges.push(Math.min(i, j), Math.max(i, j)); }
      }
    }
    const NE = edges.length / 2, f = (g) => Float32Array.from({ length: NE }, g);
    return {
      NN, NE, pos, edges: Uint16Array.from(edges),
      off: f(rnd), spd: f(() => 1 + Math.floor(rnd() * 3)), rank: f(rnd), bend: f(() => gauss(rnd) * 0.18),
      dir: f(() => (rnd() < 0.5 ? 0 : 1)),
      seed: Float32Array.from({ length: NN }, () => rnd() * TAU),
      jit: Float32Array.from({ length: NN * 3 }, () => gauss(rnd)),
    };
  }
  function rot3(x, y, z, yaw, pitch) {
    const x1 = x * Math.cos(yaw) + z * Math.sin(yaw), z1 = -x * Math.sin(yaw) + z * Math.cos(yaw);
    return [x1, y * Math.cos(pitch) - z1 * Math.sin(pitch), y * Math.sin(pitch) + z1 * Math.cos(pitch)];
  }
  function warp3(x, y, z, phi, T, th) {
    if (T < 1e-4) return [x, y, z];
    const ax = Math.cos(th * 2 + 0.6), az = Math.sin(th * 2 + 0.6), d = x * ax + z * az, k = 1 - 0.5 * T;
    x -= d * ax * (1 - k); z -= d * az * (1 - k);
    const a = T * (2.6 * y + 1.1 * Math.sin(phi + 1.8 * x));
    [x, z] = [x * Math.cos(a) + z * Math.sin(a), -x * Math.sin(a) + z * Math.cos(a)];
    const b = T * (1.5 * Math.sin(phi + 1.4 * y) + 0.9 * x);
    [x, y] = [x * Math.cos(b) - y * Math.sin(b), x * Math.sin(b) + y * Math.cos(b)];
    x += T * 0.42 * Math.sin(1.3 * y + phi + 0.7 * z);
    y += T * 0.22 * Math.sin(1.1 * z - phi + x);
    z += T * 0.42 * Math.sin(1.2 * x + phi * 2 + 0.5);
    return [x, y, z];
  }
  function scatter3(x, y, z, phi, s) {
    const dx = Math.sin(3.1 * y + 1.7 * z + phi) + 0.5 * Math.sin(7.3 * z - 5.1 * x + 2 * phi);
    const dy = Math.sin(2.7 * z + 2.3 * x - phi) + 0.5 * Math.sin(6.7 * x + 4.3 * y - phi);
    const dz = Math.sin(3.3 * x + 1.9 * y + 0.5 * phi) + 0.5 * Math.sin(5.9 * y - 6.1 * z + phi);
    return [x + s * 0.22 * dx, y + s * 0.22 * dy, z + s * 0.22 * dz];
  }

  // ---------------------------------------------------------------- renderer
  class Renderer {
    static create(canvas, grains) {
      const open = (c) => {
        const gl = c.getContext('webgl2', { premultipliedAlpha: true, alpha: true, antialias: false, powerPreference: 'low-power' });
        return gl && gl.getExtension('EXT_color_buffer_float') ? gl : null;
      };
      try {
        // A canvas keeps its first context: probe on a scratch canvas so the real one stays free if this fails.
        const scratch = document.createElement('canvas');
        scratch.width = scratch.height = 64;
        const sgl = open(scratch);
        if (!sgl) return null;
        const probe = new Renderer(scratch, sgl, 64);
        probe.target('probe', 8, 8);
        probe.dispose();
        sgl.getExtension('WEBGL_lose_context')?.loseContext();
        const gl = open(canvas);
        return gl ? new Renderer(canvas, gl, grains) : null;
      } catch (e) {
        console.warn('[robin] atom cloud unavailable:', e.message);
        return null;
      }
    }
    constructor(canvas, gl, grains) {
      this.gl = gl; this.lost = false; this.targets = {}; this.uni = new Map();
      this.yaw = 0; this.field = 0; this.pulse = 0; this.ringspin = 0; this.swirl = 0;
      this.web = makeWeb(mulberry32(7));
      this.pointData = new Float32Array(4 * 60000);
      canvas.addEventListener('webglcontextlost', (e) => { e.preventDefault(); this.lost = true; canvas.dispatchEvent(new Event('robin-orb-lost')); });
      this.grainProg = this.program(GRAIN_VS, ADD_FS);
      this.pointProg = this.program(POINT_VS, ADD_FS);
      this.copyProg = this.program(QUAD_VS, COPY_FS);
      this.blurProg = this.program(QUAD_VS, BLUR_FS);
      this.compProg = this.program(QUAD_VS, COMPOSITE_FS);
      const rnd = mulberry32(11);
      this.nGrains = grains;
      const g = new Float32Array(grains * 12);
      for (let i = 0; i < grains; i++) {
        let x = gauss(rnd), y = gauss(rnd), z = gauss(rnd);
        const l = Math.hypot(x, y, z) || 1;
        x /= l; y /= l; z /= l;
        g.set([x, y, z, Math.pow(rnd(), 3) * 0.1, Math.pow(rnd(), 2) * 0.9 + 0.1, Math.pow(rnd(), 3), rnd(), rnd(), i % 2 === 0 ? 1 : 0, rnd(), gauss(rnd), gauss(rnd)], i * 12);
      }
      this.grainVao = this.vao(g, [4, 4, 4]);
      this.nDust = Math.round(grains / 24);
      const d = new Float32Array(this.nDust * 12);
      for (let i = 0; i < this.nDust; i++) d.set([Math.sqrt(rnd()), Math.acos(rnd() * 2 - 1), rnd() * TAU, rnd() < 0.5 ? -1 : 1, rnd(), 0.6 + rnd() * 1.1, 0, 0, 0, 0, 0, 0], i * 12);
      this.dustVao = this.vao(d, [4, 4, 4]);
      this.pointBuf = gl.createBuffer();
      this.pointVao = gl.createVertexArray();
      gl.bindVertexArray(this.pointVao);
      gl.bindBuffer(gl.ARRAY_BUFFER, this.pointBuf);
      gl.bufferData(gl.ARRAY_BUFFER, this.pointData.byteLength, gl.DYNAMIC_DRAW);
      gl.enableVertexAttribArray(0);
      gl.vertexAttribPointer(0, 4, gl.FLOAT, false, 16, 0);
      this.quadVao = gl.createVertexArray();
      gl.bindVertexArray(null);
    }
    get contextLost() { return this.lost || this.gl.isContextLost(); }
    program(vs, fs) {
      const gl = this.gl;
      const sh = (type, src) => {
        const s = gl.createShader(type);
        gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) || 'shader');
        return s;
      };
      const p = gl.createProgram();
      gl.attachShader(p, sh(gl.VERTEX_SHADER, vs)); gl.attachShader(p, sh(gl.FRAGMENT_SHADER, fs));
      gl.linkProgram(p);
      if (!gl.getProgramParameter(p, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(p) || 'link');
      return p;
    }
    vao(data, sizes) {
      const gl = this.gl, v = gl.createVertexArray();
      gl.bindVertexArray(v);
      const b = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
      const stride = sizes.reduce((a, s) => a + s, 0) * 4;
      let off = 0;
      sizes.forEach((s, i) => { gl.enableVertexAttribArray(i); gl.vertexAttribPointer(i, s, gl.FLOAT, false, stride, off); off += s * 4; });
      gl.bindVertexArray(null);
      return v;
    }
    u(p, name) {
      let m = this.uni.get(p);
      if (!m) this.uni.set(p, (m = new Map()));
      if (!m.has(name)) m.set(name, this.gl.getUniformLocation(p, name));
      return m.get(name);
    }
    set(p, values) {
      const gl = this.gl;
      for (const [k, v] of Object.entries(values)) {
        const loc = this.u(p, k);
        if (Array.isArray(v)) gl.uniform2f(loc, v[0], v[1]); else gl.uniform1f(loc, v);
      }
    }
    target(name, w, h) {
      const gl = this.gl, old = this.targets[name];
      if (old && old.w === w && old.h === h) return old;
      if (old) { gl.deleteFramebuffer(old.fb); gl.deleteTexture(old.tex); }
      const tex = gl.createTexture();
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA16F, w, h, 0, gl.RGBA, gl.HALF_FLOAT, null);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      const fb = gl.createFramebuffer();
      gl.bindFramebuffer(gl.FRAMEBUFFER, fb);
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, tex, 0);
      if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) throw new Error('float target unsupported');
      return (this.targets[name] = { fb, tex, w, h });
    }
    pass(prog, src, dst, w, h) {
      const gl = this.gl;
      gl.bindFramebuffer(gl.FRAMEBUFFER, dst ? dst.fb : null);
      gl.viewport(0, 0, w, h);
      gl.useProgram(prog);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindTexture(gl.TEXTURE_2D, src.tex);
      gl.uniform1i(this.u(prog, 'uT'), 0);
      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    }
    blur(src, tmp, dst, sigma) {
      this.gl.useProgram(this.blurProg);
      this.set(this.blurProg, { uSigma: sigma, uDir: [1 / src.w, 0] });
      this.pass(this.blurProg, src, tmp, tmp.w, tmp.h);
      this.set(this.blurProg, { uSigma: sigma, uDir: [0, 1 / src.h] });
      this.pass(this.blurProg, tmp, dst, dst.w, dst.h);
    }
    // f: { t, dt, params, stateAge, amp, listen, sinceWake, sinceDone, face }
    render(f) {
      const gl = this.gl;
      if (this.contextLost) return;
      const S = gl.drawingBufferWidth;
      if (S < 8) return;
      const SC = S / 1080, P = f.params, p = (k) => P[I[k]];
      const morph = p('morph'), ring = p('ring'), heat = p('heat');
      const dt = Math.min(Math.max(f.dt, 0), 0.1);
      this.yaw += p('spin') * 0.55 * dt;
      this.field += p('flow') * 0.32 * dt;
      this.pulse += p('pulse') * dt;
      this.ringspin += ring * 1.2 * dt;
      this.swirl += p('spin') * 0.3 * dt;
      const t = f.t, th = (TAU * t) / LOOP_S;
      const amp = Math.min(1, Math.max(0, f.amp)), vl = Math.min(1, Math.max(0, f.listen));
      const breathe = Math.sin(10 * th);
      const wk = f.sinceWake >= 0 && f.sinceWake <= 0.6 ? f.sinceWake / 0.6 : -1;
      const pop = wk >= 0 ? Math.sin(Math.PI * wk) * 0.12 : 0;
      const sd = f.sinceDone;
      const flash = sd >= 0 && sd < 1.7 ? smooth(sd / 0.18) * Math.exp(-Math.max(0, sd - 0.18) / 0.35) : 0;
      const R = S * 0.3 * (1 + 0.02 * breathe + 0.08 * amp + pop + 0.04 * heat - 0.05 * flash);
      const C = S / 2, pitch = 0.42 + 0.12 * Math.sin(th), phi = TAU * this.field;
      const acc = this.target('acc', S, S);
      const h = Math.max(2, S >> 1), q = Math.max(1, S >> 2);
      const half = this.target('half', h, h), halfTmp = this.target('halfTmp', h, h), halfBlur = this.target('halfBlur', h, h);
      const quarter = this.target('quarter', q, q), quarterTmp = this.target('quarterTmp', q, q), quarterBlur = this.target('quarterBlur', q, q);

      // 1. every grain, dust mote, ember and synapse summed into a float buffer
      gl.bindFramebuffer(gl.FRAMEBUFFER, acc.fb);
      gl.viewport(0, 0, S, S);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      gl.enable(gl.BLEND);
      gl.blendFunc(gl.ONE, gl.ONE);
      const gp = this.grainProg;
      gl.useProgram(gp);
      this.set(gp, {
        uTh: th, uPhi: phi, uYaw: this.yaw, uPitch: pitch, uRingAng: this.ringspin * TAU, uSwirl: this.swirl,
        uTime: t, uVl: vl, uAmp: amp, uWk: wk, uBreathe: breathe,
        uMorph: morph, uRing: ring, uHeat: heat, uBright: p('bright'), uRipple: p('ripple'), uScatter: p('scatter'),
        uEnergy: p('energy'), uFlush: p('flush'), uEmber: p('ember'), uEmberPhase: (16 * t) / LOOP_S,
        uR: R, uPS: 1, uC: [C, C], uRes: [S, S], uGain: REF_GRAIN_DENSITY / (this.nGrains / (S * S)),
      });
      gl.uniform1i(this.u(gp, 'uKind'), 0);
      gl.bindVertexArray(this.grainVao);
      gl.drawArrays(gl.POINTS, 0, this.nGrains);
      gl.bindVertexArray(this.dustVao);
      gl.uniform1i(this.u(gp, 'uKind'), 1);
      this.set(gp, { uGain: REF_DUST_DENSITY / (this.nDust / (S * S)) });
      gl.drawArrays(gl.POINTS, 0, this.nDust);
      if (p('ember') > 0.01) {
        gl.uniform1i(this.u(gp, 'uKind'), 2);
        this.set(gp, { uGain: Math.sqrt(12000 / this.nDust) });
        gl.drawArrays(gl.POINTS, 0, this.nDust);
      }
      const n = this.buildWeb(f, { th, phi, pitch, R, C, S, amp, flash, morph, ring, heat });
      if (n > 0) {
        gl.useProgram(this.pointProg);
        this.set(this.pointProg, { uRes: [S, S], uPS: 1 });
        gl.bindVertexArray(this.pointVao);
        gl.bindBuffer(gl.ARRAY_BUFFER, this.pointBuf);
        gl.bufferSubData(gl.ARRAY_BUFFER, 0, this.pointData, 0, n * 4);
        gl.drawArrays(gl.POINTS, 0, n);
      }
      gl.disable(gl.BLEND);

      // 2. glow: a medium blur at half size, a wide one at quarter size
      this.pass(this.copyProg, acc, half, h, h);
      this.blur(half, halfTmp, halfBlur, (5.5 * SC) / 2);
      this.pass(this.copyProg, half, quarter, q, q);
      this.blur(quarter, quarterTmp, quarterBlur, 10 * SC);

      // 3. tone-map through Robin's silver ramp, add rim, moonlight, shock rings, glitch
      const cp = this.compProg;
      gl.bindFramebuffer(gl.FRAMEBUFFER, null);
      gl.viewport(0, 0, S, S);
      gl.useProgram(cp);
      const bind = (unit, tgt, name) => { gl.activeTexture(gl.TEXTURE0 + unit); gl.bindTexture(gl.TEXTURE_2D, tgt.tex); gl.uniform1i(this.u(cp, name), unit); };
      bind(0, acc, 'uA'); bind(1, halfBlur, 'uM'); bind(2, quarterBlur, 'uW');
      this.set(cp, {
        uRes: [S, S], uC: [C, C], uR: R, uSC: SC, uHeat: heat, uBreathe: breathe, uAmp: amp,
        uCore: p('core') + 1.4 * amp + 2.5 * flash, uGlitch: p('glitch'), uTime: t,
        uWakeU: f.sinceWake >= 0 && f.sinceWake <= 0.9 ? f.sinceWake / 0.9 : -1,
        uDoneU: sd >= 0 && sd <= 0.9 ? sd / 0.9 : -1,
        uGreen: p('green'), uAmber: p('amber'), uFace: f.face,
      });
      gl.bindVertexArray(this.quadVao);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
      gl.bindVertexArray(null);
    }
    // Neurons, strands and firing synapses for this frame; returns the number of points written.
    buildWeb(f, v) {
      const W = this.web, P = f.params, fire = P[I.fire], scatter = P[I.scatter];
      const { th, phi, pitch, R, C, S, amp, flash, morph, ring, heat } = v;
      const tau = f.stateAge, settle = 0.07 * Math.exp(-tau / 0.55) * Math.sin(tau * 7.5);
      const sx = new Float32Array(W.NN), sy = new Float32Array(W.NN), dep = new Float32Array(W.NN);
      for (let i = 0; i < W.NN; i++) {
        const s = W.seed[i];
        const k = 0.72 + 0.1 * Math.max(morph, ring) + 0.04 * Math.sin(12 * th + s) + 0.05 * amp * Math.sin(66 * th + s * 2);
        let x = W.pos[i * 3] * k + 0.035 * Math.sin(th * 2 + s) + 0.02 * Math.sin(th * 5 + s * 3) + settle * W.jit[i * 3];
        let y = W.pos[i * 3 + 1] * k + 0.035 * Math.sin(th * 3 + s * 2) + 0.02 * Math.cos(th * 4 + s) + settle * W.jit[i * 3 + 1];
        let z = W.pos[i * 3 + 2] * k + 0.035 * Math.cos(th * 2 + s * 1.7) + settle * W.jit[i * 3 + 2];
        [x, y, z] = warp3(x, y, z, phi, morph, th);
        if (scatter > 0.001) [x, y, z] = scatter3(x, y, z, phi, scatter * 0.8);
        const [X, Y, Z] = rot3(x, y, z, this.yaw, pitch), pp = 3.4 / (3.4 - Z);
        sx[i] = C + X * R * pp; sy[i] = C + Y * R * pp; dep[i] = Math.min(1, Math.max(0, (Z + 1.2) / 2.4));
      }
      const vis = 0.35 + 0.65 * Math.max(morph, ring), fireLevel = fire + 0.3 * amp + 0.8 * flash;
      const flashN = new Float32Array(W.NN), out = this.pointData, cap = out.length / 4;
      let n = 0;
      const put = (x, y, d, hot) => {
        if (n >= cap || x < 0 || y < 0 || x >= S || y >= S) return;
        out[n * 4] = x; out[n * 4 + 1] = y; out[n * 4 + 2] = d; out[n * 4 + 3] = hot; n++;
      };
      for (let e = 0; e < W.NE; e++) {
        let a = W.edges[e * 2], b = W.edges[e * 2 + 1];
        if (W.dir[e]) [a, b] = [b, a];
        const bend = W.bend[e] * (1 + 0.35 * Math.sin(th * 3 + e)) + settle * 0.6 * Math.sin(e * 1.7);
        const mx = (sx[a] + sx[b]) / 2 - (sy[b] - sy[a]) * bend, my = (sy[a] + sy[b]) / 2 + (sx[b] - sx[a]) * bend;
        const L = Math.hypot(sx[b] - sx[a], sy[b] - sy[a]), m = Math.max(8, Math.floor(L * 2)), d = (dep[a] + dep[b]) / 2;
        const ws = (0.05 + 0.16 * d * d) * (vis + 0.4 * amp + 0.3 * heat) * 2;
        for (let j = 0; j < m; j++) {
          const u = j / (m - 1);
          put((1 - u) ** 2 * sx[a] + 2 * (1 - u) * u * mx + u * u * sx[b], (1 - u) ** 2 * sy[a] + 2 * (1 - u) * u * my + u * u * sy[b], ws, 0);
        }
        const gate = smooth((fireLevel - W.rank[e]) * 3);
        if (gate > 0) {
          const head = (W.off[e] + W.spd[e] * this.pulse) % 1, fadeHead = Math.pow(Math.sin(Math.PI * head), 0.6);
          const hw = gate * (0.6 + 1.4 * d) * 0.55 * (0.45 + 0.55 * vis) * (120 / m) * 0.5;
          for (let j = 0; j < m; j++) {
            const u = j / (m - 1), tl = Math.min(1, Math.max(0, head - u * (0.18 + 0.1 * heat))), fade = (1 - u) ** 2 * fadeHead;
            put((1 - tl) ** 2 * sx[a] + 2 * (1 - tl) * tl * mx + tl * tl * sx[b], (1 - tl) ** 2 * sy[a] + 2 * (1 - tl) * tl * my + tl * tl * sy[b], 0, fade * hw);
          }
          flashN[b] += gate * Math.exp(-(((1 - head) / 0.12) ** 2));
          flashN[a] += gate * 0.5 * Math.exp(-((head / 0.12) ** 2));
        }
      }
      for (let i = 0; i < W.NN; i++) put(sx[i], sy[i], 0, 0.3 * (0.6 + 1.6 * dep[i] ** 2) * (1 + 2.5 * Math.min(1.5, flashN[i])) * vis);
      return n;
    }
    dispose() {
      const gl = this.gl;
      for (const t of Object.values(this.targets)) { gl.deleteFramebuffer(t.fb); gl.deleteTexture(t.tex); }
      this.targets = {};
    }
  }

  // ---------------------------------------------------------------- the live orb
  // mount(canvas, { size, grains, face, fps, maxPx }) -> controller, or null without WebGL2.
  // Moods are Robin's own: sleep idle listening thinking executing scanning speaking success permission error.
  function mount(canvas, opts = {}) {
    const cssSize = opts.size || 300, face = opts.face ?? 1, fpsCap = opts.fps || 30;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const px = Math.min(Math.round(cssSize * dpr), opts.maxPx || 460);
    canvas.width = canvas.height = px;
    const renderer = Renderer.create(canvas, opts.grains || 34000);
    if (!renderer) return null;
    const v = Float32Array.from(ROWS.idle);
    let mood = 'idle', state = 'idle', stateAt = performance.now(), thinkAt = 0;
    let wakeAt = -Infinity, doneAt = -Infinity, errorAt = -Infinity;
    let amp = 0, listen = 0, levelAt = 0, frame = 0, last = 0, running = false, quiet = false;
    const t0 = performance.now(), still = matchMedia('(prefers-reduced-motion: reduce)');

    function resolve(now) {
      if (mood === 'sleep') return 'sleep';
      if (now - errorAt < ERROR_MS) return 'error';
      if (now - wakeAt < WAKE_MS) return 'wake';
      // Thinking heats up the longer a job runs, as Ultron's effort levels do.
      if (mood === 'thinking') { const s = now - thinkAt; return s < 3000 ? 'easy' : s < 14000 ? 'normal' : 'hard'; }
      if (mood === 'executing' || mood === 'scanning') return 'tool';
      if (mood === 'speaking') return 'speak';
      if (mood === 'permission') return 'alert';
      if (now - doneAt < DONE_MS) return 'success';
      return mood === 'listening' ? 'listen' : 'idle';
    }
    function draw(now) {
      frame = 0;
      if (!running) return;
      const fps = mood === 'sleep' ? 8 : quiet && state === 'idle' ? 15 : fpsCap;
      if (last && now - last < 1000 / fps - 2) { frame = requestAnimationFrame(draw); return; }
      const dt = last ? (now - last) / 1000 : 1 / fps;
      last = now;
      const next = resolve(now);
      if (next !== state) { state = next; stateAt = now; }
      const target = ROWS[state], k = 1 - Math.exp(-Math.min(dt, 0.25) / 0.32);
      let moving = 0;
      for (let j = 0; j < v.length; j++) { const d = target[j] - v[j]; v[j] += d * k; moving = Math.max(moving, Math.abs(d)); }
      if (now - levelAt > 300) { amp *= 0.85; listen *= 0.85; }
      if (renderer.contextLost) { stop(); return; }
      renderer.render({
        t: still.matches ? 0 : (now - t0) / 1000, dt: still.matches ? 0 : dt, params: v, stateAge: (now - stateAt) / 1000,
        amp: mood === 'speaking' ? (amp < 0.05 ? 0.3 + 0.25 * Math.abs(Math.sin(now / 130) * Math.sin(now / 310)) : amp) : 0,
        listen: mood === 'listening' ? listen : 0,
        sinceWake: (now - wakeAt) / 1000, sinceDone: (now - doneAt) / 1000, face,
      });
      // Reduced motion: draw until the colours settle, then hold one still picture.
      if (still.matches && moving < 0.01) { running = false; return; }
      frame = requestAnimationFrame(draw);
    }
    function start() { if (running) return; running = true; last = 0; frame = requestAnimationFrame(draw); }
    function stop() { running = false; if (frame) cancelAnimationFrame(frame); frame = 0; }
    return {
      mood(name) {
        const now = performance.now(), was = mood;
        if (name === was) return;
        mood = name;
        if (name === 'listening' && (was === 'idle' || was === 'sleep')) wakeAt = now;
        if (name === 'thinking' && was !== 'executing' && was !== 'scanning') thinkAt = now;
        if (name === 'success') doneAt = now;
        if (name === 'error') errorAt = now;
        if (!document.hidden) start();
      },
      level(value) { const x = Math.min(1, Math.max(0, +value || 0)); amp = listen = x; levelAt = performance.now(); },
      quiet(on) { quiet = !!on; },
      start, stop,
      get state() { return state; },
      get running() { return running; },
      destroy() { stop(); renderer.dispose(); },
    };
  }

  window.RobinAtomCloud = { mount, states: Object.keys(ROWS) };
})();
