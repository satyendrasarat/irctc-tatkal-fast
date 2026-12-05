import { chromium } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    await page.screenshot({ path: 'login-state-before.png', fullPage: false });
    console.log('URL', page.url());

    const info = await page.evaluate(() => {
        const vis = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        return {
            loginTexts: [...document.querySelectorAll('a, button, span')]
                .filter(el => /login/i.test((el.textContent || '').trim()) && (el.textContent || '').trim().length < 40)
                .map(el => ({ tag: el.tagName, t: (el.textContent || '').replace(/\s+/g, ' ').trim(), cls: el.className.slice(0, 60), vis: vis(el) })),
            dialogs: [...document.querySelectorAll('p-dialog, .ui-dialog, .modal, p-confirmdialog')]
                .map(d => ({ cls: d.className.slice(0, 80), vis: vis(d), text: (d as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 120) })),
            inputs: [...document.querySelectorAll('input')].filter(i => ['userid', 'userId', 'password'].includes(i.getAttribute('formcontrolname') || ''))
                .map(i => ({ fc: i.getAttribute('formcontrolname'), vis: vis(i), ph: i.placeholder })),
            masks: [...document.querySelectorAll('.ui-dialog-mask, .p-dialog-mask, .cdk-overlay-backdrop, .modal-backdrop')].map(m => ({ cls: m.className.slice(0, 60), vis: vis(m) })),
        };
    });
    console.log(JSON.stringify(info, null, 2));

    // Try clicking the header login link and watch what appears.
    const link = page.locator('a.loginText, button.loginText').first();
    console.log('link count', await page.locator('a.loginText, button.loginText').count(), 'visible', await link.isVisible().catch(() => false));
    await link.click({ force: true }).catch(e => console.log('click err', String(e).split('\n')[0]));
    await page.waitForTimeout(5000);

    const after = await page.evaluate(() => {
        const vis = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        return {
            inputs: [...document.querySelectorAll('input')].filter(i => ['userid', 'userId', 'password'].includes(i.getAttribute('formcontrolname') || ''))
                .map(i => ({ fc: i.getAttribute('formcontrolname'), vis: vis(i), ph: i.placeholder })),
            dialogs: [...document.querySelectorAll('p-dialog, .ui-dialog, .modal')].filter(vis).map(d => (d as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 200)),
        };
    });
    console.log('AFTER CLICK', JSON.stringify(after, null, 2));
    await page.screenshot({ path: 'login-state-after.png', fullPage: false });

    await browser.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
