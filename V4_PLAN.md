# ⚡ IRCTC Tatkal Fast — Version 4.0 Engineering Plan & Living Learning Log
> **Living Document**: Updated continuously from live runs (`booking.log`), peak-hour telemetry, and engineering sessions to make V4 faster, clock-exact, resilient against `HTTP 511 / 503 / 50074` load shedding, and end-to-end reliable.

---

## 🎯 V4 Mission & Core Pillars

Version 2 introduced sub-second DOM fast-paths and clock calibration. Version 3 added HWID licensing, remote `flow_manifest` hot-patching, Electron packaging, and Bytenode V8 bytecode protection.

**Version 4.0 Goal**: Engineer **peak-hour Tatkal mastery (10:00 AM AC & 11:00 AM Non-AC)**—eliminating timing drift, surviving CRIS load-shedding (`HTTP 511`, `HTTP 503`, error `50074`), avoiding OAuth/Akamai traps (`HTTP 401`, `HTTP 510`), and recovering cleanly at payment.

```mermaid
flowchart TD
    A["1. Launch & Clock Sync<br>(NTP + IRCTC API Date + Monotonic Anchor)"] --> B["2. Pre-Flight Setup<br>(T-70s Login → T-30s Form → T-10s Search)"]
    B --> C["3. Millisecond T-0 Trigger<br>(Dynamic Re-Target + setImmediate <=35ms)"]
    C --> D["4. High-Load Resilient Sprint<br>(Step 3 → 4 → 5 → 7/6 → 8)"]
    D --> E["5. Smart Payment & Failover<br>(e-Wallet ↔ IRCTC iPay QR ↔ Paytm QR)"]
    E --> F["6. Post-Run Telemetry<br>(booking.log + Snapshots → Update V4_PLAN.md)"]
```

---

## ✅ Implemented V4 Upgrades (Verified Dec 5, 2026)

