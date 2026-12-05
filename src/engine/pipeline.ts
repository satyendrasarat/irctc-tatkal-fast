// ══════════════════════════════════════════════════════════════
//  PIPELINE — Orchestrates all 8 booking steps with scheduler
// ══════════════════════════════════════════════════════════════

import { chromium, firefox, Browser, BrowserContext, Page, Request } from 'playwright';
import { AppConfig, ScheduleConfig, StepKey } from '../config/config-schema';
import { DEFAULT_CONFIG } from '../config/default-config';
import { deepMerge, readConfigFile } from '../config/config-loader';
import {
    bookingWindowStart,
    flowForQuota,
    flowOrderLabel,
    isTatkalQuota,
    quotaSummary,
    quotaWindowOf,
} from '../config/quota';
import { logger } from '../utils/logger';
import { recordRunTelemetry } from '../utils/v4-telemetry';
import { initTesseract, terminateTesseract } from './captcha-solver';
import { dismissModals, closeLoginDialog } from './anti-detect';
import { connectToChrome, killChromeOnPort } from './chrome-attach';
import { availabilityStore } from './availability-store';
import { networkRecorder } from './network-recorder';
import { clockSync, formatIstTime } from './clock-sync';
import { heartbeatKeeper } from './heartbeat';
import * as path from 'path';
import * as fs from 'fs';

// Step imports — isolated GENERAL (verified gold standard) and TATKAL (isolated copy for development)
import * as generalSteps from './steps/general/index';
import * as tatkalSteps from './steps/tatkal/index';

/**
 * Step status type and state tracking
 */
export type StepStatus = 'idle' | 'running' | 'completed' | 'failed';

export interface StepState {
    status: StepStatus;
    startedAt?: number;
    completedAt?: number;
    durationMs?: number;
    error?: string;
}

/**
 * Step definition with offset timing
 */
interface StepDef {
    key: StepKey;
    offset: number;    // Seconds relative to the booking window opening time
    label: string;
    fn: (page: Page, config: AppConfig) => Promise<void | Page>;
}

/** Manual step numbers shown in the dashboard / CLI. */
const STEP_NUMBER: Record<StepKey, number> = {
    login: 0,
    fillForm: 1,
    search: 2,
    bookNow: 3,
    passengers: 4,
    next: 5,
    reviewContinue: 6,
    captcha: 7,
    payment: 8,
};

const STEP_LABEL: Record<StepKey, string> = {
    login: 'Login',
    fillForm: 'Fill Form',
    search: 'Search',
    bookNow: 'Book Now',
    passengers: 'Passengers',
    next: 'Next',
    reviewContinue: 'Review Continue',
    captcha: 'Captcha',
    payment: 'Payment (Multiple Payment Service)',
};

// Verified Pristine General Step Handlers
const GENERAL_STEP_FN: Record<StepKey, (page: Page, config: AppConfig) => Promise<void | Page>> = {
    login: generalSteps.stepLogin,
    fillForm: generalSteps.stepFillForm,
    search: generalSteps.stepSearch,
    bookNow: generalSteps.stepBookNow,
    passengers: generalSteps.stepPassengers,
    next: generalSteps.stepNext,
    reviewContinue: generalSteps.stepReview,
    captcha: generalSteps.stepCaptcha,
    payment: generalSteps.stepPayment,
};

// Isolated Tatkal Step Handlers (develop & modify freely without affecting General)
const TATKAL_STEP_FN: Record<StepKey, (page: Page, config: AppConfig) => Promise<void | Page>> = {
    login: tatkalSteps.stepLogin,
    fillForm: tatkalSteps.stepFillForm,
    search: tatkalSteps.stepSearch,
    bookNow: tatkalSteps.stepBookNow,
    passengers: tatkalSteps.stepPassengers,
    next: tatkalSteps.stepNext,
    reviewContinue: tatkalSteps.stepReview,
    captcha: tatkalSteps.stepCaptcha,
    payment: tatkalSteps.stepPayment,
};

const OFFSET_FIELD: Record<StepKey, keyof ScheduleConfig> = {
    login: 'loginAt',
    fillForm: 'fillFormAt',
    search: 'searchAt',
    bookNow: 'bookNowAt',
    passengers: 'fillPassAt',
    next: 'clickNextAt',
    reviewContinue: 'reviewContinueAt',
    captcha: 'captchaAt',
    payment: 'paymentAt',
};

/** Build the step plan for the quota currently in config.json. */
function stepsForFlow(config: AppConfig): StepDef[] {
    const { key: flowKey, flow } = flowForQuota(config);
    const offsets = config.schedule as unknown as Record<string, number>;
    const isTatkal = isTatkalQuota(config.journey.quota);
    const stepFnMap = isTatkal ? TATKAL_STEP_FN : GENERAL_STEP_FN;

    const prov = config.payment?.provider;
    const paymentDesc = prov === 'IRCTC_EWALLET'
        ? 'IRCTC e-Wallet'
        : prov === 'IPAY_UPI'
        ? 'IRCTC iPay'
        : 'Multiple Payment Service';

    return flow.steps.map(key => ({
        key,
        offset: flow.offsets?.[key] ?? offsets[OFFSET_FIELD[key] as string] ?? 0,
        label: key === 'payment' ? `${STEP_NUMBER[key]} Payment (${paymentDesc})` : `${STEP_NUMBER[key]} ${STEP_LABEL[key]}`,
        fn: stepFnMap[key],
    }));
}

/**
 * Calculate the booking window start (T) for the configured quota.
 * Tatkal → today's Tatkal time; GENERAL → 08:00 or an immediate warm-up run.
 */
function getWindowStart(config: AppConfig): Date {
    return bookingWindowStart(config, clockSync.now());
}

/**
 * Calculate absolute time for a step offset
 */
function stepTime(config: AppConfig, offsetSec: number, base?: Date): Date {
    const t = new Date((base ?? getWindowStart(config)).getTime());
    t.setSeconds(t.getSeconds() + offsetSec);
    return t;
}

/**
 * Format remaining time as MM:SS.mmm
 */
function formatCountdown(ms: number): string {
    if (ms <= 0) return '00:00.000';
    const mm = String(Math.floor(ms / 60000)).padStart(2, '0');
    const ss = String(Math.floor((ms % 60000) / 1000)).padStart(2, '0');
    const millis = String(ms % 1000).padStart(3, '0');
    return `${mm}:${ss}.${millis}`;
}

/**
 * Schedule a step to run at a specific time
 */
interface ScheduledHandle {
    cancel: () => void;
}

/**
 * Schedule a step to run at a specific IRCTC server time with dynamic re-targeting
 * and sub-millisecond final alignment (avoids Windows ~15.6ms timer coalescing).
 */
