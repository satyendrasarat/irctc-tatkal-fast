import { chromium } from 'playwright';
import { loadConfigFromDisk } from '../src/config/config-loader';
import { stepLogin } from '../src/engine/steps/00-login';
import { stepFillForm } from '../src/engine/steps/01-fill-form';
import { stepSearch } from '../src/engine/steps/02-search';
import { stepBookNow } from '../src/engine/steps/03-book-now';
import { stepPassengers } from '../src/engine/steps/04-passengers';
import { stepNext } from '../src/engine/steps/05-next';
import { stepReview } from '../src/engine/steps/06-review';
import { stepCaptcha } from '../src/engine/steps/07-captcha';
import { stepPayment } from '../src/engine/steps/08-payment';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(5000);

    const steps: Array<[string, typeof stepLogin]> = [
        ['login', stepLogin],
        ['fill', stepFillForm],
        ['search', stepSearch],
        ['book', stepBookNow],
        ['passengers', stepPassengers],
        ['next', stepNext],
        ['review', stepReview],
    ];

    // PROBE_FULL=1 also solves the captcha (TATKAL) and enters the UPI ID.
    if (process.env.PROBE_FULL === '1') {
        steps.push(['captcha', stepCaptcha], ['payment', stepPayment]);
    }

    for (const [name, fn] of steps) {
        console.log(`\n=== ${name} ===`);
        await fn(page, loadConfigFromDisk());
        console.log(`${name} done → ${page.url()}`);
    }

    console.log('\nFINAL URL', page.url());
    await browser.close();
})().catch(e => {
    console.error('FLOW FAILED:', e.message);
    process.exit(1);
});
