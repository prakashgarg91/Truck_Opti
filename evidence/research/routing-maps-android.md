# Routing, maps and Android for TruckOpti: research and recommendation

Date: 2026-11-29. Author: research pass (read-only on code). All web facts were fetched or searched on this date; each claim names its URL. "Unverified" means I could not confirm it from a primary source. Prices are USD unless noted. Estimates are labelled as estimates.

## 0. Short answer

1. The "connected phone with downloaded Google Maps" idea is **not viable**. Google Maps offline areas cannot be exported or read by another app, and scripted extraction would breach the Google Maps Platform Terms. Details in section 1.
2. Replace Google with an OpenStreetMap stack that the app already half-uses (Leaflet fallback): OSRM or Valhalla on one small VPS, VROOM or PyVRP for the fleet plan, MapLibre plus Protomaps PMTiles on Cloudflare R2 for tiles. Ship Android as a **Capacitor wrapper** of the existing React app, with a native background-location plugin.

## 1. Google Maps offline, ToS, and what the app uses Google for today

### 1.1 Phone idea: why it fails

- Offline areas are an end-user feature of the Google Maps app. Google's help page describes only saving areas to the phone or SD card and driving directions inside the area; it says nothing about exporting or sharing them, does not mention truck routing, and says driving offline gives no traffic and no alternate routes. Offline maps also expire and need refreshing. Source: https://support.google.com/maps/answer/6291838 (fetched 2026-11-29). Whether India offline download is available in every region of the app: the page does not name India (unverified; the owner can check on the phone).
- There is no Google API to read those files (I found none; absence of evidence). The files sit in the Maps app's private storage, so another app or script cannot read them without root, and even then they are in a proprietary format.
- Terms of Service view. Section 3.2.3 of the Google Maps Platform Terms bars exporting, extracting or scraping Google Maps Content for use outside the Services (including pre-fetching, indexing, storing, bulk downloading tiles, directions, geocodes, distance matrix results), bars caching except where service-specific terms allow it, and bars creating content from Google Maps Content (for example tracing roads). Source (secondary summary of the terms and the EEA terms, which carry the same language): https://cloud.google.com/terms/maps-platform/eea and https://developers.google.com/maps/faq (searched 2026-11-29). I could not fetch the primary terms page text (it was truncated), so treat the clause numbers as "per summary, verify against https://cloud.google.com/maps-platform/terms before quoting to a client". Map Tiles API policy also prohibits offline use except Place IDs: https://developers.google.com/maps/documentation/tile/policies.
- Technical problem on top of the legal one: offline Google data is a rendered map, not a routable graph with truck limits, tolls or permits. A solver needs a distance/time matrix, which needs a routing engine.
- Verdict: do not build this. The legitimate way to use Google is paid API calls, one request at a time, shown on a Google map.

### 1.2 What the app uses Google for today (from the code)

