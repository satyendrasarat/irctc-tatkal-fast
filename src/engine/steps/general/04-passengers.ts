// ══════════════════════════════════════════════════════════════
//  STEP 4 — FILL PASSENGER DETAILS (V2 HIGH-SPEED FAST PATH)
//  Engineered for <400ms multi-passenger injection:
//    1. Dynamic multi-row expansion for up to 4 passengers
//    2. Direct Angular DOM binding via native prototype setters
//    3. Simultaneous event dispatch (input, change, blur) with bubbles
//    4. Instant verification with automatic fallback safeguard
// ══════════════════════════════════════════════════════════════

import { Locator, Page } from 'playwright';
import { AppConfig, PassengerConfig } from '../../../config/config-schema';
import { logger } from '../../../utils/logger';

const ROW = 'app-passenger';

/** Map config gender to select option value */
function genderValue(gender: string): string {
    const key = (gender || '').trim().toUpperCase();
    if (key.startsWith('F')) return 'F';
    if (key.startsWith('T')) return 'T';
    return 'M';
}

/** Map berth preference to option code: "LB", "MB", "UB", "SL", "SU", etc. */
function berthValue(pref: string): string {
    const text = (pref || '').trim();
    const inParens = text.match(/\(([A-Z]{2})\)/i);
    if (inParens) return inParens[1].toUpperCase();
    if (/^[A-Z]{2}$/i.test(text)) return text.toUpperCase();
    const known: Record<string, string> = {
        lower: 'LB',
        middle: 'MB',
        upper: 'UB',
        'side lower': 'SL',
        'side upper': 'SU',
    };
    return known[text.toLowerCase().replace(/\s+/g, ' ')] || '';
}

/**
 * Fully prepare the passenger table by matching the exact number of rows in config BEFORE filling.
 * - If currentRows < targetCount: clicks "+ Add Passenger" with strict single-clicks until targetCount rows are mounted.
 * - If currentRows > targetCount: clicks the "✕" (remove) icon on extra rows to delete them and prevent blank validation errors.
 */
