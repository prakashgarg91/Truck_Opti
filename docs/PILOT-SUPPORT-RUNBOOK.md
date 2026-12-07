# Pilot support runbook (email only)

For the person who answers `support@truckopti.in` during the pilot. Right now that is Prakash (owner).

Rules:
- Support is **email only**. Do not give out a phone number. (`docs/SUPPORT.md`, section header; `frontend/src/config/support.ts`.)
- Never ask for a password, a sign-in code, a trip OTP, an ERP secret, card details or bank details. Support cannot see them and must not ask. (`docs/SUPPORT.md`, section 1.)
- Refunds are issued by the owner in the payment provider dashboard. There are no live payments in the pilot (see the onboarding checklist, Part E).
- Never edit payment, invoice, credit note or subscription rows by hand. (`docs/ADMIN-GUIDE.md`, section 9.)
- Not decided yet: support hours and response times. `docs/SUPPORT.md` says `[OWNER TO SET]`.

Words used below:
- **SB001** = plan limit reached. **SB002** = account is read-only. **SB003** = dispatch is locked. These are the codes the app shows (`docs/SUPPORT.md`, section 4).
- **Enforcement** = the switch that turns plan limits and read-only locks on. It is OFF by default and stays OFF in the pilot (`docs/ADMIN-GUIDE.md`, section 5; `docs/PRODUCTION-CUTOVER.md`, step 14). So SB001, SB002 and SB003 should not appear during the pilot. If one does, treat it as a bug and collect the details in section 3.

---

## 1. The 10 most likely problems

### 1.1 The user cannot sign in with Google

- **Symptom:** sign-in fails, or the Google button does nothing.
- **Likely causes and fixes:**
  - Google sign-in is not enabled in the Supabase Auth settings, or the redirect URLs are missing. Fix: check Authentication > URL Configuration. Site URL `https://www.truckopti.in`. Redirect URLs `https://www.truckopti.in/auth/callback` and `https://www.truckopti.in/reset-password`. Google provider on. (`docs/PRODUCTION-CUTOVER.md`, step 8; `docs/HOSTING-CLOUDFLARE-PAGES.md`, section 6.)
  - The app says "Authentication service is currently unreachable." Fix: check the user's internet, then retry. (`docs/SUPPORT.md`, section 2.)
  - The app says "Please confirm your email before signing in." Fix: the user confirms the email first. (`docs/SUPPORT.md`, section 2.)
  - The pilot is Google only. If the user asks for an email code or a password, the answer is: use Google. Email code, phone code and password sign-in are off (`docs/HOSTING-CLOUDFLARE-PAGES.md`, section 4).
- **Source:** `docs/SUPPORT.md` section 2; `docs/PRODUCTION-CUTOVER.md` step 8.

### 1.2 The agency is not approved yet

- **Symptom:** the agency's Home screen says "Verification Pending" or "Application Rejected." Or the app says "Agency approval is required."
- **Fix:** Prakash opens Admin > Agencies (`/admin/agencies`), Pending tab. Check the GSTIN and PAN on the card. Press **Approve**. To reject, give a reason. The agency sees the reason. (`docs/ADMIN-GUIDE.md`, section 1.)
- **Also:** the agency must add GSTIN and phone under Profile, then Open Company Settings, before some actions work. The app says "Add your GSTIN and phone in Company Settings first." (`docs/USER-GUIDE-AGENCY.md`, section 1 step 4; section 17.)
- **Source:** `docs/ADMIN-GUIDE.md` section 1; `docs/USER-GUIDE-AGENCY.md` sections 1 and 17; `docs/SUPPORT.md` section 3 ("Agency not active").

### 1.3 The plan limit is reached (SB001)

- **Symptom:** "Plan limit reached... Upgrade your plan to add more." The app may show the limit prompt.
- **Fix in the pilot:** this should not happen while enforcement is OFF. If it does, record the details in section 3 and tell Prakash.
- **Tell the agency:** either remove an unused item, or ask for a bigger plan. (`docs/USER-GUIDE-AGENCY.md`, section 17.)
- **Assigning a bigger plan by hand:** **not decided yet.** Neither `docs/PILOT-COMPLETION-PLAN.md` nor `docs/ADMIN-GUIDE.md` describes how an admin changes an agency's plan by hand. There is no plan-change screen in the admin guide. Owner to confirm the method before the pilot. Do not change plan rows in the database from memory.
- **Source:** `docs/SUPPORT.md` section 4 (SB001); `docs/TO-152-rulings.md` section 2.

