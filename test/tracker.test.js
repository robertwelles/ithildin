import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gs1CheckOk, parseBarcode, parseTag } from '../track/ids.js';
import { EXAMPLE_SITE, loadSite } from '../track/site.js';
import { ConflictError, Tracker } from '../track/tracker.js';

const UPC = '036000291452';
const make = (extra) => new Tracker({ ...EXAMPLE_SITE, ...extra });
const link = (t, tag, at, more) => t.apply({ type: 'link', tag, at, barcode: UPC, ...more });
const read = (t, reader, tag, at) => t.apply({ type: 'read', reader, tag, at });
const sweep = (t, at, tags) => t.apply({ type: 'sweep', reader: 'ceiling', at, tags });
const types = (t) => t.currentAlerts().map((a) => a.type);

test('tag numbers are canonical and bounded by the tag length', () => {
  assert.equal(parseTag('0042', 18), '42');
  assert.equal(parseTag(262143, 18), '262143');
  assert.throws(() => parseTag(262144, 18), /18 bits/);
  assert.equal(parseTag((2n ** 95n - 1n).toString(), 95), (2n ** 95n - 1n).toString());
  for (const bad of [-1, 1.5, 2 ** 60, '', 'x', null, undefined]) assert.throws(() => parseTag(bad, 95));
});

test('barcodes: the same product matches in every form', () => {
  assert.ok(gs1CheckOk('4006381333931'));
  assert.ok(!gs1CheckOk('4006381333932'));
  assert.equal(parseBarcode(UPC).key, parseBarcode(`0${UPC}`).key);
  assert.equal(parseBarcode('106141411234567897').kind, 'sscc');
  assert.equal(parseBarcode('036000291453').kind, 'other');
  assert.equal(parseBarcode('1Z999AA10123456784').kind, 'other');
  assert.throws(() => parseBarcode('  '));
});

test('an item follows its reads from label to shipped', () => {
  const t = make();
  link(t, 7, 0, { zone: 'label' });
  sweep(t, 60_000, [7]);
  read(t, 'bench', 7, 100_000);
  read(t, 'conveyor', 7, 200_000);
  assert.equal(t.list()[0].zone, 'belt');
  read(t, 'dock', 7, 300_000);
  assert.equal(t.list()[0].status, 'out');
  assert.deepEqual(t.history('7-1').visits.map((v) => v.zone), ['label', 'shelf', 'bench', 'belt', 'gone']);
  assert.deepEqual(types(t), []);
});

test('repeat reads are one visit', () => {
  const t = make();
  link(t, 7, 0);
  for (let i = 1; i <= 50; i++) read(t, 'conveyor', 7, i * 100);
  const [v, ...rest] = t.history('7-1').visits;
  assert.equal(rest.length, 0);
  assert.deepEqual([v.reads, v.from, v.to], [50, 100, 5000]);
});

test('a stay on a shelf is one visit, split when another reader sees the item', () => {
  const t = make();
  link(t, 7, 0);
  for (let i = 1; i <= 5; i++) sweep(t, i * 60_000, [7]);
  read(t, 'bench', 7, 330_000);
  sweep(t, 360_000, [7]);
  assert.deepEqual(t.history('7-1').visits.map((v) => [v.zone, v.reads]), [['shelf', 5], ['bench', 1], ['shelf', 1]]);
});

test('a late read joins the history without moving the item', () => {
  const t = make();
  link(t, 7, 0);
  read(t, 'conveyor', 7, 200_000);
  read(t, 'bench', 7, 100_000);
  assert.equal(t.list()[0].zone, 'belt');
  assert.deepEqual(t.history('7-1').visits.map((v) => v.zone), ['bench', 'belt']);
});

test('missing after three sweeps in a row, and found again', () => {
  const t = make();
  link(t, 7, 0);
  link(t, 8, 0);
  sweep(t, 1000, [7, 8]);
  sweep(t, 2000, [8]);
  sweep(t, 3000, [8]);
  assert.deepEqual(types(t), []);
  sweep(t, 2500, []); // late, so not a third miss
  assert.deepEqual(types(t), []);
  sweep(t, 4000, [8]);
  assert.deepEqual(t.currentAlerts().map((a) => [a.type, a.tag]), [['missing', '7']]);
  assert.deepEqual(t.stock().map((r) => [r.total, r.missing]), [[1, 1]]);
  sweep(t, 5000, [7, 8]);
  assert.deepEqual(types(t), []);
  assert.equal(t.alerts[0].clearedAt, 5000);
});

