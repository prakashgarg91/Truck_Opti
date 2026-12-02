-- ===========================================================================
-- 20261203000000_audit_followups.sql
--
-- Follow-ups from evidence/launch/security-audit.md (P1-2, P1-6, P1-7).
-- Idempotent: every statement uses IF NOT EXISTS or CREATE OR REPLACE.
-- NOT applied to any database. Review, then apply through the normal path.
--
-- Section A (P1-6): btree indexes on foreign-key columns of hot tables.
--   Source: foreign keys declared in the migration history, cross-checked
--   against every CREATE INDEX / PRIMARY KEY / UNIQUE in the same history.
--   Columns chosen: tenant scope (agency_id), RLS policy join columns
--   (agency_jobs.*, shipment_agency_consents.agency_id, driver_kyc_documents.user_id),
--   and parent-lookup columns on billing, packing and shipment tables.
--   Audit-trail actor columns (created_by, approved_by, reviewed_by, granted_by,
--   invited_by, revoked_by, closed_by, updated_by, accepted_by, actor) are NOT
--   indexed here; they are low-traffic. See the list in the report.
--   Plain CREATE INDEX is used because migrations run inside a transaction and
--   CREATE INDEX CONCURRENTLY cannot run there. For large live tables, create
--   these indexes CONCURRENTLY outside a transaction first; the IF NOT EXISTS
--   guards then make this migration a no-op.
--
-- Section B (P1-2): resolve_login_identifier(text) NOT changed.
--   Reason: the login screen (frontend/src/services/supabaseApi.ts,
--   resolvePasswordLoginEmail) calls supabase.rpc('resolve_login_identifier')
--   while the caller is still signed out, and needs the returned email to call
--   signInWithPassword. Every SQL-only option breaks login:
--     - REVOKE from anon: login-by-ID users cannot sign in.
--     - Return a uniform/masked value: the client cannot sign in without the
--       real email.
--     - Throttle by caller: an anon RPC has no reliable caller identity in SQL.
--   The previously accepted trade-off is recorded in
--   20261044000000_hosted_hardening.sql. The safe fix is the audit's option (a):
--   move the lookup into an Edge Function that rate-limits per IP and per
--   login ID and returns a generic response, then remove the anon grant in a
--   later migration. login_id self-writes are already guarded by
--   20261202020000_security_self_write_guards.sql.
--
-- Section C (P1-7): platform_billing_settings_update is ADMIN-GATED. No change.
--   Latest definition: 20261043000000_unregistered_seller_mode.sql (7 args;
--   the 6-arg overload from 20261028000000 is dropped there). Its body begins with
--   IF auth.uid() IS NULL OR NOT public.is_admin_user(auth.uid()) THEN RAISE
--   'forbidden' (42501). Grants: authenticated, service_role only. No later
--   migration redefines it. A guard is therefore not added here.
-- ===========================================================================

-- ---------------------------------------------------------------------------
-- Section A (P1-6): foreign-key indexes on hot tables (32 indexes)
-- ---------------------------------------------------------------------------

-- agency_jobs: used in job_offers and driver_locations policy joins (audit P1-6)
CREATE INDEX IF NOT EXISTS idx_agency_jobs_shipment_id ON public.agency_jobs (shipment_id);
CREATE INDEX IF NOT EXISTS idx_agency_jobs_driver_id ON public.agency_jobs (driver_id);
CREATE INDEX IF NOT EXISTS idx_agency_jobs_truck_id ON public.agency_jobs (truck_id);