function scheduleStep(
    targetTime: Date,
    label: string,
    fn: () => Promise<void>
): ScheduledHandle | null {
    const targetMs = targetTime.getTime();
    const initialMs = targetMs - clockSync.nowMs();

    if (initialMs < -30000) {
        logger.info('SCHEDULER', `SKIP past step: ${label}`);
        return null;
    }

    const stats = clockSync.getStats();
    logger.info(
        'SCHEDULER',
        `📅 "${label}" scheduled in ${(initialMs / 1000).toFixed(1)}s → ${formatIstTime(targetMs)} IST ` +
        `(${stats.source}, offset ${stats.offsetMs >= 0 ? '+' : ''}${stats.offsetMs}ms)`
    );

    let cancelled = false;
    let activeTimeout: NodeJS.Timeout | null = null;
    let activeImmediate: NodeJS.Immediate | null = null;

    const fire = async () => {
        if (cancelled) return;
        const firedAtMs = clockSync.nowMs();
        const driftMs = firedAtMs - targetMs;
        logger.step(
            'SCHEDULER',
            `▶ EXECUTING: ${label} at IRCTC ${formatIstTime(firedAtMs)} IST ` +
            `(target ${formatIstTime(targetMs)}, drift ${driftMs >= 0 ? '+' : ''}${driftMs}ms)`
        );
        const start = Date.now();
        try {
            await fn();
            logger.step('SCHEDULER', `✅ ${label} completed in ${Date.now() - start}ms`);
        } catch (err) {
            logger.error('SCHEDULER', `❌ ${label} failed: ${err}`);
        }
    };

    const tick = () => {
        if (cancelled) return;
        const remaining = targetMs - clockSync.nowMs();
        if (remaining <= 0) {
            void fire();
            return;
        }
        if (remaining > 2000) {
            // Wake periodically and right at T-1000ms so late IRCTC server Date updates re-align the trigger
            const delay = Math.min(remaining - 1000, 15000);
            activeTimeout = setTimeout(tick, Math.max(10, delay));
            return;
        }
        if (remaining > 35) {
            // Sleep to ~25ms before target to bypass OS ~15.6ms timer coalescing
            activeTimeout = setTimeout(tick, Math.max(1, remaining - 25));
            return;
        }
        // Final <=35ms window: yield via setImmediate for ~1-3ms trigger precision
        activeImmediate = setImmediate(tick);
    };

    // Start on next tick so scheduleAll() finishes arming all steps and logging summary first
    activeImmediate = setImmediate(tick);

    return {
        cancel: () => {
            cancelled = true;
            if (activeTimeout) {
                clearTimeout(activeTimeout);
                activeTimeout = null;
            }
            if (activeImmediate) {
                clearImmediate(activeImmediate);
                activeImmediate = null;
            }
        },
    };
}

/**
 * Main booking pipeline
 */
export class BookingPipeline {
    private config: AppConfig;
    private browser: Browser | null = null;
    private context: BrowserContext | null = null;
    private page: Page | null = null;
    private timers: ScheduledHandle[] = [];
    private isRunning = false;
    private scheduled = false;
    private scheduleLogStartIdx = 0;
    /** Label of the action currently using the page; blocks overlapping steps. */
    private busyLabel: string | null = null;
    /** Pages that already have diagnostics attached (avoids duplicate lines). */
    private diagnosedPages = new WeakSet<Page>();
    /** WeakMap of request start timestamps for network latency profiling */
    private requestStartTimes = new WeakMap<Request, number>();

    /** Step automation states: 0 to 8 */
    private stepStates: Record<number, StepState> = {
        0: { status: 'idle' },
        1: { status: 'idle' },
        2: { status: 'idle' },
        3: { status: 'idle' },
        4: { status: 'idle' },
        5: { status: 'idle' },
        6: { status: 'idle' },
        7: { status: 'idle' },
        8: { status: 'idle' },
    };

    /** Execution mode: 'auto' (bot clicks all) or 'manual' (user clicks website, bot tracks live) */
    private mode: 'auto' | 'manual' = 'auto';
    /** Sequential guardrail: every step must complete before the next step can run (Step 7 Captcha is exempt) */
    private guardrailEnabled: boolean = true;
    private liveTrackerTimer: NodeJS.Timeout | null = null;
    private lastQrShotTime = 0;

    constructor(config?: Partial<AppConfig>) {
        this.config = deepMerge(DEFAULT_CONFIG, config || {});
        this.clearScreenshots();
        this.startLiveTracker();
    }

    /** Get current guardrail status */
    getGuardrail(): boolean {
        return this.guardrailEnabled;
    }

    /** Set guardrail status */
    setGuardrail(enabled: boolean): void {
        this.guardrailEnabled = enabled;
        logger.info(
            'PIPELINE',
            `🛡️ Step Guardrails ${enabled ? 'ENABLED (sequential step completion strictly enforced)' : 'DISABLED (steps can run independently)'}`
        );
    }

    /** Sync step completion states based on active browser URL */
    syncStateWithBrowserUrl(url: string): void {
        if (/train-search/i.test(url)) {
            this.markStepDone(0);
        } else if (/train-list/i.test(url)) {
            this.markStepDone(0);
            this.markStepDone(1);
            this.markStepDone(2);
        } else if (/psgninput/i.test(url)) {
            this.markStepDone(0);
            this.markStepDone(1);
            this.markStepDone(2);
            this.markStepDone(3);
            // Note: Step 4 (Passengers) is not done yet — user/bot is currently on the passenger input form
        } else if (/reviewBooking/i.test(url)) {
            this.markStepDone(0);
            this.markStepDone(1);
            this.markStepDone(2);
            this.markStepDone(3);
            this.markStepDone(4);
            this.markStepDone(5);
        } else if (/payment\/bkgPaymentOptions|\/payment\//i.test(url)) {
            this.markStepDone(0);
            this.markStepDone(1);
            this.markStepDone(2);
            this.markStepDone(3);
            this.markStepDone(4);
            this.markStepDone(5);
            this.markStepDone(6);
            this.markStepDone(7);
        }
    }

    /** Get current mode */
    getMode(): 'auto' | 'manual' {
        return this.mode;
    }

    /** Set mode: 'auto' | 'manual' */
    setMode(m: 'auto' | 'manual'): void {
        this.mode = m;
        logger.info(
            'PIPELINE',
            `🎛️ Mode set to: ${m.toUpperCase()}` +
            (m === 'manual' ? ' (Manual Assist: auto-clicks skipped; tracking progress live from Chrome)' : ' (Auto: bot executes steps)')
        );
    }

    /** Mark a step completed (turns GREEN in UI) */
    markStepDone(stepNum: number, durationMs = 0): void {
        if (this.stepStates[stepNum]?.status !== 'completed') {
            this.stepStates[stepNum] = {
                status: 'completed',
                startedAt: Date.now() - durationMs,
                completedAt: Date.now(),
                durationMs,
            };
        }
    }

