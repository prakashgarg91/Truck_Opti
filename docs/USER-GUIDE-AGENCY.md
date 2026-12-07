# TruckOpti Agency Guide

For owners and staff of a transport agency. It describes the Agency Portal as built on 18 November 2026. Items marked **available after launch** need the hosted launch first.

## 1. Getting started

1. **Create a login**, then open the agency register page. Use `/login?mode=agency` to sign in.
2. **Register your agency** in four steps:
   - Company details: company name, transport licence number and PAN are required. GSTIN is optional here.
   - Contact and address: contact person, 10-digit phone, city and state are required.
   - Bank details: account number and IFSC are required.
   - Press **Submit Application**.
3. **Wait for approval.** Your Home screen shows Verification Pending, Verified, Application Rejected or Account Suspended. Live jobs and payouts open after approval.
4. **Add GSTIN and phone.** Open **Profile** in the top bar, then **Open Company Settings**. Enter GSTIN and phone, the owner also enters state, then press **Save Company Profile**.
5. **Start the 14-day free trial.** The owner opens **Subscription** and presses **Start your 14-day free trial**. No card is needed.

## 2. Roles

The owner can do everything. The server enforces these limits, not only the menu.

| Role | Can do |
|---|---|
| Owner | Everything, including Team, company profile and subscription. |
| Dispatcher | Jobs, order import and cancel, load plans, consignments, tracking, ERP. |
| Fleet manager | Fleet, driver employment and invitations, expenses, maintenance, tracking. |
| Finance | Clients and tariffs, freight invoices, expenses, payroll, driver payments. |
| Viewer | Read-only on operations pages. |

## 3. Inviting staff and drivers

**Staff (owner, Team page):** press **Invite team member**, enter the email, choose a scope and the days valid (default 7). Press **Create invitation**. The code is shown **once**, so press **Copy link** or share on WhatsApp straight away. The staff member opens `/invite/<token>` and signs in with that email. **Revoke access** removes a member.

**Drivers (Drivers page, owner or fleet manager):** under **Driver invitations**, enter the driver's mobile number and press **Create invitation**. Copy the link or send it on WhatsApp. The driver signs in, registers as a driver with that mobile number and opens the link. The link works only when the mobile number on the driver's profile is the invited one. Accepted drivers join the driver roster. Use **Assign Truck** to give a driver a vehicle. **End Employment** closes a record.

## 4. Fleet and jobs

- **Fleet:** press **Add Truck**, choose the vehicle type and enter the RC number. The page warns when a document has expired or expires within 30 days.
- **Jobs:** enter the fare on an authorized shipment and press **Create Job**. Press **Accept** or **Decline** on pending jobs, then **Assign Driver**. Use **Track Live** or **Confirm Delivery** for jobs in transit.

## 5. Clients and tariffs

**Clients:** press **Add client agreement** and enter the name, GSTIN and payment terms (0 to 365 days). Add **sites** (bill-to for invoices, ship-to for loading and drop points) and **contacts**. **End agreement** makes it read-only. **Reactivate** undoes it.

**Tariffs:** open a client's tariffs, choose the lane and vehicle type, then the basis (**Per trip**, **Per tonne** or **Per km**), amount and dates. Press **Publish rate**.

## 6. Importing orders by CSV

1. Choose the **Client**. Its agreement must be active.
2. Press **Download template** for the correct column names.
3. Choose your file (up to 5 MB and 2,000 lines).
4. Review each row: **Ready**, **Warning** or **Error**.
5. Fix every Error row. Press **Download errors CSV**, correct the file and upload it again.
6. Press **Import N lines**. Ready rows become draft orders.

**Required columns:** `client_order_ref`, `line_no`, `sku`, `quantity`, `unit`, `pickup_site`, `drop_site`.

**Optional columns:** `description`, `weight_per_unit`, `weight_unit`, `length`, `width`, `height`, `dim_unit`, `pickup_from`, `pickup_to`, `delivery_from`, `delivery_to`, `stackable`, `fragile`.

**Rules:** `unit` is kg, tonne, piece or carton. Dates look like `2026-11-12`. Site names must match the client's sites exactly, and drop sites must be ship-to. An import is all or nothing.

## 7. Load plan and approval

1. Tick the draft orders and the trucks to use.
2. Press **Propose plan**. Lines that do not fit are listed as unplaced and saved as unmet demand.
3. Name the plan (1 to 80 characters) and press **Save draft**.
4. Press **Confirm approval**. A newer approved version with the same name replaces the older one.
5. To stop a plan, press **Confirm cancel**. A cancelled plan cannot be approved again.

Approval locks the plan's order lines to it. Orders in an approved plan cannot be cancelled, and their trucks cannot go to maintenance. Approval does not change order status.

## 8. Consignments (GR and proof)

