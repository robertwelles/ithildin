// A site is a list of zones and the readers that watch them.
//
// Reader kinds:
//   point  sees items one place at a time (a bench or a conveyor)
//   shelf  sweeps a whole zone and reports every tag it heard
//   gate   a doorway from one zone to another

const DEFAULTS = {
  bits: 18, // tag number length
  settleMs: 5000, // repeat reads by one reader inside this gap are one visit
  missAfter: 3, // sweeps in a row without an item before it is called missing
};

export function loadSite(config) {
  const site = { ...DEFAULTS, ...config };
  for (const k of ['bits', 'settleMs', 'missAfter']) {
    if (!Number.isInteger(site[k]) || site[k] < 1) throw new Error(`${k} must be a positive whole number`);
  }
  const zones = index(site.zones, 'zone');
  const readers = index(site.readers, 'reader');
  const needZone = (r, field, id) => {
    if (!zones.has(id)) throw new Error(`Reader ${r.id}: ${field} "${id}" is not a zone`);
  };
  const swept = new Set();
  for (const r of readers.values()) {
    if (r.kind === 'gate') {
      needZone(r, 'from', r.from);
      needZone(r, 'to', r.to);
      for (const z of r.requires ?? []) needZone(r, 'requires', z);
    } else if (r.kind === 'point' || r.kind === 'shelf') {
      needZone(r, 'zone', r.zone);
      if (r.kind === 'shelf') {
        // Two readers sweeping one zone would each report the other's items as absent.
        if (swept.has(r.zone)) throw new Error(`Zone ${r.zone} has two shelf readers; split it into two zones`);
        swept.add(r.zone);
      }
    } else throw new Error(`Reader ${r.id}: unknown kind "${r.kind}"`);
  }
  return { ...site, zones, readers };
}

function index(list, what) {
  if (!Array.isArray(list) || !list.length) throw new Error(`A site needs at least one ${what}`);
  const map = new Map();
  for (const x of list) {
    if (!x.id || typeof x.id !== 'string') throw new Error(`Every ${what} needs an id`);
    if (map.has(x.id)) throw new Error(`Two ${what}s share the id "${x.id}"`);
    map.set(x.id, { name: x.id, ...x });
  }
  return map;
}

/** The five steps on the website, used by the simulator and as the default site. */
export const EXAMPLE_SITE = {
  name: 'Example warehouse',
  bits: 18,
  settleMs: 5000,
  missAfter: 3,
  zones: [
    { id: 'label', name: 'Made' },
    { id: 'shelf', name: 'Stored' },
    { id: 'bench', name: 'Packed' },
    { id: 'belt', name: 'Sorted' },
    { id: 'gone', name: 'Shipped', outside: true },
  ],
  readers: [
    { id: 'ceiling', name: 'Ceiling reader', kind: 'shelf', zone: 'shelf' },
    { id: 'bench', name: 'Bench reader', kind: 'point', zone: 'bench' },
    { id: 'conveyor', name: 'Conveyor reader', kind: 'point', zone: 'belt' },
    { id: 'dock', name: 'Dock door reader', kind: 'gate', from: 'belt', to: 'gone', requires: ['bench'] },
  ],
};