    /** Non-intrusive background tracker: tracks user progress purely from URL without touching Chrome DOM */
    private startLiveTracker(): void {
        if (this.liveTrackerTimer) return;
        this.liveTrackerTimer = setInterval(async () => {
            try {
                if (!this.context) return;
                const pages = this.context.pages().filter(p => !p.isClosed());
                if (!pages.length) return;

                // Pick the active IRCTC or payment gateway tab
                const active = pages.find(p => /irctc\.co\.in|paytm|billdesk|razorpay|phonepe/i.test(p.url())) || pages[0];
                if (!active || active.isClosed()) return;

                // Pure in-memory URL check (ZERO CDP command sent to Chrome, zero flickering)
                const url = active.url();

                if (/train-search/i.test(url)) {
                    this.markStepDone(0);
                } else if (/train-list/i.test(url)) {
                    this.markStepDone(0);
                    this.markStepDone(1);
                    this.markStepDone(2);
                } else if (/psgninput/i.test(url)) {
                    this.markStepDone(0);
                    this.markStepDone(1);
                    this.markStepDone(2);
                    this.markStepDone(3);
                    // Step 4 (Passengers) is not done yet — user/bot is currently on the passenger input form
                } else if (/reviewBooking/i.test(url)) {
                    this.markStepDone(0);
                    this.markStepDone(1);
                    this.markStepDone(2);
                    this.markStepDone(3);
                    this.markStepDone(4);
                    this.markStepDone(5);
                } else if (/payment\/bkgPaymentOptions|\/payment\//i.test(url)) {
                    this.markStepDone(0);
                    this.markStepDone(1);
                    this.markStepDone(2);
                    this.markStepDone(3);
                    this.markStepDone(4);
                    this.markStepDone(5);
                    this.markStepDone(6);
                    this.markStepDone(7);
                } else if (/paytm|billdesk|razorpay|phonepe/i.test(url) || (!/irctc\.co\.in/i.test(url) && !/about:blank/i.test(url))) {
                    this.markStepDone(8);
                    const qrPath = path.join(process.cwd(), 'qr_payment.png');
                    if (!fs.existsSync(qrPath)) {
                        active.screenshot({ path: qrPath }).catch(() => {});
                    }
                }
            } catch {}
        }, 1500);
    }

    /**
     * Get step states for dashboard/UI
     */
    getStepStates(): Record<number, StepState> {
        return { ...this.stepStates };
    }

    /**
     * Delete all old QR codes and step screenshots from disk to keep UI clean and blank
     */
    clearScreenshots(): void {
        try {
            const files = fs.readdirSync(process.cwd());
            for (const file of files) {
                if (
                    file.startsWith('screenshot_') ||
                    file === 'qr_payment.png' ||
                    file === 'booknow-stuck.png' ||
                    file === 'passenger-filled.png' ||
                    file === 'login-state-after.png' ||
                    file === 'login-state-before.png'
                ) {
                    try {
                        fs.unlinkSync(path.join(process.cwd(), file));
                    } catch {}
                }
            }
        } catch {}
    }

    /**
     * Reset step automation states to idle (fresh start auto-refresh)
     */
    resetStepStates(): void {
        for (let i = 0; i <= 8; i++) {
            this.stepStates[i] = { status: 'idle' };
        }
        availabilityStore.reset();
        this.clearScreenshots();
        logger.info('PIPELINE', '🔄 Step automation statuses reset (fresh start)');
    }

    isBusy(): boolean {
        return !!this.busyLabel || this.isRunning;
    }

    getBusyLabel(): string | null {
        return this.busyLabel;
    }

    isScheduled(): boolean {
        return this.scheduled || this.timers.length > 0;
    }

    /**
     * Update configuration
     */
    updateConfig(partial: Partial<AppConfig>): void {
        this.config = deepMerge(this.config, partial);
    }

    /**
     * Get current config
     */
    getConfig(): AppConfig {
        return { ...this.config };
    }

    /**
     * Pull the values that are on disk right now into the in-memory config.
     *
     * Every step uses this, so editing config.json (quota, class, date,
     * passengers, UPI id, …) between steps is picked up without a restart.
     * If config.json is missing/empty the current in-memory config is kept.
     */
    private liveConfig(): AppConfig {
        const onDisk = readConfigFile();
        if (Object.keys(onDisk).length === 0) return this.config;

        const before = this.config.journey;
        this.config = deepMerge(this.config, onDisk);
        const after = this.config.journey;

        // Make quota/journey changes visible in the log so a stale config is
        // never mistaken for the one actually being used.
        if (
            before.quota !== after.quota ||
            before.classCode !== after.classCode ||
            before.date !== after.date ||
            before.from !== after.from ||
            before.to !== after.to
        ) {
            logger.info(
                'CONFIG',
                `🔄 Journey reloaded → ${quotaSummary(this.config)} | ` +
                `${after.from} → ${after.to} ${after.date} ${after.classCode}`
            );
        }

        return this.config;
    }

    /**
     * Page accessor that launches the browser on first use or reconnects if closed.
     */
    private async ensurePage(): Promise<Page> {
        const isDead = !this.page || this.page.isClosed() || (this.browser ? !this.browser.isConnected() : false);
        if (isDead) {
            logger.info('PIPELINE', '⚡ Auto-launching / reconnecting browser session...');
            await this.init();
        }
        if (!this.page || this.page.isClosed()) throw new Error('Failed to initialize page');
        return this.page;
    }

    /**
     * Closes the existing Chrome browser/session, cleans up state,
     * and opens a brand new Chrome browser just like at startup.
     */
    async resetAndRestartBrowser(): Promise<void> {
        logger.section('Reset & Restart Browser');
        this.cancelAll();
        this.resetStepStates();
        this.busyLabel = 'restarting browser';

        try {
            // Remove old QR and step screenshots from disk
            try {
                const qrFile = path.join(process.cwd(), 'qr_payment.png');
                if (fs.existsSync(qrFile)) fs.unlinkSync(qrFile);
                const shot8 = path.join(process.cwd(), 'screenshot_step8.png');
                if (fs.existsSync(shot8)) fs.unlinkSync(shot8);
            } catch {}

            try {
                // Gracefully tell Chrome to close via CDP if connected
                if (this.browser) {
                    try {
                        const session = await this.browser.newBrowserCDPSession().catch(() => null);
                        if (session) await session.send('Browser.close').catch(() => {});
                    } catch {}
                    await this.browser.close().catch(() => {});
                }
            } catch {}

            this.page = null;
            this.context = null;
            this.browser = null;
            this.diagnosedPages = new WeakSet();

            const cdpUrl = (this.config.browser.cdpUrl || '').trim();
            const port = Number(new URL(cdpUrl || 'http://127.0.0.1:9222').port) || 9222;

            // Force kill any lingering chrome processes holding port 9222
            await killChromeOnPort(port);

            // Sleep briefly for OS file locks on profile to clear
            await new Promise(r => setTimeout(r, 800));

            // Start fresh Chrome and initialize
            await this.init();
            logger.info('PIPELINE', '🌐 Fresh browser opened at IRCTC train-search. Ready for new booking!');
        } finally {
            this.busyLabel = null;
        }
    }

