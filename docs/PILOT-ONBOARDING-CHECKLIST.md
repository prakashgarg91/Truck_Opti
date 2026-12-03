# Pilot onboarding checklist (one agency, one week)

For Prakash (owner). Use this to run ONE supervised pilot agency for one week.

Pilot rules (owner decisions):
- Manual renewal. No online payment.
- Google sign-in only.
- Free Supabase pilot project. No live payments.
- Free Cloudflare Pages frontend.
- Support by email only.

Day-by-day launch plan for this pilot: [docs/LAUNCH-PLAN-5-DAYS.md](LAUNCH-PLAN-5-DAYS.md).

Tick each box yourself. Write the date next to it. Keep screenshots and secrets outside git.

Words used below:
- **OWNER** = you, in your own shell, dashboard or SQL editor.
- **AI** = an agent, only on your go, read-only or local steps.
- "Not decided yet" = the repo does not say. Decide it or ask before you go on.

Sources: `docs/PRODUCTION-CUTOVER.md` (cutover steps), `docs/BACKUP-AND-RESTORE.md`,
`docs/HOSTING-CLOUDFLARE-PAGES.md`, `docs/ADMIN-GUIDE.md`, `docs/USER-GUIDE-AGENCY.md`.

---

## Part A. Before the pilot

### A1. Project and migrations

- [ ] **OWNER** Create the Supabase pilot project. Name and region are your choice. Region `ap-south-1` is the cutover default.
  - The cutover guide (step 1) asks for a paid plan with daily backups. The pilot uses a **free** project.
  - Free projects may not have the daily backups. The scheduled backup in A3 is then your only backup.
  - **Owner to confirm:** accept a free project with only the A3 backup for this pilot.
- [ ] **OWNER** Write the new project ref in your records. Do not use the staging ref `ydkhgclfjdksicpwqzmw` or the paused legacy ref `jbxncejtcbpcronndqlx`.
- [ ] **AI** Link the CLI to the new ref only, and check it (`docs/PRODUCTION-CUTOVER.md`, step 2).
- [ ] **OWNER** Push all migrations (`docs/PRODUCTION-CUTOVER.md`, step 3: `npx supabase db push --remote`).
  - The repo has **80** migration files now. The cutover text says 79. The push must list every file in `supabase/migrations/`, so the count should be 80.
- [ ] **AI** Check the chain: `npx supabase migration list --linked`. Every row must show a Remote value.
- [ ] **AI** Check the scheduled sweep job: `select jobname from cron.job;` must list `truckopti-subscription-sweeps`.
  - If `pg_cron` is not available on the free project, the migration says to run `scripts/run-expiry-sweeps.mjs` every hour from an outside scheduler (`supabase/migrations/20261031000000_subscription_sweeps.sql`). Not decided yet: which scheduler you use.
- [ ] **OWNER** Deploy the Edge functions (cutover step 4). Check with `npx supabase functions list`.
  - Razorpay steps (cutover steps 5, 9, 12) are **skipped** for the pilot. No live payments.
  - Note: `scripts/prod/production_checks.mjs` expects `razorpay-webhook` to answer 400 on a bad signature. If that check fails, the webhook secret may be needed. Owner to confirm.

### A2. Auth, first admin, billing settings

- [ ] **OWNER** Auth settings (cutover step 8): Site URL `https://www.truckopti.in`. Redirect URLs `https://www.truckopti.in/auth/callback` and `https://www.truckopti.in/reset-password`. Turn on the Google provider with your own Google client id.
  - Never run `supabase config push`. It would break Google sign-in on the target project (cutover step 8 warning).
  - The Cloudflare guide also lists `https://www.truckopti.in/auth/callback` in the Supabase dashboard (`docs/HOSTING-CLOUDFLARE-PAGES.md`, section 6).
- [ ] **OWNER** Sign in once with Google on the pilot site (the pilot is Google-only), then paste `scripts/prod/first_admin_seed.sql.template` into the Supabase SQL editor with your own email to mark yourself as admin. No password is created or needed.
- [ ] **OWNER** Fill in `scripts/prod/first_admin_seed.sql.template`. Replace `REPLACE_WITH_ADMIN_EMAIL` with your login email. Run it in the SQL editor (cutover step 6).
  - Check: `select id, email, role from public.users where role = 'admin';` shows your row.
- [ ] **OWNER** Fill in Admin > Billing settings (`/admin/billing-settings`, `docs/ADMIN-GUIDE.md` section 5):
  - Legal name and registered address, as they should appear on invoices.
  - State code (01 to 38). It must match the first two digits of the GSTIN, if you enter one.
  - SAC. The page suggests `997331`. Your accountant confirms it.
  - **Registered under GST: OFF.** The seller is not GST-registered (owner answer 2026-11-18, cutover step 7). With the switch off, the GSTIN must stay empty.
  - Check with the SQL in cutover step 7 that `enforcement_enabled` is `false`.
- [ ] **OWNER** Make sure enforcement stays OFF. The admin page has no switch. It is changed only by the SQL function (cutover step 14). The pilot does not do this (see Part E).

