import { afterEach, describe, expect, it } from 'vitest';
import {
  MIGRATIONS,
  deleteSlot,
  deserialize,
  exportDesign,
  importDesign,
  listSlots,
  loadFromStorage,
  saveToStorage,
  serialize,
} from '../src/game/save';
import { SAVE_VERSION, type GameState } from '../src/game/types';
import { starterDesign } from '../src/sim/presets';
import { clone } from './helpers';

function makeState(): GameState {
  const design = starterDesign();
  return {
    version: SAVE_VERSION,
    seed: 42,
    month: 17,
    companyName: 'Voxel Dynamics ☃',
    cash: 1.25e6,
    reputation: 12.5,
    staff: { engineers: 3, researchers: 2, driverDevs: 1 },
    research: { done: ['a', 'b'], active: 'c', progress: 120, queue: ['d'] },
    features: ['node:n250', 'block:router'],
    designs: [{ id: 'd1', design, createdMonth: 1, updatedMonth: 5 }],
    products: [
      {
        id: 'p1', owner: 'player', name: 'Mk I', design, status: 'selling', orderedMonth: 2, readyMonth: 6,
        launchMonth: 7, price: 199, monthlyBuild: 1000, inventory: 50, unitsSold: 300, revenue: 59700,
        spec: { scores: { raster: 321.5 }, powerW: 12, peakTempC: 70, failureRate: 0.02, compatibility: 0.8, yield: 0.6, unitCost: 60, family: 'f1' },
        lastSales: { gamer: 12 },
      },
    ],
    rivals: [{ id: 'r1', name: 'Rival', philosophy: 'x', archetype: 'brute', reputation: 10, cash: 5e6, nextLaunchMonth: 20, generation: 1 }],
    maturity: { f1: 0.4 },
    records: { 'score:raster': { key: 'score:raster', value: 321.5, holder: 'player', productName: 'Mk I', month: 7 } },
    news: [{ month: 3, tone: 'good', text: 'Hello' }],
    finance: [{ month: 3, revenue: 1, production: 2, salaries: 3, research: 4, oneOff: 5, cash: 6 }],
    nextId: 9,
    gameOver: false,
  };
}

/** In-memory Storage fake. */
function fakeStorage(opts: { quotaBytes?: number } = {}) {
  const m = new Map<string, string>();
  return {
    map: m,
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => {
      if (opts.quotaBytes !== undefined) {
        let used = 0;
        for (const [kk, vv] of m) if (kk !== k) used += kk.length + vv.length;
        if (used + k.length + v.length > opts.quotaBytes) {
          const e = new Error('The quota has been exceeded.');
          e.name = 'QuotaExceededError';
          throw e;
        }
      }
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
  };
}

describe('serialize / deserialize', () => {
  it('round trips a state exactly', () => {
    const s = makeState();
    const r = deserialize(serialize(s));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.state).toEqual(s);
  });

  it('writes the current version', () => {
    const o = JSON.parse(serialize({ ...makeState(), version: 0 }));
    expect(o.version).toBe(SAVE_VERSION);
  });

  it('rejects empty, non-JSON and truncated text', () => {
    expect(deserialize('').ok).toBe(false);
    expect(deserialize('not json').ok).toBe(false);
    const text = serialize(makeState());
    const r = deserialize(text.slice(0, text.length / 2));
    expect(r.ok).toBe(false);
  });

  it('rejects JSON of the wrong top-level type', () => {
    for (const t of ['null', '[]', '42', '"x"']) expect(deserialize(t).ok).toBe(false);
  });

  it('rejects missing or wrongly typed fields', () => {
    const base = JSON.parse(serialize(makeState()));
    const fields = Object.keys(base).filter((k) => k !== 'version');
    for (const f of fields) {
      const o = clone(base);
      delete o[f];
      expect(deserialize(JSON.stringify(o)).ok, `missing ${f}`).toBe(false);
    }
    const wrong: Record<string, unknown> = {
      cash: '5', companyName: 3, gameOver: 'no', designs: {}, products: null, staff: [], maturity: [], features: 'x',
    };
    for (const [k, v] of Object.entries(wrong)) {
      const o = clone(base);
      o[k] = v;
      expect(deserialize(JSON.stringify(o)).ok, `wrong ${k}`).toBe(false);
    }
  });

  it('rejects non-finite numbers (NaN serialises to null)', () => {
    const s = makeState();
    s.cash = NaN;
    const r = deserialize(serialize(s));
    expect(r.ok).toBe(false);
  });

  it('rejects malformed nested data', () => {
    const base = JSON.parse(serialize(makeState()));
    const tweaks: ((o: any) => void)[] = [
      (o) => (o.designs[0].design.blocks[0].x = 'a'),
      (o) => (o.designs[0].design.blocks = 'nope'),
      (o) => (o.products[0].spec.scores.raster = 'fast'),
      (o) => (o.research.done = [1, 2]),
      (o) => (o.maturity.f1 = null),
      (o) => (o.designs[0].design.pkg = null),
      (o) => (o.designs[0].design.links[0].medium = 'quantum'),
      (o) => (o.news[0] = 5),
    ];
    tweaks.forEach((t, i) => {
      const o = clone(base);
      t(o);
      expect(deserialize(JSON.stringify(o)).ok, `tweak ${i}`).toBe(false);
    });
  });

  it('rejects newer versions with a clear message', () => {
    const o = JSON.parse(serialize(makeState()));
    o.version = SAVE_VERSION + 1;
    const r = deserialize(JSON.stringify(o));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/newer version/i);
  });

  it('rejects a missing or invalid version', () => {
    const o = JSON.parse(serialize(makeState()));
    delete o.version;
    expect(deserialize(JSON.stringify(o)).ok).toBe(false);
    o.version = -1;
    expect(deserialize(JSON.stringify(o)).ok).toBe(false);
    o.version = 'one';
    expect(deserialize(JSON.stringify(o)).ok).toBe(false);
  });
});

