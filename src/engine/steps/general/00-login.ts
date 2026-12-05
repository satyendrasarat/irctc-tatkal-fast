// ══════════════════════════════════════════════════════════════
//  STEP 0 — LOGIN
//  Blazing fast credential injection & CAPTCHA solving
//  + precise IRCTC rejection detection and manual-login fallback
// ══════════════════════════════════════════════════════════════

import { Locator, Page, Response } from 'playwright';
import { AppConfig } from '../../../config/config-schema';
import { CSS } from '../../selectors';
import { humanSleep, dismissModals } from '../../anti-detect';
import { solveCaptcha, getCaptchaBase64 } from '../../captcha-solver';
import { logger } from '../../../utils/logger';

const HOME_URL = 'https://www.irctc.co.in/nget/train-search';

/** How long to wait for a session after clicking SIGN IN automatically. */
const AUTO_LOGIN_WAIT_MS = 12000;

/** Default manual-login wait (config.login.manualLoginTimeoutSec overrides). */
const DEFAULT_MANUAL_TIMEOUT_SEC = 180;

interface AuthWatch {
    seen: boolean;
    status: number | null;
    body: string;
    dispose(): void;
}

/**
 * Watch the login auth call so a rejection can be reported exactly
 * (e.g. HTTP 510 "Unable to Process Request").
 */
function watchAuth(page: Page): AuthWatch {
    const state: AuthWatch = {
        seen: false,
        status: null,
        body: '',
        dispose: () => page.off('response', onResponse),
    };

    const onResponse = (res: Response) => {
        if (!res.url().includes('/authprovider/webtoken')) return;
        state.seen = true;
        state.status = res.status();
        res.text()
            .then(t => { state.body = t.replace(/\s+/g, ' ').trim().slice(0, 240); })
            .catch(() => {});
    };

    page.on('response', onResponse);
    return state;
}

/**
 * True when the header shows a logged-in account.
 *
 * Checks:
 * 1. Configured username in header text (e.g. "poojasarat")
 * 2. Real account indicators: Logout, Welcome <Name>, Hi <Name>
 * 3. Header showing "MY ACCOUNT" with no visible "LOGIN / REGISTER" link
 */
async function isLoggedIn(page: Page, username?: string): Promise<boolean> {
    return page.evaluate((uname) => {
        const norm = (s: string) => (s || '').replace(/\s+/g, ' ').trim();
        const visible = (el: Element) => {
            const h = el as HTMLElement;
            const style = getComputedStyle(h);
            return h.getClientRects().length > 0 && style.visibility !== 'hidden' && style.display !== 'none';
        };

        // 1. If username appears anywhere in header / navigation / body greeting
        if (uname) {
            const u = uname.toLowerCase().trim();
            const header = document.querySelector('app-header, header, .header, nav, .h_head1, .h_head2');
            if (header && (header as HTMLElement).innerText?.toLowerCase().includes(u)) {
                return true;
            }
            if (document.body && document.body.innerText?.toLowerCase().includes(`(${u})`)) {
                return true;
            }
        }

        // 2. Direct logout link or button
        const hasLogout = [...document.querySelectorAll('a, button, span, li, div')].some(el => {
            if (!visible(el)) return false;
            const t = norm(el.textContent || '');
            return /^(log\s*out|logout|sign out)$/i.test(t);
        });
        if (hasLogout) return true;

        // 3. Header text starting with "Welcome <User>" (ignoring language modal "Welcome to IRCTC")
        const hasWelcome = [...document.querySelectorAll('a, button, span, li, div, strong, b, label, h6')].some(el => {
            if (!visible(el)) return false;
            const t = norm(el.textContent || '');
            if (/^welcome\s+to\s+irctc/i.test(t)) return false;
            if (/^welcome\s+[a-z]/i.test(t) && !t.includes('Welcome to')) return true;
            if (/^hi[,\s]+[a-z]/i.test(t) && t.length <= 48) return true;
            return false;
        });
        if (hasWelcome) return true;

        // 4. "MY ACCOUNT" present and NO visible "LOGIN / REGISTER" link
        const hasLogin = [...document.querySelectorAll('a, button, span')].some(el =>
            visible(el) && /^login\s*\/?\s*register$/i.test(norm(el.textContent || ''))
        );
        const hasMyAccount = [...document.querySelectorAll('a, button, span')].some(el =>
            visible(el) && /my\s*account/i.test(norm(el.textContent || ''))
        );
        if (!hasLogin && hasMyAccount) return true;

        return false;
    }, username).catch(() => false);
}

