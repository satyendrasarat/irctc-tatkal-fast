import { chromium } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => /irctc\.co\.in/i.test(p.url()));
    if (!page) throw new Error('no IRCTC tab');

    const read = async (label: string) => {
        const d = await page.evaluate(() => {
            const form = document.querySelector('#pay-type')?.closest('form');
            const card = [...document.querySelectorAll('#pay-type .bank-type')].find(el =>
                /BHIM\s*\/\s*UPI/i.test(el.textContent || '')
            );
            const pay = [...document.querySelectorAll('button')].find(b =>
                /pay\s*&\s*book/i.test(b.textContent || '')
            );
            const msgs = [...document.querySelectorAll('app-control-messages, .ui-message, .error, small')]
                .map(m => (m as HTMLElement).innerText?.trim()).filter(Boolean).slice(0, 10);
            return {
                formClass: form?.className ?? null,
                bhimActive: card ? card.classList.contains('bank-type-active') : false,
                payDisabled: pay ? (pay as HTMLButtonElement).disabled : null,
                msgs,
            };
        });
        console.log(label, JSON.stringify(d));
    };

    await read('BEFORE');
    await page.locator('#pay-type .bank-type').filter({ hasText: /BHIM\s*\/\s*UPI/i }).first().click();
    await page.waitForTimeout(500);
    await read('AFTER CLICK 500ms');
    await page.waitForTimeout(2000);
    await read('AFTER 2.5s');
    await browser.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
