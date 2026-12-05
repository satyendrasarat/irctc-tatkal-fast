// ══════════════════════════════════════════════════════════════
//  STEP 5 — PAYMENT MODE + CONTINUE TO REVIEW
//  IRCTC's passenger page has two Continue buttons (desktop + mobile) and the
//  payment mode must be chosen before Continue does anything. The previous
//  "click the first button whose text matches" approach hit the hidden mobile
//  button, so the page never advanced.
// ══════════════════════════════════════════════════════════════

import { Locator, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { AppConfig, PaymentProvider, TimingProfile } from '../../../config/config-schema';
import { logger } from '../../../utils/logger';
import { dismissModals } from '../../anti-detect';
import { isSessionErrorPage, reopenSearchPage } from '../../session-guard';

/** Wait this long for the review page after clicking Continue.
 *  IRCTC's review page is served by a slow upstream gateway; 90s gives
 *  the server ample time to complete the transaction validation. */
const NAV_TIMEOUT_MS = 90000;

/** True for the passenger-details page. */
function onPassengerPage(page: Page): boolean {
    return /\/booking\/psgninput/i.test(page.url());
}

/**
 * Pick Payment Mode on Passenger page (Step 5):
 * - If provider === 'IPAY_UPI' or 'IRCTC_EWALLET':
 *   Select Option 1: "Pay through Credit & Debit Cards / Net Banking / Wallets / EMI / UPI_CC / UPI_CL / Rewards and Others" (paymentType=1) -> tr[1]
 * - If provider === 'PAYTM_UPI':
 *   Select Option 2: "Pay through BHIM/UPI" (paymentType=2) -> tr[2]
 */
async function selectPaymentMode(
    page: Page,
    provider: PaymentProvider = 'PAYTM_UPI',
    timingProfile: TimingProfile = 'OPTION_1_DEFAULT'
): Promise<void> {
    const isTurbo = timingProfile === 'OPTION_2_TURBO_10S';
    const isOption1 = provider === 'IPAY_UPI' || provider === 'IRCTC_EWALLET';
    const targetValue = isOption1 ? '1' : '2';
    const rowNum = isOption1 ? 1 : 2;
    const labelPattern = isOption1
        ? /Credit & Debit Cards|Wallets/i
        : /BHIM\s*\/?\s*UPI/i;
    const modeName = isOption1
        ? (provider === 'IRCTC_EWALLET' ? 'Pay through Wallets / Cards (Option 1)' : 'Pay through Credit & Debit Cards / Net Banking / Wallets (Option 1)')
        : 'Pay through BHIM/UPI (Option 2)';

    logger.step('NEXT', `Selecting "${modeName}" [paymentType=${targetValue}, row=${rowNum}] (${isTurbo ? '⚡ Turbo 10s' : 'Standard Safe'})…`);

    const isSelected = async (): Promise<boolean> => {
        return page.evaluate(({ val, isOpt1 }) => {
            const input = document.querySelector(`input[name="paymentType"][value="${val}"]`) as HTMLInputElement | null;
            if (input && input.checked) return true;
            const anyChecked = document.querySelector(`input[name="paymentType"]:checked`) as HTMLInputElement | null;
            if (anyChecked && anyChecked.value === val) return true;

            const labels = Array.from(document.querySelectorAll('label'));
            const pattern = isOpt1 ? /Credit & Debit Cards|Wallets/i : /BHIM\s*\/?\s*UPI/i;
            const targetLabel = labels.find(l => pattern.test(l.textContent || ''));
            if (targetLabel) {
                const tr = targetLabel.closest('tr');
                const box = tr?.querySelector('.ui-radiobutton-box, .p-radiobutton-box');
                if (box && (box.classList.contains('ui-state-active') || box.classList.contains('p-highlight'))) return true;
                const r = tr?.querySelector('input[type="radio"]') as HTMLInputElement | null;
                if (r && r.checked) return true;
            }

            // Option 1 is IRCTC's default checked radio
            if (isOpt1) {
                const bhimChecked = document.querySelector('input[name="paymentType"][value="2"]:checked');
                if (!bhimChecked) return true;
            }
            return false;
        }, { val: targetValue, isOpt1: isOption1 }).catch(() => false);
    };

    if (await isSelected()) {
        logger.step('NEXT', `✅ "${modeName}" is already selected`);
        return;
    }

    const triggerDomClick = async () => {
        return page.evaluate(({ val, row, pattern }) => {
            const input = document.querySelector(`input[name="paymentType"][value="${val}"]`) as HTMLInputElement | null;
            if (input) {
                input.checked = true;
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                const parentBox = (input.closest('.ui-radiobutton') || input.parentElement) as HTMLElement | null;
                if (parentBox) parentBox.click();
                return;
            }
            const labels = Array.from(document.querySelectorAll('label'));
            const targetLabel = labels.find(l => new RegExp(pattern, 'i').test(l.textContent || ''));
            if (targetLabel) {
                targetLabel.click();
                const relatedRadio = targetLabel.closest('tr')?.querySelector('.ui-radiobutton-box') as HTMLElement | null;
                if (relatedRadio) relatedRadio.click();
                return;
            }
            // Fallback by table row number
            const tr = document.querySelector(`[id*="ui-panel-"] tr:nth-child(${row}), table tr:nth-child(${row})`) as HTMLElement | null;
            if (tr) {
                const box = tr.querySelector('.ui-radiobutton-box, label, input') as HTMLElement | null;
                if (box) box.click();
            }
        }, { val: targetValue, row: rowNum, pattern: targetValue === '2' ? 'BHIM' : 'Credit|Wallets' }).catch(() => {});
    };

    // Fast-path for Turbo mode: trigger direct DOM selection first (<150ms)
    if (isTurbo) {
        await triggerDomClick();
        await page.waitForTimeout(100);
        if (await isSelected()) {
            logger.step('NEXT', `⚡ [TURBO] "${modeName}" selected instantly via direct DOM event`);
            return;
        }
    }

    // Try visible locator clicks in order
    const locators = [
        page.locator(`xpath=//*[contains(@id, "ui-panel")]//table//tr[${rowNum}]`),
        page.locator(`xpath=//*[contains(@id, "ui-panel")]//table//tr[${rowNum}]//label`),
        page.locator(`xpath=//*[contains(@id, "ui-panel")]//table//tr[${rowNum}]//div[contains(@class, "ui-radiobutton")]`),
        page.locator(`xpath=//*[@id="ui-panel-48-content"]/div/table/tr[${rowNum}]`),
        page.locator(`xpath=//*[@id="ui-panel-48-content"]/div/table/tr[${rowNum}]//label`),
        page.locator(`input[name="paymentType"][value="${targetValue}"]`),
        page.locator(`p-radiobutton[id="${targetValue}"] .ui-radiobutton-box`),
        page.locator(`p-radiobutton[id="${targetValue}"]`),
        page.locator(`label[for="${targetValue}"]`),
        page.locator('label').filter({ hasText: labelPattern }),
        page.locator(`[id*="ui-panel-"] tr:nth-child(${rowNum}) .ui-radiobutton-box`),
        page.locator(`[id*="ui-panel-"] tr:nth-child(${rowNum}) label`),
    ];

    for (const loc of locators) {
        if ((await loc.count()) && (await loc.first().isVisible().catch(() => false))) {
            await loc.first().scrollIntoViewIfNeeded().catch(() => {});
            await loc.first().click({ timeout: 4000 }).catch(() => {});
            await page.waitForTimeout(isTurbo ? 100 : 300);
            if (await isSelected()) {
                logger.step('NEXT', `✅ "${modeName}" selected via click`);
                return;
            }
        }
    }

    // Direct DOM event click & Angular change dispatch fallback
    await triggerDomClick();
    await page.waitForTimeout(isTurbo ? 150 : 400);

    if (await isSelected()) {
        logger.step('NEXT', `✅ "${modeName}" selected and verified`);
    } else {
        logger.warn('NEXT', `⚠️ Could not verify "${modeName}" selection — continuing with form submission`);
    }
}

/** The visible desktop Continue button (avoids hidden mobile duplicate). */
async function visibleContinue(page: Page, isTurbo: boolean = false): Promise<Locator | null> {
    // 1. Desktop visible container button (.hidden-xs hides on mobile, shows on desktop)
    const desktopBtns = [
        page.locator('#psgn-form .hidden-xs button.train_Search.btnDefault'),
        page.locator('div.col-xs-12.hidden-xs button.train_Search'),
        page.locator('#psgn-form button.train_Search.btnDefault'),
        page.locator('#psgn-form button:has-text("Continue")'),
        page.locator('xpath=//*[@id="psgn-form"]//button[contains(@class, "train_Search") and contains(text(), "Continue")]'),
        page.locator('xpath=//*[@id="psgn-form"]/form/div/div[1]/div[16]/div/button[2]')
    ];

    for (const b of desktopBtns) {
        if (await b.count().catch(() => 0)) {
            if (isTurbo || (await b.first().isVisible().catch(() => false))) {
                logger.step('NEXT', 'Found Continue button via verified desktop selector');
                return b.first();
            }
        }
    }

    // 2. Visible button with text Continue
    const candidates = page.locator('button.train_Search, button.btnDefault, button');
    const count = await candidates.count().catch(() => 0);

    for (let i = 0; i < count; i++) {
        const button = candidates.nth(i);
        if (!(await button.isVisible().catch(() => false))) continue;
        const text = (await button.innerText().catch(() => '')).trim();
        if (/^(continue|next|proceed)$/i.test(text)) return button;
    }

    return null;
}

/** Visible validation hints & error toasts (IRCTC shows field hints above rows and validation errors in PrimeNG toasts). */
async function validationMessages(page: Page): Promise<string[]> {
    return page.evaluate(() =>
        [...document.querySelectorAll('app-control-messages, .ui-message, p-message, .ui-toast-detail, .ui-toast-message, .p-toast-detail, .error, small')]
            .map(el => (el as HTMLElement).innerText.trim())
            .filter(text => text && !/^₹?\s*\d+/.test(text))
            .slice(0, 12)
            .filter((text, i, all) => all.indexOf(text) === i)
    );
}

/** Read-only diagnostic check for any Angular invalid controls or disabled Continue button on #psgn-form. */
async function logFormReadiness(page: Page): Promise<void> {
    const state = await page.evaluate(() => {
        const form = document.querySelector('#psgn-form form') || document.querySelector('#psgn-form');
        if (!form) return { invalidControls: [] as string[], disabled: false };
        const invalids = Array.from(form.querySelectorAll('.ng-invalid'))
            .map(el => el.getAttribute('formcontrolname') || el.getAttribute('name') || el.tagName.toLowerCase())
            .filter(v => v && v !== 'form' && v !== 'div')
            .filter((v, i, a) => a.indexOf(v) === i);
        const btn = form.querySelector('.hidden-xs button.train_Search, button.train_Search') as HTMLButtonElement | null;
        return { invalidControls: invalids, disabled: Boolean(btn?.disabled) };
    }).catch(() => ({ invalidControls: [] as string[], disabled: false }));

    if (state.invalidControls.length > 0) {
        logger.warn('NEXT', `⚠️ Angular .ng-invalid controls detected before Continue: [${state.invalidControls.join(', ')}]`);
    }
    if (state.disabled) {
        logger.warn('NEXT', '⚠️ Continue button is currently marked [disabled] in DOM');
    }
}

/**
 * Scroll Continue button cleanly into view, allow 80ms layout settle (avoids 1500ms Playwright stability stalls),
 * and inspect read-only elementFromPoint hit-target so overlays/sticky bars are detected immediately.
 */
async function scrollAndCheckHitTarget(page: Page, button: Locator): Promise<{ hitClear: boolean; blocker: string }> {
    await button.evaluate(el => {
        el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
    }).catch(() => {});
    await page.waitForTimeout(80);

    const checkPoint = async () => button.evaluate(el => {
        const r = el.getBoundingClientRect();
        if (r.width <= 0 || r.height <= 0) return { hitClear: false, blocker: 'zero-rect' };
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        const top = document.elementFromPoint(cx, cy);
        if (!top) return { hitClear: false, blocker: 'off-viewport' };
        if (top === el || el.contains(top)) return { hitClear: true, blocker: '' };
        const tag = top.tagName.toLowerCase();
        const id = top.id ? `#${top.id}` : '';
        const cls = typeof (top as HTMLElement).className === 'string'
            ? '.' + (top as HTMLElement).className.trim().split(/\s+/).slice(0, 2).join('.')
            : '';
        return { hitClear: false, blocker: `${tag}${id}${cls}` };
    }).catch(() => ({ hitClear: true, blocker: '' }));

    let res = await checkPoint();
    if (!res.hitClear) {
        await button.evaluate(el => {
            el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' });
        }).catch(() => {});
        await page.waitForTimeout(50);
        res = await checkPoint();
    }
    return res;
}

/** True when IRCTC's full-screen "Please Wait..." loader (.my-loading / div.dimmer) is active. */
async function isLoadingDimmerVisible(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const els = document.querySelectorAll('.my-loading, div.dimmer');
        for (const el of Array.from(els)) {
            const h = el as HTMLElement;
            if (h.offsetWidth > 0 || h.offsetHeight > 0 || h.getClientRects().length > 0) return true;
        }
        return false;
    }).catch(() => false);
}

