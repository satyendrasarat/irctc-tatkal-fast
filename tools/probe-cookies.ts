import { chromium, BrowserContext, Page } from 'playwright';
import { dismissModals, closeLoginDialog } from '../src/engine/anti-detect';

async function cookies(ctx: BrowserContext, label: string) {
    const all = await ctx.cookies('https://www.irctc.co.in');
    console.log(`\n== COOKIES ${label} (${all.length}) ==`);
    for (const c of all) {
        console.log(
            `${c.name.padEnd(22)} len=${String(c.value.length).padStart(4)} ` +
            `httpOnly=${c.httpOnly} secure=${c.secure} sameSite=${c.sameSite} ` +
            `expires=${c.expires > 0 ? new Date(c.expires * 1000).toISOString() : 'session'}`
        );
    }
}

async function formVisible(page: Page): Promise<boolean> {
    const all = page.locator('input[formcontrolname="userid"]');
    const n = await all.count();
    for (let i = 0; i < n; i++) if (await all.nth(i).isVisible().catch(() => false)) return true;
    return false;
}

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const ctx = browser.contexts()[0];
    const page = ctx.pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    await cookies(ctx, 'BEFORE');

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

    console.log('\nheader after login:', await page.evaluate(() =>
        /LOGIN\s*\/\s*REGISTER/i.test((document.body as HTMLElement).innerText) ? 'LOGGED OUT' : 'LOGGED IN'));
    await cookies(ctx, 'AFTER SIGN-IN');

    await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 45000 }).catch(() => {});
    await page.waitForTimeout(12000);
    console.log('\nheader after reload:', await page.evaluate(() =>
        /LOGIN\s*\/\s*REGISTER/i.test((document.body as HTMLElement).innerText) ? 'LOGGED OUT' : 'LOGGED IN'));
    await cookies(ctx, 'AFTER RELOAD');

    await browser.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
