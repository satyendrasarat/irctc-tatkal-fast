import { chromium, Page, Request, Response } from 'playwright';
import { dismissModals, closeLoginDialog } from '../src/engine/anti-detect';

const staticRe = /\.(js|css|png|jpe?g|gif|svg|woff2?|ttf|ico|map|webp)(\?|$)/i;

function watch(page: Page) {
    const pending = new Map<Request, number>();
    page.on('request', (req: Request) => {
        const type = req.resourceType();
        if (type !== 'xhr' && type !== 'fetch') return;
        if (staticRe.test(req.url())) return;
        pending.set(req, Date.now());
    });
    page.on('response', (res: Response) => {
        if (res.request().resourceType() !== 'xhr' && res.request().resourceType() !== 'fetch') return;
        if (staticRe.test(res.url())) return;
        console.log(`  ${res.status()} ${res.request().method()} ${res.url().slice(0, 150)}`);
    });
    page.on('requestfailed', (req: Request) => {
        if (staticRe.test(req.url())) return;
        console.log(`  FAILED ${req.method()} ${req.url().slice(0, 150)} :: ${req.failure()?.errorText}`);
    });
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
    await page.waitForTimeout(8000);
    console.log('login header:', await page.evaluate(() =>
        /LOGIN\s*\/\s*REGISTER/i.test((document.body as HTMLElement).innerText) ? 'LOGGED OUT' : 'LOGGED IN'));

    console.log('\n--- RELOAD REQUESTS (xhr/fetch only) ---');
    watch(page);
    await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(15000);

    console.log('\nheader after reload:', await page.evaluate(() =>
        /LOGIN\s*\/\s*REGISTER/i.test((document.body as HTMLElement).innerText) ? 'LOGGED OUT' : 'LOGGED IN'));

    await browser.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
