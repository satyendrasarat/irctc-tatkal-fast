import { chromium, Page, Response } from 'playwright';
import { dismissModals, closeLoginDialog } from '../src/engine/anti-detect';

function isAuth(url: string): boolean {
    return /authprovider|webtoken|refresh|login|logout|session/i.test(url) && /irctc/i.test(url);
}

function attach(page: Page) {
    page.on('response', async (res: Response) => {
        if (!isAuth(res.url())) return;
        const body = await res.text().catch(() => '');
        console.log(`\n>> ${res.status()} ${res.request().method()} ${res.url().slice(0, 120)}`);
        try {
            const headers = await res.allHeaders();
            if (headers['set-cookie']) console.log('   SET-COOKIE:', headers['set-cookie'].slice(0, 200));
        } catch {}
        console.log('   BODY:', body.replace(/\s+/g, ' ').slice(0, 300));
    });
    page.on('request', req => {
        if (!isAuth(req.url())) return;
        const h = req.headers();
        const auth = h['authorization'] || h['token'] || h['x-token'] || '';
        console.log(`\n<< ${req.method()} ${req.url().slice(0, 120)} auth=${auth ? auth.slice(0, 24) + '…' : '(none)'}`);
        const pd = req.postData();
        if (pd) console.log('   POST:', pd.replace(/\s+/g, ' ').slice(0, 220));
    });
}

async function formVisible(page: Page): Promise<boolean> {
    const all = page.locator('input[formcontrolname="userid"]');
    const n = await all.count();
    for (let i = 0; i < n; i++) if (await all.nth(i).isVisible().catch(() => false)) return true;
    return false;
}

async function login(page: Page) {
    await dismissModals(page, 3000);
    await closeLoginDialog(page);
    if (!(await formVisible(page))) {
        await page.locator('a.loginText, button.loginText').first().click({ force: true }).catch(() => {});
        await page.waitForTimeout(2500);
    }
    if (!(await formVisible(page))) {
        await dismissModals(page, 2000);
        await page.locator('a.loginText, button.loginText').first().click({ force: true }).catch(() => {});
        await page.waitForTimeout(2500);
    }
    const user = page.locator('input[formcontrolname="userid"]').first();
    await user.waitFor({ state: 'visible', timeout: 30000 });
    await user.fill('poojasarat');
    await page.locator('input[formcontrolname="password"]').first().fill('Hellosarat@1705');
    await page.locator('button:has-text("SIGN IN")').first().click({ force: true });
    await page.waitForTimeout(9000);
}

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    attach(page);

    console.log('== CURRENT ==', page.url());
    const logged = await page.evaluate(() => !/LOGIN\s*\/\s*REGISTER/i.test((document.body as HTMLElement).innerText));
    console.log('logged in:', logged);

    if (!logged) {
        console.log('\n== SIGNING IN ==');
        await login(page);
    }

    console.log('\n== RELOAD WITH LOGGING ==');
    await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => console.log('goto err', String(e).split('\n')[0]));
    await page.waitForTimeout(15000);

    console.log('\nheader:', await page.evaluate(() => ({
        login: /LOGIN\s*\/\s*REGISTER/i.test((document.body as HTMLElement).innerText),
        welcome: ((document.body as HTMLElement).innerText.match(/Welcome[^\n]{0,60}/i) || [''])[0],
        bmk: localStorage.getItem('nget-spa.b-m-k'),
        gulp: (localStorage.getItem('GULP_SC2') || '').slice(0, 40),
    })));

    await browser.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
