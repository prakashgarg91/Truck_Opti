-- 2026-11-28 owner decision: platform support is email-only
-- (docs/FABLE-RULINGS-2026-11-18-C.md section 3, confirmed 2026-11-28).
-- The Growth tier must not advertise or carry chat support. The pricing page
-- renders subscription_plans.support_level verbatim through supportLevelLabel,
-- so the seeded row has to match the corrected frontend config
-- (frontend/src/config/pricing.ts, growth tier).
-- Data-only, idempotent; safe to re-run.

UPDATE public.subscription_plans
   SET support_level = 'email'
 WHERE tier = 'growth'
   AND support_level = 'chat';
