/**
 * Save / load: JSON serialisation with versioning and migrations, localStorage slots,
 * and shareable design codes. Pure TypeScript; browser storage is only touched lazily.
 */
import type { ActionResult, GameState } from './types';
import { SAVE_VERSION } from './types';
import type { GpuDesign } from '../sim/types';

const PREFIX = 'gpurace:';
const INDEX_KEY = `${PREFIX}index`;
const slotKey = (slot: string) => `${PREFIX}slot:${slot}`;
const MAX_SAVE_CHARS = 20_000_000;

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Migrations from version N to N + 1, keyed by N. Empty until the format first changes. */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const MIGRATIONS: Record<number, (old: any) => any> = {};

type Result<T> = ({ ok: true } & T) | { ok: false; error: string };

// ---------------------------------------------------------------------------
// Shape validation helpers. Each returns an error string or null.
// ---------------------------------------------------------------------------

type Json = unknown;
const isObj = (v: Json): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: Json): v is number => typeof v === 'number' && Number.isFinite(v);

function num(o: Record<string, unknown>, k: string, path: string): string | null {
  return isNum(o[k]) ? null : `${path}.${k} must be a finite number`;
}
function str(o: Record<string, unknown>, k: string, path: string): string | null {
  return typeof o[k] === 'string' ? null : `${path}.${k} must be a string`;
}
function bool(o: Record<string, unknown>, k: string, path: string): string | null {
  return typeof o[k] === 'boolean' ? null : `${path}.${k} must be a boolean`;
}
function arr(o: Record<string, unknown>, k: string, path: string): string | null {
  return Array.isArray(o[k]) ? null : `${path}.${k} must be an array`;
}
function obj(o: Record<string, unknown>, k: string, path: string): string | null {
  return isObj(o[k]) ? null : `${path}.${k} must be an object`;
}
function first(...checks: (string | null)[]): string | null {
  for (const c of checks) if (c) return c;
  return null;
}
function numRecord(v: Json, path: string, keys?: readonly string[]): string | null {
  if (!isObj(v)) return `${path} must be an object`;
  for (const k of keys ?? Object.keys(v)) if (!isNum(v[k])) return `${path}.${k} must be a finite number`;
  return null;
}
function strArray(v: Json, path: string): string | null {
  if (!Array.isArray(v)) return `${path} must be an array`;
  for (let i = 0; i < v.length; i++) if (typeof v[i] !== 'string') return `${path}[${i}] must be a string`;
  return null;
}

const BLOCK_KINDS = ['compute', 'fixed', 'cache', 'memctl', 'router', 'scheduler', 'clock', 'power'];
const UNIT_KEYS = ['alu', 'fp', 'vec', 'tex', 'bp'];
const FIXED_FNS = ['tex', 'rt', 'mat', 'ras'];
const ARBITRATIONS = ['fifo', 'roundrobin', 'priority'];
const POLICIES = ['static', 'roundrobin', 'worksteal', 'deadline', 'tiled'];
const SW_KEYS = ['shader', 'batch', 'hints', 'locality'];
const MAX_BLOCKS = 512;
const MAX_LINKS = 2048;

function oneOf(o: Record<string, unknown>, k: string, allowed: readonly string[], path: string): string | null {
  return typeof o[k] === 'string' && allowed.includes(o[k] as string)
    ? null
    : `${path}.${k} must be one of ${allowed.join(', ')}`;
}

