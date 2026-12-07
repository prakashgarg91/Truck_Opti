/// <reference types="vite/client" />
/// <reference types="vite-plugin-pwa/client" />

interface ImportMetaEnv {
  readonly VITE_API_URL: string
  readonly VITE_SUPABASE_URL: string
  readonly VITE_SUPABASE_ANON_KEY: string
  readonly VITE_AUTH_EMAIL_OTP_ENABLED?: string
  readonly VITE_AUTH_PHONE_OTP_ENABLED?: string
  readonly VITE_AUTH_PASSWORD_ENABLED?: string
  readonly VITE_ALLOW_TEST_RAZORPAY_ON_PRODUCTION?: string
  readonly VITE_ALLOW_TEST_RAZORPAY_ON_PRODUCTION?: string
  readonly VITE_SYNC_URL?: string
  readonly VITE_GOOGLE_CLIENT_ID?: string
  readonly VITE_ROUTING_BASE_URL?: string
  readonly VITE_WEBHOOK_DISPATCH_ENABLED?: string
}

interface ImportMeta {
  readonly env: ImportMetaEnv
}
