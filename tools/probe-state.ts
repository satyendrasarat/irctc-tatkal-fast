import { chromium } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const ctx = browser.contexts()[0];
    console.log('TABS:', ctx.pages().map(p => p.url()).join(' | '));

    const page = ctx.pages().find(p => /irctc\.co\.in/i.test(p.url()));
    if (!page) { console.log('no IRCTC tab'); await browser.close(); return; }

    const info = await page.evaluate(() => {
        const t = (document.body?.innerText || '').replace(/\s+/g, ' ');
        const val = (sel: string) => (document.querySelector(sel) as HTMLInputElement | null)?.value ?? null;
        const vis = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        return {
            url: location.href,
            loggedIn: /Welcome\s+Satyendra|MY ACCOUNT/i.test(t) && !/LOGIN\s*\/\s*REGISTER/i.test(t),
            loginLink: /LOGIN\s*\/\s*REGISTER/i.test(t),
            welcomeDialog: [...document.querySelectorAll('.ui-dialog, p-dialog')].filter(vis)
                .map(d => (d as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 100)),
            sessionError: /Sorry!*\s*Please Try again/i.test(t),
            trainList: document.querySelectorAll('.train-list, app-train-avl-enq, .train-avl-main').length,
            trainCards: document.querySelectorAll('app-train-avl-enq .train-card, .train-card').length,
            form: { from: val('#origin'), to: val('#destination'), date: val('#jDate') },
            quota: (document.querySelector('p-dropdown[formcontrolname="quota"] span')?.textContent || '').trim(),
            class: (document.querySelector('p-dropdown[formcontrolname="class"] span')?.textContent || '').trim(),
        };
    });
    console.log(JSON.stringify(info, null, 2));
    await browser.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
