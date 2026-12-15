// Watches Tixel for cheap "3 Day - General Admission" tickets to Lost Paradise 2026
// and sends a phone alert through ntfy when an adult listing is at or under MAX_PRICE.
import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';

const EVENT_URL = 'https://tixel.com/au/music-tickets/2026/12/28/lost-paradise-2026';
const LISTING_URL = `${EVENT_URL}/3-day-general-admission`;
const MAX_PRICE = Number(process.env.MAX_PRICE || 450);
const TOPIC = process.env.NTFY_TOPIC;
const TEST = process.env.TEST === 'true';

// The festival starts 28 Dec 2026 (Sydney time). Nothing to watch after that.
if (Date.now() > Date.parse('2026-12-28T20:00:00+11:00') && !TEST) {
  console.log('Festival has started, nothing to do.');
  process.exit(0);
}

if (!TOPIC) {
  console.error('NTFY_TOPIC is not set (add it as a repository secret).');
  process.exit(1);
}

async function notify(title, message, { priority = 'urgent', tags = 'ticket' } = {}) {
  const res = await fetch(`https://ntfy.sh/${encodeURIComponent(TOPIC)}`, {
    method: 'POST',
    body: message,
    headers: { Title: title, Priority: priority, Tags: tags, Click: LISTING_URL },
  });
  if (!res.ok) throw new Error(`ntfy responded ${res.status}`);
}

const money = (s) => Number(s.replace(/,/g, ''));

const browser = await chromium.launch();
const page = await (await browser.newContext({
  viewport: { width: 1000, height: 1000 },
  locale: 'en-AU',
  timezoneId: 'Australia/Sydney',
  extraHTTPHeaders: { 'Accept-Language': 'en-AU,en;q=0.9' },
  userAgent:
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
})).newPage();

try {
  const resp = await page.goto(EVENT_URL, { waitUntil: 'load', timeout: 60000 });
  console.log(`Loaded ${page.url()} (HTTP ${resp?.status()}), title: ${await page.title()}`);
  await page.waitForTimeout(4000); // give the page's scripts time to fetch the listings

  // Make sure the "3 Day - General Admission" row is showing. Expand "Festival Entry"
  // if needed; it is a toggle, so only click it when the row is not already visible.
  const festival = page.getByRole('button', { name: /Festival Entry/ }).first();
  const threeDay = page.getByRole('button', { name: /3 Day - General Admission/ }).first();
  let found = false;
  for (let attempt = 1; attempt <= 3 && !found; attempt++) {
    found = await threeDay.isVisible().catch(() => false);
    if (found) break;
    if (await festival.isVisible().catch(() => false)) {
      await festival.click().catch(() => {});
    }
    await page.waitForTimeout(3000);
    found = await threeDay.isVisible().catch(() => false);
  }
  if (!found) {
    const body = (await page.locator('body').innerText().catch(() => '')).replace(/\s+/g, ' ').slice(0, 1500);
    throw new Error(`3 Day row not found. URL=${page.url()} Title=${await page.title()} Page text: ${body}`);
  }
  const rowText = await threeDay.innerText();
  const m = rowText.match(/From\s*\$\s*([\d,]+(?:\.\d+)?)/);
  if (!m) throw new Error(`Could not read the "From $" price from row text: ${JSON.stringify(rowText)}`);
  const fromPrice = money(m[1]);
  console.log(`${new Date().toISOString()}  3-day GA "From" price: $${fromPrice}  (threshold $${MAX_PRICE})`);

  let qualifying = [];
  let lowestAdult = null;

  // Only open the long listings panel when it matters (or when testing).
  if (fromPrice <= MAX_PRICE || TEST) {
    await threeDay.click();

    // The page contains several hidden pop-up containers, so don't wait for "the dialog".
    // Wait for the listing buttons themselves ("$xxx.xx ea incl. fees ...") instead.
    const rows = page.locator('button', { hasText: /\$\s*[\d,]+\.\d{2}\s*ea/ });
    await rows.first().waitFor({ state: 'visible', timeout: 30000 });
    await page.waitForTimeout(1500);

    // The list can load lazily, so scroll its container to the bottom until the count stops growing.
    let lastCount = -1;
    for (let i = 0; i < 10; i++) {
      await page.evaluate(() => {
        const btn = [...document.querySelectorAll('button')].find((b) => /\$\s*[\d,]+\.\d{2}\s*ea/.test(b.innerText));
        let el = btn ? btn.parentElement : null;
        while (el && el !== document.body) {
          if (el.scrollHeight > el.clientHeight + 20) {
            el.scrollTo(0, 1e7);
            return;
          }
          el = el.parentElement;
        }
      });
      await page.waitForTimeout(800);
      const count = await rows.count();
      if (count === lastCount) break;
      lastCount = count;
    }

    const texts = await rows.allInnerTexts();
    const listings = [];
    for (const t of texts) {
      const p = t.match(/\$\s*([\d,]+\.\d{2})\s*ea/);
      if (!p) continue;
      const q = t.match(/(\d+)\s+tickets?\s+available/i);
      listings.push({
        price: money(p[1]),
        qty: q ? Number(q[1]) : 1,
        youth: /child concession|youth/i.test(t),
      });
    }
    const adults = listings.filter((l) => !l.youth);
    console.log(`Read ${listings.length} listings (${adults.length} adult).`);
    if (listings.length === 0) throw new Error('Opened the panel but found no listings; page layout may have changed.');
    lowestAdult = Math.min(...adults.map((l) => l.price));
    qualifying = adults.filter((l) => l.price <= MAX_PRICE).sort((a, b) => a.price - b.price);
  }

  if (qualifying.length > 0) {
    const totalQty = qualifying.reduce((n, l) => n + l.qty, 0);
    const best = qualifying[0];
    const lines = qualifying.slice(0, 5).map((l) => `${l.qty} x $${l.price.toFixed(2)}`).join(', ');
    const pairNote = totalQty >= 2 ? 'Enough for 2 tickets.' : 'Only 1 ticket so far.';
    await notify(
      `Lost Paradise 3-day GA: $${best.price.toFixed(2)}`,
      `${totalQty} adult ticket(s) at or under $${MAX_PRICE} incl. fees: ${lines}. ${pairNote} Tap to open Tixel.`,
    );
    console.log('ALERT SENT:', lines);
  } else {
    console.log(`No adult listing at or under $${MAX_PRICE}. Lowest adult seen: ${lowestAdult ?? 'n/a (not opened)'}.`);
  }

  if (TEST) {
    await notify(
      'TEST: Tixel watcher is working',
      `This is a test from GitHub Actions. Real lowest 3-day GA price right now: $${lowestAdult ?? fromPrice} (site says From $${fromPrice}).`,
      { priority: 'default', tags: 'white_check_mark' },
    );
    console.log('Test notification sent.');
  }
} catch (err) {
  console.error('CHECK FAILED:', err);
  try {
    await page.screenshot({ path: 'debug.png', fullPage: false });
    writeFileSync('debug.txt', String(err?.stack || err));
  } catch {}
  await browser.close();
  process.exit(1); // GitHub will email you about a failed run
}
await browser.close();