async function ensurePassengerRows(page: Page, targetCount: number): Promise<void> {
    let currentRows = await page.locator(ROW).count();

    // 1. If extra rows exist upfront, remove them
    let initialTrims = 5;
    while (currentRows > targetCount && initialTrims-- > 0) {
        logger.step('PASSENGERS', `Passenger table has ${currentRows} rows but config requires ${targetCount} — removing extra row ${currentRows}...`);

        const removed = await page.evaluate((sel) => {
            const rows = document.querySelectorAll(sel);
            if (rows.length <= 1) return false;
            const lastRow = rows[rows.length - 1];
            const removeBtn = (
                lastRow.querySelector('a span.fa-times, a span.fa-close, a span.pi-times, .fa-times, .fa-close, .pi-times, .fa-trash, .remove-passenger, a[aria-label*="delete" i], a[aria-label*="remove" i], a[title*="Delete" i], a[title*="Remove" i]') ||
                lastRow.querySelector('a.fa-times, a.fa-close, a.fa, a.pi-times') ||
                Array.from(lastRow.querySelectorAll('a, span, button, i')).find(el => {
                    const txt = (el.textContent || '').trim();
                    const cls = (el.className || '').toLowerCase();
                    return txt === '✕' || txt === '×' || txt === 'x' || cls.includes('times') || cls.includes('close');
                })
            ) as HTMLElement | null;

            if (removeBtn) {
                const target = removeBtn.closest('a') || removeBtn;
                target.scrollIntoView?.({ block: 'nearest' });
                target.click();
                return true;
            }
            return false;
        }, ROW).catch(() => false);

        if (!removed) {
            const lastRow = page.locator(ROW).last();
            const rmIcon = lastRow.locator('a:has(.fa-times), a:has(.fa-close), a:has(.pi-times), .fa-times, .fa-close, .pi-times, .fa-trash, a[title*="Delete" i]').first();
            if (await rmIcon.isVisible().catch(() => false)) {
                await rmIcon.click({ force: true, timeout: 2000 }).catch(() => {});
            }
        }

        try {
            await page.waitForFunction(
                ({ expected, sel }) => document.querySelectorAll(sel).length <= expected,
                { expected: currentRows - 1, sel: ROW },
                { timeout: 2500 }
            );
        } catch {}

        const newCount = await page.locator(ROW).count();
        if (newCount >= currentRows) {
            logger.warn('PASSENGERS', `Could not remove extra row ${currentRows} — stopping upfront removal`);
            break;
        }
        currentRows = newCount;
    }

    if (currentRows === targetCount) {
        logger.info('PASSENGERS', `Passenger table ready with exactly ${currentRows} row(s)`);
        return;
    }

    // 2. If fewer rows exist, expand table to targetCount
    logger.step('PASSENGERS', `Preparing table: currently ${currentRows} row(s), target: ${targetCount} passenger(s)...`);
    const deadline = Date.now() + 15000;

    while (currentRows < targetCount && Date.now() < deadline) {
        const nextTarget = currentRows + 1;
        logger.step('PASSENGERS', `Adding passenger row ${nextTarget}/${targetCount}...`);

        let rowAdded = false;

        for (let attempt = 1; attempt <= 3; attempt++) {
            // First check if target count already reached before clicking
            currentRows = await page.locator(ROW).count();
            if (currentRows >= nextTarget) {
                rowAdded = true;
                break;
            }

            // Strict SINGLE click via in-page DOM
            const clickedViaDom = await page.evaluate(() => {
                const isVisible = (el: Element) => !!(el as HTMLElement).offsetParent || el.getClientRects().length > 0;
                const links = Array.from(document.querySelectorAll('a, span, button'));
                const hit = links.find(el => {
                    const txt = (el.textContent || '').trim();
                    return /add\s*passenger/i.test(txt) && isVisible(el);
                }) as HTMLElement | null;

                if (hit) {
                    const clickable = hit.closest('a') || hit;
                    clickable.scrollIntoView?.({ block: 'nearest' });
                    clickable.click(); // STRICT SINGLE CLICK — no duplicate dispatchEvent
                    return true;
                }

                const xpaths = [
                    '//*[@id="ui-panel-13-content"]/div/div[2]/div[1]/a/span[1]',
                    '//*[@id="ui-panel-13-content"]//a',
                    '//*[contains(@id, "ui-panel")]//div[contains(@class, "pull-left")]//a',
                    '//a[contains(., "Add Passenger")]'
                ];
                for (const xp of xpaths) {
                    const node = document.evaluate(xp, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue as HTMLElement | null;
                    if (node && isVisible(node)) {
                        const target = node.closest('a') || node;
                        target.scrollIntoView?.({ block: 'nearest' });
                        target.click(); // STRICT SINGLE CLICK
                        return true;
                    }
                }
                return false;
            }).catch(() => false);

            if (!clickedViaDom) {
                const addLocators = [
                    page.locator('xpath=//*[@id="ui-panel-13-content"]/div/div[2]/div[1]/a/span[1]'),
                    page.locator('xpath=//*[@id="ui-panel-13-content"]//a').filter({ hasText: /Add Passenger/i }),
                    page.locator('xpath=//*[contains(@id, "ui-panel")]//a[contains(., "Add Passenger")]'),
                    page.locator('a, span').filter({ hasText: /Add Passenger/i }).first(),
                    page.locator('xpath=//a[contains(., "Add Passenger")]').first(),
                ];
                for (const loc of addLocators) {
                    if (await loc.isVisible().catch(() => false)) {
                        await loc.scrollIntoViewIfNeeded().catch(() => {});
                        await loc.click({ force: true, timeout: 2000 }).catch(() => {});
                        break;
                    }
                }
            }

            try {
                // Allow up to 3500ms for Angular change detection and DOM rendering
                await page.waitForFunction(
                    ({ expected, sel }) => document.querySelectorAll(sel).length >= expected,
                    { expected: nextTarget, sel: ROW },
                    { timeout: 3500 }
                );
                rowAdded = true;
                logger.info('PASSENGERS', `✅ Row ${nextTarget} added and mounted in DOM`);
                break;
            } catch {
                currentRows = await page.locator(ROW).count();
                if (currentRows >= nextTarget) {
                    rowAdded = true;
                    break;
                }
                logger.warn('PASSENGERS', `Row ${nextTarget} did not mount in 3500ms — checking before retry (attempt ${attempt}/3)...`);
                await page.waitForTimeout(300);
            }
        }

        currentRows = await page.locator(ROW).count();
        if (!rowAdded && currentRows < nextTarget) {
            logger.error('PASSENGERS', `Failed to add row ${nextTarget} after 3 click attempts`);
            break;
        }
    }

    // 3. Post-addition safeguard: if extra rows were mounted, trim them down to targetCount
    currentRows = await page.locator(ROW).count();
    let trimAttempts = 5;
    while (currentRows > targetCount && trimAttempts-- > 0) {
        logger.warn('PASSENGERS', `Passenger table has ${currentRows} rows (target is ${targetCount}) — removing extra row ${currentRows}...`);
        await page.evaluate((sel) => {
            const rows = document.querySelectorAll(sel);
            if (rows.length <= 1) return false;
            const lastRow = rows[rows.length - 1];
            const removeBtn = (
                lastRow.querySelector('a span.fa-times, a span.fa-close, a span.pi-times, .fa-times, .fa-close, .pi-times, .fa-trash, .remove-passenger, a[aria-label*="delete" i], a[aria-label*="remove" i], a[title*="Delete" i], a[title*="Remove" i]') ||
                Array.from(lastRow.querySelectorAll('a, span, button, i')).find(el => {
                    const txt = (el.textContent || '').trim();
                    const cls = (el.className || '').toLowerCase();
                    return txt === '✕' || txt === '×' || txt === 'x' || cls.includes('times') || cls.includes('close');
                })
            ) as HTMLElement | null;
            if (removeBtn) {
                const target = removeBtn.closest('a') || removeBtn;
                target.click();
                return true;
            }
            return false;
        }, ROW).catch(() => false);

        await page.waitForTimeout(400);
        currentRows = await page.locator(ROW).count();
    }

    if (currentRows === targetCount) {
        logger.step('PASSENGERS', `✅ Passenger table fully prepared: exactly ${targetCount} row(s) mounted in DOM!`);
    } else {
        logger.warn('PASSENGERS', `⚠️ Passenger table has ${currentRows} row(s) (target is ${targetCount}). Proceeding to inject configured passengers.`);
    }
}

/**
 * Dismiss meal opt-out confirmation popup ("Food/Beverages will not be provided").
 */
export async function dismissFoodModal(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const body = document.body.innerText || '';
        if (!body.includes('Food/Beverages will not be provided') && !body.includes('Food') && !body.includes('Beverage')) {
            return false;
        }

        const dialogs = document.querySelectorAll('.p-confirm-dialog, .p-dialog, .ui-confirmdialog, .cdk-overlay-pane');
        for (const d of dialogs) {
            const txt = d.textContent || '';
            if (txt.includes('Food') || txt.includes('Beverage') || txt.includes('Food/Beverages')) {
                const btns = Array.from(d.querySelectorAll('button'));
                if (btns.length > 0) {
                    const okBtn = btns[btns.length - 1];
                    okBtn.click();
                    return true;
                }
            }
        }
        return false;
    }).catch(() => false);
}

