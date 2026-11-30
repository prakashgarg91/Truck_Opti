import type { CapacitorConfig } from '@capacitor/cli'

// Native Android wrapper for the existing React/Vite web app. The web build
// (dist/) is copied into the Android project by `npx cap sync android`.
// androidScheme https keeps the WebView origin on https so Supabase cookies,
// storage and CORS behave as they do on the web.
const config: CapacitorConfig = {
  appId: 'in.truckopti.app',
  appName: 'TruckOpti',
  webDir: 'dist',
  android: {
    allowMixedContent: false,
  },
  server: {
    androidScheme: 'https',
  },
}

export default config