/** Click the welcome dialog's English button when it appears. */
async function selectEnglish(page: Page): Promise<boolean> {
    return page
        .evaluate(() => {
            const isVisible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
            const english = ([...document.querySelectorAll('button, a, span')] as HTMLElement[])
                .filter(el => /^english$/i.test((el.textContent || '').trim()) && isVisible(el));
            if (!english.length) return false;
            english[english.length - 1].click();
            return true;
        })
        .catch(() => false);
}

/** Poll until the session is confirmed or the timeout expires. */
async function waitForSession(
    page: Page,
    timeoutMs: number,
    tag = 'LOGIN',
    progress = true,
    username?: string
): Promise<boolean> {
    const start = Date.now();
    let lastLog = 0;
    let clearedPrompt = false;

    while (Date.now() - start < timeoutMs) {
        // The welcome/language dialog can appear well after the load and its
        // mask holds the header at "LOGIN / REGISTER" until a language is
        // chosen. Click English as soon as it shows up.
        if (await selectEnglish(page)) {
            if (!clearedPrompt) {
                logger.info(tag, 'Welcome dialog detected — selected English');
                clearedPrompt = true;
            }
            await page.waitForTimeout(1200);
        }

        if (await isLoggedIn(page, username)) return true;

        const elapsed = Date.now() - start;
        if (progress && elapsed - lastLog >= 15000) {
            lastLog = elapsed;
            logger.info(tag, `… still waiting for login (${Math.round(elapsed / 1000)}s/${Math.round(timeoutMs / 1000)}s)`);
        }
        await page.waitForTimeout(1000);
    }

    return isLoggedIn(page, username);
}

/**
 * Wait for the automatic sign-in to resolve. Returns as soon as either the
 * header shows a session or the auth endpoint answers with an error, so a
 * rejection does not waste the full timeout.
 */
async function waitForLoginOutcome(
    page: Page,
    auth: AuthWatch,
    timeoutMs: number
): Promise<'session' | 'rejected' | 'timeout'> {
    const start = Date.now();

    while (Date.now() - start < timeoutMs) {
        // A rejection response wins over the optimistic header state: IRCTC
        // updates the header before/while the auth call is still failing.
        if (auth.status !== null && auth.status >= 400) {
            await page.waitForTimeout(700); // let the error surface on screen
            return 'rejected';
        }

        if (await isLoggedIn(page)) {
            // Settle: a 510 can arrive a moment after the header changes.
            await page.waitForTimeout(2000);
            if (auth.status !== null && auth.status >= 400) return 'rejected';
            if (await isLoggedIn(page)) return 'session';
        }

        await page.waitForTimeout(500);
    }

    return (await isLoggedIn(page)) ? 'session' : 'timeout';
}

/**
 * Wait for the user to finish logging in inside the open browser window.
 * This is the fallback when IRCTC rejects the automated sign-in.
 */
async function waitForManualLogin(
    page: Page,
    config: AppConfig,
    reason: string,
    prefill?: boolean
): Promise<void> {
    // If the session is already active in the header, skip manual wait entirely
    if (await isLoggedIn(page, config.login.username)) {
        logger.step('LOGIN', '✅ Already logged in (session detected in header)');
        return;
    }

    const seconds = config.login.manualLoginTimeoutSec ?? DEFAULT_MANUAL_TIMEOUT_SEC;
    const attached = (config.browser.cdpUrl || '').trim().length > 0;

    if (config.browser.headless) {
        logger.error(
            'LOGIN',
            '❌ Manual login needed, but the browser is headless. Set "browser.headless": false in config.json, then run Step 0 again.'
        );
        throw new Error(`Login failed: ${reason}`);
    }

    logger.warn('LOGIN', `🔐 ${reason}`);

    // In attach mode the page belongs to the user's own Chrome, so do not
    // reload/type into it unless the automated attempt already broke the page
    // (then prefilling is the fastest way to unblock a manual sign-in).
    const shouldPrefill = prefill ?? !attached;
    if (shouldPrefill) {
        // Put the login form back on screen (the 510 response replaces the page)
        // and prefill it so only SIGN IN (+ captcha) is left for the user.
        await prepareManualLogin(page, config);
    }

    // Recheck after modal prep
    if (await isLoggedIn(page, config.login.username)) {
        logger.step('LOGIN', '✅ Already logged in (session detected in header)');
        return;
    }

    logger.warn(
        'LOGIN',
        attached
            ? `👉 Sign in to IRCTC in your Chrome window (username "${config.login.username}"), ` +
              `if you are not signed in already. Waiting up to ${seconds}s…`
            : `👉 Sign in manually in the opened Chromium window (username "${config.login.username}"). ` +
              `Waiting up to ${seconds}s for the session…`
    );

    const ok = await waitForSession(page, seconds * 1000, 'LOGIN', true, config.login.username);
    if (!ok) {
        throw new Error(
            `Login not completed within ${seconds}s. Sign in ` +
            (attached ? 'in your Chrome window (npm run chrome)' : 'manually in the browser window') +
            `, or raise "login.manualLoginTimeoutSec" in config.json. (${reason})`
        );
    }

    logger.step('LOGIN', '✅ Manual login detected — continuing');
    if (!(await refreshSession(page, config.login.username))) {
        throw new Error(
            'IRCTC dropped the session on the page reload after the manual sign-in. ' +
            'Sign in again (make sure the account is not active on another device), then retry.'
        );
    }
}

