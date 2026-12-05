// Mocked regression test for step 3 (Book Now).
// Serves IRCTC-shaped train cards from a fake origin so class/date selection,
// confirmation dialogs and navigation can be verified without a live account.
//
// Run: npm run test:booknow

import { chromium, Page } from 'playwright';
import { stepBookNow } from '../src/engine/steps/03-book-now';
import { AppConfig } from '../src/config/config-schema';
import { loadConfigFromDisk } from '../src/config/config-loader';

const BASE = 'https://mock.irctc.local';

const CARD_FULL = `
<app-train-avl-enq>
  <div class="train-Header">SACHKHAND EXP (12716)</div>
  <ul class="class-tabs">
    <li class="nav-item active"><a href="javascript:void(0)">AC 2 Tier (2A)</a></li>
    <li class="nav-item"><a href="javascript:void(0)">AC 3 Tier (3A)</a></li>
    <li class="nav-item"><a href="javascript:void(0)">Sleeper (SL)</a></li>
  </ul>
  <div class="pre-avl-list">
    <div class="pre-avl"><span>Fri, 20 Nov</span></div>
    <div class="pre-avl"><span>Sat, 21 Nov</span></div>
  </div>
  <button class="btn">Book Now</button>
</app-train-avl-enq>`;

const CARD_BARE = `
<app-train-avl-enq>
  <div class="train-Header">SACHKHAND EXP (12716)</div>
  <div class="class-tabs">
    <div><a href="javascript:void(0)"><span>2A</span></a></div>
    <div><a href="javascript:void(0)"><span>3A</span></a></div>
  </div>
  <div class="pre-avl-list">
    <div class="pre-avl"><span>20</span><span>Nov</span></div>
  </div>
  <button class="btn">Book Now</button>
</app-train-avl-enq>`;

// Records interactions in sessionStorage so they survive the navigation.
const RECORDER = `
  const push = e => {
    const ev = JSON.parse(sessionStorage.getItem('ev') || '[]');
    ev.push(e);
    sessionStorage.setItem('ev', JSON.stringify(ev));
  };`;

const page1 = `<!doctype html><html><body>${CARD_FULL}
<script>
  ${RECORDER}
  document.querySelectorAll('.class-tabs a').forEach(a => a.addEventListener('click', () => {
    push('class:' + a.textContent.trim());
    document.querySelectorAll('.class-tabs li').forEach(li => li.classList.remove('active'));
    a.parentElement.classList.add('active');
  }));
  document.querySelectorAll('.pre-avl').forEach(d => d.addEventListener('click', () => {
    push('date:' + d.textContent.trim());
    document.querySelectorAll('.pre-avl').forEach(x => x.classList.remove('selected'));
    d.classList.add('selected');
  }));
  document.querySelector('button').addEventListener('click', () => {
    push('book');
    const dlg = document.createElement('p-dialog');
    dlg.setAttribute('role', 'dialog');
    dlg.innerHTML = '<div>Train 12716 class 3A is in waiting list. Do you want to continue?</div><button>OK</button>';
    document.body.appendChild(dlg);
    dlg.querySelector('button').addEventListener('click', () => {
      push('dialog:ok');
      location.href = '/nget/booking/psgninput';
    });
  });
</script></body></html>`;

const page2 = `<!doctype html><html><body>${CARD_BARE}
<script>
  ${RECORDER}
  document.querySelectorAll('.class-tabs a').forEach(a => a.addEventListener('click', () => {
    push('class:' + a.textContent.trim());
  }));
  document.querySelectorAll('.pre-avl').forEach(d => d.addEventListener('click', () => {
    push('date:' + d.textContent.replace(/\\s+/g, ' ').trim());
  }));
  document.querySelector('button').addEventListener('click', () => {
    push('book');
    location.href = '/nget/booking/psgninput';
  });
</script></body></html>`;

const page3 = `<!doctype html><html><body>${CARD_FULL}
<script>
  ${RECORDER}
  document.querySelector('button').addEventListener('click', () => {
    push('book');
    if (confirm('This class is in the waiting list. Do you want to continue?')) {
      push('confirm:accepted');
      location.href = '/nget/booking/psgninput';
    } else {
      push('confirm:cancelled');
    }
  });
</script></body></html>`;

const BOOKING = `<!doctype html><html><body>PASSENGER DETAILS</body></html>`;

function assert(cond: boolean, msg: string): void {
    if (!cond) throw new Error('ASSERT FAILED: ' + msg);
    console.log('  OK  ' + msg);
}

async function runCase(name: string, url: string, expectEvents: string[]) {
    console.log(`\n=== ${name} ===`);
    const browser = await chromium.launch({ headless: true, channel: 'chromium' });
    try {
        const ctx = await browser.newContext({ viewport: { width: 1366, height: 768 } });
        await ctx.route(BASE + '/**', route => {
            const u = route.request().url();
            const body = u.includes('/booking/')
                ? BOOKING
                : u.includes('/train-search')
                    ? page1
                    : u.includes('/confirm')
                        ? page3
                        : page2;
            return route.fulfill({ status: 200, contentType: 'text/html', body });
        });

        const page: Page = await ctx.newPage();
        await page.goto(url, { waitUntil: 'domcontentloaded' });

        const cfg: AppConfig = loadConfigFromDisk();
        cfg.humanize = false;
        cfg.journey = { ...cfg.journey, date: '20/11/2026', classCode: '3A', quota: 'GENERAL' };
        cfg.train = { ...cfg.train, number: '12716' };

        await stepBookNow(page, cfg);
        await page.waitForTimeout(300);

        const events: string[] = await page
            .evaluate(() => JSON.parse(sessionStorage.getItem('ev') || '[]'))
            .catch(() => []);
        console.log('  events:', JSON.stringify(events));

        assert(page.url().includes('/booking/psgninput'), 'navigated to the passenger page');
        for (const e of expectEvents) assert(events.includes(e), `event ${e}`);
    } finally {
        await browser.close();
    }
}

(async () => {
    await runCase('full labels + waitlist dialog', BASE + '/nget/train-search', [
        'class:AC 3 Tier (3A)',
        'date:Fri, 20 Nov',
        'book',
        'dialog:ok',
    ]);
    await runCase('bare class code + split date', BASE + '/nget/enquiry', [
        'class:3A',
        'date:20Nov',
        'book',
    ]);
    await runCase('native confirm() on Book Now', BASE + '/nget/confirm', [
        'book',
        'confirm:accepted',
    ]);
    console.log('\nALL MOCK CASES PASSED');
})().catch(e => {
    console.error('\nMOCK TEST FAILED:', e);
    process.exit(1);
});
