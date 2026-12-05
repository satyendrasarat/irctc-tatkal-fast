import { chromium } from 'playwright';

(async () => {
    const b = await chromium.connectOverCDP('http://127.0.0.1:9222');
    const p = b.contexts()[0].pages().find(x => x.url().includes('psgninput'));
    if (!p) {
        console.log('no psgn tab');
        await b.close();
        return;
    }

    const vis = await p.evaluate(() =>
        [...document.querySelectorAll('button')]
            .filter(x => (x as HTMLElement).getClientRects().length > 0)
            .map(x => ({ t: (x.textContent || '').trim().slice(0, 20), cls: x.className }))
    );
    console.log('VISIBLE BUTTONS', JSON.stringify(vis));

    const radio = p.locator('input[type=radio][name=paymentType][value="2"]').first();
    try {
        await radio.check({ force: true });
    } catch (e) {
        console.log('check failed:', String(e).split('\n')[0]);
        await p.evaluate(() => {
            (document.querySelector('input[name=paymentType][value="2"]') as HTMLInputElement)?.click();
        });
    }
    console.log('paymentType now:', await p.evaluate(
        () => (document.querySelector('input[name=paymentType]:checked') as HTMLInputElement)?.value
    ));

    const btn = p.locator('button.train_Search').first();
    console.log('btn count', await btn.count(), 'visible', await btn.isVisible().catch(() => false));
    await btn.click({ timeout: 8000 });
    console.log('clicked Continue');

    await p.waitForTimeout(8000);
    console.log('URL', p.url());
    console.log('messages', await p.evaluate(() =>
        [...document.querySelectorAll('.ui-message, app-control-messages, p-message')]
            .map(e => (e as HTMLElement).innerText.trim())
            .filter(Boolean)
            .slice(0, 10)
    ));

    await b.close();
})().catch(e => {
    console.error('ERR', e.message);
    process.exit(1);
});