function validateBlock(b: Json, path: string): string | null {
  if (!isObj(b)) return `${path} must be an object`;
  const base = first(
    str(b, 'id', path), oneOf(b, 'kind', BLOCK_KINDS, path),
    num(b, 'x', path), num(b, 'y', path), num(b, 'w', path), num(b, 'h', path),
  );
  if (base) return base;
  switch (b.kind) {
    case 'compute':
      return first(num(b, 'pipelineDepth', path), num(b, 'issueWidth', path), numRecord(b.units, `${path}.units`, UNIT_KEYS));
    case 'fixed':
      return first(oneOf(b, 'fn', FIXED_FNS, path), num(b, 'pipelineDepth', path));
    case 'cache':
      return first(num(b, 'assoc', path), num(b, 'lineBytes', path), str(b, 'cell', path));
    case 'router':
      return first(oneOf(b, 'arbitration', ARBITRATIONS, path), num(b, 'bufferDepth', path));
    case 'scheduler':
      return first(oneOf(b, 'policy', POLICIES, path), num(b, 'queueDepth', path));
    case 'clock':
      return first(str(b, 'tech', path), b.targetGHz === null || isNum(b.targetGHz) ? null : `${path}.targetGHz must be a number or null`);
    case 'power':
      return num(b, 'voltage', path);
    default:
      return null;
  }
}

/** Structural validation of a design. Does not clamp or judge ranges; the layout analyser does. */
export function validateDesign(d: Json, path = 'design'): string | null {
  if (!isObj(d)) return `${path} must be an object`;
  const top = first(
    str(d, 'name', path), num(d, 'dieW', path), num(d, 'dieH', path),
    arr(d, 'blocks', path), arr(d, 'links', path), obj(d, 'pkg', path), obj(d, 'software', path),
  );
  if (top) return top;
  const blocks = d.blocks as Json[];
  const links = d.links as Json[];
  if (blocks.length > MAX_BLOCKS) return `${path}.blocks has too many entries`;
  if (links.length > MAX_LINKS) return `${path}.links has too many entries`;
  for (let i = 0; i < blocks.length; i++) {
    const e = validateBlock(blocks[i], `${path}.blocks[${i}]`);
    if (e) return e;
  }
  for (let i = 0; i < links.length; i++) {
    const l = links[i];
    const p = `${path}.links[${i}]`;
    if (!isObj(l)) return `${p} must be an object`;
    const e = first(str(l, 'a', p), str(l, 'b', p), num(l, 'lanes', p), oneOf(l, 'medium', ['metal', 'optical'], p));
    if (e) return e;
  }
  const pkg = d.pkg as Record<string, unknown>;
  const pe = first(
    str(pkg, 'node', `${path}.pkg`), str(pkg, 'memory', `${path}.pkg`), num(pkg, 'memoryGB', `${path}.pkg`),
    str(pkg, 'cooler', `${path}.pkg`), num(pkg, 'vrmPhases', `${path}.pkg`), num(pkg, 'guardband', `${path}.pkg`),
    num(pkg, 'cacheRedundancy', `${path}.pkg`),
  );
  if (pe) return pe;
  const sw = d.software as Record<string, unknown>;
  return first(obj(sw, 'focus', `${path}.software`), numRecord(sw.focus, `${path}.software.focus`, SW_KEYS));
}

function validateProduct(p: Json, path: string): string | null {
  if (!isObj(p)) return `${path} must be an object`;
  const e = first(
    str(p, 'id', path), str(p, 'owner', path), str(p, 'name', path), str(p, 'status', path),
    num(p, 'orderedMonth', path), num(p, 'readyMonth', path), num(p, 'price', path),
    num(p, 'monthlyBuild', path), num(p, 'inventory', path), num(p, 'unitsSold', path), num(p, 'revenue', path),
    p.launchMonth === null || isNum(p.launchMonth) ? null : `${path}.launchMonth must be a number or null`,
    obj(p, 'spec', path), obj(p, 'lastSales', path),
    validateDesign(p.design, `${path}.design`),
  );
  if (e) return e;
  const spec = p.spec as Record<string, unknown>;
  return first(
    numRecord(spec.scores, `${path}.spec.scores`),
    num(spec, 'powerW', `${path}.spec`), num(spec, 'peakTempC', `${path}.spec`),
    num(spec, 'failureRate', `${path}.spec`), num(spec, 'compatibility', `${path}.spec`),
    num(spec, 'yield', `${path}.spec`), num(spec, 'unitCost', `${path}.spec`), str(spec, 'family', `${path}.spec`),
    numRecord(p.lastSales, `${path}.lastSales`),
  );
}

