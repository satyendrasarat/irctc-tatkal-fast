# IRCTC Automation & Booking Pipeline ⚡

A TypeScript and Playwright-based automation pipeline and visual control dashboard for streamlining booking workflows.

---

## 📌 Project Overview

This project provides an automated, step-based orchestration engine for railway booking flows on IRCTC, designed for fast execution, modular step execution, and live monitoring via a local Web Dashboard Control Center.

### Key Capabilities
- **Modular Pipeline**: Decoupled 8-step booking pipeline (Steps 00 through 07) that can be triggered sequentially or individually for debugging.
- **Visual Control Dashboard**: Real-time web UI running on `http://localhost:3000` with countdown timer, live streaming logs, configuration editor, and 1-click step triggers.
- **Fast DOM Interaction**: Injected DOM prototypes and Angular-compatible event dispatching for rapid form population.
- **Config-Driven Architecture**: Fully customizable journey details, train preferences, and passenger rosters stored in `config.json`.

---

## 🏗️ Project Structure

```text
IRCTC/
├── config.json                     # Runtime configuration (journey, passengers, credentials)
├── package.json                    # Project dependencies and script definitions
├── tsconfig.json                   # TypeScript compiler configuration
├── dist/                           # Compiled JavaScript output
├── src/
│   ├── config/                     # Configuration definitions
│   │   ├── config-schema.ts        # Configuration interfaces and types
│   │   ├── config-loader.ts        # Runtime config.json read / merge / save
│   │   ├── quota.ts                # Quota codes, label match & IRCTC timings
│   │   └── default-config.ts       # Default fallback settings
│   ├── engine/                     # Core automation engine
│   │   ├── pipeline.ts             # Orchestrator & timing scheduler
│   │   ├── chrome-attach.ts        # CDP attach + auto-start of the real Chrome
│   │   ├── session-guard.ts        # Detects/reuses IRCTC's session-error screen
│   │   ├── selectors.ts            # Centralized IRCTC DOM selectors & XPaths
│   │   ├── anti-detect.ts          # DOM utilities, overlay cleanup & form setters
│   │   ├── captcha-solver.ts       # OCR engine integration
│   │   └── steps/                  # Discrete automation step handlers
│   │       ├── 00-login.ts         # Step 0: Authentication & session init
│   │       ├── 01-fill-form.ts     # Step 1: Origin, destination & date form fill
│   │       ├── 02-search.ts        # Step 2: Search submission & train list wait
│   │       ├── 03-book-now.ts      # Step 3: Train & class matching and selection
│   │       ├── 04-passengers.ts    # Step 4: Passenger roster injection
│   │       ├── 05-next.ts          # Step 5: Passenger page → review (BHIM/UPI)
│   │       ├── 06-review.ts        # Step 6: Review page Continue → payment
│   │       ├── 07-captcha.ts       # Step 7: TATKAL review captcha (fill only)
│   │       └── 08-payment.ts       # Step 8: Payment gateway selection (UPI)
│   ├── main/                       # Application entry points
│   │   ├── index.ts                # CLI router (ui, run, schedule, step)
│   │   └── dashboard.ts            # Express + Server-Sent Events control dashboard
│   └── utils/                      # Shared helper utilities
│       ├── crypto.ts               # Local encryption helpers
│       └── logger.ts               # Timestamped Winston logging
└── README.md                       # Project documentation
```

---

## 🚦 Current Implementation Status