/** Summarise what IRCTC said on-screen (login errors, captcha prompts). */
async function readOnScreenError(page: Page): Promise<string> {
    return page.evaluate(() => {
        const nodes = [...document.querySelectorAll(
            '.p-message, .ui-message, .p-toast-message, .error, .error-message, app-login small, app-login label'
        )] as HTMLElement[];
        const text = nodes
            .filter(n => n.getClientRects().length > 0)
            .map(n => (n.innerText || '').trim())
            .filter(Boolean)
            .join(' | ');
        return (text || (document.body.innerText || '')).replace(/\s+/g, ' ').trim().slice(0, 240);
    }).catch(() => '');
}

/** First VISIBLE match for a selector (IRCTC keeps hidden desktop/mobile copies). */
async function firstVisible(page: Page, selector: string): Promise<Locator | null> {
    const matches = page.locator(selector);
    const count = await matches.count().catch(() => 0);

    for (let i = 0; i < count; i++) {
        const candidate = matches.nth(i);
        if (await candidate.isVisible().catch(() => false)) return candidate;
    }
    return null;
}

/**
 * Wait for a visible form field. The login dialog is lazy-loaded (first open can
 * take >15s on a cold start), so this waits and reports how many nodes matched.
 */
async function waitForVisibleField(
    page: Page,
    selector: string,
    timeoutMs: number,
    label: string
): Promise<Locator> {
    const deadline = Date.now() + timeoutMs;

    while (Date.now() < deadline) {
        const field = await firstVisible(page, selector);
        if (field) return field;
        await page.waitForTimeout(500);
    }

    const total = await page.locator(selector).count().catch(() => 0);
    throw new Error(
        `${label} field not found after opening the login dialog ` +
        `(${total} match(es), none visible)`
    );
}

/** Fill a field that exists in several copies, using the visible one. */
async function fillVisible(page: Page, selector: string, value: string): Promise<boolean> {
    const field = await firstVisible(page, selector);
    if (!field) return false;
    await field.fill(value);
    return true;
}

