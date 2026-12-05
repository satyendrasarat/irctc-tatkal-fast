# 🚀 IRCTC Tatkal Fast — Version 3.0 Architectural Blueprint
## Commercial Distribution, Licensing & Dynamic Remote Auto-Update
⚡ Quick Commands
Run Desktop App (Dev): npm run desktop
Compile to V8 Bytecode: npm run desktop:build
Package Windows Installer: npm run desktop:dist
Push Backend via Clasp: npm run clasp:push

---

## 🎯 Executive Vision
Version 2.0 transformed the engine into a millisecond-precision, sub-second Tatkal booking automation system with multi-passenger injection, atomic clock synchronization, and high-load congestion recovery.

**Version 3.0 Goal**: Transition the project from a developer-run local script into a **commercial-grade, tamper-proof, standalone desktop application** with:
1. **Zero-Cost Serverless License Management** via Google Sheets & Google Apps Script.
2. **Hardware Fingerprint Binding (HWID)** with encrypted offline grace periods.
3. **Dynamic Remote Flow Hot-Patching** (instant selector updates without requiring app re-downloads).
4. **V8 Bytecode Obfuscation (Bytenode)** to protect proprietary automation algorithms.
5. **Two-Tier Auto-Update Engine** for seamless binary upgrades.

```mermaid
flowchart TD
    subgraph Client["🖥️ V3 Client (Electron / Tauri Standalone App)"]
        UI["Modern Control Dashboard"]
        BytecodeEngine["V8 Bytecode (.jsc via Bytenode)<br>Encrypted Engine Core"]
        HWIDGen["HWID Generator (Motherboard + CPU + Disk UUID)"]
        RuleCache["Local Encrypted Rules Cache"]
    end

    subgraph ServerlessBackend["☁️ Free Serverless Backend (Google Ecosystem)"]
        GAS["Google Apps Script Web App (doGet / doPost API)"]
        SheetDB[("Google Sheets License DB<br>(Key, HWID, Expiry, Status)")]
        FlowSheet[("Dynamic Flow & Selector Manifest<br>(Remote XPaths, Delays, Error Codes)")]
        DriveStore["Google Drive / GitHub Releases<br>(Binary Updates)"]
    end

    HWIDGen -->|"HMAC-Signed Validation Payload"| GAS
    GAS <--> SheetDB
    GAS <--> FlowSheet
    GAS -->|"Encrypted Response (Status + Latest Selectors)"| RuleCache
    RuleCache --> BytecodeEngine
    DriveStore -.->|"Background Binary Update"| UI
```

---

## 🔐 Pillar 1: Serverless License Control (Google Sheets + Apps Script)

### 1.1 Architecture
Instead of provisioning costly cloud servers (AWS/DigitalOcean) with recurring overhead, V3 utilizes a **Google Apps Script (GAS) Web App** backed by a **Google Spreadsheet**.
* **Zero Cost**: Completely free within Google Apps Script's daily quotas (~20,000 requests/day).
* **Instant Admin Control**: The admin can activate, suspend, extend, or revoke licenses directly from the Google Sheets mobile app or browser.

### 1.2 Database Schema (Google Sheets)

| Column | Name | Description | Example |
| :--- | :--- | :--- | :--- |
| **A** | `LicenseKey` | Unique 16-character alphanumeric key | `TATKAL-PRO-89F2-43A1` |
| **B** | `BoundHWID` | Hardware UUID of authorized PC (empty until first activation) | `BFEBFBFF000906EA-4C4C4544` |
| **C** | `ExpiryDate` | Expiration date/time (ISO 8601) | `2026-12-31T23:59:59Z` |
| **D** | `PlanType` | Entitlement tier (`SOLO`, `PRO_FAMILY`, `COMMERCIAL`) | `PRO_FAMILY` |
| **E** | `MaxDevices` | Maximum concurrent bound machines | `1` |
| **F** | `Status` | Operational status (`ACTIVE`, `SUSPENDED`, `REVOKED`) | `ACTIVE` |
| **G** | `LastCheckIn` | Timestamp of last heartbeat validation | `2026-11-21T09:58:12Z` |
| **H** | `Remarks` | Customer name, phone, or Telegram handle | `Satyendra / 7011847629` |

