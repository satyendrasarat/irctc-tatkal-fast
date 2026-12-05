import { chromium } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => /irctc\.co\.in/i.test(p.url()));
    if (!page) throw new Error('no IRCTC tab');

    const info = await page.evaluate(() => {
        const txt = (document.body?.innerText || '').replace(/\s+/g, ' ');
        const around = (kw: string) => {
            const i = txt.toLowerCase().indexOf(kw.toLowerCase());
            return i < 0 ? '' : txt.slice(Math.max(0, i - 200), i + 300);
        };
        const vis = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        return {
            url: location.href,
            unable: around('Unable to process'),
            tryAgain: around('try again'),
            dialogs: [...document.querySelectorAll('.ui-dialog, p-dialog, .modal, [role="alertdialog"]')]
                .filter(vis)
                .map(d => (d as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 300)),
            buttons: [...document.querySelectorAll('button')].filter(vis).map(b =>
                (b.textContent || '').replace(/\s+/g, ' ').trim()
            ).filter(Boolean).slice(0, 20),
        };
    });
    console.log(JSON.stringify(info, null, 2));
    await browser.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