/** Accept IRCTC confirmation modals (Senior Citizen, Berth split, WL notice, class confirm, etc.) */
async function acceptConfirmPrompt(page: Page): Promise<string> {
    return page.evaluate(() => {
        const visible = (el: Element) => {
            const h = el as HTMLElement;
            return h.offsetWidth > 0 || h.offsetHeight > 0 || h.getClientRects().length > 0;
        };
        const dialogs = [...document.querySelectorAll('p-dialog, [role="dialog"], .ui-dialog, .modal, p-confirmdialog, .ui-confirmdialog, app-confirm-dialog')].filter(visible);

        const label = (b: HTMLElement) =>
            ((b.textContent || (b as HTMLInputElement).value || '') as string).trim();

        for (const d of dialogs) {
            const text = ((d as HTMLElement).innerText || '').replace(/\s+/g, ' ').trim();
            // Never dismiss login, captcha, or OTP dialogs
            if (!text || /user\s*id|password|captcha|otp/i.test(text)) continue;

            const buttons = [...d.querySelectorAll('button, a, input[type="button"], input[type="submit"]')] as HTMLElement[];
            if (!buttons.length) continue;

            // 1. Look for explicit PrimeNG confirm/accept button
            let btn = buttons.find(b =>
                b.classList.contains('ui-confirmdialog-acceptbutton') ||
                b.classList.contains('p-confirm-dialog-accept') ||
                b.querySelector('.pi-check, .fa-check') !== null
            );

            // 2. Look for standard affirmative labels (especially YES for Waitlist prompts)
            if (!btn) {
                btn = buttons.find(b => /^(ok|okay|yes|continue|proceed|confirm|accept|i\s*agree|book\s*now)$/i.test(label(b)) || /^(ok|yes)$/i.test(b.innerText?.trim() || ''));
            }

            // 3. Fallback: look for primary button if no explicit match
            if (!btn) {
                btn = buttons.find(b => b.classList.contains('btn-primary') || b.classList.contains('ui-button-success'));
            }

            if (!btn) continue;

            btn.click();
            return text.slice(0, 200);
        }
        return '';
    }).catch(() => '');
}

