/**
 * Grid A* on the world's walkability grid. Pure: no DOM, no globals.
 * Tiles are addressed by integer (x, y); `walk[y * w + x]` is 1 when a character may stand there.
 */

export interface Grid {
  w: number;
  h: number;
  /** 1 = walkable, 0 = blocked. Row-major. */
  walk: Uint8Array;
}

export interface Pt {
  x: number;
  y: number;
}

export interface PathOpts {
  /**
   * Allow diagonal steps. Diagonals are corner-safe: a diagonal step is only taken when both
   * orthogonal neighbours it cuts past are walkable, so a body never clips a wall corner.
   */
  diagonal?: boolean;
  /** Give up after expanding this many nodes (default: every tile). */
  maxNodes?: number;
}

export function walkable(grid: Grid, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < grid.w && y < grid.h && grid.walk[y * grid.w + x] === 1;
}

const SQRT2 = Math.SQRT2;

/** Binary min-heap of node indices keyed by f-score. */
class Heap {
  private items: number[] = [];
  constructor(private readonly f: Float64Array) {}
  get size() { return this.items.length; }
  push(n: number) {
    const a = this.items, f = this.f;
    a.push(n);
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (f[a[p]!]! <= f[n]!) break;
      a[i] = a[p]!;
      i = p;
    }
    a[i] = n;
  }
  pop(): number {
    const a = this.items, f = this.f;
    const top = a[0]!;
    const last = a.pop()!;
    if (a.length > 0) {
      let i = 0;
      const n = a.length;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        let mv = last;
        if (l < n && f[a[l]!]! < f[mv]!) { m = l; mv = a[l]!; }
        if (r < n && f[a[r]!]! < f[mv]!) { m = r; mv = a[r]!; }
        if (m === i) break;
        a[i] = a[m]!;
        i = m;
      }
      a[i] = last;
    }
    return top;
  }
}

/**
 * Shortest path from `from` to `to`, inclusive of both ends. Returns null when either end is
 * blocked or no path exists. With `diagonal`, path cost counts diagonals as sqrt(2).
 */
export function findPath(grid: Grid, from: Pt, to: Pt, opts: PathOpts = {}): Pt[] | null {
  if (!walkable(grid, from.x, from.y) || !walkable(grid, to.x, to.y)) return null;
  const { w, h } = grid;
  const start = from.y * w + from.x;
  const goal = to.y * w + to.x;
  if (start === goal) return [{ x: from.x, y: from.y }];
  const diag = opts.diagonal ?? false;
  const maxNodes = opts.maxNodes ?? w * h;

  const gScore = new Float64Array(w * h).fill(Infinity);
  const fScore = new Float64Array(w * h).fill(Infinity);
  const came = new Int32Array(w * h).fill(-1);
  const closed = new Uint8Array(w * h);
  const heur = (n: number) => {
    const dx = Math.abs((n % w) - to.x), dy = Math.abs(((n / w) | 0) - to.y);
    return diag ? Math.max(dx, dy) + (SQRT2 - 1) * Math.min(dx, dy) : dx + dy;
  };
  gScore[start] = 0;
  fScore[start] = heur(start);
  const open = new Heap(fScore);
  open.push(start);
  let expanded = 0;

  // Neighbour order is fixed so results are deterministic.
  const ORTHO: Array<[number, number]> = [[0, -1], [1, 0], [0, 1], [-1, 0]];
  const DIAG: Array<[number, number]> = [[1, -1], [1, 1], [-1, 1], [-1, -1]];

  while (open.size > 0) {
    const cur = open.pop();
    if (closed[cur]) continue;
    if (cur === goal) break;
    closed[cur] = 1;
    if (++expanded > maxNodes) return null;
    const cx = cur % w, cy = (cur / w) | 0;
    const relax = (nx: number, ny: number, cost: number) => {
      const n = ny * w + nx;
      if (closed[n]) return;
      const g = gScore[cur]! + cost;
      if (g < gScore[n]!) {
        gScore[n] = g;
        fScore[n] = g + heur(n);
        came[n] = cur;
        open.push(n);
      }
    };
    for (const [dx, dy] of ORTHO) {
      const nx = cx + dx, ny = cy + dy;
      if (walkable(grid, nx, ny)) relax(nx, ny, 1);
    }
    if (diag) {
      for (const [dx, dy] of DIAG) {
        const nx = cx + dx, ny = cy + dy;
        if (walkable(grid, nx, ny) && walkable(grid, cx + dx, cy) && walkable(grid, cx, cy + dy)) relax(nx, ny, SQRT2);
      }
    }
  }
  if (came[goal] === -1) return null;
  const out: Pt[] = [];
  for (let n = goal; n !== -1; n = came[n]!) out.push({ x: n % w, y: (n / w) | 0 });
  out.reverse();
  return out;
}

/** Path cost (orthogonal 1, diagonal sqrt 2). */
export function pathCost(path: Pt[]): number {
  let c = 0;
  for (let i = 1; i < path.length; i++) {
    const a = path[i - 1]!, b = path[i]!;
    c += a.x !== b.x && a.y !== b.y ? SQRT2 : 1;
  }
  return c;
}

/** Breadth-first flood from a tile: distance in steps to every reachable tile, -1 elsewhere. */
export function flood(grid: Grid, from: Pt): Int32Array {
  const dist = new Int32Array(grid.w * grid.h).fill(-1);
  if (!walkable(grid, from.x, from.y)) return dist;
  const q: number[] = [from.y * grid.w + from.x];
  dist[q[0]!] = 0;
  for (let i = 0; i < q.length; i++) {
    const cur = q[i]!;
    const cx = cur % grid.w, cy = (cur / grid.w) | 0;
    for (const [dx, dy] of [[0, -1], [1, 0], [0, 1], [-1, 0]] as const) {
      const nx = cx + dx, ny = cy + dy;
      if (!walkable(grid, nx, ny)) continue;
      const n = ny * grid.w + nx;
      if (dist[n] !== -1) continue;
      dist[n] = dist[cur]! + 1;
      q.push(n);
    }
  }
  return dist;
}
