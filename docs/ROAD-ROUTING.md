# Road routing for the route optimiser (optional)

The Routes page orders stops with the best order it can find. By default it measures distance as the
straight line between cities multiplied by 1.3 (`ROAD_FACTOR` in `frontend/src/lib/routeOptimizer/distance.ts`).
That is an estimate. The page labels it as one.

Set `VITE_ROUTING_BASE_URL` at build time to use real road distances from a routing server that you run.
If the server is unset, slow, down, or returns anything unexpected, the page falls back to the estimate
and the preview says which source was used:

- `Road distance from your routing server. Live traffic is not used.`
- `Estimated road distance (straight line x 1.3); live traffic and exact roads are not used`

This feature is optional. Leaving the variable empty keeps the app exactly as it was before.

## Why there is no default server

The app never falls back to a public demo server. Two reasons:

1. **Usage policy.** Public OSRM demo servers are provided for testing and do not allow production traffic.
   Relying on one would break without notice.
2. **Customer location privacy.** A routing request reveals the places a fleet drives between. Sending
   that to a third party you did not choose is a data-sharing decision the owner must make on purpose.

## What the app sends

Only coordinates, in the URL path, for the start point and the located stops. Each is either a city
centre from the app's city table or the centre of a PIN code area (see "Placing stops" below), never a
street address. A PIN code area is a locality, so it says more about where a fleet goes than a city does. The request is a plain `GET` with
`annotations=distance,duration`, no cookies, no referrer and no custom headers. Nothing is sent in a body.

Requirements enforced in code (`frontend/src/lib/routeOptimizer/roadProvider.ts`):

- The URL must be `https`. Plain `http` is accepted only for `localhost`.
- No credentials, query string or fragment in the URL.
- At most 25 coordinates (start plus stops) per request. More than that falls back to the estimate.
- 8 second timeout. Any failure (timeout, non-2xx, malformed JSON, `null` cell for an unreachable pair,
  network error) becomes a typed reason and the estimate is used.
- Successful matrices are cached in memory for the page session, keyed by the coordinate list. Failures
  are not cached, so a later attempt can succeed.

## Self-hosting OSRM with an India extract

OSRM (Open Source Routing Machine) reads OpenStreetMap data. The steps below use the official
`osrm/osrm-backend` Docker image. Check the image tag you pull and the OSRM documentation for your version.

### 1. Get the extract

Download `india-latest.osm.pbf` from Geofabrik: `https://download.geofabrik.de/asia/india-latest.osm.pbf`.
Check the file size on that page before you download. It is large, and it changes over time.

### 2. Build the routing files

```sh
mkdir -p /srv/osrm/data && cd /srv/osrm/data
mv ~/Downloads/india-latest.osm.pbf .

# Extract with a profile. The image ships car.lua, bicycle.lua and foot.lua.
docker run -t -v "$PWD:/data" osrm/osrm-backend osrm-extract -p /opt/car.lua /data/india-latest.osm.pbf
docker run -t -v "$PWD:/data" osrm/osrm-backend osrm-partition /data/india-latest.osrm
docker run -t -v "$PWD:/data" osrm/osrm-backend osrm-customize /data/india-latest.osrm
```

**Truck profile note.** OSRM does not ship a truck profile. `car.lua` routes like a car: it can send a
loaded truck down roads that forbid heavy vehicles, bridges with weight or height limits, and lanes banned
to trucks in cities. For truck routing, copy `car.lua` to `truck.lua`, add the truck restrictions you need
(`hgv` access, maximum weight and height from OSM tags, the speed you plan with), and pass
`-p /data/truck.lua`. Nothing in this repository has been tested with a truck profile. Validate any
profile on a few known routes before you rely on the distances.

### 3. Run the server

```sh
docker run -t -i -p 5000:5000 -v "$PWD:/data" osrm/osrm-backend \
  osrm-routed --algorithm mld --max-table-size 100 /data/india-latest.osrm
```

`--max-table-size` must be at least 25, the app's limit. OSRM's own default is 100.

### 4. Put TLS and CORS in front of it

