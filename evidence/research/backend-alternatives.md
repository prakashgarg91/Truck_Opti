# Backend alternatives to Supabase for TruckOpti: cost, risk, and when to move

Date: 2026-11-29. Research only. No code, config, or git state was changed.

## 0. Method, sources, and honesty about numbers

- Read first: `evidence/pocketbase-spike/01-sql-functions.md`, `02-policies-triggers-schema.md`, `03-edge-and-frontend-surface.md` (the opening sections and the targeted lines on cron, realtime, storage, auth, and effort; not every line), `docs/PRODUCTION-CUTOVER.md` (the head and the rollback and backup steps), and `D:\Github\Serdroid\README.md` lines 135-145 and 375-400.
- Every price below was fetched on 2026-11-29 from the URL named beside it. The fetch tool summarises pages, so a number is "as reported by the fetch of that URL on that date". Re-check on the vendor page before you pay anything.
- Assumed rates (mine, not verified): Rs 85 per USD (given by owner); Rs 100 per EUR.
- "UNVERIFIED" means I could not confirm it from a page. Effort figures in agent-days are my estimates, not measurements.
- Revenue assumption for ratios: blended Rs 1,200 per agency per month (mix of Rs 499 / 1,999 / 4,999 plans; the real mix is unknown).

Facts about the product taken from the repo (spike files): about 80 tables, 14 tables in the `supabase_realtime` publication and 6 realtime channels, 3 storage buckets (the spike's policy section says 4 buckets in one place and 3 in another), 23 Edge functions, 2 `pg_cron` jobs (with an external-script fallback), advisory locks and a gap-free invoice counter in SQL, phone OTP by SMS or WhatsApp plus email OTP, 42 frontend files import `lib/supabase` directly.

## 1. Bottom line first

1. The Supabase bill is not the real problem at scale. At 1,000 agencies with about 10 active users each, a sensible setup costs about Rs 20,000 per month, roughly 1.7% of an assumed Rs 12 lakh revenue (section 2).
2. The bill hurts only at the very start: Rs 2,100 per month (Pro) against, say, 5 agencies paying Rs 499 (Rs 2,500 revenue). Adding the $100 PITR add-on makes it worse. This is a pilot-stage cash-flow problem, not a scaling problem.
3. MAU billing is a non-issue: Pro includes 100,000 MAU. 1,000 agencies x 10 users = 10,000 MAU.
4. Self-hosting the Supabase stack saves about Rs 0-1,000 per month at 50 agencies and about Rs 14,000 per month at 1,000 agencies, in exchange for being your own DBA, on-call engineer, and backup owner for a payments system. Not worth it before the triggers in section 8.
5. Every Postgres-preserving option avoids the worst PocketBase risks (advisory locks, gap-free numbering, RLS). Only Supabase and self-hosted Supabase keep the frontend, RLS, RPC and Edge code unchanged. Everything else costs a rewrite or a lot of glue.

## 2. Supabase itself (hosted)

Sources: https://supabase.com/pricing , https://supabase.com/docs/guides/platform/compute-and-disk , https://supabase.com/docs/guides/platform/manage-your-usage/monthly-active-users , https://supabase.com/docs/guides/platform/manage-your-usage/egress , https://supabase.com/docs/guides/platform/backups , https://supabase.com/docs/guides/platform/regions , https://supabase.com/docs/guides/functions/limits (all fetched 2026-11-29).

### Plan facts

| Item | Free | Pro | Team |
|---|---|---|---|
| Base price | $0 | from $25/month | from $599/month |
| Compute | Nano (shared, up to 0.5 GB) | $10/month credit covers one Micro | same |
| MAU included / overage | 50,000 | 100,000, then $0.00325 per MAU | same |
| Database | 500 MB | 8 GB disk per project, then $0.125/GB | same |
| Egress (uncached / cached) | 5 GB / 5 GB, no overage charge | 250 GB / 250 GB, then $0.09 / $0.03 per GB | same |
| Storage | 1 GB | 100 GB, then $0.0213/GB | same |
| Backups | Page does not say; docs tell free users to run `supabase db dump` themselves | Daily, 7 days kept | Daily, 14 days |
| PITR | Not included | Add-on: $100/month (7 days), $200 (14 days), $400 (28 days); works on every compute size; enabling it stops the daily backups | same |
| Pausing | Pauses after 1 week of inactivity; 2 active projects | Never | Never |
| Edge Functions | 500,000 invocations | 2 million, then $2 per million | same |
| Realtime | 200 concurrent peak, 2M messages | 500 concurrent peak (then $10 per 1,000), 5M messages (then $2.50 per million) | same |

Compute sizes (monthly, fetched): Micro about $10 (shared CPU, 1 GB, 60 connections), Small about $15 (2 GB, 90 connections), Medium about $60 (4 GB, 120), Large about $110 (2 dedicated vCPU, 8 GB, 160), XL about $210 (16 GB, 240), 2XL about $410. On Pro the $10 credit is netted against whichever size you pick, so Small costs $25 + $15 - $10 = $30 total.

Other facts that matter:
- Mumbai (`ap-south-1`) is a listed region. The region cannot be changed after a project is created (same regions page).
- Backups do not include Storage objects, and daily backups exclude custom-role passwords (backups page). Plan a separate copy of the 3 buckets.
- Edge Function limits (hosted): 2 s CPU time per worker, 256 MB memory, 400 s wall clock on paid plans, outbound ports 25 and 587 blocked. The invoice PDF plus SES function (admin-backfill-invoice-delivery) is the one most exposed to the CPU and memory limits (the spike rates it "High").
- The page did not state whether Micro is production-suitable. My view: Micro (1 GB, 60 connections, shared CPU) is thin for 23 Edge functions plus realtime plus RLS-heavy RPCs. Use Small as the floor for a paying production project; confirm by load test on staging.

### Real monthly cost, 50 / 200 / 1,000 agencies, about 10 active users each

Assumptions: single project; MAU = agencies x 10 (drivers on phone OTP may raise this, see note); database under 20 GB; egress 5-300 GB; compute sized by my judgement, not measured. Rs 85 per USD. GST not included (section 7).

| | 50 agencies | 200 agencies | 1,000 agencies |
|---|---|---|---|
| MAU | 500 | 2,000 | 10,000 (still under 100,000) |
| Compute choice | Small | Medium | Large |
| Pro base + compute net of credit | $25 + $5 = $30 | $25 + $50 = $75 | $25 + $100 = $125 |
| MAU overage | $0 | $0 | $0 |
| Disk and storage overage | $0 | about $0-2 | about $2-5 (guess) |
| Egress overage | $0 | $0 | about $0-5 (guess, 300 GB) |
| Realtime peak overage | $0 | $0 | about $0-25 (guess) |
| Subtotal, daily backups only | about $30 (Rs 2,550) | about $77 (Rs 6,500) | about $135-160 (Rs 11,500-13,500) |
| With PITR 7 days (+$100) | about $130 (Rs 11,050) | about $177 (Rs 15,000) | about $235-260 (Rs 20,000-22,000) |
| Assumed revenue (Rs 1,200 per agency) | Rs 60,000 | Rs 2.4 lakh | Rs 12 lakh |
| Cost as share of revenue (with PITR) | about 18% | about 6% | about 1.7-1.8% |

Reading the table: the two costs that matter are Small-or-larger compute and PITR. At 1,000 agencies MAU, egress and storage are rounding errors. If compute needs 2XL at that size the bill is about $435 base (about Rs 37,000); still about 3% of revenue.

Note on drivers and SMS: the app uses phone OTP over SMS or WhatsApp (spike 02, lines near 310). The SMS or WhatsApp provider's per-message fee is outside Supabase and is not in the table. Its price is UNVERIFIED and could exceed the whole Supabase bill if every driver login sends an SMS. Check what provider is wired in before forecasting.

### Cost levers while staying on Supabase

- Stay on Free Pro-less only for a pilot that holds no money, no real invoices and no data you cannot lose (no backups, pauses after a week idle).
- Daily backups plus your own nightly logical dump off-site is the cheap substitute for PITR. PITR is a $100 fixed cost that is 15x worse relative to revenue at the start than at 1,000 agencies.
- Do not buy compute ahead of load. Upgrading compute needs a short restart (UNVERIFIED duration); schedule it off-hours.
- MAU: nothing to do until 100,000. Counted per distinct user who signs in or refreshes a token in the billing cycle, social sign-ins included.
- Egress: keep list queries paged; serve images through cached egress ($0.03 vs $0.09 per GB).
- Realtime: the free quota (500 concurrent on Pro) is enough until a few thousand simultaneous users.

## 3. One project for all agencies (already the design)

Tenants are agencies, in a single project, isolated by RLS. That is the cheapest model: one base fee, one compute instance. Consequences as you grow:
- Scaling is vertical (Small -> Medium -> Large -> XL). Max connections are 60/90/120/160/240 by size; use the pooler and keep the 23 functions on pooled connections.
- Noisy neighbour: one large agency running a heavy report can slow everyone. Mitigate with indexes, statement timeouts, and caching of dashboard reads (the admin dashboard already pages around a 1,000-row cap).
- Blast radius: one bad migration or compromised service-role key touches all agencies. The cutover guide's "fix forward, rehearsed restore" rules stay mandatory.
- Do not create a project per agency. Each paid project has its own base fee; that is the expensive path.
- Big agencies on Rs 4,999 can be given a dedicated project later only if one pays for it.

## 4. Self-hosting the Supabase stack (Docker Compose)

Sources: https://supabase.com/docs/guides/self-hosting/docker (fetched 2026-11-29); Hetzner https://www.hetzner.com/cloud/regular-performance/ ; DigitalOcean https://www.digitalocean.com/pricing/droplets ; AWS Lightsail https://aws.amazon.com/lightsail/pricing/ ; E2E Networks https://www.e2enetworks.com/pricing ; Oracle https://docs.oracle.com/en-us/iaas/Content/FreeTier/freetier_topic-Always_Free_Resources.htm ; Contabo prices via secondary review sites only (search result 2026-11-29, not the vendor page).

Official minimum for the stack: 4 GB RAM (8 GB+ recommended), 2 cores (4+ recommended), 40 GB SSD (80 GB+ recommended). Services: Studio, Envoy gateway, Auth, PostgREST, Realtime, Storage, imgproxy, postgres-meta, Postgres, Edge Runtime, Supavisor.

### VPS options

| Provider | Plan | Price (as fetched) | Approx Rs/month | Notes |
|---|---|---|---|---|
| Hetzner | CPX22, 2 vCPU, 4 GB, 80 GB (Helsinki) | EUR 16.99 | about 1,700 | Page showed EU and US prices; no India location seen. Singapore NOT confirmed on the fetched page. Latency from India to Helsinki UNVERIFIED (likely 150 ms or more). Backups from EUR 1.10; 20 TB traffic in EU |
| Hetzner | CPX32, 4 vCPU, 8 GB, 160 GB | EUR 30.49 | about 3,050 | Right size for the full stack |
| Hetzner | CPX42, 8 vCPU, 16 GB, 320 GB | EUR 59.49 | about 5,950 | 1,000-agency size |
| DigitalOcean | Basic 4 GB, 2 vCPU | $24 | about 2,040 | Bangalore datacentre exists; whether Basic droplets are sold there is not stated on the page. Weekly backups +20%, daily +30% |
| DigitalOcean | Basic 8 GB, 4 vCPU | $48 | about 4,080 | |
| AWS Lightsail | 4 GB, 2 vCPU, 80 GB | $24 | about 2,040 | Available in Mumbai; transfer allowance is halved in Mumbai |
| AWS Lightsail | 8 GB, 2 vCPU | $44 | about 3,740 | |
| E2E Networks (Indian) | 2 vCPU, 6 GB (E1LC-2.6GB) | Rs 894 | 894 | India data centres NOT stated on the fetched page; GST treatment for VMs not stated (storage lines say excluding 18% GST) |
| E2E Networks | 4 vCPU, 8 GB (C3.8GB) | Rs 3,422 | 3,422 | |
| Contabo | Cloud VPS 10: 4 vCPU, 8 GB | about EUR 4.50 (secondary sources) | about 450 | Unverified from vendor; Singapore surcharge unknown; reviews report inconsistent CPU. Not for payments |
| Oracle Cloud Always Free | Ampere A1: 2 OCPU, 12 GB total; 200 GB block; 10 TB egress | $0 | 0 | Idle VMs can be reclaimed (7-day 95th-percentile CPU, network, memory under 20%); capacity errors common; home-region only. Do not host a payments database on a reclaimable free VM. Fine for a staging or restore-drill box |

What a VPS costs against hosted Supabase (compute and base only, one server, no HA):
- 50 agencies: Hetzner CPX32 about Rs 3,050 or E2E about Rs 3,400, against Supabase Small about Rs 2,550. Self-hosting is not cheaper.
- 200 agencies: about Rs 3,000-4,000 plus off-site backup storage (about Rs 200-500, estimate), against Supabase Medium about Rs 6,500. Saves about Rs 2,000-3,000 per month.
- 1,000 agencies: CPX42 about Rs 5,950 plus a second box for a replica or restore tests (about Rs 3,000-6,000), against Supabase Large about Rs 12,000-14,000 (daily backups) or about Rs 20,000+ (PITR). Saves about Rs 5,000-14,000 per month.

### Ops burden you take on (all of it is currently Supabase's job)

- Backups: WAL archiving plus base backups (pgBackRest or WAL-G) to off-site object storage, retention policy, and a rehearsed restore. This replaces the $100 PITR add-on and is real work; the official self-host doc says nothing about backups.
- Upgrades: stable snapshots about monthly; mixing image versions is "not guaranteed" compatible. Major Postgres upgrades are yours.
- TLS and reverse proxy (Caddy or Nginx), firewall, SSH hardening, OS patching, secret rotation (a secrets manager is recommended; defaults must be replaced).
- Monitoring and alerting: disk, WAL lag, connection count, container health; a person who gets paged.
- Email: production SMTP (AWS SES is already in use).
- No built-in HA. One VPS is one failure domain; failover means a second box and your own runbook.
- Security: you hold the JWT secret, service-role key and DB password on a box on the public internet.

### What breaks or changes in this repo

- Edge functions: the self-hosted Edge Runtime serves a mounted folder; there is no `supabase functions deploy`. Code changes need a functions restart and secret changes need a recreate (per the doc). The CI and cutover scripts built around `supabase functions deploy` and `--no-verify-jwt` need a replacement. JWT verification per function is configured differently (UNVERIFIED how `--no-verify-jwt` maps for `razorpay-webhook` and `erp-ingest`; must be proven). Hosted-only limits (2 s CPU) would probably not apply, which could help the PDF function (UNVERIFIED).
- `pg_cron`: the spike notes the two jobs are conditional on `pg_cron` with an external fallback. Whether the self-host Postgres image ships `pg_cron` was not verified on a page; test it. If absent, the repo's external script `scripts/run-expiry-sweeps.mjs` is the fallback.
- Realtime: included in the stack and uses the same `supabase_realtime` publication. Needs a load test with the 6 channels. Likely works; not verified here.
- Storage: S3 backend config and the 3 buckets and policies must be set up; imgproxy is included.
- Auth: Google sign-in and phone OTP provider settings move to `.env`; redirect URLs and Google OAuth client must be re-registered for the new domain.
- Studio dashboard and the Supabase CLI workflow (migration push) change; `supabase db push` can target a DB URL but the cutover guide's steps assume the hosted project.
- Frontend: only URL and anon-key changes if the API surface is the same.

### Migration effort (my estimate)

| Task | Agent-days |
|---|---|
| Stack on VPS, TLS, secrets, SMTP, Google OAuth, 3 buckets | 2-3 |
| Edge functions deployment path and JWT flags for 23 functions, parity tests | 3-4 |
| Apply 80 migrations, `pg_cron` or external sweeps, data import with row-count and checksum parity | 2 |
| Backups (WAL archiving), restore drill, monitoring and alerts, runbook | 3-4 |
| End-to-end regression incl. Razorpay webhook with live-mode rehearsal | 2-3 |
| Total | about 12-16 agent-days, plus supervision, plus ongoing about 1-2 days per month |

Compare: the PocketBase study put the PocketBase port at several weeks of phased work with HARD ratings on money paths. Self-hosted Supabase is far less work, because the SQL, RLS and RPC layer is untouched. The risk is operational, not code.

## 5. Managed Postgres plus the open-source Supabase pieces separately

Sources: Neon https://neon.com/pricing and https://neon.com/docs/introduction/regions ; Render https://render.com/pricing ; Railway https://railway.com/pricing ; Fly https://docs.fly.io/mpg ; Aiven https://aiven.io/pricing?product=pg ; DigitalOcean https://www.digitalocean.com/pricing/managed-databases ; Lightsail (URL above). All fetched 2026-11-29. AWS RDS: the fetched page had no price table; I do not have a verified RDS price.

| Service | Smallest sensible paid tier (as fetched) | Backups / PITR | Mumbai or India | Verdict |
|---|---|---|---|---|
| Neon | Launch usage-based: $0.106 per CU-hour, $0.35 per GB-month; typical intermittent DB about $15/month, high-load about $353 | Launch up to 7 days history; Scale up to 30 days | Mumbai NOT listed; Singapore is | Cheap and elastic. But scale-to-zero cold starts (can be disabled on Launch) and no India region |
| Render | 1 vCPU, 2 GB $40; 2 vCPU 4 GB $75; Pro workspace $25 | PITR 3 days Hobby, 7 days Pro | Regions not listed on page | Needs Pro workspace for 7-day PITR: $65+ for a 1 vCPU, 2 GB DB, more than Supabase Small |
| Railway | usage-based: about $20 per vCPU, about $10 per GB RAM, $0.15 per GB volume; Pro $20 | Backup and PITR features not stated on page | Regions not listed | You run Postgres as a container; fine for staging, not a managed DB for money |
| Fly.io Managed Postgres | Basic 1 GB $38; Starter 2 GB $72; storage $0.28/GB | "All plans include HA and backups"; PITR not stated | Mumbai not confirmed | `pg_cron` not mentioned on the page: a blocker until confirmed |
| Aiven | Startup from $75 (2 days PITR); Business from $180 (2 nodes, 14 days) | as stated | Bangalore listed; Mumbai not on page | Expensive entry point |
| DigitalOcean Managed PG | 1 GiB, 1 vCPU $15.15; 2 GiB $30.45; 4 GiB 2 vCPU $60.90; storage $0.215 per GiB | Page does not mention backups | Bangalore not confirmed on page | Cheap start, comparable to Supabase Small without the platform |
| AWS Lightsail DB | $15 (1 GB), $30 (2 GB), $60 (4 GB, 2 core); HA doubles it | Not stated on page | Lightsail available in Mumbai | Closest Indian-region managed option; no PITR confirmation |
| AWS RDS | Not verified (page lacked price tables) | n/a | Mumbai exists on AWS generally | Use the AWS calculator before considering |
| E2E Networks DBaaS | Smallest listed plan 4 vCPU, 16 GB, Rs 6,570/month; engine not named on the page | n/a | n/a | Too big and unverified for engine |

Feasibility: managed Postgres gives you the database only. You must still run, secure and update PostgREST, GoTrue (Supabase Auth), Storage API, Realtime and the Deno Edge Runtime on a server or container platform, which means everything in section 4 minus the Postgres operations, plus these extra risks:
- RLS in this repo depends on Supabase's `auth` schema, `auth.uid()` or JWT claim functions, the `anon`, `authenticated` and `service_role` roles, and the `supabase_realtime` publication. Managed Postgres services often do not give superuser, which complicates role creation, extension install (`pg_cron`, `pgcrypto`, `uuid-ossp`), and logical replication that Realtime needs. Each provider needs a feasibility test; none is verified here.
- You pay for the DB plus the app server (about Rs 1,000-4,000), so the total is about the same as or higher than Supabase Pro at every size in section 2, with much more integration work.
- Estimate: 15-25 agent-days, higher risk than section 4. I do not recommend it.

## 6. Other BaaS that keep Postgres, PL/pgSQL and RLS

| Option | Keeps PL/pgSQL and RLS in the database? | Keeps the supabase-js frontend, RPC and Edge code? | Verdict |
|---|---|---|---|
| Supabase hosted | Yes | Yes | Baseline |
| Supabase self-hosted | Yes | Yes (with the Edge deployment caveats) | The only true like-for-like exit |
| Nhost (https://nhost.io/pricing, fetched 2026-11-29): Pro from $25 with $15 compute credit, 10 GB DB, 50 GB storage; Team $599; Starter pauses after 1 week of inactivity | The Postgres database itself keeps functions and policies. It is Postgres plus Hasura GraphQL | No. The Hasura API, session variables and auth differ from PostgREST, `auth.uid()` and supabase-js. The 42 frontend files and 66 RPC wrappers and the 23 Edge functions need rewriting | Not cheaper than Supabase Pro ($25 similar). Large rewrite. Reject |
| Neon (Postgres only) | Yes (database) | No auth, REST or realtime layer from Neon in the pages I fetched | Only a database; see section 5 |
| Xata | Not verified | Not verified | I did not fetch Xata; no claim made |
| Appwrite, Firebase, PocketBase | No (not Postgres, or SQLite) | No | Excluded by the owner's constraint |

Conclusion: only Supabase itself and a self-hosted Supabase stack truly preserve everything. Nothing found is meaningfully cheaper that also preserves it.

## 7. Cost-cutting that stays on Supabase

| Lever | Saving | Risk or cost |
|---|---|---|
| Delay Pro until money flows; pilot on Free | $25 per month saved during pilot | No backups, pauses after 1 week of idle use, 500 MB DB. Keep any real invoice or payment data out of it. Do not rely on keep-alive tricks (ToS not verified) |
| Pro with Small compute, daily backups plus own nightly off-site dump | avoids the $100 PITR add-on | RPO up to about 24 h plus whatever the nightly dump adds; acceptable until revenue grows if you accept it explicitly. Test the restore (cutover step 13) |
| Add PITR only after a revenue trigger (section 8) | $100 per month deferred | none once the trigger is reached |
| MAU reduction (agency-level shared logins, fewer driver accounts) | $0 until 100,000 MAU | Worse audit trail and RLS per user; do not trade security for a saving that does not exist |
| Driver login model: if drivers use SMS OTP, consider WhatsApp or email OTP or longer sessions | Possibly large SMS fees (not Supabase) | Security and UX trade-off; check the provider invoice first |
| Right-size compute using Observability CPU and connection graphs | $0-100 per month | Wrong sizing causes slow app; step up quickly when p95 CPU or connection use is high |
| Egress: paging and cached egress | small | small |
| Region: Mumbai (already chosen in the cutover guide) | none; Mumbai is the right region for latency and residency | cannot be changed later |

## 8. Indian context

DPDP Act and Rules (sources: https://www.mondaq.com/india/data-protection/1844060/cross-border-data-transfers-under-indias-dpdp-act-rules-restrictions-and-compliance-roadmap-for-2027 , https://www.tcsa.in/resources/dpdp-rules-2025-implementation-roadmap ; secondary sources, search result 2026-11-29; read the Gazette text before relying on it):
- Rules notified November 2025. Core duties (notice, consent, security safeguards, breach reporting, retention limits, Rule 15 on transfers) start about 13 May 2027, 18 months after notification.
- Rule 15 as reported: personal data may be transferred outside India except to countries the Central Government restricts. A blacklist model, no localisation mandate. Sectoral rules such as RBI payment-data localisation apply separately.
- Implication: hosting in Singapore or Helsinki is probably lawful today, but the safe default is Mumbai, which Supabase offers and the cutover guide already specifies. Self-hosting abroad (Hetzner Helsinki) adds legal and latency questions for no gain. Use an India region if you self-host.
- TruckOpti stores driver KYC documents (bucket `driver-docs`) and phone numbers. That is the personal-data core for DPDP; not legal advice, ask counsel before May 2027.
- Payment: Razorpay holds card data. Confirm the database stores no card or full payment-instrument data (RBI localisation). Not verified from the repo.

GST on a foreign invoice (secondary sources, search result 2026-11-29, e.g. https://www.nrsassociates.in/insights/gst-foreign-software-saas-ai-subscriptions-india/ ; not tax advice):
- If TruckOpti's business is GST-registered, foreign SaaS is taxed under reverse charge: you self-assess 18% IGST in GSTR-3B Table 3.1(d), issue a self-invoice, and can usually claim it back as input credit if you charge output GST. The foreign vendor invoice should show your GSTIN and no Indian GST.
- The product code keeps agency GST at 0 "by design" (spike note and cutover step 5). If the business has no GSTIN or cannot claim input credit, treat the foreign bill as 18% more expensive: Rs 2,550 becomes about Rs 3,000. Whether Supabase registers and charges Indian GST to unregistered customers was not verified.
- Self-hosting abroad creates the same foreign-invoice issue (Hetzner and DO invoices with VAT or none); Indian vendors (E2E, Lightsail Mumbai via AWS India) bill in INR with GST (E2E treatment not stated on its page).

Paying the vendor (UNVERIFIED, check with your bank): foreign SaaS is paid by card in USD; recurring auto-debit to foreign merchants and card "international usage" settings are bank-specific. Put a budget alert and Supabase's Spend Cap in place before a paid project goes live.

## 9. Comparison table

| Option | Monthly at 50 agencies | At 200 | At 1,000 | One-time effort (agent-days, my estimate) | Ongoing burden | Money-path risk | Keeps RLS, RPC, Edge as is |
|---|---|---|---|---|---|---|---|
| A. Supabase Free (pilot) | Rs 0 | n/a (limits) | n/a | 0 | Low | High for money: no backups, pauses | Yes |
| B. Supabase Pro, Small, daily backups | about Rs 2,550 | about Rs 6,500 (Medium) | about Rs 12,000 (Large) | 0 (already planned) | Low | Low-medium | Yes |
| C. Supabase Pro + PITR | about Rs 11,000 | about Rs 15,000 | about Rs 20,000-22,000 | 0 | Low | Low | Yes |
| D. Self-host Supabase on India VPS | about Rs 3,000-4,000 | about Rs 3,500-5,000 | about Rs 9,000-12,000 | 12-16 | High: backups, upgrades, on-call | Medium-high (single box, DIY PITR) | Yes, with Edge deployment changes |
| E. Managed PG + OSS pieces | about Rs 4,000-6,000 | about Rs 6,000-9,000 | about Rs 12,000+ | 15-25 | Medium-high | Medium-high | Mostly; integration risk |
| F. Nhost / Hasura | about Rs 2,100+ | n/a | n/a | 30+ (rewrite) | Medium | High (new API semantics on money paths) | No |
| G. PocketBase / phone server | rejected for payments | | | | | | No |

Rows D and E monthly numbers are my sums from the VPS and managed-DB prices above and include no engineer time. Treat them as rough.

## 10. Decision framework and the cheapest safe 12 months

### Triggers (explicit)

| Event | Action |
|---|---|
| First agency pays real money, or real invoices or payment records are stored | Move from the free pilot to the paid production project (cutover guide steps 1-3): Pro, Mumbai, Small compute, daily backups, spend cap on, budget alert |
| Before step above, always | Nightly `pg_dump` and storage-bucket copy to off-site storage; run a restore rehearsal once (cutover step 13) |
| Monthly collected revenue passes about Rs 75,000 (about 6 paying agencies on the top plan, or about 60 on a blended mix) or any customer demands a recovery point under 24 h | Buy PITR 7 days ($100). At that revenue it is under 15% of revenue and shrinks as a share |
| Sustained p95 CPU above 70%, or connections above 70% of the cap, or memory pressure for a week | Step compute up one size |
| Monthly Supabase invoice above $400 (about Rs 34,000) for three months in a row, AND revenue above about Rs 10 lakh per month, AND a named person who will own ops | Start a costed self-host rehearsal (section 4), not a cutover |
| MAU above 100,000 or realtime concurrent above 500 | Review the overage lines; these are cheap to pay, so this is rarely a move trigger |
| Supabase price or terms change, a regional outage that breaks your SLA, or a DPDP restriction notification affecting your region | Reassess; the exit ramp below must already exist |

At the table's growth path (1,000 agencies about $235-260 with PITR) the $400 trigger is probably never hit in 12 months.

### Cheapest safe sequence

1. Now to first paying customer: free pilot, no real money, nightly dump script running (a GitHub Actions cron or local scheduled job; no repo change is made by this document). Do not create a second free project; pick Mumbai if a new project is created, since region cannot change.
2. Day before the first rupee: create the fresh production project (Mumbai, Pro, Small), push 80 migrations, deploy 23 functions, set Razorpay secrets, rehearse backup restore. All of this is already in `docs/PRODUCTION-CUTOVER.md`.
3. Months 1-6: Pro + Small, daily backups plus your own off-site dump. Watch the Observability CPU and connection graphs weekly. Add PITR at the revenue trigger.
4. Month 3: get the GST position settled (GSTIN, RCM, input credit) so the foreign bill is not 18% extra.
5. Month 6: quarterly drill: restore the latest `pg_dump` into plain Postgres (a local container or the Oracle free box) and run the SQL test suite. About 1 agent-day. It proves the exit ramp is real without paying for it.
6. Months 6-12: only if triggers fire, write the self-host runbook (section 4) and rehearse a cutover on a staging VPS in Mumbai or Bangalore. Do not cut over a live payments system before Razorpay webhook, invoice numbering, and restore are all rehearsed on the new stack.
7. Keep isolating Supabase-only calls behind the services layer (the spike's adapter idea) as a low-priority hygiene item; it protects any future move, but do not build it speculatively.

### Migration risk to the payments system, plainly

- The riskiest parts are advisory-lock subscription guards, gap-free invoice numbers, append-only ledger guards and Razorpay webhook idempotency. All of them live in PL/pgSQL. Moving to any plain Postgres (self-hosted or managed) keeps those semantics; moving to PocketBase or Hasura does not.
- A live cutover has no down-migrations in this repo; a failed cutover is fixed forward or restored from a dump. Practise the restore before it matters.
- Data import must prove row counts and checksums per table and invoice-number continuity before any DNS or webhook URL switch. The Razorpay webhook URL change is itself a mutation to rehearse.
- Hosted Supabase has real operators and a status page; one VPS has you. For payments, the extra Rs 5,000-10,000 per month at the 200-agency stage is cheap insurance.

## 11. Blunt recommendation

Stay on hosted Supabase (Mumbai, Pro, Small compute, daily backups plus your own off-site dump) for at least the next 12 months. Add PITR once monthly revenue passes about Rs 75,000. Do not self-host, do not split the stack across managed services, and do not rewrite to Nhost or PocketBase. The only fix for "Supabase is not cheaper for our pricing" is the pilot-stage cash gap of about Rs 2,100 to Rs 11,000 per month, and that is smaller than the cost of one failed payments migration. Revisit only at the section 10 triggers, and keep the restore drill alive so a move stays possible.

## 12. What I could not verify

- AWS RDS prices (fetched page had no tables); Contabo prices from the vendor page; Xata anything; Hetzner Singapore availability and pricing; E2E data-centre cities and GST treatment on VM prices; DigitalOcean Bangalore Droplet availability and managed-DB backup terms; Lightsail DB backup terms.
- Whether the self-hosted Supabase Postgres image includes `pg_cron`, how `--no-verify-jwt` maps in self-host, and Realtime behaviour under load.
- Compute sizing: my Small/Medium/Large picks are judgement, not load-tested.
- SMS or WhatsApp OTP provider fee for drivers (not in any Supabase price).
- Revenue mix (Rs 1,200 per agency per month is an assumption), data volumes per agency, and egress per user.
- Supabase GST treatment for unregistered customers, the bank-side handling of foreign recurring card payments, and DPDP details (secondary sources only).
- The spike files were read in the opening and targeted sections, not line by line; the function and policy counts quoted come from the spike text and the owner's brief (the spike resolves 266 definitions to 179 distinct names).