/**
 * Auto-select "Skip" on IRCTC Co-branded Card Benefits section.
 */
export async function handleLoyaltySkip(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const radios = Array.from(document.querySelectorAll('input[type="radio"]'));
        for (const r of radios) {
            const label = r.closest('label') || document.querySelector(`label[for="${r.id}"]`) || r.parentElement;
            const txt = (label ? label.textContent || '' : '').toLowerCase();
            if (txt.includes('skip')) {
                if (!(r as HTMLInputElement).checked) {
                    (r as HTMLElement).click();
                    return true;
                }
                return true;
            }
        }
        return false;
    }).catch(() => false);
}

/**
 * Auto-select "Book only if confirm berths are allotted" if requested and present on page.
 * Non-blocking 0ms check (returns false immediately if element does not exist in DOM).
 */
export async function handleConfirmBerthsPreference(page: Page, enabled: boolean = false): Promise<boolean> {
    if (!enabled) return false;
    return page.evaluate(() => {
        // 1. Direct query selector by formcontrolname / name / id
        const directInputs = Array.from(document.querySelectorAll<HTMLInputElement>(
            'input[formcontrolname*="confirm" i], input[name*="confirm" i], input[id*="confirm" i]'
        ));
        for (const input of directInputs) {
            const label = input.closest('label') || document.querySelector(`label[for="${input.id}"]`) || input.parentElement;
            const txt = (label ? label.textContent || '' : '').toLowerCase();
            if (txt.includes('confirm') && txt.includes('berth')) {
                if (!input.checked) {
                    input.click();
                    input.checked = true;
                    input.dispatchEvent(new Event('input', { bubbles: true }));
                    input.dispatchEvent(new Event('change', { bubbles: true }));
                }
                return true;
            }
        }

        // 2. Scan labels and PrimeNG wrapper components for "Book only if confirm berths are allotted"
        const candidates = Array.from(document.querySelectorAll('label, p-checkbox, p-radiobutton, span.ui-chkbox-label, div'));
        for (const el of candidates) {
            const txt = (el.textContent || '').trim().toLowerCase();
            if (txt.includes('book only if confirm berths are allotted') || txt.includes('book, only if confirm berths are allotted')) {
                const cb = el.querySelector('input[type="checkbox"], input[type="radio"]') as HTMLInputElement | null;
                if (cb) {
                    if (!cb.checked) {
                        cb.click();
                        cb.checked = true;
                        cb.dispatchEvent(new Event('input', { bubbles: true }));
                        cb.dispatchEvent(new Event('change', { bubbles: true }));
                    }
                    return true;
                }
                const box = el.querySelector('.ui-chkbox-box, .ui-radiobutton-box, .p-checkbox-box, .p-radiobutton-box') as HTMLElement | null;
                if (box) {
                    if (!box.classList.contains('ui-state-active') && !box.classList.contains('p-highlight')) {
                        box.click();
                    }
                    return true;
                }
                (el as HTMLElement).click();
                return true;
            }
        }
        return false;
    }).catch(() => false);
}