### 1.4 The account is read-only (SB002) or dispatch is locked (SB003)

- **Symptom:** a banner says "Your account is read-only... Renew to continue." Or "Dispatch is locked... Renew to resume dispatch."
- **What the repo says:** the owner presses **Renew**. (`docs/USER-GUIDE-AGENCY.md`, section 17.)
- **Problem for the pilot:** online payment is "available after launch" (`docs/USER-GUIDE-AGENCY.md`, section 15). The pilot uses **manual renewal**, so the Renew button is not the way.
- **Fix:** **not decided yet.** Owner to confirm how a manual renewal is recorded. Until then, do not change subscription rows by hand.
- **Same logic for grace:** the read-only grace period is 7 days after the period ends (`docs/TO-152-rulings.md`, section 4).
- **Source:** `docs/SUPPORT.md` section 4 (SB002, SB003); `docs/ADMIN-GUIDE.md` section 15 (status table).

### 1.5 A payment was taken but the subscription did not change

- **Pilot check first:** the pilot has no live payments. If an agency says money left their account, stop. Ask for the screen, the amount, the time and any Razorpay email. Do not refund anything until you know what was paid. Owner decides.
- **If a real captured payment is refused:** follow `docs/TO-152-runbook.md`, section 8 ("Support playbook: payment captured but refused"):
  1. Get the order id or payment id from the agency's Razorpay email.
  2. Find the row in the SQL editor: `select * from payment_history where razorpay_order_id = '<order>' or razorpay_payment_id = '<pay>';`
  3. Read the refusal reason in `metadata->>'refusal'`, and the webhook rows for that payment.
  4. Act by cause. `AMOUNT_MISMATCH` or `CURRENCY_MISMATCH`: refund in Razorpay, then the agency checks out again. `BILLING_NOT_CONFIGURED`, `billing_settings_changed`, `agency_not_operational` or `plan_change_blocked`: fix the cause, then refund and have the agency pay again.
- **The GST switch case:** `billing_settings_changed` means an order was created under one GST setting and paid after the switch changed. The money is captured and the subscription is not activated. Check Admin > Billing ops for every payment refused in that window. Refund, or switch back and ask for a replay. (`docs/DEPLOYMENT-RUNBOOK.md`, section 6a; `docs/ADMIN-GUIDE.md`, section 5.)
- **Admin > Billing ops** (`/admin/billing-ops`) lists refused payments and webhook events. (`docs/ADMIN-GUIDE.md`, section 6.)
- **Refund path:** refund in the Razorpay dashboard only. Then check the credit note. (`docs/ADMIN-GUIDE.md`, section 7.)
- **Source:** `docs/TO-152-runbook.md` section 8; `docs/DEPLOYMENT-RUNBOOK.md` section 6a; `docs/ADMIN-GUIDE.md` sections 5 to 7.

### 1.6 The driver cannot upload documents

- **Symptom:** "Cannot upload," "Upload failed," or the document stays Pending.
- **Fix, in order:**
  1. Check the file: JPG, PNG, WEBP or PDF, under 5 MB, the original, not a screenshot.
  2. Check the internet. The driver must be online to upload.
  3. Tap **Try again** (upload failed) or **Re-upload** (Review Needed).
  4. The four documents are: RC Book, Driving Licence, Aadhaar (front and back in one photo) and Truck Photo. All four must be accepted before jobs unlock.
- **Prakash's side:** Admin > Drivers, open the driver. Accept or reject each document. A rejected document needs a reason, and the driver can upload a replacement. (`docs/ADMIN-GUIDE.md`, section 2.)
- **Source:** `docs/USER-GUIDE-DRIVER.md` sections 2 and 9; `docs/ADMIN-GUIDE.md` section 2.

### 1.7 The driver's location does not show for the agency

