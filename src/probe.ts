import { chromium } from 'playwright';

async function probe() {
    const browser = await chromium.launch({ headless: false });
    const context = await browser.newContext({ locale: 'en-IN', viewport: { width: 1366, height: 768 } });
    const page = await context.newPage();

    // Disable dialog masks
    await page.addInitScript(() => {
        const style = document.createElement('style');
        style.innerHTML = `
            .ui-dialog-mask, .custom-blur-mask, .ui-widget-overlay, .ui-dialog-visible, .ui-dialog-mask-scrollblocker {
                display: none !important;
                pointer-events: none !important;
                visibility: hidden !important;
                z-index: -999999 !important;
            }
        `;
        document.head?.appendChild(style);
    });

    await page.goto('https://www.irctc.co.in/nget/train-search', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await new Promise(r => setTimeout(r, 6000));

    // Get all links and elements in header
    const headerLinks = await page.evaluate(() => {
        const links = [...document.querySelectorAll('a, button, span, div.h_head')]
            .map(el => ({
                tag: el.tagName,
                text: (el.textContent || '').trim().replace(/\s+/g, ' ').substring(0, 50),
                class: el.className,
                aria: el.getAttribute('aria-label') || ''
            }))
            .filter(x => x.text.length > 0 && x.text.length < 40 && (x.text.toLowerCase().includes('log') || x.text.toLowerCase().includes('sign') || x.aria.toLowerCase().includes('log')));

        return links;
    });

    console.log('--- HEADER / LOGIN CANDIDATES ---');
    console.log(JSON.stringify(headerLinks, null, 2));

    await browser.close();
}

probe().catch(console.error);