/**
 * Automatically tick Aadhaar consent checkbox if requested.
 */
export async function handleAadhaarConsent(page: Page): Promise<boolean> {
    return page.evaluate(() => {
        const body = document.body.innerText || '';
        if (!body.includes('Aadhaar Based Authentication') && !body.includes('Generate OTP')) {
            return false;
        }

        const divs = Array.from(document.querySelectorAll('div, section, li, app-aadhaar-auth'));
        for (const el of divs) {
            const txt = el.textContent || '';
            if (txt.includes('Aadhaar Based Authentication') && txt.includes('consent')) {
                const cb = el.querySelector('input[type="checkbox"]') as HTMLInputElement | null;
                if (cb && !cb.checked) {
                    cb.click();
                    cb.dispatchEvent(new Event('change', { bubbles: true }));
                    return true;
                }
            }
        }
        return false;
    }).catch(() => false);
}

/**
 * In-Page Fast-Path: Injects all passengers and contact mobile number in a single page evaluate call
 */
async function fastInjectPassengers(
    page: Page,
    passengers: PassengerConfig[],
    mobile: string
): Promise<{ success: boolean; results: any[] }> {
    return page.evaluate(({ paxList, mobNum }) => {
        const setNativeInputValue = (el: HTMLInputElement | null, val: string) => {
            if (!el) return;
            const proto = Object.getPrototypeOf(el);
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) {
                setter.call(el, val);
            } else {
                el.value = val;
            }
            el.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true, cancelable: true }));
        };

        const setNativeSelectValue = (el: HTMLSelectElement | null, val: string) => {
            if (!el) return;
            const upper = (val || '').trim().toUpperCase();
            let matched = false;
            for (let i = 0; i < el.options.length; i++) {
                const opt = el.options[i];
                if (opt.value.toUpperCase() === upper || opt.textContent?.trim().toUpperCase().includes(upper)) {
                    el.selectedIndex = i;
                    matched = true;
                    break;
                }
            }
            const proto = Object.getPrototypeOf(el);
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter && matched) {
                setter.call(el, el.value);
            }
            el.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
            el.dispatchEvent(new Event('blur', { bubbles: true, cancelable: true }));
        };

        const rows = document.querySelectorAll('app-passenger');
        const results: any[] = [];

        paxList.forEach((p, idx) => {
            const row = rows[idx];
            if (!row) {
                results.push({ index: idx, success: false, reason: 'Row not found' });
                return;
            }

            // 1. Name Input — supports newest IRCTC placeholders
            const nameInput = row.querySelector<HTMLInputElement>(
                'input[placeholder*="Full Name as per Govt. ID" i], p-autocomplete[formcontrolname="passengerName"] input, input[formcontrolname="passengerName"], input[formcontrolname*="name" i], input[placeholder*="Full Name" i], input[placeholder="Name"]'
            );
            if (nameInput) {
                setNativeInputValue(nameInput, p.name);
            }

            // 2. Age Input
            const ageInput = row.querySelector<HTMLInputElement>(
                'input[formcontrolname="passengerAge"], input[formcontrolname*="age" i], input[placeholder*="Age" i]'
            );
            if (ageInput) {
                setNativeInputValue(ageInput, String(p.age));
            }

            // 3. Gender Select
            const genderSelect = row.querySelector<HTMLSelectElement>(
                'select[formcontrolname="passengerGender"], select[formcontrolname*="gender" i]'
            );
            if (genderSelect) {
                const gVal = (p.gender || '').toUpperCase().startsWith('F') ? 'F' : (p.gender || '').toUpperCase().startsWith('T') ? 'T' : 'M';
                setNativeSelectValue(genderSelect, gVal);
            }

            // 4. Nationality Select (Default IN)
            const natSelect = row.querySelector<HTMLSelectElement>('select[formcontrolname="passengerNationality"]');
            if (natSelect && (!natSelect.value || natSelect.value === '')) {
                setNativeSelectValue(natSelect, 'IN');
            }

            // 5. Berth Preference
            if (p.berthPref) {
                const berthSelect = row.querySelector<HTMLSelectElement>('select[formcontrolname="passengerBerthChoice"]');
                if (berthSelect) {
                    setNativeSelectValue(berthSelect, p.berthPref);
                }
            }

            // 6. Optional ID card details
            if (p.idType) {
                const idTypeSelect = row.querySelector<HTMLSelectElement>('select[formcontrolname="passengerIdCardType"]');
                if (idTypeSelect) setNativeSelectValue(idTypeSelect, String(p.idType));
            }
            if (p.idNumber) {
                const idNumInput = row.querySelector<HTMLInputElement>('input[formcontrolname="passengerIdCardNumber"]');
                if (idNumInput) setNativeInputValue(idNumInput, p.idNumber);
            }

            // Verify row state
            const vName = nameInput?.value || '';
            const vAge = ageInput?.value || '';
            const vGender = genderSelect?.value || '';
            results.push({
                index: idx,
                success: Boolean(vName.trim() && vAge.trim()),
                name: vName,
                age: vAge,
                gender: vGender,
            });
        });

        // Contact Mobile Number
        const mobInput = document.querySelector<HTMLInputElement>(
            'input#mobileNumber, input[formcontrolname="mobileNumber"], input[type="tel"], input[placeholder*="Mobile" i]'
        );
        if (mobInput && mobNum) {
            const cleanMobile = mobNum.replace(/\D/g, '').slice(-10);
            setNativeInputValue(mobInput, cleanMobile);
        }

        // Hide any PrimeNG autocomplete suggestion dropdowns that opened
        document.querySelectorAll<HTMLElement>('.ui-autocomplete-panel, .p-autocomplete-panel').forEach(panel => {
            panel.style.display = 'none';
        });

        const allValid = results.length > 0 && results.every(r => r.success);
        return { success: allValid, results };
    }, { paxList: passengers, mobNum: mobile });
}

