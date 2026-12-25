import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Simulation } from '../track/sim.js';

const run = (o) => new Simulation({ seed: 3, limit: 600, ...o }).run(6 * 3600).report();

test('with perfect readers every shipment, walk-off and loss is caught, with no false alerts', () => {
  const r = run({ readRate: 1 });
  assert.ok(r.parcels === 600 && r.walkedOff > 5 && r.lost > 5, JSON.stringify(r));
  assert.equal(r.shippedSeen, r.shipped);
  assert.equal(r.walkedOffCaught, r.walkedOff);
  assert.equal(r.lostCaught, r.lost);
  assert.equal(r.falseSkipped + r.falseMissing, 0);
});

test('missed reads degrade tracking gradually', () => {
  const [good, fair, poor] = [1, 0.9, 0.6].map((readRate) => run({ readRate }).located);
  assert.ok(good > fair && fair > poor && fair > 0.8, `${good} ${fair} ${poor}`);
});

test('a seed repeats exactly', () => {
  assert.deepEqual(run({ readRate: 0.9 }), run({ readRate: 0.9 }));
});