### 1. Launch-Synced IRCTC Server Clock & Monotonic Anchor
* **Files**: [clock-sync.ts](file:///d:/IRCTC_V4/src/engine/clock-sync.ts), [pipeline.ts](file:///d:/IRCTC_V4/src/engine/pipeline.ts), [quota.ts](file:///d:/IRCTC_V4/src/config/quota.ts), [index.ts](file:///d:/IRCTC_V4/src/main/index.ts), [main.ts](file:///d:/IRCTC_V4/src/desktop/main.ts), [dashboard.ts](file:///d:/IRCTC_V4/src/main/dashboard.ts)
* **What was upgraded**:
  1. **Immediate Launch Calibration**: `await clockSync.syncOnce()` runs on startup in CLI, Electron desktop shell, and `pipeline.init()`, using parallel UDP SNTP (`time.google.com`, `time.cloudflare.com`, `pool.ntp.org` with 1.5s cap) and HTTPS `HEAD` fallback.
  2. **Monotonic Clock Anchor (`performance.now()`)**: `clockSync.nowMs()` tracks elapsed monotonic time from a synced anchor instead of relying on unanchored `Date.now()` across long waits.
  3. **IRCTC + NTP Dual-Pool Reconciliation**: Live responses from `/mapps1/`, `/authprovider/`, and `/eticketing/webservices/` are no longer dropped when NTP is active. Instead, `irctcDateBounds()` intersects the 1-second HTTP `Date` windows:
     * Shows **`IRCTC + NTP`** (keeping sub-20 ms NTP precision) when IRCTC matches NTP within quantization bounds.
     * Switches to **`IRCTC Server`** automatically if IRCTC's server clock itself diverges from NTP.
  4. **Millisecond-Accurate `scheduleStep()` Loop**: Dynamically re-checks `clockSync.nowMs()` at coarse intervals and `T - 1000ms` (picking up fresh pre-flight IRCTC samples), sleeps to `T - 25ms`, and uses `setImmediate` inside the final `35ms` window to avoid Windows `~15.6ms` timer coalescing.
  5. **Live UI Server Clock**: Dashboard header (`🕒 IRCTC: HH:MM:SS IST`, click to re-sync) and Booking Window card (`IRCTC Server: HH:MM:SS.mmm IST`, offset, source pill) show live synced time with full `±30000ms` (`MAX_CLOCK_DRIFT_MS`) support.
* **Empirical Verification (`booking.log`, Dec 5, 2026)**:
  * Launch NTP: `offset -373ms` (`15:40:54.240`).
  * Live `IRCTC + NTP` after `mapps1/altAvlEnq/TC`: `offset -360ms` (`15:41:44.694`) — **13 ms consistency**.
  * Unit tests (`npm run build` + `npm test`): 3 suites, 13/13 tests passing (`tests/v2_features.test.ts` covers `IRCTC + NTP` precision and `IRCTC Server` divergence override).

---

## 🧠 Empirical Learnings from Live Logs & Investigations

### Learning 1: Hybrid `curl_cffi` Tools vs Browser-Only OAuth Safety
* Inspection of `TATA-PRO-BOOSTER-1.1.11.2-AUTO` and `Ocean-1.0.4` (Nuitka binaries bundling `curl_cffi` + `playwright`) and `RANGER_BETAA` cookie-export extensions confirmed why V4 must stay careful:
  * IRCTC stores OAuth access tokens in tab-scoped `sessionStorage` and actively invalidates sessions (`HTTP 401`, `HTTP 510`, *"Please Try again"*) when overlapping/duplicate requests hit `/authprovider/webtoken`, `avlFarenquiry`, or `boardingStationEnq`.
  * Akamai Bot Manager (`_abck`, `/_sec/cpr/params`, sensor beacons) is actively enforced on `www.irctc.co.in` ([network_flight_recorder.jsonl](file:///d:/IRCTC_V4/network_flight_recorder.jsonl)).
  * **V4 Rule**: Keep all booking calls inside the authentic CDP-attached Chrome session with strict single-in-flight request guards (`avlEnqInFlight`, `boardingEnqInFlight`, `fareEnqInFlight`), and never block Akamai sensor telemetry.

### Learning 2: Single High-RTT IRCTC Response Can Temporarily Skew Clock Sync
* **Observed (`booking.log` line 30059 & UI screenshot at `15:41:39`)**:
  * During initial page load, `GET /eticketing/protected/mapps1/newandalerts` took **`1217ms`**, which temporarily shifted the 1-second HTTP `Date` midpoint calculation to `-1417ms (IRCTC Server)` until faster calls (`validateUser` `181ms`, `altAvlEnq/TC` `290ms`) restored `-360ms (IRCTC + NTP)`.
* **Planned V4 Fix**: Ignore high-RTT (`rtt > 600ms`) HTTP `Date` samples when faster samples or NTP exist, and require `>= 2` agreeing low-RTT IRCTC samples before overriding NTP.

### Learning 3: IRCTC `<app-header>` Visual Clock vs CRIS Backend `timeStamp`
* **Observed (Dec 5, 2026 screenshot + `booking.log`)**:
  * IRCTC's `<app-header>` DOM ticker (`05-Dec-2026 [15:46:45]`) was observed running **7–8 seconds fast** compared to real time, whereas actual CRIS backend `timeStamp` fields captured in [booking.log](file:///d:/IRCTC_V4/booking.log) (`"Tue Dec 01 10:00:20 IST 2026"`, `"Tue Dec 01 11:01:58 IST 2026"`, `"Thu Nov 26 15:01:49 IST 2026"`) aligned closely with IST/NTP (`~0–1s`).
* **V4 Rule**: **Never** calibrate to the `<app-header>` DOM clock. Triggering Step 3 7–8 seconds early hits CRIS before `10:00:00` and triggers *"Booking not yet started"*.

### Learning 4: Step 5 (`Next`) 43–44s Delay is IRCTC's Client-Side `div.dimmer` Dwell
* **Observed (`booking.log` lines 29950–29966 & 30139–30157)**:
  * Both non-peak runs (`15:36` and `15:41`) completed Step 4 in `1.26s–1.96s` and clicked Continue in `<1s`, then waited **`~40s`** on IRCTC's `div.dimmer` ("Please Wait...") before Angular dispatched `POST /allLapAvlFareEnq/Y` (which took only `700–729ms`).
  * `waitForDimmer()` in [05-next.ts](file:///d:/IRCTC_V4/src/engine/steps/tatkal/05-next.ts#L607-L618) prevented redundant fallback clicks during this dwell, achieving 100% Attempt-1 transition to `/reviewBooking`.

### Learning 5: Peak-Hour Load Shedding & Payment Bottlenecks (`booking.log`)
* **Observed bottlenecks in historical `booking.log` runs**:
  * **Step 3 (`09:22` peak test)**: Repeated `HTTP 511` / availability pending loops across 11 attempts (`~6s` per cycle), plus `HTTP 503` (*"Unable to serve the response, please try after some time."*) on `avlFarenquiry` and `boardingStationEnq`.
  * **Step 8 (`15:42` run)**: `POST /bookingInitPayment/...` returned `HTTP 200` (`298ms`) for `IRCTC e-Wallet`, yet the page stayed on `/nget/payment/bkgPaymentOptions` until the 180s timeout (`Pay & Book did not advance`, [payment-card.html](file:///d:/IRCTC_V4/payment-card.html)).

---

## 🛠️ V4 Upgrade Roadmap (Speed, High-Load Survival & Error-Free Booking)

### Phase 1 — Clock Precision & Zero-Overhead Verification
* [x] Launch-time parallel NTP + `IRCTC + NTP` reconciliation + monotonic `performance.now()` anchor ([clock-sync.ts](file:///d:/IRCTC_V4/src/engine/clock-sync.ts)).
* [x] Dynamic `scheduleStep()` with `T - 1000ms` re-check and `setImmediate` final `<= 35ms` window ([pipeline.ts](file:///d:/IRCTC_V4/src/engine/pipeline.ts)).
* [x] Live IRCTC IST clock & sync status in Dashboard ([dashboard.ts](file:///d:/IRCTC_V4/src/main/dashboard.ts)).
* [ ] **High-RTT Guard**: Filter out `rtt > 600ms` HTTP `Date` samples and require `>= 2` agreeing low-RTT IRCTC samples before overriding NTP.
* [ ] **Configurable `triggerLeadMs`**: Compensate one-way packet transit (`min(60, Math.round(avgRttMs / 2))`) so `Step 3 Book Now` hits CRIS right as `10:00:00.000` / `11:00:00.000` opens.
* [ ] **Pre-Flight JSON `timeStamp` Audit (Step 0/2 only)**: Optionally log `timeStamp` from pre-flight error/JSON responses in `booking.log` without ever reading response bodies during `Steps 3–8`.

### Phase 2 — Pre-Flight Speed (`Steps 0 → 2`)
* [ ] **Pre-Flight Timing Budget**: Currently Step 0 (`~8.6s`) + Step 1 (`~7.2–9.1s`) + Step 2 (`~1.9–4.7s`) = `~18–22s`. Keep `loginAt: -70`, `fillFormAt: -30`, `searchAt: -10` cleanly decoupled so train-list page is mounted before `T - 3s`.
* [ ] **Session Warmup Alignment**: Pause `heartbeatKeeper` cleanly at `T - 15s` and validate session header before `Step 2` so stale sessions never reach `T - 0`.
* [ ] **Stale-Class Guard in Tatkal**: Keep `"All Classes"` on Step 1 search ([01-fill-form.ts](file:///d:/IRCTC_V4/src/engine/steps/tatkal/01-fill-form.ts)) to avoid Akamai `403` on `altAvlEnq`.

### Phase 3 — Beating Peak-Hour High Load (`Steps 3, 5, 6, 7`)
* [ ] **Step 3 (`03-book-now.ts`) `HTTP 511 / 503` Mastery**:
  * Explicitly detect `HTTP 503` (*"Unable to serve the response"*) alongside `HTTP 511` (`avlEnqGot503` / `highLoad`) so the retry loop triggers immediate class `Refresh ↻` with **jittered 650–1100ms backoff** instead of waiting for DOM timeout heuristics.
  * **Saturated Queue Abort/Recover**: If `avlFarenquiry` or `boardingStationEnq` hangs >12s without response, clear the in-flight lock safely and re-trigger without stacking concurrent OAuth calls.
  * **Pre-Open Gate Recovery**: If `Book Now` lands 100ms early (*"Booking not yet started"*), switch immediately to a fast `350ms` retry burst instead of a static `2500ms` sleep.
* [ ] **Step 4 (`04-passengers.ts`) Consistency**:
  * Maintain strict row-scoped injection (`~1.2–1.9s` verified) and keep `div.dimmer` dwell awareness intact so Step 5 never loses `All Passengers` validation.
* [ ] **Step 5 (`05-next.ts`) High-Load & `503 / 50074` Recovery**:
  * Preserve `waitForDimmer()` (zero duplicate clicks during IRCTC's ~40–45s client dwell).
  * Tighten recovery when `div.dimmer` clears after `HTTP 503` / `50074` (`High Load`) or `underProcess`: clear toasts, jittered `900–1500ms` backoff, and fast re-click without losing radio/insurance state.
* [ ] **Step 6 (`06-review.ts`) & Step 7 (`07-captcha.ts`)**:
  * Mirror Step 5's `511 / 503 / 50074` response interceptor on `addonServices` and `bookingInitPayment` in [06-review.ts](file:///d:/IRCTC_V4/src/engine/steps/tatkal/06-review.ts).
  * In [07-captcha.ts](file:///d:/IRCTC_V4/src/engine/steps/tatkal/07-captcha.ts), auto-focus captcha input immediately and surface an instant audio/visual alert in Dashboard if OCR confidence fails so the user can type it in <2s.

### Phase 4 — Step 8 Payment Reliability & Instant Failover (`08-payment.ts`)
* [ ] **Diagnose & Fix `IRCTC e-Wallet` Stall (`bkgPaymentOptions`)**:
  * Inspect [payment-card.html](file:///d:/IRCTC_V4/payment-card.html) from the `15:45:43` run to see why `Pay & Book` returned `200` on `bookingInitPayment` without navigating.
  * Detect e-Wallet inline modals (`MPIN` / `OTP` / `Insufficient Balance` / `ADD AND PAY`) within **3–4 seconds** instead of polling blindly for 180s.
* [ ] **Fast Gateway Auto-Failover**:
  * If primary gateway (`IRCTC_EWALLET` or `IPAY_UPI`) stalls >5s or shows error/zero balance, automatically fail over to **`IRCTC iPay QR`** or **`Paytm UPI QR`**, capture `qr_payment.png`, and fire the Dashboard chime immediately.

### Phase 5 — Verification & Continuous Auto-Learning
* [x] **Workspace Auto-Learning Rule ([GEMINI.md](file:///d:/IRCTC_V4/GEMINI.md))**: Ensures every future chat automatically reads `V4_PLAN.md`, inspects latest `booking.log` runs/snapshots, and updates `V4_PLAN.md`.
* [x] **Post-Run Background Telemetry ([v4-telemetry.ts](file:///d:/IRCTC_V4/src/utils/v4-telemetry.ts))**: Automatically summarizes step timings, `CLOCK_SYNC` offsets, and `511/503/50074/401/510` error counts into `V4_PLAN.md` in `finally` with 0 ms sprint overhead.
* [ ] **Mock High-Load Regression Tests**: Expand `tests/` with simulated `HTTP 511`, `HTTP 503`, `errorIndex: "50074"`, and `HTTP 401` responses for Steps 3, 5, and 6, plus clock-sync high-RTT rejection tests.
* [ ] **Step-by-Step Timing Dashboard**: Highlight step durations + `CLOCK_SYNC` drift in the Dashboard waterfall after each run.

### Phase 6 — Distribution, Auto-Update & Security Hardening
* [x] **Spaceless GitHub Release Artifact (`electron-builder.json`)**: `artifactName: "IRCTC-Tatkal-Fast-Setup-${version}.${ext}"` prevents GitHub Releases from rewriting spaces to dots (404 fix) and keeps `latest.yml` + `.blockmap` aligned.
* [x] **Updater Error Handling (`updater.ts`)**: Catch `res.downloadPromise` rejections cleanly so failed update checks never trigger unhandled rejection logs.
* [ ] **Strip Source Maps & Type Maps from `app.asar`**: Exclude `!dist/**/*.map`, `!dist/**/*.d.ts*`, and `!dist/probe.*` in `electron-builder.json` so original symbol names and type definitions are not exposed in `app.asar`.
* [ ] **Remove Default `licenseKey` for Customer Builds**: Clear `licenseKey: ''` in `src/config/default-config.ts` (currently `'sarat'`) before public/commercial distribution so new users are always prompted for their own key.
* [ ] **HMAC-Verify Offline `.license.cache`**: Sign and verify `licenseKey + hwid + lastVerifiedAt` inside `.license.cache` (and store in Electron `userData` when `cwd` is read-only) so 24h offline grace cannot be trivially edited.
* [ ] **Multi-Device `MaxDevices` Enforcement in GAS (`apps-script/Code.js`)**: Update `handleVerify()` so `BoundHWID` supports up to `MaxDevices` comma-separated HWIDs on one row (or scans duplicate key rows for matching/blank HWID) and deploy via `clasp` (no `.exe` rebuild required).

---

## 📝 Live Learnings Log (Chronological)

| Date | Context | Observation | Action / Rule |
| :--- | :--- | :--- | :--- |
| **2026-12-01** | `booking.log` (10:00 / 11:01 peak) | `HTTP 503` on `boardingStationEnq` & `avlFarenquiry` returned `"timeStamp": "... 10:00:20 IST 2026"` matching IST/NTP; Step 3 hit up to 11 `HTTP 511` retries at `09:22`. | Treat `503` identically to `511` in retry loops; keep `IRCTC + NTP` sync. |
| **2026-12-05** | `TATA-PRO` / `Ocean` / `Ranger` review | Reference apps bundle `curl_cffi` + `playwright` (compiled Nuitka binaries); IRCTC enforces strict tab `sessionStorage` OAuth & Akamai `_abck`. | Keep browser-native CDP flow with single-in-flight guards; never block Akamai beacons. |
| **2026-12-05** | Clock Sync Upgrade (`15:40–15:43`) | Launch NTP (`-373ms`) matched live `IRCTC + NTP` (`-360ms`) within 13 ms; `newandalerts (1217ms)` briefly caused `-1417ms` spike. | Add `rtt <= 600ms` + `>= 2` sample filter in `clock-sync.ts`. |
| **2026-12-05** | IRCTC UI Header Check (`15:46`) | `<app-header>` visual clock showed 7–8s fast vs CRIS backend `timeStamp` / `IRCTC + NTP`. | Never sync to `<app-header>` DOM text; use `IRCTC + NTP`. |
| **2026-12-05** | Non-Peak Full Runs (`15:36`, `15:42`) | Step 5 took `43.4s` & `44.2s` due to IRCTC's client-side `div.dimmer` dwell before `allLapAvlFareEnq/Y` (`700–729ms`); Step 8 (`IRCTC e-Wallet`) stalled on `bkgPaymentOptions`. | Keep `waitForDimmer()`; inspect `payment-card.html` and add 4s e-Wallet modal/failover detection. |
| **2026-12-05** | Packaged Electron `.exe` Diagnosis (`16:28–16:37`) | Installed Electron app failed login (`Username field not found`) because `javascript-obfuscator` `stringArray`/`controlFlowFlattening` moved strings/helpers into outer `_0x` module scope, throwing `ReferenceError` inside Chrome `page.evaluate()`. Also `resetAndRestartBrowser()` cleared `busyLabel` via `cancelAll()` too late. | Keep `stringArray: false` & `controlFlowFlattening: false` in `compile-bytecode.js` for DOM/Playwright files; fix `resetAndRestartBrowser()` lock order. |
| **2026-12-05** | GitHub Auto-Update & Final Security Audit (`17:03–17:25`) | GitHub converts spaces in uploaded `.exe` names to `.` (causing 404 when `latest.yml` had hyphens), and `downloadPromise` needed `.catch()`. Audit of `app.asar` confirmed 21 core `.jsc` bytecode files & zero personal creds, but flagged `.js.map`/`.d.ts.map` in `app.asar`, default `licenseKey: 'sarat'`, and plain JSON `.license.cache`. | Use spaceless `artifactName` (`IRCTC-Tatkal-Fast-Setup-${version}.${ext}`); never hand-edit `latest.yml`. Implement Phase 6 hardening before public/commercial distribution. |
| **2026-12-05** | GAS Sheet Multi-Device Check (`17:38`) | `apps-script/Code.js` breaks on the first matching `LicenseKey` row and ignores `MaxDevices`, checking `boundHwid !== hwid` as a single string—so duplicate `sarat` rows or `MaxDevices = 10` still reject a 2nd PC with `HWID_MISMATCH`. | Until `Code.js` is updated via `clasp`, use unique keys (`sarat1`..`sarat10`). Planned Phase 6 update: support comma-separated HWIDs up to `MaxDevices` in `Code.js`. |

---

## 📊 Automated Post-Run Telemetry (Updated Automatically After Each Run)

<!-- AUTO_TELEMETRY_START -->
| Time (IST) | Mode | Quota / Train | Outcome | Clock Sync | Step Durations | High-Load / Errors |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| 2026-12-05 16:12:24 | run-all | TATKAL 3A · 12628 | ❌ S8 (page.waitForTimeout: Target page, context or browser has bee) | -318ms (IRCTC + NTP) | S0:9.1s · S1:7.2s · S2:2.6s · S3:3.4s · S4:2.1s · S5:43.1s · S6:3.0s · S7:0.0s · S8:ERR(27.3s) | Clean |
| 2026-12-05 15:41:15 | run-all | TATKAL 3A · 12628 | ❌ S8 (Pay & Book did not advance) | -360ms (IRCTC + NTP) | S0:8.6s · S1:9.1s · S2:4.7s · S3:2.7s · S4:1.3s · S5:44.2s · S7:0.0s · S6:3.6s · S8:ERR(183.9s) | Clean |
<!-- AUTO_TELEMETRY_END -->