/** Open the IRCTC login dialog ("LOGIN / REGISTER" link). */
async function openLoginDialog(page: Page, config: AppConfig): Promise<void> {
    // The welcome/language dialog can appear up to ~15s after the page loads and
    // its mask swallows the login click. Clear overlays first.
    await dismissModals(page, 2000);

    // If already logged in, do not attempt to click "LOGIN / REGISTER"
    if (await isLoggedIn(page, config.login.username)) {
        logger.step('LOGIN', '✅ Already logged in (session detected in header)');
        return;
    }

    // Already open? Do not click again
    if (await firstVisible(page, CSS.USERNAME_INPUT)) return;

    const clickLoginLink = async (): Promise<boolean> => {
        if (await firstVisible(page, CSS.USERNAME_INPUT)) return true;

        // 1. Direct DOM click: triggers Angular handler even if desktop header is hidden by CSS media query
        const domClicked = await page.evaluate(() => {
            const btn = document.querySelector<HTMLElement>('a.loginText, a[aria-label*="Login in application"], a[aria-label*="Login"]');
            if (btn) {
                btn.click();
                return true;
            }
            const fallback = ([...document.querySelectorAll('a, button, span')] as HTMLElement[])
                .find(el => /login\s*\/?\s*register/i.test((el.textContent || '').trim()));
            if (fallback) {
                fallback.click();
                return true;
            }
            const userIcon = document.querySelector<HTMLElement>('.h_menu_drop_button .fa-user, .moblogo .fa-user');
            if (userIcon) {
                userIcon.click();
                return true;
            }
            return false;
        }).catch(() => false);

        if (domClicked) {
            for (let i = 0; i < 20; i++) {
                if (await firstVisible(page, CSS.USERNAME_INPUT)) return true;
                await page.waitForTimeout(200);
            }
        }

        // 2. Fallback: Playwright locator force click
        try {
            const loginLink = page
                .locator('a.loginText, button.loginText, a[aria-label*="Login"], a:has-text("LOGIN"), button:has-text("LOGIN")')
                .first();
            await loginLink.click({ force: true, timeout: 3000 });
            for (let i = 0; i < 15; i++) {
                if (await firstVisible(page, CSS.USERNAME_INPUT)) return true;
                await page.waitForTimeout(200);
            }
            return true;
        } catch {
            return (await firstVisible(page, CSS.USERNAME_INPUT)) !== null;
        }
    };

    if (!(await clickLoginLink())) {
        if (await isLoggedIn(page, config.login.username)) {
            logger.step('LOGIN', '✅ Already logged in (session detected in header)');
            return;
        }
        throw new Error('Login button ("LOGIN / REGISTER") not found');
    }

    logger.step('LOGIN', 'Login modal opened');
    await humanSleep(500, config.humanize);

    // The link can also toggle an already-open dialog closed; give the form a
    // moment and click once more if it is not there.
    await page.waitForTimeout(800);
    if (!(await firstVisible(page, CSS.USERNAME_INPUT))) {
        if (await isLoggedIn(page, config.login.username)) {
            logger.step('LOGIN', '✅ Already logged in (session detected in header)');
            return;
        }
        logger.info('LOGIN', 'Login form not visible yet — clearing overlays and reopening the dialog');
        await dismissModals(page, 2000);
        await clickLoginLink();
    }
}

/** Make sure the login form is on screen, prefilled, ready for a manual click. */
async function prepareManualLogin(page: Page, config: AppConfig): Promise<void> {
    const formVisible = (await firstVisible(page, CSS.USERNAME_INPUT)) !== null;

    if (!formVisible) {
        // The 510 rejection replaces the page with an error view, so go back to
        // the search page before handing over to the user.
        logger.info('LOGIN', '↻ Opening the IRCTC login form for manual sign-in…');
        await reloadHome(page);
        try {
            await openLoginDialog(page, config);
        } catch (e) {
            logger.warn('LOGIN', `Could not open the login dialog automatically (${e}). Use "LOGIN / REGISTER" in the browser window.`);
            return;
        }
    }

    // Prefill so the user only has to click SIGN IN (plus the captcha, if shown).
    try {
        await waitForVisibleField(page, CSS.USERNAME_INPUT, 30000, 'Username');
        await fillVisible(page, CSS.USERNAME_INPUT, config.login.username);
        await fillVisible(page, CSS.PASSWORD_INPUT, config.login.password);
        logger.info('LOGIN', 'Username and password prefilled — click SIGN IN (solve the captcha if one appears).');
    } catch {}
}

