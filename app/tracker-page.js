import { Simulation } from '../track/sim.js';

const live = document.querySelector('meta[name=mode]').content === 'live';
const $ = (id) => document.getElementById(id);
const ROWS = 12;
let picked = null;
let view = null;

for (const el of document.querySelectorAll('[data-only]')) el.hidden = el.dataset.only !== (live ? 'live' : 'demo');

// ---- where the data comes from ----

function demoSource() {
  const start = new Date().setHours(8, 0, 0, 0);
  const sim = new Simulation({ seed: 7, start, arrivalSec: 20 }).run(40 * 60);
  let paused = false;
  let owed = 0;
  let last = performance.now();
  $('pause').onclick = () => { paused = !paused; $('pause').textContent = paused ? 'Resume' : 'Pause'; };
  $('rate').oninput = () => { sim.readRate = $('rate').value / 100; $('rateOut').value = `${$('rate').value}%`; };
  $('rate').oninput(); // a reload can restore an old slider position
  setInterval(() => {
    const t = performance.now();
    // Background tabs are throttled; do not try to catch up on lost time.
    if (!paused) owed += Math.min(t - last, 500) / 1000 * Number($('speed').value);
    last = t;
    for (; owed >= 1; owed--) sim.step();
  }, 100);
  return {
    every: 250,
    snapshot: async () => ({ now: sim.now, ...sim.tracker.snapshot() }),
    search: async (q) => sim.tracker.list({ q }),
    history: async (id) => sim.tracker.history(id),
  };
}

function liveSource() {
  let token = sessionStorage.getItem('ithildin-token') ?? '';
  async function call(path, body) {
    const headers = token ? { authorization: `Bearer ${token}` } : {};
    if (body) headers['content-type'] = 'application/json';
    const res = await fetch(`/api/${path}`, { method: body ? 'POST' : 'GET', headers, body: body && JSON.stringify(body) });
    $('token').hidden = res.status !== 401;
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  }
  $('token').onsubmit = (e) => {
    e.preventDefault();
    token = $('tokenIn').value;
    sessionStorage.setItem('ithildin-token', token);
    refresh();
  };
  $('link').onsubmit = async (e) => {
    e.preventDefault();
    try {
      const item = await call('links', { tag: $('linkTag').value, barcode: $('linkCode').value, name: $('linkName').value });
      $('link').reset();
      $('linkTag').focus(); // ready for the next scan
      picked = item.id;
      await refresh();
      say(`Linked tag ${item.tag} to ${item.barcode.value}`);
    } catch (err) { say(err.message); }
  };
  return {
    every: 1000,
    snapshot: () => call('snapshot'),
    search: (q) => call(`items?q=${encodeURIComponent(q)}`),
    history: (id) => call(`items/${id}`),
  };
}

// ---- drawing ----

const clock = new Intl.DateTimeFormat([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
const time = (ms) => clock.format(ms);
const zoneName = (id) => view.zones.find((z) => z.id === id)?.name ?? 'Not seen yet';
const readerName = (id) => view.readers.find((r) => r.id === id)?.name ?? 'Label station';

/** Build an element. Text is always set as text, so scanned data cannot inject markup. */
function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

function say(text) { $('message').textContent = text; }

/** Replace children, keeping keyboard focus on the same item's button. */
function fill(parent, nodes) {
  const key = parent.contains(document.activeElement) ? document.activeElement.dataset.key : null;
  parent.replaceChildren(...nodes);
  if (key) parent.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

function itemButton(item, className, text = '') {
  const b = el('button', { type: 'button', className, textContent: text });
  b.dataset.key = `${className}${item.id}`;
  // Pointer down, because the list redraws between press and release.
  b.onpointerdown = b.onclick = () => { if (picked !== item.id) { picked = item.id; refresh(); } };
  if (!text) b.ariaLabel = b.title = `Tag ${item.tag}, ${item.name || item.barcode.value}`;
  return b;
}

function drawZones() {
  const flagged = new Set(view.alerts.filter((a) => a.type === 'skipped').map((a) => a.item));
  fill($('zones'), view.zones.map((z) => {
    const reader = view.readers.find((r) => r.zone === z.id || r.to === z.id);
    const dots = view.items.filter((i) => i.zone === z.id).map((i) => {
      const b = itemButton(i, 'dot');
      b.classList.toggle('missing', i.status === 'missing');
      b.classList.toggle('flagged', flagged.has(i.id));
      b.classList.toggle('picked', i.id === picked);
      return b;
    });
    return el('div', { className: 'zone' },
      el('h3', {}, z.name, el('span', { textContent: view.counts[z.id] })),
      el('p', { textContent: reader?.name ?? '' }),
      el('div', { className: 'dots' }, ...dots));
  }));
}

function drawRows(items) {
  items.sort((a, b) => b.lastSeen - a.lastSeen);
  fill($('rows'), items.slice(0, ROWS).map((i) => el('tr', {},
    el('td', {}, itemButton(i, 'pick', i.tag)),
    el('td', { textContent: i.name || i.barcode.value }),
    el('td', { textContent: zoneName(i.zone) + (i.status === 'missing' ? ' (missing)' : '') }),
    el('td', { textContent: time(i.lastSeen) }))));
  $('more').textContent = !items.length ? 'No items match.'
    : items.length > ROWS ? `Showing the ${ROWS} seen most recently, of ${items.length}.` : '';
}

function drawItem(item) {
  if (!item) { $('item').replaceChildren(el('p', { className: 'note', textContent: 'Pick an item to see where it has been.' })); return; }
  $('item').replaceChildren(
    el('p', { textContent: item.name || item.barcode.value }),
    el('p', { className: 'dim', textContent: `Tag ${item.tag} · barcode ${item.barcode.value}` }),
    el('ol', {}, ...item.visits.map((v) => el('li', {}, el('time', { textContent: time(v.from) }),
      ` ${zoneName(v.zone)} `, el('span', { className: 'dim', textContent: readerName(v.reader) })))));
}

function drawAlerts() {
  const text = {
    missing: (a) => `Tag ${a.tag} is missing from ${zoneName(a.zone)}`,
    skipped: (a) => `Tag ${a.tag} left but was never seen in ${a.zones.map(zoneName).join(', ')}`,
    unlinked: (a) => `Tag ${a.tag} has no barcode`,
  };
  const latest = view.alerts.toSorted((a, b) => b.at - a.at);
  fill($('alerts'), latest.slice(0, 8).map((a) => el('li', {}, el('time', { textContent: `${time(a.at)} ` }), text[a.type](a))));
  if (!latest.length) $('alerts').append(el('li', { className: 'dim', textContent: 'None' }));
  if (latest.length > 8) $('alerts').append(el('li', { className: 'dim', textContent: `${latest.length - 8} more` }));
}

let lost = false;
let turn = 0;
async function refresh() {
  const mine = ++turn;
  try {
    const q = $('search').value;
    const [next, found, item] = await Promise.all([source.snapshot(), q ? source.search(q) : null, picked && source.history(picked)]);
    if (mine !== turn) return; // a newer refresh has started
    view = next;
    $('title').textContent = view.name;
    $('clock').textContent = time(view.now);
    drawZones();
    drawRows(found ?? view.items);
    drawItem(item);
    drawAlerts();
    if (lost) say('');
    lost = false;
  } catch (e) { lost = true; say(e.message); }
}

const source = live ? liveSource() : demoSource();
if (live) $('home').href = '/app/';
$('search').oninput = refresh;
(async function loop() {
  await refresh();
  setTimeout(loop, source.every);
}());