### 1.3 Machine Hardware Fingerprinting (HWID)
To prevent unauthorized sharing of license keys:
* Compute a cryptographic hash of immutable hardware identifiers:
  $$\text{HWID} = \text{SHA-256}(\text{Motherboard UUID} + \text{CPU Processor ID} + \text{Primary Disk Serial})$$
* **First Launch**: App transmits `LicenseKey` + `HWID`. GAS script checks if `BoundHWID` is blank; if blank, it automatically binds the current machine's HWID.
* **Subsequent Launches**: GAS compares the inbound HWID with `BoundHWID`. If they mismatch, access is blocked with a `"License already activated on another machine"` error.
* **Device Reset**: Admin can clear the `BoundHWID` column in the Google Sheet at any time to permit a customer machine transfer.

### 1.4 Anti-Tamper Cryptographic Signatures
* To prevent users from intercepting API calls via Fiddler/Burp Suite and replaying a fake `{"status":"ACTIVE"}` JSON response:
  * Google Apps Script signs the response using **HMAC-SHA256** with a secret key baked into the compiled bytecode.
  * The client verifies the HMAC signature before accepting the validation.
* **Offline Grace Period**:
  * Validation runs **only on app startup**, never during the critical 09:59–10:05 AM booking window.
  * If the network is down or Google is temporarily unreachable on startup, an encrypted local cache permits a **24-hour offline grace period** if previously verified.

---

## ⚡ Pillar 2: Dynamic Flow Hot-Patching (Zero-Reinstall Updates)

### 2.1 The Problem in Traditional Distribution
IRCTC frequently alters DOM class names, button IDs, or modal texts during peak updates (e.g., changing `#psgn-form button` classes or adding new vigilance prompts). If selectors are hardcoded into an executable:
* Every minor IRCTC UI change breaks all distributed client apps.
* Clients must wait for a developer rebuild, manual binary distribution, and reinstallation—causing missed Tatkal bookings.

### 2.2 V3 Remote Flow Manifest Engine
V3 decouples **automation mechanics** from **DOM selectors**:
* All critical selectors, XPaths, retry thresholds, and API endpoint patterns are stored in a secondary sheet tab (`FlowRules`) in Google Sheets or a GitHub raw Gist.
* During the startup license check, the client receives the latest `flow_manifest.json`:

```json
{
  "manifestVersion": "3.1.4",
  "minAppVersion": "3.0.0",
  "selectors": {
    "passengerPage": {
      "paymentModeRadio": {
        "ipay": "input[name='paymentType'][value='1']",
        "paytm": "input[name='paymentType'][value='2']",
        "container": "#ui-panel-16-content"
      },
      "continueBtn": [
        "//*[@id='psgn-form']//button[contains(@class,'train_Search') and contains(text(),'Continue')]",
        "#psgn-form button.train_Search.btnDefault"
      ],
      "highLoadToasts": ["p-toast", ".ui-toast-detail", ".error-msg"]
    },
    "reviewPage": {
      "continueBtn": "button.train_Search.btnDefault:has-text('Continue')",
      "captchaInput": "#captcha"
    }
  },
  "retryPolicies": {
    "step3Availability": { "maxRetries": 4, "backoffMs": 1400 },
    "step5Proceed": { "maxRetries": 6, "backoffMs": 1400 }
  }
}
```

* **Instant Fixes**: If CRIS modifies their HTML at 09:45 AM, the developer updates the rule in the Google Sheet in 10 seconds. When customers open their app at 09:55 AM, the fix is instantly applied without any binary update.

---

## 🛡️ Pillar 3: Code Protection & Application Packaging

