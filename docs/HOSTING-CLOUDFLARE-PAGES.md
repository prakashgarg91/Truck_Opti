# Hosting the frontend on Cloudflare Pages

Plain steps for the owner (Prakash) to host the TruckOpti frontend for free
long-term on Cloudflare Pages. The frontend is a static Vite build — no app
server needed. The settings files `frontend/public/_redirects` and
`frontend/public/_headers` are already in the repo and ship with every build.
Prices, quotas and exact menu wording change; check the Cloudflare dashboard
for current limits.

## 1. Create the Cloudflare account

1. Go to https://dash.cloudflare.com/sign-up and create an account with your
   email and a strong password (use your password manager).
2. Verify the email when Cloudflare asks.

## 2. Connect the GitHub repository

1. In the Cloudflare dashboard, go to **Workers & Pages → Create → Pages →
   Connect to Git**.
2. Authorise Cloudflare to read your GitHub account, then pick the TruckOpti
   repository.
3. Choose the production branch: `main`.

## 3. Build settings

Use these values in the "Set up builds and deployments" screen:

| Setting | Value |
|---|---|
| Framework preset | None |
| Build command | `cd frontend && npm ci && npm run build` |
| Build output directory | `frontend/dist` |
| Root directory (advanced) | leave empty (the build command already enters `frontend/`) |

Also add an environment variable `NODE_VERSION` = `24` (the Node version the
build is verified with locally). Set it for the Production environment.

## 4. Environment variables (Production)

Set these under **Settings → Environment variables**, scope **Production**.
Names and meaning come from `frontend/.env.example` and
`docs/ENV-CHECKLIST.md`; all of them are public values baked into the JS
bundle, so never put a secret in a `VITE_` variable.

