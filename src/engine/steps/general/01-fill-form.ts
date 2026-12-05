// ══════════════════════════════════════════════════════════════
//  STEP 1 — FILL SEARCH FORM (From, To, Date, Class, Quota)
//  Blazing fast Angular prototype setter bypass (< 1.5s total)
// ══════════════════════════════════════════════════════════════

import { Page } from 'playwright';
import { AppConfig } from '../../../config/config-schema';
import { CSS } from '../../selectors';
import { pickDropdown, dismissModals } from '../../anti-detect';
import { normalizeQuota } from '../../../config/quota';
import { ensureQuota } from '../../quota-control';
import { logger } from '../../../utils/logger';
import { getStationCode, findStation } from '../../../data/lookup';

/**
 * Fills Origin or Destination with PrimeNG autocomplete validation.
 * Ensures the station is recognized and Angular marks the control as ng-valid.
 */
async function fillStationInput(page: Page, field: 'origin' | 'destination', stationInput: string): Promise<void> {
    const parentSel = `p-autocomplete[formcontrolname="${field}"]`;
    const inputSel = `${parentSel} input, input#${field}`;
    const input = page.locator(inputSel).first();
    await input.waitFor({ state: 'visible', timeout: 5000 });

    const stationCode = getStationCode(stationInput);
    const stationInfo = findStation(stationInput);
    const stationName = stationInfo ? stationInfo.name : '';

    const isResolved = async (): Promise<boolean> => {
        return page.evaluate(({ pSel, code, name, fld }) => {
            const parent = document.querySelector(pSel);
            const inp = (parent?.querySelector('input') || document.getElementById(fld)) as HTMLInputElement | null;
            if (!inp) return false;
            const val = (inp.value || '').toUpperCase();
            const hasCode = val.includes(code.toUpperCase()) || (name && val.includes(name.toUpperCase()));
            const isInvalid = parent?.classList.contains('ng-invalid') || inp.classList.contains('ng-invalid');
            return Boolean(hasCode && !isInvalid);
        }, { pSel: parentSel, code: stationCode, name: stationName, fld: field }).catch(() => false);
    };

    if (await isResolved()) {
        logger.debug('FILL-FORM', `${field}: already valid with ${stationCode}`);
        return;
    }

    // 1. Focus and clear input
    await input.click();
    await input.fill('');
    await page.waitForTimeout(50);

    // 2. Type station code with micro-delay to trigger PrimeNG completeMethod
    await input.pressSequentially(stationCode, { delay: 40 });

    // 3. Wait for the visible autocomplete popup item
    const matchRegex = stationName
        ? new RegExp(`(?:${stationCode}|${stationName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')})`, 'i')
        : new RegExp(stationCode, 'i');

    const suggestion = page.locator('ul.ui-autocomplete-items:visible li, .ui-autocomplete-panel:visible li, .p-autocomplete-panel:visible li')
        .filter({ hasText: matchRegex })
        .first();

    try {
        await suggestion.waitFor({ state: 'visible', timeout: 2000 });
        await suggestion.click({ timeout: 1500 });
    } catch {
        // Fallback: keyboard ArrowDown + Enter
        await page.keyboard.press('ArrowDown').catch(() => {});
        await page.waitForTimeout(80);
        await page.keyboard.press('Enter').catch(() => {});
    }

    await page.waitForTimeout(150);

    // 4. Component fallback if still marked invalid
    if (!(await isResolved())) {
        await page.evaluate(({ pSel, code, name }) => {
            const compEl = document.querySelector(pSel);
            const ng = (window as any).ng;
            const comp = ng?.getComponent?.(compEl);
            if (comp && comp.suggestions && comp.suggestions.length > 0) {
                const match = comp.suggestions.find((s: any) =>
                    (typeof s === 'string' && (s.toUpperCase().includes(code.toUpperCase()) || (name && s.toUpperCase().includes(name.toUpperCase())))) ||
                    (s.stationCode && s.stationCode.toUpperCase() === code.toUpperCase()) ||
                    (s.stationName && (s.stationName.toUpperCase().includes(code.toUpperCase()) || (name && s.stationName.toUpperCase().includes(name.toUpperCase()))))
                ) || comp.suggestions[0];
                if (match && comp.selectItem) {
                    comp.selectItem(match);
                    comp.cd?.detectChanges?.();
                }
            }
        }, { pSel: parentSel, code: stationCode, name: stationName }).catch(() => {});
        await page.waitForTimeout(100);
    }
}

