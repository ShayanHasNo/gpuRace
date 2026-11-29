/**
 * Ray tracing a triangle soup through a bounding-volume hierarchy.
 *
 * The BVH (median split on the widest centroid axis, depth-first node order, leaves of up to
 * two triangles stored contiguously) is built once in generateInput and is not part of the
 * measured run. run() casts one primary ray per pixel with stack traversal, optionally
 * followed by mirror bounces.
 *
 * Checking: the reference intersects rays with EVERY triangle in double precision (a different
 * intersection formulation from the one run() uses). That costs primitives x rays tests, so
 * the reference is evaluated on an evenly spaced subset of the primary rays sized to stay at
 * or below 4e7 triangle tests (at least 32 rays, all rays when the scene is small). Only the
 * primary hit/miss and nearest-hit distance are compared; bounce paths use the same traversal
 * and shading code but are not independently checked.
 *
 * Precision model: node bounds and triangle data are stored in the working format; the ray
 * arithmetic is carried out in double on those stored values.
 */
import type { Precision } from '../../sim/types';
import { makeRng } from '../../sim/rng';
import { BYTES, relativeTolerance } from '../precision';
import type { Probe, RealWorkload, Validation } from '../types';

interface Cfg extends Record<string, number | string> {
  primitives: number;
  width: number;
  height: number;
  bounces: number;
}

interface Scene {
  primitives: number;
  nodeCount: number;
  /** 6 per node: min xyz, max xyz. */
  bounds: Float64Array;
  /** Leaf: first primitive slot. Inner: right child (the left child is the next node). */
  nodeA: Int32Array;
  /** Leaf: primitive count (> 0). Inner: -(axis + 1). */
  nodeB: Int32Array;
  /** 9 per primitive slot: v0, edge1, edge2. Slots are in leaf order. */
  prims: Float64Array;
  /** Original triangle number of each slot (drives the colour). */
  orig: Int32Array;
}

interface Output {
  /** Primary hit distance per pixel, -1 for a miss. NaN where the reference did not check. */
  t: Float64Array;
  image: Uint8ClampedArray;
}

const LEAF = 2;
const PAD = 1e-5;
const TMIN = 1e-7;
const BOUNCE_OFFSET = 1e-4;
const MIRROR = 0.35;
const REF_TESTS = 4e7;
const REF_MIN_RAYS = 32;
const TRACE_PRIMS = 32768;
const TRACE_RAYS = 4096;
const CAM_Z = -3.2;
const TAN_HALF_FOV = Math.tan((22.5 * Math.PI) / 180);
const LIGHT = (() => {
  const l = [0.5, 0.8, -0.6];
  const n = Math.hypot(l[0], l[1], l[2]);
  return [l[0] / n, l[1] / n, l[2] / n];
})();

/** Operation costs. An 'rt' op is one traversal step unit: 3 slab pairs plus pop/decode/push. */
const RT_PER_VISIT = 6;
const ALU_PER_VISIT = 2;
/** Moller-Trumbore by stages: determinant, u, then v and t. */
const TRI_FP_DET = 9;
const TRI_FP_U = 8;
const TRI_FP_VT = 18;
const RAYGEN_FP = 20;
const SHADE_FP = 30;
const SHADE_ALU = 6;
const BOUNCE_FP = 20;
const SKY_FP = 6;

const idHash = (id: number): number => {
  let h = Math.imul(id + 1, 0x9e3779b1);
  h ^= h >>> 15;
  h = Math.imul(h, 0x85ebca6b);
  h ^= h >>> 13;
  return h >>> 0;
};

// ---------------------------------------------------------------------------------------------
// BVH construction
// ---------------------------------------------------------------------------------------------

/** Rearrange idx[lo, hi) so that idx[k] holds the element sorted position k would hold (by key). */
function select(idx: Int32Array, key: Float64Array, axis: number, lo: number, hi: number, k: number): void {
  let l = lo;
  let r = hi - 1;
  while (l < r) {
    const pivot = key[3 * idx[(l + r) >> 1] + axis];
    let i = l;
    let j = r;
    while (i <= j) {
      while (key[3 * idx[i] + axis] < pivot) i++;
      while (key[3 * idx[j] + axis] > pivot) j--;
      if (i <= j) {
        const t = idx[i];
        idx[i] = idx[j];
        idx[j] = t;
        i++;
        j--;
      }
    }
    if (k <= j) r = j;
    else if (k >= i) l = i;
    else break;
  }
}

