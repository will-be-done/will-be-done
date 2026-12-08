// Shared Playwright helpers for capturing the demo build.
const path = require('path');
const REPO = path.resolve(__dirname, '../../../..');
const { chromium } = require(path.join(REPO, 'apps/web/node_modules/playwright'));

const BASE = process.env.BASE_URL || 'http://localhost:5791';

const BACKGROUNDS = {
  mountain: 'Majestic mountain peak',
  ocean: 'A large ocean wave crests',
};

async function open({ viewport = { width: 1452, height: 996 }, dpr = 2, mobile = false } = {}) {
  const b = await chromium.launch();
  const ctx = await b.newContext({ viewport, deviceScaleFactor: dpr, isMobile: mobile, hasTouch: mobile, colorScheme: 'dark' });
  const p = await ctx.newPage();
  p.on('pageerror', e => console.log('PAGEERR', e.message.slice(0, 200)));
  return { b, p };
}

// A production build has no [DEV] buttons or HDB badge; this is a fallback for a dev server.
async function hideDev(p) {
  await p.evaluate(() => {
    for (const b of document.querySelectorAll('button')) {
      const t = b.textContent.trim();
      if (t.startsWith('[DEV]')) b.parentElement.style.display = 'none';
      if (t === 'HDB') b.style.display = 'none';
    }
  });
}

// networkidle fires while the space is still loading, so wait for the spinner text to go.
async function go(p, route) {
  await p.goto(BASE + route, { waitUntil: 'networkidle' });
  await p.waitForFunction(
    () => !document.body.innerText.includes('Loading space') && document.body.innerText.length > 50,
    null,
    { timeout: 60000 },
  );
  await p.waitForTimeout(2000);
  await hideDev(p);
}

async function settle(p) {
  await p.evaluate(() => document.activeElement && document.activeElement.blur());
  await p.mouse.move(2, 300);
  await p.waitForTimeout(300);
}

// Date, timeline and mindmap pages: the "Change background" button.
async function pickBg(p, which) {
  const btn = p.locator('button[aria-label="Change background"]').first();
  if (!(await btn.count())) throw new Error('no background picker on ' + p.url());
  await btn.click();
  await p.locator(`[aria-label^="${BACKGROUNDS[which]}"]`).first().click();
  await p.waitForTimeout(1500);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(800);
  await settle(p); // otherwise the picker button keeps a focus ring in the shot
}

// Project pages: the palette button next to the title.
async function pickProjectBg(p, which) {
  await p.locator('button[aria-label="Customize project"]').click();
  await p.locator(`[aria-label^="${BACKGROUNDS[which]}"]`).first().click();
  await p.waitForTimeout(1500);
  await p.keyboard.press('Escape');
  await p.waitForTimeout(800);
  await settle(p);
}

// Keep at most keeps[i % len] cards in each rendered column; select the rest and press `code`
// (KeyR unschedules from a day, KeyD trashes from a project section). Real actions keep the
// counters consistent, which hiding DOM nodes would not.
async function trimColumns(p, colType, code, keeps) {
  const ids = await p.$$eval(`[data-column-model-type="${colType}"]`, els =>
    els.map(e => e.getAttribute('data-column-model-id')),
  );
  let i = 0;
  for (const id of ids) {
    const keep = keeps[i++ % keeps.length];
    const cards = p.locator(`[data-column-model-id="${id}"] [data-selectable="true"]`);
    for (let guard = 0; guard < 6; guard++) {
      const n = await cards.count();
      if (n <= keep) break;
      const first = cards.nth(keep);
      const last = cards.nth(n - 1);
      await first.scrollIntoViewIfNeeded();
      await first.click({ position: { x: 30, y: 8 } });
      if (n - 1 > keep) {
        await last.scrollIntoViewIfNeeded();
        await last.click({ position: { x: 30, y: 8 }, modifiers: ['Shift'] });
      }
      await p.keyboard.press(code);
      await p.waitForTimeout(400);
    }
  }
  await p.keyboard.press('Escape');
  await p.keyboard.press('Escape');
  await settle(p);
}

module.exports = { REPO, open, go, pickBg, pickProjectBg, trimColumns, settle };
