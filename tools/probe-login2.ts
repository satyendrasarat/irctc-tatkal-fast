import { chromium } from 'playwright';
import { loadConfigFromDisk } from '../src/config/config-loader';
import { stepLogin } from '../src/engine/steps/00-login';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    page.on('response', async res => {
        if (/authprovider|webtoken/i.test(res.url())) {
            const body = await res.text().catch(() => '');
            console.log(`AUTH ${res.status()} ${res.request().method()} ${res.url().slice(0, 80)} :: ${body.replace(/\s+/g, ' ').slice(0, 120)}`);
        }
    });

    console.log('BEFORE', page.url());
    const started = Date.now();
    try {
        await stepLogin(page, loadConfigFromDisk());
        console.log('LOGIN OK in', Date.now() - started, 'ms');
    } catch (e) {
        console.log('LOGIN FAILED in', Date.now() - started, 'ms:', (e as Error).message);
    }

    console.log('AFTER', page.url());
    console.log('HEADER', await page.evaluate(() => {
        const t = (document.body as HTMLElement).innerText;
        return {
            loginLink: /LOGIN\s*\/\s*REGISTER/i.test(t),
            welcome: (t.match(/Welcome[^\n]{0,50}/i) || [''])[0],
        };
    }));

    await browser.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
