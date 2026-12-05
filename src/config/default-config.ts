// ══════════════════════════════════════════════════════════════
//  DEFAULT CONFIGURATION
// ══════════════════════════════════════════════════════════════

import { AppConfig, FlowConfig } from './config-schema';

/**
 * The process remembers two distinct step plans.
 *
 * GENERAL: no review captcha is rendered, so the captcha step is omitted and
 *          the review Continue (Step 6) goes straight to payment.
 * TATKAL:  a captcha IS rendered on the review page, so Step 7 runs BEFORE the
 *          review Continue. (PREMIUM TATKAL reuses this flow.)
 *
 * Edit these in config.json → "flows" to change the remembered behaviour.
 */
export const DEFAULT_FLOWS: FlowConfig = {
    GENERAL: {
        steps: [
            'login', 'fillForm', 'search', 'bookNow', 'passengers',
            'next', 'reviewContinue', 'payment',
        ],
        // No review captcha → Continue at +12s, payment at +16s.
        offsets: { reviewContinue: 12, payment: 16 },
    },
    TATKAL: {
        steps: [
            'login', 'fillForm', 'search', 'bookNow', 'passengers',
            'next', 'captcha', 'reviewContinue', 'payment',
        ],
        // Captcha must be solved BEFORE review Continue can advance.
        offsets: { captcha: 11, reviewContinue: 14, payment: 18 },
    },
};

export const DEFAULT_CONFIG: AppConfig = {
    license: {
        endpointUrl: 'https://script.google.com/macros/s/AKfycbwTvxUfgP53jwJ_7ioonNzGLbFddvMovxcVhFrAs4vUzSkkcK2JPRKaM7tmcR_iyKepDw/exec',
        licenseKey: 'sarat',
    },
    timingProfile: 'OPTION_1_DEFAULT',
    journey: {
        from: 'NDLS',
        to: 'AGC',
        date: '02/06/2026',
        classCode: '3A',
        // GENERAL is the safe default for test runs. Set 'TATKAL' for the real attempt.
        quota: 'GENERAL',
        bookingChoice: 'WAITLIST_OK',
        bookOnlyIfConfirmed: false,
    },
    train: {
        number: '12716',
        name: '',
        bookFirst: true,
    },
    passengers: [
        {
            name: 'PASSENGER NAME',
            age: 30,
            gender: 'M',
            berthPref: 'LB',
            idType: '4',
            idNumber: '',
        },
    ],
    mobile: '',
    email: '',
    payment: {
        mode: 'UPI',
        upiId: '',
        provider: 'PAYTM_UPI',
    },
    captcha: {
        ocrSpaceKey: '',
        maxRetries: 4,
        useLocalOCR: true,
    },
    schedule: {
        // AC Tatkal (1A/2A/3A/CC/EC)
        tatkalOpenHour: 10,
        tatkalOpenMin: 0,
        tatkalOpenSec: 0,
        // Non-AC Tatkal (SL/2S)
        nonAcTatkalOpenHour: 11,
        nonAcTatkalOpenMin: 0,
        nonAcTatkalOpenSec: 0,
        // General quota
        generalOpenHour: 8,
        generalOpenMin: 0,
        generalOpenSec: 0,
        loginAt: -70,
        fillFormAt: -30,
        searchAt: -10,
        bookNowAt: 0,
        fillPassAt: 6,
        clickNextAt: 9,
        reviewContinueAt: 12,
        captchaAt: 14,
        paymentAt: 18,
    },
    flows: DEFAULT_FLOWS,
    browser: {
        headless: false,
        slowMo: 0,
        userAgent: '',
        viewportWidth: 1366,
        viewportHeight: 768,
        // "chrome" = installed Google Chrome. IRCTC blocks the bundled Chromium.
        engine: 'chrome',
        // Attach to a real Chrome by default: IRCTC rejects automated browser
        // launches (HTTP 510), and this reuses the window/profile the user can
        // sign in to. `npm run chrome` starts it on this port.
        cdpUrl: 'http://127.0.0.1:9222',
        // Optional, e.g. '.chrome-profile' to keep the session between runs.
        userDataDir: '',
    },
    login: {
        username: '',
        password: '',
        autoLogin: true,
        // Wait this long for a manual sign-in when IRCTC rejects automation.
        manualLoginTimeoutSec: 180,
    },
    humanize: true,
};
