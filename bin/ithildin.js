#!/usr/bin/env node
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { createServer } from '../track/server.js';
import { Simulation } from '../track/sim.js';
import { EXAMPLE_SITE } from '../track/site.js';

const HELP = `Usage:
  ithildin serve [--site site.json] [--log data/events.jsonl] [--port 8080] [--host 127.0.0.1]
  ithildin sim   [--hours 8] [--read-rate 0.98] [--seed 1]
  ithildin site  print the example site file

Set ITHILDIN_TOKEN to require "Authorization: Bearer <token>" on the API.`;

function serve(o) {
  const site = o.site ? JSON.parse(fs.readFileSync(o.site, 'utf8')) : EXAMPLE_SITE;
  const token = process.env.ITHILDIN_TOKEN ?? '';
  if (!token && !['127.0.0.1', 'localhost', '::1'].includes(o.host)) {
    throw new Error('Set ITHILDIN_TOKEN before listening on the network');
  }
  const server = createServer({ site, logFile: o.log, token });
  server.on('error', (e) => { console.error(e.message); process.exit(1); });
  server.listen(Number(o.port), o.host, () => {
    console.log(`Tracking ${server.tracker.items.size} items at http://${o.host}:${server.address().port}`);
  });
}

function sim(o) {
  const hours = Number(o.hours);
  if (!(hours > 0 && hours <= 1000)) throw new Error('--hours must be between 0 and 1000');
  const rates = o['read-rate'] ? [Number(o['read-rate'])] : [1, 0.99, 0.95, 0.9, 0.8, 0.6];
  if (rates.some((r) => !(r >= 0 && r <= 1))) throw new Error('--read-rate must be between 0 and 1');
  console.log(`${hours} simulated hours, seed ${o.seed}. Counts are caught / actual.\n`);
  console.table(rates.map((readRate) => {
    const r = new Simulation({ seed: Number(o.seed), readRate }).run(Math.round(hours * 3600)).report();
    return {
      'read rate': readRate,
      'right zone': `${(r.located * 100).toFixed(1)}%`,
      shipped: `${r.shippedSeen} / ${r.shipped}`,
      'left unpacked': `${r.walkedOffCaught} / ${r.walkedOff}`,
      lost: `${r.lostCaught} / ${r.lost}`,
      'false skipped': r.falseSkipped,
      'false missing': r.falseMissing,
    };
  }));
}

try {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      site: { type: 'string' }, log: { type: 'string', default: 'data/events.jsonl' },
      port: { type: 'string', default: '8080' }, host: { type: 'string', default: '127.0.0.1' },
      hours: { type: 'string', default: '8' }, 'read-rate': { type: 'string' }, seed: { type: 'string', default: '1' },
      help: { type: 'boolean', short: 'h' },
    },
  });
  const cmd = values.help ? 'help' : positionals[0];
  if (cmd === 'serve') serve(values);
  else if (cmd === 'sim') sim(values);
  else if (cmd === 'site') console.log(JSON.stringify(EXAMPLE_SITE, null, 2));
  else { console.log(HELP); if (cmd !== 'help') process.exitCode = 1; }
} catch (e) {
  console.error(e.message);
  process.exitCode = 1;
}
