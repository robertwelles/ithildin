# Tracking

The tracker takes events and works out where each item is. Its state depends only on those events, so it is rebuilt from the saved log (`data/events.jsonl`) at every start.

## Try it

```
npm start
```

In another terminal (PowerShell):

```powershell
$api = 'http://127.0.0.1:8080/api'
Invoke-RestMethod "$api/links" -Method Post -ContentType application/json -Body '{"tag": 77, "barcode": "036000291452", "name": "Paper towels"}'
Invoke-RestMethod "$api/reads" -Method Post -ContentType application/json -Body '{"reader": "bench", "tag": 77}'
Invoke-RestMethod "$api/items?q=036000291452"
```

## API

| Request | Does |
| --- | --- |
| `POST /api/links` | Link a tag to a barcode: `{tag, barcode, name?, zone?, replace?, at?}` |
| `DELETE /api/links/:tag` | Unlink a tag |
| `POST /api/reads` | One read `{reader, tag, at?}` or a list. A list with a bad read is refused whole |
| `POST /api/sweeps` | Everything a shelf reader heard in one pass: `{reader, tags, at?}` |
| `GET /api/items?q=&zone=&status=` | Find items by tag, barcode or name |
| `GET /api/items/:id` | One item with its history |
| `GET /api/stock` | Count of each barcode in each zone |
| `GET /api/alerts?all=1` | Open alerts, or all of them |

`at` is ISO 8601 or milliseconds and defaults to now. Send tag numbers over 53 bits as strings.

The server listens on `127.0.0.1` only. To use another address with `--host`, set `ITHILDIN_TOKEN`; requests then need `Authorization: Bearer <token>`. It speaks plain HTTP, so put it behind a TLS proxy on any network you do not trust.

## Site file

`node bin/ithildin.js site` prints an example. Save it, edit it and pass it with `--site`. It lists zones and readers:

- `point`: sees items one place at a time, such as a bench or conveyor.
- `shelf`: sweeps a whole zone. One per zone.
- `gate`: a doorway from one zone to another. `requires` lists zones an item must have been seen in first. `twoWay` allows returns.

Changing the zones or readers a saved log refers to stops it from loading, so keep old ids in the file.

## Rules

- Repeat reads by one reader within `settleMs` are one visit.
- An item absent from `missAfter` sweeps in a row is reported missing. The next read clears that.
- A read that arrives late is added to the history but does not move the item. It can clear an alert that it explains.
- A tag number can be linked again after its item has left the site, since short numbers run out. Older reads still go to the older item.
- A read of an unlinked tag raises one alert, and is counted if a link dated before it arrives.

## Limits

- A missed read at a doorway leaves the item in its last zone. Only zones with a shelf reader notice absence.
- One two-way gate cannot sense direction. It assumes the item changed sides, so a missed pass reverses the next one until another reader sees the item.
- The log is read in full at start and is never compacted.

## Simulator

`npm run sim` runs parcels through the five example zones with some carried out unpacked and some lost, then compares the tracker with what really happened. Timings and read rates are made up; they are not measurements of the tag. Eight hours, seed 1:

| read rate | right zone | shipped | left unpacked | lost | false skipped | false missing |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | 96.7% | 1068 / 1068 | 39 / 39 | 18 / 19 | 0 | 0 |
| 0.99 | 96.5% | 1062 / 1068 | 39 / 39 | 18 / 19 | 10 | 0 |
| 0.95 | 95.7% | 1018 / 1068 | 38 / 39 | 18 / 19 | 48 | 2 |
| 0.9 | 94.8% | 958 / 1068 | 37 / 39 | 19 / 19 | 83 | 15 |
| 0.8 | 92.8% | 859 / 1068 | 32 / 39 | 19 / 19 | 156 | 73 |
| 0.6 | 88.0% | 636 / 1068 | 23 / 39 | 19 / 19 | 236 | 423 |

Even with every read heard, "right zone" is below 100% because a parcel on a shelf is only noticed at the next sweep. The remaining lost parcel vanished too close to the end for three sweeps. Skipped-step alerts are the most sensitive to missed reads, since a single miss at the bench causes one.
