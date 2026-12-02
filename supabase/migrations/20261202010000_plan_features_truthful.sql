-- Launch copy audit (2026-12-02): the plan feature lists shown on /pricing promised things the app does not do
-- (API access, custom branding, webhook integrations, SLA guarantee, white-label, on-premise, dedicated support).
-- Keep only features that exist in the product today. Limits and prices are NOT touched. Idempotent.
--
-- Backed by code today: 3D packing, route planning and multi-stop ordering, live trip status, analytics/reports
-- pages with CSV and accounting exports, fleet management (trucks, drivers, fuel, tyres, availability).
-- Support is by email for every plan (no priority or dedicated support is promised).
UPDATE public.subscription_plans SET features = '["basic_3d_packing","route_planning","shipment_tracking","basic_reports"]'::jsonb, support_level = 'email' WHERE tier = 'starter';
UPDATE public.subscription_plans SET features = '["advanced_3d_packing","multi_stop_optimization","live_tracking","analytics_dashboard","export_reports"]'::jsonb, support_level = 'email' WHERE tier = 'growth';
UPDATE public.subscription_plans SET features = '["advanced_3d_packing","multi_stop_optimization","live_tracking","fleet_management","analytics_dashboard","export_reports"]'::jsonb, support_level = 'email' WHERE tier = 'professional';
UPDATE public.subscription_plans SET features = '[]'::jsonb, support_level = 'email' WHERE tier = 'enterprise';
