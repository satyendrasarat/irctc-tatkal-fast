import { chromium } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const ctx = browser.contexts()[0];
    console.log('TABS:', ctx.pages().map(p => p.url()).join(' | '));
    const page = ctx.pages().find(p => /irctc\.co\.in/i.test(p.url()));
    if (!page) { console.log('no IRCTC tab'); await browser.close(); return; }

    const info = await page.evaluate(() => {
        const vis = (el: Element) => (el as HTMLElement).getClientRects().length > 0 && getComputedStyle(el as HTMLElement).visibility !== 'hidden';
        const txt = (document.body?.innerText || '').replace(/\s+/g, ' ');
        return {
            url: location.href,
            title: document.title,
            bodyStart: txt.slice(0, 900),
            buttons: [...document.querySelectorAll('button')].map(b => ({
                text: (b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60),
                cls: (b.className || '').slice(0, 80),
                type: (b as HTMLButtonElement).type,
                disabled: (b as HTMLButtonElement).disabled,
                visible: vis(b),
            })).filter(b => b.visible),
            captchaImg: [...document.querySelectorAll('img')].filter(i => /captch|kaptcha|security/i.test((i as HTMLImageElement).src + ' ' + (i as HTMLImageElement).alt + ' ' + i.className)).map(i => ({ src: (i as HTMLImageElement).src.slice(0, 120), alt: (i as HTMLImageElement).alt, cls: i.className })),
            inputs: [...document.querySelectorAll('input')].filter(vis).map(i => ({
                type: (i as HTMLInputElement).type,
                name: (i as HTMLInputElement).name,
                id: i.id,
                placeholder: (i as HTMLInputElement).placeholder,
            })).slice(0, 40),
            dialogs: [...document.querySelectorAll('.ui-dialog, p-dialog, .modal')].filter(vis).map(d => (d as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 200)),
        };
    });
    console.log(JSON.stringify(info, null, 2));
    await browser.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