/** Open the login dialog, fill credentials and (if shown) solve the captcha. */
async function submitLoginForm(page: Page, config: AppConfig): Promise<void> {
    await openLoginDialog(page, config);

    // Username (IRCTC uses formcontrolname="userid"; the dialog is lazy-loaded).
    // If the form does not materialise, reload once — the header link can also
    // toggle an already-open dialog shut, which leaves no fields in the DOM.
    let userInput: Locator;
    try {
        userInput = await waitForVisibleField(page, CSS.USERNAME_INPUT, 12000, 'Username');
    } catch (e) {
        logger.warn('LOGIN', `${e} — reloading the page once and retrying`);
        await reloadHome(page);
        await openLoginDialog(page, config);
        userInput = await waitForVisibleField(page, CSS.USERNAME_INPUT, 30000, 'Username');
    }
    await userInput.fill(config.login.username);
    logger.step('LOGIN', `Username entered: ${config.login.username}`);

    // Password
    const passInput = await waitForVisibleField(page, CSS.PASSWORD_INPUT, 8000, 'Password');
    await passInput.fill(config.login.password);
    logger.step('LOGIN', 'Password entered');

    // Login CAPTCHA (may load slightly after the credentials — often absent)
    try {
        const captchaImg = await firstVisible(page, CSS.LOGIN_CAPTCHA_IMG);
        if (!captchaImg) throw new Error('no captcha');
        const base64 = await getCaptchaBase64(page, CSS.LOGIN_CAPTCHA_IMG);
        if (base64) {
            logger.step('LOGIN', 'Solving login captcha via Tesseract...');
            const answer = await solveCaptcha(base64, config.captcha);
            const capInput = (await firstVisible(page, CSS.LOGIN_CAPTCHA_INPUT)) ?? page.locator(CSS.LOGIN_CAPTCHA_INPUT).first();
            await capInput.fill(answer);
            logger.step('LOGIN', `Captcha filled: "${answer}"`);
            await humanSleep(200, config.humanize);
        }
    } catch {
        logger.info('LOGIN', 'No login captcha shown — continuing');
    }

    // Sign In (must be the dialog's button, not the search form's submit)
    const signBtn = (await firstVisible(page, CSS.LOGIN_SUBMIT)) ?? page.locator(CSS.LOGIN_SUBMIT).first();
    await signBtn.click({ force: true, timeout: 8000 });
}

/**
 * Confirm the session is alive after a sign-in, and optionally reload.
 *
 * IRCTC stores auth tokens in sessionStorage (tab-scoped). A page.goto()
 * in CDP-attach mode navigates the SAME tab, which preserves sessionStorage
 * — BUT IRCTC's server sometimes invalidates the token between the sign-in
 * response and the reload request (single-session policy, duplicate-session
 * protection). Therefore:
 *
 *  • If the session is already visible AND we are already on train-search,
 *    skip the reload — the SPA is already bootstrapped with the new session.
 *  • If we must reload, use location.replace() inside the page so the
 *    navigation is treated as an in-tab SPA transition rather than a new
 *    CDP-originated navigation, which preserves sessionStorage better.
 */
async function refreshSession(page: Page, username?: string): Promise<boolean> {
    // 1. Confirm the session is live right now (no reload yet).
    logger.step('LOGIN', '⏳ Confirming the session in the page header…');
    const alreadyOk = await waitForSession(page, 30000, 'LOGIN', false, username);

    const onSearchPage = page.url().includes('/nget/train-search');

    if (alreadyOk && onSearchPage) {
        // Session is confirmed and we are already on the right page.
        // No reload needed — avoids the sessionStorage wipe.
        logger.step('LOGIN', '✅ Session confirmed — skipping reload (already on train-search)');
        await dismissModals(page, 200);
        return true;
    }

    if (alreadyOk) {
        logger.step('LOGIN', '✅ Session is active');
    } else {
        logger.warn('LOGIN', 'Session not yet visible — will reload once');
    }

    // 2. Navigate using in-page location.replace so sessionStorage is kept.
    //    page.goto() over CDP resets the browsing context on some Chrome builds.
    logger.step('LOGIN', '↻ Reloading the search page so the app starts with the new session…');
    await page.evaluate((url) => { window.location.replace(url); }, HOME_URL).catch(() => {});

    // Wait for the DOM to settle after the in-page navigation.
    await page.waitForSelector('input#origin, a.loginText', { timeout: 30000 }).catch(() => {});
    await dismissModals(page, 5000);

    const ok = await waitForSession(page, 30000, 'LOGIN', false, username);
    if (ok) logger.step('LOGIN', '✅ Session is active after reload');
    else logger.error('LOGIN', '❌ IRCTC did not keep the session after the reload — sign-in was not persisted');
    return ok;
}

/** Reload the IRCTC home page (used once after a transient rejection). */
async function reloadHome(page: Page): Promise<void> {
    await page.goto(HOME_URL, { waitUntil: 'domcontentloaded', timeout: 35000 }).catch(() => {});
    await page.waitForSelector('a.loginText, input#origin', { timeout: 25000 }).catch(() => {});
    await dismissModals(page, 5000);
}