-- Tenant scope (agency_id) on agency-owned tables
CREATE INDEX IF NOT EXISTS idx_agency_driver_employment_agency_id ON public.agency_driver_employment (agency_id);
CREATE INDEX IF NOT EXISTS idx_agency_fuel_fills_agency_id ON public.agency_fuel_fills (agency_id);
CREATE INDEX IF NOT EXISTS idx_agency_load_plan_unmet_agency_id ON public.agency_load_plan_unmet (agency_id);
CREATE INDEX IF NOT EXISTS idx_agency_order_lines_agency_id ON public.agency_order_lines (agency_id);
CREATE INDEX IF NOT EXISTS idx_agency_payroll_lines_agency_id ON public.agency_payroll_lines (agency_id);
CREATE INDEX IF NOT EXISTS idx_agency_payroll_adjustments_agency_id ON public.agency_payroll_adjustments (agency_id);
CREATE INDEX IF NOT EXISTS idx_shipment_agency_consents_agency_id ON public.shipment_agency_consents (agency_id);
CREATE INDEX IF NOT EXISTS idx_subscription_coupon_redemptions_agency_id ON public.subscription_coupon_redemptions (agency_id);

-- Driver and employment joins
CREATE INDEX IF NOT EXISTS idx_agency_driver_rates_driver_id ON public.agency_driver_rates (driver_id);
CREATE INDEX IF NOT EXISTS idx_agency_payroll_adjustments_driver_id ON public.agency_payroll_adjustments (driver_id);
CREATE INDEX IF NOT EXISTS idx_agency_payroll_line_jobs_driver_id ON public.agency_payroll_line_jobs (driver_id);
CREATE INDEX IF NOT EXISTS idx_agency_payroll_line_jobs_line_id ON public.agency_payroll_line_jobs (line_id);
CREATE INDEX IF NOT EXISTS idx_agency_driver_invitations_employment_id ON public.agency_driver_invitations (employment_id);
CREATE INDEX IF NOT EXISTS idx_fleet_assignment_reservations_driver_employment_id ON public.fleet_assignment_reservations (driver_employment_id);
CREATE INDEX IF NOT EXISTS idx_driver_kyc_documents_user_id ON public.driver_kyc_documents (user_id);

-- Incidents, order sites and vehicle types
CREATE INDEX IF NOT EXISTS idx_agency_incidents_job_id ON public.agency_incidents (job_id);
CREATE INDEX IF NOT EXISTS idx_agency_order_lines_pickup_site_id ON public.agency_order_lines (pickup_site_id);
CREATE INDEX IF NOT EXISTS idx_agency_order_lines_drop_site_id ON public.agency_order_lines (drop_site_id);
CREATE INDEX IF NOT EXISTS idx_agency_tariff_versions_vehicle_type ON public.agency_tariff_versions (vehicle_type);
CREATE INDEX IF NOT EXISTS idx_agency_trucks_vehicle_type ON public.agency_trucks (vehicle_type);

-- Packing, sales and shipment parents
CREATE INDEX IF NOT EXISTS idx_packing_jobs_truck_id ON public.packing_jobs (truck_id);
CREATE INDEX IF NOT EXISTS idx_packing_results_truck_id ON public.packing_results (truck_id);
CREATE INDEX IF NOT EXISTS idx_sale_orders_customer_id ON public.sale_orders (customer_id);
CREATE INDEX IF NOT EXISTS idx_sale_orders_packing_job_id ON public.sale_orders (packing_job_id);
CREATE INDEX IF NOT EXISTS idx_shipments_truck_id ON public.shipments (truck_id);

-- Billing parents
CREATE INDEX IF NOT EXISTS idx_subscriptions_plan_id ON public.subscriptions (plan_id);
CREATE INDEX IF NOT EXISTS idx_payment_history_invoice_id ON public.payment_history (invoice_id);
CREATE INDEX IF NOT EXISTS idx_payment_history_subscription_id ON public.payment_history (subscription_id);
CREATE INDEX IF NOT EXISTS idx_addon_purchases_subscription_id ON public.addon_purchases (subscription_id);

-- ---------------------------------------------------------------------------
-- Section B (P1-2): intentionally no change. See header.
-- ---------------------------------------------------------------------------

-- ---------------------------------------------------------------------------
-- Section C (P1-7): intentionally no change. See header.
-- ---------------------------------------------------------------------------