| Where | What | Notes |
|---|---|---|
| `frontend/src/components/GoogleMapView.tsx` | Maps JavaScript API via `@react-google-maps/api`, library `geometry`, markers, InfoWindow, Polyline | Key from `VITE_GOOGLE_MAPS_API_KEY`; billed as Dynamic Maps load |
| `frontend/src/components/MapViewWrapper.tsx` | Chooses Google when the key is usable, else Leaflet | A working non-Google fallback already exists |
| `frontend/src/components/MapView.tsx` | Leaflet with `https://{s}.tile.openstreetmap.org` tiles | The OSM community tile servers are not meant for production-scale use (OSM tile policy; not re-fetched today, unverified) |
| `frontend/src/pages/RoutesPage.tsx` | "Route planner": haversine over a hard-coded city coordinate table, 200 km fallback per unknown stop. No Google call | Distances are straight-line, not road |
| `apps/web/app/route_optimizer.py` | Mock geocoder (random coordinates for unknown addresses), mock traffic factors, haversine, placeholder keys `YOUR_GOOGLE_MAPS_API_KEY` | Not production routing |
| `apps/web/app/services/location_service.py` | Google Directions call (`maps.googleapis.com/maps/api/directions/json`) when a key is configured; `geocode_city` | Legacy Directions endpoint; key defaults to empty |
| `frontend/src/config/pricing.ts` | Internal cost assumption of INR 0.37 per Google geocode, directions, distance matrix request ($5 per 1000) | Matches the current paid rate for the first band |
| `frontend/src/lib/loadPlanner.ts` | Deterministic load planner: groups lines by (pickupSite, dropSite), first-fit-decreasing by weight, smallest truck first, fragile/stackable rule, one load per truck. No distances, no sequencing, no time windows | Pure library, easy to feed from a router |
| `apps/web/app/packer.py` (1416 lines) | 3D bin packer: `pack_cartons_optimized`, `calculate_optimal_truck_combination`, `optimize_fleet_distribution` | Handles within-truck geometry; does not know about stops |
| `frontend/src/lib/useTripLocationSharing.ts` | Opt-in browser `watchPosition`, 60 s ping gap, stops with the trip | Foreground web only |

Net finding: the real route planning today is not Google-powered at all. It is haversine plus mocks. So replacing Google costs little code and removes a future recurring bill.

### 1.3 Google pricing now (the $200 credit is gone)

- Since 1 March 2025 the monthly $200 credit was replaced by per-SKU free caps. Source: https://developers.google.com/maps/billing-and-pricing/overview (fetched 2026-11-29). The same page says higher caps apply to accounts eligible for "India pricing" (India-based customers billed in India); the numbers (a search summary said 70k/35k/7k) are **unverified** on Google's own page.
- Standard caps and rates per 1,000 events, from https://developers.google.com/maps/billing-and-pricing/pricing (fetched 2026-11-29; the page shows no effective date):
  - Essentials SKUs (Dynamic Maps, Geocoding, Compute Routes, Compute Route Matrix): 10,000 free per month. Price per 1,000 above that: Dynamic Maps $7.00 (10k-100k), $5.60 (100k-500k), $4.20 (500k-1M); Geocoding, Compute Routes and Compute Route Matrix $5.00, $4.00, $3.00.
  - Pro (traffic-aware routes): 5,000 free, $10.00 then $8.00, $6.00.
  - Legacy Directions Essentials $5.00 and Distance Matrix Essentials $5.00 after 10,000 free; the legacy Distance Matrix is billed per element (origins x destinations).
- Estimate (mine): 200 agencies x 20 plans a month x one 30-stop matrix (900 elements) = 3.6 million elements a month, which at the bands above is on the order of USD 5,000 to 8,000 a month for matrix alone, before maps and geocoding. Whether the bands are applied graduated or by total volume is not stated clearly on the page, so treat this as an order of magnitude. Self-hosted routing makes this cost roughly zero.
- Maps JS cost per map load at scale: 10,000 free loads a month, then $7.00 per 1,000. A dashboard map opened by 200 agencies, drivers and customers many times a day passes the cap quickly. Keep Google only if the owner wants Google imagery or Street View; otherwise use MapLibre (section 2).

## 2. Free and open alternatives for India

### 2.1 Routing engines

