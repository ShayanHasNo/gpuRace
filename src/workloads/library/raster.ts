/**
 * A real software rasteriser: a seeded scene of textured triangles is set up, scan-converted
 * with edge equations, depth-tested, perspective-correctly interpolated, bilinearly textured
 * and shaded into an RGBA framebuffer.
 *
 * Why the check against the fp64 reference is a tolerance and not equality: vertices are
 * snapped to a 1/16-pixel grid (as fixed-function hardware does) and the edge equations are
 * evaluated in exact arithmetic, so the set of covered pixels is identical in both
 * implementations. What can differ is (a) the depth comparison when two surfaces are within
 * float32 rounding of each other, which flips which one is visible at that pixel, and (b) a
 * +-1 rounding step in the filtered colour. Both affect a handful of pixels along
 * silhouettes and intersections, hence "at most 1 level off on at least 99.9% of pixels".
 */
import type { Precision } from '../../sim/types';
import { makeRng } from '../../sim/rng';
import type { Probe, RealWorkload, Validation } from '../types';

interface Cfg extends Record<string, number | string> {
  width: number;
  height: number;
  triangles: number;
  /** Texture edge in texels (a power of two). */
  textureSize: number;
  /** 'low' | 'medium' | 'high': nominal depth complexity, which sets the triangle sizes. */
  overdraw: string;
}

interface Scene {
  triangles: number;
  /** Per triangle vertex (3 each): snapped screen position, depth, 1/w, texture coordinates. */
  vx: Float64Array;
  vy: Float64Array;
  vz: Float64Array;
  viw: Float64Array;
  vu: Float64Array;
  vv: Float64Array;
  /** Per triangle (3 each): colour multiplier including the light. */
  tint: Float64Array;
  texture: Uint8Array;
}

/** Pixels in the largest frame whose memory accesses are traced. */
const TRACE_PIXELS = 300_000;
const OVERDRAW: Record<string, number> = { low: 1, medium: 3, high: 8 };
const SNAP = 16;
const CLEAR = [18, 20, 28, 255];

/** Operation costs. Per triangle setup, then per tested, covered and shaded pixel. */
const SETUP_RAS = 40;
const SETUP_FP = 20;
const ROW_RAS = 6;
const TEST_RAS = 4;
const COVER_FP = 6; // barycentric weights (3) + depth (3)
const COVER_ALU = 2; // depth compare + index
const SHADE_FP = 19; // 3 attributes x3, reciprocal, u v, texel coordinates x2 + weights x2, modulate x3
const SHADE_TEX = 8; // 4 taps x (fetch, weighted accumulate)
const SHADE_ALU = 3; // framebuffer write, depth write, address

const hash = (x: number, y: number, s: number): number => {
  let h = Math.imul(x, 0x27d4eb2d) ^ Math.imul(y, 0x165667b1) ^ s;
  h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
};

function makeTexture(size: number, seed: number): Uint8Array {
  const tex = new Uint8Array(size * size * 4);
  const s = Math.imul(seed | 0, 0x9e3779b1);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const check = ((x >> 3) + (y >> 3)) & 1 ? 190 : 70;
      const n = hash(x, y, s) & 31;
      const o = (y * size + x) * 4;
      tex[o] = check + n;
      tex[o + 1] = ((x * 255) / size) | 0;
      tex[o + 2] = ((y * 255) / size) | 0;
      tex[o + 3] = 255;
    }
  }
  return tex;
}

