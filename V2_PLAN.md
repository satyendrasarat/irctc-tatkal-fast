# ⚡ IRCTC Tatkal Fast — Version 2.0 Architectural Blueprint & Roadmap

## 🎯 Executive Summary
Version 1.0 successfully stabilized the full 8-step booking pipeline, eliminated bot-detection roadblocks via native Chrome CDP attachment, achieved a 100% green run through to payment gateway QR generation, and added dual payment routing (**Paytm UPI** and **IRCTC iPay**).

**Version 2.0 Goal**: Transform the stable sequential pipeline into a **sub-second, high-concurrency Tatkal booking engine** engineered specifically for the extreme traffic bursts at **10:00 AM (AC)** and **11:00 AM (Non-AC)**.

---

## 🏛️ Core Architectural Pillars for Version 2.0

```mermaid
flowchart TD
    subgraph V2_Core["⚡ Version 2.0 Performance Engine"]
        A["⏰ IRCTC Server Time Sync<br>(Zero Clock Drift)"] --> B["⚡ Pre-Flight Session Warmup<br>(Heartbeat & Telemetry Kept Fresh)"]
        B --> C["🚀 Instant DOM Fast-Path<br>(Direct Angular Setters <400ms)"]
        C --> D["👥 Dynamic Multi-Passenger Roster<br>(1 to 4 Passengers Auto-Injected)"]
        D --> E["🛡️ Smart Congestion Healing<br>(HTTP 511 Backoff & WAF Guard)"]
        E --> F["💳 Intelligent Dual-Gateway Failover<br>(IRCTC iPay ↔ Paytm QR Auto-Switch)"]
    end
    subgraph UI_V2["🖥️ Control Center 2.0"]
        G["📊 Live Latency Waterfall"]
        H["📋 Roster Presets (Family / Solo)"]
        I["🔊 Sound Alerts (QR Ready / Action Needed)"]
    end
    V2_Core <--> UI_V2
```

---

## 📋 Detailed Feature Specifications

### 1. ⚡ Instant In-Page DOM Fast-Paths (Target: Step 4 under 400ms)
* **The Problem in V1**: Simulating keystrokes and waiting for UI debounce across multiple fields takes 4–10 seconds.
* **V2 Architecture**:
  * Bypass slow character-by-character typing by directly binding into Angular's `NgModel` / `FormControl` instances in the browser context via `page.evaluate()`.
  * Trigger native DOM `input`, `change`, and `blur` events simultaneously with `{ bubbles: true }`.
  * Instantly inject Name, Age, Gender, Berth Preference, and Mobile Number in a single transaction.

### 2. 👥 Multi-Passenger Roster & Dynamic Row Expansion
* **The Problem in V1**: Currently tuned for 1 primary passenger.
* **V2 Architecture**:
  * Expand `config.json` schema to seamlessly accept up to 4 passengers (`passengers: PassengerConfig[]`).
  * Step 4 will detect the number of passenger rows present:
    * If `passengers.length > 1`, click `"Add Passenger"` (`span.pull-left:has-text("+ Add Passenger")`) to mount new rows dynamically.
    * Inject each passenger row in parallel.
    * Verify all rows before enabling Continue.

### 3. ⏰ IRCTC Server Clock Synchronization & Millisecond Triggering
* **The Problem in V1**: Local PC clock may drift by 1–3 seconds from IRCTC's atomic time, risking either an early click (redirect to error) or late click (Tatkal quota exhausted).
* **V2 Architecture**:
  * In the minutes leading up to 10:00:00 / 11:00:00 AM, passively parse the server timestamp from IRCTC response headers (`Date` header) and API payloads (`timeStamp` field in `/eticketing/protected/...`).
  * Calculate the precise local clock offset:
    $$\Delta t = t_{\text{IRCTC}} - t_{\text{Local}}$$
  * Compensate for network round-trip latency ($\frac{\text{RTT}}{2}$) so that Step 2 (Trigger Search) fires at **exactly 09:59:59.850** server-time, landing on the train list the exact millisecond booking opens.

### 4. 💓 Pre-Flight Session Warmup & Heartbeat Keeper
* **The Problem in V1**: Logging in 15 minutes before opening risks session timeouts or Akamai sensor cookie stale states.
* **V2 Architecture**:
  * Background session heartbeat dispatches lightweight authenticated queries (e.g. `GET /eticketing/protected/mapps1/fetchJourneyDetails` every 90 seconds) to keep the JWT active without triggering rate limits.
  * Ensures Akamai's `_abck` sensor cookie remains in a trusted, active state leading up to opening time.

### 5. 🛡️ Intelligent Congestion Recovery & HTTP 511 Auto-Healing
* **The Problem in V1**: During peak bursts, IRCTC returns HTTP 511 (*"We are experiencing High Load"*).
* **V2 Architecture**:
  * Implement micro-jitter backoff: if availability check returns high load or empty cards, retry in exponential increments (e.g., 800ms, 1200ms, 1600ms) up to 5 attempts without tearing down the session.
  * Handle unexpected alert dialogs (such as the recent CVC Vigilance Video modal or temporary advisories) via proactive MutationObservers in Chrome.