    /**
     * Launch Chromium, preferring the installed Google Chrome build when
     * `browser.engine` is "chrome" (IRCTC's bot filter treats the bundled
     * Chromium far more harshly).
     */
    private async launchChromiumProcess(args: string[]): Promise<Browser> {
        const wanted = (this.config.browser.engine || 'chrome').toLowerCase();
        if (wanted === 'chrome') {
            try {
                const browser = await chromium.launch({
                    headless: this.config.browser.headless,
                    slowMo: this.config.browser.slowMo,
                    args,
                    channel: 'chrome',
                });
                logger.info('PIPELINE', '🌐 Launched the installed Google Chrome');
                return browser;
            } catch (err) {
                logger.warn(
                    'PIPELINE',
                    `Installed Chrome could not start (${String(err).split('\n')[0]}) — ` +
                    'falling back to bundled Chromium'
                );
            }
        }
        return chromium.launch({
            headless: this.config.browser.headless,
            slowMo: this.config.browser.slowMo,
            args,
        });
    }

    /** Persistent-profile variant of {@link launchChromiumProcess}. */
    private async launchChromium(dir: string, contextOptions: any, args: string[]): Promise<BrowserContext> {
        const wanted = (this.config.browser.engine || 'chrome').toLowerCase();
        if (wanted === 'chrome') {
            try {
                const ctx = await chromium.launchPersistentContext(dir, {
                    headless: this.config.browser.headless,
                    slowMo: this.config.browser.slowMo,
                    args,
                    channel: 'chrome',
                    ...contextOptions,
                });
                logger.info('PIPELINE', '🌐 Launched the installed Google Chrome (persistent profile)');
                return ctx;
            } catch (err) {
                logger.warn(
                    'PIPELINE',
                    `Installed Chrome could not start (${String(err).split('\n')[0]}) — ` +
                    'falling back to bundled Chromium'
                );
            }
        }
        return chromium.launchPersistentContext(dir, {
            headless: this.config.browser.headless,
            slowMo: this.config.browser.slowMo,
            args,
            ...contextOptions,
        });
    }

    /**
     * Mirror browser-level activity into the log: navigations, uncaught errors,
     * failed requests and HTTP errors. Without this a silent IRCTC rejection
     * (e.g. the "Please Try again" page) leaves no trace at all.
     */
    private attachPageDiagnostics(page: Page): void {
        // Pages created through the context also raise 'page', so guard against
        // attaching the same listeners twice (which duplicated every log line).
        if (this.diagnosedPages.has(page)) return;
        this.diagnosedPages.add(page);

        page.on('framenavigated', frame => {
            if (frame === page.mainFrame()) logger.info('BROWSER', `→ ${frame.url()}`);
        });

        page.on('pageerror', err => {
            // IRCTC's own chatbot bundle throws this on every load — pure noise.
            if (/dishaSdk is not defined/i.test(err.message)) return;
            if (/ResizeObserver loop/i.test(err.message)) return;
            // Chrome's own chrome:// tabs (opened for CDP inspection) are not
            // part of the booking flow.
            if (/recordTime|chrome:\/\/new-tab-page/i.test(err.message + ' ' + (err.stack || ''))) return;
            logger.error('BROWSER', `Uncaught page error: ${err.message}`, err);
        });

        page.on('console', msg => {
            const type = msg.type();
            if (type === 'error') logger.warn('BROWSER', `console.error: ${msg.text().slice(0, 300)}`);
            else if (type === 'warning') logger.debug('BROWSER', `console.warn: ${msg.text().slice(0, 300)}`);
        });

        // Track request start time for latency profiling
        page.on('request', req => {
            this.requestStartTimes.set(req, Date.now());
        });

        page.on('requestfailed', req => {
            const kind = req.resourceType();
            if (!['xhr', 'fetch', 'document', 'script'].includes(kind)) return;
            if (req.url().startsWith('blob:')) return;
            const err = req.failure()?.errorText || 'unknown';
            const start = this.requestStartTimes.get(req) || Date.now();
            const durationMs = Date.now() - start;

            logger.warn(
                'NETWORK',
                `❌ Request failed (${kind}): ${req.method()} ${req.url().slice(0, 160)} — ${err}`
            );

            if (networkRecorder.isEnabled()) {
                networkRecorder.record({
                    timestamp: new Date().toISOString(),
                    epochMs: Date.now(),
                    method: req.method(),
                    url: req.url(),
                    resourceType: kind,
                    status: 0,
                    durationMs,
                    isError: true,
                    isSlow: false,
                    errorText: err,
                });
            }
        });

        page.on('response', async res => {
            const req = res.request();
            const url = res.url();
            const status = res.status();
            const method = req.method();
            const kind = req.resourceType();
            const start = this.requestStartTimes.get(req) || Date.now();
            const durationMs = Date.now() - start;
            const isSlow = durationMs > 1500 && ['xhr', 'fetch', 'document'].includes(kind);

            let bodyPreview = '';
            const isApi = url.includes('/mapps1/') || url.includes('/protected/') || url.includes('AvlEnq');

            // Intercept and detail all IRCTC API calls
            if (url.includes('/eticketing/') || url.includes('/nget/')) {
                if (status >= 400 || (networkRecorder.isEnabled() && isApi)) {
                    try {
                        const text = await res.text().catch(() => '');
                        if (text) {
                            bodyPreview = text.replace(/\s+/g, ' ').slice(0, 300);
                        }
                    } catch {}
                }

                if (isSlow && isApi) {
                    logger.warn('NETWORK', `⏱️ Slow API (${(durationMs / 1000).toFixed(1)}s): ${method} ${url.slice(0, 140)}`);
                }

                if (status >= 400) {
                    logger.warn('NETWORK', `❌ HTTP ${status} ${method} ${url.slice(0, 140)}${bodyPreview ? ' | Response: ' + bodyPreview : ''}`);
                } else if (isApi) {
                    logger.info('NETWORK', `🌐 HTTP ${status} ${method} ${url.slice(0, 140)} (${durationMs}ms)`);
                }
            } else if (status >= 400 && ['xhr', 'fetch', 'document'].includes(kind)) {
                logger.warn('NETWORK', `HTTP ${status} ${method} ${url.slice(0, 160)}`);
            }

            // Flight recorder capture
            if (networkRecorder.isEnabled() && (isApi || status >= 400 || isSlow || ['xhr', 'fetch', 'document'].includes(kind))) {
                networkRecorder.record({
                    timestamp: new Date().toISOString(),
                    epochMs: Date.now(),
                    method,
                    url,
                    resourceType: kind,
                    status,
                    durationMs,
                    isError: status >= 400,
                    isSlow,
                    responseSnippet: bodyPreview || undefined,
                });
            }
        });

        page.on('crash', () => logger.error('BROWSER', 'Page crashed'));
        page.on('dialog', d => {
            logger.info('BROWSER', `Browser dialog (${d.type()}): ${d.message().slice(0, 200)}`);
        });
    }

