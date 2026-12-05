import { chromium } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => /irctc\.co\.in/i.test(p.url()));
    if (!page) throw new Error('no IRCTC tab');

    const html = await page.evaluate(() => {
        const form = document.querySelector('#pay-type')?.closest('form');
        return form?.outerHTML.slice(0, 8000) ?? 'no form';
    });
    console.log(html);
    await browser.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
