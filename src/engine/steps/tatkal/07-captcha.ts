// ══════════════════════════════════════════════════════════════
//  STEP 7 — REVIEW-PAGE CAPTCHA (TATKAL ONLY)
//  Only FILLS the captcha. The single Continue click that advances to payment
//  belongs to Step 6, which runs after this step in the TATKAL flow.
//
//  GENERAL's flow omits this step entirely (no captcha input is rendered).
// ══════════════════════════════════════════════════════════════

import { Page } from 'playwright';
import { AppConfig } from '../../../config/config-schema';
import { flowForQuota } from '../../../config/quota';
import { CSS } from '../../selectors';
import { sleep } from '../../anti-detect';
import { solveCaptcha, getCaptchaBase64, fillCaptchaInput, refreshCaptcha } from '../../captcha-solver';
import { logger } from '../../../utils/logger';

export async function stepCaptcha(page: Page, config: AppConfig): Promise<void> {
    logger.step('CAPTCHA', 'Review-page captcha…');

    // The remembered flow decides whether a captcha step exists at all.
    const { key, flow } = flowForQuota(config);
    if (!flow.steps.includes('captcha')) {
        logger.info(
            'CAPTCHA',
            `ℹ️ ${key} flow has no review captcha — skipping (Step 6 continues straight to payment)`
        );
        return;
    }

    const captchaInput = page.locator(CSS.CAPTCHA_INPUT).first();
    if (!(await captchaInput.isVisible().catch(() => false))) {
        logger.info('CAPTCHA', 'No review captcha input is visible — nothing to solve');
        return;
    }

    for (let attempt = 1; attempt <= config.captcha.maxRetries; attempt++) {
        logger.step('CAPTCHA', `OCR attempt ${attempt}/${config.captcha.maxRetries}…`);

        try {
            const base64 = await getCaptchaBase64(page, CSS.CAPTCHA_IMG);
            if (!base64) throw new Error('Failed to extract captcha image');

            const answer = await solveCaptcha(base64, config.captcha);
            await fillCaptchaInput(page, CSS.CAPTCHA_INPUT, answer);
            await page.waitForTimeout(200);

            const filled = await captchaInput.inputValue().catch(() => '');
            if (!filled.trim()) throw new Error('Captcha input is still empty after filling');

            logger.step('CAPTCHA', `✅ Captcha "${answer}" filled — Step 6 will click Continue`);
            return;
        } catch (err) {
            logger.warn('CAPTCHA', `OCR attempt ${attempt} failed: ${err}`);
            if (attempt < config.captcha.maxRetries) {
                // Anti-stale: capture old src before refreshing
                const oldSrc = await page.evaluate((sel) => {
                    const img = document.querySelector(sel) as HTMLImageElement | null;
                    return img ? img.src : '';
                }, CSS.CAPTCHA_IMG).catch(() => '');

                await refreshCaptcha(page);

                // Wait until new captcha image loads in DOM
                for (let poll = 0; poll < 15; poll++) {
                    await sleep(200);
                    const newSrc = await page.evaluate((sel) => {
                        const img = document.querySelector(sel) as HTMLImageElement | null;
                        return img ? img.src : '';
                    }, CSS.CAPTCHA_IMG).catch(() => '');
                    if (newSrc && newSrc !== oldSrc) {
                        logger.info('CAPTCHA', '✓ New captcha image loaded');
                        break;
                    }
                }
            }
        }
    }

    throw new Error('Could not solve the review captcha — solve it manually, then run Step 6');
}
