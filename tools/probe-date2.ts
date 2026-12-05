import { chromium, Page } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => /irctc\.co\.in/i.test(p.url()));
    if (!page) throw new Error('no IRCTC tab');

    const read = async (label: string) => {
        const d = await page.evaluate(() => {
            const input = document.querySelector('p-calendar[formcontrolname="journeyDate"] input, input#jDate') as HTMLInputElement | null;
            const cal = document.querySelector('p-calendar[formcontrolname="journeyDate"]');
            const msgs = [...document.querySelectorAll('app-control-messages, .ui-message, small, p-message')]
                .map(m => (m as HTMLElement).innerText?.trim()).filter(Boolean).slice(0, 8);
            return {
                value: input?.value ?? null,
                cls: cal?.className ?? '',
                msgs,
                panel: !!document.querySelector('.ui-datepicker, .p-datepicker'),
            };
        });
        console.log(label, JSON.stringify(d));
    };

    await read('INITIAL');

    await page.evaluate(() => {
        const input = document.querySelector('p-calendar[formcontrolname="journeyDate"] input, input#jDate') as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        setter?.call(input, '20/11/2026');
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await page.waitForTimeout(400);
    await read('AFTER SETTER');

    const input = page.locator('p-calendar[formcontrolname="journeyDate"] input, input#jDate').first();
    await input.click();
    await input.fill('20/11/2026');
    await page.waitForTimeout(300);
    await read('AFTER FILL');
    await input.press('Enter');
    await page.waitForTimeout(400);
    await read('AFTER ENTER');
    await input.press('Tab');
    await page.waitForTimeout(400);
    await read('AFTER TAB');

    await browser.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