/** Dismiss any visible PrimeNG toast error/warning notifications on psgninput */
async function clearToasts(page: Page): Promise<void> {
    await page.evaluate(() => {
        const closeIcons = document.querySelectorAll('a.ui-toast-close-icon, .ui-toast-close-icon, p-toast a.pi-times');
        closeIcons.forEach(el => (el as HTMLElement).click());
        const items = document.querySelectorAll('p-toastitem, .ui-toast-message');
        items.forEach(el => el.remove());
    }).catch(() => {});
}

/** Detect if IRCTC is currently showing a High Load or Under Process error toast/dialog on psgninput */
async function detectHighLoadMessage(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const visible = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        const toasts = [...document.querySelectorAll('p-toast, .ui-toast, .ui-toast-message, .ui-toast-detail, .ui-messages, .error-msg, [role="alert"]')].filter(visible);
        for (const t of toasts) {
            const text = ((t as HTMLElement).innerText || '').toLowerCase();
            if (text.includes('high load') || text.includes('please retry') || text.includes('50074') || text.includes('under process') || text.includes('multiple requests') || text.includes('unable to process')) {
                return true;
            }
        }
        const bodyText = (document.body.innerText || '').toLowerCase();
        if (bodyText.includes('we are experiencing high load') || bodyText.includes('request is under process') || bodyText.includes('do not submit multiple')) {
            return true;
        }
        return false;
    }).catch(() => false);
}

/**
 * Auto-select Travel Insurance and Co-branded Card Loyalty Skip on Passenger Page (Step 5).
 * Crucial because IRCTC blocks form submission until an insurance choice is selected and skip opted!
 * Targets PrimeNG's visible .ui-radiobutton-box / <label> (clicking only the hidden <input> leaves
 * PrimeNG's Angular ControlValueAccessor stuck on the default option) and verifies ui-state-active.
 */