### 3.1 Standalone Desktop Packaging (Electron or Tauri)
* **Target OS**: Windows 10 & 11 (64-bit).
* **Native Chrome Attachment**: The packaged app does **not** bundle a bulky 150MB Chromium binary. It leverages our proven `--remote-debugging-port=9222` attachment to the user's authentic installed Google Chrome.
* **Benefits**: Zero browser fingerprint mismatch; Akamai recognizes the browser as 100% human.

### 3.2 V8 Bytecode Compilation (Bytenode)
To prevent decompilation and source-code theft:
* Standard JavaScript/TypeScript can be extracted in seconds using tools like `asar extract`.
* In V3, all core automation algorithms (`src/engine/**`, licensing routines, and scheduling waterfalls) are compiled ahead-of-time directly into **V8 Bytecode (`.jsc`)** using `bytenode`.
* Bytecode files contain low-level V8 virtual machine opcodes rather than readable text, making reverse engineering extremely difficult and preserving intellectual property.

---

## 🔄 Pillar 4: Two-Tier Auto-Update System

```
                      ┌──────────────────────────────────────────────┐
                      │                 APP LAUNCH                   │
                      └──────────────────────┬───────────────────────┘
                                             │
                         Query Google Apps Script Web App
                                             │
             ┌───────────────────────────────┴──────────────────────────────┐
             ▼                                                              ▼
    [Tier 1: Flow Patch]                                           [Tier 2: Binary Update]
Check `manifestVersion` vs Local                              Check `latestBinaryVersion`
             │                                                              │
   Newer Rules Found?                                             New App Version Available?
   ├── Yes ──> Download & save `flow_manifest.json`               ├── Yes ──> Show non-blocking update
   └── No  ──> Use local cached rules                             │           banner (download in background)
                                                                  └── No  ──> Continue straight to Dashboard
```

1. **Tier 1 (Instant Hot-Patch)**:
   - Fetches selector definitions, network regexes, and retry configs.
   - Takes $< 400\text{ms}$ on startup.
   - Completely silent; zero customer interruption.
2. **Tier 2 (Binary Application Update)**:
   - For major architectural upgrades (new UI features, core engine enhancements).
   - Downloads signed installer in the background via GitHub Releases or Google Drive CDN.
   - Prompts user to restart when convenient (never interrupts a scheduled booking session).

---

## ⚖️ Pillar 5: Anti-Bot Safety Guardrails & Zero-Risk Policy

> [!CAUTION]
> **Mandatory Safety Rule — Empirical Verification First**:
> Any network filtering, telemetry modification, or traffic optimization will **ONLY be implemented after extensive peak-time live testing and telemetry recording**. No traffic modification will ever be deployed in production until 100% verified that it carries zero risk of getting caught or triggering an account/IP ban.

### 5.1 Hard Rules for Anti-Bot Immunity
Based on empirical CRIS telemetry and Akamai Bot Manager research:
1. **Never Block Akamai Sensor Telemetry**:
   - Do **NOT** block background calls to `/m6czxZag/.../srFFQ` or sensor beacons. Blocking them corrupts the `_abck` cookie token (marks it as invalid `~-1~`), resulting in instant HTTP 403 Forbidden on CRIS APIs.
2. **Preserve Native User Chrome Context**:
   - Continue attaching directly to user Chrome via CDP. Do not run stealth/puppeteer-extra hacks that alter `navigator.webdriver` via injected scripts, as modern Akamai heuristics detect prototype tampering.
3. **Decouple Licensing from Booking Sockets**:
   - License checks and remote manifest updates run strictly on app launch and conclude prior to 09:50 AM.
   - Zero outbound non-IRCTC traffic occurs during the active booking sprint (09:59:50 to 10:02:00).
4. **Gradual Testing Protocol for Traffic Optimization**:
   - Any optional filtering of non-critical analytics (e.g. Google Analytics) must first be tested across multiple non-peak and peak recording sessions to ensure Akamai trust scores remain unaffected before considering inclusion.

