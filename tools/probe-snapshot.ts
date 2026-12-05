import { chromium } from 'playwright';
import * as fs from 'fs';

(async () => {
    const browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.setContent(fs.readFileSync('next-card.html', 'utf8'));

    const info = await page.evaluate(() => {
        const txt = (document.body.innerText || '').replace(/[ \t]+/g, ' ');
        const around = (keyword: string) => {
            const i = txt.indexOf(keyword);
            return i < 0 ? '' : txt.slice(Math.max(0, i - 180), i + 260).replace(/\n+/g, ' | ');
        };
        return {
            please: around('Please'),
            error: around('error'),
            radio: [...document.querySelectorAll('input[name="paymentType"]')].map(r => ({
                value: (r as HTMLInputElement).value,
                checked: (r as HTMLInputElement).checked,
                label: (r.closest('label, .p-radiobutton, div')?.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100),
            })),
            buttons: [...document.querySelectorAll('button')].map(b => ({
                t: (b.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 50),
                cls: b.className.slice(0, 70),
                disabled: (b as HTMLButtonElement).disabled,
            })).filter(b => /continue|next|pay|book|confirm/i.test(b.t)),
            selects: [...document.querySelectorAll('select')].map(s => ({
                name: s.name || s.getAttribute('formcontrolname'),
                value: (s as HTMLSelectElement).value,
                selected: (s.selectedOptions[0]?.textContent || '').trim().slice(0, 60),
            })),
            dialogs: [...document.querySelectorAll('.ui-dialog, p-dialog, .modal')].map(d => (d as HTMLElement).innerText.replace(/\s+/g, ' ').slice(0, 200)),
        };
    });
    console.log(JSON.stringify(info, null, 2));
    await browser.close();
})().catch(e => { console.error('ERR', e.message); process.exit(1); });
