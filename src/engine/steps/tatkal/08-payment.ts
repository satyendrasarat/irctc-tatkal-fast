// ══════════════════════════════════════════════════════════════
//  STEP 8 — PAYMENT:
//  Option A: Multiple Payment Service → Paytm → Pay & Book → Paytm QR
//  Option B: IRCTC iPay → IRCTC iPay New → Pay & Book → pg.irctcpayments.com → Show QR
//  Option C: IRCTC e-Wallet (Instant Payment) → Pay & Book / ADD AND PAY
// ══════════════════════════════════════════════════════════════

import { Locator, Page } from 'playwright';
import * as fs from 'fs';
import * as path from 'path';
import { AppConfig } from '../../../config/config-schema';
import { logger } from '../../../utils/logger';
import { dismissModals } from '../../anti-detect';
import { isSessionErrorPage, reopenSearchPage } from '../../session-guard';

/**
 * Wait long enough to see the real redirect before declaring failure.
 */
const NAV_TIMEOUT_MS = 180000;

function onPaymentPage(page: Page): boolean {
    return /\/nget\/payment\/|\/payment\//i.test(page.url());
}

/** IRCTC shows a redirect failure inline / in a dialog instead of navigating. */
async function paymentErrorText(page: Page): Promise<string | null> {
    return page.evaluate(() => {
        const text = (document.body?.innerText || '').replace(/\s+/g, ' ');
        const match = text.match(
            /Unable to process (?:Payment )?request[^.]*\.?|Please try again late|Sorry!+\s*Please Try again/i
        );
        return match ? match[0].slice(0, 200) : null;
    }).catch(() => null);
}

/**
 * Option A (PAYTM_UPI): Select Multiple Payment Service category on the left.
 */
async function ensureMultiplePaymentCategory(page: Page): Promise<void> {
    logger.step('PAYMENT', 'Checking "Multiple Payment Service" category…');

    const categoryLocators = [
        page.locator('xpath=//*[@id="pay-type"]//div[contains(@class, "bank-type") and contains(., "Multiple Payment Service")]'),
        page.locator('#pay-type .bank-type').filter({ hasText: /Multiple Payment Service/i }),
        page.locator('span.col-pad').filter({ hasText: /Multiple Payment Service/i }),
    ];

    let categoryTarget: Locator | null = null;
    for (const loc of categoryLocators) {
        if ((await loc.count()) && (await loc.first().isVisible().catch(() => false))) {
            categoryTarget = loc.first();
            break;
        }
    }

    if (categoryTarget) {
        const isActive = await categoryTarget.evaluate(el => el.classList.contains('bank-type-active')).catch(() => false);
        if (!isActive) {
            await categoryTarget.scrollIntoViewIfNeeded().catch(() => {});
            await categoryTarget.click({ timeout: 5000 }).catch(() => {});
            logger.step('PAYMENT', '✅ Category "Multiple Payment Service" clicked');
            await page.waitForTimeout(500);
        } else {
            logger.info('PAYMENT', 'ℹ️ Category "Multiple Payment Service" already active');
        }
    }
}

/**
 * Option A (PAYTM_UPI): Select Paytm provider: //*[@id="bank-type"]/div/table/tr/span[4]/td/div/div[2]
 */
async function selectPaytmProvider(page: Page): Promise<void> {
    logger.step('PAYMENT', 'Selecting Paytm provider (//*[@id="bank-type"]/div/table/tr/span[4]/td/div/div[2])…');

    const paytmLocators = [
        page.locator('xpath=(//*[@id="bank-type"]/div/table/tr/span[4]/td/div/div[2])[1]'),
        page.locator('xpath=(//*[@id="bank-type"]/div/table/tr/span[4]//div[contains(@class, "link")])[1]'),
        page.locator('xpath=(//*[@id="bank-type"]//table//tr/span[4])[1]'),
        page.locator('#bank-type td').filter({ hasText: /Paytm/i }).locator('.link, .bank-text').first(),
        page.locator('#bank-type .bank-text').filter({ hasText: /Paytm/i }).first(),
    ];

    for (const loc of paytmLocators) {
        if ((await loc.count()) && (await loc.first().isVisible().catch(() => false))) {
            await loc.first().scrollIntoViewIfNeeded().catch(() => {});
            await loc.first().click({ timeout: 5000 }).catch(() => {});
            logger.step('PAYMENT', '✅ Clicked Paytm provider element');
            break;
        }
    }

    await page.evaluate(() => {
        const el = document.evaluate(
            '//*[@id="bank-type"]/div/table/tr/span[4]/td/div/div[2]',
            document,
            null,
            XPathResult.FIRST_ORDERED_NODE_TYPE,
            null
        ).singleNodeValue as HTMLElement | null;
        if (el) {
            el.click();
            const link = el.closest('.link') as HTMLElement | null;
            if (link) link.click();
        }
    }).catch(() => {});

    await page.waitForTimeout(400);
}