/** Validate the shape of a parsed save at the current version. */
export function validateState(s: Json): string | null {
  if (!isObj(s)) return 'Save data is not an object';
  const top = first(
    num(s, 'version', 'save'), num(s, 'seed', 'save'), num(s, 'month', 'save'), str(s, 'companyName', 'save'),
    num(s, 'cash', 'save'), num(s, 'reputation', 'save'), obj(s, 'staff', 'save'), obj(s, 'research', 'save'),
    arr(s, 'features', 'save'), arr(s, 'designs', 'save'), arr(s, 'products', 'save'), arr(s, 'rivals', 'save'),
    obj(s, 'maturity', 'save'), obj(s, 'records', 'save'), arr(s, 'news', 'save'), arr(s, 'finance', 'save'),
    num(s, 'nextId', 'save'), bool(s, 'gameOver', 'save'),
  );
  if (top) return top;
  const staff = s.staff as Record<string, unknown>;
  const research = s.research as Record<string, unknown>;
  const e = first(
    numRecord(staff, 'save.staff', ['engineers', 'researchers', 'driverDevs']),
    strArray(research.done, 'save.research.done'),
    research.active === null || typeof research.active === 'string' ? null : 'save.research.active must be a string or null',
    num(research, 'progress', 'save.research'),
    strArray(research.queue, 'save.research.queue'),
    strArray(s.features, 'save.features'),
    numRecord(s.maturity, 'save.maturity'),
  );
  if (e) return e;
  const designs = s.designs as Json[];
  for (let i = 0; i < designs.length; i++) {
    const d = designs[i];
    const p = `save.designs[${i}]`;
    if (!isObj(d)) return `${p} must be an object`;
    const de = first(str(d, 'id', p), num(d, 'createdMonth', p), num(d, 'updatedMonth', p), validateDesign(d.design, `${p}.design`));
    if (de) return de;
  }
  const products = s.products as Json[];
  for (let i = 0; i < products.length; i++) {
    const pe = validateProduct(products[i], `save.products[${i}]`);
    if (pe) return pe;
  }
  const rivals = s.rivals as Json[];
  for (let i = 0; i < rivals.length; i++) {
    const r = rivals[i];
    const p = `save.rivals[${i}]`;
    if (!isObj(r)) return `${p} must be an object`;
    const re = first(
      str(r, 'id', p), str(r, 'name', p), str(r, 'archetype', p), num(r, 'reputation', p),
      num(r, 'cash', p), num(r, 'nextLaunchMonth', p), num(r, 'generation', p),
    );
    if (re) return re;
  }
  for (const [k, v] of Object.entries(s.records as Record<string, unknown>)) {
    const p = `save.records.${k}`;
    if (!isObj(v)) return `${p} must be an object`;
    const re = first(str(v, 'key', p), num(v, 'value', p), str(v, 'holder', p), str(v, 'productName', p), num(v, 'month', p));
    if (re) return re;
  }
  const news = s.news as Json[];
  for (let i = 0; i < news.length; i++) {
    const nw = news[i];
    const p = `save.news[${i}]`;
    if (!isObj(nw)) return `${p} must be an object`;
    const ne = first(num(nw, 'month', p), str(nw, 'tone', p), str(nw, 'text', p));
    if (ne) return ne;
  }
  const finance = s.finance as Json[];
  for (let i = 0; i < finance.length; i++) {
    const f = finance[i];
    const p = `save.finance[${i}]`;
    if (!isObj(f)) return `${p} must be an object`;
    const fe = numRecord(f, p, ['month', 'revenue', 'production', 'salaries', 'research', 'oneOff', 'cash']);
    if (fe) return fe;
  }
  return null;
}