| Name | Value |
|---|---|
| `VITE_SUPABASE_URL` | your Supabase project URL (`https://<project-ref>.supabase.co`) |
| `VITE_SUPABASE_ANON_KEY` | the Supabase anon (public) key |
| `VITE_RAZORPAY_KEY_ID` | the Razorpay live key id (must match the server secret's mode) |
| `VITE_APP_URL` | `https://www.truckopti.in` |
| `VITE_SUPPORT_EMAIL` | `support@truckopti.in` (set up in step 7) |
| `VITE_SENTRY_DSN` | your Sentry DSN, or leave empty to keep error reporting off |
| `VITE_GOOGLE_MAPS_API_KEY` | your Google Maps browser key (optional — without it the app falls back to Leaflet/OpenStreetMap) |

Google-only sign-in switches (keep all three `false`):

| Name | Value |
|---|---|
| `VITE_AUTH_EMAIL_OTP_ENABLED` | `false` |
| `VITE_AUTH_PHONE_OTP_ENABLED` | `false` |
| `VITE_AUTH_PASSWORD_ENABLED` | `false` |

Leave `VITE_ALLOW_TEST_RAZORPAY_ON_PRODUCTION` unset (`false`) so test-mode
Razorpay keys cannot be used on the live site.

Set the variables scope to **Production only**, and turn off preview
deployments (**Settings → Builds & deployments → branch deploy controls**, so
only the production branch builds). Preview builds would otherwise publish
extra public `*.pages.dev` URLs built with the same production values.

After the first deploy, check the build log shows the Vite build succeeded and
the deployment URL loads the app.

## 5. Custom domain truckopti.in

1. In the Pages project: **Custom domains → Set up a custom domain**.
2. Enter `www.truckopti.in`. Confirm; Cloudflare adds the DNS record for you if
   the domain's DNS is already in this Cloudflare account.
3. Repeat for `truckopti.in`, then add a redirect rule so the bare domain sends
   visitors to `www.truckopti.in` (the site's canonical URL — see the
   `canonical` tag in `frontend/index.html`). The simplest way is a
   **Bulk Redirect** or a Page Rule in the Cloudflare dashboard for the zone.
4. Wait for the certificates to become Active.

## 6. After the domain works: reconnect the services

1. **Supabase Auth redirect URL:** in the Supabase dashboard, go to
   **Authentication → URL Configuration** and add
   `https://www.truckopti.in/auth/callback` to the Redirect URLs (this is the
   path the app sends with the Google OAuth round trip). Keep the existing
   staging/local redirect URLs so those keep working. Also set the Site URL if
   you want it to be the production domain.
2. **Google OAuth authorised origins:** in the Google Cloud console
   (https://console.cloud.google.com/apis/credentials), open the OAuth client
   your Supabase Google provider uses, and add to **Authorised JavaScript
   origins**: `https://www.truckopti.in` and `https://truckopti.in`. The
   **Authorised redirect URIs** stay on your Supabase callback
   (`https://<project-ref>.supabase.co/auth/v1/callback`) because Google
   sign-in runs as a Supabase OAuth round trip.
3. If you set `VITE_GOOGLE_MAPS_API_KEY`, restrict that key in Google Cloud to
   the HTTP referrers `www.truckopti.in/*` and `truckopti.in/*`.

## 7. support@truckopti.in email (Cloudflare Email Routing)

Cloudflare Email Routing forwards mail for your domain to an inbox you already
use — no mail server to run.

1. In the Cloudflare dashboard, select the `truckopti.in` zone, then go to
   **Email → Email Routing**.
2. Add your personal inbox as a **destination address** and click the
   verification link it emails you.
3. Create a routing rule: match `support@truckopti.in` → send to your personal
   inbox.
4. Keep `VITE_SUPPORT_EMAIL` set to `support@truckopti.in` (step 4) so the app
   shows this address to customers.

Check the Cloudflare dashboard for current limits on Email Routing.

## 8. Rolling back a bad deploy

1. In the Pages project, open **Deployments**.
2. Find the last known-good deployment and open its menu.
3. Choose **Rollback to this deployment** (or "Retry deployment" for a failed
   one). The good build goes live again immediately — no rebuild needed.

## Optional: Content-Security-Policy (suggestion only — NOT active)

The `_headers` file deliberately ships no Content-Security-Policy: the app
loads Razorpay checkout, Google Identity, Google Maps, Google Fonts, Supabase
and Sentry from third-party origins, and a wrong CSP would silently break
payments, sign-in or maps. If you later want one, test it in a preview
deployment first with a report-only header, based on this suggestion (origins
taken from the app code; add your Supabase and Sentry hosts):

```
# Content-Security-Policy-Report-Only: default-src 'self'; script-src 'self' https://checkout.razorpay.com https://accounts.google.com https://maps.googleapis.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src https://fonts.gstatic.com; img-src 'self' data: blob: https://*.supabase.co https://maps.googleapis.com https://accounts.google.com; connect-src 'self' https://*.supabase.co https://checkout.razorpay.com https://o<org>.ingest.sentry.io; frame-src https://accounts.google.com https://checkout.razorpay.com; worker-src 'self' blob:; upgrade-insecure-requests
```

Check the Cloudflare dashboard for current Pages limits (build minutes,
bandwidth, requests) before relying on specific numbers.

## Pilot deployment record (2026-11-30)

The pilot frontend is live at https://truckopti-pilot.pages.dev (Cloudflare Pages project `truckopti-pilot`, Direct Upload, account `Prakashgarg91@gmail.com`). The live site `www.truckopti.in` was not touched.

How it was built and uploaded (repeat this for every pilot release):
1. Build from a CLEAN copy of the repo that has no `frontend/.env*` files (your real `.env` holds the maps key, Sentry and Razorpay values that must not leak into the pilot), with only these variables set: `VITE_SUPABASE_URL=https://ekyposovbburubgnlfrl.supabase.co`, `VITE_SUPABASE_ANON_KEY=<the pilot anon key, a public value>`, `VITE_AUTH_EMAIL_OTP_ENABLED=false`, `VITE_AUTH_PHONE_OTP_ENABLED=false`, `VITE_AUTH_PASSWORD_ENABLED=false`, `VITE_APP_URL=https://truckopti-pilot.pages.dev`, then `npm run build`.
2. Zip the contents of `frontend/dist` (with deflate compression; the PGlite files make it about 22 MB raw and 7 MB zipped).
3. Cloudflare > Workers & Pages > truckopti-pilot > Create deployment > upload the zip.
4. Check: the home page and a deep link such as /login return 200, and `scripts/prod/production_checks.mjs` still passes for the pilot ref.
Not included on purpose: the Google Maps key (its referrer list does not include this address), Sentry, Razorpay.

Supabase pilot Auth settings applied with a minimal `config push` (only these two properties): Site URL `https://truckopti-pilot.pages.dev`, redirect URL `https://truckopti-pilot.pages.dev/**`.
Google OAuth client `client1` (project TruckOpti): added JavaScript origin `https://truckopti-pilot.pages.dev` and redirect URI `https://ekyposovbburubgnlfrl.supabase.co/auth/v1/callback` (nothing removed).
STILL TO DO BY THE OWNER: in the Supabase pilot dashboard, Authentication > Providers > Google: enable it, paste the client ID `87428468283-vbpi2c3guqg968no40i0k29ivjv3msgn.apps.googleusercontent.com` and a client secret. Google no longer shows an existing secret: in Google Cloud > TruckOpti > Google Auth Platform > Clients > client1 use "Add secret" (the old production site keeps working with its own secret), copy the new one once and paste it into Supabase. Then sign in once on the pilot site with Google and send me a message: I will give you the SQL that makes you admin.

### Support mailbox and pilot redeploy (2026-11-30)
Cloudflare Email Routing is enabled for truckopti.in: `support@truckopti.in` forwards to the owner's Gmail (rule active, destination verified). Email Routing added only MX (3), SPF TXT and a DKIM TXT record; the two proxied CNAMEs for the live site were not changed (site still answers 301 -> www). The pilot was rebuilt cleanly with `VITE_SUPPORT_EMAIL=support@truckopti.in` and redeployed (bundle `index-Cp0mGM_E.js`). Not yet tested: sending a real mail to support@ and seeing it arrive (do this once from another address).

### Pilot Google sign-in and first admin (2026-11-30)
Google provider is enabled on the pilot Supabase project (client `client1`, one active client secret; the owner pasted it). First Google sign-in on https://truckopti-pilot.pages.dev succeeded and `/admin` loads. The owner's account (prakashgarg91@gmail.com) was granted `role = 'admin'` in `public.users` with a one-row update. Still open: real test mail to support@truckopti.in from another address; pilot DB password reset for the backup rehearsal.

### Pilot on its own domain (2026-11-30)
The pilot is served at https://app.truckopti.in (Pages custom domain; Cloudflare added only a CNAME `app`). `pages.dev` still works and is the rollback. Google client origin and Supabase redirect URL (`https://app.truckopti.in/**`) were added, Site URL is now `https://app.truckopti.in`, and the build uses `VITE_APP_URL=https://app.truckopti.in` (bundle `index-CCF6L1lF.js`). Google sign-in was verified on the new host (landed on /admin). Apex/www are unchanged and still point at the old Heroku site, whose database (old Supabase project jbxncejtcbpcronndqlx, paused) no longer resolves, so www.truckopti.in/agency/dashboard shows "Something went wrong". Decision for the owner: point www at the pilot, or leave the old site until launch.
Read-only checks on the pilot: evidence/pilot/production-checks-2026-11-30.md (25 of 26 pass; razorpay-webhook answers 500 until its webhook secret is set).

### truckopti.in and www now redirect to the pilot (2026-11-30)
The old live site (Heroku build with no working backend: "Google sign-in needs setup", offline-only) was replaced for visitors by a Cloudflare Redirect Rule: `(http.host in {"truckopti.in" "www.truckopti.in"})` -> `concat("https://app.truckopti.in", http.request.uri.path)`, 307, query string preserved. The apex and www CNAME records to Heroku were NOT changed or deleted.
Rollback: Cloudflare > truckopti.in > Rules > Redirect Rules > delete the rule "Send apex and www to app.truckopti.in (pilot)". The old Heroku site returns immediately.
Verified: truckopti.in, www.truckopti.in/login and www.truckopti.in/agency/dashboard?x=1 answer 307 to the same path on app.truckopti.in; MX records (3) still present.
Follow-up once the owner chooses: when the pilot is the permanent home, switch to a 301, and add `https://www.truckopti.in` / `https://truckopti.in` nowhere else (OAuth only ever sees app.truckopti.in).

### Auto-deploy for the pilot: every merge to main goes live (2026-12-04)
Why a new Pages project: `truckopti-pilot` is a Direct Upload project, and Cloudflare's docs say a Direct Upload project cannot be switched to Git integration later; automatic deployments need a new project connected to Git. Keep `truckopti-pilot` untouched as the rollback.

Owner steps (about 15 minutes, all in the Cloudflare dashboard):
1. Workers & Pages > Create > Pages > Connect to Git > GitHub. Give Cloudflare access to the `Truck_Opti` repository only, then pick it.
2. Project name `truckopti-app`. Production branch `main`. Framework preset None. Build command `cd frontend && npm ci && npm run build`. Build output directory `frontend/dist`. Root directory empty.
3. Environment variables, Production (all are public values; never put a secret in a `VITE_` variable):

| Name | Value |
|---|---|
| `NODE_VERSION` | `24` |
| `VITE_SUPABASE_URL` | `https://ekyposovbburubgnlfrl.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | the pilot's anon (public) key: Supabase > truckopti-pilot > Project Settings > API keys. Not the service_role key. |
| `VITE_APP_URL` | `https://app.truckopti.in` |
| `VITE_SUPPORT_EMAIL` | `support@truckopti.in` |
| `VITE_AUTH_EMAIL_OTP_ENABLED` | `false` |
| `VITE_AUTH_PHONE_OTP_ENABLED` | `false` |
| `VITE_AUTH_PASSWORD_ENABLED` | `false` |

   Leave unset, as in the manual pilot builds: `VITE_RAZORPAY_KEY_ID` (until the Razorpay gate G2 is decided), `VITE_SENTRY_DSN`, `VITE_GOOGLE_MAPS_API_KEY`, `VITE_ALLOW_TEST_RAZORPAY_ON_PRODUCTION`.
4. Save and Deploy. When the build shows Success, open the project's `*.pages.dev` address and check the home page and `/login` load.
5. Settings > Builds & deployments > Branch control: production branch `main`, preview branches **None** (preview builds would publish extra public addresses built with the pilot values).
6. Move the domain: `truckopti-pilot` > Custom domains > `app.truckopti.in` > Remove. Then `truckopti-app` > Custom domains > Set up a custom domain > `app.truckopti.in`. Wait until it shows Active (the site is unreachable for those few minutes). The address stays the same, so Supabase Auth and the Google client need no change.
7. Zone `truckopti.in` > Caching > Configuration > Browser Cache TTL > **Respect Existing Headers**, so the app's own `_headers` (no-cache for the service worker) reach phones and a new release shows up at once.

From then on every push to `main` builds and goes live by itself, whether it comes from a merged pull request or a direct push; the manual zip upload is no longer used. Cloudflare does not wait for the GitHub checks: it builds as soon as `main` moves, and the GitHub workflow runs alongside it. What protects the live site: a build that fails is never published (the previous version stays live), and the main-only policy in `AGENTS.md` ("Push `main` only after tests pass") means the full local checks (`npx vitest run`, `npx tsc --noEmit -p .`, `npm run -s lint`, `npm run -s build` in `frontend/`, and the root DB and Edge gates) must pass before any push. If a bad change still goes live, use the rollback below.

Rollback: `truckopti-app` > Deployments > the last good deployment > Rollback to this deployment (instant). If the new project itself is the problem, move `app.truckopti.in` back to `truckopti-pilot` (step 6 in reverse).

Checked on 2026-12-04: a clean clone with no `.env` files and the variables above builds with `npm ci && npm run build` in about 70 seconds, 156 files, 23 MB, largest file 10 MB (`pglite-*.wasm`), with `_headers` and `_redirects` in `dist`. Cloudflare's Free plan allows 500 builds a month, one at a time, 20 minutes each, 20,000 files per site and 25 MiB per file.