---

## 📅 V3 Execution Checklist & Implementation Status

- [x] **Phase 1: HWID Machine Fingerprinting** (`src/licensing/hwid.ts`)
  - Generates immutable SHA-256 fingerprint: Motherboard UUID + CPU Processor ID + Disk Serial.
  - Verified on Windows host: `3B1121EC-14EAC0E8-0E9ECF1C-C8490DC9`.
- [x] **Phase 2: Clasp Serverless Backend & Google Sheets Licensing** (`apps-script/Code.js`)
  - Clasp integration (`scriptId: 17qKYSB0hyEhjpDc4Aphup6hqasa6Cd0pz-Xe6wSLfX0xNHeXxkzOXwWg`).
  - Active Web App deployment with HMAC-SHA256 response signing.
  - Live verified: `TATKAL-PRO-DEMO-2026` [COMMERCIAL tier] auto-bound to machine.
  - 24-hour encrypted offline grace period.
- [x] **Phase 3: Dynamic Remote Flow Hot-Patching** (`src/engine/flow-manifest.ts`)
  - Decoupled automation mechanics from DOM selectors.
  - Instant remote CSS/XPath/timing updates from Google Cloud manifest `v3.1.0`.
- [x] **Phase 4: Electron Desktop Shell** (`src/desktop/main.ts`, `src/desktop/preload.ts`)
  - Single-instance lock, dark mode UI window (1360x860), auto-starting embedded Express/SSE dashboard.
  - Startup security checks: blocks unauthorized runs before opening browser or booking window.
- [x] **Phase 5: V8 Bytecode Obfuscation (Bytenode)** (`scripts/compile-bytecode.js`)
  - 49 modules compiled ahead-of-time into binary V8 `.jsc` bytecode.
  - Original source files converted to 3-line loader stubs: proprietary automation logic fully protected against `.asar` unpacking.
- [x] **Phase 6: Final Windows Installer (.exe)** (`electron-builder.json`)
  - Standalone portable application: `release/win-unpacked/IRCTC Tatkal Fast V3.exe`.
  - Windows NSIS Setup installer: `release/IRCTC Tatkal Fast V3 Setup 1.0.0.exe` (134.6 MB).
  - Desktop & Start Menu shortcuts, uninstaller support, and auto-update blockmap.

---

## 🧠 Pillar 6: Production Engineering & Peak-Hour Tatkal Learnings (Battle-Tested 2026)

During empirical live end-to-end stress tests and peak-hour Tatkal simulations, several critical browser automation, Angular reactive lifecycle, and CRIS anti-automation behaviors were discovered and solved.

### 6.1 Step 0 (Login & Session Guard) Latency Optimization
* **Discovery**: Using `dismissModals(page, 3000)` during session checks injected an artificial 21-second delay into Step 0.
* **Solution**: Capped modal verification to `200ms`. If the page is already on `train-search`, the engine verifies the session directly from the header without performing a full page reload, dropping Step 0 latency from **21.1s down to ~8.7s**.

### 6.2 Step 3 (Book Now) Popup & Tab Deadlock Defense
* **Discovery**: Playwright's `waitForLoadState('domcontentloaded')` can hang indefinitely (30s timeout) when internal Chrome auxiliary tabs (`chrome://*`, `devtools://*`) exist.
* **Solution**:
  1. Filter out internal `chrome://` and `devtools://` pages.
  2. Cap popup load state waits to `{ timeout: 800 }`.
  3. Implement active 100ms `window.location.href` polling for `/psgninput`.
* **Result**: Step 3 latency dropped from **39.3s down to 2.40s**.

