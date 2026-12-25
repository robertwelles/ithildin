// Turns link and read events into item locations, history and alerts.
//
// State depends only on the events applied and their order, so replaying a
// saved log rebuilds it exactly.

import { parseBarcode, parseTag } from './ids.js';
import { loadSite } from './site.js';

export class Tracker {
  constructor(siteConfig) {
    this.site = loadSite(siteConfig);
    this.items = new Map(); // item id -> item
    this.byTag = new Map(); // tag -> its items, oldest first
    this.inZone = new Map([...this.site.zones.keys()].map((z) => [z, new Set()]));
    this.unlinked = new Map(); // tag -> last read of a tag with no item
    this.lastSweep = new Map(); // reader id -> time
    this.alerts = [];
    this.openAlerts = new Map(); // type:subject -> alert
  }

  /** Validate an event and return its canonical form. Changes nothing. */
  check(event) {
    const { type } = event ?? {};
    const at = parseTime(event?.at);
    if (type === 'read') {
      this.#reader(event.reader);
      return { type, at, reader: event.reader, tag: this.#tag(event.tag) };
    }
    if (type === 'sweep') {
      if (this.#reader(event.reader).kind !== 'shelf') throw new Error(`Reader ${event.reader} does not sweep a zone`);
      if (!Array.isArray(event.tags)) throw new Error('A sweep needs a list of tags');
      return { type, at, reader: event.reader, tags: [...new Set(event.tags.map((t) => this.#tag(t)))] };
    }
    if (type === 'link') {
      const tag = this.#tag(event.tag);
      const out = { type, at, tag, barcode: parseBarcode(event.barcode).value };
      if (event.name) out.name = String(event.name).slice(0, 200);
      if (event.zone) {
        if (!this.site.zones.has(event.zone)) throw new Error(`Unknown zone "${event.zone}"`);
        out.zone = event.zone;
      }
      if (event.replace) out.replace = true;
      const last = this.byTag.get(tag)?.at(-1);
      if (last) {
        // Numbers are reused once an item has left. Until then a second link is a mistake.
        if (last.closedAt === null && !this.#isOut(last) && !event.replace) {
          throw new ConflictError(`Tag ${tag} is already on ${last.barcode.value}`);
        }
        if (at < (last.closedAt ?? last.linkedAt)) throw new ConflictError(`Tag ${tag} has a newer link`);
      }
      return out;
    }
    if (type === 'unlink') {
      const tag = this.#tag(event.tag);
      const last = this.byTag.get(tag)?.at(-1);
      if (!last || last.closedAt !== null) throw new ConflictError(`Tag ${tag} is not linked`);
      if (at < last.linkedAt) throw new ConflictError(`Tag ${tag} was linked after that time`);
      return { type, at, tag };
    }
    throw new Error(`Unknown event type "${type}"`);
  }

  apply(event) {
    const e = this.check(event);
    if (e.type === 'read') this.#read(e.tag, this.site.readers.get(e.reader), e.at);
    else if (e.type === 'sweep') this.#sweep(e);
    else if (e.type === 'link') return this.#link(e);
    else this.#close(this.byTag.get(e.tag).at(-1), e.at);
    return undefined;
  }

  // ---- queries ----

  status(item) {
    if (item.closedAt !== null) return 'closed';
    if (this.#isOut(item)) return 'out';
    if (item.missing) return 'missing';
    return item.zone === null ? 'linked' : 'present';
  }

  /** Items as plain data. `q` matches a tag number, a barcode or part of a name. */
  list({ q = '', zone, status } = {}) {
    const text = String(q).trim().toLowerCase();
    const key = text ? parseBarcode(text).key : '';
    const out = [];
    for (const item of this.items.values()) {
      const s = this.status(item);
      if (status ? s !== status : s === 'closed') continue;
      if (zone && item.zone !== zone) continue;
      if (text && item.tag !== text && item.barcode.key.toLowerCase() !== key
        && !item.barcode.value.toLowerCase().includes(text) && !item.name.toLowerCase().includes(text)) continue;
      out.push(this.view(item));
    }
    return out;
  }

  view(item) {
    const { id, tag, barcode, name, zone, linkedAt, closedAt, lastSeen, lastReader } = item;
    return { id, tag, barcode, name, zone, linkedAt, closedAt, lastSeen, lastReader, status: this.status(item) };
  }

  history(id) {
    const item = this.items.get(id);
    return item ? { ...this.view(item), visits: item.visits.map((v) => ({ ...v })) } : null;
  }

  /** How many of each barcode are in each zone. Missing items are counted apart. */
  stock() {
    const rows = new Map();
    for (const item of this.items.values()) {
      const s = this.status(item);
      if (s === 'closed' || s === 'out') continue;
      const { key, value } = item.barcode;
      if (!rows.has(key)) rows.set(key, { barcode: value, name: item.name, total: 0, missing: 0, zones: {} });
      const row = rows.get(key);
      if (s === 'missing') { row.missing++; continue; }
      row.total++;
      const z = item.zone ?? 'unseen';
      row.zones[z] = (row.zones[z] ?? 0) + 1;
    }
    return [...rows.values()].sort((a, b) => b.total - a.total || (a.barcode < b.barcode ? -1 : 1));
  }

  /** What a screen needs: everything on site, the latest departures, counts and open alerts. */
  snapshot(departures = 60) {
    const items = [];
    const out = [];
    const counts = Object.fromEntries([...this.inZone].map(([zone, set]) => [zone, set.size]));
    for (const item of this.items.values()) {
      const s = this.status(item);
      if (s === 'out') out.push(item);
      else if (s !== 'closed') items.push(this.view(item));
    }
    out.sort((a, b) => b.lastSeen - a.lastSeen);
    return {
      name: this.site.name ?? 'Ithildin',
      zones: [...this.site.zones.values()],
      readers: [...this.site.readers.values()],
      items: [...items, ...out.slice(0, departures).map((i) => this.view(i))],
      counts,
      alerts: this.currentAlerts(),
    };
  }

  currentAlerts() { return [...this.openAlerts.values()]; }

  // ---- events ----

  #link({ tag, at, barcode, name = '', zone = null }) {
    const list = this.byTag.get(tag) ?? [];
    const last = list.at(-1);
    if (last && last.closedAt === null) this.#close(last, at);
    const item = {
      id: `${tag}-${list.length + 1}`, tag, barcode: parseBarcode(barcode), name,
      linkedAt: at, closedAt: null, zone: null, lastSeen: at, lastReader: null,
      misses: 0, missing: false, visits: [],
    };
    this.items.set(item.id, item);
    list.push(item);
    this.byTag.set(tag, list);
    if (zone) {
      this.#move(item, zone);
      item.visits.push({ zone, reader: null, from: at, to: at, reads: 0 });
    }
    // A reader may have reported the tag before the link reached us.
    const early = this.unlinked.get(tag);
    this.unlinked.delete(tag);
    this.#clear('unlinked', tag, at);
    if (early && early.at >= at) this.#read(tag, this.site.readers.get(early.reader), early.at);
    return this.view(item);
  }

  #close(item, at) {
    item.closedAt = at;
    this.#move(item, null);
    for (const type of ['missing', 'skipped']) this.#clear(type, item.id, at);
  }

  #read(tag, reader, at) {
    const item = this.#itemAt(tag, at);
    if (!item) {
      const prev = this.unlinked.get(tag);
      if (!prev || at >= prev.at) this.unlinked.set(tag, { reader: reader.id, at });
      this.#raise('unlinked', tag, { tag, reader: reader.id, at });
      return;
    }
    // Late reports add to the history but never move an item backwards.
    const late = at < item.lastSeen || item.closedAt !== null;
    const zone = this.#visit(item, reader, at, late);
    if (!late) {
      item.lastSeen = at;
      item.lastReader = reader.id;
      item.misses = 0;
      item.missing = false;
      this.#clear('missing', item.id, at);
      this.#move(item, zone);
    }
    this.#checkRequired(item);
  }

  /** Record a visit and return the zone the read puts the item in. */
  #visit(item, reader, at, late) {
    // Sweeps are minutes apart, so a stay on a shelf is one visit until another reader sees the item.
    const gap = reader.kind === 'shelf' ? Infinity : this.site.settleMs;
    const near = item.visits.findLast((v) => v.reader === reader.id && at >= v.from - gap && at <= v.to + gap);
    // A visit goes on only while no other reader has seen the item in between.
    if (near && !item.visits.some((v) => v !== near && v.from > Math.min(near.to, at) && v.from < Math.max(near.from, at))) {
      near.from = Math.min(near.from, at);
      near.to = Math.max(near.to, at);
      near.reads++;
      return near.zone;
    }
    let zone = reader.kind === 'gate' ? reader.to : reader.zone;
    // One doorway cannot tell which way an item went, so a two-way gate assumes
    // each pass goes to the side the item was not on.
    if (reader.twoWay && (late ? zoneBefore(item, at) : item.zone) === reader.to) zone = reader.from;
    const visit = { zone, reader: reader.id, from: at, to: at, reads: 1 };
    const i = item.visits.findLastIndex((v) => v.from <= at);
    item.visits.splice(i + 1, 0, visit);
    return zone;
  }

  #sweep({ reader: id, at, tags }) {
    const reader = this.site.readers.get(id);
    for (const tag of tags) this.#read(tag, reader, at);
    if (at <= (this.lastSweep.get(id) ?? -Infinity)) return; // late: absence says nothing now
    this.lastSweep.set(id, at);
    const heard = new Set(tags);
    for (const item of this.inZone.get(reader.zone)) {
      if (heard.has(item.tag) || item.lastSeen >= at) continue;
      item.misses++;
      if (item.misses >= this.site.missAfter && !item.missing) {
        item.missing = true;
        this.#raise('missing', item.id, { tag: item.tag, item: item.id, zone: reader.zone, reader: id, at });
      }
    }
  }

  /** Raise "skipped" when an item left through a gate without a required step. */
  #checkRequired(item) {
    let skipped = null;
    for (const v of item.visits) {
      const gate = this.site.readers.get(v.reader);
      if (!gate?.requires || v.zone !== gate.to) continue;
      const zones = gate.requires.filter((z) => !item.visits.some((w) => w.zone === z && w.from <= v.from));
      if (zones.length) skipped = { tag: item.tag, item: item.id, reader: gate.id, at: v.from, zones };
    }
    if (skipped && item.closedAt === null) this.#raise('skipped', item.id, skipped);
    else this.#clear('skipped', item.id, item.lastSeen); // a late read filled the gap
  }

  // ---- helpers ----

  #reader(id) {
    const r = this.site.readers.get(id);
    if (!r) throw new Error(`Unknown reader "${id}"`);
    return r;
  }

