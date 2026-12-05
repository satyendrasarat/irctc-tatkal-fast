import { chromium } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    const before = await page.evaluate(() => {
        const el = document.querySelector('input#jDate') as HTMLInputElement;
        const cal = document.querySelector('p-calendar[formcontrolname="journeyDate"]');
        const hidden = document.querySelector('input[name="jDate"]') as HTMLInputElement | null;
        return {
            value: el?.value, cls: cal?.className,
            hidden: hidden ? { value: hidden.value, type: hidden.type } : null,
        };
    });
    console.log('BEFORE', JSON.stringify(before));

    await page.evaluate(() => {
        const el = document.querySelector('input#jDate') as HTMLInputElement;
        const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
        setter?.call(el, '20/11/2026');
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        el.blur();
    });
    await page.waitForTimeout(800);

    const after = await page.evaluate(() => {
        const el = document.querySelector('input#jDate') as HTMLInputElement;
        const cal = document.querySelector('p-calendar[formcontrolname="journeyDate"]');
        const hidden = document.querySelector('input[name="jDate"]') as HTMLInputElement | null;
        return {
            value: el?.value, cls: cal?.className,
            hidden: hidden ? { value: hidden.value, type: hidden.type } : null,
            panelOpen: !!document.querySelector('.ui-datepicker, .p-datepicker'),
        };
    });
    console.log('AFTER SETTER', JSON.stringify(after));

    // Compare with typing the value (PrimeNG parses on Tab)
    await page.evaluate(() => { (document.querySelector('input#jDate') as HTMLInputElement).value = ''; });
    const input = page.locator('input#jDate').first();
    await input.click();
    await input.fill('20/11/2026');
    await input.press('Tab');
    await page.waitForTimeout(600);
    const typed = await page.evaluate(() => {
        const el = document.querySelector('input#jDate') as HTMLInputElement;
        const cal = document.querySelector('p-calendar[formcontrolname="journeyDate"]');
        return { value: el?.value, cls: cal?.className, panelOpen: !!document.querySelector('.ui-datepicker, .p-datepicker') };
    });
    console.log('AFTER FILL+TAB', JSON.stringify(typed));

    await browser.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