### 6.3 Step 4 (Passenger Injection) Dropdown Cross-Contamination Bug & Fix
* **The PrimeNG Single-Panel Hazard**: In IRCTC's Angular PrimeNG architecture, there is only **one global `.ui-autocomplete-panel`** in the DOM. It automatically attaches to whichever input was last focused by the browser.
* **The Failure Mode**: When `"Add Passenger"` dynamically mounts Row 2, Chrome automatically shifts focus to Row 2's name input. If automation subsequently executes a global click on `.ui-autocomplete-panel li` matching Passenger 1 (`SATYENDRA SARAT`), PrimeNG injects Passenger 1's profile and master age (`51`) directly into **Row 2**, completely overwriting Passenger 2 (`POOJA SARAT`).
* **The Architectural Rule**:
  1. **Strict Row Scoping**: Never perform global queries or clicks on `.ui-autocomplete-panel li`.
  2. **CDP Commit**: Commit each row's name directly using focused, row-scoped `Tab` events (`nameInp.focus()` + `nameInp.press('Tab')`).
  3. **Instant Overlay Suppression**: Immediately suppress all `.ui-autocomplete-panel` and `.p-autocomplete-panel` elements via `display: none` and `Escape`.
  4. **Strict Post-Fill Sanity Safeguard**: The `validationCheck` routine compares every row's value against `config.passengers[i].name` and `age`. If any row mismatches, `fallbackFillPassenger` immediately re-fills the exact row using Playwright native `fill` and `selectOption`.
* **Result**: 100% accurate multi-passenger injection in **3.44s** with zero cross-contamination.

### 6.4 Step 5 (Next / Form Submit) Peak-Hour Congestion Calibration
* **The Self-Interrupting 1.8s Loop Hazard**: Under peak Tatkal load (10:00:00 or 11:00:00 AM), Angular's form validation, option binding, and crypto payload preparation take **2.0s to 3.2s** before dispatching `POST /allLapAvlFareEnq/Y`. Setting a static 1.8s timeout caused the engine to prematurely assume the submission failed, abort the in-flight request, and re-click—resulting in 8 consecutive aborted attempts (41.7s total).
* **The Event Collision Hazard**: Firing DOM `mousedown`, `mouseup`, `click`, `form.requestSubmit()`, and Playwright CDP click all within 50ms causes Angular's `Zone.js` to drop events or flag duplicate submissions.
* **The High-Performance Solution**:
  1. **Primary Trusted CDP Click**: Fire a single Playwright CDP click directly at the viewport-centered Continue button. Reserve direct DOM `requestSubmit()` strictly as a fallback.
  2. **Adaptive Dispatch Patience**: 
     - **Attempt 1 & 2**: Wait **3.2s – 3.6s** to allow Angular and IRCTC servers breathing room to dispatch the request naturally.
     - **Attempts 3+**: Rapid **2.2s** cadence.
  3. **50ms Affirmative Prompt Catcher**: Poll `acceptConfirmPrompt` every 50ms with explicit matching for `"Yes"`, `"YES"`, and `.ui-confirmdialog-acceptbutton` (critical for instantly clearing Waitlist `WL` ticket warnings).
  4. **High-Load Cadence**: 1,800ms backoff on IRCTC error `50074` / High Load toast demolition. 4.5s backoff on `"Request under process"` backend locks.
  5. **HTTP 200 Fast-Path**: When IRCTC returns HTTP 200 on `/allLapAvlFareEnq/Y`, immediately halt retries and await URL route change to `/reviewBooking`.
* **Result**: Step 5 latency dropped from **41.7s (Attempt 9)** down to **⚡ 2.84s on Attempt 1**!

### 6.5 Step 8 (Payment Gateway) IRCTC e-Wallet & iPay Dynamic QR Failover
* **Instant Selection**: Immediate click on `IRCTC e-Wallet (Instant Payment)` category and `Pay & Book`, dispatching `bookingInitPayment` in <470ms.
* **Zero-Balance Recovery**: If e-Wallet balance is `₹0.00`, engine detects `ADD AND PAY` or automatically fails over to `IRCTC iPay UPI QR` without session loss.

