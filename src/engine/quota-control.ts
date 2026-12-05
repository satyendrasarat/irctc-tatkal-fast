// ══════════════════════════════════════════════════════════════
//  QUOTA CONTROL — Read / select / verify the IRCTC quota dropdown
// ══════════════════════════════════════════════════════════════

import { Page } from 'playwright';
import { AppConfig } from '../config/config-schema';
import { normalizeQuota, quotaMatchesLabel, getQuotaAliases } from '../config/quota';
import { dismissModals } from './anti-detect';
import { CSS } from './selectors';
import { logger } from '../utils/logger';

/** Text currently shown by the quota dropdown ('' when not rendered yet). */
export async function readQuotaLabel(page: Page): Promise<string> {
    try {
        const text = await page.evaluate(() => {
            const host = document.querySelector('p-dropdown#journeyQuota, p-dropdown[formcontrolname="journeyQuota"], p-dropdown[formcontrolname="quota"]');
            if (!host) return '';
            const labelEl = host.querySelector('.p-dropdown-label, .ui-dropdown-label, label, span.p-inputtext, .ui-inputtext');
            if (labelEl && labelEl.textContent) return labelEl.textContent.trim();
            return (host.getAttribute('aria-label') || host.textContent || '').trim();
        });
        if (text) return text;
    } catch {}

    const host = page.locator(CSS.QUOTA_DROPDOWN).first();
    const label = host.locator('.p-dropdown-label, .ui-dropdown-label, .p-inputtext').first();
    return label.innerText({ timeout: 600 }).then(t => t.trim()).catch(() => '');
}

/** Close an open PrimeNG dropdown panel so it cannot cover the Search button. */
async function closeOpenDropdown(page: Page): Promise<void> {
    try {
        const panel = page.locator('.p-dropdown-panel, .ui-dropdown-panel').first();
        if (await panel.isVisible().catch(() => false)) {
            await page.keyboard.press('Escape');
            await panel.waitFor({ state: 'hidden', timeout: 1000 }).catch(() => {});
        }
    } catch {}
}

/**
 * Make the quota dropdown match `config.journey.quota` (GENERAL / TATKAL /
 * PREMIUM TATKAL). Safe to call before every search — it is a no-op when the
 * dropdown already shows the right value.
 *
 * @returns true when the form shows the requested quota afterwards.
 */
