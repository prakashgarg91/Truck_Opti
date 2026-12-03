# TruckOpti Android app (Capacitor wrapper)

Status: code and unit tests are in place. The debug APK build, install on a
device and sign-in screenshots are NOT done yet. They need the pilot anon key
(see "Blocked until" below).

The Android app is the existing React/Vite web app (`frontend/`) wrapped with
Capacitor. It talks to the PILOT Supabase backend
(`https://ekyposovbburubgnlfrl.supabase.co`). App id `in.truckopti.app`, app
name `TruckOpti`, web build directory `frontend/dist`, `androidScheme: https`.

## What changed in code

| File | Purpose |
|------|---------|
| `frontend/capacitor.config.ts` | Capacitor config (appId, appName, webDir, androidScheme). |
| `frontend/src/lib/nativeAuth.ts` | Native-only Google sign-in: Custom Tab + deep link + PKCE code exchange. |
| `frontend/src/lib/nativeAuth.test.ts` | Unit tests, Capacitor mocked. |
| `frontend/src/lib/deviceLocation.ts` | GPS adapter: Capacitor Geolocation on Android, `navigator.geolocation` on web. |
| `frontend/src/lib/deviceLocation.test.ts` | Unit tests, Capacitor mocked. |
| `frontend/src/lib/supabase.ts` | Uses `flowType: 'pkce'` only inside the native app. Web keeps the supabase-js default. |
| `frontend/src/services/supabaseApi.ts` | `signInWithGoogle` takes the native branch when running in the app. Web path unchanged. |
| `frontend/src/pages/DriverTripPage.tsx` | Reads GPS through `getDeviceGeolocation()`. The driver consent gate is unchanged. |

Web behaviour is unchanged: `Capacitor.isNativePlatform()` is false in a
browser, so every native branch is skipped.

## Build (once the key is available)

Build inputs come only from the environment. Do not put the anon key in a
committed file.

```bash
cd frontend
# PowerShell or Git Bash: set only these variables for the build
export VITE_SUPABASE_URL=https://ekyposovbburubgnlfrl.supabase.co
export VITE_SUPABASE_ANON_KEY="$PILOT_ANON_KEY"   # public anon key, read from the environment
export VITE_AUTH_EMAIL_OTP_ENABLED=false
export VITE_AUTH_PHONE_OTP_ENABLED=false
export VITE_AUTH_PASSWORD_ENABLED=false
export VITE_APP_URL=https://app.truckopti.in   # also the address in tracking links shared from the app
export VITE_SUPPORT_EMAIL=support@truckopti.in

npm run build
npx cap add android      # only the first time; creates frontend/android/
npx cap sync android
cd android
set JAVA_HOME=C:\Program Files\Microsoft\jdk-17.0.19.10-hotspot   # JDK 17
set ANDROID_HOME=C:\Android\sdk
gradlew.bat assembleDebug
```

Output: `frontend/android/app/build/outputs/apk/debug/app-debug.apk`. The first
Gradle run downloads dependencies and needs internet access.

## Install and launch on a phone

```bash
adb devices                                   # the phone must show "device"
adb -s <serial> install -r frontend/android/app/build/outputs/apk/debug/app-debug.apk
adb -s <serial> shell monkey -p in.truckopti.app 1
```

## Deep link for Google sign-in

`frontend/android/app/src/main/AndroidManifest.xml` needs this intent filter
inside the `MainActivity` `<activity>` element. It routes the app callback
URL back to the running app:

```xml
<intent-filter>
    <action android:name="android.intent.action.VIEW" />
    <category android:name="android.intent.category.DEFAULT" />
    <category android:name="android.intent.category.BROWSABLE" />
    <data android:scheme="in.truckopti.app" android:host="auth" />
</intent-filter>
```

Location permissions are declared with `ACCESS_FINE_LOCATION` and
`ACCESS_COARSE_LOCATION` (the Capacitor Geolocation plugin also merges them).

## Google sign-in flow (native)

Google does not allow OAuth inside an embedded WebView, so the app does this:

1. The driver taps Google sign-in. `supabaseApi.signInWithGoogle` detects the
   native app.