| Step | Module | Status | Notes |
| :--- | :--- | :--- | :--- |
| **Dashboard** | `src/main/dashboard.ts` | ✅ Completed | Web UI active at `http://localhost:3000` with live SSE log streaming |
| **Pipeline** | `src/engine/pipeline.ts` | ✅ Completed | Isolated Tatkal (`0 ➔ 1 ➔ 2 ➔ 3 ➔ 4 ➔ 5 ➔ 7 ➔ 6 ➔ 8`) and General flows |
| **Step 0: Login** | `steps/00-login.ts` | ✅ Verified (~8.7s) | Fast-path login via CDP; pre-flight modal check capped at 200ms; session verified in header without reload |
| **Step 1: Fill Form** | `steps/01-fill-form.ts` | ✅ Verified (~7.6s) | Origin, destination, date, class and quota (GENERAL/TATKAL) with post-select verification; leaves All Classes for Tatkal to prevent Akamai 403 |
| **Step 2: Search** | `steps/02-search.ts` | ✅ Verified (1.8s–2.1s) | Submits search query, clears blocking dialogs, awaits train list via `altAvlEnq` (95ms) |
| **Step 3: Book Now** | `steps/03-book-now.ts` | ✅ Verified (2.4s) | Instant seat check on train card, filters out `chrome://` auxiliary tabs, caps popup load state to 800ms, and polls `/psgninput` |
| **Step 4: Passengers** | `steps/04-passengers.ts` | ✅ Verified (3.4s) | Multi-row expansion, native prototype setter injection, row-scoped `Tab` commits without global autocomplete cross-contamination, and strict config-matching post-fill check |
| **Step 5: Review** | `steps/05-next.ts` | ✅ Verified (⚡ 2.84s) | Unblocks travel insurance & loyalty skip, fires single trusted CDP click, adaptive dispatch patience (3.2s–3.6s), 50ms prompt catcher for Waitlist `WL` warnings, and 1800ms surge backoff |
| **Step 6: Review Continue** | `steps/06-review.ts` | ✅ Verified (3.3s–5.1s) | Clicks review page Continue button (`button.train_Search`), clears route changes in 300ms, and dispatches `addonServices` to payment |
| **Step 7: Review Captcha** | `steps/07-captcha.ts` | 🔄 TATKAL only (41ms) | Auto-detects if captcha input is present; completes in 41ms if none required |
| **Step 8: Payment** | `steps/08-payment.ts` | ✅ Verified | Direct selection of **IRCTC e-Wallet (Instant Payment)** or **IRCTC iPay UPI QR** (Bank ID 167); handles dynamic QR render and detects zero balance |

---

## ⚙️ Configuration (`config.json`)

All journey parameters and passenger details are maintained in `config.json`:

```json
{
  "journey": {
    "from": "NDLS",
    "to": "AGC",
    "date": "20/11/2026",
    "classCode": "3A",
    "quota": "GENERAL"
  },
  "train": {
    "number": "12716",
    "name": "",
    "bookFirst": true
  },
  "passengers": [
    {
      "name": "SATYENDRA SARAT",
      "age": 51,
      "gender": "M",
      "berthPref": "LB"
    }
  ],
  "mobile": "9876543210",
  "payment": {
    "mode": "UPI",
    "upiId": "example@upi"
  },
  "login": {
    "username": "your_username",
    "password": "your_password",
    "autoLogin": true,
    "manualLoginTimeoutSec": 180
  }
}
```

### 🎟️ Quota (`journey.quota`)

`config.json` is **re-read from disk before every step**, so changing the quota
does not require a restart. Step 1 selects it on the IRCTC search form:
`GENERAL` → normal search, `TATKAL` / `PREMIUM TATKAL` → Tatkal search.
The dropdown is verified afterwards and a loud error is logged on a mismatch.
Step 2 verifies the quota once more right before submitting the search, so the
request always goes out with the quota from `config.json`. Journey fields on the
dashboard auto-save as soon as they change.

| Quota | Classes | IRCTC opening time |
| :--- | :--- | :--- |
| `GENERAL` | all | 08:00 AM (60 days in advance) |
| `TATKAL` | 3A / 2A / 1A / CC / EC (AC) | 10:00 AM (1 day in advance) |
| `TATKAL` | SL / 2S (Non-AC) | 11:00 AM (1 day in advance) |
| `PREMIUM TATKAL` | same as Tatkal | same as Tatkal timings |

If the `GENERAL` window (08:00) has already passed, **scheduled mode starts a
short warm-up run immediately** instead of waiting for the next day. The
dashboard timer and the scheduler both switch automatically between the
General, AC Tatkal and Non-AC Tatkal timings.

Use `GENERAL` while testing the remaining steps end-to-end; switch to `TATKAL`
only for the real attempt.

### 🧠 Remembered flows (`flows`)

The two quotas have slightly different step sequences, so `config.json` stores a
**separate remembered flow for each**. `PREMIUM TATKAL` reuses the `TATKAL` flow.

| Flow | Step order | Why |
| :--- | :--- | :--- |
| `GENERAL` | `0 → 1 → 2 → 3 → 4 → 5 → 6 → 8` | No captcha is rendered on the review page, so Step 7 is skipped and the Step 6 Continue goes straight to payment. |
| `TATKAL` | `0 → 1 → 2 → 3 → 4 → 5 → 7 → 6 → 8` | The review page **does** render a captcha; Step 7 fills it (OCR) **before** Step 6 clicks Continue. |