export async function ensureQuota(page: Page, config: AppConfig, logTag = 'QUOTA'): Promise<boolean> {
    const quota = normalizeQuota(config.journey.quota);
    const aliases = getQuotaAliases(quota);
    const allTargets = [quota, ...aliases];
    const t0 = Date.now();

    // 1. Fast check: is requested quota already selected?
    let current = await readQuotaLabel(page);
    if (quotaMatchesLabel(current, quota)) {
        await closeOpenDropdown(page);
        logger.step(logTag, `Quota: ${quota} (already selected: "${current}")`);
        return true;
    }

    // 2. Clear any blocking modal, calendar, or autocomplete overlays
    await dismissModals(page, 500).catch(() => {});
    await page.evaluate(() => {
        if (document.activeElement instanceof HTMLElement) {
            document.activeElement.blur();
        }
        document.querySelectorAll('.ui-datepicker, .p-datepicker, .ui-autocomplete-panel, .p-autocomplete-panel').forEach(el => {
            (el as HTMLElement).style.display = 'none';
        });
    }).catch(() => {});

    const triggerSelector = [
        'p-dropdown[formcontrolname="journeyQuota"] .ui-dropdown-trigger',
        'p-dropdown[formcontrolname="journeyQuota"] .p-dropdown-trigger',
        'p-dropdown[formcontrolname="journeyQuota"] .ui-dropdown',
        'p-dropdown[formcontrolname="journeyQuota"] .p-dropdown',
        'p-dropdown[formcontrolname="journeyQuota"] .ui-dropdown-label',
        'p-dropdown[formcontrolname="journeyQuota"] .p-dropdown-label',
        'p-dropdown#journeyQuota .ui-dropdown-trigger',
        'p-dropdown#journeyQuota .p-dropdown-trigger',
        'p-dropdown#journeyQuota .ui-dropdown',
        'p-dropdown#journeyQuota .p-dropdown',
        'p-dropdown[formcontrolname="quota"] .ui-dropdown-trigger',
        'p-dropdown[formcontrolname="quota"] .p-dropdown'
    ].join(', ');

    // Try up to 3 robust passes
    for (let attempt = 1; attempt <= 3; attempt++) {
        logger.debug(logTag, `Selecting quota "${quota}" (attempt ${attempt}/3)...`);

        // Close any stale panel first to ensure clean state
        await page.keyboard.press('Escape').catch(() => {});
        await page.waitForTimeout(80);

        // A. Open dropdown via real Playwright click with JS fallback
        const trigger = page.locator(triggerSelector).first();
        if (await trigger.isVisible().catch(() => false)) {
            await trigger.click({ force: true, timeout: 2000 }).catch(() => {});
        } else {
            await page.evaluate(() => {
                const host = document.querySelector('p-dropdown#journeyQuota, p-dropdown[formcontrolname="journeyQuota"], p-dropdown[formcontrolname="quota"]');
                const btn = (host?.querySelector('.ui-dropdown-trigger, .p-dropdown-trigger, .ui-dropdown, .p-dropdown, .ui-dropdown-label, .p-dropdown-label') || host) as HTMLElement | null;
                btn?.click();
            }).catch(() => {});
        }

        // B. Wait for dropdown panel to be rendered and visible
        const panel = page.locator('.ui-dropdown-panel, .p-dropdown-panel').first();
        await panel.waitFor({ state: 'visible', timeout: 1800 }).catch(() => {});

        // C. Look for matching option in the panel and click it
        let optionClicked = false;

        // Try with Playwright locators for each alias
        for (const target of allTargets) {
            const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            const itemLocator = page.locator('.ui-dropdown-panel li, .p-dropdown-panel li, li[role="option"]')
                .filter({ hasText: new RegExp(`(^|\\s)${escaped}(\\s|\\(|$)`, 'i') })
                .first();

            if (await itemLocator.isVisible().catch(() => false)) {
                await itemLocator.scrollIntoViewIfNeeded().catch(() => {});
                await itemLocator.click({ force: true, timeout: 1500 }).catch(() => {});
                optionClicked = true;
                break;
            }
        }

        // Fallback: DOM query selector click inside page context
        if (!optionClicked) {
            optionClicked = await page.evaluate((targets) => {
                const norm = (v: string) => (v || '').toUpperCase().replace(/\s+/g, ' ').trim();
                const items = Array.from(document.querySelectorAll('.ui-dropdown-panel li, .p-dropdown-panel li, li[role="option"]'));
                for (const t of targets) {
                    const target = norm(t);
                    const hit = items.find(i => {
                        const txt = norm(i.textContent || '');
                        const aria = norm(i.getAttribute('aria-label') || '');
                        return txt === target || aria === target || txt.startsWith(`${target} (`) || txt.startsWith(`${target} -`) || (target.length >= 3 && txt.includes(target));
                    });
                    if (hit) {
                        (hit as HTMLElement).scrollIntoView?.({ block: 'nearest' });
                        (hit as HTMLElement).click();
                        hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
                        return true;
                    }
                }
                return false;
            }, allTargets).catch(() => false);
        }

        // D. Verify if dropdown now reflects requested quota
        await page.waitForTimeout(200);
        current = await readQuotaLabel(page);
        if (quotaMatchesLabel(current, quota)) {
            await closeOpenDropdown(page);
            logger.step(logTag, `Quota: ${quota} (${Date.now() - t0}ms)`);
            return true;
        }

        // E. Direct Angular / PrimeNG component model setter fallback
        const modelUpdated = await page.evaluate((targets) => {
            const norm = (v: string) => (v || '').toUpperCase().replace(/\s+/g, ' ').trim();
            const dd = document.querySelector('p-dropdown#journeyQuota, p-dropdown[formcontrolname="journeyQuota"], p-dropdown[formcontrolname="quota"]') as any;
            if (!dd) return false;

            const comp = (window as any).ng?.getComponent?.(dd);
            if (comp && comp.options && Array.isArray(comp.options)) {
                for (const t of targets) {
                    const target = norm(t);
                    const opt = comp.options.find((o: any) => {
                        const lbl = norm(o.label || '');
                        const val = norm(o.value || '');
                        return lbl === target || val === target || lbl.startsWith(`${target} (`);
                    });
                    if (opt) {
                        comp.selectItem({ originalEvent: new Event('change'), preventDefault: () => {} }, opt);
                        comp.cd?.detectChanges?.();
                        return true;
                    }
                }
            }
            return false;
        }, allTargets).catch(() => false);

        if (modelUpdated) {
            await page.waitForTimeout(200);
            current = await readQuotaLabel(page);
            if (quotaMatchesLabel(current, quota)) {
                await closeOpenDropdown(page);
                logger.step(logTag, `Quota: ${quota} via Angular model (${Date.now() - t0}ms)`);
                return true;
            }
        }

        await dismissModals(page, 500).catch(() => {});
        await page.waitForTimeout(250);
    }

    await closeOpenDropdown(page);
    logger.error(
        logTag,
        `❌ Quota mismatch: wanted "${quota}" (aliases: [${aliases.join(', ')}]) but dropdown shows "${current || '(empty)'}" — search would use the wrong quota!`
    );
    return false;
}
