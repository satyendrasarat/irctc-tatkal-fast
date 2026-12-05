import { chromium } from 'playwright';
import { loadConfigFromDisk } from '../src/config/config-loader';
import { stepLogin } from '../src/engine/steps/00-login';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    console.log('BEFORE', page.url());
    const cfg = loadConfigFromDisk();
    await stepLogin(page, cfg);

    console.log('AFTER', page.url());
    const header = await page.evaluate(() => {
        const t = (document.body as HTMLElement).innerText;
        return {
            loginLink: /LOGIN\s*\/\s*REGISTER/i.test(t),
            welcome: (t.match(/Welcome[^\n]{0,40}/i) || [''])[0],
            myAccount: /MY ACCOUNT/.test(t),
        };
    });
    console.log('HEADER', JSON.stringify(header));

    await browser.close();
})().catch(e => {
    console.error('LOGIN FAILED:', e.message);
    process.exit(1);
});
