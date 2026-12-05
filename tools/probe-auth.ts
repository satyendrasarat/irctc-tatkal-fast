import { chromium } from 'playwright';

async function formVisible(page: any): Promise<boolean> {
    const all = page.locator('input[formcontrolname="userid"]');
    const n = await all.count();
    for (let i = 0; i < n; i++) if (await all.nth(i).isVisible().catch(() => false)) return true;
    return false;
}

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    page.on('response', async res => {
        if (/authprovider|webtoken/i.test(res.url())) {
            const body = await res.text().catch(() => '');
            console.log(`AUTH ${res.status()} ${res.request().method()} ${res.url().slice(0, 90)} :: ${body.replace(/\s+/g, ' ').slice(0, 120)}`);
        }
    });

    await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForTimeout(5000);

    const clickLink = () => page.locator('a.loginText, button.loginText').first().click({ force: true });

    if (!(await formVisible(page))) {
        await clickLink().catch(() => {});
        await page.waitForTimeout(1500);
        if (!(await formVisible(page))) {
            console.log('form still hidden after first click — clicking again');
            await clickLink().catch(() => {});
            await page.waitForTimeout(2500);
        }
    } else {
        console.log('login form already open');
    }

    console.log('form visible:', await formVisible(page));
    if (!(await formVisible(page))) {
        console.log('reloading');
        await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded' });
        await page.waitForTimeout(5000);
        await clickLink().catch(() => {});
        await page.waitForTimeout(3000);
        console.log('form visible after reload:', await formVisible(page));
    }

    await page.locator('input[formcontrolname="userid"]').first().fill('poojasarat');
    await page.locator('input[formcontrolname="password"]').first().fill('Hellosarat@1705');
    await page.locator('button:has-text("SIGN IN")').first().click({ force: true });
    console.log('CLICKED SIGN IN');

    await page.waitForTimeout(15000);
    console.log('HEADER', await page.evaluate(() => ({
        login: /LOGIN\s*\/\s*REGISTER/i.test((document.body as HTMLElement).innerText),
        welcome: ((document.body as HTMLElement).innerText.match(/Welcome[^\n]{0,50}/i) || [''])[0],
    })));

    await browser.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