export async function ensureFormUnblocked(
    page: Page,
    optInInsurance: boolean = false,
    bookOnlyIfConfirmed: boolean = false
): Promise<void> {
    const state = await page.evaluate(({ wantInsurance, confirmOnly }) => {
        const isPrimeRadioActive = (root: Element | null): boolean => {
            if (!root) return false;
            const pRadio = root.matches('p-radiobutton') ? root : root.querySelector('p-radiobutton');
            const scope = pRadio || root;
            const box = scope.querySelector('.ui-radiobutton-box, .p-radiobutton-box') as HTMLElement | null;
            if (box) {
                return (
                    box.classList.contains('ui-state-active') ||
                    box.classList.contains('p-highlight') ||
                    box.querySelector('.pi-circle-on') !== null
                );
            }
            const inp = scope.querySelector('input[type="radio"]') as HTMLInputElement | null;
            return Boolean(inp?.checked);
        };

        const clickPrimeRadio = (root: Element | null): boolean => {
            if (!root) return false;
            const pRadio = root.matches('p-radiobutton')
                ? root
                : (root.querySelector('p-radiobutton') || root.closest('p-radiobutton'));
            const scope = pRadio || root;
            if (isPrimeRadioActive(scope)) return true;

            const box = scope.querySelector('.ui-radiobutton-box, .p-radiobutton-box') as HTMLElement | null;
            const lbl = scope.closest('label') || (pRadio?.id ? document.querySelector(`label[for="${pRadio.id}"]`) : null);
            const inp = scope.querySelector('input[type="radio"]') as HTMLInputElement | null;

            if (box) {
                box.click();
            } else if (lbl) {
                (lbl as HTMLElement).click();
            } else if (inp) {
                inp.click();
                inp.checked = true;
                inp.dispatchEvent(new Event('input', { bubbles: true }));
                inp.dispatchEvent(new Event('change', { bubbles: true }));
            }
            return isPrimeRadioActive(scope);
        };

        // 1. Travel Insurance (default: No)
        const insVal = wantInsurance ? 'true' : 'false';
        const insLegacyVal = wantInsurance ? 'yes' : 'no';
        const insId = wantInsurance ? 'travelInsuranceOptedYes-0' : 'travelInsuranceOptedNo-0';
        let insRoot: Element | null =
            document.getElementById(insId) ||
            document.querySelector(`p-radiobutton[formcontrolname*="travelInsurance" i][value="${insVal}"]`) ||
            document.querySelector(`input[name*="travelInsurance" i][value="${insVal}"], input[name*="insurance" i][value="${insLegacyVal}" i]`)?.closest('p-radiobutton, label') ||
            null;

        if (!insRoot) {
            const labels = Array.from(document.querySelectorAll('label, p-radiobutton'));
            for (const el of labels) {
                const txt = (el.textContent || '').trim().toLowerCase();
                if (wantInsurance) {
                    if (txt.includes('yes') && txt.includes('accept') && el.querySelector('input[type="radio"], .ui-radiobutton-box')) {
                        insRoot = el;
                        break;
                    }
                } else {
                    if ((txt.includes("don't want") || txt.includes('no, i')) && !txt.includes('yes, and') && el.querySelector('input[type="radio"], .ui-radiobutton-box')) {
                        insRoot = el;
                        break;
                    }
                }
            }
        }
        const hasInsurance = Boolean(insRoot);
        const insuranceActive = insRoot ? clickPrimeRadio(insRoot) : true;

        // 2. Co-branded Card Loyalty benefits prompt: ensure "Skip" (lo-3 / value=3) is active
        let loyaltyRoot: Element | null =
            document.getElementById('lo-3') ||
            document.querySelector('input[name="loyalityOperationType"][value="3"], input[name*="loyal" i][value="3"]')?.closest('p-radiobutton, label') ||
            null;

        if (!loyaltyRoot) {
            const labels = Array.from(document.querySelectorAll('label, p-radiobutton'));
            for (const el of labels) {
                const txt = (el.textContent || '').replace(/\s+/g, ' ').trim().toLowerCase();
                if ((txt === 'skip' || (txt.includes('skip') && !txt.includes('earn loyalty') && !txt.includes('pay with loyalty'))) &&
                    el.querySelector('input[type="radio"], .ui-radiobutton-box')) {
                    loyaltyRoot = el;
                    break;
                }
            }
        }
        const hasLoyalty = Boolean(loyaltyRoot);
        const loyaltySkipActive = loyaltyRoot ? clickPrimeRadio(loyaltyRoot) : true;

        // 3. Confirm Berths Only preference (if requested, non-blocking 0ms)
        if (confirmOnly) {
            const candidates = Array.from(document.querySelectorAll('label, p-checkbox, p-radiobutton'));
            for (const el of candidates) {
                const txt = (el.textContent || '').trim().toLowerCase();
                if (txt.includes('book only if confirm berths are allotted') || txt.includes('book, only if confirm berths are allotted')) {
                    const box = el.querySelector('.ui-chkbox-box, .ui-radiobutton-box, .p-checkbox-box, .p-radiobutton-box') as HTMLElement | null;
                    if (box) {
                        if (!box.classList.contains('ui-state-active') && !box.classList.contains('p-highlight')) {
                            box.click();
                        }
                        break;
                    }
                    const cb = el.querySelector('input[type="checkbox"], input[type="radio"]') as HTMLInputElement | null;
                    if (cb) {
                        if (!cb.checked) {
                            cb.click();
                            cb.checked = true;
                            cb.dispatchEvent(new Event('input', { bubbles: true }));
                            cb.dispatchEvent(new Event('change', { bubbles: true }));
                        }
                        break;
                    }
                }
            }
        }

        return { hasInsurance, insuranceActive, hasLoyalty, loyaltySkipActive };
    }, { wantInsurance: optInInsurance, confirmOnly: bookOnlyIfConfirmed }).catch(() => ({
        hasInsurance: false,
        insuranceActive: true,
        hasLoyalty: false,
        loyaltySkipActive: true,
    }));

    // Trusted Playwright click fallback if PrimeNG ui-state-active did not commit from DOM click
    if (state.hasInsurance && !state.insuranceActive) {
        const boxSel = optInInsurance
            ? '#travelInsuranceOptedYes-0 .ui-radiobutton-box, #travelInsuranceOptedYes-0 .p-radiobutton-box'
            : '#travelInsuranceOptedNo-0 .ui-radiobutton-box, #travelInsuranceOptedNo-0 .p-radiobutton-box';
        const lblSel = optInInsurance ? 'label[for="travelInsuranceOptedYes-0"]' : 'label[for="travelInsuranceOptedNo-0"]';
        const boxLoc = page.locator(boxSel).first();
        const insLoc = (await boxLoc.count().catch(() => 0)) ? boxLoc : page.locator(lblSel).first();
        if (await insLoc.count().catch(() => 0)) {
            await insLoc.scrollIntoViewIfNeeded().catch(() => {});
            await insLoc.click({ timeout: 1200 }).catch(() => {});
        }
    }

    if (state.hasLoyalty && !state.loyaltySkipActive) {
        logger.warn('NEXT', '⚠️ Loyalty Skip radio did not activate via DOM — firing trusted Playwright click on #lo-3…');
        const boxLoc = page.locator('#lo-3 .ui-radiobutton-box, #lo-3 .p-radiobutton-box').first();
        const loLoc = (await boxLoc.count().catch(() => 0)) ? boxLoc : page.locator('label[for="lo-3"]').first();
        if (await loLoc.count().catch(() => 0)) {
            await loLoc.scrollIntoViewIfNeeded().catch(() => {});
            await loLoc.click({ timeout: 1200 }).catch(() => {});
        }
    }
}

