import { chromium } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => p.url().includes('irctc.co.in'));
    if (!page) throw new Error('no IRCTC tab');

    console.log('URL', page.url());
    const info = await page.evaluate(() => {
        const vis = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        const dialogs = [...document.querySelectorAll('p-dialog, .ui-dialog, .modal, p-confirmdialog')]
            .filter(vis)
            .map(d => (d as HTMLElement).innerText.replace(/\s+/g, ' ').trim().slice(0, 300));
        const buttons = [...document.querySelectorAll('button, a')]
            .filter(vis)
            .map(b => ({ t: (b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40), cls: b.className.slice(0, 50) }))
            .filter(b => b.t);
        const overlays = [...document.querySelectorAll('.cdk-overlay-pane, .ui-dialog-mask, .p-dialog-mask, .modal-backdrop')]
            .filter(vis).length;
        return { dialogs, overlays, buttons: buttons.slice(0, 40), textTop: (document.body as HTMLElement).innerText.slice(0, 300) };
    });
    console.log(JSON.stringify(info, null, 2));
    await page.screenshot({ path: 'booknow-stuck.png' });
    console.log('screenshot saved');
    await browser.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