function buildScene(cfg: Cfg, seed: number): Scene {
  const rng = makeRng(seed);
  const n = cfg.primitives;
  // Random triangles whose size keeps a ray through the unit-ish cube crossing a few of them.
  const size = 10 / Math.sqrt(n);
  const tri = new Float64Array(9 * n);
  const cen = new Float64Array(3 * n);
  for (let i = 0; i < n; i++) {
    const cx = rng.next() * 2 - 1;
    const cy = rng.next() * 2 - 1;
    const cz = rng.next() * 2 - 1;
    for (let k = 0; k < 3; k++) {
      tri[9 * i + 3 * k] = cx + size * (rng.next() - 0.5);
      tri[9 * i + 3 * k + 1] = cy + size * (rng.next() - 0.5);
      tri[9 * i + 3 * k + 2] = cz + size * (rng.next() - 0.5);
    }
    for (let a = 0; a < 3; a++) cen[3 * i + a] = (tri[9 * i + a] + tri[9 * i + 3 + a] + tri[9 * i + 6 + a]) / 3;
  }
  const idx = new Int32Array(n);
  for (let i = 0; i < n; i++) idx[i] = i;

  let cap = Math.max(16, Math.ceil(n * 1.5));
  let bounds = new Float64Array(cap * 6);
  let nodeA = new Int32Array(cap);
  let nodeB = new Int32Array(cap);
  let count = 0;
  const grow = () => {
    cap *= 2;
    const nb = new Float64Array(cap * 6);
    nb.set(bounds);
    bounds = nb;
    const na = new Int32Array(cap);
    na.set(nodeA);
    nodeA = na;
    const nbb = new Int32Array(cap);
    nbb.set(nodeB);
    nodeB = nbb;
  };

  // Explicit stack of (start, end, parent whose right-child pointer this node fills).
  const stack: number[] = [0, n, -1];
  while (stack.length) {
    const parent = stack.pop() as number;
    const end = stack.pop() as number;
    const start = stack.pop() as number;
    if (count === cap) grow();
    const node = count++;
    if (parent >= 0) nodeA[parent] = node;
    let x0 = Infinity;
    let y0 = Infinity;
    let z0 = Infinity;
    let x1 = -Infinity;
    let y1 = -Infinity;
    let z1 = -Infinity;
    let cx0 = Infinity;
    let cy0 = Infinity;
    let cz0 = Infinity;
    let cx1 = -Infinity;
    let cy1 = -Infinity;
    let cz1 = -Infinity;
    for (let s = start; s < end; s++) {
      const id = idx[s];
      for (let k = 0; k < 3; k++) {
        const o = 9 * id + 3 * k;
        if (tri[o] < x0) x0 = tri[o];
        if (tri[o] > x1) x1 = tri[o];
        if (tri[o + 1] < y0) y0 = tri[o + 1];
        if (tri[o + 1] > y1) y1 = tri[o + 1];
        if (tri[o + 2] < z0) z0 = tri[o + 2];
        if (tri[o + 2] > z1) z1 = tri[o + 2];
      }
      const c = 3 * id;
      if (cen[c] < cx0) cx0 = cen[c];
      if (cen[c] > cx1) cx1 = cen[c];
      if (cen[c + 1] < cy0) cy0 = cen[c + 1];
      if (cen[c + 1] > cy1) cy1 = cen[c + 1];
      if (cen[c + 2] < cz0) cz0 = cen[c + 2];
      if (cen[c + 2] > cz1) cz1 = cen[c + 2];
    }
    const b = node * 6;
    bounds[b] = x0 - PAD;
    bounds[b + 1] = y0 - PAD;
    bounds[b + 2] = z0 - PAD;
    bounds[b + 3] = x1 + PAD;
    bounds[b + 4] = y1 + PAD;
    bounds[b + 5] = z1 + PAD;
    const ex = cx1 - cx0;
    const ey = cy1 - cy0;
    const ez = cz1 - cz0;
    const extent = Math.max(ex, ey, ez);
    if (end - start <= LEAF || extent <= 0) {
      nodeA[node] = start;
      nodeB[node] = end - start;
      continue;
    }
    const axis = ex >= ey && ex >= ez ? 0 : ey >= ez ? 1 : 2;
    const mid = (start + end) >> 1;
    select(idx, cen, axis, start, end, mid);
    nodeB[node] = -(axis + 1);
    stack.push(mid, end, node); // right, popped later
    stack.push(start, mid, -1); // left, popped next: lands at node + 1
  }

  const prims = new Float64Array(9 * n);
  for (let s = 0; s < n; s++) {
    const o = 9 * idx[s];
    for (let a = 0; a < 3; a++) {
      prims[9 * s + a] = tri[o + a];
      prims[9 * s + 3 + a] = tri[o + 3 + a] - tri[o + a];
      prims[9 * s + 6 + a] = tri[o + 6 + a] - tri[o + a];
    }
  }
  return {
    primitives: n,
    nodeCount: count,
    bounds: bounds.slice(0, count * 6),
    nodeA: nodeA.slice(0, count),
    nodeB: nodeB.slice(0, count),
    prims,
    orig: idx,
  };
}

