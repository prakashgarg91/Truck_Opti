# TruckOpti Android: signed release build and Play Console

Scope: how to produce a SIGNED release APK/AAB from `frontend/android/`, and what
the owner must do in Google Play. Debug builds are in `docs/ANDROID-APP.md`.
Nothing in this file is a secret. Passwords and the keystore stay outside the repo.

Current version: `versionName "0.1.0-pilot"`, `versionCode 1`
(`frontend/android/app/build.gradle`). Increase `versionCode` by 1 for EVERY
upload to Play. Google rejects a repeated or lower versionCode.

---

## 1. OWNER ACTION: create the upload keystore (once)

The keystore signs your uploads. Keep it and its passwords outside the
repository (for example `C:\Users\<you>\keys\` plus a password manager), and keep
an offline backup. Losing the upload key blocks future updates until Google
resets it.

```bat
mkdir C:\Users\<you>\keys
keytool -genkeypair -v -keystore C:\Users\<you>\keys\truckopti-upload.jks -alias truckopti-upload -keyalg RSA -keysize 2048 -validity 10000
```

`keytool` asks for a store password, a key password and the name fields. Use
two strong passwords and record them in the password manager. Never type them
into a file in the repo.

Optional check of the key fingerprints (the SHA-256 is needed for Play App Signing):

```bat
keytool -list -v -keystore C:\Users\<you>\keys\truckopti-upload.jks -alias truckopti-upload
```

## 2. Local signing config (git-ignored)

Create `frontend/android/keystore.properties`. It is git-ignored (the root
`.gitignore` lists `keystore.properties`, `*.jks` and `*.keystore`). Use forward
slashes in the path.

```properties
storeFile=C:/Users/<you>/keys/truckopti-upload.jks
storePassword=<store password>
keyAlias=truckopti-upload
keyPassword=<key password>
```

Before any commit run `git status`. It must NOT list this file or any `.jks`.

## 3. Gradle signingConfigs snippet

Add this to `frontend/android/app/build.gradle`. It reads `keystore.properties`
when the file exists. Without the file, the release build is unsigned and the
debug build is not affected.

```groovy
def keystorePropertiesFile = rootProject.file("keystore.properties")
def keystoreProperties = new Properties()
if (keystorePropertiesFile.exists()) {
    keystoreProperties.load(new FileInputStream(keystorePropertiesFile))
}

android {
    signingConfigs {
        release {
            if (keystorePropertiesFile.exists()) {
                storeFile file(keystoreProperties['storeFile'])
                storePassword keystoreProperties['storePassword']
                keyAlias keystoreProperties['keyAlias']
                keyPassword keystoreProperties['keyPassword']
            }
        }
    }
    buildTypes {
        release {
            if (keystorePropertiesFile.exists()) {
                signingConfig signingConfigs.release
            }
            minifyEnabled false
            proguardFiles getDefaultProguardFile('proguard-android.txt'), 'proguard-rules.pro'
        }
    }
}
```

## 4. Build the signed release

Build the web app with the pilot environment first (the same variables as the
"Build" section of `docs/ANDROID-APP.md`), then sync:

```bat
cd frontend
npm run build
npx cap sync android
cd android
set JAVA_HOME=C:\Program Files\Microsoft\jdk-17.0.19.10-hotspot
gradlew.bat clean bundleRelease
gradlew.bat assembleRelease
```

| Artifact | Path | Use |
|----------|------|-----|
| AAB (Play upload) | `frontend/android/app/build/outputs/bundle/release/app-release.aab` | Google Play (preferred) |
| APK (sideload test) | `frontend/android/app/build/outputs/apk/release/app-release.apk` | Install on a phone for a smoke test |

Verify the signature before uploading. `apksigner` ships in the Android
build-tools folder, for example `C:\Android\sdk\build-tools\34.0.0\apksigner.bat`:

```bat
apksigner verify --print-certs frontend\android\app\build\outputs\apk\release\app-release.apk
jarsigner -verify -verbose -certs frontend\android\app\build\outputs\bundle\release\app-release.aab
```

The certificate SHA-256 printed must match the keystore from step 1. If the
output says unsigned or shows the debug certificate, `keystore.properties` was
not found.

Smoke test the release APK on a phone before upload:

```bat
adb install -r frontend\android\app\build\outputs\apk\release\app-release.apk
adb shell monkey -p in.truckopti.app 1
```

Check: the splash shows the brand blue with the logo; the status bar is blue
with light icons; the login page loads; the hardware back button goes to the
previous page, and on the first page it minimises the app; no http:// request
is made.

The release build has NOT been run or installed on a device yet. Do not
record it as verified until these steps pass.

## 5. OWNER ACTIONS: Google Play Console

Everything in this section needs the owner's account, money or decisions. The
agent cannot do these steps.

| # | Owner action | Notes |
|---|--------------|-------|
| 1 | Create a Google Play developer account | One-time registration fee (USD 25 at the time of writing; confirm in the Play Console). Needs a Google account, identity verification and a payment method. |
| 2 | Publish a privacy policy and give its URL | Required: the app collects location and account data. The policy must cover driver GPS sharing, account data and the pilot backend. |
| 3 | Complete the Data safety form | Declare precise location (shared with the customer and agency while a trip is in transit), account and contact data, and that data is encrypted in transit. It must match what the app actually does. |
| 4 | Set target audience and content rating | Business app for transport operators and drivers, not for children. Complete the content rating questionnaire. |
| 5 | Declare no ads and set App access | State that the app has no ads (unless that changes). Sign-in is required, so create a reviewer test account yourself and enter its credentials in Play's "App access" section. Do not put it in the repo. |
| 6 | Store listing | Name `TruckOpti`, short and full description, a 512 x 512 PNG icon (the brand mark `frontend/public/pwa-512x512.png` can be used), a 1024 x 500 feature graphic, and at least two phone screenshots. |
| 7 | Create the app and enrol in Play App Signing | Google holds the app signing key; you upload with the upload key from step 1. Keep the upload keystore backed up. |
| 8 | Upload the AAB to Internal testing first | Add tester emails in the Play Console. Install from the Play track and test before any production rollout. |
| 9 | Choose the production rollout | Start with a staged rollout (for example 10%) and watch crash and sign-in reports. |

Play can require a newer `targetSdkVersion` than the current `34` in
`frontend/android/variables.gradle`. Check the requirement shown during upload
before the production track. Changing it is a code change and must be verified
on a device.

## 6. Rollback

- Play: halt the staged rollout in the Play Console, or promote the previous
  good release again. A fix always needs a new build with a higher versionCode.
  Play does not accept a lower one.
- Keep the last good AAB and its versionCode. If a bad build shipped, ship the
  fix as versionCode + 1 rather than reusing a number.
- The web code is bundled into the APK (`webDir: dist`, see `docs/ANDROID-APP.md`).
  Any web fix therefore needs a new Android build and upload.

## 7. Known gaps

- Release build not yet run or installed on a device by the agent.
- Play listing, privacy policy, data safety form and reviewer account: owner actions in section 5.
- The signing snippet in section 3 is documented here but not yet applied to `frontend/android/app/build.gradle`.
- iOS project: out of scope.