export const rasterize: RealWorkload<Cfg, Scene, Uint8ClampedArray> = {
  id: 'rasterize',
  name: 'Triangle rasteriser',
  family: 'graphics',
  version: 1,
  description:
    'Renders a scene of textured triangles in software: edge-equation scan conversion, depth test, perspective-correct interpolation, bilinear texturing and shading. It stresses fixed-function raster and texture units, and cache behaviour on the texture and framebuffer.',
  unit: 'frame',
  floatingPoint: true,
  precisions: ['fp32', 'fp64'],
  params: [
    { key: 'width', label: 'Width', help: 'Framebuffer width in pixels.', kind: 'int', values: [64, 128, 256, 320, 512, 640, 800, 1024, 1280, 1920], default: 320 },
    { key: 'height', label: 'Height', help: 'Framebuffer height in pixels.', kind: 'int', values: [64, 128, 240, 256, 360, 480, 600, 720, 768, 1080], default: 240 },
    { key: 'triangles', label: 'Triangles', help: 'Triangles in the scene. More triangles of the same total area means more setup and smaller pieces.', kind: 'int', min: 64, max: 65536, values: [64, 256, 1024, 4096, 16384, 65536], default: 1024 },
    { key: 'textureSize', label: 'Texture size', help: 'Edge of the square RGBA8 texture in texels. Bigger textures stop fitting in cache.', kind: 'int', min: 64, max: 2048, values: [64, 128, 256, 512, 1024, 2048], default: 256 },
    {
      key: 'overdraw',
      label: 'Overdraw',
      help: 'Nominal total triangle area as a multiple of the screen: bigger triangles, more hidden pixels tested and rejected by depth.',
      kind: 'choice',
      choices: [
        { value: 'low', label: 'Low (1x)' },
        { value: 'medium', label: 'Medium (3x)' },
        { value: 'high', label: 'High (8x)' },
      ],
      default: 'medium',
    },
  ],

  traits() {
    return { latencyWeight: 0.3, burstiness: 0.3 };
  },

  generateInput(cfg, seed) {
    const rng = makeRng(seed);
    const n = cfg.triangles;
    const W = cfg.width;
    const H = cfg.height;
    const S = cfg.textureSize;
    const depthComplexity = OVERDRAW[cfg.overdraw] ?? 3;
    // Mean area of a triangle with vertices on a circle of radius r is 3/(2 pi) r^2; the log-normal
    // size spread (sigma 0.5) multiplies the mean area by e^(2 sigma^2) = e^0.5.
    const r0 = Math.sqrt(((depthComplexity * W * H) / n) / ((3 / (2 * Math.PI)) * Math.exp(0.5)));
    const scene: Scene = {
      triangles: n,
      vx: new Float64Array(3 * n),
      vy: new Float64Array(3 * n),
      vz: new Float64Array(3 * n),
      viw: new Float64Array(3 * n),
      vu: new Float64Array(3 * n),
      vv: new Float64Array(3 * n),
      tint: new Float64Array(3 * n),
      texture: makeTexture(S, seed),
    };
    for (let t = 0; t < n; t++) {
      const r = r0 * Math.exp(0.5 * rng.normal());
      const cx = rng.next() * W;
      const cy = rng.next() * H;
      const a0 = rng.next() * 2 * Math.PI;
      const zc = 0.05 + 0.9 * rng.next();
      const wc = 1 + 4 * zc;
      const ub = rng.next();
      const vb = rng.next();
      const dens = 0.7 + 0.6 * rng.next();
      const phi = rng.next() * 2 * Math.PI;
      const cp = Math.cos(phi);
      const sp = Math.sin(phi);
      for (let k = 0; k < 3; k++) {
        const a = a0 + (k * 2 * Math.PI) / 3 + 0.6 * (rng.next() - 0.5);
        const x = Math.round((cx + r * Math.cos(a)) * SNAP) / SNAP;
        const y = Math.round((cy + r * Math.sin(a)) * SNAP) / SNAP;
        const i = 3 * t + k;
        scene.vx[i] = x;
        scene.vy[i] = y;
        scene.vz[i] = Math.min(0.999, Math.max(0.001, zc + 0.04 * (rng.next() - 0.5)));
        scene.viw[i] = 1 / (wc * (1 + 0.2 * (rng.next() - 0.5)));
        const dx = x - cx;
        const dy = y - cy;
        scene.vu[i] = ub + ((dx * cp - dy * sp) * dens) / S;
        scene.vv[i] = vb + ((dx * sp + dy * cp) * dens) / S;
      }
      const light = 0.35 + 0.65 * rng.next();
      for (let c = 0; c < 3; c++) scene.tint[3 * t + c] = light * (0.6 + 0.4 * rng.next());
    }
    return scene;
  },

  // The texture and triangle sizes are the same in the traced run; only the screen shrinks.
  traceStretch: () => 1,
  traceConfig(cfg) {
    const pixels = cfg.width * cfg.height;
    if (pixels <= TRACE_PIXELS) return cfg;
    const s = Math.sqrt(TRACE_PIXELS / pixels);
    const width = Math.max(16, Math.round(cfg.width * s));
    const height = Math.max(16, Math.round(cfg.height * s));
    // Same triangle size in pixels, so the same depth complexity and texel density.
    const triangles = Math.max(8, Math.round((cfg.triangles * width * height) / pixels));
    return { ...cfg, width, height, triangles };
  },

  run(scene, cfg, precision: Precision, probe: Probe) {
    const W = cfg.width;
    const H = cfg.height;
    const S = cfg.textureSize;
    const mask = S - 1;
    const f32 = precision === 'fp32';
    const eb = f32 ? 4 : 8;
    const conv = (a: Float64Array): Float64Array | Float32Array => (f32 ? Float32Array.from(a) : a);
    const vx = scene.vx;
    const vy = scene.vy;
    const vz = conv(scene.vz);
    const viw = conv(scene.viw);
    const vu = conv(scene.vu);
    const vv = conv(scene.vv);
    const tint = conv(scene.tint);
    const tex = scene.texture;
    const depth: Float32Array | Float64Array = f32 ? new Float32Array(W * H).fill(1) : new Float64Array(W * H).fill(1);
    const fb = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) fb.set(CLEAR, i * 4);

    const rVtx = probe.region('vertices', scene.triangles * 18 * eb);
    const rTex = probe.region('texture', S * S * 4);
    const rColor = probe.region('framebuffer', W * H * 4);
    const rDepth = probe.region('depth buffer', W * H * eb);

    const tilesX = Math.ceil(W / 16);
    const tilesY = Math.ceil(H / 16);
    const tileFlag = new Uint8Array(tilesX * tilesY);
    const flush = (y: number, x0: number, x1: number) => {
      const n = x1 - x0 + 1;
      probe.run(rColor, (y * W + x0) * 4, n * 4, 'ras');
      probe.run(rDepth, (y * W + x0) * eb, n * eb, 'ras');
    };

    for (let t = 0; t < scene.triangles; t++) {
      const b = 3 * t;
      let k1 = b + 1;
      let k2 = b + 2;
      const k0 = b;
      let x1 = vx[k1];
      let y1 = vy[k1];
      let x2 = vx[k2];
      let y2 = vy[k2];
      const x0 = vx[k0];
      const y0 = vy[k0];
      let area = (x1 - x0) * (y2 - y0) - (y1 - y0) * (x2 - x0);
      if (area < 0) {
        const tx = x1;
        x1 = x2;
        x2 = tx;
        const ty = y1;
        y1 = y2;
        y2 = ty;
        const tk = k1;
        k1 = k2;
        k2 = tk;
        area = -area;
      }
      if (probe.tracing) probe.run(rVtx, t * 18 * eb, 18 * eb, 'ras');
      probe.ops('ras', SETUP_RAS);
      probe.ops('fp', SETUP_FP);
      if (area === 0) continue;

      const minX = Math.max(0, Math.floor(Math.min(x0, x1, x2)));
      const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1, x2)));
      const minY = Math.max(0, Math.floor(Math.min(y0, y1, y2)));
      const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1, y2)));
      if (minX > maxX || minY > maxY) continue;

      // Edge equations E_i(p) = A_i (px - xa) + B_i (py - ya), anchored at a vertex of the edge.
      const A0 = y1 - y2;
      const B0 = x2 - x1;
      const A1 = y2 - y0;
      const B1 = x0 - x2;
      const A2 = y0 - y1;
      const B2 = x1 - x0;
      const invArea = 1 / area;
      const z0 = vz[k0];
      const z1 = vz[k1];
      const z2 = vz[k2];
      const w0 = viw[k0];
      const w1 = viw[k1];
      const w2 = viw[k2];
      const u0 = vu[k0] * w0;
      const u1 = vu[k1] * w1;
      const u2 = vu[k2] * w2;
      const v0 = vv[k0] * w0;
      const v1 = vv[k1] * w1;
      const v2 = vv[k2] * w2;
      const tr = tint[b];
      const tg = tint[b + 1];
      const tb = tint[b + 2];

      let rows = 0;
      let tests = 0;
      let inside = 0;
      let passed = 0;
      for (let y = minY; y <= maxY; y++) {
        rows++;
        const py = y + 0.5;
        let e0 = A0 * (minX + 0.5 - x1) + B0 * (py - y1);
        let e1 = A1 * (minX + 0.5 - x2) + B1 * (py - y2);
        let e2 = A2 * (minX + 0.5 - x0) + B2 * (py - y0);
        const rowBase = y * W;
        let xs = -1;
        let xe = -1;
        let runStart = -1;
        for (let x = minX; x <= maxX; x++) {
          tests++;
          if (e0 >= 0 && e1 >= 0 && e2 >= 0) {
            inside++;
            if (xs < 0) xs = x;
            xe = x;
            const l0 = e0 * invArea;
            const l1 = e1 * invArea;
            const l2 = e2 * invArea;
            const z = l0 * z0 + l1 * z1 + l2 * z2;
            const idx = rowBase + x;
            if (z < depth[idx]) {
              passed++;
              depth[idx] = z;
              // Perspective-correct: interpolate 1/w, u/w, v/w linearly, then divide.
              const r = 1 / (l0 * w0 + l1 * w1 + l2 * w2);
              const u = (l0 * u0 + l1 * u1 + l2 * u2) * r;
              const v = (l0 * v0 + l1 * v1 + l2 * v2) * r;
              // Bilinear sample with wrap-around addressing.
              const tu = u * S - 0.5;
              const tv = v * S - 0.5;
              const fx0 = Math.floor(tu);
              const fy0 = Math.floor(tv);
              const fx = tu - fx0;
              const fy = tv - fy0;
              const xa = fx0 & mask;
              const xb = (fx0 + 1) & mask;
              const ya = fy0 & mask;
              const yb = (fy0 + 1) & mask;
              const o00 = (ya * S + xa) * 4;
              const o10 = (ya * S + xb) * 4;
              const o01 = (yb * S + xa) * 4;
              const o11 = (yb * S + xb) * 4;
              const c00 = (1 - fx) * (1 - fy);
              const c10 = fx * (1 - fy);
              const c01 = (1 - fx) * fy;
              const c11 = fx * fy;
              const o = idx * 4;
              fb[o] = (tex[o00] * c00 + tex[o10] * c10 + tex[o01] * c01 + tex[o11] * c11) * tr;
              fb[o + 1] = (tex[o00 + 1] * c00 + tex[o10 + 1] * c10 + tex[o01 + 1] * c01 + tex[o11 + 1] * c11) * tg;
              fb[o + 2] = (tex[o00 + 2] * c00 + tex[o10 + 2] * c10 + tex[o01 + 2] * c01 + tex[o11 + 2] * c11) * tb;
              fb[o + 3] = 255;
              if (probe.tracing) {
                probe.touch(rTex, o00, 4, 'tex');
                probe.touch(rTex, o10, 4, 'tex');
                probe.touch(rTex, o01, 4, 'tex');
                probe.touch(rTex, o11, 4, 'tex');
                if (runStart < 0) runStart = x;
              }
            } else if (probe.tracing && runStart >= 0) {
              flush(y, runStart, x - 1);
              runStart = -1;
            }
          } else if (xs >= 0) {
            break; // left the triangle: the rest of the row cannot be inside
          }
          e0 += A0;
          e1 += A1;
          e2 += A2;
        }
        if (xs >= 0) {
          if (probe.tracing) {
            if (runStart >= 0) flush(y, runStart, xe);
            probe.run(rDepth, (rowBase + xs) * eb, (xe - xs + 1) * eb, 'ras');
          }
          const ty = (y >> 4) * tilesX;
          for (let tx = xs >> 4; tx <= xe >> 4; tx++) tileFlag[ty + tx] = 1;
        }
      }
      probe.ops('ras', ROW_RAS * rows + TEST_RAS * tests);
      probe.ops('fp', COVER_FP * inside + SHADE_FP * passed);
      probe.ops('alu', COVER_ALU * inside + SHADE_ALU * passed);
      probe.ops('tex', SHADE_TEX * passed);
      probe.branches(tests, inside);
      probe.branches(inside, passed);
    }
    let tiles = 0;
    for (let i = 0; i < tileFlag.length; i++) tiles += tileFlag[i];
    probe.tasks(tiles);
    probe.ilp(4);
    return fb;
  },

  reference(scene, cfg) {
    // Plain double-precision implementation: full barycentric division at every pixel,
    // no incremental stepping, no precomputed attribute products.
    const W = cfg.width;
    const H = cfg.height;
    const S = cfg.textureSize;
    const fb = new Uint8ClampedArray(W * H * 4);
    for (let i = 0; i < W * H; i++) fb.set(CLEAR, i * 4);
    const depth = new Float64Array(W * H).fill(1);
    const texel = (x: number, y: number, c: number) => scene.texture[((((y % S) + S) % S) * S + (((x % S) + S) % S)) * 4 + c];
    for (let t = 0; t < scene.triangles; t++) {
      const idx = [3 * t, 3 * t + 1, 3 * t + 2];
      const cross = (a: number, b: number, c: number) =>
        (scene.vx[b] - scene.vx[a]) * (scene.vy[c] - scene.vy[a]) - (scene.vy[b] - scene.vy[a]) * (scene.vx[c] - scene.vx[a]);
      let area = cross(idx[0], idx[1], idx[2]);
      if (area < 0) {
        idx.push(idx.splice(1, 1)[0]);
        area = -area;
      }
      if (area === 0) continue;
      const [a, b, c] = idx;
      const xs = [scene.vx[a], scene.vx[b], scene.vx[c]];
      const ys = [scene.vy[a], scene.vy[b], scene.vy[c]];
      const minX = Math.max(0, Math.floor(Math.min(...xs)));
      const maxX = Math.min(W - 1, Math.ceil(Math.max(...xs)));
      const minY = Math.max(0, Math.floor(Math.min(...ys)));
      const maxY = Math.min(H - 1, Math.ceil(Math.max(...ys)));
      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const px = x + 0.5;
          const py = y + 0.5;
          const e0 = (xs[2] - xs[1]) * (py - ys[1]) - (ys[2] - ys[1]) * (px - xs[1]);
          const e1 = (xs[0] - xs[2]) * (py - ys[2]) - (ys[0] - ys[2]) * (px - xs[2]);
          const e2 = (xs[1] - xs[0]) * (py - ys[0]) - (ys[1] - ys[0]) * (px - xs[0]);
          if (e0 < 0 || e1 < 0 || e2 < 0) continue;
          const bc = [e0 / area, e1 / area, e2 / area];
          const z = bc[0] * scene.vz[a] + bc[1] * scene.vz[b] + bc[2] * scene.vz[c];
          if (!(z < depth[y * W + x])) continue;
          depth[y * W + x] = z;
          const vs = [a, b, c];
          let den = 0;
          let un = 0;
          let vn = 0;
          for (let k = 0; k < 3; k++) {
            den += bc[k] * scene.viw[vs[k]];
            un += bc[k] * scene.viw[vs[k]] * scene.vu[vs[k]];
            vn += bc[k] * scene.viw[vs[k]] * scene.vv[vs[k]];
          }
          const tu = (un / den) * S - 0.5;
          const tv = (vn / den) * S - 0.5;
          const x0 = Math.floor(tu);
          const y0 = Math.floor(tv);
          const fx = tu - x0;
          const fy = tv - y0;
          for (let ch = 0; ch < 3; ch++) {
            const top = texel(x0, y0, ch) * (1 - fx) + texel(x0 + 1, y0, ch) * fx;
            const bottom = texel(x0, y0 + 1, ch) * (1 - fx) + texel(x0 + 1, y0 + 1, ch) * fx;
            fb[(y * W + x) * 4 + ch] = (top * (1 - fy) + bottom * fy) * scene.tint[3 * t + ch];
          }
          fb[(y * W + x) * 4 + 3] = 255;
        }
      }
    }
    return fb;
  },

  validate(output, reference): Validation {
    if (output.length !== reference.length) {
      return { pass: false, maxError: Infinity, meanError: Infinity, tolerance: 1, detail: 'Output has the wrong size.' };
    }
    const pixels = reference.length / 4;
    let badPixels = 0;
    let maxError = 0;
    let sum = 0;
    for (let p = 0; p < pixels; p++) {
      let bad = false;
      for (let c = 0; c < 4; c++) {
        const e = Math.abs(output[4 * p + c] - reference[4 * p + c]);
        if (e > maxError) maxError = e;
        sum += e;
        if (e > 1) bad = true;
      }
      if (bad) badPixels++;
    }
    const frac = pixels ? badPixels / pixels : 0;
    const pass = frac <= 0.001;
    return {
      pass,
      maxError,
      meanError: sum / Math.max(1, reference.length),
      tolerance: 1,
      detail: `${badPixels} of ${pixels} pixels (${(frac * 100).toFixed(3)}%) differ by more than 1 level; ${pass ? 'within' : 'exceeds'} 0.1%`,
    };
  },

  visual(_scene, output, cfg) {
    return {
      kind: 'scene',
      width: cfg.width,
      height: cfg.height,
      image: output,
      caption: `${cfg.triangles} textured triangles rendered at ${cfg.width} x ${cfg.height}.`,
    };
  },
};
