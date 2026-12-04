# TruckOpti Agency Guide: Fleet, Orders and Accounts

For owners and staff of a transport agency. It covers fuel logs, tyres, order import, suggested trucks, drivers, the route planner, accounting exports, the Android app and who can do what.

It describes the app as built on 1 December 2026. Section 10 lists what is not finished or not checked.

Button and menu names are shown exactly as they appear on the screen.

---

## 1. Fuel logs

Open **Fuel logs** from the menu. On a phone, it is under **More**.

### Add a fill

1. Look at **Mileage by truck** at the top. It shows km per litre and fuel cost per km for each truck.
2. Under **Add a fill**, fill in the form. Fields marked with an asterisk are required.
3. Press **Save fill**.
4. The fill appears under **Recent fills**. The truck stays selected for the next fill. The other fields clear.

| Field | What to enter |
|---|---|
| Truck | Choose the truck. Add a truck on the Fleet page first if the list is empty. |
| Date | The day of the fill. Not a future day, and not more than 5 years back. |
| Litres | Between 1 and 1,000. |
| Price per litre (₹) | Rate on the bill. Up to ₹10,000. |
| Total paid (₹) | Amount paid. Up to ₹1,00,00,000. |
| Odometer (km) | The reading on the truck's meter, in whole km. |
| Station | Optional. Up to 120 characters. |
| Payment | Optional. Cash, Card, UPI, Fleet card, Bank transfer, Credit or Other. |
| Receipt reference | Optional. Up to 60 characters. |

If you press **Save fill** again after a slow network, the app does not save the same fill twice. It shows "That fuel log was already saved."

### How km per litre and cost per km are worked out

- The app treats every fill as a full tank. **Fill the tank full each time.** If you add only part of a tank, the figures will be wrong.
- The distance for a fill is the km since the truck's previous fill.
- Km per litre = total km divided by total litres.
- Fuel cost per km = total paid divided by total km.
- Example: a truck was at 10,000 km. The next fill is at 10,400 km, with 40 litres and ₹3,600 paid. That is 400 km on 40 litres, so 10.00 km per litre. The cost is ₹9.00 per km.
- A truck shows **Not enough data** until the app has at least one usable stretch between two of its fills. The page says "Mileage appears after a truck has two fills."
- A stretch is left out if the odometer went down, or if the mileage is less than 1 or more than 15 km per litre. The **Excluded segments** column counts these. They are not averaged in.

### Why a lower odometer is refused

- The odometer must go up only. The app refuses any reading that is the same as or lower than the last fill for that truck. The message shows that last reading.
- A lower reading usually means a typing error, a fill for the wrong truck, or an old fill entered late. Check the meter and the bill.
- The app also refuses a reading more than 5,000 km above the last fill. This catches a typing error such as an extra digit.

### Fixing a wrong fill

- Fuel logs cannot be edited or deleted.
- To correct a mistake, record the right fill as a new entry.

---

## 2. Tyres

Open **Tyres** from the menu. On a phone, it is under **More**.

Every tyre shows one of three statuses:

- **In stock:** not on a truck.
- **Fitted:** on a truck, at a position such as FL or RR2.
- **Retired:** finished. A retired tyre cannot be used again.

### Add a tyre to stock

1. Under **Add a tyre to stock**, enter the **Serial number**, **Brand**, **Size** (for example 295/80R22.5), **Purchase date** and **Cost (₹)**. All are required.
2. Press **Add tyre**. The tyre appears in **All tyres** as In stock.

### Record a tyre event

1. Under **Record a tyre event**, choose the **Tyre**. Retired tyres are not in the list.
2. Choose **What happened**. The choices depend on the tyre's status:

| Tyre status | Choices |
|---|---|
| In stock | **Fit to truck**, **Send for retread** |
| Fitted | **Rotate position**, **Remove from truck**, **Puncture** |

3. Fill in the other fields:
   - **Truck** is required for every event except a retread. For a fitted tyre, the truck is filled in for you.
   - **Position** is required for **Fit to truck** and **Rotate position**. Up to 20 characters.
   - **Odometer (km)** is required, except for a retread.
   - **Date** is required. It cannot be a future day.
   - **Notes** are optional. Up to 300 characters.
4. Press **Save event**. The app shows the event name and "recorded."

Rules the app checks:

- A tyre can sit on only one truck at a time.
- Two tyres cannot use the same position on one truck.
- You can fit only a tyre that is in stock.
- The odometer cannot be lower than the tyre's last recorded event.
- A retread does not move the tyre. It stays in stock, and the event is recorded.

