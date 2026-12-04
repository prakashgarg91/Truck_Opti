# Outgoing webhooks (#70)

Agencies can have TruckOpti tell a client's system when an LR changes status. They manage this on
**ERP > Webhooks** (`/agency/webhooks`, owner or dispatcher).

## How it works

1. A row in `agency_consignment_events` (LR created, picked up, in transit, delivered, receipt confirmed,
   disputed) fires a trigger. The trigger queues one delivery per **active** endpoint that subscribes to that
   event. Paused or revoked endpoints get nothing, and nothing is replayed after a resume.
2. The `webhook-dispatch` Edge Function, started every minute by Supabase Cron, claims up to 25 due deliveries,
   sends them (5 at a time, 10 second timeout, redirects not followed) and records each result.
3. Retries: 1 min, 5 min, 30 min, 2 h, 6 h, 12 h, 24 h, then the delivery fails (8 tries). A test ("ping") is
   tried once.
4. After 5 deliveries in a row fail for good, the endpoint pauses itself (`paused_reason = 'failing'`).
   Resuming clears the count.

Every request carries:

| Header | Value |
|---|---|
| `TruckOpti-Signature` | `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the endpoint's signing secret>` |
| `TruckOpti-Event` | event type, for example `consignment.delivered`, or `ping` |
| `TruckOpti-Delivery` | delivery id, the same on every retry (for de-duplication) |
| `User-Agent` | `TruckOpti-Webhooks/1` |

The body holds the event id, type, time and `data` with the consignment id, GR number, status, previous
status, order id and client order reference. It never holds notes, people, phone numbers or prices. The
receiver's check (Node.js) is shown on the page.

## Address rules (checked in the database and again before every send)

https only, port 443 only, at most 500 characters, no user name or password, no IP addresses, no
`localhost` or private-network names (`.local`, `.internal`, `.lan`, `.corp`, `.home.arpa` and similar).

Just before each send, the sender also looks up the host name (A and AAAA) and refuses it unless every
address is on the public internet: loopback, private, link-local (including cloud metadata), carrier-grade
NAT, documentation, multicast and IPv4 hidden inside IPv6 are all refused. Such an attempt is recorded as
`private_address`; a name that does not resolve is `dns_failed`. Neither is fetched.

What remains: `fetch` looks the name up again on its own, so a host whose DNS answer changes between the
two lookups (DNS rebinding) is not fully stopped. The other limits still hold for it: redirects are never
followed, the receiver's body is never read, and only the status code is kept.

## Plan

Adding an endpoint, resuming one, rotating its secret and sending a test use the same plan check as ERP
connections (`agency_subscription_assert(agency, 'erp', 0)`). Pausing and revoking always work. While
enforcement is off, nothing is refused.

## Owner setup (one time per Supabase project) [OWNER]

Nothing is sent until all four steps are done. The migration alone only queues deliveries.

1. Apply migration `20261203080000_agency_webhooks.sql`.
2. Make a random secret of at least 32 characters (for example `openssl rand -hex 32`) and set it as a
   function secret: `supabase secrets set WEBHOOK_DISPATCH_SECRET=<value>`. Keep it in the password manager.
3. Deploy: `supabase functions deploy webhook-dispatch --no-verify-jwt`.
4. Supabase Dashboard > Integrations > Cron > Create job:
   - Name: `truckopti-webhook-dispatch`
   - Schedule: every minute (`* * * * *`)
   - Type: Supabase Edge Function, method POST, function `webhook-dispatch`
   - Header: `Authorization: Bearer <the same secret>`
   - Body: `{}`

Check: on the Webhooks page add an endpoint pointing at a request inspector you control, press
**Send test**, and within a minute the delivery shows **Delivered**. The function answers
`{"ok":true,"claimed":n,"delivered":n,"retrying":n,"failed":n,"unrecorded":n}`.

## Turning it off

Disable the Cron job. Deliveries stay queued and resume when the job is enabled again. An agency can pause
or revoke its own endpoints at any time.

## Pilot status (decided 2026-12-04)

`webhook-dispatch` is intentionally NOT deployed on the pilot or staging. No pilot agency needs outbound
webhooks, and a public function plus a shared secret is attack surface with no benefit yet. The tables and the
Webhooks page exist, so endpoints can be configured but nothing is delivered until the function is deployed.

Deploy it only as one reviewed change, with all of these:

1. A generated high-entropy `WEBHOOK_DISPATCH_SECRET` (never a default) set as a function secret.
2. HMAC signing of every delivery (already in `supabase/functions/_shared/webhooks.ts`).
3. The SSRF guard that refuses hosts resolving to private addresses (already in the function; test it against a
   private-address endpoint before enabling).
4. The Supabase Cron job above (every minute, Bearer secret).
5. A request-inspector round trip as described in "Check".