/**
 * Fallback per-passenger row fill if fast-path encounters an unexpected state
 */
async function fallbackFillPassenger(
    page: Page,
    row: Locator,
    p: PassengerConfig,
    index: number
): Promise<void> {
    logger.info('PASSENGERS', `Applying fallback locator injection for passenger ${index + 1}...`);
    const nameInput = row.locator('p-autocomplete[formcontrolname="passengerName"] input, input[formcontrolname="passengerName"], input[placeholder*="Full Name" i]').first();
    await nameInput.fill(p.name, { timeout: 3000 });
    await nameInput.evaluate((el: HTMLElement) => el.blur()).catch(() => {});

    const ageInput = row.locator('input[formcontrolname="passengerAge"]').first();
    await ageInput.fill(String(p.age), { timeout: 3000 });
    await ageInput.evaluate((el: HTMLElement) => el.blur()).catch(() => {});

    const genderSel = row.locator('select[formcontrolname="passengerGender"]').first();
    if (await genderSel.count()) {
        await genderSel.selectOption({ value: genderValue(p.gender) }, { timeout: 3000 }).catch(() => {});
    }

    if (p.berthPref) {
        const berthSel = row.locator('select[formcontrolname="passengerBerthChoice"]').first();
        if (await berthSel.count()) {
            await berthSel.selectOption({ value: berthValue(p.berthPref) }, { timeout: 3000 }).catch(() => {});
        }
    }
}