### Remove or retire a tyre

- To take a tyre off a truck, use **Remove from truck**. Enter the odometer reading.
- To retire a tyre, it must be in stock. Press **Retire** on its row, then **Confirm retire**. Press **Keep tyre** to cancel.
- A fitted tyre cannot be retired. Remove it from the truck first.

### Tyre life

- **Life (km)** is the km a tyre has run.
- It starts counting from the odometer at **Fit to truck**. It stops at the odometer at **Remove from truck**.
- While a tyre is still fitted, it counts up to the last odometer reading recorded for that tyre.
- Rotations do not reset life. Punctures do not change it.

---

## 3. Importing orders from SAP, Busy or Tally

Use **Order import** to bring a client's orders into TruckOpti as draft orders. The app reads the file, shows each row, and imports only when every row is OK.

### Which file to use

| What you have | Format in the app | How to get the file |
|---|---|---|
| Your own sheet | **Order template CSV** | Press **Download template** on the page. Use its column names. |
| SAP delivery list | **SAP delivery list** | Export the SAP outbound delivery list (VL06O) as CSV or tab-separated text. It needs a Delivery column and a Material column. |
| Busy sales register | **Busy sales register** | Export the Busy sales or challan register as CSV. It needs a Vch No column and a Party Name column. |
| Tally day book | **Tally day book** | Export the Tally Prime day book or sales order register as XML. Do not use CSV for Tally. |

The file can be up to 5 MB and up to 2,000 lines. The page accepts .csv, .tsv, .txt and .xml files.

### Steps

1. Under **1. Client agreement**, choose the **Client**. The agreement must be active. The client must also have an active ship-to site. If not, add one on the Clients page first.
2. Under **2. CSV file**, choose the file.
3. Under **3. Review**, read the line **Detected: ...**.
   - The app sets the format itself. If it cannot recognise the file, it says: "Not recognised as an ERP export, so it is read as the order template."
   - To force a format, change **File format**. Choose **Detect automatically** to go back.
4. For SAP, Busy and Tally files, check **Pickup site for these rows**. It is used when the file's plant does not match one of the client's pickup sites.
5. Read the summary: **Rows**, **Ready**, **Warnings** and **Errors**.
   - **Ready** rows import.
   - **Warning** rows import too. Read the note beside them.
   - **Error** rows do not import.
6. If there are Error rows:
   - Press **Download errors CSV** to see the messages.
   - Fix the rows in your file. Then choose the file again.
   - The **Import** button stays off while any Error row is left. It shows: "Fix the rows marked Error, then upload the file again."
7. Press **Import N lines**. The orders are saved as drafts. The app shows "Imported N draft orders with M lines."

If the import is refused, nothing is imported. The app then shows one of these:

- "Already imported: ..." lists order references that already exist for this client.
- "Line N of the import: ..." names the line the server did not accept.
- "This exact file was already imported for this client. Nothing new was added." means the same file was used before.

### Site names must match

- The site names in the file must match the site labels on the client's record.
- Capital and small letters do not matter. Spaces at the start or end do not matter.
- Spelling and extra words do matter. "Mumbai Plant 2" is not the same as "Mumbai Plant".
- Drop sites must be ship-to sites. Pickup sites must be pickup sites.
- The app does not guess close matches. A name that does not match is an Error row.

### Cancelling an imported order

- Under **Recent orders for [client]**, press **Cancel order** on a draft order.
- Press **Confirm cancel [reference]** to cancel it, or **Keep order** to stop.
- Only draft orders can be cancelled here.

---

## 4. Suggested trucks when assigning a job

On **Jobs**, press **Assign Driver** on a job. The dialog shows **Suggested trucks**: up to three trucks, each with a score out of 100 and the reasons.

### What the suggestion checks

- **Vehicle type.** If the job asks for a type, only trucks of that type are suggested.
- **Status and maintenance.** A truck marked inactive, or in maintenance, is not suggested.
- **Reservations.** A truck already reserved in the trip window is not suggested. The trip window starts when the job was offered and lasts 24 hours.
- **Insurance and fitness.** If the expiry date is recorded and falls before the drop day, the truck is not suggested. If no date is recorded, the app does not block the truck.
- **Capacity.** The truck's recorded payload is used. If none is recorded, the usual tonnage for its vehicle type is used. A truck with a smaller capacity than the load is not suggested. A truck with no known capacity is not suggested either.

### How the score works