```json
"flows": {
  "GENERAL": {
    "steps": ["login","fillForm","search","bookNow","passengers","next","reviewContinue","payment"],
    "offsets": { "reviewContinue": 12, "payment": 16 }
  },
  "TATKAL": {
    "steps": ["login","fillForm","search","bookNow","passengers","next","captcha","reviewContinue","payment"],
    "offsets": { "captcha": 11, "reviewContinue": 14, "payment": 18 }
  }
}
```

`offsets` are seconds relative to the quota's window opening (T) and override
the global `schedule` values. In scheduled mode the order is driven by the flow;
in manual mode run the steps in the order shown above. Both the scheduler and
`runAll` log the chosen flow at startup (`🧠 Remembered … flow — order: …`).

### 🔐 Login (`login`)

Attach mode is the default (`browser.cdpUrl` defaults to
`http://127.0.0.1:9222`), because IRCTC rejects Playwright-launched browsers.
Step 0 attaches to the real Chrome (starting it via `tools/open-chrome.js` when
the debug port is closed), then:

1. checks whether the profile is **already signed in** — if the header shows a
   real account (`Welcome …`, `Hi …`, logout), it only refreshes the session;
2. otherwise fills the login dialog and clicks **SIGN IN** automatically,
   clearing the welcome/language overlay and retrying once if the form does not
   appear;
3. polls the header for up to **30s** for the account element, reloads the search
   page, and polls another 30s — logging
   `✅ Session is active after reload` or
   `❌ IRCTC did not keep the session after the reload`.

IRCTC sometimes rejects the automated sign-in at `/authprovider/webtoken` with
**HTTP 510 "Unable to Process Request"** (server-side bot protection or a
duplicate session). When that happens — or if the session does not survive the
reload — Step 0 falls back to a **prefilled manual sign-in** in the same Chrome
window and waits up to `login.manualLoginTimeoutSec` (default `180`).

Recommended flow:

```bash
npm run chrome          # real Chrome with remote debugging on :9222
npm start -- ui         # dashboard; Step 0 attaches to that window
```

Do not sign in to the same IRCTC account on a phone or another browser while the
automation runs — IRCTC allows one active session and the older one is dropped.

Set `"autoLogin": false` to skip the automatic attempt entirely.
Set `browser.userDataDir` (e.g. `".chrome-profile"`) if you want non-attach
launches to keep the profile between restarts.

### 🛂 Steps 4–5 (passengers → payment mode)

- **Step 4** fills `app-passenger` rows with row isolation:
  - Injects Name, Age, Gender, Nationality, Berth Preference, and Mobile Number using high-speed native prototype setters.
  - Commits each row individually via focused `Tab` dispatch. **Crucial Architectural Rule:** Avoids global queries on `.ui-autocomplete-panel li` to prevent PrimeNG from cross-contaminating or overwriting Row 2 with Row 1's profile.
  - Immediately hides suggestion overlays via `display: none` and `Escape`.
  - Runs a post-injection sanity check (`validationCheck`) comparing all rows against `config.passengers[i].name` and `age`, triggering `fallbackFillPassenger` automatically if any value was reset.
- **Step 5** selects the target Payment Mode (`paymentType="1"` for `IRCTC_EWALLET` / `IPAY_UPI` or `paymentType="2"` for `PAYTM_UPI`) and advances to the review page:
  - Pre-unblocks travel insurance (`No`), loyalty card skip, and optional confirm berths preference.
  - Centers the desktop Continue button in the viewport (preventing 105px sticky header occlusion) and fires a primary trusted CDP click.
  - Employs **adaptive dispatch patience** (3.2s–3.6s on Attempts 1 & 2) so Angular's form validation isn't cut off prematurely, with 50ms affirmative prompt acceptance for Waitlist (`WL`) notices.
  - Maintains an **1,800ms surge backoff** for IRCTC error `50074` / High Load toast demolition. Once HTTP 200 is confirmed on `/allLapAvlFareEnq/Y`, it halts retries immediately and transitions to `/reviewBooking` in **<3 seconds**.

### 🌐 Browser (`browser`)

