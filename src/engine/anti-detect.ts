// ══════════════════════════════════════════════════════════════
//  ANTI-DETECT — Human-like behavior to defeat Akamai WAF
//  Techniques sourced from GADAR's proven anti-bot evasion
// ══════════════════════════════════════════════════════════════

import { Page, ElementHandle } from 'playwright';
import { logger } from '../utils/logger';

/**
 * Sleep for a given duration (ms)
 */
export function sleep(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Sleep with human-like random jitter (0-300ms extra)
 */
export async function humanSleep(ms: number, humanize: boolean = true): Promise<void> {
    const jitter = humanize ? Math.random() * 300 : 0;
    await sleep(ms + jitter);
}

/**
 * Generate a random number between min and max
 */
function rand(min: number, max: number): number {
    return min + Math.random() * (max - min);
}

/**
 * Simulate human-like mouse movement to an element and click
 * Dispatches the full mouse event chain that Akamai expects:
 * mouseover → mouseenter → mousemove → mousedown → mouseup → click
 */
export async function humanClick(page: Page, selector: string): Promise<void> {
    const el = await page.waitForSelector(selector, { timeout: 5000 });
    if (!el) throw new Error(`Element not found: ${selector}`);

    const box = await el.boundingBox();
    if (!box) throw new Error(`No bounding box for: ${selector}`);

    // Target a random point within the element (30-70% from edges)
    const x = box.x + box.width * rand(0.3, 0.7);
    const y = box.y + box.height * rand(0.3, 0.7);

    // Move mouse with some intermediate points (simulates real cursor path)
    const currentPos = { x: rand(100, 500), y: rand(100, 400) };
    const steps = 3 + Math.floor(Math.random() * 3);
    for (let i = 1; i <= steps; i++) {
        const ratio = i / steps;
        const mx = currentPos.x + (x - currentPos.x) * ratio + rand(-5, 5);
        const my = currentPos.y + (y - currentPos.y) * ratio + rand(-3, 3);
        await page.mouse.move(mx, my);
        await sleep(rand(10, 30));
    }

    // Final move to target and click
    await page.mouse.move(x, y);
    await sleep(rand(50, 150));
    await page.mouse.click(x, y, { delay: rand(30, 80) });

    logger.debug('ANTI-DETECT', `Clicked at (${x.toFixed(0)}, ${y.toFixed(0)}) on ${selector}`);
}

/**
 * Click an element found by XPath
 */
export async function humanClickXPath(page: Page, xpath: string): Promise<void> {
    const el = await page.waitForSelector(`xpath=${xpath}`, { timeout: 5000 });
    if (!el) throw new Error(`XPath element not found: ${xpath}`);

    const box = await el.boundingBox();
    if (!box) throw new Error(`No bounding box for XPath: ${xpath}`);

    const x = box.x + box.width * rand(0.3, 0.7);
    const y = box.y + box.height * rand(0.3, 0.7);

    await page.mouse.move(x, y);
    await sleep(rand(50, 150));
    await page.mouse.click(x, y, { delay: rand(30, 80) });

    logger.debug('ANTI-DETECT', `XPath clicked at (${x.toFixed(0)}, ${y.toFixed(0)})`);
}

/**
 * Type text character by character with realistic keystroke timing
 * Key timing: 40-120ms per character (matches human typing speed ~60-100 WPM)
 */
export async function humanType(page: Page, selector: string, text: string): Promise<void> {
    const el = await page.waitForSelector(selector, { timeout: 5000 });
    if (!el) throw new Error(`Element not found for typing: ${selector}`);

    await el.click();
    await sleep(rand(50, 150));

    // Clear existing value
    await el.evaluate((e: any) => { e.value = ''; });
    await sleep(rand(30, 80));

    // Type character by character with human timing
    for (const ch of text) {
        await page.keyboard.type(ch, { delay: rand(40, 120) });
    }

    logger.debug('ANTI-DETECT', `Typed "${text}" into ${selector}`);
}

/**
 * Set value on an Angular input using the native setter bypass
 * This bypasses Angular's change detection guards
 */
export async function setAngularValue(page: Page, selector: string, value: string): Promise<void> {
    await page.evaluate(({ sel, val }) => {
        const el = document.querySelector(sel) as HTMLInputElement;
        if (!el) return;

        // Use the native HTMLInputElement value setter to bypass Angular
        const setter = Object.getOwnPropertyDescriptor(
            window.HTMLInputElement.prototype, 'value'
        )?.set;
        if (setter) setter.call(el, val);

        // Dispatch events that Angular listens to
        ['input', 'change', 'blur'].forEach(eventName => {
            el.dispatchEvent(new Event(eventName, { bubbles: true }));
        });
    }, { sel: selector, val: value });

    logger.debug('ANTI-DETECT', `Set Angular value "${value}" on ${selector}`);
}

/**
 * Pick an item from a PrimeNG autocomplete dropdown
 */
export async function pickAutocomplete(
    page: Page,
    inputSelector: string,
    searchText: string,
    timeout: number = 7000
): Promise<boolean> {
    const startTime = Date.now();

    while (Date.now() - startTime < timeout) {
        await sleep(250);

        const found = await page.evaluate((text) => {
            const items = document.querySelectorAll(
                '.ui-autocomplete-list-item, .p-autocomplete-item, li.ui-autocomplete-item'
            );
            for (const item of items) {
                if (item.textContent?.toUpperCase().includes(text.toUpperCase())) {
                    (item as HTMLElement).click();
                    return true;
                }
            }
            return false;
        }, searchText);

        if (found) {
            logger.debug('ANTI-DETECT', `Picked autocomplete: "${searchText}"`);
            return true;
        }
    }

    await page.keyboard.press('Enter');
    logger.warn('ANTI-DETECT', `Autocomplete timeout for "${searchText}" — pressed Enter`);
    return false;
}

/**
 * Pick an item from a PrimeNG dropdown (supports English & Hindi aliases, clicks inner trigger)
 */
export async function pickDropdown(
    page: Page,
    dropdownSelector: string,
    value: string,
    aliases: string[] = []
): Promise<boolean> {
    // Correctly split comma-separated parent selectors so descendant selectors are scoped properly
    const parts = dropdownSelector.split(',').map(s => s.trim()).filter(Boolean);
    const triggerSelector = parts.flatMap(p => [
        `${p} .ui-dropdown-trigger`,
        `${p} .p-dropdown-trigger`,
        `${p} .ui-dropdown`,
        `${p} .p-dropdown`,
        `${p} .ui-dropdown-label`,
        `${p} .p-dropdown-label`,
        p
    ]).join(', ');

    // 1. Click trigger to open dropdown
    let opened = false;
    try {
        opened = await page.evaluate((sel) => {
            const host = document.querySelector(sel);
            if (!host) return false;
            const uidd = host.querySelector('.ui-dropdown, .p-dropdown');
            const isOpen = uidd?.classList.contains('ui-dropdown-open') || uidd?.classList.contains('p-dropdown-open');
            if (isOpen) return true; // Already open!

            const trigger = (host.querySelector('.ui-dropdown-trigger, .p-dropdown-trigger, .ui-dropdown, .p-dropdown, .ui-dropdown-label') || host) as HTMLElement;
            trigger.click();
            trigger.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
            return true;
        }, dropdownSelector);
    } catch {}

    if (!opened) {
        try {
            await page.locator(triggerSelector).first().click({ force: true, timeout: 2500 });
            opened = true;
        } catch {
            logger.warn('ANTI-DETECT', `Dropdown trigger not found for: ${dropdownSelector}`);
            return false;
        }
    }

    // Wait for panel to appear (PrimeNG renders dynamically)
    const panel = page.locator('.ui-dropdown-panel, .p-dropdown-panel').first();
    await panel.waitFor({ state: 'visible', timeout: 1500 }).catch(() => {});

    // If panel is still not open, force-click via locator directly on the trigger
    const itemCount = await page.evaluate(() =>
        document.querySelectorAll('.p-dropdown-item, .ui-dropdown-item, li[role="option"]').length
    );
    if (itemCount === 0) {
        try {
            await page.locator(triggerSelector).first().click({ force: true, timeout: 2000 });
            await panel.waitFor({ state: 'visible', timeout: 1500 }).catch(() => {});
        } catch {}
    }

    // Find and click the matching item — checking exact match for value and all aliases
    const targets = [value, ...aliases].filter(Boolean);
    let found = false;

    // First try via Playwright locator for native click
    for (const target of targets) {
        const escaped = target.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const item = page.locator('.p-dropdown-item, .ui-dropdown-item, li[role="option"]')
            .filter({ hasText: new RegExp(`(^|\\s)${escaped}(\\s|\\(|$)`, 'i') })
            .first();
        if (await item.isVisible().catch(() => false)) {
            await item.click({ force: true, timeout: 1500 }).catch(() => {});
            found = true;
            break;
        }
    }

    if (!found) {
        found = await page.evaluate((allTargets) => {
            const norm = (v: string) => (v || '').toUpperCase().replace(/\s+/g, ' ').trim();
            const items = Array.from(document.querySelectorAll('.p-dropdown-item, .ui-dropdown-item, li[role="option"]'));
            const normalizedTargets = allTargets.map(t => norm(t)).filter(Boolean);
            if (!normalizedTargets.length) return false;

            const pick = (item: Element | undefined): boolean => {
                if (!item) return false;
                const el = item as HTMLElement;
                el.scrollIntoView?.({ block: 'nearest' });
                el.click();
                el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
                return true;
            };

            // 1. Exact label match across all target aliases
            for (const target of normalizedTargets) {
                let hit = items.find(i => {
                    const text = norm(i.textContent || '');
                    const aria = norm(i.getAttribute('aria-label') || '');
                    return text === target || aria === target;
                });
                if (pick(hit)) return true;
            }

            // 2. Class code or labelled variant, e.g. "AC 2 Tier (2A)", "TATKAL (TQ)"
            for (const target of normalizedTargets) {
                let hit = items.find(i => {
                    const text = norm(i.textContent || '');
                    return text.includes(`(${target})`) || text.endsWith(`(${target})`) || text.startsWith(`${target} (`) || text.startsWith(`${target} -`);
                });
                if (pick(hit)) return true;
            }

            // 3. Loose contains match (only for targets of length >= 3)
            for (const target of normalizedTargets) {
                if (target.length >= 3) {
                    let hit = items.find(i => norm(i.textContent || '').includes(target));
                    if (pick(hit)) return true;
                }
            }

            return false;
        }, targets).catch(() => false);
    }

    if (!found) {
        // Close dropdown with Escape
        await page.keyboard.press('Escape').catch(() => {});
        logger.warn('ANTI-DETECT', `Dropdown item not found for [${targets.join(', ')}] in ${dropdownSelector}`);
    }

    return found;
}

/**
 * Wait for an element to appear (with timeout)
 */
export async function waitForElement(
    page: Page,
    selector: string,
    timeout: number = 12000
): Promise<ElementHandle | null> {
    try {
        return await page.waitForSelector(selector, { timeout });
    } catch {
        return null;
    }
}

/**
 * Wait for an XPath element to appear
 */
export async function waitForXPath(
    page: Page,
    xpath: string,
    timeout: number = 12000
): Promise<ElementHandle | null> {
    try {
        return await page.waitForSelector(`xpath=${xpath}`, { timeout });
    } catch {
        return null;
    }
}

/**
 * Find a button by its visible text content
 */
export async function findButtonByText(
    page: Page,
    text: string | RegExp
): Promise<ElementHandle | null> {
    const buttons = await page.$$('button, input[type="submit"], a[role="button"]');
    for (const btn of buttons) {
        const btnText = await btn.evaluate(el => el.textContent?.trim() || '');
        const matches = text instanceof RegExp ? text.test(btnText) : btnText.toUpperCase().includes(text.toUpperCase());
        if (matches) return btn;
    }
    return null;
}

/**
 * Dismiss any blocking modal/dialog popups (e.g. Language Selector, COVID/General Advisory alerts).
 *
 * IRCTC's welcome/language dialog can appear up to ~15s AFTER the page loads, so pass
 * `waitMs` (e.g. 15000) when the caller must be sure it is gone before interacting.
 * Only overlay masks are removed — real dialogs (e.g. the LOGIN panel) are never deleted.
 */
export async function dismissModals(page: Page, waitMs: number = 0): Promise<void> {
    const deadline = Date.now() + Math.max(0, waitMs);

    while (true) {
        try {
            const handled = await page.evaluate(() => {
                const isVisible = (el: Element) =>
                    !!(el as HTMLElement).offsetParent || el.getClientRects().length > 0;

                // 0. Language check — if page switched to Hindi, switch back to English via header
                const headerLinks = ([...document.querySelectorAll('app-header a, nav a, .header-top a, header a')] as HTMLElement[])
                    .filter(el => /^\s*english\s*$/i.test((el.textContent || '').trim()) && isVisible(el));
                if (headerLinks.length) {
                    headerLinks[0].click();
                    return 'english-header';
                }

                // 1. Welcome language dialog — click the visible English button
                const english = ([...document.querySelectorAll('button, a, span, p-radiobutton label')] as HTMLElement[])
                    .filter(el => /^\s*english\s*$/i.test((el.textContent || '').trim()) && isVisible(el));
                if (english.length) {
                    english[english.length - 1].click();
                    return 'english';
                }

                // 2. Generic confirm buttons inside dialogs
                const dialogButtons = ([
                    ...document.querySelectorAll('.ui-dialog button, .p-dialog button, .modal button, button.btn-primary, button.close-btn')
                ] as HTMLElement[]).filter(isVisible);
                for (const b of dialogButtons) {
                    const t = (b.textContent || '').trim();
                    // IRCTC's beta-site banner uses a bare "×" as its close label.
                    if (/^(ok|agree|close|accept|i understand|×|✕|x)$/i.test(t)) {
                        b.click();
                        return 'confirm';
                    }
                }

                // 3. Remove blocking overlay masks (skip wrappers that contain real form controls)
                document.querySelectorAll('.ui-dialog-mask, .custom-blur-mask, .ui-widget-overlay').forEach(el => {
                    if (!el.querySelector('input')) {
                        try { el.remove(); } catch {}
                    }
                });
                document.body.classList.remove('ui-dialog-mask-scrollblocker');
                return '';
            });

            if (handled === 'english' || handled === 'confirm') {
                await sleep(400);
                return;
            }
        } catch {}

        if (Date.now() >= deadline) return;
        await sleep(500);
    }
}

/**
 * Close the login dialog if it is still open.
 *
 * A login attempt that was abandoned (timeout, fallback, a crashed probe) can
 * leave `app-login` on screen with a mask that swallows every later click.
 * Steps 1-7 call this before touching the page.
 */
export async function closeLoginDialog(page: Page): Promise<boolean> {
    const isOpen = await page
        .evaluate(() => {
            const dialog = document.querySelector('app-login, .ui-dialog:has(app-login)') as HTMLElement | null;
            return !!dialog && dialog.getClientRects().length > 0;
        })
        .catch(() => false);

    if (!isOpen) return false;

    const closed = await page
        .evaluate(() => {
            const dialog = document.querySelector('app-login') as HTMLElement | null;
            if (!dialog) return false;
            const close = dialog.querySelector(
                '.ui-dialog-titlebar-close, .p-dialog-header-close, button[aria-label*="Close" i], a.close, .close'
            ) as HTMLElement | null;
            if (close) {
                close.click();
                return true;
            }
            return false;
        })
        .catch(() => false);

    if (!closed) await page.keyboard.press('Escape').catch(() => {});

    await page.waitForTimeout(400);
    logger.debug('ANTI-DETECT', 'Closed the leftover login dialog');
    return true;
}

/**
 * Click a button found by its text
 */
export async function clickButtonByText(
    page: Page,
    text: string | RegExp
): Promise<boolean> {
    const btn = await findButtonByText(page, text);
    if (!btn) {
        logger.warn('ANTI-DETECT', `Button with text "${text}" not found`);
        return false;
    }

    const box = await btn.boundingBox();
    if (!box) return false;

    const x = box.x + box.width * rand(0.3, 0.7);
    const y = box.y + box.height * rand(0.3, 0.7);
    await page.mouse.click(x, y, { delay: rand(30, 80) });

    logger.debug('ANTI-DETECT', `Clicked button with text "${text}"`);
    return true;
}