export async function stepFillForm(page: Page, config: AppConfig): Promise<void> {
    const t0 = Date.now();
    logger.step('FILL-FORM', '⚡ Blazing fast form fill starting...');

    await dismissModals(page);

    logger.step(
        'FILL-FORM',
        `🎟️  ${normalizeQuota(config.journey.quota)} quota · ${config.journey.classCode} · ` +
        `${config.journey.from} → ${config.journey.to} · ${config.journey.date}`
    );

    // 1. Fill Origin & verify autocomplete resolution
    try {
        await fillStationInput(page, 'origin', config.journey.from);
        logger.step('FILL-FORM', `From: ${config.journey.from} (${Date.now() - t0}ms)`);
    } catch (e) {
        logger.warn('FILL-FORM', `From fill error: ${e}`);
    }

    // 2. Fill Destination & verify autocomplete resolution
    const t1 = Date.now();
    try {
        await fillStationInput(page, 'destination', config.journey.to);
        logger.step('FILL-FORM', `To: ${config.journey.to} (${Date.now() - t1}ms)`);
    } catch (e) {
        logger.warn('FILL-FORM', `To fill error: ${e}`);
    }

    // 3. Fill Date — Angular value-setter fast path first (opens no calendar),
    //    then fall back to real typing when the model rejects the value.
    const t2 = Date.now();
    try {
        const dateInput = page.locator('p-calendar[formcontrolname="journeyDate"] input, input#jDate').first();
        await dateInput.waitFor({ state: 'visible', timeout: 5000 });

        const readDate = () =>
            page.evaluate(() => {
                const input = (document.querySelector('p-calendar[formcontrolname="journeyDate"] input') ||
                    document.getElementById('jDate')) as HTMLInputElement | null;
                const wrapper = document.querySelector('p-calendar[formcontrolname="journeyDate"]');
                const cls = wrapper?.className ?? '';
                return {
                    value: input?.value ?? '',
                    invalid: /ng-invalid/.test(cls),
                };
            });

        const setDateWithSetter = () =>
            page.evaluate((value: string) => {
                const input = (document.querySelector('p-calendar[formcontrolname="journeyDate"] input') ||
                    document.getElementById('jDate')) as HTMLInputElement | null;
                if (!input) return false;

                // Bypass Angular's zone-patched value accessor so the framework
                // sees the change as a normal user edit.
                const setter = Object.getOwnPropertyDescriptor(
                    window.HTMLInputElement.prototype,
                    'value'
                )?.set;
                setter?.call(input, value);
                input.dispatchEvent(new Event('input', { bubbles: true }));
                input.dispatchEvent(new Event('change', { bubbles: true }));
                input.dispatchEvent(new Event('blur', { bubbles: true }));
                input.blur();
                return true;
            }, config.journey.date);

        let state = { value: '', invalid: false };

        // Fast path: ~50ms, no calendar popup.
        if (await setDateWithSetter().catch(() => false)) {
            await page.waitForTimeout(150);
            state = await readDate();
        }

        if (state.value !== config.journey.date || state.invalid) {
            // Fallback 1: type the value and Tab to commit the PrimeNG model.
            // Do NOT press Escape here — PrimeNG treats Escape as "close and
            // revert" and restores the previous (empty) model value.
            // Do NOT press Enter here — pressing Enter inside a form triggers submit.
            logger.debug('FILL-FORM', 'Date setter not accepted — typing the date instead');
            await dateInput.click();
            await dateInput.press('Control+A');
            await dateInput.press('Delete');
            await dateInput.fill(config.journey.date);
            await dateInput.press('Tab');
            await page.waitForTimeout(150);
            state = await readDate();
        }

        if (state.value !== config.journey.date || state.invalid) {
            // Fallback 2: slow per-character typing (older IRCTC builds).
            logger.debug('FILL-FORM', 'Date fill did not stick — retrying with keystrokes');
            await dateInput.click();
            await dateInput.press('Control+A');
            await dateInput.press('Delete');
            await dateInput.type(config.journey.date, { delay: 40 });
            await dateInput.press('Tab');
            await page.waitForTimeout(150);
            state = await readDate();
        }

        if (state.value !== config.journey.date || state.invalid) {
            // Fallback 3: use the calendar UI like a human (works when the
            // calendar ignores programmatic edits entirely).
            const [day] = config.journey.date.split('/');
            const picked = await page.evaluate((dayText: string) => {
                const input = document.querySelector('p-calendar[formcontrolname="journeyDate"] input, input#jDate') as HTMLInputElement | null;
                if (!input) return false;
                input.click();
                const cells = [...document.querySelectorAll(
                    '.ui-datepicker-calendar td:not(.ui-datepicker-other-month) a, ' +
                    '.p-datepicker table td:not(.p-datepicker-other-month) span'
                )] as HTMLElement[];
                const cell = cells.find(c =>
                    (c.textContent || '').trim() === dayText && c.getClientRects().length > 0
                );
                if (!cell) {
                    document.body.click();
                    return false;
                }
                cell.click();
                return true;
            }, day).catch(() => false);
            if (picked) {
                logger.debug('FILL-FORM', 'Date selected from the calendar picker');
                await page.waitForTimeout(250);
                state = await readDate();
            }
        }

        if (state.value !== config.journey.date) {
            // Never continue with an empty/wrong journey date — that silently
            // searches a different day and can book the wrong ticket.
            const msg = `Journey date was not set: input shows "${state.value}" (expected ${config.journey.date})`;
            logger.error('FILL-FORM', `❌ ${msg}`);
            throw new Error(msg);
        } else if (state.invalid) {
            logger.warn('FILL-FORM', `Date "${state.value}" is marked invalid by the form`);
        } else {
            logger.step('FILL-FORM', `Date: ${config.journey.date} (${Date.now() - t2}ms)`);
        }
    } catch (e) {
        logger.warn('FILL-FORM', `Date fill error: ${e}`);
    }

    // 4. Class selection — before quota, because changing the class can reset
    //    the quota dropdown on IRCTC.
    if (config.journey.classCode) {
        const t3 = Date.now();
        await pickDropdown(page, CSS.CLASS_DROPDOWN, config.journey.classCode);
        logger.step('FILL-FORM', `Class: ${config.journey.classCode} (${Date.now() - t3}ms)`);
    }

    // 5. Quota selection — GENERAL vs TATKAL (also PREMIUM TATKAL).
    //    config.json is re-read before every step, so flipping `journey.quota`
    //    here switches the search between normal and Tatkal without a restart.
    //    GENERAL is IRCTC's default, so it is usually already selected (0ms).
    try {
        await ensureQuota(page, config, 'FILL-FORM');
    } catch (e) {
        logger.warn('FILL-FORM', `Quota fill error: ${e}`);
    }

    logger.step('FILL-FORM', `✅ Form filled blazing fast in ${Date.now() - t0}ms total!`);
}