| Engine | License | Truck profile | India extract needs | Notes |
|---|---|---|---|---|
| OSRM | BSD-2 | Car/bike/foot out of the box; a truck profile is a custom Lua profile you write. No built-in hazmat or height logic | Geofabrik india PBF is about 1.6 GB (https://download.geofabrik.de/asia/india/index.html via search, 2026-11-29). Preprocessing RAM: one old blog reported almost 7 GB with MLD, a guide advises 16 GB plus swap for country extracts and about 25-30x the PBF in disk (~40-48 GB) (https://medium.com/logistimo-engineering-blog/osrm-data-generation-and-deployment-2f5a66269342; https://www.geospatialrouting.com/python-routing-engines-isochrone-mapping/deploying-osrm-with-docker-for-local-routing/). No authoritative current India figure: **measure the "peak bytes used" line** | Fastest matrices; first-class partner to VROOM; MLD recommended, CH for huge matrices |
| Valhalla | MIT | Built-in `truck` costing: height, weight, width, length, axle_load, axle_count, hazmat, use_truck_route; defaults 4.11 m height and 21.77 t (https://github.com/valhalla/valhalla/blob/master/src/sif/truckcost.cc and the API reference, search 2026-11-29) | Build RAM is higher; planet build peak reported about 40 GB, tiles about 75-100 GB for planet; no India figure found (https://github.com/valhalla/valhalla/discussions/3288, /3661). Serving a regional graph is light (about 1 GB process plus mapped tiles in a New York test) | Best open fit for "truck with limits". Matrix is slower than OSRM (about 1-2 s for 50x50 per one summary, unverified), request size capped by service limits |
| GraphHopper | Apache-2.0 core | Truck profile and some matrix/optimisation features are commercial; open core can do custom models with weight/height/width/length (sources conflict, **verify**) (https://www.graphhopper.com/open-source/) | Not measured | Skip: licensing ambiguity for a SaaS |
| OpenRouteService | GPL-3 code, hosted API | `driving-hgv` with length, width, height, axleload, weight, hazmat; works only where OSM carries the limits and assumes no defaults (https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/routing-options) | Public API only for trials | Free plan figures conflict across sources (matrix about 500 a day, 40 a minute, 3,500 elements per call per one source; directions about 2,000 a day). One source says `api.openrouteservice.org` is deprecated since 28 April 2026 and shuts after 2 November 2026 with a new `api.heigit.org` path (unverified; check the HeiGIT dashboard). Not suitable as a production dependency |

Important caveat for every engine: a comparison I found says none of the three ships a complete hazmat regulatory ruleset; hazmat is a binary avoid flag (https://www.geospatialrouting.com/routing-api-automation-fleet-integration/comparing-routing-engines-for-production/osrm-vs-valhalla-vs-graphhopper-for-freight-routing/). Truck limits only work where OSM has `maxheight`, `maxweight` and similar tags, and India coverage of those tags is thin (my expectation, unverified for India).

Public instances: the OSRM demo server and routing.openstreetmap.de allow reasonable non-commercial use, at most 1 request per second, valid user agent, attribution, no heavy use (https://github.com/Project-OSRM/osrm-backend/wiki/Demo-server, https://routing.openstreetmap.de/about.html, searched 2026-11-29). Not for a paid SaaS. Public Nominatim: absolute maximum 1 request per second across all of an app's users, identifying User-Agent, no autocomplete, no bulk or regular-interval geocoding above 4 requests per minute (https://operations.osmfoundation.org/policies/nominatim/). Treat all public instances as dev-only.

Recommendation: **OSRM (car profile, later a custom truck Lua profile) for matrices plus Valhalla `truck` costing for the final route shown to drivers**, both on one VPS; or start with Valhalla alone if the matrix size stays under its limits. Start with OSRM because VROOM speaks to it natively.

### 2.2 Tiles

- Use MapLibre GL JS with vector tiles. Protomaps PMTiles is one static file served with HTTP range requests, so it needs no tile server. Cloudflare R2 storage is about $0.015 per GB-month with no egress fee (secondary sources: https://github.com/thomasgauvin/protomaps-on-cloudflare, https://blog.pinballmap.com/2024/11/05/protomaps-tile-hosting/; searched 2026-11-29). The planet build is about 100-120 GB (sources disagree), but `pmtiles extract` can cut an India bounding box without downloading the planet. India extract size: not found (a Turkey extract was reported at about 3 GB), so expect single-digit GB, which is under one dollar a month on R2 (estimate).
- India boundary compliance: one source notes Indian rules expect the official boundary to be shown and that plain OSM-based tiles do not do this; a workaround is a Natural Earth or India-POV boundary overlay (https://github.com/pug-sh/maps, search summary, unverified legal position; owner should take legal advice before launch, as a wrong border is a real risk for an Indian product).
- Do not use `tile.openstreetmap.org` in production, which `MapView.tsx` does today.

### 2.3 Geocoding

- Nominatim (self-host, PostGIS) gives structured search but no typeahead; Photon (Apache-2.0, OpenSearch) gives search-as-you-type and uses Nominatim for import; Pelias supports extra datasets such as OpenAddresses (https://www.geoapify.com/nominatim-vs-photon-geocoder/, https://mapsi.dev/developers/pelias-vs-nominatim; search 2026-11-29). A vendor benchmark ranks Pelias above Photon above Nominatim, but it is not India-specific.
- Indian address quality in OSM (house numbers, pincodes, locality names): **not verified**; the search found no India-specific evidence. Plan for weak results on village and plot-level addresses. Practical mitigation: for B2B freight the "stop" is usually a known site (warehouse, mandi, factory). Let agencies drop a pin once on the map, store the lat/lng on the site record, and geocode only to find the area. That makes geocoding a convenience, not a dependency.
- Self-host Photon for India: not measured; the Nominatim import for a planet takes days on 64 GB (per the Photon comparison), India is far smaller. Measure before sizing.

### 2.4 Data gaps (owner must plan for these)

- Tolls: OSM has `toll=yes` and barrier tags but not fares. Toll amounts per plaza and vehicle class would be a maintained table (NHAI plaza list and rates). No open dataset verified. The mock `_estimate_toll_cost` in `route_optimizer.py` should be marked as an estimate in the UI.
- Ghat roads, night-ban windows, truck-entry timings per city, state-border permits and e-way bills: no open routable dataset found. Model as an editable "restriction" table per agency (time window, vehicle class, region) and feed it into the solver as time-window and avoid-area constraints. All "unverified: no source found".
- Live traffic: none in open engines. Use time-of-day speed factors by road class, which is also what the mock does, but make them calibrated from drivers' GPS history later.

## 3. Optimisation solvers

| Solver | License | Strength | Fit |
|---|---|---|---|
| Google OR-Tools (routing library) | Apache-2.0 | CVRP, time windows, capacities, multi-depot, pickup and delivery, custom constraints; large problems (10,000+ locations reported in production per https://www.pistack.xyz/posts/2026-06-16-self-hosted-vehicle-routing-optimization-vroom-jsprit-ortools/) | Most flexible, steeper to model; weaker solution quality than PyVRP on benchmarks |
| PyVRP | MIT | Hybrid genetic search; own docs report gap to best known solutions of 0.31% on CVRP and 0.65% on VRPTW at v0.14.0 versus OR-Tools 4.42% and 9.38% (https://pyvrp.readthedocs.io/en/latest/setup/benchmarks.html, search 2026-11-29); independent arXiv study agrees PyVRP leads on VRPTW (https://arxiv.org/pdf/2606.09196) | Best quality in Python; supports time windows, capacities, multiple depots, pickup-delivery via its model; you supply the matrix |
| VROOM | BSD-2 | C++ engine, talks to OSRM / Valhalla / ORS itself; JSON in, JSON out; one comparison says it targets 50-500 vehicles and 100-2000 locations, solving in 50-200 ms on 2 cores and 4 GB (same pistack URL, secondary, unverified) | Fastest to integrate: one HTTP call replaces matrix building |
| jsprit | Apache-2.0 | Java library | Adds a JVM; no advantage here |

Install size: recent `ortools` wheels are about 18-27 MB on Linux (older 9.8-9.10 Windows wheels exceeded 100 MB) (https://pypi.org/project/ortools/9.12.4544/ and sibling versions, searched 2026-11-29). PyVRP and VROOM wheel and image sizes: not found, check PyPI and the VROOM Docker image.

Runtime for 50-500 stops: no measured numbers for our data. From the vendor-neutral sources above: sub-second for VROOM at a few hundred jobs; PyVRP and OR-Tools are time-limit driven (typically 5-30 s) to get good solutions. Set a hard time limit of 10-20 s per plan and run it as an async job.

Fit with the existing code:

- `loadPlanner.ts` is a deterministic, I/O-free first-fit-decreasing group-by-route. Keep it as the **fast preview and the test oracle** (its comments promise determinism). Add a second stage, not a rewrite: loads from `planLoads` become the "shipments" (pickup, drop, weight, volume, time window from `pickupTo`) and the solver sequences stops and assigns vehicles. Because `planLoads` groups by exact (pickupSite, dropSite), it cannot combine consignments to nearby drops into one truck. That consolidation is precisely what a CVRP solver adds.
- `packer.py` stays the within-truck check: the solver uses weight and volume capacity, then the 3D packer validates each solver-chosen truck load and reports overflow, which goes back as a constraint (re-run with that item moved). Document this loop as an assumption: packability is checked after the solver, not inside it.
- Pick **VROOM first** (zero modelling, uses OSRM directly, handles capacity, time windows, skills, pickup-delivery, multi-depot) and keep **PyVRP** as the upgrade when solution quality or custom costs matter. OR-Tools is the fallback for constraints neither supports.

Where to host: a Cloudflare Worker is not suitable (Worker Python runs on Pyodide/WebAssembly and does not load compiled solver wheels; this is my assessment, unverified). Heroku-style dynos can run PyVRP or OR-Tools in memory terms (small) but have an ephemeral disk and no home for a 40 GB routing graph. What does work: **one small Linux VPS with Docker** running OSRM, VROOM and a thin FastAPI wrapper (the existing `apps/web` Python app is a natural base), behind Cloudflare. Hetzner prices rose twice in 2026: CX33 (4 vCPU, 8 GB) EUR 8.49 a month, CX43 (8 vCPU, 16 GB) EUR 15.99 but sold out or not orderable in some sources, CPX plans rose 144-175% (https://agentdeals.dev/hetzner-pricing-2026, https://byteiota.com/hetzner-june-2026-price-shock/; searched 2026-11-29, sources disagree on availability, check the live console). India-region VPS (latency) options and prices: not researched. Build the OSRM graph on a larger temporary machine or with swap, then run it on the small box (serving needs much less RAM than preprocessing, per the Valhalla discussions; OSRM serving RAM for India unverified).

## 4. Proposed architecture, cost, plan

### 4.1 Architecture (reuse first)

```
Browser / Capacitor app (React)
  MapLibre GL + PMTiles (R2)  <- replaces Google/Leaflet via MapViewWrapper (keep the same props)
  RoutesPage / Agency planner  -> POST /plan (Supabase Edge Function or apps/web FastAPI)
                                       |
                                       v
                          Routing VPS (Docker): OSRM(India) + VROOM  [+ Valhalla truck for final route]
                                       |
                 planLoads() preview  +  packer.py validation of each load
Supabase (existing): sites with lat/lng, plans, restrictions table, driver positions
```

- Keep `MapViewWrapper`'s provider switch; add `maplibre` as a third provider and make it the default. Google stays selectable per environment.
- Replace the haversine table in `RoutesPage.tsx` and the mocks in `route_optimizer.py` with calls to the VPS (road distance, duration, geometry). Drop the "random location for unknown address" behaviour: unknown address must return "not found, drop a pin".
- Plans are stored as data (loads, stops order, ETA, distance, toll estimate, assumptions) so agencies can edit, then publish jobs to drivers as today.
- Cache matrices by (site pair, vehicle class, time band) in the database; sites are repeated, so cache hit rate is high.
- Security and data safety: the VPS is internal, called only from the backend with a service secret; per-agency rate limit; no personal data goes to it, only coordinates; nightly OSM refresh job with a rollback to the previous graph.

### 4.2 Monthly cost for 200 agencies (estimates, USD)

| Item | Self-hosted OSM stack | Google stack (for comparison) |
|---|---|---|
| Routing VPS (OSRM + VROOM + Python API) | about 10-40 (EUR 8-35 per the Hetzner figures above; India-region price not researched) | n/a |
| Tiles (R2 storage plus requests) | under 5 | Maps JS about 7 per 1,000 loads after 10,000 free |
| Geocoding (self-hosted Photon, same VPS) | 0 extra if RAM allows, else 10 | 5 per 1,000 after 10,000 free |
| Matrices and directions | 0 | order of 5,000-8,000 at the stated usage (estimate above) |
| Backups, domain, monitoring | about 5-10 | same |
| **Total** | **about 25-70** | thousands |

Assumptions to confirm: 20 plans a month per agency, 30-stop matrices, few concurrent solver runs. Add 1 person-hour a month for the OSM refresh. The Android developer fee is separate (section 5).

### 4.3 Three phases (agent-days = one cheap GLM-5.3-Flash worker-day with Sonnet-class supervision; effort is my estimate)

| Phase | Scope | Agent-days (workers + supervision) |
|---|---|---|
| 1. Real distances | VPS with OSRM(India) built and measured (record peak RAM and disk); `/route` and `/matrix` endpoint; replace haversine in `RoutesPage.tsx` and mocks in `route_optimizer.py`; site lat/lng pin-drop; matrix cache; tests | 6 + 2 |
| 2. Open maps | MapLibre provider in `MapViewWrapper`, PMTiles India extract on R2, India-boundary overlay decision, Photon geocoding for the pin-drop search, toll and restriction tables (manual data entry screen) | 8 + 2 |
| 3. Fleet planner | VROOM integration, `loadPlanner.ts` as shipment generator plus packer validation loop, plan UI with stop order and ETA, background job and time limit, regression tests against the deterministic planner, then optional PyVRP spike | 10 + 3 |

Total about 26 worker days plus about 7 supervision days. Phase 1 alone delivers real road distances and is shippable.

## 5. Android app for all user types

### 5.1 Options compared

| Option | Reuse of React app | Background GPS in transit | Camera / offline / FCM | Effort (agent-days) | Verdict |
|---|---|---|---|---|---|
| PWA install | 100% | **Not possible**: geolocation is not available to service workers, a locked screen freezes the page and stops `watchPosition` (https://capawesome.io/blog/how-to-track-location-in-the-background-with-capacitor/ and https://github.com/OurHike/OurHike/issues/1182; searched 2026-11-29) | Web camera OK; offline via service worker; web push works on Android Chrome | 2-4 | Fine for agency and customer; fails the driver requirement |
| Trusted Web Activity (Bubblewrap/PWABuilder) | 100%, about 800 KB wrapper | Same web limits (it runs in Chrome) | Same | 3-5 | Fails the driver requirement for the same reason |
| **Capacitor wrapper** | 90-95%, same React build in a WebView | Yes, with a native plugin running a foreground service: Capawesome (writes positions to native SQLite queue and uploads in batches), Cap-go, or capacitor-community (https://capawesome.io/docs/sdks/capacitor/background-geolocation/, https://github.com/Cap-go/capacitor-background-geolocation; searched 2026-11-29). Official `@capacitor/geolocation` is foreground only | Native camera plugin, FCM via `@capacitor/push-notifications`, offline queue in SQLite/IndexedDB, Hindi from existing i18n | 12-18 | **Recommended** |
| React Native / Flutter rewrite | Under 20% (screens, state, API layer rebuilt) | Yes | Yes | 60-100 (estimate) | Only if native feel justifies a second codebase; not now |
| Kotlin native | 0% | Best control | Yes | 90-140 (estimate) | No: duplicate everything for a small team |

Google Play warns that apps that are only a website in a WebView can be rejected under its spam policy (https://www.mobiloud.com/blog/publishing-pwa-app-store/, summary), so the Capacitor build must use real native features. Background location, camera for proof of delivery and push give it those.

### 5.2 Driver needs on Android (what to build)

- **Background GPS in transit.** Start a foreground service of type `location` when the driver taps Start Journey while the app is visible; Android keeps delivering fixes after the app is minimised, with a mandatory persistent notification. Without `ACCESS_BACKGROUND_LOCATION` you cannot start such a service from the background, so start it on a user tap only (https://support.google.com/googleplay/android-developer/answer/16965181). Android 14 and later require a declared foreground service type and the `FOREGROUND_SERVICE_LOCATION` permission, plus a Play Console declaration with description and a demo video. If the design needs tracking that starts without the app visible, `ACCESS_BACKGROUND_LOCATION` and its declaration are required. **Design to avoid needing it.**
- **Battery optimisation.** Manufacturer task killers (Xiaomi, Oppo, Vivo, Samsung, common in India) can still kill a foreground service. Mitigations: in-app guide to exempt the app from battery optimisation, a visible gap indicator on the agency's tracking page, and last-known-position sync on resume. Not verified per brand; test on at least 3 low-cost phones.
- **Play Store policy.** For background location Google asks for: permissions declaration form in Play Console (App content, Sensitive app permissions, Location), a video of 30 seconds or less showing the feature, the prominent in-app disclosure shown before the runtime prompt, and a privacy policy both in the app and on the store listing; approval depends on background access being core to the app (https://www.appsubmitter.io/app-rejection-guides/google-play-background-location-policy/, https://appcompliance.io/blog/google-play-april-2026-permission-changes/; searched 2026-11-29, secondary sources, confirm on the Play Console help pages). The April 2026 update also changed foreground-service and location rules, with several changes due 27 January 2027 (same appcompliance.io page; check dates before the build).
- **Repo conflict to settle first.** `docs/USER-GUIDE-DRIVER.md` section 6 says GPS is sent automatically after Start Journey (6A) while 6B (share with agency) is an opt-in switch, and the Growth plan copy was reworded to "opt-in driver location sharing" (`docs/USER-REQUIREMENTS.md` line about product copy). The pending driver consent decision for automatic location writes must be answered before any Android build, because the Play prominent disclosure forces an explicit, specific, up-front consent screen anyway. Recommended answer: one consent screen at Start Journey (what is collected, who sees it, when it stops), stored as a consent record, with the toggle kept for pausing.
- **Camera for KYC and proof of delivery.** Use the Capacitor camera plugin, compress on device, upload to Supabase Storage; do not store originals on the phone longer than needed.
- **Offline queue.** Weak networks are the norm: queue status changes, POD photos and GPS points locally (SQLite/IndexedDB), retry with idempotency keys, show "waiting to sync" state. Existing server writes must accept replays safely (backend rule in the owner's global checklist).
- **Push (FCM).** Job offers, status changes, document expiry. Needs a Firebase project, `google-services.json`, and an FCM token table keyed to user and device.
- **Hindi.** The app already has a language switch (used in `RoutesPage.tsx`); check that all driver screens are translated, and test Devanagari rendering in the WebView. Voice prompts are out of scope.
- Customers and agencies: the same app, role-based routes as on the web. Customers may prefer the plain PWA; offer both from one codebase.

### 5.3 One recommendation and owner tasks

Recommendation: **Capacitor Android app, single APK/AAB for all roles, role chosen at login**, built from the existing `frontend`, with a background-location plugin (evaluate Capawesome's, which may be licensed, and Cap-go's open one in a one-day spike), FCM, camera, and an offline queue. Effort: about 12-18 agent-days plus 3-4 supervision days, spread over the three phases (in parallel with phase 1 or 2).

Play Store (verify live before paying):

- Account: US$25 one time, non-refundable (https://www.testerscommunity.com/blog/google-play-developer-account-guide and others; searched 2026-11-29).
- Personal accounts created after 13 November 2023 need a closed test with at least 12 testers for 14 continuous days before production; organization accounts need a D-U-N-S number and are exempt; D-U-N-S approval can take 1-4 weeks per one source. Identity verification (ID, address, phone) is mandatory for new accounts from September 2026 per one source; conflicting sources on converting personal to organization later, so **register as an organization if there is a registered business**, since the app will be a company product.
- New apps must target the API level Google requires (Android 16 / API 36 from 31 August 2026 per one source, https://github.com/heshamelmasry77/StackSave/issues/16 as summarised in search) and be uploaded as an Android App Bundle.
- Review timeline: production review up to about 7 days per source, background-location declarations may take longer (unverified; plan 2-4 weeks of buffer including back-and-forth).

Owner must do (the agent cannot):
1. Create the Play developer account and pay the fee (and obtain a D-U-N-S number if registering as an organization).
2. Hold the signing keys: let Play App Signing manage the app signing key; keep the upload keystore offline with a backup; never commit it.
3. Publish a privacy policy URL covering location, camera, KYC documents and retention, and decide the retention periods.
4. Fill the Data safety form and the location permissions declaration; record the 30 second demo video(s).
5. Decide the driver consent question (section 5.2) and the India map-boundary position.
6. Provide 12 tester accounts if using a personal account.
7. Create the Firebase project for FCM.

Rough Android total: US$25 plus about 2-5 weeks calendar time, mostly waiting on account verification, closed testing and review.

## 6. Feeding worker briefs: Stitch, code index, dependency graph

Keep it small; one brief per slice, each brief names a file list, acceptance test, and what not to touch.

- **Dependency graph (Graphify / CodeGraph).** Run the graph on `RoutesPage.tsx`, `MapViewWrapper.tsx`, `loadPlanner.ts`, `route_optimizer.py`, `location_service.py` to list callers before changing any signature; attach the caller list to the brief as the "blast radius". Needed because `loadPlanner.ts`' determinism is relied on by tests. Existing `frontend/src/graphify-out/` is a stale snapshot; re-run `graphify update .` first.
- **Semantic code index (Roo / Repowise).** Use it to find existing patterns a worker must reuse: Supabase API wrappers in `services/supabaseApi`, the `useTripLocationSharing` hook and `tripLocationSharing` scheduler (reuse for the native bridge), i18n usage. Put the three or four top hits in each brief so a Flash worker does not invent a second pattern. Repowise flagged the pages in this plan as hotspots (churn); call its risk tool before editing `PackingPage.tsx`, `TrackingPage.tsx`, `Dashboard.tsx` per the repo's CLAUDE.md.
- **Stitch.** UI slices only: driver trip screen with consent and "tracking active" state, offline-queue status chip, plan result screen (stop order, ETA, load fill), map legend. Follow the repo policy: `stitch_status` first, reuse the existing project and design system, no automatic retries, adapt output to the repo's Tailwind components, then verify at desktop and mobile widths. Do not use Stitch for the solver, routing service or Capacitor plumbing.
- Brief template for a GLM worker: goal in one sentence, files to read and files allowed to edit, the graph blast radius, the code-index examples to imitate, the exact test or command that proves it, and the stop rule (report instead of widening scope). Supervisor checks with the repo gates, never with the worker's own claim.

## 7. Open items and unverified list

- Offline Google data format and any non-ToS-violating export: none found; treated as not viable.
- India-specific numbers not found: OSRM and Valhalla RAM/disk for the India graph, PMTiles India extract size, OSM address completeness for India, Photon India import size. First task in phase 1 is to measure and record them in `evidence/`.
- Google "India pricing" free caps: stated to exist, figures unverified on Google's own page.
- Hetzner availability and the India-region alternative: sources conflict; check live.
- OpenRouteService quotas and endpoint migration: sources conflict.
- Toll fare data, ghat and permit data: no open source found.
- Play policy dates for 2026-2027: from secondary sites; confirm on Play Console help.
- Whether the OSM community tile server is currently acceptable for the app's traffic: not re-checked, avoid in production regardless.