/**
 * Option B (IPAY_UPI): Select IRCTC iPay category on left: //*[@id="pay-type"]/span/div[1]/span
 */
async function ensureIpayCategory(page: Page): Promise<void> {
    logger.step('PAYMENT', 'Selecting "IRCTC iPay (Credit Card/Debit Card/UPI)" category (//*[@id="pay-type"]/span/div[1]/span)…');

    const categoryLocators = [
        page.locator('xpath=//*[@id="pay-type"]/span/div[1]/span'),
        page.locator('xpath=//*[@id="pay-type"]//div[contains(@class, "bank-type") and contains(., "IRCTC iPay")]'),
        page.locator('#pay-type .bank-type').filter({ hasText: /IRCTC iPay/i }),
        page.locator('span.col-pad').filter({ hasText: /IRCTC iPay/i }),
    ];

    for (const loc of categoryLocators) {
        if ((await loc.count()) && (await loc.first().isVisible().catch(() => false))) {
            await loc.first().scrollIntoViewIfNeeded().catch(() => {});
            await loc.first().click({ timeout: 5000 }).catch(() => {});
            logger.step('PAYMENT', '✅ Category "IRCTC iPay" clicked');
            await page.waitForTimeout(500);
            return;
        }
    }

    await page.evaluate(() => {
        const span = document.evaluate('//*[@id="pay-type"]/span/div[1]/span', document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue as HTMLElement | null;
        if (span) {
            span.click();
            const parent = span.closest('.bank-type, div') as HTMLElement | null;
            if (parent) parent.click();
        }
    }).catch(() => {});
    await page.waitForTimeout(400);
}

/**
 * Option B (IPAY_UPI): Select IRCTC iPay New provider on right: //*[@id="bank-type"]/div/table/tr/span/td/div/div[2]/span/span
 */
async function selectIpayProvider(page: Page): Promise<void> {
    logger.step('PAYMENT', 'Selecting IRCTC iPay New provider (//*[@id="bank-type"]/div/table/tr/span/td/div/div[2]/span/span)…');

    const providerLocators = [
        page.locator('xpath=//*[@id="bank-type"]/div/table/tr/span/td/div/div[2]/span/span'),
        page.locator('xpath=//*[@id="bank-type"]//table//tr/span/td/div/div[2]'),
        page.locator('xpath=//*[@id="bank-type"]//td[contains(., "IRCTC iPay")]'),
        page.locator('#bank-type td').filter({ hasText: /IRCTC iPay/i }).locator('.link, .bank-text').first(),
        page.locator('#bank-type .bank-text').filter({ hasText: /IRCTC iPay/i }).first(),
    ];

    for (const loc of providerLocators) {
        if ((await loc.count()) && (await loc.first().isVisible().catch(() => false))) {
            await loc.first().scrollIntoViewIfNeeded().catch(() => {});
            await loc.first().click({ timeout: 5000 }).catch(() => {});
            logger.step('PAYMENT', '✅ Clicked IRCTC iPay New provider element');
            await page.waitForTimeout(400);
            return;
        }
    }

    await page.evaluate(() => {
        const el = document.evaluate(
            '//*[@id="bank-type"]/div/table/tr/span/td/div/div[2]/span/span',
            document,
            null,
            XPathResult.FIRST_ORDERED_NODE_TYPE,
            null
        ).singleNodeValue as HTMLElement | null;
        if (el) {
            el.click();
            const link = el.closest('.link, td') as HTMLElement | null;
            if (link) link.click();
        }
    }).catch(() => {});
    await page.waitForTimeout(400);
}

/**
 * Option C (IRCTC_EWALLET): Select IRCTC e-Wallet category on left: //*[@id="pay-type"]/span/div[2]/div/span[1]
 */
async function ensureEwalletCategory(page: Page): Promise<void> {
    logger.step('PAYMENT', 'Selecting "IRCTC e-Wallet (Instant Payment)" category (//*[@id="pay-type"]/span/div[2]/div/span[1])…');

    const categoryLocators = [
        page.locator('xpath=//*[@id="pay-type"]/span/div[2]/div/span[1]'),
        page.locator('xpath=//*[@id="pay-type"]//div[contains(@class, "bank-type") and contains(., "E-Wallet")]'),
        page.locator('#pay-type .bank-type').filter({ hasText: /E-Wallet/i }),
        page.locator('span.col-pad').filter({ hasText: /E-Wallet/i }),
        page.locator('li:has-text("E-Wallet")'),
    ];

    for (const loc of categoryLocators) {
        if ((await loc.count()) && (await loc.first().isVisible().catch(() => false))) {
            await loc.first().scrollIntoViewIfNeeded().catch(() => {});
            await loc.first().click({ timeout: 5000 }).catch(() => {});
            logger.step('PAYMENT', '✅ Category "IRCTC e-Wallet" clicked');
            await page.waitForTimeout(500);
            return;
        }
    }

    await page.evaluate(() => {
        const span = document.evaluate('//*[@id="pay-type"]/span/div[2]/div/span[1]', document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue as HTMLElement | null;
        if (span) {
            span.click();
            const parent = span.closest('.bank-type, div') as HTMLElement | null;
            if (parent) parent.click();
        }
    }).catch(() => {});
    await page.waitForTimeout(400);
}

/**
 * Handle IRCTC e-Wallet submission:
 * If balance is insufficient, IRCTC displays "ADD AND PAY <amount>".
 * If balance is sufficient, user clicks "Pay & Book" (button.btn.btn-primary.hidden-xs).
 */
async function clickWalletPayOrDeposit(page: Page): Promise<boolean> {
    // 1. Check if "ADD AND PAY" button is visible (insufficient balance)
    const addAndPay = page.locator('button, a, div.btn').filter({ hasText: /ADD AND PAY/i }).first();
    const hasAddAndPay = (await addAndPay.count().catch(() => 0)) > 0 && (await addAndPay.isVisible().catch(() => false));

    const payAndBook = await visiblePayAndBookButton(page);
    const isPayAndBookDisabled = payAndBook
        ? await payAndBook.evaluate(b => (b as HTMLButtonElement).disabled || b.classList.contains('disabled')).catch(() => false)
        : true;

    if (hasAddAndPay && isPayAndBookDisabled) {
        logger.warn('PAYMENT', '⚠️ Insufficient IRCTC e-Wallet balance detected! Clicking "ADD AND PAY" to initiate wallet deposit…');
        await addAndPay.scrollIntoViewIfNeeded().catch(() => {});
        await addAndPay.click({ timeout: 5000 }).catch(() => {});
        logger.step('PAYMENT', '✅ "ADD AND PAY" clicked');
        return true;
    }

    if (payAndBook) {
        logger.step('PAYMENT', 'Clicking "Pay & Book" with IRCTC e-Wallet…');
        await payAndBook.scrollIntoViewIfNeeded().catch(() => {});
        await payAndBook.click({ timeout: 10000 });
        logger.step('PAYMENT', '✅ Pay & Book (button[2]) clicked for IRCTC e-Wallet');
        return true;
    }

    return false;
}

/**
 * 3. Find visible desktop Pay & Book button:
 *    //*[@id="psgn-form"]/div[1]/div[1]/app-payment/div[2]/button[2]
 */
async function visiblePayAndBookButton(page: Page): Promise<Locator | null> {
    const locators = [
        page.locator('xpath=//*[@id="psgn-form"]/div[1]/div[1]/app-payment/div[2]/button[2]'),
        page.locator('app-payment button.btn.btn-primary.hidden-xs'),
        page.locator('app-payment button.btn-primary').filter({ hasText: /pay\s*&\s*book/i }),
        page.locator('button.btn-primary').filter({ hasText: /pay\s*&\s*book/i }),
    ];

    for (const loc of locators) {
        if ((await loc.count()) && (await loc.first().isVisible().catch(() => false))) {
            return loc.first();
        }
    }
    return null;
}

/**
 * On https://pg.irctcpayments.com/pg/api/v2/authRedirect:
 * 1. Click radio button //*[@id="show-qr-div-cccl"]/div/label
 * 2. In the overlay modal, click "Click here to show QR"
 * 3. Wait for the real dynamic QR code to display
 */
async function revealIpayQr(page: Page): Promise<void> {
    logger.step('PAYMENT', 'Activating IRCTC iPay dynamic UPI QR on gateway page…');

    // 1. Click radio button: //*[@id="show-qr-div-cccl"]/div/label
    const radioLocators = [
        page.locator('xpath=//*[@id="show-qr-div-cccl"]/div/label'),
        page.locator('#show-qr-div-cccl label'),
        page.locator('#show-qr-div-cccl'),
        page.locator('label').filter({ hasText: /qr/i }),
        page.locator('input[type="radio"]').filter({ hasText: /qr/i }),
    ];

    let radioClicked = false;
    for (const loc of radioLocators) {
        if ((await loc.count()) && (await loc.first().isVisible().catch(() => false))) {
            await loc.first().scrollIntoViewIfNeeded().catch(() => {});
            await loc.first().click({ timeout: 5000 }).catch(() => {});
            radioClicked = true;
            logger.step('PAYMENT', '✅ Clicked QR radio option (//*[@id="show-qr-div-cccl"]/div/label)');
            break;
        }
    }

    if (!radioClicked) {
        await page.evaluate(() => {
            const el = (document.evaluate('//*[@id="show-qr-div-cccl"]/div/label', document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue ||
                document.querySelector('#show-qr-div-cccl label, #show-qr-div-cccl')) as HTMLElement | null;
            if (el) el.click();
        }).catch(() => {});
    }

    // 2. Click "Click here to show QR" on the overlay modal
    logger.step('PAYMENT', 'Clicking "Click here to show QR" on overlay modal…');
    const qrBtnLocators = [
        page.locator('button, a, div, span').filter({ hasText: /^Click here to show QR$/i }),
        page.locator('button, a, div, span').filter({ hasText: /Click here to show QR/i }),
        page.locator('.modal, [role="dialog"], .popup, [class*="overlay"]').locator('button, a, div, span').filter({ hasText: /show\s*qr/i }),
    ];

    let btnClicked = false;
    for (const loc of qrBtnLocators) {
        if ((await loc.count()) && (await loc.first().isVisible().catch(() => false))) {
            await loc.first().scrollIntoViewIfNeeded().catch(() => {});
            await loc.first().click({ timeout: 3000 }).catch(() => {});
            btnClicked = true;
            logger.step('PAYMENT', '✅ Clicked "Click here to show QR" button');
            break;
        }
    }

    if (!btnClicked) {
        await page.evaluate(() => {
            const btns = [...document.querySelectorAll('button, a, div, span')];
            const target = btns.find(b => /click here to show qr/i.test((b.textContent || '').trim())) as HTMLElement | undefined;
            if (target) {
                target.click();
                return true;
            }
            return false;
        }).catch(() => false);
    }

    // Wait event-driven for dynamic QR code generation (< 3s max)
    const qrTarget = page.locator('canvas, img[src*="data:image"], img[src*="qr" i], [class*="qr" i]').first();
    await qrTarget.waitFor({ state: 'visible', timeout: 3000 }).catch(() => {});
}

/** If the Paytm gateway page has a QR tab / button ("Show QR", "UPI QR"), click it to reveal the QR. */
async function ensureQrVisible(page: Page): Promise<void> {
    try {
        const qrEl = page.locator('img[src*="qr" i], img[alt*="qr" i], canvas, svg, [class*="qr" i]').first();
        if ((await qrEl.count()) && (await qrEl.isVisible().catch(() => false))) {
            logger.step('PAYMENT', '📲 QR code detected on payment gateway page');
            return;
        }

        const qrButtons = page.locator('button, a, div, span, label').filter({
            hasText: /^(scan\s*&?\s*pay|show\s*qr(\s*code)?|upi\s*qr|qr\s*code|generate\s*qr)$/i,
        });
        if ((await qrButtons.count()) && (await qrButtons.first().isVisible().catch(() => false))) {
            await qrButtons.first().click({ timeout: 4000 }).catch(() => {});
            await page.waitForTimeout(1000);
            logger.step('PAYMENT', '📲 Clicked option to display QR code');
        }
    } catch {}
}

function navigatedCheck(targetPage: Page, before: string, activePage: Page): boolean {
    return targetPage.url() !== before || targetPage !== activePage;
}

/**
 * Step 8: Pay & Book → Gateway Redirect → Display Dynamic QR Code (or e-Wallet Confirmation)
 */
export async function stepPayment(page: Page, config: AppConfig): Promise<Page> {
    const provider = config.payment?.provider || 'PAYTM_UPI';
    const isIpay = provider === 'IPAY_UPI';
    const isEwallet = provider === 'IRCTC_EWALLET';

    const providerLabel = isEwallet
        ? 'IRCTC e-Wallet (Instant Payment)'
        : isIpay
        ? 'IRCTC iPay (Direct QR)'
        : 'Multiple Payment Service (Paytm QR)';

    logger.step('PAYMENT', `Step 8: Payment Gateway [Path: ${providerLabel}]…`);

    // Check if the current page or any open tab is on the payment page
    let activePage = page;
    if (!onPaymentPage(activePage)) {
        const anyPaymentTab = page.context().pages().find(p => onPaymentPage(p));
        if (anyPaymentTab) {
            activePage = anyPaymentTab;
            logger.info('PAYMENT', `Switched to open payment tab: ${activePage.url()}`);
        } else {
            const msg = `Not on the payment page (${page.url()}) — run Step 6 first`;
            logger.error('PAYMENT', `❌ ${msg}`);
            throw new Error(msg);
        }
    }

    await dismissModals(activePage, 1500);

    if (isEwallet) {
        // Option C: IRCTC e-Wallet category
        await ensureEwalletCategory(activePage);
    } else if (isIpay) {
        // Option B: IRCTC iPay category & provider
        await ensureIpayCategory(activePage);
        await selectIpayProvider(activePage);
    } else {
        // Option A: Multiple Payment Service & Paytm provider
        await ensureMultiplePaymentCategory(activePage);
        await selectPaytmProvider(activePage);
    }

    const before = activePage.url();
    const pagesBefore = new Set(activePage.context().pages());

    activePage.once('dialog', dialog => {
        logger.info('PAYMENT', `Accepting browser dialog: ${dialog.message().slice(0, 200)}`);
        dialog.accept().catch(() => {});
    });

    let button: Locator | null = null;
    if (isEwallet) {
        const clicked = await clickWalletPayOrDeposit(activePage);
        if (!clicked) {
            throw new Error('Neither Pay & Book nor ADD AND PAY button found for IRCTC e-Wallet');
        }
    } else {
        // Find Pay & Book button: //*[@id="psgn-form"]/div[1]/div[1]/app-payment/div[2]/button[2]
        button = await visiblePayAndBookButton(activePage);
        if (!button) {
            logger.error('PAYMENT', '❌ Pay & Book button (button[2]) not found');
            throw new Error('Pay & Book button not found on payment page');
        }
        await button.scrollIntoViewIfNeeded().catch(() => {});
        await button.click({ timeout: 10000 });
        logger.step('PAYMENT', 'Pay & Book (button[2]) clicked — waiting for gateway redirect & QR code…');
    }

    // Wait for the gateway redirect or a new payment tab to open.
    const deadline = Date.now() + NAV_TIMEOUT_MS;
    let lastProgress = Date.now();
    let lastClick = Date.now();
    let retryCount = 0;
    let autoFailoverTriggered = false;
    let activeProvider = provider;
    let errorText: string | null = null;
    let targetPage: Page = activePage;

    /**
     * The Payment Toggle Trick:
     * Switches temporarily to another payment tab (Netbanking / E-Wallet / iPay) and back
     * to flush and reset IRCTC's frozen payment state on bkgPaymentOptions.
     */
    async function togglePaymentState(pageToToggle: Page, targetProvider: string): Promise<void> {
        logger.info('PAYMENT', '↔ Toggling payment category to reset IRCTC session state…');
        // 1. Dismiss any error toast
        await pageToToggle.evaluate(() => {
            const closeBtns = document.querySelectorAll('.p-toast-icon-close, .p-message-close, button[aria-label="Close"], .alert .close');
            closeBtns.forEach(b => (b as HTMLElement).click());
        }).catch(() => {});

        // 2. Click alternative payment category to reset state
        const resetCategories = targetProvider === 'IRCTC_EWALLET'
            ? ['IRCTC iPay', 'Multiple Payment Service', 'Netbanking']
            : ['Netbanking', 'Net Banking', 'Wallets / Cash Card', 'E-Wallet'];

        for (const alt of resetCategories) {
            const altLoc = pageToToggle.locator('#pay-type .bank-type, span.col-pad').filter({ hasText: new RegExp(alt, 'i') }).first();
            if ((await altLoc.count().catch(() => 0)) && (await altLoc.isVisible().catch(() => false))) {
                await altLoc.click({ timeout: 3000 }).catch(() => {});
                await pageToToggle.waitForTimeout(2000);
                break;
            }
        }

        // 3. Return to target provider
        if (targetProvider === 'IRCTC_EWALLET') {
            await ensureEwalletCategory(pageToToggle).catch(() => {});
        } else if (targetProvider === 'IPAY_UPI') {
            await ensureIpayCategory(pageToToggle).catch(() => {});
            await selectIpayProvider(pageToToggle).catch(() => {});
        } else {
            await ensureMultiplePaymentCategory(pageToToggle).catch(() => {});
            await selectPaytmProvider(pageToToggle).catch(() => {});
        }
        await pageToToggle.waitForTimeout(1000);
    }

    while (Date.now() < deadline) {
        errorText = await paymentErrorText(activePage);

        // Check if a new tab / popup window opened
        const newPages = activePage.context().pages().filter(p => !pagesBefore.has(p) && !p.isClosed());
        if (newPages.length > 0) {
            targetPage = newPages[newPages.length - 1];
            logger.step('PAYMENT', `🔗 New payment tab opened: ${targetPage.url()}`);
            break;
        }

        // Check if current page redirected away from payment options
        if (activePage.url() !== before && !onPaymentPage(activePage)) {
            targetPage = activePage;
            logger.step('PAYMENT', `🔗 Redirected to: ${targetPage.url()}`);
            break;
        }

        if (await isSessionErrorPage(activePage)) break;

        // For e-Wallet: check if Transaction Password / OTP modal appears on page
        if (isEwallet) {
            const hasTxnPassword = await activePage.locator('input[type="password"], input[name*="txn" i], input[placeholder*="Password" i]').first().isVisible().catch(() => false);
            const hasOtp = await activePage.locator('input[placeholder*="OTP" i], input[name*="otp" i]').first().isVisible().catch(() => false);
            if (hasTxnPassword || hasOtp) {
                targetPage = activePage;
                logger.step('PAYMENT', '🔑 Transaction Password / OTP prompt detected on payment page');
                break;
            }
        }

        // V2 Dual-Gateway Auto-Failover: only for UPI options (iPay <-> Paytm UPI)
        if (!isEwallet && !autoFailoverTriggered && (errorText || (Date.now() - lastClick >= 6000 && !navigatedCheck(targetPage, before, activePage)))) {
            autoFailoverTriggered = true;
            const fallbackProvider = activeProvider === 'IPAY_UPI' ? 'PAYTM_UPI' : 'IPAY_UPI';
            logger.warn('PAYMENT', `🛡️ Primary gateway (${activeProvider}) encountered congestion/error. AUTO-FAILOVER triggered → Switching to ${fallbackProvider}...`);
            activeProvider = fallbackProvider;
            lastClick = Date.now();

            await togglePaymentState(activePage, activeProvider);
            const payBtn = (await visiblePayAndBookButton(activePage)) || button;
            if (payBtn) {
                await payBtn.scrollIntoViewIfNeeded().catch(() => {});
                await payBtn.click({ timeout: 5000 }).catch(() => {});
                logger.step('PAYMENT', `Pay & Book clicked for fallback provider (${activeProvider})`);
            }
        } else if (errorText && Date.now() - lastClick >= 5000 && retryCount < 3) {
            retryCount++;
            lastClick = Date.now();
            logger.warn('PAYMENT', `⚠️ IRCTC showed "${errorText}" — running toggle trick to reset payment state (retry ${retryCount}/3)…`);
            await togglePaymentState(activePage, activeProvider);
            if (isEwallet) {
                await clickWalletPayOrDeposit(activePage);
            } else {
                const payBtn = (await visiblePayAndBookButton(activePage)) || button;
                if (payBtn) {
                    await payBtn.scrollIntoViewIfNeeded().catch(() => {});
                    await payBtn.click({ timeout: 5000 }).catch(() => {});
                    logger.step('PAYMENT', `Pay & Book re-clicked after state reset (retry ${retryCount}/3)`);
                }
            }
        }

        if (Date.now() - lastProgress >= 10000) {
            lastProgress = Date.now();
            const remaining = Math.round((deadline - Date.now()) / 1000);
            logger.info('PAYMENT', `⏳ Waiting for payment redirect/confirmation… ${remaining}s left (at ${activePage.url()})`);
        }
        await activePage.waitForTimeout(500);
    }

    errorText = errorText ?? (await paymentErrorText(activePage));
    const navigated = targetPage.url() !== before || targetPage !== activePage;
    const hasTxnPrompt = isEwallet && await targetPage.evaluate(() => {
        const pass = document.querySelector('input[type="password"], input[placeholder*="Password" i], input[placeholder*="OTP" i]');
        return !!pass;
    }).catch(() => false);

    if (/\/nget\/error/i.test(targetPage.url()) || (await isSessionErrorPage(targetPage))) {
        logger.error('PAYMENT', '❌ IRCTC invalidated the session ("Sorry!!! Please Try again")');
        await reopenSearchPage(targetPage);
        throw new Error('IRCTC session error after Pay & Book.');
    }

    if (!navigated && !hasTxnPrompt) {
        const html = await activePage.content().catch(() => '');
        if (html) {
            const out = path.join(process.cwd(), 'payment-card.html');
            fs.writeFileSync(out, html);
            logger.error('PAYMENT', `Payment did not advance — snapshot saved to ${out}`);
        }
        throw new Error(
            'Pay & Book did not advance' +
            (errorText ? ` — IRCTC showed: "${errorText}"` : '')
        );
    }

    if (errorText) {
        logger.info('PAYMENT', `ℹ️ IRCTC showed "${errorText}" first, but payment advance succeeded`);
    }

    // Bring payment tab to front in Chrome
    await targetPage.bringToFront().catch(() => {});

    // Option C: IRCTC e-Wallet Flow
    if (isEwallet) {
        await targetPage.screenshot({ path: path.join(process.cwd(), 'screenshot_step8.png') }).catch(() => {});
        logger.step('PAYMENT', `✅ IRCTC e-Wallet payment initiated at: ${targetPage.url()}`);
        logger.step('PAYMENT', '⏳ Monitoring for Transaction Password, OTP, or Ticket Confirmation…');

        const ewalletDeadline = Date.now() + 180000;
        let lastEwLog = Date.now();

        while (Date.now() < ewalletDeadline) {
            if (targetPage.isClosed()) break;
            const u = await targetPage.evaluate(() => window.location.href).catch(() => targetPage.url());

            // Redirect back to IRCTC ticket confirmation / PNR page
            if (/ticket-confirmation|pnr-enquiry|booking-confirmation|printTicket|ersPrint/i.test(u)) {
                logger.step('PAYMENT', `🎉 PAYMENT SUCCESSFUL! IRCTC Ticket Confirmation reached: ${u}`);
                await targetPage.screenshot({ path: path.join(process.cwd(), 'ticket_confirmation.png') }).catch(() => {});
                break;
            }

            // Check if transaction password or OTP input is visible
            const txnInput = targetPage.locator('input[type="password"], input[name*="txn" i], input[placeholder*="Password" i], input[placeholder*="OTP" i]').first();
            if ((await txnInput.count().catch(() => 0)) > 0 && (await txnInput.isVisible().catch(() => false))) {
                if (Date.now() - lastEwLog >= 10000) {
                    logger.step('PAYMENT', '🔑 Transaction Password / OTP prompt detected! Please enter credentials if prompted.');
                }
            }

            // Deposit page
            if (/ewallet-deposit/i.test(u)) {
                logger.warn('PAYMENT', `💳 On IRCTC e-Wallet Deposit page: ${u} — Complete top-up to proceed.`);
                break;
            }

            // Gateway failure or cancellation
            if (/paymenterror|failure|cancelled|txnFailure/i.test(u)) {
                logger.warn('PAYMENT', `⚠️ e-Wallet payment reported failure or cancellation: ${u}`);
                break;
            }

            // Periodic heartbeat log every 15s
            if (Date.now() - lastEwLog >= 15000) {
                lastEwLog = Date.now();
                const remaining = Math.round((ewalletDeadline - Date.now()) / 1000);
                logger.info('PAYMENT', `⏳ Waiting for IRCTC e-Wallet payment completion… ${remaining}s remaining (${u})`);
            }

            await targetPage.waitForTimeout(1000);
        }

        return targetPage;
    }

    // Wait for the gateway page DOM to load (UPI options)
    await targetPage.waitForLoadState('domcontentloaded').catch(() => {});

    // Bring payment tab to front in Chrome so user can see QR code immediately
    await targetPage.bringToFront().catch(() => {});

    // Fast-path wait for gateway scripts / QR code elements to mount
    await targetPage.locator('button, a, label, #show-qr-div-cccl, [class*="qr" i]').first().waitFor({ state: 'visible', timeout: 3500 }).catch(() => {});

    // Trigger QR visibility based on gateway type
    if (activeProvider === 'IPAY_UPI' || /irctcpayments\.com/i.test(targetPage.url())) {
        await revealIpayQr(targetPage);
    } else {
        await ensureQrVisible(targetPage);
    }

    // Save screenshots for the QR code and dashboard
    const qrShotPath = path.join(process.cwd(), 'qr_payment.png');
    let qrElementCaptured = false;
    try {
        const qrSelectors = [
            'canvas',
            'img[src*="data:image"]',
            'img[src*="qr" i]',
            'img[alt*="qr" i]',
            '[class*="qrcode" i]',
            '[class*="qr-code" i]',
            '[class*="qrCode" i]',
            '[id*="qrcode" i]',
            '[id*="qrCode" i]',
            '[class*="upfrontQr" i]',
            'svg[class*="qr" i]',
        ];
        for (const sel of qrSelectors) {
            const loc = targetPage.locator(sel);
            const count = await loc.count().catch(() => 0);
            for (let i = 0; i < count; i++) {
                const el = loc.nth(i);
                if (await el.isVisible().catch(() => false)) {
                    const box = await el.boundingBox().catch(() => null);
                    if (box && box.width >= 70 && box.height >= 70 && box.width < 900 && box.height < 900) {
                        await el.screenshot({ path: qrShotPath }).catch(() => {});
                        if (fs.existsSync(qrShotPath) && fs.statSync(qrShotPath).size > 500) {
                            qrElementCaptured = true;
                            logger.step('PAYMENT', `📸 Captured crisp QR element (${Math.round(box.width)}x${Math.round(box.height)}) to qr_payment.png`);
                            break;
                        }
                    }
                }
            }
            if (qrElementCaptured) break;
        }
    } catch (e) {
        logger.info('PAYMENT', `QR crop attempt note: ${e}`);
    }

    if (!qrElementCaptured) {
        await targetPage.screenshot({ path: qrShotPath }).catch(() => {});
    }
    await targetPage.screenshot({ path: path.join(process.cwd(), 'screenshot_step8.png') }).catch(() => {});

    logger.step('PAYMENT', `✅ Payment page ready: ${targetPage.url()}`);
    logger.step('PAYMENT', '📲 QR Code is on screen — SCAN WITH UPI APP (GPay/PhonePe/Paytm/BHIM) TO PAY!');

    // Post-Payment Watcher:
    // Watch for payment completion and automatic redirect back to IRCTC ticket confirmation
    const paymentDeadline = Date.now() + 180000; // 3 minutes QR validity
    let lastLog = Date.now();
    logger.step('PAYMENT', '⏳ Actively monitoring for UPI payment confirmation and IRCTC PNR redirect…');

    while (Date.now() < paymentDeadline) {
        if (targetPage.isClosed()) break;
        const u = await targetPage.evaluate(() => window.location.href).catch(() => targetPage.url());

        // Redirect back to IRCTC ticket confirmation / PNR page
        if (/ticket-confirmation|pnr-enquiry|booking-confirmation|printTicket|ersPrint/i.test(u)) {
            logger.step('PAYMENT', `🎉 PAYMENT SUCCESSFUL! IRCTC Ticket Confirmation reached: ${u}`);
            await targetPage.screenshot({ path: path.join(process.cwd(), 'ticket_confirmation.png') }).catch(() => {});
            break;
        }

        // Gateway failure or cancellation
        if (/paymenterror|failure|cancelled|txnFailure/i.test(u)) {
            logger.warn('PAYMENT', `⚠️ Payment gateway reported failure or cancellation: ${u}`);
            break;
        }

        // Periodic heartbeat log every 15s
        if (Date.now() - lastLog >= 15000) {
            lastLog = Date.now();
            const remaining = Math.round((paymentDeadline - Date.now()) / 1000);
            logger.info('PAYMENT', `⏳ Waiting for UPI payment scan & approval on phone… ${remaining}s left on QR`);
        }

        await targetPage.waitForTimeout(1000);
    }

    return targetPage;
}