  #tag(t) { return parseTag(t, this.site.bits); }

  #isOut(item) { return Boolean(this.site.zones.get(item.zone)?.outside); }

  #itemAt(tag, at) {
    return this.byTag.get(tag)?.findLast((i) => at >= i.linkedAt && (i.closedAt === null || at < i.closedAt));
  }

  #move(item, zone) {
    if (item.zone === zone) return;
    this.inZone.get(item.zone)?.delete(item);
    // A closed item keeps its last zone on record but no longer occupies it.
    if (item.closedAt !== null) return;
    item.zone = zone;
    this.inZone.get(zone)?.add(item);
  }

  #raise(type, subject, detail) {
    const key = `${type}:${subject}`;
    if (this.openAlerts.has(key)) return;
    const alert = { id: this.alerts.length + 1, type, ...detail, clearedAt: null };
    this.alerts.push(alert);
    this.openAlerts.set(key, alert);
  }

  #clear(type, subject, at) {
    const key = `${type}:${subject}`;
    const alert = this.openAlerts.get(key);
    if (!alert) return;
    alert.clearedAt = at;
    this.openAlerts.delete(key);
  }
}

export class ConflictError extends Error {}

function zoneBefore(item, at) {
  return item.visits.findLast((v) => v.from <= at)?.zone ?? null;
}

function parseTime(at) {
  const ms = typeof at === 'number' ? at : typeof at === 'string' ? Date.parse(at) : NaN;
  if (!Number.isFinite(ms)) throw new Error('An event needs a time: ISO 8601 or milliseconds');
  return ms;
}