### 6. 💳 Dual Payment Auto-Failover (IRCTC iPay ↔ Paytm QR)
* **The Problem in V1**: If a chosen payment gateway experiences an unexpected gateway timeout (504) or bank refusal, manual intervention is needed.
* **V2 Architecture**:
  * **Primary Gateway**: Direct **IRCTC iPay (Bank ID 167)** for fast zero-redirect dynamic QR code.
  * **Auto-Failover**: If `generateAndShowQR` fails or exceeds 4 seconds, the engine automatically falls back to **Multiple Payment Service (Paytm QR)**, ensuring you never miss a seat due to gateway downtime.
  * Audio tone alert: When the QR code is generated, the Web Dashboard plays an audible notification tone so you can scan with your phone immediately without watching the screen.

### 7. 🖥️ Control Dashboard 2.0 Enhancements
* **Execution Waterfall Chart**: Real-time Gantt/waterfall display showing millisecond latency for each step (DOM time vs IRCTC Network time).
* **Passenger Preset Switcher**: Dropdown in Dashboard to switch between pre-configured rosters (e.g., "Self Solo", "Family 3 Pax", "Parents") with one click.
* **Live Server Sync Indicator**: Visual indicator showing current clock offset ($\pm \text{ms}$) relative to IRCTC servers.

---

## 📈 Peak-Time Load Shedding & High-Load Mitigation Playbook (CRIS Telemetry)

### 🔬 Telemetry from Live Tatkal Runs (10:00 AM AC & 11:00 AM Non-AC)
1. **Load Shedding Mechanism**: CRIS load balancers perform shedding at three specific bottleneck endpoints:
   - `POST /eticketing/protected/mapps1/avlFarenquiry/...` (Step 3 Train Availability) $\to$ Returns HTTP 511.
   - `POST /eticketing/protected/mapps1/allLapAvlFareEnq/Y` (Step 5 Passenger Submission) $\to$ Returns HTTP 200 with `{"errorMessage":"We are experiencing High Load – Please retry.","errorIndex":"50074"}` (observed latency: 36.1s).
   - `POST /eticketing/protected/mapps1/bookingInitPayment/...` (Step 6 Review Continue to Payment Gateway).
2. **Current Step 5 Hardening**:
   - Active response interceptor on `allLapAvlFareEnq` (detects `errorIndex: 50074`, HTTP 511, or "High Load").
   - DOM toast inspector (`p-toast`, `.ui-toast-detail`).
   - Jittered 1.4s backoff retry loop (up to 6 attempts) that automatically re-clicks Continue until `/booking/reviewBooking` is reached.

### 🛡️ Future Optimizations for Peak-Time Testing
1. **Early Network Abort Window**:
   - In peak rush, if `allLapAvlFareEnq` or `avlFarenquiry` hangs for $> 12\text{s} - 15\text{s}$ without resolution, it has entered a saturated server queue. Aborting and re-firing fresh gets in ahead of dropped requests.
2. **Review Page Continue Hardening (Step 6)**:
   - Apply the exact same High Load retry loop to `bookingInitPayment` on the Review page.
3. **Non-Essential Traffic Filtering & Anti-Bot Safety Guardrail (PENDING FURTHER TESTING)**:
   - *Status*: **On Hold / Empirical Evaluation Only**.
   - *Safety Rule*: Filter banner ads or analytics **only after extensive live testing and telemetry verification** confirms zero risk of detection or bans.
   - **DO NOT block Akamai sensor telemetry** (`/m6czxZag/.../srFFQ`). Blocking Akamai beacons breaks the `_abck` cookie validation token (marks as `~-1~`), causing instant HTTP 403 Forbidden on CRIS APIs. Authentic human browser fingerprinting remains 100% untouched.
   - For V3 commercial distribution, licensing, and auto-updating architecture, refer to [V3_PLAN.md](file:///d:/IRCTC_V2/V3_PLAN.md).
4. **Master Passenger List Utilization**:
   - Pre-saved master passengers reduce server-side validation overhead compared to unverified raw text.
5. **Connection Keep-Alive Preservation**:
   - Maintain active TCP sockets/TLS session warming right up to $T-2\text{s}$ via heartbeat pings.

---

## 🗓️ Phase-Wise Implementation Roadmap & Current Status

| Phase | Focus Area | Deliverables | Status |
| :--- | :--- | :--- | :--- |
| **Phase 1** | **Speed & Fast-Paths** | • Instant Angular DOM injection for Step 4 (<400ms)<br>• Multi-passenger dynamic row expansion (up to 4 passengers)<br>• Fallback safeguard verification | ✅ **COMPLETED** |
| **Phase 2** | **Precision Timing** | • IRCTC atomic server clock synchronization engine (`clock-sync.ts`)<br>• Network round-trip latency ($\frac{\text{RTT}}{2}$) compensation<br>• Pre-flight session warmup & heartbeat keeper (`heartbeat.ts`) | ✅ **COMPLETED** |
| **Phase 3** | **Payment & Failover** | • Dual payment gateway auto-failover (IRCTC iPay ↔ Paytm QR)<br>• Web Audio API chime on QR generation<br>• Zero-redirect direct QR payment | ✅ **COMPLETED** |
| **Phase 4** | **Dashboard 2.0** | • Roster preset management ("Self Solo", "Family 2 Pax")<br>• Real-time millisecond latency waterfall display<br>• Live IRCTC atomic clock sync offset badge | ✅ **COMPLETED** |

---

## ❓ Review Questions for You:
1. **Passenger Count**: For multi-passenger bookings, what is your typical requirement (e.g., up to 2 passengers, or up to 4)?
2. **Default Payment Gateway**: Should **IRCTC iPay (Direct QR)** be made the default payment path for V2, with Paytm UPI as the automatic backup?
3. **Audio Chime**: Would you like an audible sound alert in the Dashboard when the QR code appears for mobile scanning?
