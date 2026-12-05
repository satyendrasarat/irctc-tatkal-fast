import { chromium } from 'playwright';
import { loadConfigFromDisk } from '../src/config/config-loader';
import { stepPayment } from '../src/engine/steps/08-payment';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => /irctc\.co\.in/i.test(p.url()));
    if (!page) throw new Error('no IRCTC tab');
    console.log('BEFORE', page.url());

    await stepPayment(page, loadConfigFromDisk());

    console.log('AFTER', page.url());
    console.log('TABS', page.context().pages().map(p => p.url()).join(' | '));
    await browser.close();
})().catch(e => { console.error('STEP8 FAILED:', e.message); process.exit(1); });