test('leaving without being packed raises an alert, and a late bench read clears it', () => {
  const t = make();
  link(t, 7, 0);
  read(t, 'dock', 7, 300_000);
  assert.deepEqual(t.currentAlerts()[0].zones, ['bench']);
  read(t, 'bench', 7, 100_000);
  assert.deepEqual(types(t), []);
});

test('an unlinked tag raises one alert, and its read counts once linked', () => {
  const t = make();
  read(t, 'conveyor', 9, 5000);
  read(t, 'conveyor', 9, 6000);
  assert.deepEqual(types(t), ['unlinked']);
  link(t, 9, 4000);
  assert.deepEqual(types(t), []);
  assert.equal(t.list()[0].zone, 'belt');
});

test('a tag in use cannot be linked again, but can once its item has shipped', () => {
  const t = make();
  link(t, 7, 0);
  assert.throws(() => link(t, 7, 10), ConflictError);
  read(t, 'bench', 7, 1000);
  read(t, 'dock', 7, 20_000);
  link(t, 7, 50_000, { barcode: '4006381333931' });
  read(t, 'bench', 7, 60_000);
  read(t, 'bench', 7, 10_000); // belongs to the first item
  assert.equal(t.history('7-1').status, 'closed');
  assert.equal(t.history('7-2').zone, 'bench');
  assert.equal(t.history('7-2').visits.length, 1);
  assert.equal(t.history('7-1').visits.length, 3);
});

test('unlink frees the tag', () => {
  const t = make();
  link(t, 7, 0, { zone: 'label' });
  t.apply({ type: 'unlink', tag: 7, at: 10 });
  assert.equal(t.list().length, 0);
  assert.equal(t.inZone.get('label').size, 0);
  assert.throws(() => t.apply({ type: 'unlink', tag: 7, at: 20 }), ConflictError);
  link(t, 7, 30);
  assert.equal(t.list()[0].id, '7-2');
});

test('a two-way gate flips once per pass', () => {
  const t = new Tracker({
    zones: [{ id: 'a' }, { id: 'b' }],
    readers: [{ id: 'g', kind: 'gate', from: 'a', to: 'b', twoWay: true }],
  });
  link(t, 7, 0, { zone: 'a' });
  const zone = () => t.list()[0].zone;
  read(t, 'g', 7, 10_000); read(t, 'g', 7, 11_000);
  assert.equal(zone(), 'b');
  read(t, 'g', 7, 60_000); read(t, 'g', 7, 61_000);
  assert.equal(zone(), 'a');
});

test('search finds tag, barcode in any form, and name', () => {
  const t = make();
  link(t, 7, 0, { name: 'Paper towels' });
  for (const q of ['7', UPC, `0${UPC}`, 'towel']) assert.equal(t.list({ q }).length, 1, q);
  assert.equal(t.list({ q: 'lamp' }).length, 0);
});

test('bad events change nothing', () => {
  const t = make();
  for (const e of [
    null, {}, { type: 'read', reader: 'nope', tag: 1, at: 1 }, { type: 'read', reader: 'bench', tag: 1 },
    { type: 'sweep', reader: 'bench', tags: [], at: 1 }, { type: 'link', tag: 1, at: 1 },
    { type: 'link', tag: 1, at: 1, barcode: UPC, zone: 'nope' },
  ]) assert.throws(() => t.apply(e));
  assert.equal(t.items.size + t.alerts.length, 0);
});

test('site files are checked', () => {
  const bad = (change) => assert.throws(() => loadSite({ ...EXAMPLE_SITE, ...change }));
  bad({ zones: [] });
  bad({ missAfter: 0 });
  bad({ readers: [{ id: 'x', kind: 'point', zone: 'nope' }] });
  bad({ readers: [{ id: 'x', kind: 'shelf', zone: 'shelf' }, { id: 'y', kind: 'shelf', zone: 'shelf' }] });
});
