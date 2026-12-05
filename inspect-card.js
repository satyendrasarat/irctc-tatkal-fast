const { chromium } = require('playwright');
(async () => {
  const browser = await chromium.connectOverCDP('http://127.0.0.1:9222');
  const context = browser.contexts()[0];
  const pages = context.pages();
  const page = pages.find(p => p.url().includes('irctc')) || pages[0];
  console.log('Page URL:', page.url());

  const cardInfo = await page.evaluate(() => {
    // Find card for 12642 or first card
    const card = Array.from(document.querySelectorAll('app-train-avl-enq')).find(c => c.innerText.includes('12642')) || document.querySelector('app-train-avl-enq');
    if (!card) return 'no card found on page';
    
    // Find all date/availability boxes
    const boxes = Array.from(card.querySelectorAll('td, div')).filter(el => {
      const t = (el.innerText || '').trim();
      return /(AVAILABLE|WL|RAC)/i.test(t) && t.length < 80;
    }).map(el => ({
      tagName: el.tagName,
      className: el.className,
      innerText: el.innerText.trim(),
      innerHTML: el.innerHTML.slice(0, 150)
    }));

    // Find all book now buttons
    const btns = Array.from(card.querySelectorAll('button, a')).filter(b => /book\s*now/i.test(b.innerText || b.textContent || '')).map(b => ({
      tagName: b.tagName,
      className: b.className,
      innerText: b.innerText.trim(),
      textContent: (b.textContent || '').trim()
    }));

    return { boxes: boxes.slice(0, 5), btns };
  });

  console.log('Card info:', JSON.stringify(cardInfo, null, 2));
  process.exit(0);
})();
