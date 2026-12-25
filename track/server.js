// HTTP API and tracker page. Listens on this computer only unless told otherwise.

import { createHash, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { EventLog } from './log.js';
import { ConflictError, Tracker } from './tracker.js';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };
const MAX_BODY = 1 << 20;
const MAX_AHEAD = 60_000; // a reader whose clock runs ahead would pin items in place

export function createServer({ site, logFile, token = '', now = Date.now }) {
  const tracker = new Tracker(site);
  const log = new EventLog(logFile);
  log.replay((e) => tracker.apply(e));

  // Check everything, save, then apply, so the log never lacks an event that took effect.
  function accept(events) {
    const checked = events.map((e) => {
      const c = tracker.check({ ...e, at: e?.at ?? now() });
      if (c.at > now() + MAX_AHEAD) throw new Error('Event time is in the future; check the reader clock');
      return c;
    });
    log.append(checked);
    return checked.map((e) => tracker.apply(e));
  }

  async function route(req, url) {
    const p = url.pathname;
    const q = Object.fromEntries(url.searchParams);
    if (req.method === 'GET') {
      if (p === '/api/snapshot') return [200, { now: now(), ...tracker.snapshot() }];
      if (p === '/api/items') return [200, tracker.list(q)];
      if (p === '/api/stock') return [200, tracker.stock()];
      if (p === '/api/alerts') return [200, q.all ? tracker.alerts : tracker.currentAlerts()];
      const m = p.match(/^\/api\/items\/([\d-]+)$/);
      const item = m && tracker.history(m[1]);
      return item ? [200, item] : [404, { error: 'Not found' }];
    }
    const typed = (type, e) => ({ ...e, type });
    if (req.method === 'POST') {
      const body = await readJson(req);
      if (p === '/api/links') return [201, accept([typed('link', body)])[0]];
      if (p === '/api/sweeps') { accept([typed('sweep', body)]); return [200, { accepted: 1 }]; }
      if (p === '/api/reads') {
        const reads = Array.isArray(body) ? body : [body];
        accept(reads.map((r) => typed('read', r)));
        return [200, { accepted: reads.length }];
      }
    }
    const m = p.match(/^\/api\/links\/(\d+)$/);
    if (req.method === 'DELETE' && m) { accept([{ type: 'unlink', tag: m[1] }]); return [200, { unlinked: m[1] }]; }
    return [404, { error: 'Not found' }];
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
      res.end(JSON.stringify(body));
    };
    try {
      const url = new URL(req.url, 'http://localhost');
      if (!url.pathname.startsWith('/api/')) return serveFile(req, res, url.pathname);
      if (token && !sameToken(req.headers.authorization, `Bearer ${token}`)) return send(401, { error: 'Missing or wrong token' });
      return send(...await route(req, url));
    } catch (e) {
      if (e.syscall && !req.destroyed) { // file system trouble, not a bad request
        console.error(e);
        return send(500, { error: 'Could not save the event' });
      }
      return send(e.status ?? (e instanceof ConflictError ? 409 : 400), { error: e.message });
    }
  });
  server.on('close', () => log.close());
  return Object.assign(server, { tracker });
}

function sameToken(got = '', want) {
  const h = (s) => createHash('sha256').update(s).digest();
  return timingSafeEqual(h(got), h(want));
}

async function readJson(req) {
  // Other websites cannot send this type here without permission, which we never give.
  if (!/^application\/json\b/.test(req.headers['content-type'] ?? '')) {
    throw Object.assign(new Error('Send application/json'), { status: 415 });
  }
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > MAX_BODY) throw Object.assign(new Error('Request is over 1 MB'), { status: 413 });
    chunks.push(c);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

function serveFile(req, res, pathname) {
  if (pathname === '/') { res.writeHead(302, { location: '/app/' }); return res.end(); }
  const file = path.join(ROOT, pathname.endsWith('/') ? `${pathname}index.html` : pathname);
  const allowed = ['app', 'track'].some((d) => file.startsWith(path.join(ROOT, d) + path.sep));
  const type = TYPES[path.extname(file)];
  if (req.method !== 'GET' || !allowed || !type || !fs.existsSync(file)) { res.writeHead(404); return res.end('Not found'); }
  let body = fs.readFileSync(file, 'utf8');
  if (file.endsWith('.html')) body = body.replace('name="mode" content="demo"', 'name="mode" content="live"');
  res.writeHead(200, { 'content-type': type, 'cache-control': 'no-cache' });
  return res.end(body);
}
