-- ===========================================================================
-- Starter plan limit raise, 2026-11-29 (owner-approved after an architect review).
--
-- Why: 3 trucks and 2 staff make every real prospect with 5-10 trucks hit a wall
-- in week one, so Starter becomes 6 trucks / 3 staff (users_limit) / 12 drivers
-- (still 2 x trucks) / 200 shipments-orders per month.
--
-- The price is NOT touched: Starter stays Rs 499 monthly (49900 paise) and
-- Rs 4,990 yearly (499000 paise); Growth and Professional keep their rows.
-- The 14-day trial uses the Starter plan row, so it inherits these numbers too.
--
-- Which column feeds the 'orders' limit: public.shipments_monthly is the only
-- source of orders-month. subscription_entitlement_snapshot builds
-- limits.orders_month from it (20261026000000_agency_subscriptions.sql, re-declared
-- unchanged by 20261035000000_subscription_write_guards.sql), and
-- agency_subscription_assert's order_import branch reads the same column
-- (20261027000000_subscription_limits.sql line ~125, re-declared unchanged by
-- 20261035000000_subscription_write_guards.sql).
--
-- Idempotent by construction: re-running the UPDATE yields the same values.
-- ===========================================================================

UPDATE public.subscription_plans
   SET trucks_limit      = 6,
       users_limit       = 3,
       drivers_limit     = 12,          -- 2 x trucks_limit, per TO-152 rulings section 1
       shipments_monthly = 200
 WHERE tier = 'starter';