// ---------------------------------------------------------------------------
// Serialise / deserialise
// ---------------------------------------------------------------------------

export function serialize(state: GameState): string {
  return JSON.stringify({ ...state, version: SAVE_VERSION });
}

export function deserialize(text: string): Result<{ state: GameState }> {
  if (typeof text !== 'string' || text.length === 0) return { ok: false, error: 'The save is empty.' };
  if (text.length > MAX_SAVE_CHARS) return { ok: false, error: 'The save is too large to be real.' };
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: 'The save is not valid JSON (corrupt or truncated).' };
  }
  if (!isObj(data)) return { ok: false, error: 'The save is not a game save object.' };
  let version = data.version;
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    return { ok: false, error: 'The save has no valid version number.' };
  }
  if (version > SAVE_VERSION) {
    return {
      ok: false,
      error: `This save is from a newer version of the game (save version ${version}, this game reads up to ${SAVE_VERSION}). Update the game to open it.`,
    };
  }
  while (version < SAVE_VERSION) {
    const step = MIGRATIONS[version];
    if (!step) return { ok: false, error: `No migration exists from save version ${version}.` };
    try {
      data = step(data);
    } catch (e) {
      return { ok: false, error: `Migrating the save from version ${version} failed: ${(e as Error)?.message ?? e}` };
    }
    if (!isObj(data)) return { ok: false, error: `Migration from version ${version} produced invalid data.` };
    version++;
    data.version = version;
  }
  const bad = validateState(data);
  if (bad) return { ok: false, error: `The save is damaged: ${bad}.` };
  return { ok: true, state: data as unknown as GameState };
}

// ---------------------------------------------------------------------------
// Storage slots
// ---------------------------------------------------------------------------

function resolveStorage(storage?: StorageLike): StorageLike | null {
  if (storage) return storage;
  try {
    const ls = (globalThis as { localStorage?: StorageLike }).localStorage;
    return ls ?? null;
  } catch {
    return null;
  }
}

const validSlot = (slot: string) => typeof slot === 'string' && /^[A-Za-z0-9_-]{1,32}$/.test(slot);

function readIndex(st: StorageLike): string[] {
  try {
    const raw = st.getItem(INDEX_KEY);
    if (!raw) return [];
    const v = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string' && validSlot(s)) : [];
  } catch {
    return [];
  }
}
function writeIndex(st: StorageLike, slots: string[]): void {
  try {
    st.setItem(INDEX_KEY, JSON.stringify(slots));
  } catch {
    /* the index is a convenience; slots remain loadable by name */
  }
}

function describeError(e: unknown): string {
  const name = (e as { name?: string })?.name ?? '';
  if (/quota/i.test(name) || (e as { code?: number })?.code === 22 || (e as { code?: number })?.code === 1014) {
    return 'Browser storage is full. Delete an old save or free up space and try again.';
  }
  return `Could not write to browser storage: ${(e as Error)?.message ?? String(e)}`;
}

export function saveToStorage(state: GameState, slot = 'auto', storage?: StorageLike): ActionResult {
  if (!validSlot(slot)) return { ok: false, message: 'Invalid save slot name.' };
  const st = resolveStorage(storage);
  if (!st) return { ok: false, message: 'Browser storage is not available.' };
  let text: string;
  try {
    text = serialize(state);
  } catch (e) {
    return { ok: false, message: `Could not serialise the game: ${(e as Error)?.message ?? e}` };
  }
  try {
    st.setItem(slotKey(slot), text);
  } catch (e) {
    return { ok: false, message: describeError(e) };
  }
  const index = readIndex(st);
  if (!index.includes(slot)) writeIndex(st, [...index, slot]);
  return { ok: true };
}

