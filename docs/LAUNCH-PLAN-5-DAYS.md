# Launch plan: 5 supervised days, one pilot agency

For Prakash (owner). Written 2026-12-02 from the repo at commit `e32a70c0`.

This plan turns the current state into one agency on the pilot in five days.
Pilot means: app.truckopti.in, the pilot Supabase project, Razorpay test mode only,
no live money, manual renewal, Google sign-in only.

Nothing in this plan has been run. Time figures are estimates. Items marked
**UNVERIFIED** are not confirmed by the repo.

Words used:
- **OWNER** = you, in your own shell, dashboard, or SQL editor.
- **AGENT** = a small agent, read-only or local steps only, and only on your go.
- **Gate** = a step only you can do (section 1).

---

## 0. Facts this plan relies on

| Fact | Where it comes from |
|---|---|
| Pilot Supabase ref is `ekyposovbburubgnlfrl`. Never use staging `ydkhgclfjdksicpwqzmw` or the paused legacy `jbxncejtcbpcronndqlx`. | `docs/PRODUCTION-CUTOVER.md`, `scripts/prod/production_checks.mjs` |
| Pilot site is `https://app.truckopti.in`. A copy is at `https://truckopti-pilot.pages.dev` (the rollback copy). | `docs/HOSTING-CLOUDFLARE-PAGES.md`, pilot records |
| `truckopti.in` and `www.truckopti.in` redirect (307) to `app.truckopti.in`. | `docs/HOSTING-CLOUDFLARE-PAGES.md`, "truckopti.in and www now redirect" |
| The repo has 85 migration files. Pilot reported 85 applied on 2026-12-01. The cutover guide still says 79. | `supabase/migrations/`, `TASKS.md` checkpoint 8 |
| The pilot runs on a free Supabase plan. Daily backups may not exist, so the scheduled backup is the only backup. | `docs/PILOT-ONBOARDING-CHECKLIST.md`, A1 and A3 |
| Enforcement of plan limits is OFF. It stays off for the pilot. | `docs/PRODUCTION-CUTOVER.md` step 14, `docs/PILOT-ONBOARDING-CHECKLIST.md` Part E |
| The pilot production check passed 25 of 26 on 2026-11-30. The Razorpay webhook returned 500 because its secret was not set. | `evidence/pilot/production-checks-2026-11-30.md` |
| Razorpay test keys are set by `scripts/prod/set_pilot_razorpay_secrets.mjs`. It reads the git-ignored `.env.proof`, refuses any key that is not `rzp_test_`, and sets three secrets on the pilot. | the script header |
| **Conflict.** The onboarding checklist says skip Razorpay for the pilot. Your brief asks for test-mode Razorpay. This plan follows your brief. Gate G2 makes you confirm it. | `docs/PILOT-ONBOARDING-CHECKLIST.md` line 40 |
| The web app blocks test keys only on the `truckopti.in` and `www.truckopti.in` hosts. `app.truckopti.in` is not in that list. Test keys are allowed there, and no live key should ever be set there. | `frontend/src/services/razorpayPayment.ts` |
| Support email in the app is `VITE_SUPPORT_EMAIL` at build time. If it is missing, the app shows `support@truckopti.in` (owner's choice, 2026-12-03). | `frontend/src/config/support.ts` |
| Android app: debug APK only. No release signing, no Play listing. | `docs/ANDROID-APP.md` |
| The repo has no git tags. "Last tagged version" in the cutover guide cannot be followed as written. | `git tag` returns nothing |

---

## 1. Owner-only gates

Each gate needs you. No agent can do it. Do them in the order shown.

| Gate | Who and where | How to do it | Time (estimate) | What breaks if skipped |
|---|---|---|---|---|
| **G1. Phone Google sign-in with your own account** | You, on your Android phone. Repo says the APK was installed and reached the Google chooser before. | Build the APK (`docs/ANDROID-APP.md`, "Build record"). Install with `adb install -r`. Pick your own Google account in the Custom Tab. Also add `in.truckopti.app://auth/callback` to the pilot Supabase **Authentication > URL Configuration > Redirect URLs** (**UNVERIFIED**: the repo says you must do this; there is no record it was done). | 30 min | Android sign-in never proven end to end. Keep Android out of the pilot agency's first week. Web sign-in is not affected. |
| **G2. Razorpay test secrets and test webhook** | You. Shell, then Razorpay test dashboard. | 1. `npx supabase login` (the CLI login expired on 2026-11-30, per `TASKS.md` checkpoint 1). 2. Copy `.env.proof.example` to `.env.proof` and put the **test** keys in it (`rzp_test_`). Never commit it. 3. `node scripts/prod/set_pilot_razorpay_secrets.mjs --dry-run`. Expect "Target: pilot project ekyposovbburubgnlfrl". 4. Run it again without `--dry-run`. 5. In Razorpay, **test mode**, add webhook `https://ekyposovbburubgnlfrl.supabase.co/functions/v1/razorpay-webhook`. Events: `payment.captured`, `order.paid`, `payment.failed`, `refund.processed`. Secret: the same value as `RAZORPAY_WEBHOOK_SECRET`. | 30 min | `razorpay_webhook_bad_signature` stays FAIL, which blocks go. Also a test-mode checkout may be shown to the agency with no way to confirm it. |
| **G3. Pilot database password reset, and backup rehearsal** | You. Supabase dashboard, then your shell. Scratch project in the dashboard. | 1. Supabase dashboard, pilot project, **Project Settings > Database**, reset the database password. **UNVERIFIED** exact menu name. 2. In the repo folder run `npm i pg`. `pg` is not in `package.json`. 3. Create `.env.backup` with `BACKUP_DB_URL` = the **direct port 5432** string (not 6543). 4. `node --env-file=.env.backup scripts/prod/backup_db.mjs --out "G:\My Drive\TruckOptiBackups"`. Exit code 0. 5. Create a **second, empty** Supabase project. Restore into it: `npx supabase link --project-ref <scratch-ref>`, `npx supabase db push`, put its 5432 string in `RESTORE_DB_URL`, then `node --env-file=.env.backup scripts/prod/restore_db.mjs --from "G:\My Drive\TruckOptiBackups\<stamp>" --target-url-env RESTORE_DB_URL`. 6. **Relink to the pilot before anything else:** `npx supabase link --project-ref ekyposovbburubgnlfrl`, then `cat supabase/.temp/project-ref`. 7. Delete the scratch project. | 2 to 3 h, mostly waiting | No proven recovery. A bad change on the pilot then has no tested way back. The step 5 relink is easy to forget, and a wrong link is the main risk in this gate. |
| **G4. Sentry DSN (optional)** | You. Sentry project, then build settings. | Create a Sentry project, copy the DSN, set `VITE_SENTRY_DSN` in the Cloudflare Pages build, rebuild. Or skip. | 30 min | No frontend error reports. Only Supabase logs and agency emails show problems. **Recommendation: skip for launch week,** because no one is on call to watch alerts. Add it in week two. |
| **G5. Legal text review and publishing** | You and a lawyer. Read `frontend/src/pages/TermsPage.tsx` and `PrivacyPage.tsx` (both say "Last updated: June 2025"). Read `docs/legal/SUBSCRIPTION-POLICY-DRAFT.md`. | Send the lawyer the two pages and the draft, with the seven open questions in the draft. Decide the governing law, effective date, and support hours. Fix the support email in the draft (it says Gmail). | Lawyer time is unknown. Ask the lawyer for a date. | The agency accepts terms nobody reviewed. **Recommendation: have a lawyer read them before the agency signs up.** If that cannot happen by Day 4, agree the pilot terms with the agency in writing. |
| **G6. GST and business details** | You, in the app, and your accountant. | Admin > Billing settings (`/admin/billing-settings`), or the SQL in `docs/PRODUCTION-CUTOVER.md` step 7. Enter legal name, address, state code, SAC (`997331` is the seed; the accountant confirms). Keep **Registered under GST = OFF** (owner answer 2026-11-18). Confirm the operator name in the draft policy ("Truck Opti (Proprietor: Prakash Gupta)"). | 30 min, plus an accountant call | Invoices show wrong seller details. The no-GST position is wrong if the accountant disagrees. |
| **G7. Support mailbox test** | You. Another email account, then the site. | Send a mail from a different address to `support@truckopti.in`. It must reach your Gmail. Then open the Contact page on `app.truckopti.in` and check it shows `support@truckopti.in`. Email Routing was set up on 2026-11-30 but **not yet tested** (per the Cloudflare record). | 15 min, plus up to 1 h wait | The agency writes to an address that nobody reads. If the Contact page shows Gmail, the build is missing `VITE_SUPPORT_EMAIL`. |
| **G8. Real SAP, Busy and Tally sample files** | The agency, from its own systems. You, to store them. | Ask the agency for one small export each: SAP VL06O delivery list (CSV or TSV), Busy sales register (CSV), Tally day book (XML). Store them outside git, as client data. Use them only in a test company or a test agency on the pilot. | Agency 30 to 60 min | Imports are tested only with synthetic files. `TASKS.md` says Tally and Busy have never been checked in the real software. |
| **G9. Google Play developer account (optional)** | You, in Google Play Console. | Create the account if you want a Play listing later. Check the one-time fee and identity checks in the Console (not checked in this repo). | About 1 day, **UNVERIFIED** | No Play listing. The Android app stays a debug APK. Not needed for the pilot. |
| **G10. Free database plan accepted** | You. | Confirm in writing that the pilot runs on the free Supabase plan, with the scheduled backup (G3) as the only backup. The onboarding checklist asks for this decision (A1). | 5 min | No daily backups from Supabase. No point-in-time recovery. |

---

## 2. Five days

Each day has: goal, agent tasks, owner tasks, the check that proves it, and the stop or rollback rule.

### Day 1: Base and access

**Goal.** You can sign in as admin on the pilot. Razorpay test secrets are set. One backup has run.

**Agent tasks (read-only):**
- Run `node scripts/prod/production_checks.mjs` with the two shell variables you set. Report the full table. Do not record the anon key.
- Run `npx supabase migration list --linked` and report the count and any row without a Remote value.
- Read `supabase/.temp/project-ref`. It must read `ekyposovbburubgnlfrl`.

**Owner tasks:**
- G2 (Razorpay test secrets and webhook), about 30 min.
- G3 (password reset and first backup only; the restore comes on Day 3), about 1 h.
- G10 (free plan decision), 5 min.
- Admin sign-in: sign in with Google on `https://app.truckopti.in/login`. Then run the SQL in `scripts/prod/first_admin_seed.sql.template` with your email, in the Supabase SQL editor. Check with `select id, email, role from public.users where role = 'admin';`. (The repo shows you were already admin on 2026-11-30. Check that it still holds.)

**Check that proves Day 1:**
- `production_checks.mjs` shows **26 of 26 PASS**. Before G2 it was 25 of 26.
- The backup command exits 0 and writes a new timestamped folder with a `manifest.json`.
- The admin query returns your row.

**Stop or rollback rule:**
- Any FAIL in `production_checks.mjs` other than the webhook: stop. Do not start Day 2.
- Backup fails twice: stop. No launch without a working backup.
- Webhook still 500 after G2: decide now. Either drop Razorpay from the pilot and write that down, or hold launch. Do not launch with a half-set webhook and no written decision.

---

### Day 2: Data, billing, legal and support

**Goal.** Billing settings are filled. Legal text is with the lawyer. Support mail is proven. Agency sample files are requested.

**Agent tasks (read-only or local):**
- Turn the seven open questions in `docs/legal/SUBSCRIPTION-POLICY-DRAFT.md` into a one-page list for the lawyer. Do not edit the legal text.
- Build a clean copy of the frontend with the pilot variables only, using `frontend/` `npm ci && npm run build`. Search `frontend/dist` for `support@truckopti.in` and for `prakashgarg91`. Report what you find. Do not deploy.
- Check that `frontend/dist` has no `rzp_live` string.

**Owner tasks:**
- G6 (billing settings), about 30 min. Then run:
  `select legal_name, gstin, state_code, sac_code, enforcement_enabled, gst_registered from platform_billing_settings;`
- G5: send the lawyer the pages and the draft. Ask for a date.
- G7: send the test mail. Check the Contact page.
- G8: ask the agency for the three sample files (through the agency owner, by email).
- G4: decide skip or set. Recommendation: skip.

**Check that proves Day 2:**
- The billing query shows legal name, state code and SAC set. `enforcement_enabled` is `false`. `gst_registered` is `false`.
- The test mail arrives at your Gmail within 1 hour. The Contact page shows `support@truckopti.in`.
- The lawyer has the pages and has given a date.

**Stop or rollback rule:**
- `enforcement_enabled` shows `true`: stop everything. Turn it off with `select public.platform_billing_settings_update('<legal name>', null, '<address>', '<state code>', '<SAC>', false, false);`, then find out how it got set.
- Test mail does not arrive in 1 hour: do not give the agency the address. Fix Email Routing first.
- Contact page shows Gmail: rebuild with `VITE_SUPPORT_EMAIL` set, then redeploy. Do not give the agency the app until it is fixed.

---

### Day 3: Rehearsal on the pilot, with test data only

**Goal.** The agency's path works end to end on the pilot. Restore is proven into a scratch project. The rollback path is known.

**Agent tasks (read-only or local):**
- Re-run the Day 1 checks. Report any change.
- Run `node scripts/check-deployment-health.mjs https://app.truckopti.in`. **UNVERIFIED** that it works on a static Cloudflare Pages site. If it reports `spa-fallback`, record it and do not block on it.
- Write the list of first-hour steps from `docs/PILOT-ONBOARDING-CHECKLIST.md`, Part B, as a click list for you. Do not run any of them.

**Owner tasks:**
- Walk the seven first-hour tasks under "First-hour tasks" in `docs/PILOT-ONBOARDING-CHECKLIST.md` Part B with a **test agency** you create on the pilot. Name it `TEST - <date>`. Do not use the real agency's data yet.
- Import one G8 sample file into the test agency, using Order import. Expect an all-OK preview before you press Import.
- Export one Tally XML file from the test agency (Expenses or Invoices, **Export for accounting**). Import it into a **test** Tally company. Do not use the live books.
- Finish G3: restore the Day 1 backup into the scratch project. Expect `restore ok`. Delete the scratch project. Relink to the pilot (see G3 step 6).
- Rollback path, read-only: in Cloudflare, open **Workers & Pages > truckopti-pilot > Deployments**. Write down the deployment ID of the last good build. Do not click rollback.

**Check that proves Day 3:**
- The test agency completed the seven first-hour tasks. Screenshots kept outside git.
- Restore prints `PASS` for each table and `restore ok`.
- The rollback deployment ID is written down.
- `supabase/.temp/project-ref` reads `ekyposovbburubgnlfrl` again.

**Stop or rollback rule:**
- Any SB001, SB002 or SB003 message appears: stop. Enforcement is off, so these are bugs. Collect the details (checklist section 3 of the support runbook).
- Import or export loses or changes data: stop imports. Keep the file. Do not fix the data by hand.
- Restore shows any FAIL: stop launch. Fix the backup first.
- Payment screen offers a test checkout: note the exact screen. Tell the agency not to use it on Day 5 (see risk 2).

---

### Day 4: Go or no-go, and agency briefing

**Goal.** A written go or no-go decision. The agency knows the rules and has agreed in writing.

**Agent tasks (read-only):**
- Run every item in section 3 (the go/no-go checklist) and record the result of each. Keep the file outside git unless you decide to commit it.

**Owner tasks:**
- 30-min call with the agency owner. Cover:
  - Sign-in is Google only (`https://app.truckopti.in/login?mode=agency`).
  - This is a pilot. Online payment is not switched on. Renewal is manual.
  - Price: the pilot decision is Growth, Rs 1,999 a month. Confirm it with the agency. The draft policy and the landing copy disagree on Growth's user count (see risk 6).
  - Support is by email only, to `support@truckopti.in`. Response time: you set it (see the open item in `docs/SUPPORT.md`).
- Get the agency owner's written yes on price, manual renewal and the pilot terms. Keep it outside git.
- Decide G4 (Sentry). Decide G1 (Android for this agency: yes or no).

**Check that proves Day 4:**
- Section 3 has no red item.
- The agency owner's written yes is saved.

**Stop or rollback rule:**
- Any red item in section 3: do not launch on Day 5. Move the launch date. You decide the new date.
- Agency does not agree in writing: do not launch. Keep the pilot on the test agency.

---

### Day 5: Launch morning, and the first supervised day

**Goal.** The agency signs in, is approved, starts its trial, and adds its first truck. You watch the first hours.

**Morning order (about 60 min before the agency is told):**
1. Take a backup now. `node --env-file=.env.backup scripts/prod/backup_db.mjs --out "G:\My Drive\TruckOptiBackups"`. Exit 0. This is the "before launch" copy.
2. Run section 3 again. All items must still pass.
3. Send the day-of-launch message (section 5). Use the English text, or the Hindi text, or both.

**Owner tasks, during the day:**
- Admin > Agencies (`/admin/agencies`), Pending tab. Check GSTIN and PAN on the card. Press **Approve**.
- Stay reachable for the first 4 hours (estimate) by phone or email.
- Watch the agency sign in. Ask the agency to add one truck (Fleet > Add Truck).
- Check Admin > Billing ops (`/admin/billing-ops`) for any failed or orphan rows.

**Agent tasks:** none on the live system unless you ask. Agents may read logs and report on your go.

**Check that proves Day 5:**
- Admin shows the agency as Approved.
- The agency owner shows the 14-day trial on the Subscription page.
- One truck exists on the agency's Fleet page.
- No `refused:` or `retryable:` lines in the `razorpay-webhook` and agency function logs in the first 4 hours (search in the Supabase function logs, **UNVERIFIED** exact search UI).

**Stop or rollback rule:**
- Agency cannot sign in for 30 minutes, and the Google provider and redirect URLs are correct (check the Auth settings in `docs/PRODUCTION-CUTOVER.md` step 8, and section 3, item 10): tell the agency to wait. Do not roll back the site. Fix the cause first.
- `app.truckopti.in` returns an error for more than 10 minutes: roll back the site (section 6, row 1). Tell the agency to wait.
- Wrong or missing data is visible to the agency: stop imports. Tell the agency. Keep the Day 5 backup. Do not edit rows by hand.
- Anyone sends a card or payment: stop. Tell the agency not to pay. There is no live money, but do not let test checkout be used as a real payment.

---

## 3. Go/no-go checklist for launch morning

Run each item. Write the result beside it. Any red in items 1 to 14 stops the launch.

| # | Item | How to check | Expect |
|---|---|---|---|
| 1 | Repo is clean, on `main` | `git status --short` and `git rev-parse HEAD` | Empty status. Write the hash down. |
| 2 | Pilot site loads | `curl -s -o /dev/null -w "%{http_code}\n" https://app.truckopti.in/login` | `200` |
| 3 | Apex and www redirect to pilot | `curl -s -o /dev/null -w "%{http_code} %{redirect_url}\n" https://www.truckopti.in/login` | `307` to `https://app.truckopti.in/login` |
| 4 | Rollback copy alive | `curl -s -o /dev/null -w "%{http_code}\n" https://truckopti-pilot.pages.dev/login` | `200` |
| 5 | Production checks | `PROD_SUPABASE_URL=https://ekyposovbburubgnlfrl.supabase.co PROD_SUPABASE_ANON_KEY=<your shell> node scripts/prod/production_checks.mjs` | 26 of 26 PASS |
| 6 | Migrations applied | `npx supabase migration list --linked` | Every row has a Remote value. Count is at least 85. Record the last version. |
| 7 | Sweep job exists | SQL: `select jobname from cron.job;` | Includes `truckopti-subscription-sweeps`. **UNVERIFIED** on the free plan. If missing, stop and decide the hourly scheduler (migration `20261031000000`). |
| 8 | Enforcement is off | SQL: `select enforcement_enabled, gst_registered from platform_billing_settings;` | `false` and `false` |
| 9 | Billing details set | SQL: `select legal_name, state_code, sac_code from platform_billing_settings;` | None empty |
| 10 | Owner admin sign-in | Sign in with Google on `https://app.truckopti.in/login`. Open `/admin`. | Lands on admin pages |
| 11 | Support address correct | Open the Contact page on `app.truckopti.in` | Shows `support@truckopti.in`, not Gmail |
| 12 | Support mailbox proven | Record the G7 test date and time | Date recorded |
| 13 | No live key in the build | On a clean build of the deployed commit: `grep -l "rzp_live" frontend/dist/assets/*` | No output |
| 14 | Backup this morning | Run the backup command | Exit 0. New folder with `manifest.json`. |
| 15 | Restore rehearsal done | Record the Day 3 result | `restore ok` recorded |
| 16 | Rollback targets written down | Write the last good Pages deployment ID, and the redirect rule name `Send apex and www to app.truckopti.in (pilot)` | Both written |
| 17 | Legal decision in writing | Record the G5 decision | Written |
| 18 | Agency written yes | Record the Day 4 yes | Saved |
| 19 | Owner available | Your calendar | Clear for the first 4 hours |
| 20 | Function logs quiet | Supabase function logs, last 24 h, search `refused:` | No unexplained lines **UNVERIFIED** search UI |
| 21 | Health probe | `node scripts/check-deployment-health.mjs https://app.truckopti.in` | Healthy, or a `spa-fallback` note recorded (not a block) |
| 22 | Razorpay decision written | Record G2 and whether the agency can see a test checkout | Written |
| 23 | Sentry decision written | Record G4 | Written (skip or set) |

---

## 4. First-week monitoring routine

Start on Day 5. Repeat each working day for seven days. About 20 minutes a day.

| What to look at | Where | What good looks like | Who |
|---|---|---|---|
| Edge function logs | Supabase dashboard > Edge Functions > logs. Search `refused:` and `retryable:` (`docs/ADMIN-GUIDE.md` section 8). | No payment-related lines, since there are no live payments. | Owner |
| Advisors | Supabase dashboard > Advisors (security and performance) | Only the known notice "authenticated may execute definer commands" (`TASKS.md` checkpoint 2). Anything new: read it and decide. | Owner |
| Database health | Supabase dashboard > project status. Admin > Billing ops (`/admin/billing-ops`). | Project Healthy. No `failed_recorded` or `orphan` rows. Latest sweep run recent (`docs/ADMIN-GUIDE.md` sections 6 and 9). | Owner |
| Hosting and traffic | Cloudflare > Pages > truckopti-pilot > Deployments (latest is the one you expect). Analytics: **UNVERIFIED** what is shown on this plan. | Only the expected deployment is live. | Owner |
| Redirect | Cloudflare > truckopti.in > Rules > Redirect Rules | The rule is still there and still active. | Owner |
| Support inbox | `support@truckopti.in`, forwarded to your Gmail | Every mail answered or logged (`docs/PILOT-SUPPORT-RUNBOOK.md`). Response time: as you set it. | Owner |
| Error reports | Sentry, only if G4 was set. Otherwise Supabase logs and agency emails. | Known errors only. | Owner |
| Backups | The Task Scheduler job at 06:30 (`docs/BACKUP-AND-RESTORE.md`). The folder on Google Drive. | A new timestamped folder every morning with a `manifest.json`. Keep 7 daily copies. Copy one monthly copy somewhere else. | Owner |
| Admin queues | Admin > Agencies and Admin > Drivers, Pending tabs | Nothing waiting more than a working day. | Owner |
| Agency questions | The C2 questions in `docs/PILOT-ONBOARDING-CHECKLIST.md` | Answers written down. | Owner |
| Usage numbers | Agency Subscription page, "Usage against your plan" (checklist C3) | Written down once a day. | Owner |

On Day 5, check the hours after launch (first 4 hours) more often. Then daily.

On Day 7, answer the end-of-pilot questions in checklist Part D. Decide what happens next.

---

## 5. Day-of-launch message to the pilot agency

Send from your own email, after the section 3 checks pass. Fill in the angle-bracket parts.

### English (draft)

> **Subject:** TruckOpti pilot starts today for <agency name>
>
> Hello <name>,
>
> Your agency <agency name> can now start the TruckOpti pilot.
>
> 1. Open https://app.truckopti.in/login?mode=agency
> 2. Sign in with **Google only**. Use the Google account you gave us.
> 3. Open **Company Settings**. Enter GSTIN, phone and state, then save.
> 4. Open **Subscription** and press **Start your 14-day free trial**. No card is needed.
> 5. This is a pilot. Online payment is not switched on. Renewal is manual, and we will agree it with you by email.
> 6. If something does not work, email **support@truckopti.in** with: the screen name, the exact message on the screen, the time (India time), and a screenshot. Do not send any password, code, card number or bank detail.
>
> Support replies: <OWNER TO SET: hours and response time>.
>
> Thank you for trying TruckOpti with us.
>
> <your name>

### Hindi (draft, a native reader should check it before sending)

> **विषय:** <agency name> के लिए TruckOpti पायलट आज से शुरू
>
> नमस्ते <name>,
>
> आपकी एजेंसी <agency name> अब TruckOpti पायलट शुरू कर सकती है।
>
> 1. यह पेज खोलें: https://app.truckopti.in/login?mode=agency
> 2. केवल **Google** से साइन इन करें। वही Google अकाउंट लें जो आपने हमें दिया है।
> 3. **Company Settings** खोलें। GSTIN, फ़ोन और राज्य भरें, फिर सेव करें।
> 4. **Subscription** खोलें और **Start your 14-day free trial** दबाएँ। इसके लिए कार्ड नहीं लगता।
> 5. यह एक पायलट है। अभी ऑनलाइन पेमेंट चालू नहीं है। रिन्यूअल मैन्युअल होगा, जिसे हम ईमेल से तय करेंगे।
> 6. कोई दिक्कत हो तो **support@truckopti.in** पर ईमेल करें। इसमें लिखें: स्क्रीन का नाम, स्क्रीन पर लिखा पूरा संदेश, समय (भारत का समय), और अगर हो सके तो स्क्रीनशॉट। पासवर्ड, कोड, कार्ड नंबर या बैंक की जानकारी कभी न भेजें।
>
> सहायता का जवाब: <OWNER TO SET: समय और अवधि>।
>
> धन्यवाद।
>
> <आपका नाम>

---

## 6. Rollback table

| What | Rollback step | Who and how long | How to prove it worked | Limit |
|---|---|---|---|---|
| **Site** (`app.truckopti.in`) | Cloudflare > Workers & Pages > truckopti-pilot > Deployments. Open the last good deployment's menu. Choose **Rollback to this deployment** (`docs/HOSTING-CLOUDFLARE-PAGES.md` section 8). **UNVERIFIED** that this option is offered for Direct Upload deployments. If not offered, upload the last good build zip with **Create deployment** (the steps are in the pilot record). | Owner, 5 to 15 min | `curl` on `/login` returns 200. Admin sign-in still works. | Restores code only, not data. Build variables are baked in, so a value change needs a new build. There are no git tags, so record the deployment ID (section 3, item 16). |
| **Site entry** (the redirect) | Cloudflare > truckopti.in > Rules > Redirect Rules. Delete **Send apex and www to app.truckopti.in (pilot)**. | Owner, 2 min | `curl -I https://www.truckopti.in/login` no longer returns 307. | Brings back the old Heroku site, which shows errors because its database is paused (pilot record, 2026-11-30). Use it only when the pilot is worse than that. |
| **Edge functions** | Check out the last known-good commit. Run `npx supabase functions deploy <name>` for each affected function. | Owner, about 10 min per function | `npx supabase functions list` shows each one ACTIVE. Section 3, item 5 passes. | Changes function code only. Because there are no tags, use the commit hash recorded on launch morning. |
| **Database schema** (migrations) | **Forward-fix only.** Write a new migration. Test it on a scratch project first. No down migrations (`docs/PRODUCTION-CUTOVER.md` step 15). | Owner plus agent, hours | `npx supabase migration list --linked` shows the new version as Remote. | Never run hand-written DDL on the pilot. |
| **Database data** | Restore only into a **new, empty scratch project**, with `scripts/prod/restore_db.mjs` from the newest backup folder. Never restore over the pilot (`docs/PILOT-ONBOARDING-CHECKLIST.md` Part E). | Owner, hours to days (**UNVERIFIED**) | `restore_db.mjs` prints `PASS` per table and `restore ok`. | A full restore is not a quick undo. It means moving the app to a new project, with new keys and a redeploy. Backups exclude storage files and password hashes (`docs/BACKUP-AND-RESTORE.md`, Limits). Free plan: no point-in-time recovery is assumed (**UNVERIFIED** for this project). |
| **Plan limits** (enforcement) | `select public.platform_billing_settings_update('<legal name>', null, '<address>', '<state code>', '<SAC>', false, false);` | Owner, 2 min | `enforcement_enabled` is `false`. | Use only if enforcement was turned on by mistake. |
| **Payments** (test Razorpay) | Razorpay test dashboard > Webhooks: disable the webhook, or point it at a holding URL. Remove the payment functions as in `docs/PRODUCTION-CUTOVER.md` step 15, item 2. | Owner, 15 min | Webhook shows disabled. | Razorpay retries failed webhooks for about a day, so turn payments back on promptly (cutover guide). Events are deduplicated by event id. |
| **Money** | Refund in the Razorpay dashboard only. Never edit `payment_history`, invoices, credit notes or subscription rows by hand (`docs/PILOT-SUPPORT-RUNBOOK.md` 1.5; `docs/ADMIN-GUIDE.md` section 9). | Owner | Refund event arrives (`refund.processed`). | Test mode only in the pilot. |

---

## 7. Risks (top 8)

| # | Risk | Owner | Mitigation | Early sign |
|---|---|---|---|---|
| 1 | **No proven restore.** The pilot has never been backed up or restored (checklist A3 not ticked). The free plan may have no daily backups. | Prakash | G3 on Day 1. Restore into scratch on Day 3. Backup again on Day 5 morning. | Backup or restore exit code is not 0. |
| 2 | **Razorpay half-set, and test checkout visible to the agency.** The webhook returns 500 until its secret is set. The agency may see a test checkout, and "online payment is available after launch" in the agency guide (section 15) does not say what the pilot shows. | Prakash | G2 on Day 1. Day 3 screen check. Tell the agency not to use checkout. Or drop Razorpay from the pilot in writing. | Check 5 fails. A payment attempt appears in Billing ops. |
| 3 | **Support address not proven.** The code default is now `support@truckopti.in` (2026-12-03); the draft policy still names the old Gmail address. Email Routing is untested. | Prakash | G7 on Day 2. Check the Contact page. Fix the policy draft's support line when the lawyer reviews it. | Contact page shows Gmail. Test mail not received. |
| 4 | **Terms and Privacy unreviewed.** The pages say "Last updated: June 2025". The subscription draft has seven open questions and placeholders for governing law and effective date. | Prakash, with a lawyer | G5 on Day 2. Lawyer read before the agency signs up, or pilot terms agreed in writing. | No lawyer date by Day 3. |
| 5 | **Imports only tested with synthetic files.** Tally and Busy have not been checked in the real software. SAP is unverified. Ledger names must exist in the agency's software. | Prakash, with the agency | G8 on Day 3. Test company only. Keep a copy of every file. Create the ledger names first (guide section 7). | Import preview shows Error rows on real data. Ledger not found on import. |
| 6 | **Plan limits conflict, and enforcement is off.** The draft says Growth allows 20 trucks, 10 staff, 40 drivers and 500 orders. The landing copy says Growth covers 5 users (draft open question 1). Enforcement is off, so limits are not applied during the pilot. | Prakash | Fix the landing copy or the draft before the agency sees either. Decide what to tell the agency about limits. | Agency asks why limits are not applied. |
| 7 | **One person does everything.** You are the only admin, the only support mailbox and the only on-call. Support hours and response time are not decided (`docs/SUPPORT.md`). | Prakash | Set support hours (open item in `docs/SUPPORT.md`). Clear the first 4 hours of Day 5. Keep the daily routine (section 4). No agent changes the live system without your go. | Mail waiting more than a working day. Pending queue not cleared. |
| 8 | **Pilot project paused or hits free-plan limits.** The legacy project was paused (`jbxncejtcbpcronndqlx`). Free projects may pause after inactivity (**UNVERIFIED** rule for this account). | Prakash | Check project status each day (section 4). Nightly backup to Drive. Keep one monthly copy somewhere else (`docs/BACKUP-AND-RESTORE.md`). | Project shows paused or unhealthy. API calls fail. |

---

## 8. What could not be confirmed from the repo

These need a check on the real system or a decision from you:

1. Whether `in.truckopti.app://auth/callback` is in the pilot's Supabase redirect list. The repo says you must add it. There is no record it was added.
2. Whether Cloudflare offers **Rollback to this deployment** for Direct Upload deployments. The HOSTING guide describes it for Git deployments.
3. Whether `pg_cron` is available on the free pilot plan, so that `cron.job` lists `truckopti-subscription-sweeps`.
4. Whether `scripts/check-deployment-health.mjs` works against a static Cloudflare Pages site. Its usage text describes a server.
5. What the Subscription page shows agencies on the pilot: a Razorpay test checkout, or the "available after launch" text.
6. Whether the current pilot bundle has `VITE_SUPPORT_EMAIL` set. The last record checked the 2026-11-30 build only.
7. The exact menu names for the Supabase password reset and the Razorpay webhook screens. The UI may have changed.
8. The time estimates in this plan. No one has timed these steps.
9. Whether this plan's steps work in the order written. Nothing here has been run as a rehearsal.
10. The Hindi text is an agent draft. A native reader must check it.
11. Lawyer time and cost. Google Play fee and identity steps.
12. Support hours and response time: not decided in the repo.

## 9. Conflicts found in the docs (owner to resolve)

| Topic | Conflict | Where |
|---|---|---|
| Razorpay in the pilot | Onboarding says skip. Your brief says test mode. | `PILOT-ONBOARDING-CHECKLIST.md` line 40 |
| Migration count | Cutover says 79. Onboarding says 80. Repo has 85. Pilot reports 85. | `PRODUCTION-CUTOVER.md` step 3; `PILOT-ONBOARDING-CHECKLIST.md` A1; `TASKS.md` checkpoint 8 |
| Hosting | Cutover step 10 says Heroku. The pilot runs on Cloudflare Pages. | `PRODUCTION-CUTOVER.md` step 10 |
| Support email | Code default and draft policy say Gmail. Pilot docs say `support@truckopti.in`. | `frontend/src/config/support.ts`; `SUBSCRIPTION-POLICY-DRAFT.md` |
| Credit note format | `TO/26-27/...` and `CN/26-27/...` in one place, `CN/yy-yy/nnnnnn` in another. | `PILOT-SUPPORT-RUNBOOK.md` 1.9 |
| Growth limits | 5 users in landing copy. 10 staff in seed and draft. | `SUBSCRIPTION-POLICY-DRAFT.md` open question 1 |
| Tagged versions | Cutover says redeploy "last tagged version". The repo has no tags. | `PRODUCTION-CUTOVER.md` step 15 |

## Facts checked by the main session (2026-12-02)
- The Android sign-in return address `in.truckopti.app://auth/callback` IS in the pilot's Supabase redirect list (added 2026-11-30). The pilot Site URL is https://app.truckopti.in and the Google client allows that origin.
- The pilot site is built with `VITE_SUPPORT_EMAIL=support@truckopti.in`. Cloudflare Email Routing for support@truckopti.in forwards to the owner's Gmail; delivery of Cloudflare's own notice through the domain was seen. A test mail from a different address has not been confirmed by the owner.
- The old www/apex addresses redirect (307) to app.truckopti.in; deleting the Cloudflare rule "Send apex and www to app.truckopti.in (pilot)" rolls that back.
- Migrations are applied to STAGING and PILOT through the Supabase connector when the CLI login has expired (both at 85 migrations, latest 20261130040000). Run `npx supabase login` once, then `db push` works as before.
- Pilot read-only checks: `scripts/prod/production_checks.mjs` passes 25 of 26; the only failure is the Razorpay webhook, which waits for its secret.
- Cloudflare Pages rollback for Direct Upload: previous deployments stay listed under Deployments and can be re-promoted; not rehearsed.