    /**
     * Initialize browser and navigate to IRCTC
     */
    async init(): Promise<void> {
        logger.info('PIPELINE', '🚀 Initializing browser...');

        // Initialize Tesseract for captcha solving
        await initTesseract();

        // Launch browser
        const args = [
            '--disable-blink-features=AutomationControlled',
            '--disable-features=IsolateOrigins,site-per-process',
            '--disable-web-security',
            '--no-sandbox',
            '--disable-setuid-sandbox',
        ];

        const engine = (this.config.browser.engine || 'chrome').toLowerCase();
        const cdpUrl = (this.config.browser.cdpUrl || '').trim();

        // Empty userAgent = let the browser use its native one. Only Chromium
        // needs the explicit Chrome UA; Firefox must not claim to be Chrome.
        const userAgent = (this.config.browser.userAgent || '').trim() ||
            (engine === 'firefox' ? '' : 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');

        const contextOptions = {
            ...(userAgent ? { userAgent } : {}),
            viewport: {
                width: this.config.browser.viewportWidth,
                height: this.config.browser.viewportHeight,
            },
            locale: 'en-IN',
            timezoneId: 'Asia/Kolkata',
            ...(this.config.browser.proxy ? { proxy: this.config.browser.proxy } : {}),
        };

        // IRCTC blocks Playwright's bundled Chromium (login returns HTTP 510 and
        // Book Now silently does nothing). Two ways out:
        //   * cdpUrl — attach to a real Chrome the user started and logged into
        //   * engine  — "chrome" (installed Google Chrome) or "firefox"
        if (cdpUrl) {
            logger.info('PIPELINE', `🔌 Attaching to an existing Chrome at ${cdpUrl}`);
            this.browser = await connectToChrome(cdpUrl);
            this.context = this.browser.contexts()[0] ?? await this.browser.newContext({ viewport: contextOptions.viewport });
            logger.info('PIPELINE', `🔌 Attached — reusing the browser's existing profile/session`);
        } else {
            // A persistent profile keeps IRCTC cookies/storage across restarts, so a
            // manually established session can be reused (`browser.userDataDir`).
            const userDataDir = (this.config.browser.userDataDir || '').trim();
            const dir = userDataDir
                ? (path.isAbsolute(userDataDir) ? userDataDir : path.join(process.cwd(), userDataDir))
                : '';

            if (engine === 'firefox') {
                logger.info('PIPELINE', `🦊 Launching Firefox${dir ? ` (profile: ${dir})` : ''}`);
                if (dir) {
                    this.context = await firefox.launchPersistentContext(dir, {
                        headless: this.config.browser.headless,
                        slowMo: this.config.browser.slowMo,
                        ...contextOptions,
                    });
                } else {
                    this.browser = await firefox.launch({
                        headless: this.config.browser.headless,
                        slowMo: this.config.browser.slowMo,
                    });
                    this.context = await this.browser.newContext(contextOptions);
                }
                this.browser = this.browser ?? this.context.browser();
            } else if (dir) {
                logger.info('PIPELINE', `🗂️  Using persistent profile: ${dir}`);
                this.context = await this.launchChromium(dir, contextOptions, args);
                this.browser = this.context.browser();
            } else {
                this.browser = await this.launchChromiumProcess(args);
                this.context = await this.browser.newContext(contextOptions);
            }
            this.browser = this.browser ?? this.context.browser();
        }

        // When attached to an existing Chrome, it is already a genuine installed browser
        // with real plugins and no automation flags (via --disable-blink-features=AutomationControlled).
        // Avoid injecting synthetic JS wrappers that Akamai Bot Manager fingerprints.

        // When attached to an existing browser, reuse the IRCTC tab the user
        // already has open instead of spawning a fresh one.
        // Log activity for every tab, including ones IRCTC opens itself.
        this.context.on('page', p => this.attachPageDiagnostics(p));

        const openTab = this.context.pages().find(p => /irctc\.co\.in/i.test(p.url()));
        this.page = openTab ?? await this.context.newPage();
        // For real Chrome attached via CDP, do NOT override with 1920x1080:
        // let the page naturally fit the user's actual screen resolution (e.g. 1280x720, 1366x768, 1080p).
        if (!cdpUrl) {
            await this.page.setViewportSize({ width: 1920, height: 1080 }).catch(() => {});
        }
        this.attachPageDiagnostics(this.page);
        clockSync.attachToPage(this.page);
        await clockSync.syncOnce();

        if (!/irctc\.co\.in\/nget\/train-search/i.test(this.page.url())) {
            logger.info('PIPELINE', '🌐 Navigating to IRCTC...');
            await this.page.goto('https://www.irctc.co.in/nget/train-search', {
                waitUntil: 'domcontentloaded',
                timeout: 30000,
            });
        } else {
            logger.info('PIPELINE', '↩️  Reusing the IRCTC tab that is already open');
        }

        // Wait for the Angular app to render the header/search form
        await this.page.waitForSelector('a.loginText, input#origin', { timeout: 25000 }).catch(() => {});

        // Dismiss any initial popups/advisories. The welcome/language dialog can
        // appear ~12s after load, so wait for it instead of checking once.
        await dismissModals(this.page, 15000);

        logger.info('PIPELINE', '✅ Browser ready, IRCTC loaded');
    }

    /**
     * Run a single step manually
     */
    async runStep(stepNumber: number): Promise<void> {
        // Steps are not written to be concurrent: clicking Step 2 while Step 1
        // is still filling the form submits an empty search and IRCTC rejects
        // the whole page. Refuse instead of corrupting the flow.
        if (this.busyLabel) {
            logger.warn(
                'PIPELINE',
                `⏳ Step ${stepNumber} ignored — "${this.busyLabel}" is still running. ` +
                'Wait for it to finish, then click again.'
            );
            return;
        }
        this.busyLabel = `step ${stepNumber}`;

        // A dashboard-triggered step takes control of the run. Leaving the
        // scheduler armed makes it fire later steps (e.g. a SECOND Search) at
        // its own times, which corrupts the flow and skips steps that were
        // already run manually. Cancel the pending schedule first.
        if (this.scheduled || this.isRunning) {
            logger.warn('PIPELINE', 'Manual step takes control — cancelling the pending schedule to avoid duplicate steps');
            this.cancelAll();
        }

        // Check Guardrails: every step must complete before the next step can run (Step 7 Captcha is exempt)
        if (this.guardrailEnabled) {
            try {
                if (this.page && !this.page.isClosed()) {
                    this.syncStateWithBrowserUrl(this.page.url());
                }
            } catch {}

            const prereqMap: Record<number, number> = {
                1: 0, // Fill Form requires Login
                2: 1, // Search requires Fill Form
                3: 2, // Book Now requires Search
                4: 3, // Passengers requires Book Now
                5: 4, // Proceed to Review requires Passengers
                6: 5, // Review Continue requires Proceed to Review
                8: 6, // Payment requires Review Continue
            };

            const prereq = prereqMap[stepNumber];
            if (prereq !== undefined && stepNumber !== 7) {
                const isPrereqDone = this.stepStates[prereq]?.status === 'completed';
                if (!isPrereqDone) {
                    const stepNames: Record<number, string> = {
                        0: 'Login', 1: 'Fill Form', 2: 'Search', 3: 'Book Now',
                        4: 'Passengers', 5: 'Proceed to Review', 6: 'Review Continue',
                        7: 'Captcha', 8: 'Payment'
                    };
                    const errMsg = `Step Guardrail: Step ${stepNumber} (${stepNames[stepNumber]}) requires Step ${prereq} (${stepNames[prereq]}) to be completed first!`;
                    logger.warn('GUARDRAIL', `🛡️ ${errMsg}`);
                    throw new Error(errMsg);
                }
            }
        }

        try {
            await this.runStepInner(stepNumber);
        } finally {
            this.busyLabel = null;
        }
    }

    private async runStepInner(stepNumber: number): Promise<void> {
        const page = await this.ensurePage();
        if (!clockSync.isSynced()) {
            await clockSync.syncOnce();
        }
        const live = this.liveConfig();
        const isTatkal = isTatkalQuota(live.journey.quota);
        const stepFnMap = isTatkal ? TATKAL_STEP_FN : GENERAL_STEP_FN;

        const steps: Record<number, { label: string; fn: (page: Page, config: AppConfig) => Promise<void | Page> }> = {
            0: { label: 'Login', fn: stepFnMap.login },
            1: { label: 'Fill Form', fn: stepFnMap.fillForm },
            2: { label: 'Search', fn: stepFnMap.search },
            3: { label: 'Book Now', fn: stepFnMap.bookNow },
            4: { label: 'Passengers', fn: stepFnMap.passengers },
            5: { label: 'Next', fn: stepFnMap.next },
            6: { label: 'Review Continue', fn: stepFnMap.reviewContinue },
            7: { label: 'Captcha', fn: stepFnMap.captcha },
            8: {
                label: `Payment (${live.payment?.provider === 'IRCTC_EWALLET' ? 'IRCTC e-Wallet' : live.payment?.provider === 'IPAY_UPI' ? 'IRCTC iPay' : 'Multiple Payment Service'})`,
                fn: stepFnMap.payment,
            },
        };

        const step = steps[stepNumber];
        if (!step) throw new Error(`Invalid step number: ${stepNumber}`);

        logger.step('MANUAL', `Running Step ${stepNumber} (${step.label}) [Flow: ${isTatkal ? 'TATKAL' : 'GENERAL'}]...`);
        logger.info(
            'PIPELINE',
            `🎟️  ${quotaSummary(live)} | ${live.journey.from} → ${live.journey.to} ` +
            `${live.journey.date} ${live.journey.classCode}`
        );
        logger.info('PIPELINE', `📍 Page: ${page.url()}`);

        // A leftover login dialog (abandoned attempt) blocks every click below.
        if (stepNumber !== 0 && (await closeLoginDialog(page))) {
            logger.info('PIPELINE', 'Closed the leftover login dialog before the step');
        }

        // Before Step 1, if on error page or not on train-search, navigate cleanly
        if (stepNumber === 1 && (!page.url().includes('/nget/train-search') || page.url().includes('/nget/error'))) {
            logger.info('PIPELINE', `Navigating to search page before Step 1 (was at ${page.url()})`);
            await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
            await page.waitForTimeout(1000);
        }

        // Mark step as running in UI state
        this.stepStates[stepNumber] = { status: 'running', startedAt: Date.now() };

        const started = Date.now();
        try {
            const resPage = await step.fn(page, live) as any;
            if (resPage && typeof resPage === 'object' && 'url' in resPage && resPage !== this.page) {
                this.page = resPage;
                this.attachPageDiagnostics(resPage);
            }
            this.stepStates[stepNumber] = {
                status: 'completed',
                startedAt: started,
                completedAt: Date.now(),
                durationMs: Date.now() - started,
            };
            logger.step('MANUAL', `✅ ${step.label} finished in ${Date.now() - started}ms`);
            logger.info('PIPELINE', `📍 Page after ${step.label}: ${(this.page || page).url()}`);
        } catch (err: any) {
            this.stepStates[stepNumber] = {
                status: 'failed',
                startedAt: started,
                completedAt: Date.now(),
                durationMs: Date.now() - started,
                error: err?.message || String(err),
            };
            logger.error('MANUAL', `❌ ${step.label} failed after ${Date.now() - started}ms`, err);
            logger.info('PIPELINE', `📍 Page at failure: ${(this.page || page).url()}`);
            throw err;
        }

        // Non-blocking background screenshot
        const shotPath = path.join(process.cwd(), `screenshot_step${stepNumber}.png`);
        (this.page || page).screenshot({ path: shotPath }).catch(() => {});
    }

    /**
     * Schedule all steps relative to the configured quota's window opening time
     */
    async scheduleAll(): Promise<void> {
        if (this.scheduled) {
            logger.warn('SCHEDULER', '⚠️ Already scheduled!');
            return;
        }

        const page = await this.ensurePage();
        if (!clockSync.isSynced()) {
            await clockSync.syncOnce();
        }

        // Resolve quota from config.json at schedule time (steps still refresh
        // their own config when they actually execute).
        const config = this.liveConfig();
        const base = getWindowStart(config);
        const window = quotaWindowOf(config);
        const tatkal = isTatkalQuota(config.journey.quota);
        const { key: flowKey, flow } = flowForQuota(config);

        // Use the remembered per-quota plan: GENERAL skips the review captcha;
        // TATKAL solves it before the review Continue.
        const steps: StepDef[] = stepsForFlow(config);

        // Clear existing timers
        this.cancelAll();
        this.scheduled = true;
        this.isRunning = false;

        // Auto-refresh step statuses for fresh start
        this.resetStepStates();
        this.scheduleLogStartIdx = logger.getEntries().length;

        // Warm up and maintain session heartbeat during pre-flight wait
        heartbeatKeeper.start(page);

        // Partition steps:
        // - Pre-flight steps (0 Login, 1 Fill Form, 2 Search) are time-anchored before window opening.
        // - Booking sprint steps (3 Book Now ➔ 4 Passengers ➔ 5 Next ➔ 7/6 Review ➔ 8 Payment)
        //   MUST run as a continuous, uninterrupted async waterfall chain starting at Book Now time!
        const preFlightSteps: StepDef[] = [];
        const sprintSteps: StepDef[] = [];

        for (const step of steps) {
            const stepNum = STEP_NUMBER[step.key];
            if (stepNum <= 2) {
                preFlightSteps.push(step);
            } else {
                sprintSteps.push(step);
            }
        }

        // 1. Schedule Pre-Flight Steps (0, 1, 2)
        for (const step of preFlightSteps) {
            const target = stepTime(config, step.offset, base);
            const timer = scheduleStep(target, step.label, async () => {
                const waitStart = Date.now();
                while (this.busyLabel) {
                    if (Date.now() - waitStart > 60000) {
                        logger.warn('SCHEDULER', `⏳ "${step.label}" skipped — waited 60s for "${this.busyLabel}"`);
                        return;
                    }
                    await new Promise(r => setTimeout(r, 200));
                }

                this.busyLabel = step.label;
                this.isRunning = true;
                const stepNum = STEP_NUMBER[step.key];
                if (stepNum >= 1) heartbeatKeeper.stop();
                this.stepStates[stepNum] = { status: 'running', startedAt: Date.now() };
                const start = Date.now();
                try {
                    if (stepNum > 0) await closeLoginDialog(page);
                    const resPage = await step.fn(page, this.liveConfig()) as any;
                    if (resPage && typeof resPage === 'object' && 'url' in resPage && resPage !== this.page) {
                        this.page = resPage;
                        this.attachPageDiagnostics(resPage);
                    }
                    this.stepStates[stepNum] = {
                        status: 'completed',
                        startedAt: start,
                        completedAt: Date.now(),
                        durationMs: Date.now() - start,
                    };
                } catch (err: any) {
                    this.stepStates[stepNum] = {
                        status: 'failed',
                        startedAt: start,
                        completedAt: Date.now(),
                        durationMs: Date.now() - start,
                        error: err?.message || String(err),
                    };
                    throw err;
                } finally {
                    this.busyLabel = null;
                    this.isRunning = false;
                }
            });
            if (timer) this.timers.push(timer);
        }

        // 2. Schedule Booking Sprint Waterfall (Steps 3 → 4 → 5 → 7/6 → 8)
        if (sprintSteps.length > 0) {
            const sprintTarget = stepTime(config, sprintSteps[0].offset, base);
            const sprintLabel = `Sprint (${sprintSteps.map(s => STEP_NUMBER[s.key]).join('→')})`;
            const timer = scheduleStep(sprintTarget, sprintLabel, async () => {
                await this.executeBookingSprint(sprintSteps, page);
            });
            if (timer) this.timers.push(timer);
        }

        // Log schedule summary
        const remaining = base.getTime() - clockSync.nowMs();
        logger.info('SCHEDULER', `🎟️  Quota: ${quotaSummary(config)}`);
        logger.info(
            'SCHEDULER',
            `🧠 Remembered ${flowKey} flow — order: ${flowOrderLabel(flow, key => STEP_NUMBER[key as StepKey])}`
        );
        if (tatkal) {
            logger.info('SCHEDULER', `⏰ ${steps.length} steps scheduled! ${window.label} opens in ${formatCountdown(remaining)}`);
        } else {
            logger.info('SCHEDULER', `⏰ ${steps.length} steps scheduled! GENERAL quota — first action in ${formatCountdown(remaining)}`);
        }
        logger.info('SCHEDULER', '─── Schedule (IRCTC Server Time IST) ───');
        for (const step of preFlightSteps) {
            const target = stepTime(config, step.offset, base);
            logger.info('SCHEDULER', `  ${step.label.padEnd(14)} → ${formatIstTime(target.getTime())} IST`);
        }
        if (sprintSteps.length > 0) {
            const sprintTarget = stepTime(config, sprintSteps[0].offset, base);
            const sprintLabel = `Sprint (${sprintSteps.map(s => STEP_NUMBER[s.key]).join('→')})`;
            logger.info('SCHEDULER', `  ${sprintLabel.padEnd(14)} → ${formatIstTime(sprintTarget.getTime())} IST (Waterfall Sprint)`);
        }
    }

    /**
     * Executes the booking sprint steps in a strict, continuous async waterfall chain.
     * Prevents race conditions, premature timeouts, and ensures Step 4 (Passengers)
     * runs immediately once Step 3 lands on psgninput.
     */
    private async executeBookingSprint(sprintSteps: StepDef[], page: Page): Promise<void> {
        heartbeatKeeper.stop();
        logger.step('SCHEDULER', `⚡ STARTING BOOKING SPRINT: ${sprintSteps.map(s => s.label).join(' ➔ ')}`);

        let curPage = page;
        this.isRunning = true;
        let sprintError: unknown = null;

        try {
            for (let i = 0; i < sprintSteps.length; i++) {
                const step = sprintSteps[i];
                const stepNum = STEP_NUMBER[step.key];

                // Wait if any prior action (e.g. search) is still completing
                const waitStart = Date.now();
                while (this.busyLabel) {
                    if (Date.now() - waitStart > 60000) {
                        throw new Error(`Sprint step "${step.label}" aborted: prior action "${this.busyLabel}" timed out`);
                    }
                    await new Promise(r => setTimeout(r, 100));
                }

                this.busyLabel = step.label;
                this.stepStates[stepNum] = { status: 'running', startedAt: Date.now() };
                logger.step('SCHEDULER', `▶ [SPRINT ${i + 1}/${sprintSteps.length}] EXECUTING: Step ${stepNum} (${step.label})`);

                const start = Date.now();
                try {
                    if (stepNum > 0) await closeLoginDialog(curPage);
                    const resPage = await step.fn(curPage, this.liveConfig()) as any;
                    if (resPage && typeof resPage === 'object' && 'url' in resPage) {
                        if (resPage !== this.page) {
                            this.page = resPage;
                            this.attachPageDiagnostics(resPage);
                        }
                        curPage = resPage;
                    }
                    this.stepStates[stepNum] = {
                        status: 'completed',
                        startedAt: start,
                        completedAt: Date.now(),
                        durationMs: Date.now() - start,
                    };
                    logger.step('SCHEDULER', `✅ Step ${stepNum} (${step.label}) completed in ${Date.now() - start}ms`);
                } catch (err: any) {
                    this.stepStates[stepNum] = {
                        status: 'failed',
                        startedAt: start,
                        completedAt: Date.now(),
                        durationMs: Date.now() - start,
                        error: err?.message || String(err),
                    };
                    logger.error('SCHEDULER', `❌ Sprint Step ${stepNum} (${step.label}) failed after ${Date.now() - start}ms: ${err?.message || err}`);
                    throw err; // Stop subsequent sprint steps
                } finally {
                    this.busyLabel = null;
                }
            }
            logger.step('SCHEDULER', `🎉 Booking sprint completed all ${sprintSteps.length} steps!`);
        } catch (err) {
            sprintError = err;
            throw err;
        } finally {
            this.isRunning = false;
            this.scheduled = false;
            const entries = logger.getEntries();
            const runEntries = entries.length >= this.scheduleLogStartIdx
                ? entries.slice(this.scheduleLogStartIdx)
                : entries;
            recordRunTelemetry({
                mode: 'scheduled-sprint',
                config: this.liveConfig(),
                stepStates: { ...this.stepStates },
                clockStats: clockSync.getStats(),
                entries: runEntries,
                error: sprintError,
            });
        }
    }

    /**
     * Cancel all scheduled steps
     */
    cancelAll(): void {
        heartbeatKeeper.stop();
        this.timers.forEach(t => t.cancel());
        this.timers = [];
        this.isRunning = false;
        this.scheduled = false;
        this.busyLabel = null;
        // On cancel, mark running steps as idle
        for (let i = 0; i <= 8; i++) {
            if (this.stepStates[i]?.status === 'running') {
                this.stepStates[i] = { status: 'idle' };
            }
        }
        logger.info('SCHEDULER', '❌ All schedules cancelled');
    }

    /**
     * Start countdown display (logs remaining time every second)
     */
    startCountdown(): NodeJS.Timeout {
        let ticks = 0;
        return setInterval(() => {
            // Re-read quota/class from disk every ~2s so a config change is
            // reflected in the countdown without restarting.
            if (++ticks % 20 === 0) this.liveConfig();

            const window = quotaWindowOf(this.config);
            const base = getWindowStart(this.config);
            const remaining = base.getTime() - clockSync.nowMs();

            if (remaining > 0) {
                process.stdout.write(`\r⏰ ${window.label} opens in: ${formatCountdown(remaining)}  `);
            } else {
                process.stdout.write(`\r🔴 ${window.label} WINDOW OPEN!                      `);
            }
        }, 100);
    }

    /**
     * Run all steps sequentially (for testing without scheduler)
     */
    async runAll(): Promise<void> {
        if (this.busyLabel) {
            logger.warn('PIPELINE', `⏳ Full run ignored — "${this.busyLabel}" is still running`);
            return;
        }

        if (this.mode === 'manual') {
            logger.info('PIPELINE', '👤 Manual Assist Mode active — auto-clicks skipped. Please perform steps directly on IRCTC in Chrome; progress is tracked live below.');
            return;
        }

        this.busyLabel = 'full pipeline';
        logger.section('Full pipeline');

        // Auto-refresh step statuses for fresh start
        this.resetStepStates();
        const runLogStartIdx = logger.getEntries().length;
        let runError: unknown = null;

        try {
            const page = await this.ensurePage();
            if (!clockSync.isSynced()) {
                await clockSync.syncOnce();
            }

            // If starting fresh full run and on error page or deep in previous flow, reset to train-search
            if (page.url().includes('/nget/error') || page.url().includes('/booking/psgninput') || page.url().includes('/booking/reviewBooking')) {
                logger.info('PIPELINE', `Navigating to search page for fresh run (was at ${page.url()})`);
                await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 30000 }).catch(() => {});
                await page.waitForTimeout(1000);
            }

            const steps = stepsForFlow(this.liveConfig());
            const { key: flowKey, flow } = flowForQuota(this.liveConfig());
            logger.info(
                'PIPELINE',
                `🎯 Flow in config: ${flowKey} (Using isolated ${flowKey === 'TATKAL' ? 'Tatkal' : 'General'} step pipeline)`
            );
            logger.info(
                'PIPELINE',
                `🧠 Step order for ${flowKey}: ${flowOrderLabel(flow, key => STEP_NUMBER[key as StepKey])}`
            );

            for (const step of steps) {
                // Each step reads config.json fresh, so quota/passenger edits made
                // mid-run apply to the remaining steps.
                const live = this.liveConfig();
                const number = STEP_NUMBER[step.key];
                this.stepStates[number] = { status: 'running', startedAt: Date.now() };
                logger.step('PIPELINE', `━━━ Step ${number}: ${STEP_LABEL[step.key]} ━━━`);
                logger.info('PIPELINE', `🎟️  ${quotaSummary(live)}`);
                const start = Date.now();
                try {
                    if (number > 0) await closeLoginDialog(page);
                    const resPage = await step.fn(page, live) as any;
                    if (resPage && typeof resPage === 'object' && 'url' in resPage && resPage !== this.page) {
                        this.page = resPage;
                        this.attachPageDiagnostics(resPage);
                    }
                    this.stepStates[number] = {
                        status: 'completed',
                        startedAt: start,
                        completedAt: Date.now(),
                        durationMs: Date.now() - start,
                    };
                    logger.step('PIPELINE', `✅ Step ${number} (${STEP_LABEL[step.key]}) done in ${Date.now() - start}ms`);
                } catch (err: any) {
                    this.stepStates[number] = {
                        status: 'failed',
                        startedAt: start,
                        completedAt: Date.now(),
                        durationMs: Date.now() - start,
                        error: err?.message || String(err),
                    };
                    logger.error('PIPELINE', `❌ Step ${number} (${STEP_LABEL[step.key]}) failed after ${Date.now() - start}ms`, err);
                    throw err;
                }
            }
        } catch (err) {
            runError = err;
            throw err;
        } finally {
            this.busyLabel = null;
            const entries = logger.getEntries();
            const runEntries = entries.length >= runLogStartIdx
                ? entries.slice(runLogStartIdx)
                : entries;
            recordRunTelemetry({
                mode: 'run-all',
                config: this.liveConfig(),
                stepStates: { ...this.stepStates },
                clockStats: clockSync.getStats(),
                entries: runEntries,
                error: runError,
            });
        }
    }

    /**
     * Cleanup resources
     */
    async destroy(): Promise<void> {
        this.cancelAll();
        await terminateTesseract();

        // In attach mode the window belongs to the user (it holds their session);
        // just disconnect instead of closing their tab/browser.
        if ((this.config.browser.cdpUrl || '').trim().length > 0) {
            this.page = null;
            this.context = null;
            if (this.browser) await this.browser.close().catch(() => {});
            this.browser = null;
            return;
        }

        if (this.page) await this.page.close().catch(() => {});
        if (this.context) await this.context.close().catch(() => {});
        if (this.browser) await this.browser.close().catch(() => {});
        logger.info('PIPELINE', '🧹 Cleaned up');
    }

    /**
     * Get the page instance for external use
     */
    getPage(): Page | null {
        if (this.context) {
            const openPages = this.context.pages().filter(p => !p.isClosed());
            if (openPages.length > 0) {
                if (!this.page || this.page.isClosed()) {
                    this.page = openPages[openPages.length - 1];
                }
            }
        }
        return this.page;
    }
}