- Trucks that would be 70 to 95 per cent full score best.
- A nearly empty truck scores lower, because it is oversized for the load.
- The distance parts of the score cannot be worked out in this version. The app does not store where a truck is, or where it goes back to. So every truck gets the same middle score for distance.
- In practice, the order mostly follows how full the truck would be.

### What it does NOT check

The page itself says these are not checked:

- **PUC and permit expiry.** Check these yourself.
- **The truck's live location.** The app does not know where the truck is now.
- **Distance to pickup.** The reason shown says "Truck location not recorded, so deadhead distance to pickup is unknown."
- **Jobs given directly to a driver without a reservation.** The app may not see those.

Confirm these before you press **Assign**.

### Excluded trucks

Under **N not suggested**, the app lists each excluded truck and its reasons. Use this list to see why a truck is missing.

---

## 5. Drivers page: drivers with no truck and Assign truck

Open **Drivers** from the menu.

- The page lists every active employed driver.
- A driver with no truck shows the badge **No truck yet**.
- The top line shows how many drivers are employed and how many have no truck yet.
- Below the drivers, the box **Unassigned Trucks** lists trucks that have no driver. Each one says **No driver**.

### Give a driver a truck

1. On the driver's card, press **Assign truck**.
2. In the dialog **Assign truck**, choose a truck from the list. It shows "— Select a truck —" until you choose one.
3. Press **Assign** in the dialog. The button is off until you choose a truck.
4. The app shows "Truck assigned to [driver name]." The driver's card now shows the truck's RC number.

If the dialog says "No unassigned trucks. Add a truck on the Fleet page first.", every truck already has a driver. Add the new truck on the Fleet page.

### Take a truck away from a driver

- On a driver's card that has a truck, press **Unassign Truck**.
- The driver stays on the roster. The card then shows **No truck yet**.

Only the owner and fleet managers can assign or unassign trucks.

---

## 6. Route planner

Open **Route planner** from the menu. It is the **Routes** page.

### Plan a route

1. Press **New Route**.
2. Under **Route Name**, type a name. If you leave it blank, the app names the route "Route to [last stop]".
3. Under **Starting Point**, type a city name the app knows, for example Mumbai. If the app does not know the name, it says: "Starting point not recognised. Use a known city name, for example "Mumbai"."
4. Under **Destinations**, type each stop.
   - Press **Add Another Stop** for more stops.
   - Use the remove button beside a stop to delete it. It appears only when there is more than one stop.
5. Tick **Return to starting point** if the truck must come back to the start.
6. Press **Generate Best Route**. Nothing is saved yet.

### Read the preview

The preview shows three figures:

- **Typed order:** the km for the stops in the order you typed them.
- **Optimised:** the km for the best order the app found.
- **Saved:** the difference. The app says "Shorter than the order you typed by ..." or "No shorter order found. The order you typed is already the best estimate."

Below these:

- **Optimised order** lists the stops in visiting order.
- **Estimated time** shows the time for the trip.
- A note shows which distances were used. See the next part.

### Estimate or road distance

- By default, the app uses a straight-line estimate. It multiplies the straight line between cities by 1.3. The note says: "Estimated road distance (straight line x 1.3); live traffic and exact roads are not used".
- If your developer has set up a routing server, the app can use real road distances. The note says: "Road distance from your routing server. Live traffic is not used."
- If the routing server fails or is slow, the app uses the estimate. The note tells you which one was used.
- Live traffic is never used.

### Typed order and best order

- Up to 8 stops: the app checks every possible order, so the best order is found.
- More than 8 stops: the app uses a quicker method. It is usually close, but it may not be the very best.
- The optimised order is never longer than the order you typed.
- A stop the app cannot find is added at the end. It is not counted in the km or the time. The note says: "Could not locate: ...".

### Save the route

1. Read the preview.
2. Press **Save optimised route**. Press **Cancel** to leave without saving.
3. If you change any field after generating, the preview clears. Generate the route again.

Saved routes appear on the page. Use the tabs **all**, **active**, **planned** and **completed** to filter them.

---

## 7. Exporting to accounting

TruckOpti makes files that you import into your accounting software. TruckOpti does not connect to Tally or Busy.

### Where to find the export button

- **Expenses**: press **Export for accounting** below the summary. Choose the period first.
- **Invoices**: press **Export for accounting** next to the invoice list.
- **Payroll**: press **Export for accounting** in **Closed lines (final)**. It appears only after you close the period.

### The export panel

1. Press **Export for accounting**.
2. For Tally, type the **Tally company name** first. Type it exactly as it appears in Tally. The Tally option stays off until you do.
3. Choose one format:

| Option | File | Use it for |
|---|---|---|
| **Tally Prime XML** | .xml | Importing into Tally Prime |
| **Busy CSV** | .csv | Importing into Busy |
| **Generic ledger CSV** | .csv | Any package, or a spreadsheet check |

The file name includes the start and end dates. The file downloads straight away. The app shows "Downloaded [file name]."

### What each export contains

- **Expenses:** one Payment voucher for each expense. It debits the expense ledger and credits **Cash**. The expense ledger is picked by category. For example, Fuel goes to **Fuel expense**.
- **Payroll:** one Journal voucher for each driver. It is dated the last day of the period. It records base pay and trip pay as **Driver salary expense**. It records advances, deductions, shortfall and the net amount to **Driver payable**, **Driver advances**, **Driver deductions** and **Driver shortfall receivable**.
- **Invoices:** one Sales voucher for each invoice. It debits the client's name for the total. It credits **Freight income** for the taxable value. It credits **Output CGST**, **Output SGST** or **Output IGST** when tax applies. Any rounding goes to **Round off**.
- Only invoices that are **issued**, **partly paid** or **paid** are exported. Draft invoices, cancelled invoices and zero-value invoices are left out. The page shows "Left out of the accounting export: ..." with the counts.
- If a voucher does not balance, the export stops and shows a message. Nothing is downloaded.

### Ledger names must exist in your software

- The app uses these ledger names. Create each one in your accounting software, with the same spelling:
  - Cash
  - Fuel expense, Toll expense, Vehicle maintenance, Driver allowance, Vehicle insurance, Permits and fees, Other expenses
  - Driver salary expense, Driver payable, Driver advances, Driver deductions, Driver shortfall receivable
  - Freight income, Output CGST, Output SGST, Output IGST, Round off
- For invoices, the client's ledger must exist with the client's exact name.
- The app has no screen to change these names. If your ledgers are named differently, ask your developer to change them before you export.
- Tally needs three voucher types to exist with these names: **Payment**, **Journal** and **Sales**. These are Tally's usual names.

### Test with one sample first

1. Export a small period first, for example one week of expenses.
2. Import it into a test company, not your live books.
3. Check the ledger names, the totals and the dates.
4. Only then export and import the real period.
5. Do not import the same file twice. Keep a copy of every file you import.

---

## 7a. Vendor payables and driver advances

Open **Payables** from the **More** menu. Finance staff and the owner use it. It is a simple ledger: it records what you owe truck owners and hired-vehicle owners, and the advances you have given your own drivers. TruckOpti does not pay anyone or move money. Record here what your agency paid from its own account.

- **Vendors and bills.** Add a vendor with a name, phone and note only. Do not enter PAN, bank or account numbers here. Record each bill with its vendor, bill number, bill date and amount. A bill number must be unique for that vendor. A bill with no payments can be cancelled. Once it has a payment, it cannot be cancelled.
- **Payments.** Record each payment against an open bill, with the amount, the date, the mode (cash, bank or UPI) and an optional reference. A payment more than the balance due is refused. Payments are kept permanently and cannot be edited or removed, so enter them carefully.
- **TDS and corrections (note).** A TDS settlement with zero cash cannot be recorded yet: a payment must carry cash. To fix a wrong payment, record a new payment row with the correction; the original stays in the ledger.
- **Driver advances.** Give an advance only to a driver who is employed by this agency. Record each recovery by hand. Nothing is deducted from payroll automatically. An advance with a recovery cannot be cancelled.
- **The totals** show what is owed to vendors, split into 0 to 30, 31 to 60, 61 to 90 and over 90 days from the bill date, and the advances still outstanding.

---

## 8. Using the Android app

The Android app is the TruckOpti web app in an Android wrapper. Its main use is for drivers on the trip page.

Your developer builds the app file. It is a **debug** build. It is not on the Play Store yet.

### Install the app

1. Ask your developer for the file named **app-debug.apk**. It is about 12 MB.
2. Copy it to the phone, or open it from the download link your developer sends.
3. Open the file and install it.
4. Android may ask you to allow installs from this source. Allow it only for a file you got from your developer.

### Sign in with Google

1. Open the app. Press **Continue with Google**.
2. The app opens a Chrome page with Google's account list. Choose your Google account.
3. The app should return to TruckOpti and open the home page.

Known points for sign-in:

- The return to the app after you pick an account was not confirmed on a phone in the last build check. If it does not come back, open the app again and start sign-in again.
- If sign-in fails or you cancel the Google page, you stay on the login screen. The app does not show a message there yet.
- Your developer must allow the app's return address in the backend. Without it, sign-in fails.

### Driver location sharing

1. On the trip page, the driver first answers the location consent question.
2. If the driver says yes, Android asks for location permission. Allow it.
3. During a trip, the switch **Share live location with your agency** is on the trip page.
   - The switch shares position and speed with the agency, only during this trip.
   - The page also says that the live position is shared with the customer, the agency and platform admins while a journey is in progress, if the driver has allowed live location. This is true whether the switch is on or off.
   - Sharing stops when the trip ends or when the driver closes the page.
4. The consent choice is saved on that phone only. It is not saved on the server.

---

## 9. Who can see and do what

Owner can see and do everything on every page.

Other staff roles are set by the owner on the Team page:

- **Dispatcher**
- **Fleet manager**
- **Finance**
- **Viewer**

Read and change rights by page:

| Page | Who can see it | Who can change it |
|---|---|---|
| Home | Everyone on staff | Not applicable |
| Fleet | Everyone on staff | Fleet manager |
| Drivers | Dispatcher, Fleet manager, Finance. Viewers cannot see driver phone numbers. | Fleet manager |
| Jobs | Everyone on staff | Dispatcher |
| Clients | Everyone on staff | Finance |
| Order import | Everyone on staff | Dispatcher |
| Load plan | Everyone on staff | Dispatcher |
| Invoices | Everyone on staff | Finance |
| Expenses | Everyone on staff | Fleet manager, Finance |
| Fuel logs | Everyone on staff | Fleet manager, Finance |
| Tyres | Everyone on staff | Fleet manager, Finance |
| Payroll | Finance | Finance |
| Payables and driver advances | Finance | Finance |
| Earnings | Finance | Finance |
| Route planner | Everyone on staff. Each person sees only the routes they saved. | Anyone who can open it |
| Team | Owner | Owner |

Notes:

- The app checks these rights on the server as well. A change made on the screen alone does not give extra rights.
- A Dispatcher or Viewer can open **Fuel logs** and **Tyres**, and can fill the form. But saving is refused, with the message "Only fleet managers and finance can record or change this. You can view it."
- The rights for the Route planner are not set by role. Any staff member can plan a route. Each person sees only the routes they saved.

---

## 10. Known limits

These points are true for the app as built on 1 December 2026.

1. **Two fuel screens.** **Fuel logs** (section 1) and the **Fuel** tab on **Expenses** keep fuel in different places. A fill saved on one screen does not show on the other. Pick one and use it for every fill.
2. **Fuel logs do not reach the accounting export.** A fill saved on **Fuel logs** does not create an expense. The **Expenses** export will not show it. A fill saved on the **Fuel** tab on **Expenses** does create an expense.
3. **No edit or delete for fuel logs.** Record a correction as a new entry.
4. **Mileage needs full tanks.** The app treats every fill as a full tank. Part fills give wrong figures.
5. **Fuel and tyre screens show the form to everyone.** Dispatchers and viewers can type into the form. They only get a refusal when they save.
6. **Suggested trucks do not check** PUC, permits, live location, distance to pickup, or direct job assignments (section 4).
7. **Ledger names are fixed.** No screen lets you change them. Cash is the only payment account for expenses.
8. **Busy CSV layout is not confirmed.** The file layout is a common Busy layout. Check it against your Busy version's import template, and test with one sample first.
9. **Tally lines have no weight.** A Tally day book file does not carry weight, so those order lines import without weight. The app also does not bring in ship-to addresses from a Tally file.
10. **Order import is strict.** It matches site names exactly, except for capital letters and spaces at the ends. It has no note field, so Busy narration is not imported. A file with any Error row imports nothing.
11. **Route distances are estimates by default.** Real road distances need a routing server that your developer sets up. Without one, the straight line times 1.3 is used.
12. **Only known cities.** The route planner can only find cities it knows. Unknown stops are left out of the km and time.
13. **Route page wording.** The page subtitle says "AI-powered". The route order comes from a distance search, not an AI model.
14. **Android app is a debug build.** It is not on the Play Store. Release signing and the store listing are not done. There is no iOS app.
15. **Android sign-in** has the open points in section 8. Consent is saved per phone, not on the server.
16. **Expenses and fuel exports** are only as good as the ledger names in your accounting software. Test first (section 7).

---

## Getting help

Open **Support** (`/support`). Tell the team which page you were on and the words on the screen.
