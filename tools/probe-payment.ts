import { chromium } from 'playwright';

(async () => {
    const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const page = browser.contexts()[0].pages().find(p => /irctc\.co\.in/i.test(p.url()));
    if (!page) throw new Error('no IRCTC tab');

    const info = await page.evaluate(() => {
        const vis = (el: Element) => (el as HTMLElement).getClientRects().length > 0;
        const matches = [...document.querySelectorAll('span, div, label, li, p')].filter(
            el => vis(el) && /BHIM\s*\/\s*UPI/i.test(el.textContent || '') && (el.textContent || '').trim().length < 120
        );
        return matches.slice(0, 12).map(el => {
            const chain: string[] = [];
            let cur: Element | null = el;
            for (let i = 0; i < 4 && cur; i++, cur = cur.parentElement) {
                chain.push(`${cur.tagName.toLowerCase()}${cur.className ? '.' + String(cur.className).trim().replace(/\s+/g, '.') : ''}`);
            }
            return {
                tag: el.tagName.toLowerCase(),
                cls: String(el.className || '').slice(0, 120),
                text: (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100),
                outer: el.outerHTML.slice(0, 320),
                chain,
            };
        });
    });
    console.log(JSON.stringify(info, null, 2));
    await browser.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