export async function stepPassengers(page: Page, config: AppConfig): Promise<void> {
    const startTime = Date.now();
    logger.step('PASSENGERS', `⚡ Step 4: Injecting ${config.passengers.length} passenger(s) (V2 Fast-Path)...`);

    if (!config.passengers.length) {
        logger.warn('PASSENGERS', 'No passengers configured — nothing to fill');
        return;
    }

    let tokenInvalidated401 = false;
    const onPaxResponse = (res: any) => {
        try {
            if (res.status() === 401 && /\/eticketing\//i.test(res.url())) {
                tokenInvalidated401 = true;
            }
        } catch {}
    };
    page.on('response', onPaxResponse);

    try {
        // 1. Wait for passenger form to be visible
        await page.locator(ROW).first().waitFor({ state: 'visible', timeout: 20000 });

        // 2. Fully prepare passenger table by matching required rows BEFORE filling
        await ensurePassengerRows(page, config.passengers.length);

        // 3. Fast In-Page DOM Injection (<400ms)
        const fastResult = await fastInjectPassengers(page, config.passengers, config.mobile);

        // 4. Commit passenger names into PrimeNG AutoComplete model per row (strict row scoping)
        for (let i = 0; i < config.passengers.length; i++) {
            const rowLoc = page.locator(ROW).nth(i);
            const nameInp = rowLoc.locator('p-autocomplete[formcontrolname="passengerName"] input, input[placeholder*="Name" i]').first();
            if (await nameInp.count()) {
                // Trigger focus and Tab on this specific row to commit into Angular FormControl without global dropdown cross-contamination
                await nameInp.focus().catch(() => {});
                await nameInp.press('Tab').catch(() => {});
            }
        }

        // Dismiss any open autocomplete suggestion overlays cleanly before sanity check
        await page.evaluate(() => {
            document.querySelectorAll<HTMLElement>('.ui-autocomplete-panel, .p-autocomplete-panel').forEach(p => {
                p.style.display = 'none';
            });
        }).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});

        // 4b. Post-injection sanity check: verify every row matches its intended config passenger (name & age)
        await page.waitForTimeout(60);
        const expectedPax = config.passengers.map(p => ({
            name: (p.name || '').trim().toUpperCase(),
            age: String(p.age || '').trim()
        }));

        const validationCheck = await page.evaluate((expected) => {
            const rows = document.querySelectorAll('app-passenger');
            const invalidIndices: number[] = [];
            rows.forEach((row, i) => {
                const name = ((row.querySelector('input[placeholder*="Name" i], input[formcontrolname="passengerName"]') as HTMLInputElement)?.value || '').trim().toUpperCase();
                const age = ((row.querySelector('input[placeholder*="Age" i], input[formcontrolname="passengerAge"]') as HTMLInputElement)?.value || '').trim();
                const errorText = (row.querySelector('.text-danger, .error, [class*="error"]') as HTMLElement)?.innerText || '';
                const exp = expected[i];

                // Strict verification: format check + exact config passenger matching
                const nameInvalid = !name || name.length < 3;
                const ageInvalid = !age;
                const hasError = /enter a valid|required/i.test(errorText);
                const nameMismatch = exp && exp.name && !name.includes(exp.name.slice(0, 4));
                const ageMismatch = exp && exp.age && age !== exp.age;

                if (nameInvalid || ageInvalid || hasError || nameMismatch || ageMismatch) {
                    invalidIndices.push(i);
                }
            });
            return invalidIndices;
        }, expectedPax).catch(() => []);

        if (validationCheck.length > 0) {
            logger.warn('PASSENGERS', `Correcting passenger row(s) [${validationCheck.map(x => x + 1).join(', ')}] with direct fallback fill...`);
            for (const idx of validationCheck) {
                if (config.passengers[idx]) {
                    const rowLocator = page.locator(ROW).nth(idx);
                    await fallbackFillPassenger(page, rowLocator, config.passengers[idx], idx);
                }
            }
        }

        // Dismiss any open autocomplete suggestion overlays cleanly
        await page.evaluate(() => {
            document.querySelectorAll<HTMLElement>('.ui-autocomplete-panel, .p-autocomplete-panel').forEach(p => {
                p.style.display = 'none';
            });
        }).catch(() => {});
        await page.keyboard.press('Escape').catch(() => {});

        // Auto-dismiss any meal opt-out popups, loyalty cards, or Aadhaar consent
        await dismissFoodModal(page).catch(() => false);
        await handleLoyaltySkip(page).catch(() => false);
        await handleAadhaarConsent(page).catch(() => false);

        // Optional: Book only if confirm berths are allotted (0ms non-blocking check)
        if (config.journey?.bookOnlyIfConfirmed) {
            const ticked = await handleConfirmBerthsPreference(page, true).catch(() => false);
            if (ticked) {
                logger.step('PASSENGERS', '✅ "Book only if confirm berths are allotted" selected (0ms non-blocking)');
            }
        }

        if (tokenInvalidated401 || /\/nget\/error/i.test(page.url())) {
            throw new Error('IRCTC invalidated OAuth access token (HTTP 401) during passenger form fill — session lost or logged in elsewhere.');
        }

        const elapsedMs = Date.now() - startTime;
        logger.step('PASSENGERS', `✅ Step 4 Complete: ${config.passengers.length} passenger(s) injected in ${elapsedMs}ms!`);
    } finally {
        page.off('response', onPaxResponse);
    }
}