export async function stepNext(page: Page, config: AppConfig): Promise<void> {
    const isTurbo = config.timingProfile === 'OPTION_2_TURBO_10S';
    logger.step('NEXT', `Selecting payment mode and continuing (${isTurbo ? '⚡ Option 2: Turbo 10s Sprint' : 'Option 1: Safe Default'})…`);

    if (!onPassengerPage(page)) {
        logger.warn('NEXT', `Not on the passenger page (${page.url()}) — nothing to continue`);
        return;
    }

    // Late dialogs (language/welcome) would block the radio and the button.
    await dismissModals(page, isTurbo ? 400 : 1500);

    // 1. Select payment mode based on config.payment.provider (IPAY_UPI -> Option 1, PAYTM_UPI -> Option 2)
    const provider = config.payment?.provider || 'PAYTM_UPI';
    await selectPaymentMode(page, provider, config.timingProfile);

    const confirmOnly = Boolean(config.journey?.bookOnlyIfConfirmed);

    // 2. Pre-unblock form (select No Insurance + Loyalty Skip + optional Confirm Berths) BEFORE Continue loop
    await ensureFormUnblocked(page, false, confirmOnly);
    logger.step('NEXT', `✅ Pre-flight form unblocked (Travel Insurance: No, Loyalty: Skip${confirmOnly ? ', Confirm Berths: Checked' : ''})`);

    await page.waitForTimeout(isTurbo ? 50 : 200);

    // 3. Pre-flight prompt acceptance: dismiss any pre-existing modal before attempting to click Continue
    const preFlightPrompt = await acceptConfirmPrompt(page);
    if (preFlightPrompt) {
        logger.step('NEXT', `✅ Accepted pre-flight confirmation prompt: "${preFlightPrompt}"`);
    }

    // Accept native browser dialogs (e.g. class confirmation prompt)
    page.on('dialog', dialog => {
        logger.info('NEXT', `Accepting browser dialog: ${dialog.message().slice(0, 200)}`);
        dialog.accept().catch(() => {});
    });

    // Smart Cadence & High Load retry loop (up to 15 attempts with 18s/12s window & backoff)
    const MAX_CONTINUE_ATTEMPTS = 15;
    let highLoadDetected = false;
    let underProcessDetected = false;
    let fareEnqInFlight = false;
    let fareEnqDispatched = false;
    let fareEnqSuccess = false;
    let tokenInvalidated = false;
    let tokenErrorDetail = '';

    const onRequest = (req: any) => {
        try {
            if (req.url().includes('/allLapAvlFareEnq')) {
                fareEnqInFlight = true;
                fareEnqDispatched = true;
            }
        } catch {}
    };

    const onRequestFailed = (req: any) => {
        try {
            if (req.url().includes('/allLapAvlFareEnq')) {
                fareEnqInFlight = false;
            }
        } catch {}
    };

    const onResponse = async (res: any) => {
        try {
            const url = res.url();
            if (res.status() === 401 && url.includes('/eticketing/')) {
                tokenInvalidated = true;
                const txt = await res.text().catch(() => '');
                tokenErrorDetail = `${url.split('/').pop() || url} → ${txt.slice(0, 140)}`;
            }
            if (url.includes('/allLapAvlFareEnq')) {
                fareEnqInFlight = false;
                if (res.status() === 200) {
                    const text = await res.text().catch(() => '');
                    if (text.includes('High Load') || text.includes('50074') || text.includes('Please retry') || text.includes('unable to process')) {
                        highLoadDetected = true;
                    } else if (text.includes('under process') || text.includes('multiple requests')) {
                        underProcessDetected = true;
                    } else {
                        fareEnqSuccess = true;
                    }
                } else if (res.status() === 511 || res.status() === 503 || res.status() === 504) {
                    highLoadDetected = true;
                }
            }
        } catch {}
    };
    page.on('request', onRequest);
    page.on('requestfailed', onRequestFailed);
    page.on('response', onResponse);

    const waitForDimmer = async (reason: string): Promise<void> => {
        logger.info('NEXT', `⏳ IRCTC "Please Wait..." loader (div.dimmer) active ${reason} — waiting cleanly instead of re-clicking…`);
        const deadline = Date.now() + 50000;
        while (Date.now() < deadline) {
            if (!onPassengerPage(page) || tokenInvalidated || fareEnqSuccess || fareEnqDispatched || fareEnqInFlight) break;
            const prompt = await acceptConfirmPrompt(page);
            if (prompt) logger.step('NEXT', `✅ Accepted confirmation prompt during loader: "${prompt}"`);
            if (highLoadDetected || underProcessDetected || (await detectHighLoadMessage(page))) break;
            if (!(await isLoadingDimmerVisible(page))) break;
            await page.waitForTimeout(120);
        }
    };

    try {
        for (let attempt = 1; attempt <= MAX_CONTINUE_ATTEMPTS; attempt++) {
            if (tokenInvalidated || !onPassengerPage(page)) break;
            highLoadDetected = false;
            underProcessDetected = false;

            // In-flight guard: wait if an earlier allLapAvlFareEnq is still being processed by IRCTC
            if (fareEnqInFlight) {
                logger.info('NEXT', '⏳ Previous fare enquiry is still in-flight — waiting up to 8s before clicking Continue…');
                const waitStart = Date.now();
                while (fareEnqInFlight && Date.now() - waitStart < 8000) {
                    if (!onPassengerPage(page) || tokenInvalidated) break;
                    await page.waitForTimeout(100);
                }
                if (!onPassengerPage(page) || tokenInvalidated) break;
            }

            // Success fast-path check: if IRCTC already responded 200 OK, NEVER re-click!
            if (fareEnqSuccess) {
                logger.step('NEXT', '✅ Fare enquiry already confirmed by IRCTC (HTTP 200) — waiting for review page to mount…');
                const navDeadline = Date.now() + 10000;
                while (Date.now() < navDeadline) {
                    if (!onPassengerPage(page) || tokenInvalidated) break;
                    await page.waitForTimeout(50);
                }
                if (!onPassengerPage(page) || tokenInvalidated) break;
            }

            // If a request was already dispatched and is still processing, wait before attempting another click
            if (fareEnqDispatched && !highLoadDetected && !underProcessDetected) {
                logger.info('NEXT', '⏳ Fare enquiry request in progress — waiting up to 6s for IRCTC response…');
                const waitStart = Date.now();
                while (!fareEnqSuccess && !highLoadDetected && !underProcessDetected && Date.now() - waitStart < 6000) {
                    if (!onPassengerPage(page) || tokenInvalidated) break;
                    await page.waitForTimeout(100);
                }
                if (!onPassengerPage(page) || fareEnqSuccess || tokenInvalidated) break;
            }

            // Find Continue button
            const button = await visibleContinue(page, isTurbo);
            if (!button) {
                if (!onPassengerPage(page) || tokenInvalidated) {
                    // Already advanced or redirected to error
                    break;
                }
                logger.error('NEXT', '❌ No visible Continue button found');
                throw new Error('Continue button not found on the passenger page');
            }

            // Visually highlight Continue button with glowing border
            await button.evaluate(el => {
                const h = el as HTMLElement;
                h.style.outline = '4px solid #ff5722';
                h.style.boxShadow = '0 0 12px #ff5722';
            }).catch(() => {});

            // Re-verify form is completely unblocked before click
            await ensureFormUnblocked(page, false, confirmOnly);

            // Accept any confirmation prompt that appeared before click
            const promptBeforeClick = await acceptConfirmPrompt(page);
            if (promptBeforeClick) {
                logger.step('NEXT', `✅ Accepted confirmation prompt before click: "${promptBeforeClick}"`);
            }

            // Unfocus active inputs and dismiss suggestion popups so click is not absorbed as a blur event
            await page.evaluate(() => {
                (document.activeElement as HTMLElement)?.blur();
                document.querySelectorAll<HTMLElement>('.ui-autocomplete-panel, .p-autocomplete-panel').forEach(p => {
                    p.style.display = 'none';
                });
            }).catch(() => {});
            await page.keyboard.press('Escape').catch(() => {});

            // Final 0ms bailout check before clicking Continue if a background 401 just killed the session
            if (tokenInvalidated || !onPassengerPage(page)) break;

            // Read-only form readiness check on Attempt 1 (logs any .ng-invalid field or [disabled] button)
            if (attempt === 1) {
                await logFormReadiness(page);
            }

            // Scroll Continue button cleanly into view, settle 80ms, and check hit-target via elementFromPoint
            let hitCheck = await scrollAndCheckHitTarget(page, button);
            if (!hitCheck.hitClear) {
                if (/dimmer|my-loading/i.test(hitCheck.blocker)) {
                    await waitForDimmer('before Continue');
                    if (!onPassengerPage(page) || tokenInvalidated || fareEnqSuccess || fareEnqDispatched || fareEnqInFlight) break;
                    if (highLoadDetected || underProcessDetected) continue;
                    // Re-check hit-target once loader clears so trusted CDP click can fire normally
                    hitCheck = await scrollAndCheckHitTarget(page, button);
                }
                if (!hitCheck.hitClear) {
                    logger.warn('NEXT', `⚠️ Continue button hit-target occluded by "${hitCheck.blocker}" — dismissing overlays & clicking via DOM`);
                    await clearToasts(page);
                }
            }

            // Clear any stale toast errors BEFORE clicking Continue so fresh validation/error toasts from this click stay readable
            await clearToasts(page);

            logger.step('NEXT', `▶ Clicking Continue (attempt ${attempt}/${MAX_CONTINUE_ATTEMPTS})…`);

            // 1. Primary click:
            // If hit-target is clear, fire trusted Playwright CDP click (900ms cap).
            // Only fall back to DOM mousedown/mouseup/click if blocked or click failed AND nothing dispatched yet.
            let clickDone = false;
            if (hitCheck.hitClear) {
                try {
                    await button.click({ timeout: 900 });
                    clickDone = true;
                } catch {}
            }

            if (!clickDone && !fareEnqDispatched && !fareEnqInFlight && onPassengerPage(page) && !tokenInvalidated) {
                const domClicked = await button.evaluate(el => {
                    const b = el as HTMLButtonElement;
                    if (!b) return false;
                    b.focus();
                    b.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
                    b.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
                    b.click();
                    return true;
                }).catch(() => false);

                if (!domClicked && !fareEnqDispatched && !fareEnqInFlight) {
                    await button.click({ timeout: 900, force: true }).catch(() => {});
                }
            }

            if (tokenInvalidated || !onPassengerPage(page)) break;

            logger.step('NEXT', `✅ Continue clicked (attempt ${attempt}) — waiting for dispatch…`);

            // 2. Adaptive Dispatch Verification:
            // Preserve Attempt 1's 3.0s (Turbo) / 3.4s (Safe) peak-hour Tatkal margin so Angular + crypto never get interrupted.
            // Tighten Attempts 2+ to 1.8s so retries recover 2x faster.
            const dispatchWindowMs = attempt === 1 ? (isTurbo ? 3000 : 3400) : 1800;
            const dispatchDeadline = Date.now() + dispatchWindowMs;
            while (Date.now() < dispatchDeadline) {
                const liveUrl = page.url();
                if (!/\/booking\/psgninput/i.test(liveUrl) || tokenInvalidated || fareEnqDispatched || fareEnqInFlight || fareEnqSuccess) {
                    break;
                }
                const prompt = await acceptConfirmPrompt(page);
                if (prompt) {
                    logger.step('NEXT', `✅ Accepted confirmation prompt during dispatch: "${prompt}"`);
                }
                await page.waitForTimeout(50);
            }

            if (tokenInvalidated || !onPassengerPage(page)) break;

            // If IRCTC's "Please Wait..." dimmer (div.dimmer) appeared after clicking Continue, wait cleanly
            // instead of firing redundant fallback clicks while IRCTC's client-side dwell / processing runs.
            if (!fareEnqDispatched && !fareEnqInFlight && !fareEnqSuccess && onPassengerPage(page) && (await isLoadingDimmerVisible(page))) {
                await waitForDimmer('after Continue');
                if (tokenInvalidated || !onPassengerPage(page)) break;
            }

            // If still not dispatched after the adaptive window, check for validation/toast errors and run single clean fallback click
            if (!fareEnqDispatched && !fareEnqInFlight && !fareEnqSuccess && onPassengerPage(page)) {
                // Log any blocking validation messages or PrimeNG error toasts
                const valErrors = await validationMessages(page).catch(() => []);
                if (valErrors.length > 0 && valErrors.some(m => /required|invalid|enter|select|skip option|loyalty|loyality|accrual|insurance/i.test(m))) {
                    logger.warn('NEXT', `⚠️ Form validation blocking Continue: ${valErrors.join(' | ')}`);
                    if (valErrors.some(m => /loyalty|loyality|accrual|skip option|insurance/i.test(m))) {
                        logger.warn('NEXT', '🔧 Re-applying Loyalty Skip & Travel Insurance PrimeNG radio selections…');
                        await ensureFormUnblocked(page, false, confirmOnly);
                        await clearToasts(page);
                    }
                }

                logger.warn('NEXT', `⚡ Form submit did not dispatch XHR within ${Math.round(dispatchWindowMs / 100) / 10}s — executing clean button fallback…`);
                await acceptConfirmPrompt(page);
                await page.evaluate(() => {
                    const btn = document.querySelector('#psgn-form .hidden-xs button.train_Search, #psgn-form button.train_Search') as HTMLButtonElement | null;
                    if (btn) {
                        btn.focus();
                        btn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
                        btn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
                        btn.click();
                    } else {
                        const form = document.querySelector('#psgn-form form') as HTMLFormElement | null;
                        if (form) {
                            try { form.requestSubmit(); } catch {}
                        }
                    }
                }).catch(() => {});

                // Short 500ms grace window for fallback with active prompt acceptance
                const forceDeadline = Date.now() + 500;
                while (Date.now() < forceDeadline) {
                    const liveUrl = page.url();
                    if (!/\/booking\/psgninput/i.test(liveUrl) || tokenInvalidated || fareEnqDispatched || fareEnqInFlight || fareEnqSuccess) {
                        break;
                    }
                    const prompt = await acceptConfirmPrompt(page);
                    if (prompt) {
                        logger.step('NEXT', `✅ Accepted confirmation prompt during fallback: "${prompt}"`);
                    }
                    await page.waitForTimeout(50);
                }

                if (tokenInvalidated || !onPassengerPage(page)) break;

                // If STILL not dispatched: cycle to next attempt
                if (!fareEnqDispatched && !fareEnqInFlight && !fareEnqSuccess && onPassengerPage(page)) {
                    logger.warn('NEXT', '⚡ Form submit not dispatched — retrying Continue click…');
                    await page.waitForTimeout(120);
                    continue;
                }
            }

            // 4. Success Fast-Path: If IRCTC already answered with 200 OK, wait up to 10s for review page to mount
            if (fareEnqSuccess) {
                logger.step('NEXT', '✅ Fare enquiry confirmed by IRCTC (HTTP 200) — waiting for review page…');
                const navDeadline = Date.now() + 10000;
                while (Date.now() < navDeadline) {
                    if (!onPassengerPage(page) || tokenInvalidated) break;
                    await acceptConfirmPrompt(page);
                    await page.waitForTimeout(50);
                }
                if (!onPassengerPage(page) || tokenInvalidated) break;
            }

            // Smart window: Attempt 1 gives IRCTC 16s (the bulk of server dwell time).
            // Subsequent attempts use 10s polling cadence.
            const windowMs = attempt === 1 ? 16000 : 10000;
            const attemptDeadline = Date.now() + windowMs;
            let lastLog = Date.now();

            while (Date.now() < attemptDeadline) {
                const liveUrl = page.url();
                if (!/\/booking\/psgninput/i.test(liveUrl) || tokenInvalidated) break;
                if (/\/nget\/error/i.test(liveUrl) || (await isSessionErrorPage(page))) break;

                // Check for and accept any IRCTC confirmation dialog (e.g. WL ticket prompt, berth preference)
                const promptText = await acceptConfirmPrompt(page);
                if (promptText) {
                    logger.step('NEXT', `✅ Accepted IRCTC confirmation prompt: "${promptText}"`);
                }

                // If fare enquiry already succeeded, only wait for page transition
                if (fareEnqSuccess) {
                    await page.waitForTimeout(50);
                    continue;
                }

                // Instant High Load detection from network response or DOM toast
                const domHighLoad = await detectHighLoadMessage(page);
                if (highLoadDetected || domHighLoad) {
                    logger.warn('NEXT', `⚠️ IRCTC High Load detected ("We are experiencing High Load – Please retry.") on attempt ${attempt}/${MAX_CONTINUE_ATTEMPTS}`);
                    await clearToasts(page);
                    if (attempt < MAX_CONTINUE_ATTEMPTS) {
                        const backoff = 1800; // Optimal Tatkal surge cadence
                        logger.info('NEXT', `⏳ Waiting ${backoff}ms backoff before re-clicking Continue…`);
                        await page.waitForTimeout(backoff);
                        await dismissModals(page, 200);
                        await clearToasts(page);
                    }
                    highLoadDetected = false;
                    fareEnqDispatched = false;
                    break; // Break wait loop to trigger next click in outer loop
                }

                // Check for Under Process warning (must wait long enough for backend to clear lock)
                if (underProcessDetected) {
                    logger.warn('NEXT', `⚠️ IRCTC reports "Request under process" — backing off 4.5s to clear server lock…`);
                    await clearToasts(page);
                    await page.waitForTimeout(4500);
                    await dismissModals(page, 200);
                    await clearToasts(page);
                    underProcessDetected = false;
                    fareEnqDispatched = false;
                    break;
                }

                // Check if validation error is blocking progress
                const messages = await validationMessages(page).catch(() => []);
                if (messages.length > 0 && messages.some(m => /required|invalid|enter|select/i.test(m))) {
                    logger.warn('NEXT', `Validation message blocking Continue: ${messages.join(' | ')}`);
                }

                if (Date.now() - lastLog >= 8000) {
                    lastLog = Date.now();
                    const remaining = Math.round((attemptDeadline - Date.now()) / 1000);
                    logger.info('NEXT', `⏳ Waiting for review page (attempt ${attempt})… ${remaining}s left (at ${liveUrl})`);
                }
                await page.waitForTimeout(isTurbo ? 80 : 180);
            }

            if (!onPassengerPage(page) || tokenInvalidated) {
                break;
            }

            if (attempt === MAX_CONTINUE_ATTEMPTS) {
                if (onPassengerPage(page)) {
                    logger.error('NEXT', `❌ Continue did not advance after ${MAX_CONTINUE_ATTEMPTS} attempts due to persistent High Load`);
                }
            }
        }
    } finally {
        page.off('request', onRequest);
        page.off('requestfailed', onRequestFailed);
        page.off('response', onResponse);
    }

    const after = page.url();

    if (tokenInvalidated || /\/nget\/error/i.test(after) || (await isSessionErrorPage(page))) {
        if (tokenInvalidated) {
            logger.error('NEXT', `❌ IRCTC rejected OAuth token (HTTP 401 invalid_token)${tokenErrorDetail ? ': ' + tokenErrorDetail : ''}`);
        } else {
            logger.error('NEXT', '❌ IRCTC invalidated the session ("Sorry!!! Please Try again")');
        }
        await reopenSearchPage(page);
        throw new Error(
            tokenInvalidated
                ? 'IRCTC invalidated OAuth access token (HTTP 401) — session dropped (avoid concurrent Book Now clicks or signing in on another device).'
                : 'IRCTC session error after Continue — the search state was lost. Re-run steps 1-3 and try again without refreshing the window.'
        );
    }

    if (/\/booking\/psgninput/i.test(after)) {
        const messages = await validationMessages(page);
        logger.error('NEXT', `❌ Continue did not advance — still at ${after}`);
        if (messages.length) logger.error('NEXT', `Validation message(s): ${messages.join(' | ')}`);

        // Keep a snapshot so the page state can be inspected later.
        const html = await page.content().catch(() => '');
        if (html) {
            fs.writeFileSync(path.join(process.cwd(), 'next-card.html'), html);
            logger.error('NEXT', `Page snapshot saved to ${path.join(process.cwd(), 'next-card.html')}`);
        }

        throw new Error(
            'Continue did not open the review page' +
            (messages.length ? ` — ${messages.join(' | ')}` : ' (no validation message shown)')
        );
    }

    await page.waitForLoadState('domcontentloaded').catch(() => { });
    logger.step('NEXT', `✅ Advanced to ${after}`);
}
