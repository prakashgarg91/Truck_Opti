# Completion scope — what exists, what ships today, what needs more than a day

Owner goal (2026-11-30): finish every aspect of the app. This table is the honest status against that list. "Built" means code plus tests merged to main; nothing here is claimed done until its evidence file or test run exists.

| Area | Status on 2026-11-30 | Plan |
|---|---|---|
| Web app, 4 roles (admin, agency, driver, customer) | Built; hosted journeys 40/40 (staging), pilot live at app.truckopti.in | All-roles route sweep running (evidence/staging/role-route-sweep.md) |
| Expenses, payroll | Built (migrations 20261022/20261023, pages, tests) | Add accounting exports (below) |
| Accounting exports (Tally XML, Busy CSV, generic CSV) | Not built before today | Today: pure exporters + Export menu on Expenses and Payroll |
| ERP integration (SAP, Busy, Tally inbound) | Generic `erp-ingest` connector exists | Native SAP/Busy/Tally connectors need each vendor's sandbox and credentials: not possible without them |
| Fuel management | Expense category only | Today: fuel log, mileage, cost per km |
| Tyre management | Not built | Today: tyre register, fit/rotate/remove events, life in km |
| Truck selection from sale order / dispatch advice | Manual assignment, reservations exist | Today: ranking engine (capacity, type, deadhead, availability) + Suggested trucks panel |
| List of all available trucks in India, live | Not possible: no public data source | Only trucks registered on the platform can be listed. A nationwide live board needs partnerships (fleet owners, aggregators, FASTag/GPS data) |
| Route optimisation | Basic routes page | Real optimisation (OSRM/VROOM, offline maps) is a multi-week plan in evidence/research |
| Android app | Not built | Capacitor wrap of the web app (driver location consent already implemented); separate multi-day task |
| "Better than Uber for trucks" | A positioning goal, not a feature | Measured by pilot agency feedback, not by a build |
| Live payments, e-invoicing/GST | Razorpay test mode only | Needs KYC, live keys, lawyer review, paid Supabase plan |