1. Under **Orders waiting for a GR**, press **Create GR**. The GR gets a number such as `AGY/2026-27/000123`.
2. Record steps in order: **Mark picked up**, **Start transit**, **Record delivery**, **Confirm receipt**.
3. **Record delivery** asks who received the goods, their condition (good, damaged or short, with a note for the last two) and, if the receiver gives it, their 4-digit delivery code. The receiver sees the code on the tracking link until the goods are delivered. Five wrong codes lock the code for 15 minutes. You can still record the delivery without a code; the proof then says no code was given.
4. **Proof of delivery (PDF)** appears once an LR is delivered. It prints the LR, route, goods invoices, who received the goods, whether the code was confirmed, and the step history in India time.
5. **Cartons and labels**: press **Show cartons**, then **Add cartons**. Enter each kind of box once with how many there are, and optionally what is inside, the weight of one box and its size. **Carton labels (PDF)** prints one 4 × 6 inch label per box, numbered 1 of N, with the LR number, where it goes, the client and your company name. A barcode at the foot of each label holds the LR number and the box number (for example AGY/2026-27/000123#4), so any Code 128 scanner can read it. Cartons can change only until the truck leaves (in transit), because the labels are already on the boxes.
6. **Raise dispute** is allowed from pickup until receipt. A note of up to 500 characters is optional.
7. **Show QR** displays and copies the QR payload. **Print GR (PDF)** (owner, dispatcher or fleet manager) prints the lorry receipt to send with the goods: your company, the GR number and date, the consignor and pickup address, the consignee and drop address, the goods invoices and cartons, the freight terms and COD amount, and the vehicle number and driver of the linked job. When a dispatcher prints it, it also carries the QR image; others get it without the QR.
8. **Show history** lists every step.

## 9. Tracking and incidents

**Driver side (opt-in):** the driver turns on **Share live location with your agency** on the trip page. It runs only during the trip.

> **Check before training drivers:** the switch text says only your agency can see the location, but the status line on the same page says the customer and agency see it. Confirm which is correct.

**Agency side:** each active job shows Reporting, No pings or Stale ping (no position for 30 minutes). To log an incident, choose a type (Long halt, Overspeed, Route deviation, Breakdown, Accident or Other), enter 3 to 500 characters and press **Open incident**. Then **Acknowledge** it, and **Confirm resolved** with a note of 3 to 500 characters.

## 10. Freight invoices

TruckOpti never holds or moves freight money. Clients pay your own account. This page issues invoices and records what you received.

1. Press **New invoice**. Choose the client and fill in each line (description, quantity, rate). Press **Add line** for more.
2. Enter the supplier and place-of-supply state codes. Same codes give CGST and SGST (half the rate each). Different codes give IGST. The GST rate comes from your **GST treatment** (below), not from this form.
3. Press **Issue invoice**. The server recalculates the final amounts. It refuses to issue until you have confirmed your GST treatment. The invoice gets the next number of your series for the financial year, for example `INV/26-27/000001`. GST rules allow at most 16 characters. Invoices issued earlier keep their old numbers (for example `INV/2026-27/000003`), and the series continues from them.
4. Or, under **Delivered GRs ready to invoice**, press **Create invoice from consignment**.
5. **Record payment** takes the amount, method (UPI, Bank transfer, Cash or Cheque), optional reference and date. Nothing is charged.
6. For a UPI link, enter your UPI ID and payee name, then **Copy pay link** or **Open in UPI app**.
7. **Cancel invoice** works only when no payment is left on the invoice. If a payment was recorded by mistake, reverse it first (below). Enter a reason, then press **Confirm cancel invoice**.

**TDS on payments (note):** a payment can carry the TDS the client deducted, recorded with the cash it arrived with. The stored TDS then shows as "As recorded on payments" on the Tally export. A settlement of TDS alone, with zero cash, cannot be recorded yet.

**Reversing a wrong payment (owner or finance):** if a payment was recorded twice, on the wrong invoice or with the wrong amount, press **Reverse** next to it, enter the reason and press **Confirm reverse**. The original entry stays in the list, crossed out and marked **Reversed**. A reversal entry for the same amount (and the same TDS) is added with your reason. The invoice's amount received and its status go back as if the payment had not been recorded. Then record the correct payment, if there is one. A payment can be reversed once, and a reversal cannot itself be reversed. The same **Reverse** action is on the Payables page for vendor payments and for driver advance recoveries.

**GST treatment (confirm once, owner or finance):** choose how GST applies to your goods transport services. SAC 9965 is the default code.
- **5% under reverse charge** (pre-selected): your client pays the GST. The invoice shows no GST and states that the tax is payable by the recipient.
- **5% charged by you, no input tax credit.**
- **18% charged by you, with input tax credit.** Use this only if your accountant has confirmed it applies to you.

Saving records your confirmation with your name and the time. You can prepare an invoice before you confirm, but you cannot issue it until you do. A client with no GSTIN gets no GST on its lines, whatever you choose. Each invoice keeps the GSTIN, SAC and treatment that applied when it was issued. **Print invoice** prints the invoice with those details and the consignment note number.

**Statement or tax invoice:** the Earnings page makes a **Statement** PDF per delivered job. It is marked "Not a tax invoice". Create GST invoices on this page.

## 11. Earnings and GST reports

Earnings shows the value of delivered jobs (work done, not money received), the value still in progress, and the cash recorded against your freight invoices. It works out no GST: the GSTR-1 export, built from the invoices you issued, is on the **Tally export** page. Confirm with your accountant before filing.

## 12. Expenses, fuel and maintenance

Set the period and press **Apply period**. Three tabs follow:

- **Expenses:** category (Fuel, Toll, Maintenance, Driver allowance, Insurance, Permit, Other) and amount. Fuel, toll, maintenance and driver allowance need a truck. Press **Save expense**.
- **Fuel:** in **Add fuel fill**, enter truck, date, odometer, litres (1 to 1,000) and cost, then press **Save fuel fill**.
- **Maintenance:** press **Add item** with a truck, name and interval in km or days. Each item shows OK, Due soon or Overdue. Press **Service done** after a service.

## 13. Payroll (finance only)

1. **Driver rates:** press **Set rate** or **Edit**. Enter base, per km and per tonne rates, then **Save rate**.
2. **Open period:** enter first and last day, then **Open period**.
3. **Advances and deductions:** choose the driver and type (**Advance (already given)** or **Deduction**), then **Record adjustment**. Advances given on the Payables page are a separate ledger and are not deducted at close. Record each advance in one place only, or it is recovered twice. The form shows the driver's open Payables advances as a reminder.
4. **Close period:** only after the last day has passed. The server works out earnings from delivered jobs.

**Closing is final.** Lines cannot change afterwards. Download CSV first if you need a copy. If deductions exceed earnings, the net is zero and the gap shows as **Shortfall**. On the Drivers page, **Pay** only records a request for platform review. No money moves through TruckOpti.

## 14. ERP connector (Growth plan and above)

Available after launch: the live receiving address needs the hosted launch.

1. On **ERP**, under **New connection**, choose the client agreement, a name and a type (**Webhook** or **CSV drop**). Press **Create connection**.
2. The secret is shown **once**. Save it before you close the panel.
3. Your system POSTs a JSON body to `SUPABASE_URL/functions/v1/erp-ingest` with `connection_id`, `external_event_id` and `lines`. Send the secret in `Authorization: Bearer` or the `x-truckopti-secret` header.
4. Use a new `external_event_id` per batch. A repeat is recorded as a duplicate.
5. Batches are accepted or rejected whole. **Pause**, **Resume**, **Rotate secret** and **Revoke** manage a connection. Revoke is permanent.

## 15. Subscription and billing

Plans, per month excluding GST (GST at 18% is added): **Starter ₹499**, **Growth ₹1,999**, **Professional ₹4,999**. Yearly costs 10 months. Each plan sets limits for trucks, drivers, staff and orders per month. See **Usage against your plan** on the Subscription page. Online payment is **available after launch**.

| Status | Works | Blocked |
|---|---|---|
| Trial, active, past due | Everything. | Nothing. |
| Grace (read-only) | Viewing, exports, dispatch, payroll close, payments, trips, tracking. | New trucks, drivers, staff, orders and imports. |
| Expired or cancelled | Viewing, payments, trips, tracking, order cancel. | New records, dispatch, payroll close. |

Limits and locks are enforced only once the platform team switches enforcement on at launch.

## 16. Using it on a phone

The bottom bar has Home, Fleet, Drivers, Jobs and Earnings. **More** holds the other pages. Staff see only their pages.

## 17. Troubleshooting

| What the screen says | What to do |
|---|---|
| "Plan limit reached... Upgrade your plan to add more." | Ask the owner to upgrade, or remove an unused item. |
| "Your account is read-only... Renew to continue." | Owner presses **Renew**. |
| "Read-only grace period: N days left." | Renew before grace ends. |
| "Dispatch is locked... Renew to resume dispatch." | Owner presses **Renew**. |
| "Not included in your plan. The ERP connector is included from the Growth plan." | Upgrade to Growth or above. |
| "Your staff role (...) cannot do this." | Ask the owner to change your access. |
| "Agency approval is required." | Wait for approval. |
| "Add your GSTIN and phone in Company Settings first." | Fill both in under Profile, then Open Company Settings. |
| "This client agreement is not active." | Owner presses **Reactivate** on Clients. |
| "Some order references already exist... Nothing was imported." | Change the references or remove those rows. |
| "Some lines were rejected by the server. Nothing was imported." | Fix the lines and upload again. |
| "This order is in an approved load plan. Cancel the plan first." | Cancel the plan, then the order. |
| "This invoice has payments that are not reversed, so it cannot be cancelled." | Keep the invoice, or reverse the wrong payment first (section 10). |
| "This invoice changed since you opened it. Reload to continue." | Reload and try again. |

## 18. Getting help

Open **Support** (`/support`). For approval questions, quote your company name and registration date.