describe('migrations', () => {
  afterEach(() => {
    delete MIGRATIONS[0];
  });

  const v0 = () => {
    const o = JSON.parse(serialize(makeState()));
    o.version = 0;
    // v0 stored the company name under "name" and had no gameOver flag.
    o.name = o.companyName;
    delete o.companyName;
    delete o.gameOver;
    return o;
  };

  it('an older version without a migration is rejected', () => {
    const r = deserialize(JSON.stringify(v0()));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toMatch(/migration/i);
  });

  it('runs a registered migration and stamps the new version', () => {
    MIGRATIONS[0] = (old) => {
      const { name, ...rest } = old;
      return { ...rest, companyName: name, gameOver: false };
    };
    const r = deserialize(JSON.stringify(v0()));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.state.companyName).toBe(makeState().companyName);
      expect(r.state.gameOver).toBe(false);
      expect(r.state.version).toBe(SAVE_VERSION);
    }
  });

  it('a migration that throws or returns junk gives an error, not an exception', () => {
    MIGRATIONS[0] = () => {
      throw new Error('boom');
    };
    expect(deserialize(JSON.stringify(v0())).ok).toBe(false);
    MIGRATIONS[0] = () => 5;
    expect(deserialize(JSON.stringify(v0())).ok).toBe(false);
  });

  it('a migration whose output is still invalid is rejected by validation', () => {
    MIGRATIONS[0] = (old) => old; // does not fix the missing fields
    expect(deserialize(JSON.stringify(v0())).ok).toBe(false);
  });
});

describe('storage', () => {
  it('saves, lists, loads and deletes slots', () => {
    const st = fakeStorage();
    const s = makeState();
    expect(saveToStorage(s, 'auto', st).ok).toBe(true);
    expect(saveToStorage({ ...s, month: 40 }, 'slot1', st).ok).toBe(true);
    expect(listSlots(st).map((x) => x.slot).sort()).toEqual(['auto', 'slot1']);
    const l = loadFromStorage('slot1', st);
    expect(l.ok && l.state.month).toBe(40);
    expect(deleteSlot('slot1', st).ok).toBe(true);
    expect(listSlots(st).map((x) => x.slot)).toEqual(['auto']);
    expect(loadFromStorage('slot1', st).ok).toBe(false);
  });

  it('uses the gpurace: prefix for every key', () => {
    const st = fakeStorage();
    saveToStorage(makeState(), 'auto', st);
    expect(st.map.size).toBeGreaterThan(0);
    for (const k of st.map.keys()) expect(k.startsWith('gpurace:')).toBe(true);
  });

  it('overwrites a slot without duplicating it in the list', () => {
    const st = fakeStorage();
    saveToStorage(makeState(), 'auto', st);
    saveToStorage({ ...makeState(), month: 99 }, 'auto', st);
    const slots = listSlots(st);
    expect(slots).toHaveLength(1);
    expect(slots[0].month).toBe(99);
  });

  it('loading an empty slot is a clean failure', () => {
    const r = loadFromStorage('auto', fakeStorage());
    expect(r.ok).toBe(false);
  });

  it('corrupt slot data does not throw and is flagged in the list', () => {
    const st = fakeStorage();
    saveToStorage(makeState(), 'a', st);
    st.map.set('gpurace:slot:a', '{"version":1,"oops');
    expect(() => loadFromStorage('a', st)).not.toThrow();
    expect(loadFromStorage('a', st).ok).toBe(false);
    const list = listSlots(st);
    expect(list).toHaveLength(1);
    expect(list[0].ok).toBe(false);
    expect(list[0].error).toBeTruthy();
  });

  it('a corrupt index is ignored', () => {
    const st = fakeStorage();
    saveToStorage(makeState(), 'a', st);
    st.map.set('gpurace:index', '}{');
    expect(listSlots(st)).toEqual([]);
    expect(loadFromStorage('a', st).ok).toBe(true);
  });

  it('a quota error is reported, not thrown, and leaves the old save intact', () => {
    const st = fakeStorage({ quotaBytes: 100_000 });
    const s = makeState();
    expect(saveToStorage(s, 'auto', st).ok).toBe(true);
    const big = { ...s, news: Array.from({ length: 5000 }, (_, i) => ({ month: i, tone: 'neutral' as const, text: 'x'.repeat(50) })) };
    const r = saveToStorage(big, 'auto', st);
    expect(r.ok).toBe(false);
    expect(r.message).toMatch(/full|space/i);
    const back = loadFromStorage('auto', st);
    expect(back.ok && back.state.news.length).toBe(1);
  });

  it('a storage that always throws never throws out of the API', () => {
    const bad = {
      getItem: () => {
        throw new Error('denied');
      },
      setItem: () => {
        throw new Error('denied');
      },
      removeItem: () => {
        throw new Error('denied');
      },
    };
    expect(saveToStorage(makeState(), 'auto', bad).ok).toBe(false);
    expect(loadFromStorage('auto', bad).ok).toBe(false);
    expect(listSlots(bad)).toEqual([]);
    expect(deleteSlot('auto', bad).ok).toBe(false);
  });

  it('rejects odd slot names', () => {
    const st = fakeStorage();
    expect(saveToStorage(makeState(), '../x', st).ok).toBe(false);
    expect(saveToStorage(makeState(), '', st).ok).toBe(false);
  });

  it('works under node without localStorage (lazy default)', () => {
    expect(saveToStorage(makeState()).ok).toBe(false);
    expect(loadFromStorage().ok).toBe(false);
    expect(listSlots()).toEqual([]);
  });
});