2. `supabase.auth.signInWithOAuth` runs with `skipBrowserRedirect: true` and
   `redirectTo: in.truckopti.app://auth/callback`. It returns the Google
   authorization URL.
3. A deep-link listener (`App.addListener('appUrlOpen')`) is registered, then
   the URL opens in a Chrome Custom Tab (`@capacitor/browser`).
4. Google redirects to Supabase, Supabase redirects to
   `in.truckopti.app://auth/callback?code=...`. Android routes that link to
   the app.
5. The listener closes the Custom Tab, calls
   `supabase.auth.exchangeCodeForSession(code)` (PKCE) and goes to `/`.

Known limits of this version:
- If Android kills the app while the Custom Tab is open, the callback may
  arrive with no listener. The driver then has to start sign-in again.
- A failed exchange or a cancelled Google page is logged and the driver stays
  on the login screen. No inline error is shown there yet.

## Supabase setup required before Google sign-in works

In the PILOT Supabase project (Authentication -> URL Configuration), add this
to the **Redirect URLs** allow list:

```
in.truckopti.app://auth/callback
```

Without this entry Supabase refuses the redirect and sign-in fails. This was
not done by the agent. The owner must do it in the dashboard.

## Location (driver trip page)

The GPS consent question (`lib/locationConsent`) is unchanged and still runs
first. Once the driver says yes, the Android app asks for the Android location
permission through Capacitor. The system dialog only shows the app name and
the permission, so the rationale is the in-app consent screen: it explains
that live position is shared with the customer, the agency and platform admins
while the journey is in transit.

## Not done (out of scope for this step)

- Release signing and a release keystore: see `docs/ANDROID-RELEASE.md`. Only the debug APK is built so far.
- Play Store listing, screenshots, privacy policy page, data-safety form.
- Launcher icons, splash, status and navigation bar colours, back button and network security config are in place (launch polish pass). Not yet verified on a device.
- iOS project.

## Blocked until

- `PILOT_ANON_KEY` is set in the environment. The build stops if it is missing.
  The key is never written into the repo or this document.
- The redirect URL above is allowed in the PILOT Supabase project.

## Verification status

| Check | Status |
|-------|--------|
| `npx vitest run` (full suite) | Passed: 163 files, 3374 tests |
| `npx tsc --noEmit -p .` | Passed |
| eslint `--max-warnings 0` on changed source files | Passed |
| `npm run build` with pilot env | Not run (needs `PILOT_ANON_KEY`) |
| `gradlew.bat assembleDebug` | Not run |
| Install on device, launch, login-screen screenshot | Not run |
| Google sign-in end to end | Not run (needs the redirect URL allowed first) |


## Build record (2026-11-30, verified on a real phone)
- The project uses Capacitor 6 (`@capacitor/*@^6`) on purpose: Capacitor 7 and 8 require Java 21 and this machine has Java 17; Capacitor 6 builds with Java 17 and Android SDK 34.
- `frontend/android/` is committed (source only). The manifest now declares the `in.truckopti.app://auth` return link and the location permissions.
- Build steps (Windows): in `frontend/` build the web app with ONLY the pilot variables, `npx cap sync android`, then in `frontend/android` write `local.properties` with `sdk.dir=C:/Android/sdk`, set `JAVA_HOME` to JDK 17 and run `gradlew.bat assembleDebug`. Output: `app/build/outputs/apk/debug/app-debug.apk` (about 12 MB).
- Verified on a Samsung phone (adb install): the app opens as a native app (`Capacitor.isNativePlatform()` true), shows the landing page and the login page, and "Continue with Google" opens a Chrome Custom Tab on Google's account chooser for the TruckOpti client with `redirect_to=in.truckopti.app://auth/callback`.
- NOT verified: the return to the app after choosing an account. The Chrome on the test phone was signed in as a different person, so the flow was stopped at the account chooser on purpose. To finish: on the phone, choose (or add) your own Google account in that chooser.
- Tips: with Git Bash on Windows set `MSYS_NO_PATHCONV=1` for `adb` commands that take phone paths; `adb exec-out screencap -p` can truncate over a flaky USB link.
