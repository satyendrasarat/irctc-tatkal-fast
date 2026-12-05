// ══════════════════════════════════════════════════════════════
//  CONFIG SCHEMA — All booking configuration in one place
// ══════════════════════════════════════════════════════════════

export interface PassengerConfig {
    name: string;
    age: number;
    gender: 'M' | 'F' | 'T';
    berthPref: 'LB' | 'MB' | 'UB' | 'SL' | 'WS' | '';
    idType: string;       // '1'=Aadhaar, '2'=PAN, '4'=Voter ID, etc.
    idNumber: string;
}

/**
 * Quota codes supported by the search form.
 * GENERAL → normal search, TATKAL / PREMIUM TATKAL → Tatkal search.
 */
export type QuotaCode = 'GENERAL' | 'TATKAL' | 'PREMIUM TATKAL';

export type BookingChoice = 'WAITLIST_OK' | 'AVAILABLE_ONLY';

export interface JourneyConfig {
    from: string;         // Station code e.g. 'NDLS'
    to: string;           // Station code e.g. 'AGC'
    date: string;         // DD/MM/YYYY
    classCode: 'SL' | '3A' | '2A' | '1A' | 'CC' | 'EC' | '2S';
    quota: QuotaCode;     // 'GENERAL' | 'TATKAL' | 'PREMIUM TATKAL'
    bookingChoice?: BookingChoice; // 'WAITLIST_OK' (proceed on WL) | 'AVAILABLE_ONLY' (stop on WL)
    bookOnlyIfConfirmed?: boolean; // Ticks "Book only if confirm berths are allotted" on passenger page if present
}

export interface TrainConfig {
    number: string;       // Train number e.g. '12716'
    name: string;         // Partial match e.g. 'SACHKHAND'
    bookFirst: boolean;   // Fallback: book first available
}

export type PaymentProvider = 'PAYTM_UPI' | 'IPAY_UPI' | 'IRCTC_EWALLET';

export type TimingProfile = 'OPTION_1_DEFAULT' | 'OPTION_2_TURBO_10S';

export interface PaymentConfig {
    mode: 'UPI' | 'NETBANKING' | '';
    upiId: string;
    provider?: PaymentProvider; // 'PAYTM_UPI' (Multiple Payment Service -> Paytm) | 'IPAY_UPI' (IRCTC iPay -> Direct QR) | 'IRCTC_EWALLET' (IRCTC e-Wallet -> Instant)
}

export interface CaptchaConfig {
    ocrSpaceKey: string;  // API key for ocr.space fallback
    maxRetries: number;
    useLocalOCR: boolean; // Use Tesseract.js locally (faster)
}

/** Stable keys the per-quota flow definitions refer to. */
export type StepKey =
    | 'login'
    | 'fillForm'
    | 'search'
    | 'bookNow'
    | 'passengers'
    | 'next'
    | 'reviewContinue'
    | 'captcha'
    | 'payment';

/**
 * A quota's remembered step plan.
 *
 * `steps` is the exact execution order. This is how the two flows differ:
 *  - GENERAL omits 'captcha' — no captcha input is rendered on its review page.
 *  - TATKAL includes 'captcha' BEFORE 'reviewContinue' — its review page shows
 *    a captcha that must be solved before Continue will advance to payment.
 *
 * `offsets` optionally override the global schedule offsets per step.
 */
export interface QuotaFlow {
    steps: StepKey[];
    offsets?: Partial<Record<StepKey, number>>;
}

/** The two flows the process remembers. PREMIUM TATKAL uses the TATKAL flow. */
export interface FlowConfig {
    GENERAL: QuotaFlow;
    TATKAL: QuotaFlow;
}

export interface ScheduleConfig {
    // Tatkal opening times. AC classes (1A/2A/3A/CC/EC) open at 10:00,
    // non-AC classes (SL/2S) at 11:00 by default.
    tatkalOpenHour: number;
    tatkalOpenMin: number;
    tatkalOpenSec: number;
    nonAcTatkalOpenHour?: number;   // Default: 11
    nonAcTatkalOpenMin?: number;
    nonAcTatkalOpenSec?: number;

    // GENERAL quota opens at 08:00 (60 days in advance). If that time has
    // already passed today, a short warm-up run starts immediately.
    generalOpenHour?: number;       // Default: 8
    generalOpenMin?: number;
    generalOpenSec?: number;

    // Offsets in seconds relative to the booking window opening time (T)
    loginAt: number;        // Default: -70 (70s before)
    fillFormAt: number;     // Default: -30
    searchAt: number;       // Default: -10
    bookNowAt: number;      // Default: 0 (immediate waterfall sprint)
    fillPassAt: number;     // Default: +6
    clickNextAt: number;    // Default: +9
    reviewContinueAt: number; // Default: +12 (review page → payment)
    captchaAt: number;      // Default: +14 (TATKAL only)
    paymentAt: number;      // Default: +18
}

export interface BrowserConfig {
    headless: boolean;
    slowMo: number;        // Extra slowdown in ms (0 for max speed)
    userAgent: string;
    viewportWidth: number;
    viewportHeight: number;
    /**
     * Which browser to drive.
     *  - "chrome"     installed Google Chrome (recommended; the bundled Playwright
     *                 Chromium is blocked by IRCTC: login 510, Book Now does nothing)
     *  - "chromium"   Playwright's bundled Chromium
     *  - "firefox"    Playwright Firefox
     */
    engine?: 'chrome' | 'chromium' | 'firefox';
    /**
     * Attach to a Chrome you started yourself instead of launching one, e.g.
     * "http://127.0.0.1:9222". Uses that browser's real profile and login.
     */
    cdpUrl?: string;
    /**
     * Optional folder for a persistent browser profile. When set, cookies and
     * storage survive restarts, so a manually established IRCTC session can be
     * reused. Leave empty for a fresh context on every launch.
     */
    userDataDir?: string;
    proxy?: {
        server: string;
        username?: string;
        password?: string;
    };
}

export interface LicenseConfig {
    endpointUrl?: string;
    licenseKey?: string;
}

export interface AppConfig {
    license?: LicenseConfig;
    timingProfile?: TimingProfile;
    journey: JourneyConfig;
    train: TrainConfig;
    passengers: PassengerConfig[];
    presets?: Record<string, PassengerConfig[]>;
    mobile: string;
    email: string;
    payment: PaymentConfig;
    captcha: CaptchaConfig;
    schedule: ScheduleConfig;
    /** Per-quota step order/offsets — the process remembers both flows. */
    flows: FlowConfig;
    browser: BrowserConfig;
    login: {
        username: string;
        password: string;
        autoLogin: boolean;
        /**
         * Seconds Step 0 waits for a manual sign-in in the open browser after
         * an automatic attempt is rejected. Default: 180.
         */
        manualLoginTimeoutSec?: number;
    };
    humanize: boolean;     // Add random jitter to defeat bot detection
}