- **What the agency sees:** each active job shows Reporting, No pings, or Stale ping (no position for 30 minutes). (`docs/USER-GUIDE-AGENCY.md`, section 9.)
- **Causes and fixes:**
  - The driver has not turned on **Share live location with your agency** on the trip page. It is off by default. (`docs/USER-GUIDE-DRIVER.md`, section 6, part B.)
  - The trip has not started. Automatic GPS runs after **Start Journey**. (`docs/USER-GUIDE-DRIVER.md`, section 6, part A.)
  - Location permission is blocked. Fix: allow location for the app or browser in the phone settings. (`docs/USER-GUIDE-DRIVER.md`, section 9.)
- **Open question:** the agency guide says the live-location switch text and the status line on the same page disagree about who can see the location. Owner to confirm before training drivers. (`docs/USER-GUIDE-AGENCY.md`, section 9, "Check before training drivers".)
- **Source:** `docs/USER-GUIDE-DRIVER.md` section 6; `docs/USER-GUIDE-AGENCY.md` section 9.

### 1.8 Order import errors

- **Symptom:** the import shows Error rows, or "Nothing was imported."
- **Fixes:**
  - Click **Download errors CSV**. Fix each Error row. Upload again. (`docs/USER-GUIDE-AGENCY.md`, section 6.)
  - "Column 'X' is missing." Use the template from **Download template**. Required columns: `client_order_ref`, `line_no`, `sku`, `quantity`, `unit`, `pickup_site`, `drop_site`.
  - "Choose a client agreement first" or "This client agreement is not active." Fix: the owner presses **Reactivate** on Clients. (`docs/USER-GUIDE-AGENCY.md`, section 17.)
  - "Site not found." Site names must match the client's sites exactly. Drop sites must be ship-to.
  - "Unit not supported." Units are kg, tonne, piece or carton. Dates look like `2026-11-12`.
  - "Some order references already exist... Nothing was imported." Change the references, or remove those rows.
  - Limits: up to 5 MB and 2,000 lines per file. An import is all or nothing.
- **Source:** `docs/USER-GUIDE-AGENCY.md` sections 6 and 17; `docs/SUPPORT.md` section 5.

### 1.9 Invoice number questions