/** Primary ray direction for pixel p (unit length). Shared formula; each side evaluates it itself. */
function primaryDir(p: number, W: number, H: number, out: Float64Array): void {
  const x = p % W;
  const y = (p - x) / W;
  const dx = (2 * ((x + 0.5) / W) - 1) * TAN_HALF_FOV * (W / H);
  const dy = (1 - 2 * ((y + 0.5) / H)) * TAN_HALF_FOV;
  const inv = 1 / Math.sqrt(dx * dx + dy * dy + 1);
  out[0] = dx * inv;
  out[1] = dy * inv;
  out[2] = inv;
}

/** Evenly spaced pixels the reference checks. */
function checkedPixels(cfg: Cfg): number[] {
  const px = cfg.width * cfg.height;
  const m = Math.min(px, Math.max(REF_MIN_RAYS, Math.floor(REF_TESTS / cfg.primitives)));
  const out: number[] = [];
  for (let k = 0; k < m; k++) out.push(Math.floor((k * px) / m));
  return out;
}

export const raytrace: RealWorkload<Cfg, Scene, Output> = {
  id: 'raytrace',
  name: 'Ray tracing',
  family: 'graphics',
  version: 1,
  description:
    'Traces rays through a bounding-volume hierarchy over a triangle soup, with optional mirror bounces. Node visits chase pointers through a tree in memory order that rays do not follow, so it stresses ray-traversal hardware and cache latency.',
  unit: 'frame',
  floatingPoint: true,
  precisions: ['fp32', 'fp64'],
  params: [
    {
      key: 'primitives',
      label: 'Triangles',
      help: 'Triangles in the scene. The tree grows with them, and with it the memory a ray walks through. Building the tree is not timed, but large scenes take a while to set up.',
      kind: 'int',
      min: 256,
      max: 1 << 20,
      values: [256, 1024, 4096, 16384, 65536, 262144, 1 << 20],
      default: 4096,
    },
    { key: 'width', label: 'Width', help: 'Image width in pixels (one primary ray per pixel).', kind: 'int', values: [16, 32, 48, 64, 96, 128, 192, 256, 320, 512], default: 64 },
    { key: 'height', label: 'Height', help: 'Image height in pixels.', kind: 'int', values: [16, 24, 32, 48, 64, 96, 128, 192, 240, 384], default: 48 },
    { key: 'bounces', label: 'Bounces', help: 'Mirror reflections followed after the primary hit. Each one is a less coherent ray.', kind: 'int', min: 0, max: 2, values: [0, 1, 2], default: 1 },
  ],

  traits() {
    return { burstiness: 0.4, latencyWeight: 0.2 };
  },

  generateInput(cfg, seed) {
    return buildScene(cfg, seed);
  },

  // Reuse distances follow the size of the tree, not the number of rays.
  traceStretch: (cfg, traced) => cfg.primitives / traced.primitives,
  traceConfig(cfg) {
    const rays = Math.floor(TRACE_RAYS / (1 + cfg.bounces));
    const px = cfg.width * cfg.height;
    if (cfg.primitives <= TRACE_PRIMS && px <= rays) return cfg;
    const s = px > rays ? Math.sqrt(rays / px) : 1;
    return {
      ...cfg,
      primitives: Math.min(cfg.primitives, TRACE_PRIMS),
      width: Math.max(8, Math.round(cfg.width * s)),
      height: Math.max(8, Math.round(cfg.height * s)),
    };
  },

  run(scene, cfg, precision: Precision, probe: Probe) {
    const W = cfg.width;
    const H = cfg.height;
    const px = W * H;
    const f32 = precision === 'fp32';
    const eb = BYTES[precision];
    const bounds = f32 ? Float32Array.from(scene.bounds) : scene.bounds;
    const prims = f32 ? Float32Array.from(scene.prims) : scene.prims;
    const { nodeA, nodeB, orig } = scene;
    const nodeBytes = 6 * eb + 8;
    const primBytes = 9 * eb;
    const rNodes = probe.region('bvh nodes', scene.nodeCount * nodeBytes);
    const rPrims = probe.region('triangles', scene.primitives * primBytes);
    const rImage = probe.region('image', px * 4);
    const stack = new Int32Array(128);

    // Results and counters of one traversal, kept in outer variables to stay allocation-free.
    let hitT = 0;
    let hitSlot = -1;
    let visits = 0;
    let boxHits = 0;
    let tests = 0;
    let triHits = 0;
    let triFp = 0;

    const traceRay = (ox: number, oy: number, oz: number, dx: number, dy: number, dz: number) => {
      if (Math.abs(dx) < 1e-12) dx = dx < 0 ? -1e-12 : 1e-12;
      if (Math.abs(dy) < 1e-12) dy = dy < 0 ? -1e-12 : 1e-12;
      if (Math.abs(dz) < 1e-12) dz = dz < 0 ? -1e-12 : 1e-12;
      const ix = 1 / dx;
      const iy = 1 / dy;
      const iz = 1 / dz;
      let closest = Infinity;
      hitSlot = -1;
      let sp = 0;
      stack[sp++] = 0;
      while (sp > 0) {
        const node = stack[--sp];
        visits++;
        if (probe.tracing) probe.touch(rNodes, node * nodeBytes, nodeBytes, 'rt');
        const b = node * 6;
        let ta = (bounds[b] - ox) * ix;
        let tb = (bounds[b + 3] - ox) * ix;
        let tmin = ta < tb ? ta : tb;
        let tmax = ta < tb ? tb : ta;
        ta = (bounds[b + 1] - oy) * iy;
        tb = (bounds[b + 4] - oy) * iy;
        let lo = ta < tb ? ta : tb;
        let hi = ta < tb ? tb : ta;
        if (lo > tmin) tmin = lo;
        if (hi < tmax) tmax = hi;
        ta = (bounds[b + 2] - oz) * iz;
        tb = (bounds[b + 5] - oz) * iz;
        lo = ta < tb ? ta : tb;
        hi = ta < tb ? tb : ta;
        if (lo > tmin) tmin = lo;
        if (hi < tmax) tmax = hi;
        if (tmax < tmin || tmax < TMIN || tmin > closest) continue;
        boxHits++;
        const cnt = nodeB[node];
        if (cnt > 0) {
          const first = nodeA[node];
          for (let s = first; s < first + cnt; s++) {
            tests++;
            const o = 9 * s;
            if (probe.tracing) probe.touch(rPrims, s * primBytes, primBytes, 'fp');
            const e1x = prims[o + 3];
            const e1y = prims[o + 4];
            const e1z = prims[o + 5];
            const e2x = prims[o + 6];
            const e2y = prims[o + 7];
            const e2z = prims[o + 8];
            const pvx = dy * e2z - dz * e2y;
            const pvy = dz * e2x - dx * e2z;
            const pvz = dx * e2y - dy * e2x;
            const det = e1x * pvx + e1y * pvy + e1z * pvz;
            triFp += TRI_FP_DET;
            if (det < 1e-14 && det > -1e-14) continue;
            const inv = 1 / det;
            const tx = ox - prims[o];
            const ty = oy - prims[o + 1];
            const tz = oz - prims[o + 2];
            const u = (tx * pvx + ty * pvy + tz * pvz) * inv;
            triFp += TRI_FP_U;
            if (u < 0 || u > 1) continue;
            const qx = ty * e1z - tz * e1y;
            const qy = tz * e1x - tx * e1z;
            const qz = tx * e1y - ty * e1x;
            const v = (dx * qx + dy * qy + dz * qz) * inv;
            triFp += TRI_FP_VT;
            if (v < 0 || u + v > 1) continue;
            const t = (e2x * qx + e2y * qy + e2z * qz) * inv;
            if (t > TMIN && t < closest) {
              closest = t;
              hitSlot = s;
              triHits++;
            }
          }
        } else {
          const axis = -cnt - 1;
          const neg = axis === 0 ? dx < 0 : axis === 1 ? dy < 0 : dz < 0;
          // Push the far child first so the near one is visited next.
          if (neg) {
            stack[sp++] = node + 1;
            stack[sp++] = nodeA[node];
          } else {
            stack[sp++] = nodeA[node];
            stack[sp++] = node + 1;
          }
        }
      }
      hitT = closest;
    };

    const out: Output = { t: new Float64Array(px), image: new Uint8ClampedArray(px * 4) };
    const dir = new Float64Array(3);
    for (let p = 0; p < px; p++) {
      primaryDir(p, W, H, dir);
      let ox = 0;
      let oy = 0;
      let oz = CAM_Z;
      let dx = dir[0];
      let dy = dir[1];
      let dz = dir[2];
      let weight = 1;
      let cr = 0;
      let cg = 0;
      let cb = 0;
      let fp = RAYGEN_FP;
      let alu = 0;
      for (let bounce = 0; bounce <= cfg.bounces; bounce++) {
        visits = 0;
        boxHits = 0;
        tests = 0;
        triHits = 0;
        triFp = 0;
        traceRay(ox, oy, oz, dx, dy, dz);
        probe.ops('rt', RT_PER_VISIT * visits);
        alu += ALU_PER_VISIT * visits;
        fp += triFp;
        probe.branches(visits + tests, boxHits + triHits);
        if (bounce === 0) out.t[p] = hitSlot >= 0 ? hitT : -1;
        if (hitSlot < 0) {
          const k = 0.5 * (dy + 1);
          cr += weight * (0.6 + 0.4 * k);
          cg += weight * (0.7 + 0.3 * k);
          cb += weight * 1;
          fp += SKY_FP;
          break;
        }
        // Shade: face normal toward the ray, diffuse light, colour from the triangle's number.
        const o = 9 * hitSlot;
        const e1x = prims[o + 3];
        const e1y = prims[o + 4];
        const e1z = prims[o + 5];
        const e2x = prims[o + 6];
        const e2y = prims[o + 7];
        const e2z = prims[o + 8];
        let nx = e1y * e2z - e1z * e2y;
        let ny = e1z * e2x - e1x * e2z;
        let nz = e1x * e2y - e1y * e2x;
        const nl = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx *= nl;
        ny *= nl;
        nz *= nl;
        if (nx * dx + ny * dy + nz * dz > 0) {
          nx = -nx;
          ny = -ny;
          nz = -nz;
        }
        const diffuse = 0.2 + 0.8 * Math.max(0, nx * LIGHT[0] + ny * LIGHT[1] + nz * LIGHT[2]);
        const h = idHash(orig[hitSlot]);
        const last = bounce === cfg.bounces;
        const share = last ? weight : weight * (1 - MIRROR);
        cr += share * diffuse * (0.3 + 0.7 * ((h & 255) / 255));
        cg += share * diffuse * (0.3 + 0.7 * (((h >>> 8) & 255) / 255));
        cb += share * diffuse * (0.3 + 0.7 * (((h >>> 16) & 255) / 255));
        fp += SHADE_FP;
        alu += SHADE_ALU;
        if (last) break;
        // Mirror bounce from the hit point.
        const dn = dx * nx + dy * ny + dz * nz;
        ox += dx * hitT + nx * BOUNCE_OFFSET;
        oy += dy * hitT + ny * BOUNCE_OFFSET;
        oz += dz * hitT + nz * BOUNCE_OFFSET;
        dx -= 2 * dn * nx;
        dy -= 2 * dn * ny;
        dz -= 2 * dn * nz;
        weight *= MIRROR;
        fp += BOUNCE_FP;
      }
      probe.ops('fp', fp);
      probe.ops('alu', alu);
      out.image[4 * p] = cr * 255;
      out.image[4 * p + 1] = cg * 255;
      out.image[4 * p + 2] = cb * 255;
      out.image[4 * p + 3] = 255;
      if (probe.tracing) probe.run(rImage, 4 * p, 4, 'fp');
    }
    probe.tasks(px);
    probe.ilp(2);
    return out;
  },

  reference(scene, cfg) {
    const W = cfg.width;
    const H = cfg.height;
    const t = new Float64Array(W * H).fill(NaN);
    const dir = new Float64Array(3);
    const P = scene.prims;
    for (const p of checkedPixels(cfg)) {
      primaryDir(p, W, H, dir);
      const dx = dir[0];
      const dy = dir[1];
      const dz = dir[2];
      let best = Infinity;
      for (let s = 0; s < scene.primitives; s++) {
        // Plane intersection, then three same-side edge tests against the plane normal.
        const o = 9 * s;
        const e1x = P[o + 3];
        const e1y = P[o + 4];
        const e1z = P[o + 5];
        const e2x = P[o + 6];
        const e2y = P[o + 7];
        const e2z = P[o + 8];
        const nx = e1y * e2z - e1z * e2y;
        const ny = e1z * e2x - e1x * e2z;
        const nz = e1x * e2y - e1y * e2x;
        const denom = nx * dx + ny * dy + nz * dz;
        if (Math.abs(denom) < 1e-14) continue;
        const tt = (nx * (P[o] - 0) + ny * (P[o + 1] - 0) + nz * (P[o + 2] - CAM_Z)) / denom;
        if (!(tt > TMIN) || tt >= best) continue;
        const hx = tt * dx;
        const hy = tt * dy;
        const hz = CAM_Z + tt * dz;
        // Vertices v0, v1 = v0 + e1, v2 = v0 + e2.
        const v0x = P[o];
        const v0y = P[o + 1];
        const v0z = P[o + 2];
        const v1x = v0x + e1x;
        const v1y = v0y + e1y;
        const v1z = v0z + e1z;
        const v2x = v0x + e2x;
        const v2y = v0y + e2y;
        const v2z = v0z + e2z;
        const s0 = ((v1y - v0y) * (hz - v0z) - (v1z - v0z) * (hy - v0y)) * nx + ((v1z - v0z) * (hx - v0x) - (v1x - v0x) * (hz - v0z)) * ny + ((v1x - v0x) * (hy - v0y) - (v1y - v0y) * (hx - v0x)) * nz;
        if (s0 < 0) continue;
        const s1 = ((v2y - v1y) * (hz - v1z) - (v2z - v1z) * (hy - v1y)) * nx + ((v2z - v1z) * (hx - v1x) - (v2x - v1x) * (hz - v1z)) * ny + ((v2x - v1x) * (hy - v1y) - (v2y - v1y) * (hx - v1x)) * nz;
        if (s1 < 0) continue;
        const s2 = ((v0y - v2y) * (hz - v2z) - (v0z - v2z) * (hy - v2y)) * nx + ((v0z - v2z) * (hx - v2x) - (v0x - v2x) * (hz - v2z)) * ny + ((v0x - v2x) * (hy - v2y) - (v0y - v2y) * (hx - v2x)) * nz;
        if (s2 >= 0) best = tt;
      }
      t[p] = Number.isFinite(best) ? best : -1;
    }
    return { t, image: new Uint8ClampedArray(0) };
  },

  validate(output, reference, precision): Validation {
    if (output.t.length !== reference.t.length) {
      return { pass: false, maxError: Infinity, meanError: Infinity, tolerance: 0, detail: 'Output has the wrong size.' };
    }
    let checked = 0;
    let peak = 0;
    for (let i = 0; i < reference.t.length; i++) {
      if (!Number.isNaN(reference.t[i])) {
        checked++;
        if (reference.t[i] > peak) peak = reference.t[i];
      }
    }
    peak = Math.max(peak, 1);
    const tolerance = relativeTolerance(precision, 256) * peak;
    let bad = 0;
    let missing = 0;
    let maxError = 0;
    let sum = 0;
    for (let i = 0; i < reference.t.length; i++) {
      const r = reference.t[i];
      if (Number.isNaN(r)) continue;
      const o = output.t[i];
      const hitO = o >= 0;
      const hitR = r >= 0;
      let e: number;
      if (hitO !== hitR || !Number.isFinite(o)) {
        e = peak;
        missing++;
        bad++;
      } else {
        e = hitO ? Math.abs(o - r) : 0;
        if (e > tolerance) bad++;
      }
      if (e > maxError) maxError = e;
      sum += e;
    }
    const allowed = precision === 'fp64' ? 0 : Math.max(1, Math.ceil(0.005 * checked));
    const pass = bad <= allowed;
    return {
      pass,
      maxError,
      meanError: checked ? sum / checked : 0,
      tolerance,
      detail: `${checked} rays checked against brute force: ${bad} disagree (${missing} on hit/miss), ${allowed} allowed; max distance error ${maxError.toExponential(2)}`,
    };
  },

  visual(_scene, output, cfg) {
    return {
      kind: 'scene',
      width: cfg.width,
      height: cfg.height,
      image: output.image,
      caption: `${cfg.primitives} triangles ray traced at ${cfg.width} x ${cfg.height}, ${cfg.bounces} bounce${cfg.bounces === 1 ? '' : 's'}.`,
    };
  },
};
