import { chromium, Page } from 'playwright';

async function snapshot(page: Page, label: string) {
    const data = await page.evaluate(() => {
        const dump = (store: Storage) => {
            const out: Record<string, string> = {};
            for (let i = 0; i < store.length; i++) {
                const k = store.key(i)!;
                const v = store.getItem(k) || '';
                out[k] = v.length > 60 ? v.slice(0, 60) + '…' : v;
            }
            return out;
        };
        const cookies = document.cookie
            ? document.cookie.split(';').map(c => c.trim().split('=')[0])
            : [];
        const t = (document.body as HTMLElement).innerText;
        return {
            url: location.href,
            loginLink: /LOGIN\s*\/\s*REGISTER/i.test(t),
            welcome: (t.match(/Welcome[^\n]{0,50}/i) || [''])[0],
            myAccount: /MY ACCOUNT/.test(t),
            localStorage: dump(localStorage),
            sessionStorage: dump(sessionStorage),
            cookieNames: cookies,
        };
    });
    console.log(`\n== ${label} ==`);
    console.log(JSON.stringify(data, null, 2));
}

async function formVisible(page: Page): Promise<boolean> {
    const all = page.locator('input[formcontrolname="userid"]');
    const n = await all.count();
    for (let i = 0; i < n; i++) if (await all.nth(i).isVisible().catch(() => false)) return true;
    return false;
}

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    await page.keyboard.press('Escape').catch(() => {});
    await page.waitForTimeout(500);

    await snapshot(page, 'BEFORE');

    if (!(await formVisible(page))) {
        await page.locator('a.loginText, button.loginText').first().click({ force: true }).catch(() => {});
        await page.waitForTimeout(2500);
    }
    if (!(await formVisible(page))) {
        await page.locator('a.loginText, button.loginText').first().click({ force: true }).catch(() => {});
        await page.waitForTimeout(2500);
    }
    console.log('\nlogin form visible:', await formVisible(page));

    const user = page.locator('input[formcontrolname="userid"]').first();
    await user.waitFor({ state: 'visible', timeout: 30000 });
    await user.fill('poojasarat');
    await page.locator('input[formcontrolname="password"]').first().fill('Hellosarat@1705');

    const res = page.waitForResponse(r => /authprovider\/webtoken/i.test(r.url()), { timeout: 60000 });
    await page.locator('button:has-text("SIGN IN")').first().click({ force: true });
    const r = await res.catch(() => null);
    console.log('\nAUTH', r ? `${r.status()} ${r.request().method()}` : 'no response');
    if (r) console.log('SET-COOKIE', JSON.stringify((await r.allHeaders())['set-cookie'] || '(none)'));

    await page.waitForTimeout(8000);
    await snapshot(page, 'AFTER SIGN-IN');

    // Same-tab reload, exactly what refreshSession() does.
    await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(e => console.log('goto err', String(e).split('\n')[0]));
    await page.waitForTimeout(12000);
    await snapshot(page, 'AFTER RELOAD');

    await browser.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