IRCTC also rejects Playwright's **bundled Chromium**: besides the login 510, even
a manual click on **Book Now** does nothing in that window, while the same
account works in a normal browser. Pick a real browser instead:

```jsonc
"browser": {
  "engine": "chrome",                        // "chrome" (installed Google Chrome) | "firefox" | "chromium"
  "cdpUrl": "http://127.0.0.1:9222",         // attach to a real Chrome (default)
  "userDataDir": ""
}
```

- **Default (attach):** `cdpUrl` is preset to `http://127.0.0.1:9222`. `npm run
  chrome` starts the real Chrome with that debug port; the pipeline attaches to
  the open IRCTC tab and reuses the profile's cookies. If nothing is listening
  when a step starts, the pipeline launches `tools/open-chrome.js` itself and
  attaches once the port is up.
- Set `"cdpUrl": ""` to launch a browser instead:
  `"engine": "chrome"` starts your installed Google Chrome (falls back to bundled
  Chromium if Chrome is missing); `"engine": "firefox"` starts Playwright Firefox.
  These launches are the ones IRCTC rejects most often (login 510 / inert Book
  Now), so prefer attach mode.

### ⚠️ "Sorry!!! Please Try again" screen

IRCTC swaps the page for that screen when its SPA state is invalidated: browser
**refresh / back / forward**, a **double click**, a **second tab**, an idle
session, or **signing in with the same account somewhere else** (IRCTC allows one
active session — a Firefox/phone login kills the browser window's session).

Don't refresh or press Back in the automation window while it works. If the screen
appears anyway, Step 3 detects it, reopens the search page and re-runs Steps 1–2
once; if the session is really gone it says so instead of reporting "train card
not found". Log the account out on other devices (or set `"autoLogin": false` and
sign in only in the pipeline window), then re-run Steps 0–3.

---

## 🚀 Running the Project

### 1. Build TypeScript Source
```bash
npm run build
```