- **Subscription invoices (the platform's bills to the agency):** numbers look like `TO/26-27/000001`. Credit notes look like `CN/26-27/000001`. The financial year starts 1 April (Asia/Kolkata). (`docs/TO-152-rulings.md`, section 5.)
  - `docs/PRODUCTION-CUTOVER.md` (step 12) writes the credit note pattern as `CN/yy-yy/nnnnnn`. The two notes are not the same text. Owner to confirm the exact format on the real invoice.
- **Freight invoices (the agency's bills to its clients):** the agency guide does not give the number format. **Not decided yet.** Do not promise a format to the agency.
- **Rules:** an invoice cannot be cancelled while a payment on it is not reversed. The message the agency sees: "This invoice has payments that are not reversed, so it cannot be cancelled." A wrong payment can be reversed with **Reverse** (owner or finance), then the invoice can be cancelled. (`docs/USER-GUIDE-AGENCY.md`, section 10 and 17.)
- **GST:** the seller is not GST-registered today. Invoices say so. GST reports are at 5% of the fare, and the agency must confirm with its accountant. A full GSTR-1 export is not built yet. (`docs/USER-GUIDE-AGENCY.md`, section 11.)
- **Source:** `docs/TO-152-rulings.md` section 5; `docs/USER-GUIDE-AGENCY.md` sections 10 and 11.

### 1.10 Data export

- **What exists:**
  - Agency Earnings: GST reports for the last three months, as CSV, Excel or JSON. (`docs/USER-GUIDE-AGENCY.md`, section 11.)
  - Agency Earnings: a Statement PDF per delivered job. It says "Not a tax invoice." (`docs/USER-GUIDE-AGENCY.md`, section 10.)
  - Driver: trip export as CSV, JSON or XLSX. (`docs/USER-GUIDE-DRIVER.md`, section 7.)
  - Admin: driver list as CSV, without bank or Aadhaar details. (`docs/ADMIN-GUIDE.md`, section 2.)
  - Payroll: download the CSV before closing a period. Closing is final. (`docs/USER-GUIDE-AGENCY.md`, section 13.)
- **What is not documented:** a full export of all of an agency's data, for example when the agency leaves. **Not decided yet.** Owner to confirm.
- **Database backups** are for the owner only. The agency does not get them. (`docs/BACKUP-AND-RESTORE.md`.)

---

## 2. Escalation

| Who | For what | Source |
|---|---|---|
| **Prakash (owner)** | Everything: approvals, refunds, billing settings, plan questions, any money question, any data question, and any bug. | `docs/DEPLOYMENT-RUNBOOK.md`, section 9 (owner-only list) |
| **An engineer or agent** | Only if Prakash decides to bring one in. Their contact is **not decided yet.** | `docs/PRODUCTION-CUTOVER.md` (AI steps run only on the owner's go) |
| **Razorpay** | Payment refunds, webhook settings. Pilot has none. | `docs/ADMIN-GUIDE.md` section 7 |
| **Supabase dashboard** | Function logs, Auth users, database. | `docs/ADMIN-GUIDE.md` section 8 |

Rule: do not promise a fix time to the agency. Support hours are **not decided yet** (`docs/SUPPORT.md`).

---

## 3. What to collect from the customer

Ask for these, in writing, by email:

- **Which screen** and the exact page name or web address (no passwords or codes in the address).
- **The exact message** shown, word for word, and any code such as SB001, SB002 or SB003.
- **The time** it happened, with the time zone (India time is IST).
- **The agency name** and the company registration date. The agency guide asks for these for approval questions (`docs/USER-GUIDE-AGENCY.md`, section 18).
- **A screenshot** with no passwords, OTPs or bank numbers visible.
- **Order id, payment id or file name**, if the question is about a payment or an import.
- **Their device and browser**, if it is a phone or upload problem.

**Never ask for:** passwords, sign-in codes, trip OTPs, ERP secrets, card numbers, bank account numbers, Aadhaar numbers or PAN photos. If a customer sends one, do not reply with it, and tell them to remove it. (`docs/SUPPORT.md`, section 1.)

---

## 4. Reply templates

Replace the text in angle brackets. Keep the words plain.

**Template 1. Received, we are checking.**

> Hello <name>, thank you for writing. We have your message about <short topic>. We are looking at it now and will reply by <day>. Please reply with the exact message on your screen and the time it happened.

**Template 2. Waiting for approval.**

> Hello <name>, your agency <agency name> is waiting for approval. We check the GSTIN and PAN on each application. You will get a reply by email. You do not need to register again.

**Template 3. Asking for the details.**

> Hello <name>, to help, please reply with: the screen name, the exact message shown, the time it happened (with time zone), and the agency name. Please do not send any password or code.

---

## 5. Daily health routine (about 10 minutes)

Do this every working day of the pilot. The full list is in `docs/PILOT-ONBOARDING-CHECKLIST.md`, Part C.

1. **Billing ops** (`/admin/billing-ops`): no `failed_recorded` or `orphan` webhook rows. The latest sweep run is recent. If not, the scheduled sweep has stopped. Check the sweep job in the checklist, step A1. (`docs/ADMIN-GUIDE.md`, sections 6 and 9.)
2. **Agencies, Pending tab** (`/admin/agencies`): nothing left unworked. (`docs/ADMIN-GUIDE.md`, section 1.)
3. **Drivers, Pending tab** (`/admin/drivers`): pending documents reviewed. (`docs/ADMIN-GUIDE.md`, section 2.)
4. **Support mailbox:** every email answered or logged. Use section 3 for what to ask.
5. **Function logs:** search for `refused:` and `retryable:` in the Edge Function logs of `razorpay-webhook` (`docs/ADMIN-GUIDE.md`, section 8). The pilot has no live payments, so expect none.
6. **Site check:** open the site and sign in once. After any release, also run `node scripts/check-deployment-health.mjs https://www.truckopti.in` (`docs/DEPLOYMENT-RUNBOOK.md`, section 7).
7. **Write it down:** one line per day, in your own notes, outside git. Include the usage numbers from the checklist, C3.

Not decided yet: the error-alert tool. Sentry is optional and its DSN is an owner decision (`docs/DEPLOYMENT-RUNBOOK.md`, section 9).
