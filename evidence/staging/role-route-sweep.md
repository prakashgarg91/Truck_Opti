# Role x route sweep (hosted staging, ref ydkhgclfjdksicpwqzmw)

Generated 2026-11-30T05:48:48.572Z. Widths: 1280px and 390px (deny checks at 1280px only). Raw data: role-route-sweep.json.

| Role | PASS | FAIL |
| --- | ---: | ---: |
| public (signed out) | 67 | 1 |
| customer (user) | 63 | 5 |
| agency owner | 64 | 4 |
| agency staff | 63 | 5 |
| driver | 66 | 2 |
| admin | 64 | 4 |

| Role | Route | Result | Reason |
| --- | --- | --- | --- |
| public | / | PASS | render at 1280px->/, 390px->/ |
| public | /pricing | PASS | render at 1280px->/pricing, 390px->/pricing |
| public | /terms | PASS | render at 1280px->/terms, 390px->/terms |
| public | /privacy | PASS | render at 1280px->/privacy, 390px->/privacy |
| public | /contact | PASS | render at 1280px->/contact, 390px->/contact |
| public | /driver/register | PASS | render at 1280px->/driver/register, 390px->/driver/register |
| public | /agency/register | PASS | render at 1280px->/agency/register, 390px->/agency/register |
| public | /local-start | PASS | render at 1280px->/local-start, 390px->/local-start |
| public | /login | PASS | render at 1280px->/login, 390px->/login |
| public | /signup | PASS | render at 1280px->/signup, 390px->/signup |
| public | /otp | FAIL | 1280px final URL /login (expected /otp); 390px final URL /login (expected /otp) |
| public | /forgot-password | PASS | render at 1280px->/forgot-password, 390px->/forgot-password |
| public | /reset-password | PASS | render at 1280px->/reset-password, 390px->/reset-password |
| public | /auth/callback | PASS | render at 1280px->/auth/callback, 390px->/auth/callback |
| public | /payment/callback | PASS | render at 1280px->/payment/callback, 390px->/payment/callback |
| public | /payment/success | PASS | render at 1280px->/login, 390px->/login |
| public | /checkout | PASS | deny at 1280px->/login |
| public | /subscription | PASS | deny at 1280px->/login |
| public | /support | PASS | deny at 1280px->/login |
| public | /invite/sweep-invalid-token | PASS | deny at 1280px->/login |
| public | /dashboard | PASS | deny at 1280px->/login |
| public | /packing | PASS | deny at 1280px->/login |
| public | /routes | PASS | deny at 1280px->/login |
| public | /tracking | PASS | deny at 1280px->/login |
| public | /booking/new | PASS | deny at 1280px->/login |
| public | /management | PASS | deny at 1280px->/login |
| public | /management/customers | PASS | deny at 1280px->/login |
| public | /sale-orders | PASS | deny at 1280px->/login |
| public | /history | PASS | deny at 1280px->/login |
| public | /profile | PASS | deny at 1280px->/login |
| public | /management/trucks | PASS | deny at 1280px->/login |
| public | /management/cartons | PASS | deny at 1280px->/login |
| public | /settings/company | PASS | deny at 1280px->/login |
| public | /invoice/c08d529e-ed80-4390-9b21-487b57218cd3 | PASS | deny at 1280px->/login |
| public | /admin | PASS | deny at 1280px->/login |
| public | /admin/drivers | PASS | deny at 1280px->/login |
| public | /admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 | PASS | deny at 1280px->/login |
| public | /admin/agencies | PASS | deny at 1280px->/login |
| public | /admin/payouts | PASS | deny at 1280px->/login |
| public | /admin/contact | PASS | deny at 1280px->/login |
| public | /admin/users | PASS | deny at 1280px->/login |
| public | /admin/subscriptions | PASS | deny at 1280px->/login |
| public | /admin/billing-settings | PASS | deny at 1280px->/login |
| public | /admin/billing-ops | PASS | deny at 1280px->/login |
| public | /driver/dashboard | PASS | deny at 1280px->/login |
| public | /driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 | PASS | deny at 1280px->/login |
| public | /driver/earnings | PASS | deny at 1280px->/login |
| public | /driver/history | PASS | deny at 1280px->/login |
| public | /driver/profile | PASS | deny at 1280px->/login |
| public | /driver/kyc | PASS | deny at 1280px->/login |
| public | /agency/dashboard | PASS | deny at 1280px->/login |
| public | /agency/fleet | PASS | deny at 1280px->/login |
| public | /agency/jobs | PASS | deny at 1280px->/login |
| public | /agency/billing | PASS | deny at 1280px->/login |
| public | /agency/drivers | PASS | deny at 1280px->/login |
| public | /agency/rates | PASS | deny at 1280px->/login |
| public | /agency/team | PASS | deny at 1280px->/login |
| public | /agency/clients | PASS | deny at 1280px->/login |
| public | /agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs | PASS | deny at 1280px->/login |
| public | /agency/orders/import | PASS | deny at 1280px->/login |
| public | /agency/consignments | PASS | deny at 1280px->/login |
| public | /agency/invoices | PASS | deny at 1280px->/login |
| public | /agency/expenses | PASS | deny at 1280px->/login |
| public | /agency/tracking | PASS | deny at 1280px->/login |
| public | /agency/payroll | PASS | deny at 1280px->/login |
| public | /agency/erp | PASS | deny at 1280px->/login |
| public | /agency/orders/plan | PASS | deny at 1280px->/login |
| public | /agency/profile | PASS | deny at 1280px->/login |
| customer | / | PASS | render at 1280px->/dashboard, 390px->/dashboard |
| customer | /pricing | PASS | render at 1280px->/pricing, 390px->/pricing |
| customer | /terms | PASS | render at 1280px->/terms, 390px->/terms |
| customer | /privacy | PASS | render at 1280px->/privacy, 390px->/privacy |
| customer | /contact | PASS | render at 1280px->/contact, 390px->/contact |
| customer | /driver/register | PASS | render at 1280px->/driver/register, 390px->/driver/register |
| customer | /agency/register | PASS | render at 1280px->/agency/register, 390px->/agency/register |
| customer | /local-start | PASS | render at 1280px->/local-start, 390px->/local-start |
| customer | /login | PASS | render at 1280px->/login, 390px->/login |
| customer | /signup | PASS | render at 1280px->/signup, 390px->/signup |
| customer | /otp | FAIL | 1280px final URL /login (expected /otp or /dashboard); 390px final URL /login (expected /otp or /dashboard) |
| customer | /forgot-password | PASS | render at 1280px->/forgot-password, 390px->/forgot-password |
| customer | /reset-password | PASS | render at 1280px->/reset-password, 390px->/reset-password |
| customer | /auth/callback | FAIL | 1280px final URL / (expected /auth/callback or /dashboard); 390px final URL / (expected /auth/callback or /dashboard) |
| customer | /payment/callback | PASS | render at 1280px->/payment/callback, 390px->/payment/callback |
| customer | /payment/success | PASS | render at 1280px->/subscription, 390px->/subscription |
| customer | /checkout | FAIL | 1280px final URL /pricing (expected /checkout); 390px final URL /pricing (expected /checkout) |
| customer | /subscription | PASS | render at 1280px->/subscription, 390px->/subscription |
| customer | /support | PASS | render at 1280px->/support, 390px->/support |
| customer | /invite/sweep-invalid-token | FAIL | 1280px HTTP 400 POST /rest/v1/rpc/agency_driver_invitation_accept; 390px HTTP 400 POST /rest/v1/rpc/agency_driver_invitation_accept |
| customer | /dashboard | PASS | render at 1280px->/dashboard, 390px->/dashboard |
| customer | /packing | PASS | render at 1280px->/packing, 390px->/packing |
| customer | /routes | PASS | render at 1280px->/routes, 390px->/routes |
| customer | /tracking | PASS | render at 1280px->/tracking, 390px->/tracking |
| customer | /booking/new | PASS | render at 1280px->/booking/new, 390px->/booking/new |
| customer | /management | PASS | render at 1280px->/management, 390px->/management |
| customer | /management/customers | PASS | render at 1280px->/management/customers, 390px->/management/customers |
| customer | /sale-orders | PASS | render at 1280px->/sale-orders, 390px->/sale-orders |
| customer | /history | PASS | render at 1280px->/history, 390px->/history |
| customer | /profile | PASS | render at 1280px->/profile, 390px->/profile |
| customer | /management/trucks | PASS | render at 1280px->/management/trucks, 390px->/management/trucks |
| customer | /management/cartons | PASS | render at 1280px->/management/cartons, 390px->/management/cartons |
| customer | /settings/company | PASS | render at 1280px->/settings/company, 390px->/settings/company |
| customer | /invoice/c08d529e-ed80-4390-9b21-487b57218cd3 | FAIL | 1280px HTTP 406 GET /rest/v1/shipments; 390px HTTP 406 GET /rest/v1/shipments |
| customer | /admin | PASS | deny at 1280px->/admin (denial shown) |
| customer | /admin/drivers | PASS | deny at 1280px->/admin/drivers (denial shown) |
| customer | /admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 | PASS | deny at 1280px->/admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 (denial shown) |
| customer | /admin/agencies | PASS | deny at 1280px->/admin/agencies (denial shown) |
| customer | /admin/payouts | PASS | deny at 1280px->/admin/payouts (denial shown) |
| customer | /admin/contact | PASS | deny at 1280px->/admin/contact (denial shown) |
| customer | /admin/users | PASS | deny at 1280px->/admin/users (denial shown) |
| customer | /admin/subscriptions | PASS | deny at 1280px->/admin/subscriptions (denial shown) |
| customer | /admin/billing-settings | PASS | deny at 1280px->/admin/billing-settings (denial shown) |
| customer | /admin/billing-ops | PASS | deny at 1280px->/admin/billing-ops (denial shown) |
| customer | /driver/dashboard | PASS | deny at 1280px->/driver/dashboard (denial shown) |
| customer | /driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 | PASS | deny at 1280px->/driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 (denial shown) |
| customer | /driver/earnings | PASS | deny at 1280px->/driver/earnings (denial shown) |
| customer | /driver/history | PASS | deny at 1280px->/driver/history (denial shown) |
| customer | /driver/profile | PASS | deny at 1280px->/driver/profile (denial shown) |
| customer | /driver/kyc | PASS | deny at 1280px->/driver/kyc (denial shown) |
| customer | /agency/dashboard | PASS | deny at 1280px->/agency/dashboard (denial shown) |
| customer | /agency/fleet | PASS | deny at 1280px->/agency/fleet (denial shown) |
| customer | /agency/jobs | PASS | deny at 1280px->/agency/jobs (denial shown) |
| customer | /agency/billing | PASS | deny at 1280px->/agency/billing (denial shown) |
| customer | /agency/drivers | PASS | deny at 1280px->/agency/drivers (denial shown) |
| customer | /agency/rates | PASS | deny at 1280px->/agency/rates (denial shown) |
| customer | /agency/team | PASS | deny at 1280px->/agency/team (denial shown) |
| customer | /agency/clients | PASS | deny at 1280px->/agency/clients (denial shown) |
| customer | /agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs | PASS | deny at 1280px->/agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs (denial shown) |
| customer | /agency/orders/import | PASS | deny at 1280px->/agency/orders/import (denial shown) |
| customer | /agency/consignments | PASS | deny at 1280px->/agency/consignments (denial shown) |
| customer | /agency/invoices | PASS | deny at 1280px->/agency/invoices (denial shown) |
| customer | /agency/expenses | PASS | deny at 1280px->/agency/expenses (denial shown) |
| customer | /agency/tracking | PASS | deny at 1280px->/agency/tracking (denial shown) |
| customer | /agency/payroll | PASS | deny at 1280px->/agency/payroll (denial shown) |
| customer | /agency/erp | PASS | deny at 1280px->/agency/erp (denial shown) |
| customer | /agency/orders/plan | PASS | deny at 1280px->/agency/orders/plan (denial shown) |
| customer | /agency/profile | PASS | deny at 1280px->/agency/profile (denial shown) |
| owner | / | PASS | render at 1280px->/agency/dashboard, 390px->/agency/dashboard |
| owner | /pricing | PASS | render at 1280px->/pricing, 390px->/pricing |
| owner | /terms | PASS | render at 1280px->/terms, 390px->/terms |
| owner | /privacy | PASS | render at 1280px->/privacy, 390px->/privacy |
| owner | /contact | PASS | render at 1280px->/contact, 390px->/contact |
| owner | /driver/register | PASS | render at 1280px->/driver/register, 390px->/driver/register |
| owner | /agency/register | PASS | render at 1280px->/agency/register, 390px->/agency/register |
| owner | /local-start | PASS | render at 1280px->/local-start, 390px->/local-start |
| owner | /login | PASS | render at 1280px->/login, 390px->/login |
| owner | /signup | PASS | render at 1280px->/signup, 390px->/signup |
| owner | /otp | FAIL | 1280px final URL /login (expected /otp or /agency/dashboard); 390px final URL /login (expected /otp or /agency/dashboard) |
| owner | /forgot-password | PASS | render at 1280px->/forgot-password, 390px->/forgot-password |
| owner | /reset-password | PASS | render at 1280px->/reset-password, 390px->/reset-password |
| owner | /auth/callback | FAIL | 1280px final URL / (expected /auth/callback or /agency/dashboard) |
| owner | /payment/callback | PASS | render at 1280px->/payment/callback, 390px->/payment/callback |
| owner | /payment/success | PASS | render at 1280px->/subscription, 390px->/subscription |
| owner | /checkout | FAIL | 1280px final URL /pricing (expected /checkout); 390px final URL /pricing (expected /checkout) |
| owner | /subscription | PASS | render at 1280px->/subscription, 390px->/subscription |
| owner | /support | PASS | render at 1280px->/support, 390px->/support |
| owner | /invite/sweep-invalid-token | FAIL | 1280px HTTP 400 POST /rest/v1/rpc/agency_driver_invitation_accept; 390px HTTP 400 POST /rest/v1/rpc/agency_driver_invitation_accept |
| owner | /dashboard | PASS | deny at 1280px->/agency/dashboard |
| owner | /packing | PASS | deny at 1280px->/agency/dashboard |
| owner | /routes | PASS | deny at 1280px->/agency/dashboard |
| owner | /tracking | PASS | deny at 1280px->/agency/dashboard |
| owner | /booking/new | PASS | deny at 1280px->/agency/dashboard |
| owner | /management | PASS | deny at 1280px->/agency/dashboard |
| owner | /management/customers | PASS | deny at 1280px->/agency/dashboard |
| owner | /sale-orders | PASS | deny at 1280px->/agency/dashboard |
| owner | /history | PASS | deny at 1280px->/agency/dashboard |
| owner | /profile | PASS | deny at 1280px->/agency/dashboard |
| owner | /management/trucks | PASS | render at 1280px->/management/trucks, 390px->/management/trucks |
| owner | /management/cartons | PASS | render at 1280px->/management/cartons, 390px->/management/cartons |
| owner | /settings/company | PASS | render at 1280px->/settings/company, 390px->/settings/company |
| owner | /invoice/c08d529e-ed80-4390-9b21-487b57218cd3 | PASS | deny at 1280px->/agency/dashboard |
| owner | /admin | PASS | deny at 1280px->/admin (denial shown) |
| owner | /admin/drivers | PASS | deny at 1280px->/admin/drivers (denial shown) |
| owner | /admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 | PASS | deny at 1280px->/admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 (denial shown) |
| owner | /admin/agencies | PASS | deny at 1280px->/admin/agencies (denial shown) |
| owner | /admin/payouts | PASS | deny at 1280px->/admin/payouts (denial shown) |
| owner | /admin/contact | PASS | deny at 1280px->/admin/contact (denial shown) |
| owner | /admin/users | PASS | deny at 1280px->/admin/users (denial shown) |
| owner | /admin/subscriptions | PASS | deny at 1280px->/admin/subscriptions (denial shown) |
| owner | /admin/billing-settings | PASS | deny at 1280px->/admin/billing-settings (denial shown) |
| owner | /admin/billing-ops | PASS | deny at 1280px->/admin/billing-ops (denial shown) |
| owner | /driver/dashboard | PASS | deny at 1280px->/driver/dashboard (denial shown) |
| owner | /driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 | PASS | deny at 1280px->/driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 (denial shown) |
| owner | /driver/earnings | PASS | deny at 1280px->/driver/earnings (denial shown) |
| owner | /driver/history | PASS | deny at 1280px->/driver/history (denial shown) |
| owner | /driver/profile | PASS | deny at 1280px->/driver/profile (denial shown) |
| owner | /driver/kyc | PASS | deny at 1280px->/driver/kyc (denial shown) |
| owner | /agency/dashboard | PASS | render at 1280px->/agency/dashboard, 390px->/agency/dashboard |
| owner | /agency/fleet | PASS | render at 1280px->/agency/fleet, 390px->/agency/fleet |
| owner | /agency/jobs | PASS | render at 1280px->/agency/jobs, 390px->/agency/jobs |
| owner | /agency/billing | PASS | render at 1280px->/agency/billing, 390px->/agency/billing |
| owner | /agency/drivers | PASS | render at 1280px->/agency/drivers, 390px->/agency/drivers |
| owner | /agency/rates | PASS | render at 1280px->/agency/clients, 390px->/agency/clients |
| owner | /agency/team | PASS | render at 1280px->/agency/team, 390px->/agency/team |
| owner | /agency/clients | PASS | render at 1280px->/agency/clients, 390px->/agency/clients |
| owner | /agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs | PASS | render at 1280px->/agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs, 390px->/agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs |
| owner | /agency/orders/import | PASS | render at 1280px->/agency/orders/import, 390px->/agency/orders/import |
| owner | /agency/consignments | PASS | render at 1280px->/agency/consignments, 390px->/agency/consignments |
| owner | /agency/invoices | PASS | render at 1280px->/agency/invoices, 390px->/agency/invoices |
| owner | /agency/expenses | PASS | render at 1280px->/agency/expenses, 390px->/agency/expenses |
| owner | /agency/tracking | PASS | render at 1280px->/agency/tracking, 390px->/agency/tracking |
| owner | /agency/payroll | PASS | render at 1280px->/agency/payroll, 390px->/agency/payroll |
| owner | /agency/erp | PASS | render at 1280px->/agency/erp, 390px->/agency/erp |
| owner | /agency/orders/plan | PASS | render at 1280px->/agency/orders/plan, 390px->/agency/orders/plan |
| owner | /agency/profile | PASS | render at 1280px->/agency/profile, 390px->/agency/profile |
| staff | / | PASS | render at 1280px->/agency/dashboard, 390px->/agency/dashboard |
| staff | /pricing | PASS | render at 1280px->/pricing, 390px->/pricing |
| staff | /terms | PASS | render at 1280px->/terms, 390px->/terms |
| staff | /privacy | PASS | render at 1280px->/privacy, 390px->/privacy |
| staff | /contact | PASS | render at 1280px->/contact, 390px->/contact |
| staff | /driver/register | PASS | render at 1280px->/driver/register, 390px->/driver/register |
| staff | /agency/register | PASS | render at 1280px->/agency/register, 390px->/agency/register |
| staff | /local-start | PASS | render at 1280px->/local-start, 390px->/local-start |
| staff | /login | PASS | render at 1280px->/login, 390px->/login |
| staff | /signup | PASS | render at 1280px->/signup, 390px->/signup |
| staff | /otp | FAIL | 1280px final URL /login (expected /otp or /agency/dashboard); 390px final URL /login (expected /otp or /agency/dashboard) |
| staff | /forgot-password | PASS | render at 1280px->/forgot-password, 390px->/forgot-password |
| staff | /reset-password | PASS | render at 1280px->/reset-password, 390px->/reset-password |
| staff | /auth/callback | PASS | render at 1280px->/agency/dashboard, 390px->/agency/dashboard |
| staff | /payment/callback | PASS | render at 1280px->/payment/callback, 390px->/payment/callback |
| staff | /payment/success | PASS | render at 1280px->/subscription, 390px->/subscription |
| staff | /checkout | FAIL | 1280px final URL /pricing (expected /checkout); 390px final URL /pricing (expected /checkout) |
| staff | /subscription | PASS | render at 1280px->/subscription, 390px->/subscription |
| staff | /support | PASS | render at 1280px->/support, 390px->/support |
| staff | /invite/sweep-invalid-token | FAIL | 1280px HTTP 400 POST /rest/v1/rpc/agency_driver_invitation_accept; 390px HTTP 400 POST /rest/v1/rpc/agency_driver_invitation_accept |
| staff | /dashboard | PASS | deny at 1280px->/agency/dashboard |
| staff | /packing | PASS | deny at 1280px->/agency/dashboard |
| staff | /routes | PASS | deny at 1280px->/agency/dashboard |
| staff | /tracking | PASS | deny at 1280px->/agency/dashboard |
| staff | /booking/new | PASS | deny at 1280px->/agency/dashboard |
| staff | /management | PASS | deny at 1280px->/agency/dashboard |
| staff | /management/customers | PASS | deny at 1280px->/agency/dashboard |
| staff | /sale-orders | PASS | deny at 1280px->/agency/dashboard |
| staff | /history | PASS | deny at 1280px->/agency/dashboard |
| staff | /profile | PASS | deny at 1280px->/agency/dashboard |
| staff | /management/trucks | PASS | render at 1280px->/management/trucks, 390px->/management/trucks |
| staff | /management/cartons | PASS | render at 1280px->/management/cartons, 390px->/management/cartons |
| staff | /settings/company | PASS | render at 1280px->/settings/company, 390px->/settings/company |
| staff | /invoice/c08d529e-ed80-4390-9b21-487b57218cd3 | PASS | deny at 1280px->/agency/dashboard |
| staff | /admin | PASS | deny at 1280px->/admin (denial shown) |
| staff | /admin/drivers | PASS | deny at 1280px->/admin/drivers (denial shown) |
| staff | /admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 | PASS | deny at 1280px->/admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 (denial shown) |
| staff | /admin/agencies | PASS | deny at 1280px->/admin/agencies (denial shown) |
| staff | /admin/payouts | PASS | deny at 1280px->/admin/payouts (denial shown) |
| staff | /admin/contact | PASS | deny at 1280px->/admin/contact (denial shown) |
| staff | /admin/users | PASS | deny at 1280px->/admin/users (denial shown) |
| staff | /admin/subscriptions | PASS | deny at 1280px->/admin/subscriptions (denial shown) |
| staff | /admin/billing-settings | PASS | deny at 1280px->/admin/billing-settings (denial shown) |
| staff | /admin/billing-ops | PASS | deny at 1280px->/admin/billing-ops (denial shown) |
| staff | /driver/dashboard | PASS | deny at 1280px->/driver/dashboard (denial shown) |
| staff | /driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 | PASS | deny at 1280px->/driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 (denial shown) |
| staff | /driver/earnings | PASS | deny at 1280px->/driver/earnings (denial shown) |
| staff | /driver/history | PASS | deny at 1280px->/driver/history (denial shown) |
| staff | /driver/profile | PASS | deny at 1280px->/driver/profile (denial shown) |
| staff | /driver/kyc | PASS | deny at 1280px->/driver/kyc (denial shown) |
| staff | /agency/dashboard | PASS | render at 1280px->/agency/dashboard, 390px->/agency/dashboard |
| staff | /agency/fleet | PASS | render at 1280px->/agency/fleet, 390px->/agency/fleet |
| staff | /agency/jobs | PASS | render at 1280px->/agency/jobs, 390px->/agency/jobs |
| staff | /agency/billing | PASS | render at 1280px->/agency/billing, 390px->/agency/billing |
| staff | /agency/drivers | FAIL | 1280px HTTP 403 POST /functions/v1/agency-portal-drivers; 390px HTTP 403 POST /functions/v1/agency-portal-drivers |
| staff | /agency/rates | FAIL | 1280px final URL /agency/rates (expected /agency/clients); 390px final URL /agency/rates (expected /agency/clients) |
| staff | /agency/team | PASS | render at 1280px->/agency/team, 390px->/agency/team |
| staff | /agency/clients | PASS | render at 1280px->/agency/clients, 390px->/agency/clients |
| staff | /agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs | PASS | render at 1280px->/agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs, 390px->/agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs |
| staff | /agency/orders/import | PASS | render at 1280px->/agency/orders/import, 390px->/agency/orders/import |
| staff | /agency/consignments | PASS | render at 1280px->/agency/consignments, 390px->/agency/consignments |
| staff | /agency/invoices | PASS | render at 1280px->/agency/invoices, 390px->/agency/invoices |
| staff | /agency/expenses | PASS | render at 1280px->/agency/expenses, 390px->/agency/expenses |
| staff | /agency/tracking | PASS | render at 1280px->/agency/tracking, 390px->/agency/tracking |
| staff | /agency/payroll | PASS | render at 1280px->/agency/payroll, 390px->/agency/payroll |
| staff | /agency/erp | PASS | render at 1280px->/agency/erp, 390px->/agency/erp |
| staff | /agency/orders/plan | PASS | render at 1280px->/agency/orders/plan, 390px->/agency/orders/plan |
| staff | /agency/profile | PASS | render at 1280px->/agency/profile, 390px->/agency/profile |
| driver | / | PASS | render at 1280px->/driver/dashboard, 390px->/driver/dashboard |
| driver | /pricing | PASS | render at 1280px->/pricing, 390px->/pricing |
| driver | /terms | PASS | render at 1280px->/terms, 390px->/terms |
| driver | /privacy | PASS | render at 1280px->/privacy, 390px->/privacy |
| driver | /contact | PASS | render at 1280px->/contact, 390px->/contact |
| driver | /driver/register | PASS | render at 1280px->/driver/register, 390px->/driver/register |
| driver | /agency/register | PASS | render at 1280px->/agency/register, 390px->/agency/register |
| driver | /local-start | PASS | render at 1280px->/local-start, 390px->/local-start |
| driver | /login | PASS | render at 1280px->/login, 390px->/login |
| driver | /signup | PASS | render at 1280px->/signup, 390px->/signup |
| driver | /otp | FAIL | 1280px final URL /login (expected /otp or /driver/dashboard); 390px final URL /login (expected /otp or /driver/dashboard) |
| driver | /forgot-password | PASS | render at 1280px->/forgot-password, 390px->/forgot-password |
| driver | /reset-password | PASS | render at 1280px->/reset-password, 390px->/reset-password |
| driver | /auth/callback | PASS | render at 1280px->/driver/dashboard, 390px->/driver/dashboard |
| driver | /payment/callback | PASS | render at 1280px->/payment/callback, 390px->/payment/callback |
| driver | /payment/success | PASS | render at 1280px->/subscription, 390px->/subscription |
| driver | /checkout | FAIL | 1280px final URL /pricing (expected /checkout); 390px final URL /pricing (expected /checkout) |
| driver | /subscription | PASS | render at 1280px->/subscription, 390px->/subscription |
| driver | /support | PASS | render at 1280px->/support, 390px->/support |
| driver | /invite/sweep-invalid-token | PASS | render at 1280px->/invite/sweep-invalid-token, 390px->/invite/sweep-invalid-token |
| driver | /dashboard | PASS | deny at 1280px->/driver/dashboard |
| driver | /packing | PASS | deny at 1280px->/driver/dashboard |
| driver | /routes | PASS | deny at 1280px->/driver/dashboard |
| driver | /tracking | PASS | deny at 1280px->/driver/dashboard |
| driver | /booking/new | PASS | deny at 1280px->/driver/dashboard |
| driver | /management | PASS | deny at 1280px->/driver/dashboard |
| driver | /management/customers | PASS | deny at 1280px->/driver/dashboard |
| driver | /sale-orders | PASS | deny at 1280px->/driver/dashboard |
| driver | /history | PASS | deny at 1280px->/driver/dashboard |
| driver | /profile | PASS | render at 1280px->/profile, 390px->/profile |
| driver | /management/trucks | PASS | deny at 1280px->/driver/dashboard |
| driver | /management/cartons | PASS | deny at 1280px->/driver/dashboard |
| driver | /settings/company | PASS | deny at 1280px->/driver/dashboard |
| driver | /invoice/c08d529e-ed80-4390-9b21-487b57218cd3 | PASS | deny at 1280px->/driver/dashboard |
| driver | /admin | PASS | deny at 1280px->/admin (denial shown) |
| driver | /admin/drivers | PASS | deny at 1280px->/admin/drivers (denial shown) |
| driver | /admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 | PASS | deny at 1280px->/admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 (denial shown) |
| driver | /admin/agencies | PASS | deny at 1280px->/admin/agencies (denial shown) |
| driver | /admin/payouts | PASS | deny at 1280px->/admin/payouts (denial shown) |
| driver | /admin/contact | PASS | deny at 1280px->/admin/contact (denial shown) |
| driver | /admin/users | PASS | deny at 1280px->/admin/users (denial shown) |
| driver | /admin/subscriptions | PASS | deny at 1280px->/admin/subscriptions (denial shown) |
| driver | /admin/billing-settings | PASS | deny at 1280px->/admin/billing-settings (denial shown) |
| driver | /admin/billing-ops | PASS | deny at 1280px->/admin/billing-ops (denial shown) |
| driver | /driver/dashboard | PASS | render at 1280px->/driver/dashboard, 390px->/driver/dashboard |
| driver | /driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 | PASS | render at 1280px->/driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06, 390px->/driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 |
| driver | /driver/earnings | PASS | render at 1280px->/driver/earnings, 390px->/driver/earnings |
| driver | /driver/history | PASS | render at 1280px->/driver/history, 390px->/driver/history |
| driver | /driver/profile | PASS | render at 1280px->/driver/profile, 390px->/driver/profile |
| driver | /driver/kyc | PASS | render at 1280px->/driver/kyc, 390px->/driver/kyc |
| driver | /agency/dashboard | PASS | deny at 1280px->/agency/dashboard (denial shown) |
| driver | /agency/fleet | PASS | deny at 1280px->/agency/fleet (denial shown) |
| driver | /agency/jobs | PASS | deny at 1280px->/agency/jobs (denial shown) |
| driver | /agency/billing | PASS | deny at 1280px->/agency/billing (denial shown) |
| driver | /agency/drivers | PASS | deny at 1280px->/agency/drivers (denial shown) |
| driver | /agency/rates | PASS | deny at 1280px->/agency/rates (denial shown) |
| driver | /agency/team | PASS | deny at 1280px->/agency/team (denial shown) |
| driver | /agency/clients | PASS | deny at 1280px->/agency/clients (denial shown) |
| driver | /agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs | PASS | deny at 1280px->/agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs (denial shown) |
| driver | /agency/orders/import | PASS | deny at 1280px->/agency/orders/import (denial shown) |
| driver | /agency/consignments | PASS | deny at 1280px->/agency/consignments (denial shown) |
| driver | /agency/invoices | PASS | deny at 1280px->/agency/invoices (denial shown) |
| driver | /agency/expenses | PASS | deny at 1280px->/agency/expenses (denial shown) |
| driver | /agency/tracking | PASS | deny at 1280px->/agency/tracking (denial shown) |
| driver | /agency/payroll | PASS | deny at 1280px->/agency/payroll (denial shown) |
| driver | /agency/erp | PASS | deny at 1280px->/agency/erp (denial shown) |
| driver | /agency/orders/plan | PASS | deny at 1280px->/agency/orders/plan (denial shown) |
| driver | /agency/profile | PASS | deny at 1280px->/agency/profile (denial shown) |
| admin | / | PASS | render at 1280px->/admin, 390px->/admin |
| admin | /pricing | PASS | render at 1280px->/pricing, 390px->/pricing |
| admin | /terms | PASS | render at 1280px->/terms, 390px->/terms |
| admin | /privacy | PASS | render at 1280px->/privacy, 390px->/privacy |
| admin | /contact | PASS | render at 1280px->/contact, 390px->/contact |
| admin | /driver/register | PASS | render at 1280px->/driver/register, 390px->/driver/register |
| admin | /agency/register | PASS | render at 1280px->/agency/register, 390px->/agency/register |
| admin | /local-start | PASS | render at 1280px->/local-start, 390px->/local-start |
| admin | /login | PASS | render at 1280px->/login, 390px->/login |
| admin | /signup | PASS | render at 1280px->/signup, 390px->/signup |
| admin | /otp | FAIL | 1280px final URL /login (expected /otp or /admin); 390px final URL /login (expected /otp or /admin) |
| admin | /forgot-password | PASS | render at 1280px->/forgot-password, 390px->/forgot-password |
| admin | /reset-password | PASS | render at 1280px->/reset-password, 390px->/reset-password |
| admin | /auth/callback | FAIL | 1280px final URL / (expected /auth/callback or /admin); 390px final URL / (expected /auth/callback or /admin) |
| admin | /payment/callback | PASS | render at 1280px->/payment/callback, 390px->/payment/callback |
| admin | /payment/success | PASS | render at 1280px->/subscription, 390px->/subscription |
| admin | /checkout | FAIL | 1280px final URL /pricing (expected /checkout); 390px final URL /pricing (expected /checkout) |
| admin | /subscription | PASS | render at 1280px->/subscription, 390px->/subscription |
| admin | /support | PASS | render at 1280px->/support, 390px->/support |
| admin | /invite/sweep-invalid-token | FAIL | 1280px HTTP 400 POST /rest/v1/rpc/agency_driver_invitation_accept; 390px HTTP 400 POST /rest/v1/rpc/agency_driver_invitation_accept |
| admin | /dashboard | PASS | render at 1280px->/dashboard, 390px->/dashboard |
| admin | /packing | PASS | render at 1280px->/packing, 390px->/packing |
| admin | /routes | PASS | render at 1280px->/routes, 390px->/routes |
| admin | /tracking | PASS | render at 1280px->/tracking, 390px->/tracking |
| admin | /booking/new | PASS | render at 1280px->/booking/new, 390px->/booking/new |
| admin | /management | PASS | render at 1280px->/management, 390px->/management |
| admin | /management/customers | PASS | render at 1280px->/management/customers, 390px->/management/customers |
| admin | /sale-orders | PASS | render at 1280px->/sale-orders, 390px->/sale-orders |
| admin | /history | PASS | render at 1280px->/history, 390px->/history |
| admin | /profile | PASS | render at 1280px->/profile, 390px->/profile |
| admin | /management/trucks | PASS | render at 1280px->/management/trucks, 390px->/management/trucks |
| admin | /management/cartons | PASS | render at 1280px->/management/cartons, 390px->/management/cartons |
| admin | /settings/company | PASS | render at 1280px->/settings/company, 390px->/settings/company |
| admin | /invoice/c08d529e-ed80-4390-9b21-487b57218cd3 | PASS | render at 1280px->/invoice/c08d529e-ed80-4390-9b21-487b57218cd3, 390px->/invoice/c08d529e-ed80-4390-9b21-487b57218cd3 |
| admin | /admin | PASS | render at 1280px->/admin, 390px->/admin |
| admin | /admin/drivers | PASS | render at 1280px->/admin/drivers, 390px->/admin/drivers |
| admin | /admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 | PASS | render at 1280px->/admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95, 390px->/admin/drivers/120e103b-d3d9-4fed-afc8-62553ecdec95 |
| admin | /admin/agencies | PASS | render at 1280px->/admin/agencies, 390px->/admin/agencies |
| admin | /admin/payouts | PASS | render at 1280px->/admin/payouts, 390px->/admin/payouts |
| admin | /admin/contact | PASS | render at 1280px->/admin/contact, 390px->/admin/contact |
| admin | /admin/users | PASS | render at 1280px->/admin/users, 390px->/admin/users |
| admin | /admin/subscriptions | PASS | render at 1280px->/admin/subscriptions, 390px->/admin/subscriptions |
| admin | /admin/billing-settings | PASS | render at 1280px->/admin/billing-settings, 390px->/admin/billing-settings |
| admin | /admin/billing-ops | PASS | render at 1280px->/admin/billing-ops, 390px->/admin/billing-ops |
| admin | /driver/dashboard | PASS | deny at 1280px->/driver/dashboard (denial shown) |
| admin | /driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 | PASS | deny at 1280px->/driver/trip/ba946c24-0ba4-43fe-820a-70540faa0a06 (denial shown) |
| admin | /driver/earnings | PASS | deny at 1280px->/driver/earnings (denial shown) |
| admin | /driver/history | PASS | deny at 1280px->/driver/history (denial shown) |
| admin | /driver/profile | PASS | deny at 1280px->/driver/profile (denial shown) |
| admin | /driver/kyc | PASS | deny at 1280px->/driver/kyc (denial shown) |
| admin | /agency/dashboard | PASS | deny at 1280px->/agency/dashboard (denial shown) |
| admin | /agency/fleet | PASS | deny at 1280px->/agency/fleet (denial shown) |
| admin | /agency/jobs | PASS | deny at 1280px->/agency/jobs (denial shown) |
| admin | /agency/billing | PASS | deny at 1280px->/agency/billing (denial shown) |
| admin | /agency/drivers | PASS | deny at 1280px->/agency/drivers (denial shown) |
| admin | /agency/rates | PASS | deny at 1280px->/agency/rates (denial shown) |
| admin | /agency/team | PASS | deny at 1280px->/agency/team (denial shown) |
| admin | /agency/clients | PASS | deny at 1280px->/agency/clients (denial shown) |
| admin | /agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs | PASS | deny at 1280px->/agency/clients/a44bab91-e4ae-4307-96c7-464220442ce7/tariffs (denial shown) |
| admin | /agency/orders/import | PASS | deny at 1280px->/agency/orders/import (denial shown) |
| admin | /agency/consignments | PASS | deny at 1280px->/agency/consignments (denial shown) |
| admin | /agency/invoices | PASS | deny at 1280px->/agency/invoices (denial shown) |
| admin | /agency/expenses | PASS | deny at 1280px->/agency/expenses (denial shown) |
| admin | /agency/tracking | PASS | deny at 1280px->/agency/tracking (denial shown) |
| admin | /agency/payroll | PASS | deny at 1280px->/agency/payroll (denial shown) |
| admin | /agency/erp | PASS | deny at 1280px->/agency/erp (denial shown) |
| admin | /agency/orders/plan | PASS | deny at 1280px->/agency/orders/plan (denial shown) |
| admin | /agency/profile | PASS | deny at 1280px->/agency/profile (denial shown) |


## Targeted re-runs

| Role | Route | Result | Note |
| --- | --- | --- | --- |
| staff | /agency/drivers | FAIL (re-run) | 1280px HTTP 403 POST /functions/v1/agency-portal-drivers; 390px HTTP 403 POST /functions/v1/agency-portal-drivers |
| staff | /agency/clients | PASS (re-run) | timing: first run failed, isolated re-run passed |