### 2. Launch the Control Dashboard
```bash
npm run start -- ui
```
Open **[http://localhost:3000](http://localhost:3000)** in your browser to access the control panel.

### 3. Step-by-Step Manual Execution (Testing)
Run individual steps directly from the command line:
```bash
npm run start -- step 0    # Execute Step 0 (Login)
npm run start -- step 1    # Execute Step 1 (Search Form Fill)
npm run start -- step 2    # Execute Step 2 (Trigger Search)
npm run start -- step 3    # Execute Step 3 (Book Target Train)
npm run start -- step 4    # Execute Step 4 (Inject Passengers)
npm run start -- step 5    # Execute Step 5 (Proceed to Review)
npm run start -- step 6    # Execute Step 6 (Solve Review Captcha)
npm run start -- step 7    # Execute Step 7 (Select UPI Payment)
```

### 4. Full Pipeline Execution
```bash
npm run start -- run       # Executes all steps sequentially
```

### 5. Logs

Every entry is written to **`D:\IRCTC\booking.log`** by the app itself (console +
file), with payloads and stack traces, plus a header per run:

```
===== run 2026-11-19 11:54:17 | pid 42052 | args "ui" | cwd D:\IRCTC =====
[11:54:31.120] [INFO] [BROWSER] → https://www.irctc.co.in/nget/train-search
[11:54:31.121] [WARN] [BROWSER] HTTP 510 POST https://www.irctc.co.in/authprovider/webtoken
```

Timestamps are **local wall-clock** time (Asia/Kolkata on this machine), so they
match the dashboard and the file's "Date modified".

Also logged: main-frame navigations, uncaught page errors, `console.error`,
failed requests, HTTP 4xx/5xx (xhr/fetch/document), browser dialogs, page crashes,
and for each step its start/end, duration, page URL before and after, and the
failure stack. IRCTC's own `dishaSdk is not defined` and `ResizeObserver` page
errors are filtered out as noise. `booking.log` rotates to `booking.log.1` at 10 MB.

Run `npm run start -- ui` **without** `> booking.log` — the app writes the file
itself, and shell redirection would duplicate/buffer it. Set `LOG_LEVEL=debug`
for extra detail (e.g. `console.warn` output from the page).

> Steps are serialized: clicking Step 2 while Step 1 is still running is refused
> and logged, instead of submitting a half-filled form.

### 6. Step 3 Regression Test (no login needed)
```bash
npm run test:booknow       # Mocked train cards: class/date selection, prompts, navigation
```
If step 3 stalls on the real site it writes `booknow-card.html` with the live train-card markup — attach that file (and the log) when reporting a selector problem.

---

## 🧠 System Architecture & Tactical Learnings

> [!IMPORTANT]
> **Living Document Habit**: Every new domain discovery, IRCTC backend idiosyncrasy, firewall rule, or edge error encountered during testing must be systematically documented in this section to guide future enhancements and avoid regressions.

### 1. 🛡️ Akamai Bot Shield & Search HTTP 403 Prevention
- **The Issue**: Selecting a specific journey class (e.g. `3A`) on the main search form under `TATKAL` quota causes the IRCTC Angular client to dispatch `POST /eticketing/protected/mapps1/altAvlEnq/TC`. During opening peak windows (10:00 AM / 11:00 AM), Akamai's Web Application Firewall (WAF) aggressively flags this endpoint with **HTTP 403 "Access Denied"**, instantly redirecting the user to `/nget/error` (*"Sorry!!! Please Try again!!"*).
- **The Solution (`steps/01-fill-form.ts`)**: Keep the Class dropdown on the search form locked to **"All Classes"** for Tatkal searches. Submitting the search with "All Classes" triggers `POST /eticketing/protected/mapps1/trainBtwnStnsModel` (which IRCTC permits with HTTP 200). The target class (e.g. `3A`, `2A`, `SL`) is then queried directly on the train card during Step 3 via `POST /eticketing/protected/mapps1/avlFarenquiry`.

### 2. 🕵️‍♂️ Sensor Telemetry (`/v4FILE/...`) & Real Chrome CDP
- **Telemetry Beacons**: IRCTC continuously collects user telemetry via `POST /v4FILE/...` (Akamai Bot Manager sensor script). Successful responses return `HTTP 201 Created` or `HTTP 202 Accepted` with small JSON metadata (`mkmIAQLAQ`, `kdrLiE`).
- **CDP Attachment Principle**: Standard automation tools launching isolated headless Chromium instances fail because flags such as `--disable-blink-features=AutomationControlled` trigger high-confidence bot heuristics. Attaching to an already running native Google Chrome instance via Chrome DevTools Protocol (`http://127.0.0.1:9222`) allows Akamai sensor scripts to execute normally with genuine browser fingerprints and cookie pools.

### 3. ⚡ High Load (HTTP 511) Handling & Backoff
- **The Issue**: During high concurrency bursts at Tatkal opening, IRCTC's API gateways return `HTTP 511` with payload `<p>We are experiencing High Load - Please retry</p>` for availability checks. Previous implementations would mistake this for a seat unavailability error and prematurely abort the run.
- **The Solution (`steps/03-book-now.ts`)**: Built-in 4-attempt auto-retry loop with a 1.4-second backoff. When HTTP 511 or high load text is detected, the engine re-clicks the class tab on the train card until genuine seat data returns, seamlessly riding out the initial traffic spike.

### 4. 🚦 Sequential Step Guardrails (`pipeline.ts`)
- **Guardrail Enforcement**: Prevents accidental step skipping, out-of-order execution, and race conditions in both Auto and Manual modes. A step cannot execute unless its immediate prerequisite step is marked `DONE`.
- **UI State**: The Control Dashboard provides a `GUARD ON / GUARD OFF` slider in the Step Automation header. Inaccessible step triggers are visually dimmed and locked (`disabled`).
- **Step 7 (Captcha) Exemption**: Step 7 is explicitly exempt from the strict prerequisite check because in Tatkal flows, captcha solving is tightly coupled with Step 6 (Review). Step 6 (`steps/06-review.ts`) additionally acts as a fallback by auto-solving Step 7 if a visible, empty captcha is detected before clicking Continue.
- **SPA URL Sync (`syncStateWithBrowserUrl`)**: When interacting manually with Chrome, the pipeline inspects the active page URL (`/train-search`, `/passenger-input`, `/review-booking`, `/payment`) to automatically advance prerequisite step states without requiring manual UI clicking.

### 5. 💺 Live Seat Availability Store & W/L Stop Gate
- **Availability Store (`availability-store.ts`)**: Centralized in-memory store tracking the parsed availability status (`AVAILABLE`, `WAITLIST`, `NOT_AVAILABLE`, `REGRET`, `CURR_AVBL`) and count for the target train and class.
- **W/L Preference Halt**: If the user selects **Seat Choice: Only Available (Stop if WL)**, the pipeline halts immediately at Step 3 if available seats drop into `WL`, `NOT AVAILABLE`, or `RLWL`, protecting users from debiting money for non-confirmable tickets.
- **Dashboard Dynamic Binding**: The Dashboard `#avail-train` badge stays synchronized with the configured train number and class code in real time, clearing stale availability data whenever inputs change.

### 6. 🛰️ Network Flight Recorder (Zero-Footprint Monitoring)
- **Architecture (`network-recorder.ts`)**: Passive network listener implemented entirely via Chrome DevTools Protocol (`Network.requestWillBeSent`, `Network.responseReceived`, `Network.loadingFailed`).
- **Undetectability**: Zero JavaScript injection into the DOM, no overriding of `window.fetch` or `XMLHttpRequest`, and no prototype monkey-patching. IRCTC frontend code is completely unaware of the recorder.
- **Export & Diagnostics**: All requests are recorded with timestamp, method, URL, status code, latency (ms), and response snippets to `d:\IRCTC\network_flight_recorder.jsonl`. Accessible on the Dashboard via toggle checkbox, live `🔴 REC` indicator, `📥 Export`, and `🧹 Clear`.

### 7. 💳 Dual Payment Gateway Architecture (`PAYTM_UPI` vs `IPAY_UPI`)
- **Dashboard Selection**: The Web Dashboard offers a dedicated **Payment Path** selector under Passenger Details:
  - **`PAYTM_UPI` (Paytm QR via Multiple Payment Service)**:
    - **Step 5**: Selects Option 2 (`Pay through BHIM/UPI`, Convenience fee ₹20 + GST).
    - **Step 6**: Review page Continue (`button.train_Search`).
    - **Step 8**: Left rail clicks **Multiple Payment Service**, right rail clicks **Paytm**, clicks **Pay & Book**, waits for redirect to `securegw.paytm.in` and extracts QR code.
  - **`IPAY_UPI` (IRCTC iPay Direct QR)**:
    - **Step 5**: Selects Option 1 (`Pay through Credit & Debit Cards / Net Banking / Wallets / EMI / UPI_CC / UPI_CL / Rewards and Others`, Convenience fee ₹30 + GST).
    - **Step 6**: Review page Continue (`button.train_Search`).
    - **Step 8**: Left rail clicks **IRCTC iPay (Credit Card/Debit Card/UPI)** (`//*[@id="pay-type"]/span/div[1]/span`), right rail clicks **IRCTC iPay New** (`//*[@id="bank-type"]/div/table/tr/span/td/div/div[2]/span/span`), clicks **Pay & Book** (`//*[@id="psgn-form"]/div[1]/div[1]/app-payment/div[2]/button[2]`).
    - Browser redirects to `https://pg.irctcpayments.com/pg/api/v2/authRedirect?tranCtx=...`.
    - Auto-clicks QR selector radio `//*[@id="show-qr-div-cccl"]/div/label`, triggers `"Click here to show QR"` modal overlay (invoking `POST /pg/api/generateAndShowQR`), and saves dynamic QR to `qr_payment.png` for real-time dashboard scanning.

### 8. 🎟️ PrimeNG Quota Dropdown Trigger & Multilingual (Hindi/English) Resilience
- **The Issue**: Two distinct failure modes previously caused Tatkal quota selection to be missed on the search form:
  1. *Host Element Click Swallowing*: Clicking the PrimeNG wrapper `<p-dropdown>` does not trigger the dropdown menu because PrimeNG attaches click listeners only to inner elements (`.ui-dropdown-trigger`, `.ui-dropdown-label`, `.ui-dropdown`).
  2. *Hindi Language Switch*: When IRCTC displays its language advisory popup or defaults to Hindi, quota options change to Devanagari (`TATKAL` → `तत्काल`, `GENERAL` → `सामान्य`). Code looking strictly for English strings failed to match the option and fell back to `GENERAL`.
  3. *Silent Mismatch*: Steps 1 & 2 caught the mismatch warning and proceeded to search anyway under the wrong quota.
- **The Solution**:
  - `src/engine/anti-detect.ts`: `pickDropdown` now targets inner triggers directly, dispatches synthetic and trusted mouse events with `{ bubbles: true }`, and supports alias arrays.
  - `src/engine/anti-detect.ts` (`dismissModals`): Automatically detects and clicks the header `"English"` link if the page switches into Hindi.
  - `src/config/quota.ts`: Added bilingual aliases (`TATKAL` + `तत्काल`, `GENERAL` + `सामान्य`, `PREMIUM TATKAL` + `प्रीमियम तत्काल`).
  - `src/engine/steps/tatkal/01-fill-form.ts` & `02-search.ts`: Enforces strict quota verification before submission; if the dropdown does not match the configured quota, execution halts loudly to prevent booking under `GENERAL`.

### 9. 🎯 Train Card Date Box Selection & `disable-book` Activation Gate (`steps/03-book-now.ts`)
- **The Issue**: On the train results card (`app-train-avl-enq`), a naive query selector searching for the journey date (`21 Nov`) by string pattern matches the card's top train journey schedule (`05:20 | HAZRAT NIZAMUDDIN JN | Sat, 21 Nov`) rather than the availability cell below the tab menu. As a result, the train schedule text is clicked, and the actual availability date cell (`.pre-avl` / `td.link`) is never clicked.
- **The `disable-book` Angular Gate**: In IRCTC's Angular implementation, the "Book Now" button (`button.train_Search`) remains in a disabled state (`class="btnDefault disable-book train_Search"`) until the user explicitly clicks the availability date cell (`<div class="pre-avl">...AVAILABLE-0015...</div>`). While `disable-book` is present, clicking the button triggers no navigation.
- **The Solution (`steps/03-book-now.ts` & `pipeline.ts`)**:
  1. `selectDateCell` strictly scopes date box queries to the availability container below `p-tabmenu` (`.pre-avl, [class*="avl-box"], td.link`), explicitly filtering out top journey headers (`.white-back`, `.train-heading`, `.time`).
  2. Uses Playwright's native locator (`row.locator('.pre-avl, td.link').filter({ hasText: /day\s*month/i }).click()`) followed by native DOM mouse event dispatch (`mousedown`, `mouseup`, `click`) directly to `.pre-avl` to trigger Angular's state change, highlighting the cell in orange (`class="pre-avl selected-class"`) and immediately stripping `disable-book` from `button.train_Search`.
  3. `clickBookNowFor` actively checks if `disable-book` is present; if so, it re-clicks the availability date cell until the button is enabled and highlighted in solid orange before firing the click. If `disable-book` cannot be cleared, it halts with an explicit error rather than clicking a dead button.
  4. Strict Guardrail Enforcement: If the page fails to navigate to `/booking/psgninput` within 20s, Step 3 explicitly throws an Error. It never returns silently, ensuring `pipeline.ts` marks the step as `FAILED` (red badge) and halts rather than falsely marking `DONE` and executing Step 4 on the train list.
  5. URL Sync Accuracy: In `syncStateWithBrowserUrl` and `startLiveTracker`, arriving at `/booking/psgninput` marks up to Step 3 (`Book Target Train`) as completed, leaving Step 4 (`Inject Passenger Info`) ready for execution.

### 10. 📝 Step 5 Passenger Submission & Continue Button Resolution (`steps/05-next.ts`)
- **The CSS ID Syntax Pitfall**: When selecting `paymentType=1`, using `page.locator('p-radiobutton#1')` triggers `SyntaxError: Failed to execute 'querySelectorAll' on 'Document': 'p-radiobutton#1' is not a valid selector`. In the W3C CSS specification, an ID selector starting with an unescaped digit is illegal syntax. The fix is to use attribute selectors `p-radiobutton[id="1"]` and `input[name="paymentType"][value="1"]`.
- **Button Differentiation on `/booking/psgninput`**:
  - `button[1]` (`button.btnDefault`): "Back" button.
  - `button[2]` (`button.train_Search.btnDefault`): "Continue" button located at `//*[@id="psgn-form"]/form/div/div[1]/div[16]/div/button[2]`.
  - `.mob-bot-btn.search_btn`: Hidden mobile duplicate button (invisible in desktop layout; clicking it does nothing).
- **The Solution**: `visibleContinue()` strictly targets `//*[@id="psgn-form"]/form/div/div[1]/div[16]/div/button[2]` and `#psgn-form button.train_Search.btnDefault`, verifies visibility, dispatches a single click, and awaits the review page with a 90-second timeout.

### 11. 🔬 End-to-End IRCTC iPay Verified Network Lifecycle (Flight Recorder Analysis)
Based on live flight recorder traces (`network_flight_recorder.jsonl`), the complete API lifecycle from login to dynamic UPI QR presentation operates as follows:
1. **Authentication (`00-login.ts`)**:
   - `POST https://www.irctc.co.in/authprovider/webtoken` (Status: 200, Latency: ~834ms) → JWT authentication token issued.
   - `GET /eticketing/protected/mapps1/validateUser?source=3` (Status: 200, Latency: ~750ms) → Validates active session and user card flags.
2. **Train Search (`02-search.ts`)**:
   - `POST /eticketing/protected/mapps1/altAvlEnq/TC` (Status: 200, Latency: ~273ms) → Dispatches station pair query with "All Classes" to avoid Akamai WAF blocks.
3. **Availability & Fare Enquiry (`03-book-now.ts`)**:
   - `POST /eticketing/protected/mapps1/avlFarenquiry/12642/20261121/NZM/AGC/3A/TQ/N` (Status: 200, Latency: ~253ms) → Queries Tatkal (`TQ`) availability for class `3A`. Returns confirmed seats (`AVAILABLE-0012`), `baseFare: 729`, `tatkalFare: 300`.
   - `POST /eticketing/protected/mapps1/boardingStationEnq` (Status: 200, Latency: ~453ms) → Validates boarding station (`HAZRAT NIZAMUDDIN JN - NZM`).
4. **Passenger Injection (`04-passengers.ts`)**:
   - `GET /eticketing/protected/mapps1/masterpsgnlistenquiry` (Status: 200, Latency: ~1422ms) → Syncs Master Passenger List with account profile.
5. **Review Page & Addon Gate (`05-next.ts`)**:
   - `POST /eticketing/protected/mapps1/allLapAvlFareEnq/Y` (Status: 200, Latency: ~604ms) → Re-verifies seat availability prior to review summary.
   - `POST /eticketing/protected/mapps1/addonServices` (Status: 200, Latency: ~110ms) → Returns addon fare breakdown. **Key Discovery**: Backend returns `"qrCodeIpayEnableFlag": "1"` and `"totalCollectibleAmount": "1205.85"`, signaling that IRCTC iPay dynamic QR is active and supported.
6. **Payment Initialization & Redirection (`06-review.ts` & `08-payment.ts`)**:
   - `POST /eticketing/protected/mapps1/bookingInitPayment/{token}?insurenceApplicable=` (Status: 200, Latency: ~629ms) → Creates the reservation payment order. Returns internal bank identifier `"bankId": "167"` (IRCTC iPay New) with `"txnStatus": "12"`.
   - `POST https://www.wps.irctc.co.in/eticketing/PaymentRedirect` (Status: 200, Latency: ~215ms) → Document redirect to payment broker.
   - `POST https://pg.irctcpayments.com/pg/api/irctc/sale` (Status: 302, Latency: ~226ms) → Handshake with iPay Gateway.
   - `GET https://pg.irctcpayments.com/pg/api/v2/authRedirect?tranCtx=...` (Status: 200, Latency: ~100ms) → Renders the secure payment page.
7. **Dynamic UPI QR Code Generation**:
   - `POST https://pg.irctcpayments.com/pg/api/generateAndShowQR` (Status: 200, Latency: ~496ms) → Dispatched upon clicking the QR option, immediately rendering the high-resolution UPI QR code in the browser.
   - `POST https://pg.irctcpayments.com/pg/api/command?reqFormat=JSON` (Status: 200, Latency: ~60ms) → Polling webhook listening for bank debit and UPI settlement.

---

## 🎯 Planned Roadmap

1. **Step Calibration & Stability**:
   - Complete verification of train selection across different class codes and quotas.
   - Refine passenger roster injection to seamlessly handle multiple passengers.
2. **Error Recovery**:
   - Implement automatic retry mechanisms for intermittent network slowdowns or session reloads.
3. **Telemetry & Monitoring**:
   - Enhance the web dashboard with per-step execution latency metrics and timing breakdowns.
4. **iPay → UPI Automation Integration**:
   - ✅ **Completed**: Full integration across Step 5 (`paymentType="1"`), Step 8 (IRCTC iPay category & New provider, Bank ID 167), and `pg.irctcpayments.com` dynamic QR generation with Web Dashboard live display.
