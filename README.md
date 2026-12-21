# CamGuessr

**One camera. Anywhere in the world.**

CamGuessr is an independent, free and open-source geography guessing game. Instead of navigating panoramas, you get a single fixed image from a public traffic, street or weather webcam. Study the scene and place your best guess on the map. Play solo or invite friends to a private multiplayer room.

## How to play

1. Choose solo or create a multiplayer room. The default is five 60-second rounds and 500 hint credits. Solo and multiplayer support configurable rounds, time and credits in increments of 1 round, 15 seconds and 50 credits.
2. A camera snapshot is checked before the round opens. Everyone in a multiplayer room sees the same fixed frame. Images can be delayed or daylight snapshots; this is not continuous live video.
3. Click or tap the map preview to open the full map. Pan/zoom, place a pin, then lock it in. You can revise the pin until submission. If the timer expires, the latest pin is scored; no pin scores zero.
4. You can purchase up to three progressively specific hints per round. Your remaining credits carry over between rounds, with no automatic replenishment.
5. Review the actual location, distance and score. Solo players continue when ready. In multiplayer, each player clicks Next round after reviewing the result; the next round begins when everyone is ready. The host can continue for everyone if another player is away. The final summary shows all completed rounds.

### Hints

| Hint | Cost | Information |
|---|---:|---|
| Broad | 50 | Latitude band and eastern/western longitude hemisphere |
| Country | 100 | Country/territory or longitude band if missing |
| Local | 200 | Catalog region, city or narrower coordinate bands |

Hints are derived from registered location metadata, not unverified visual claims. They do not directly deduct points. Choose zero credits for a no-hints game.

### Scoring

Each completed round is worth up to 5,000 points. The score stays at 5,000 within 10 km and falls smoothly with distance:
`round(5000 × exp(-max(0, distanceKm - 10) / 1800))`.

| Distance | Points |
|---|---:|
| 10 km | 5,000 |
| 100 km | 4,756 |
| 1,000 km | 2,884 |
| 5,000 km | 313 |

A complete five-round match has a maximum of 25,000 points. If no usable frames can be fetched, the match ends with its completed rounds rather than substituting a fake image.

## Run locally

Requires Node.js 18+ and npm.

```bash
npm ci
cp .env.example .env
npm start
# Open http://localhost:3000
```

For development, use `npm run dev`. Run `npm test` for integration and rules tests. Leaflet, MapLibre GL and Natural Earth country outlines are served locally. The detailed map is served entirely by the game server from a locally stored [Protomaps](https://protomaps.com/) OpenStreetMap vector archive (no API key or third-party hosted tiles). The country outline remains usable when the archive is missing, tile requests fail or WebGL is unavailable. If needed, select “Outline map · retry” to retry.

### Optional local detailed basemap

Install the official [PMTiles CLI](https://github.com/protomaps/go-pmtiles/releases), then from the repository root:

```sh
mkdir -p local-map
pmtiles extract https://data.source.coop/protomaps/openstreetmap/v4.pmtiles local-map/world.pmtiles --maxzoom=9
pmtiles verify local-map/world.pmtiles
git clone --depth=1 https://github.com/protomaps/basemaps-assets.git local-map/assets
```

The global zoom 0–9 extract is about 1.4 GB; higher zoom levels magnify this data rather than adding street-level detail. A higher-resolution archive can be installed if storage allows. Restart the server after replacing the archive. The optional `LOCAL_MAP_DIR` environment variable overrides the default map directory. Do not commit the archive or asset checkout. The data is © OpenStreetMap contributors, available under the [ODbL](https://www.openstreetmap.org/copyright); see [Protomaps attribution](https://docs.protomaps.com/basemaps/attribution). Fonts and sprites retain their respective licenses in the assets repository.

### Camera sources

The catalog contains public traffic and weather camera records from NYC DOT, Ontario 511, Alberta 511 and Windy Webcams. Configure an eligible Windy Webcams API key in `.env` to use the global portion of the catalog; without it, available rounds are mainly North American. Individual camera availability, freshness and provider usage conditions vary. Review [Windy Webcams API terms](https://api.windy.com/webcams/terms) and the other source terms before a wider public launch, including permission for snapshot proxying and linking after a guess. The interface shows provider courtesy and a source link after reveal when available. Camera operators own their imagery; this project's Apache-2.0 license applies to its code, not third-party camera images or map tiles.

```bash
npm run sync:cameras
```

Sync updates the catalog, applying country/provider caps. The runtime resolves the exact registered camera, checks image type and size, avoids known failures and prefers diversity. It does not substitute a nearby different camera. Image validity checks cannot guarantee that a provider's valid image isn't blurry, dark or a placeholder.

## Deploy

Use a dedicated non-root user, a recent Node.js version and a process supervisor such as systemd. Install dependencies with `npm ci --omit=dev`, preserve your existing `.env`, enable the service at startup, and allow WebSockets through your reverse proxy. For a health check, request `GET /api/health`. `GET /api/cameras/meta` reports eligible camera count and country coverage (not a live uptime guarantee).

The server keeps room state in memory. Restarting the server ends active games. Disconnected players must rejoin a new lobby or start another match.

## Project structure

- `server/index.js`: authoritative Socket.IO game sessions, room management, frame endpoints.
- `server/cameras.js`: provider selection, exact camera snapshot loading, image validation, short-lived cache.
- `server/rules.js`: scoring, coordinate validation, settings and hints.
- `public/`: browser UI, Leaflet map, round and multiplayer controls.
- `scripts/sync-cameras.js`: provider catalog ingestion.
- `test/`: scoring, hint, solo, multiplayer and unavailable-camera regression tests.

CamGuessr is not affiliated with GeoGuessr or its creators. Contributions and constructive feedback are welcome.