export function loadFromStorage(slot = 'auto', storage?: StorageLike): Result<{ state: GameState }> {
  if (!validSlot(slot)) return { ok: false, error: 'Invalid save slot name.' };
  const st = resolveStorage(storage);
  if (!st) return { ok: false, error: 'Browser storage is not available.' };
  let raw: string | null;
  try {
    raw = st.getItem(slotKey(slot));
  } catch (e) {
    return { ok: false, error: `Could not read browser storage: ${(e as Error)?.message ?? e}` };
  }
  if (raw === null || raw === undefined) return { ok: false, error: `No save found in slot "${slot}".` };
  return deserialize(raw);
}

export interface SlotInfo {
  slot: string;
  /** False if the slot's data is corrupt or from a newer game. */
  ok: boolean;
  error?: string;
  companyName?: string;
  month?: number;
  cash?: number;
}

export function listSlots(storage?: StorageLike): SlotInfo[] {
  const st = resolveStorage(storage);
  if (!st) return [];
  const out: SlotInfo[] = [];
  for (const slot of readIndex(st)) {
    let raw: string | null = null;
    try {
      raw = st.getItem(slotKey(slot));
    } catch {
      raw = null;
    }
    if (raw === null || raw === undefined) continue;
    const r = deserialize(raw);
    out.push(
      r.ok
        ? { slot, ok: true, companyName: r.state.companyName, month: r.state.month, cash: r.state.cash }
        : { slot, ok: false, error: r.error },
    );
  }
  return out;
}

export function deleteSlot(slot: string, storage?: StorageLike): ActionResult {
  if (!validSlot(slot)) return { ok: false, message: 'Invalid save slot name.' };
  const st = resolveStorage(storage);
  if (!st) return { ok: false, message: 'Browser storage is not available.' };
  try {
    st.removeItem(slotKey(slot));
  } catch (e) {
    return { ok: false, message: `Could not delete the save: ${(e as Error)?.message ?? e}` };
  }
  const index = readIndex(st);
  if (index.includes(slot)) writeIndex(st, index.filter((s) => s !== slot));
  return { ok: true };
}

// ---------------------------------------------------------------------------
// Shareable design codes: "GR1." + base64url(JSON) + "." + 8 hex checksum
// ---------------------------------------------------------------------------

const CODE_PREFIX = 'GR1.';
const MAX_CODE_CHARS = 400_000;

function checksum(s: string): string {
  // FNV-1a, 32 bit.
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function toBase64Url(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function fromBase64Url(code: string): string {
  if (!/^[A-Za-z0-9_-]*$/.test(code)) throw new Error('bad characters');
  const pad = code.length % 4 === 0 ? '' : '='.repeat(4 - (code.length % 4));
  const bin = atob(code.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
}

export function exportDesign(design: GpuDesign): string {
  const body = toBase64Url(JSON.stringify(design));
  return `${CODE_PREFIX}${body}.${checksum(body)}`;
}

export function importDesign(code: string): Result<{ design: GpuDesign }> {
  if (typeof code !== 'string') return { ok: false, error: 'The design code must be text.' };
  const text = code.trim();
  if (!text.startsWith(CODE_PREFIX)) return { ok: false, error: 'This is not a gpuRace design code (it should start with "GR1.").' };
  if (text.length > MAX_CODE_CHARS) return { ok: false, error: 'The design code is too long.' };
  const rest = text.slice(CODE_PREFIX.length);
  const dot = rest.lastIndexOf('.');
  if (dot < 0) return { ok: false, error: 'The design code is incomplete (missing checksum).' };
  const body = rest.slice(0, dot);
  if (checksum(body) !== rest.slice(dot + 1)) {
    return { ok: false, error: 'The design code is damaged or has been edited (checksum mismatch).' };
  }
  let json: unknown;
  try {
    json = JSON.parse(fromBase64Url(body));
  } catch {
    return { ok: false, error: 'The design code could not be decoded.' };
  }
  const bad = validateDesign(json);
  if (bad) return { ok: false, error: `The design code is not a valid design: ${bad}.` };
  return { ok: true, design: json as GpuDesign };
}