`osrm-routed` speaks plain HTTP and does not add CORS headers. Put a reverse proxy in front of it that does
both. Replace the example domain with the origin the app is served from.

```nginx
server {
    listen 443 ssl;
    server_name routing.example.com;
    # ssl_certificate and ssl_certificate_key as usual

    location / {
        proxy_pass http://127.0.0.1:5000;
        add_header Access-Control-Allow-Origin "https://www.truckopti.in" always;
        add_header Vary "Origin" always;
        proxy_read_timeout 10s;
    }
}
```

The app sends no custom headers, so no preflight request is needed. Only `Access-Control-Allow-Origin`
has to match. Do not allow `*`, because the server should answer only the app.

If the site's Content-Security-Policy is ever enforced, add the routing origin to `connect-src`. See the
commented suggestion in `docs/HOSTING-CLOUDFLARE-PAGES.md`.

### 5. Smoke test

```sh
curl -s "https://routing.example.com/table/v1/driving/72.8777,19.076;73.8567,18.5204?annotations=distance,duration"
```

Expect `"code":"Ok"`, a 2 by 2 `distances` array in metres and a matching `durations` array in seconds.

### 6. Build the app with the variable set

```sh
VITE_ROUTING_BASE_URL=https://routing.example.com npm run build
```

Vite inlines `VITE_` variables at build time. Changing the value needs a rebuild and a redeploy. The same
value goes in `frontend/.env` for local development. See `frontend/.env.example`.

## Memory, disk and running cost

These are rough planning figures. Measure your own build before you size a machine.

- **Build:** the extract, partition and customize steps take several GB of RAM and tens of GB of disk
  for India. Build on a machine with more RAM than the running server needs.
- **Run:** the MLD server keeps the graph in memory. Plan for several GB of RAM on the host.
- **Refresh:** OpenStreetMap changes continuously. Rebuild the routing files on a schedule you choose.
- **Cost:** a host with enough RAM, a disk, a domain and TLS. Price depends on your provider. This
  repository makes no cost estimate.
- **Operations:** you own uptime, OS and Docker updates, certificate renewal, log retention, and a rebuild
  when the map changes. There is no service-level agreement. The app stays usable without it, because every
  failure falls back to the estimate.

## Privacy and logs

The server sees the coordinates of every stop the app asks about. Keep access logs short, or turn them
off, and never log request bodies. The app itself stores nothing about routing requests beyond the
in-memory cache.

## What is verified and what is not

- The app code is tested with mocked `fetch` responses only (see `roadProvider.test.ts`,
  `orderStops.roadMatrix.test.ts` and `RoutesPage.test.ts`). The tests run in a jsdom environment and make no
  network calls.
- **No test in this repository has run against a real OSRM server.** Run the smoke test above, and check a
  few real routes, before you rely on the numbers.
- The `/route` endpoint is not used. The table endpoint already gives the distance and duration of every
  leg of the chosen order.
- The optimiser uses the road matrix as given. OSRM road distances are not traffic-aware.

## Placing stops

A stop is placed by its 6-digit PIN code when the text has one and the PIN code table has it, otherwise
by a major city name in the text (`frontend/src/lib/routeOptimizer/pincodes.ts`). A stop that matches
neither is listed as not located and is never guessed.

The PIN code table (`frontend/src/lib/routeOptimizer/pincodeCentroids.json`) is built by
`scripts/build_pincode_centroids.mjs` from the GeoNames postal code file for India, licensed
CC BY 4.0, and the credit line is shown on the Routes page. It is loaded only when a route is planned
or shown. It holds about 14,100 of 19,200 PIN codes: PIN codes that GeoNames only estimates at district
level are left out, because spot checks in Delhi NCR found those 20 to 70 km off (for example Noida
201301 and Faridabad 121001), and so are PIN codes whose post offices disagree by more than 25 km.

To refresh it, download `IN.zip` from https://download.geonames.org/export/zip/, unzip it, and run
`node scripts/build_pincode_centroids.mjs IN.txt <YYYY-MM-DD>`.

A street-level geocoder for full addresses, and the missing PIN codes, need a paid or self-hosted
service, which is the owner's choice.
