import { chromium } from 'playwright';
import * as fs from 'fs';

(async () => {
    const b = await chromium.connectOverCDP('http://127.0.0.1:9222');
    // Separate incognito-like context: does NOT touch the signed-in session.
    const ctx = await b.newContext({ viewport: { width: 1366, height: 900 } });
    const p = await ctx.newPage();
    await p.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 60000 });
    await p.waitForTimeout(6000);

    // close the language/welcome dialog if present
    await p.evaluate(() => {
        const en = [...document.querySelectorAll('button, a, span')]
            .find(e => /^english$/i.test((e.textContent || '').trim()) && (e as HTMLElement).getClientRects().length);
        (en as HTMLElement | undefined)?.click();
    });
    await p.waitForTimeout(1500);

    const link = p.locator('a.loginText, a[aria-label*="Login"], a:has-text("LOGIN")').first();
    console.log('login link count', await p.locator('a.loginText').count());
    await link.click({ timeout: 15000 }).catch(async e => {
        console.log('link click failed:', String(e).split('\n')[0]);
        await p.evaluate(() => {
            const el = [...document.querySelectorAll('a, button, span')]
                .find(x => /login\s*\/?\s*register/i.test((x.textContent || '').trim()) && (x as HTMLElement).getClientRects().length);
            (el as HTMLElement | undefined)?.click();
        });
    });

    await p.waitForTimeout(4000);
    const info = await p.evaluate(() => {
        const modal = document.querySelector('p-dialog, .ui-dialog, app-login, .login-container');
        const inputs = [...document.querySelectorAll('input')].map(i => ({
            type: i.type, id: i.id, fc: i.getAttribute('formcontrolname'), ph: i.placeholder,
            name: i.getAttribute('name'), aria: i.getAttribute('aria-label'), cls: i.className,
            visible: !!(i as HTMLElement).getClientRects().length,
        }));
        return {
            modalTag: modal?.tagName || null,
            modalHtml: modal ? (modal as HTMLElement).outerHTML.replace(/></g, '>\n<').slice(0, 7000) : '',
            inputs,
        };
    });
    console.log('MODAL', info.modalTag);
    console.log('INPUTS', JSON.stringify(info.inputs, null, 2));
    fs.writeFileSync('login-dialog.html', info.modalHtml);
    console.log('saved login-dialog.html');

    await ctx.close();
    await b.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
