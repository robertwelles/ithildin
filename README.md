# Ithildin

**The next evolution of product identification.** Website for Ithildin.

**Live site: [robertwelles.github.io/ithildin](https://robertwelles.github.io/ithildin/)**

[![Ithildin hero: "The next evolution of product identification" beside a 3D model of the tag](docs/screenshots/hero.webp)](https://robertwelles.github.io/ithildin/)

<table>
  <tr>
    <td width="50%"><img src="docs/screenshots/vision.webp" alt="Vision: one tag for every step of a product's life"></td>
    <td width="50%"><img src="docs/screenshots/readers.webp" alt="Readers for conveyors, docks, shelves and exits"></td>
  </tr>
  <tr>
    <td align="center"><sub>One tag for every step of a product's life</sub></td>
    <td align="center"><sub>Readers for conveyors, docks, shelves and exits</sub></td>
  </tr>
</table>

![How it works: Stick, Link, Track](docs/screenshots/tech.webp)

## Tracking software

The Link and Track steps as working code: it pairs tag numbers with barcodes, then turns reader events into where each item is, where it has been, and what needs attention. Plain JavaScript with no dependencies; needs Node 20 or later.

![Tracker page: five zones with parcels, an item's history and open alerts](docs/screenshots/tracker.webp)

```
npm start       # server and tracker page at http://127.0.0.1:8080
npm run sim     # simulated warehouse at several read rates
npm test
```

- `track/` is the tracking engine, event log, HTTP API and simulator.
- `app/` is the tracker page. On the website it runs the simulator in the browser; from the server it shows real events.
- [docs/tracking.md](docs/tracking.md) covers the API, the site file, the rules and their limits.

It starts from tag numbers that a reader has already decoded. Reading the tag itself is not part of this repo.

## The site

- A single static page (`index.html`) with a real-time 3D tag and reader scenes built in [three.js](https://threejs.org/) r159 (MIT, `assets/three.LICENSE.txt`).
- Scroll-driven sections: Vision, Cost, How it works, Readers, Research and Contact.
- Served by GitHub Pages from the `main` branch root; images are in `assets/`.

Patent pending.