describe('design codes', () => {
  it('round trips the starter design', () => {
    const d = starterDesign();
    const code = exportDesign(d);
    expect(code.startsWith('GR1.')).toBe(true);
    expect(code).toMatch(/^GR1\.[A-Za-z0-9_-]+\.[0-9a-f]{8}$/);
    const r = importDesign(code);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.design).toEqual(d);
  });

  it('round trips unicode names and tolerates surrounding whitespace', () => {
    const d = starterDesign();
    d.name = 'Zräume ☃ \u{1F680}';
    const r = importDesign(`  ${exportDesign(d)}\n`);
    expect(r.ok && r.design.name).toBe(d.name);
  });

  it('rejects non-codes', () => {
    for (const c of ['', 'hello', 'GR2.abc.12345678', 'GR1.', 'GR1.abc', 'GR1..00000000']) {
      expect(importDesign(c).ok, c).toBe(false);
    }
    expect(importDesign(undefined as unknown as string).ok).toBe(false);
  });

  it('rejects any single-character tamper of the payload', () => {
    const code = exportDesign(starterDesign());
    const body = code.slice(4, code.lastIndexOf('.'));
    for (let i = 0; i < body.length; i += 7) {
      const ch = body[i] === 'A' ? 'B' : 'A';
      const bad = `GR1.${body.slice(0, i)}${ch}${body.slice(i + 1)}${code.slice(code.lastIndexOf('.'))}`;
      expect(importDesign(bad).ok, `pos ${i}`).toBe(false);
    }
  });

  it('rejects truncation', () => {
    const code = exportDesign(starterDesign());
    expect(importDesign(code.slice(0, code.length - 12)).ok).toBe(false);
  });

  it('rejects well-formed codes that hold structurally invalid designs', () => {
    // Re-encode through exportDesign so the checksum is valid; validation must catch the content.
    const mk = (f: (d: any) => void) => {
      const d: any = clone(starterDesign());
      f(d);
      return importDesign(exportDesign(d));
    };
    expect(mk((d) => (d.blocks[0].x = 'zero')).ok).toBe(false);
    expect(mk((d) => (d.blocks[1].kind = 'bogus')).ok).toBe(false);
    expect(mk((d) => delete d.pkg).ok).toBe(false);
    expect(mk((d) => (d.links[0].lanes = null)).ok).toBe(false);
    expect(mk((d) => (d.software.focus.shader = 'lots')).ok).toBe(false);
    expect(mk((d) => (d.dieW = Infinity)).ok).toBe(false);
    expect(mk((d) => delete d.blocks[2].units.vec).ok).toBe(false);
    expect(mk((d) => (d.blocks = {})).ok).toBe(false);
    expect(mk(() => {}).ok).toBe(true);
  });

  it('does not clamp out-of-range values', () => {
    const d = starterDesign();
    d.pkg.guardband = 0.9;
    const r = importDesign(exportDesign(d));
    expect(r.ok && r.design.pkg.guardband).toBe(0.9);
  });
});
