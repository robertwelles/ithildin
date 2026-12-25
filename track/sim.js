// A warehouse with known parcel positions, used to test the tracker and to
// drive the demo page. The timings and read rates are made up; nothing here
// is a measurement of the tag.

import { EXAMPLE_SITE } from './site.js';
import { Tracker } from './tracker.js';

const SEC = 1000;
const SWEEP_EVERY = 60 * SEC;
const PRODUCTS = [
  ['036000291452', 'Paper towels'], ['4006381333931', 'Highlighter'], ['9780306406157', 'Textbook'],
  ['012345678905', 'Mug'], ['5901234123457', 'Desk lamp'], ['73513537', 'Batteries'],
];
// [zone, shortest stay, longest stay] in seconds
const ROUTE = [['label', 20, 60], ['shelf', 300, 1200], ['bench', 40, 100], ['belt', 30, 60], ['gone', 0, 0]];

/** Small seeded generator (mulberry32), so runs repeat. */
export function rng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class Simulation {
  /**
   * readRate  chance that a reader hears a tag on one pass or sweep
   * walkOff   share of parcels carried from the shelf straight out of the door
   * lose      share of parcels that vanish from the shelf without passing a reader
   */
  constructor({ seed = 1, readRate = 0.98, arrivalSec = 25, walkOff = 0.03, lose = 0.02, start = 0, limit = Infinity } = {}) {
    Object.assign(this, { readRate, arrivalSec, walkOff, lose, limit, now: start });
    this.rand = rng(seed);
    this.tracker = new Tracker(EXAMPLE_SITE);
    this.parcels = [];
    this.active = new Set();
    this.nextArrival = start;
    this.nextSweep = start + SWEEP_EVERY;
    this.right = 0;
    this.checked = 0;
  }

  /** Advance one simulated second. */
  step() {
    this.now += SEC;
    if (this.now >= this.nextArrival && this.parcels.length < this.limit) this.#arrive();
    for (const p of this.active) if (this.now >= p.leaveAt) this.#advance(p);
    if (this.now >= this.nextSweep) this.#sweep();
    for (const p of this.active) {
      this.checked++;
      if (this.tracker.items.get(p.item).zone === p.zone) this.right++;
    }
  }

  run(seconds) { for (let i = 0; i < seconds; i++) this.step(); return this; }

  #between(lo, hi) { return (lo + (hi - lo) * this.rand()) * SEC; }

  #arrive() {
    const [barcode, name] = PRODUCTS[Math.floor(this.rand() * PRODUCTS.length)];
    let tag;
    // Skip numbers still in use, as a label printer would.
    do tag = String(Math.floor(this.rand() * 2 ** EXAMPLE_SITE.bits)); while (this.tracker.byTag.has(tag));
    const r = this.rand();
    const fate = r < this.walkOff ? 'walkOff' : r < this.walkOff + this.lose ? 'lost' : 'normal';
    const item = this.tracker.apply({ type: 'link', at: this.now, tag, barcode, name, zone: 'label' });
    const p = { tag, item: item.id, fate, step: 0, zone: 'label', leaveAt: this.now + this.#between(20, 60) };
    this.parcels.push(p);
    this.active.add(p);
    this.nextArrival = this.now + this.#between(this.arrivalSec * 0.5, this.arrivalSec * 1.5);
  }

  #advance(p) {
    if (p.zone === 'shelf' && p.fate === 'lost') { this.#leave(p, null); return; }
    p.step = p.zone === 'shelf' && p.fate === 'walkOff' ? ROUTE.length - 1 : p.step + 1;
    const [zone, lo, hi] = ROUTE[p.step];
    p.zone = zone;
    p.leaveAt = this.now + this.#between(lo, hi);
    const reader = { bench: 'bench', belt: 'conveyor', gone: 'dock' }[zone];
    if (reader && this.#heard()) this.tracker.apply({ type: 'read', at: this.now, reader, tag: p.tag });
    if (zone === 'gone') this.#leave(p, 'gone');
  }

  #leave(p, zone) { p.zone = zone; p.leftAt = this.now; this.active.delete(p); }

  #heard() { return this.rand() < this.readRate; }

  #sweep() {
    this.nextSweep += SWEEP_EVERY;
    const tags = [];
    for (const p of this.active) if (p.zone === 'shelf' && this.#heard()) tags.push(p.tag);
    this.tracker.apply({ type: 'sweep', at: this.now, reader: 'ceiling', tags });
  }

  /** Compare what the tracker believes with what really happened. */
  report() {
    const t = this.tracker;
    const raised = (type) => new Set(t.alerts.filter((a) => a.type === type).map((a) => a.item));
    const missing = raised('missing');
    const skipped = raised('skipped');
    const count = (f) => this.parcels.filter(f).length;
    const shipped = (p) => p.zone === 'gone';
    return {
      parcels: this.parcels.length,
      located: this.checked ? this.right / this.checked : 1,
      shipped: count(shipped),
      shippedSeen: count((p) => shipped(p) && t.items.get(p.item).zone === 'gone'),
      walkedOff: count((p) => shipped(p) && p.fate === 'walkOff'),
      walkedOffCaught: count((p) => shipped(p) && p.fate === 'walkOff' && skipped.has(p.item)),
      falseSkipped: count((p) => p.fate !== 'walkOff' && skipped.has(p.item)),
      lost: count((p) => p.zone === null),
      lostCaught: count((p) => p.zone === null && missing.has(p.item)),
      falseMissing: count((p) => p.fate === 'normal' && missing.has(p.item)),
    };
  }
}