export async function stepLogin(page: Page, config: AppConfig): Promise<void> {
    const t0 = Date.now();
    const attached = (config.browser.cdpUrl || '').trim().length > 0;
    logger.step('LOGIN', 'Starting login...');

    // Welcome/language dialog can appear late — clear it (and overlays) first.
    await dismissModals(page, 200);

    // 1. Already logged in? (reuse the session — no submit needed)
    if (await isLoggedIn(page, config.login.username)) {
        logger.step('LOGIN', '✅ Already logged in');

        // In attach mode the tab may have been signed in after it loaded, which
        // leaves the Angular app holding a pre-login page token. Reload once so
        // the first Search cannot be rejected with "Please Try again".
        if ((config.browser.cdpUrl || '').trim().length > 0) {
            await refreshSession(page, config.login.username);
        }
        return;
    }

    // 2. Manual-only mode
    if (!config.login.autoLogin) {
        await waitForManualLogin(page, config, 'Automatic login is disabled ("login.autoLogin": false).');
        return;
    }

    // Attach mode still tries the automated submit first (same credentials, real
    // Chrome window); if IRCTC rejects it, the manual fallback takes over.
    if (attached) {
        logger.info(
            'LOGIN',
            '🔌 Attached to your Chrome — attempting the automated sign-in ' +
            '(manual sign-in is the fallback if IRCTC rejects it).'
        );
    }

    const auth = watchAuth(page);
    let rejection = '';

    try {
        // 3. First automatic attempt
        await submitLoginForm(page, config);
        logger.step('LOGIN', `Sign In clicked in ${Date.now() - t0}ms`);

        let outcome = await waitForLoginOutcome(page, auth, AUTO_LOGIN_WAIT_MS);
        if (outcome === 'session') {
            logger.step('LOGIN', `✅ Login verified successfully in ${Date.now() - t0}ms!`);
            if (await refreshSession(page)) return;

            await waitForManualLogin(
                page,
                config,
                'IRCTC accepted the sign-in but the session did not survive a page reload.',
                true
            );
            return;
        }

        // 4. Diagnose the rejection precisely
        if (outcome === 'rejected' && auth.status !== null) {
            const status = auth.status;
            const is510 = status === 510 || /unable to process request/i.test(auth.body);
            rejection =
                `IRCTC rejected the sign-in (HTTP ${status}` +
                `${is510 ? ' "Unable to Process Request"' : ''} from /authprovider/webtoken). ` +
                (is510
                    ? 'This is a server-side rejection — it happens with valid credentials and without a captcha '
                      + '(bot protection / duplicate-session check), not a form or captcha error.'
                    : 'The credentials or session were not accepted.');

            logger.error('LOGIN', `❌ ${rejection}`);
            if (auth.body) logger.error('LOGIN', `IRCTC response: ${auth.body}`);

            // One reload + retry for 5xx: a stale session/uid can cause it.
            if (status >= 500) {
                logger.warn('LOGIN', '↻ Reloading IRCTC and retrying sign-in once…');
                await reloadHome(page);

                auth.status = null;
                auth.body = '';
                auth.seen = false;

                await submitLoginForm(page, config);
                outcome = await waitForLoginOutcome(page, auth, AUTO_LOGIN_WAIT_MS);

                if (outcome === 'session') {
                    logger.step('LOGIN', `✅ Login verified on retry in ${Date.now() - t0}ms!`);
                    if (await refreshSession(page)) return;

                    await waitForManualLogin(
                        page,
                        config,
                        'IRCTC accepted the sign-in but the session did not survive a page reload.',
                        true
                    );
                    return;
                }
                if (auth.status !== null && auth.status >= 400) {
                    rejection += ` Retry also failed (HTTP ${auth.status}).`;
                } else if (outcome === 'timeout') {
                    rejection += ' No session appeared after the retry.';
                }
            }
        } else {
            const onScreen = await readOnScreenError(page);
            rejection = onScreen
                ? `Login was not confirmed. IRCTC says: "${onScreen}"`
                : 'Login was not confirmed — no session appeared after SIGN IN.';
            logger.error('LOGIN', `❌ ${rejection}`);
        }
    } catch (e) {
        // Page/DOM trouble while submitting — still offer the manual path.
        rejection = `Automatic login could not be completed: ${e}`;
        logger.error('LOGIN', `❌ ${rejection}`);
    } finally {
        auth.dispose();
    }

    // 5. Fall back to a manual sign-in in the open browser window.
    //    The rejection replaced the page, so reload and prefill it — in attach
    //    mode too, otherwise the user gets an unusable error screen.
    await waitForManualLogin(page, config, rejection, true);
}