// ══════════════════════════════════════════════════════════════
//  CLI MODE — Run directly with `ts-node src/engine/pipeline.ts`
// ══════════════════════════════════════════════════════════════
if (require.main === module) {
    (async () => {
        console.log('╔══════════════════════════════════════════════╗');
        console.log('║   ⚡ IRCTC TATKAL FAST — Booking Engine     ║');
        console.log('╚══════════════════════════════════════════════╝');
        console.log();

        const pipeline = new BookingPipeline();

        // Parse CLI args
        const args = process.argv.slice(2);
        const mode = args[0] || 'schedule';

        try {
            await pipeline.init();

            if (mode === 'schedule') {
                // Scheduled mode — wait for the configured quota window
                const countdown = pipeline.startCountdown();
                await pipeline.scheduleAll();

                // Keep process alive
                process.on('SIGINT', async () => {
                    clearInterval(countdown);
                    await pipeline.destroy();
                    process.exit(0);
                });

            } else if (mode === 'run') {
                // Immediate sequential run (for testing)
                await pipeline.runAll();
                await pipeline.destroy();

            } else if (mode === 'step') {
                // Run a single step
                const stepNum = parseInt(args[1] || '0', 10);
                await pipeline.runStep(stepNum);
                // Keep browser open for inspection
                console.log('\nStep complete. Press Ctrl+C to exit.');
                process.on('SIGINT', async () => {
                    await pipeline.destroy();
                    process.exit(0);
                });

            } else {
                console.log('Usage:');
                console.log('  ts-node pipeline.ts schedule    — Wait and run at Tatkal time');
                console.log('  ts-node pipeline.ts run         — Run all steps immediately');
                console.log('  ts-node pipeline.ts step <N>    — Run step N (0-7)');
                await pipeline.destroy();
            }
        } catch (err) {
            logger.error('MAIN', 'Fatal error', err);
            await pipeline.destroy();
            process.exit(1);
        }
    })();
}