### A3. Backup and restore

- [ ] **OWNER** Install the backup tool and put the connection strings in `.env.backup` (git-ignored). Follow `docs/BACKUP-AND-RESTORE.md`, "One-time setup". Use the direct port 5432 string. Never paste it into chat.
- [ ] **OWNER** Run one manual backup first: `node --env-file=.env.backup scripts/prod/backup_db.mjs --out "G:\My Drive\TruckOptiBackups"`. Exit code 0 means it worked.
- [ ] **OWNER** Schedule it nightly with Windows Task Scheduler, as set out in `docs/BACKUP-AND-RESTORE.md`, "Schedule it daily with Windows Task Scheduler". Use 06:30. Check that a new timestamped folder appears the next morning.
- [ ] **OWNER** Restore rehearsal (cutover step 13). Restore the newest backup into a second, empty scratch project. Check the row counts.
  - **Owner to confirm:** the free plan lets you run a second scratch project.
  - Storage files and auth password hashes are not in the backup (see `docs/BACKUP-AND-RESTORE.md`, "Limits"). Keep a separate storage download if you need it.
  - Never restore over the pilot project as a test.

### A4. Support mailbox and frontend

- [ ] **OWNER** Set up `support@truckopti.in` with Cloudflare Email Routing (`docs/HOSTING-CLOUDFLARE-PAGES.md`, section 7). Forward it to your own inbox.
- [ ] **OWNER** Set `VITE_SUPPORT_EMAIL=support@truckopti.in` in the Cloudflare Pages build settings (section 4).
  - If this is not set, the app shows `support@truckopti.in`, the built-in default in `frontend/src/config/support.ts` (owner's choice, 2026-12-03). Send a test mail to it from another address before launch, because receiving it depends on Email Routing for truckopti.in.
  - `docs/SUPPORT.md` still shows the Gmail address as the contact. Owner to update that file after the pilot.
- [ ] **OWNER** Deploy the frontend to Cloudflare Pages (`docs/HOSTING-CLOUDFLARE-PAGES.md`, sections 2 to 4). Build command `cd frontend && npm ci && npm run build`, output `frontend/dist`, `NODE_VERSION=24`.
  - Set the Google-only switches: `VITE_AUTH_EMAIL_OTP_ENABLED=false`, `VITE_AUTH_PHONE_OTP_ENABLED=false`, `VITE_AUTH_PASSWORD_ENABLED=false`.
  - Leave `VITE_ALLOW_TEST_RAZORPAY_ON_PRODUCTION` unset.
  - Turn off preview builds, so only `main` publishes.
  - Use the pilot project's `VITE_SUPABASE_URL` and the anon key only.
- [ ] **OWNER** Custom domain `www.truckopti.in` (section 5). Note: cutover step 10 names Heroku. The pilot does **not** use Heroku. Skip cutover step 10.
- [ ] **OWNER** Know the rollback step: Cloudflare Pages, Deployments, then "Rollback to this deployment" (section 8).

### A5. Production checks and go/no-go

- [ ] **OWNER** Set the two shell variables (never put the anon key in a file):
  `PROD_SUPABASE_URL=https://<pilot-ref>.supabase.co` and `PROD_SUPABASE_ANON_KEY=<anon key>`.
- [ ] **OWNER** Run `node scripts/prod/production_checks.mjs`. Every check must show PASS. Any FAIL stops the pilot.
- [ ] **OWNER** Sign in with your own Google account. Open the admin pages. Check that the public GST flag matches Admin > Billing settings.
- [ ] **OWNER** Write the go decision and date outside git. Keep the name of the agency owner and the release commit (`git rev-parse HEAD`, read only).

---

## Part B. Day 0: the agency starts

- [ ] **OWNER** Ask the agency owner to sign in with **Google** on the pilot site. They use `/login?mode=agency` (`docs/USER-GUIDE-AGENCY.md`, section 1).
- [ ] **OWNER** Admin > Agencies (`/admin/agencies`), Pending tab. Check the GSTIN and PAN on the card. Press **Approve** (`docs/ADMIN-GUIDE.md`, section 1). If you reject, you must give a reason.
- [ ] **AGENCY OWNER** Open Company Settings. Enter GSTIN, phone and state. Save (`docs/USER-GUIDE-AGENCY.md`, section 1, step 4).
- [ ] **AGENCY OWNER** Open Subscription. Press **Start your 14-day free trial**. No card is needed (`docs/USER-GUIDE-AGENCY.md`, section 1, step 5). Admin cannot start the trial for them (`docs/ADMIN-GUIDE.md`, section 4).
- [ ] **OWNER** Check Admin > Billing ops (`/admin/billing-ops`) shows no problem for this agency.

### First-hour tasks, in this order (agency side)

The agency does these in this order. Stay on the phone or email with them.

1. **Add vehicles.** Fleet, **Add Truck**. Choose the vehicle type and enter the RC number (`docs/USER-GUIDE-AGENCY.md`, section 4).
2. **Add drivers.** Drivers page, **Driver invitations**. Enter the driver's mobile number, then **Create invitation**. Send the link. The driver opens it and signs in with that number (`docs/USER-GUIDE-AGENCY.md`, section 3). The driver must register and be approved first (`docs/USER-GUIDE-DRIVER.md`, sections 1 and 3).
3. **Add clients and tariffs.** Clients, **Add client agreement**. Add sites and contacts. Then open tariffs and press **Publish rate** (`docs/USER-GUIDE-AGENCY.md`, section 5).
4. **Import orders.** Choose the client, press **Download template**, upload the CSV, fix any Error rows, then press **Import** (section 6).
5. **Plan loads.** Tick the draft orders and the trucks. **Propose plan**, then **Save draft**, then **Confirm approval** (section 7).
6. **Create a consignment note.** Under **Orders waiting for a GR**, press **Create GR** (section 8).
7. **Record a tracking ping.** The driver turns on **Share live location with your agency** on the trip page. The agency then sees the position on the active job (`docs/USER-GUIDE-AGENCY.md`, section 9, and `docs/USER-GUIDE-DRIVER.md`, section 6).

Note for training: the agency guide has an open question about who sees the driver's live location (section 9). Confirm it before you train drivers.

---

## Part C. Days 1 to 7

### C1. Daily 10-minute check (you)

- [ ] Admin > Billing ops: no `failed_recorded` or `orphan` webhook rows. The latest sweep run is recent (`docs/ADMIN-GUIDE.md`, sections 6 and 9).
- [ ] Admin > Agencies: Pending tab is empty or worked through.
- [ ] Error alerts: Sentry is optional. `VITE_SENTRY_DSN` is not decided yet. If it is not set, check the Supabase Edge Function logs for `refused:` and `retryable:` (`docs/ADMIN-GUIDE.md`, section 8).
- [ ] Support mailbox `support@truckopti.in`: answer within the day. Use `docs/PILOT-SUPPORT-RUNBOOK.md`.
- [ ] Open the site and sign in once. Check it loads.
- [ ] Note today's usage numbers (C3). Write one line in your own notes.

### C2. Questions to ask the agency each day

- Did you sign in with Google today? Did anything block you?
- Which pages did you use? Which did you expect but could not find?
- Did any error message show? Ask for the exact words and a screenshot.
- Did every driver accept the invitation? Did every driver upload the four documents?
- Did the order import work first time? If not, which error?
- Did a load plan or consignment note fail?
- Anything about money, invoices or receipts that looked wrong?

### C3. Usage numbers to record

Record these once a day. Use the **Usage against your plan** box on the agency's Subscription page (`docs/ADMIN-GUIDE.md`, section 15).

| Item | Where it is counted | Plan limit |
|---|---|---|
| Trucks | Fleet | Check the current plan table |
| Staff | Team | Check the current plan table |
| Drivers | Drivers page | Check the current plan table |
| Orders this month | Orders import | Check the current plan table |

Do not quote a plan limit from memory. The plan table is the source. It is seeded in `supabase/migrations/20260212000000_production_setup.sql` and later migrations may have changed it. The driver limit is set to twice the truck limit (`docs/TO-152-rulings.md`, section 1). `frontend/src/config/pricing.ts` is an older model. Do not use it for limits.

---

## Part D. End of pilot (decision questions)

Answer these in writing, outside git:

1. **Keep price?** Pilot decision 2026-11-28 sells the first agencies **Growth, Rs 1,999 a month** (`docs/PRODUCTION-CUTOVER.md`, step 14). Did the agency accept that price? Yes, no, or change it. Owner decision.
2. **Plan fit?** Did the agency's truck, staff, driver and order counts fit the plan? Use the C3 numbers.
3. **Features used.** Which of these were used: fleet, drivers, clients and tariffs, order import, load plans, consignment notes, tracking, freight invoices, expenses, payroll, ERP? List each with yes or no.
4. **Bugs list.** One line per bug: screen, what you did, what you saw, error code if any.
5. **Next step.** Go on with this agency on a paid database plan, or stop. Not decided yet.

---

## Part E. Do NOT do yet

- [ ] **No live payments** until the paid database plan is in place and Razorpay live keys are set (`docs/DEPLOYMENT-RUNBOOK.md`, section 10; `docs/PRODUCTION-CUTOVER.md`, steps 5, 9, 12). Do not put a live key in the pilot.
- [ ] **No enforcement switch.** Do not set `enforcement_enabled` to true (`docs/PRODUCTION-CUTOVER.md`, step 14). Limits and read-only locks then stay off. That is expected for the pilot. Owner decision.
- [ ] **No marketing.** No launch posts, no ads, no public sign-up push. Not decided yet.
- [ ] **No PhonePe.** Not in scope for the pilot.
- [ ] **No `supabase config push`.** It overwrites the Google settings (cutover step 8).
- [ ] **No restore over the pilot project.** Restores go to a scratch project only.
- [ ] **No hand edits** to payment, invoice, credit note or subscription rows. Corrections go through the app or a Razorpay refund (`docs/ADMIN-GUIDE.md`, section 9).
