// Usage: node shots.cjs <outDir> [name,name,...]
// Writes raw captures to <outDir>/raw/. Sizes match the files they replace (see SKILL.md).
const fs = require('fs');
const path = require('path');
const { open, go, pickBg, pickProjectBg, trimColumns } = require('./lib.cjs');

const OUT = process.argv[2];
if (!OUT) throw new Error('usage: node shots.cjs <outDir> [names]');
const R = path.join(OUT, 'raw');
fs.mkdirSync(R, { recursive: true });
const only = process.argv[3];
const want = n => !only || only.split(',').includes(n);

const TIMELINE_KEEP = [3, 5, 2, 4, 1, 4, 3];
const PROJECT_KEEP = [4, 6, 3];
const PROJECT = '/spaces/demo/projects/p-product';

// Monday of last week, so the crop shows completed tasks.
function lastMonday() {
  const d = new Date();
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7) - 7);
  return d.toISOString().slice(0, 10);
}

// Trimming scrolls the timeline, so reload before capturing.
async function trimTimeline(p, route = '/spaces/demo/timeline') {
  await go(p, route);
  await trimColumns(p, 'dailyList', 'KeyR', TIMELINE_KEEP);
  await go(p, route);
}
async function trimProject(p, route = PROJECT, keeps = PROJECT_KEEP) {
  await go(p, route);
  await trimColumns(p, 'projectSection', 'KeyD', keeps);
  await go(p, route); // also drops the undo toast
}
const clickText = async (p, t) => {
  await p.getByText(t, { exact: false }).first().click();
  await p.waitForTimeout(1200);
};

const failures = [];
async function shot(name, opts, fn) {
  if (!want(name)) return;
  const { b, p } = await open(opts);
  try {
    await fn(p, path.join(R, name + '.png'));
    console.log('ok', name);
  } catch (e) {
    failures.push(name);
    console.log('FAIL', name, e.message.slice(0, 300));
  }
  await b.close();
}

(async () => {
  await shot('timeline', { viewport: { width: 1452, height: 996 } }, async (p, out) => {
    await trimTimeline(p);
    await pickBg(p, 'mountain');
    await clickText(p, 'Set up staging environment');
    await p.screenshot({ path: out });
  });
  await shot('screen', { viewport: { width: 1721, height: 980 } }, async (p, out) => {
    await trimTimeline(p);
    await pickBg(p, 'mountain');
    await p.screenshot({ path: out });
  });
  await shot('week2', { viewport: { width: 1300, height: 1200 } }, async (p, out) => {
    await trimTimeline(p);
    await pickBg(p, 'mountain');
    await p.screenshot({ path: out, clip: { x: 20, y: 34, width: 1259, height: 725 } });
  });
  await shot('bad_day2', { viewport: { width: 1300, height: 1200 } }, async (p, out) => {
    await go(p, '/spaces/demo/timeline/' + lastMonday());
    await pickBg(p, 'mountain');
    await p.screenshot({ path: out, clip: { x: 20, y: 34, width: 894, height: 654 } });
  });
  await shot('today', { viewport: { width: 1452, height: 996 } }, async (p, out) => {
    await go(p, '/spaces/demo/dates');
    await pickBg(p, 'mountain');
    await p.screenshot({ path: out });
  });
  // Electron window size; these classes make the nav leave room for the traffic lights.
  await shot('desktop', { viewport: { width: 1200, height: 799 } }, async (p, out) => {
    await go(p, '/spaces/demo/dates');
    await p.evaluate(() => document.documentElement.classList.add('is-desktop-app', 'is-macos'));
    await pickBg(p, 'mountain');
    await p.screenshot({ path: out });
  });
  await shot('project', { viewport: { width: 1452, height: 996 } }, async (p, out) => {
    await trimProject(p);
    await pickProjectBg(p, 'ocean');
    await p.screenshot({ path: out });
  });
  await shot('project2', { viewport: { width: 1209, height: 693 } }, async (p, out) => {
    await trimProject(p);
    await pickProjectBg(p, 'ocean');
    await p.locator('button[aria-label="Toggle Sidebar"]').first().click();
    await p.waitForTimeout(1000);
    await p.mouse.move(600, 5);
    await p.screenshot({ path: out });
  });
  // Cards with the yellow "missed" date marker.
  await shot('punishment', { viewport: { width: 1452, height: 996 } }, async (p, out) => {
    await trimProject(p);
    await pickProjectBg(p, 'ocean');
    const bb = await p.getByText('Implement JWT refresh', { exact: false }).first().boundingBox();
    await p.screenshot({ path: out, clip: { x: bb.x - 70, y: bb.y - 30, width: 813, height: 308 } });
  });
  await shot('mindmap', { viewport: { width: 1400, height: 942 } }, async (p, out) => {
    await go(p, '/spaces/demo/mindmaps');
    await clickText(p, 'Q2 launch');
    await p.waitForTimeout(1500);
    await pickBg(p, 'ocean');
    await clickText(p, 'Audit accessibility on form inputs');
    // The details panel starts collapsed on the mindmap page.
    const toggle = p.locator('button[aria-label="Show item details"]');
    if (await toggle.count()) {
      await toggle.first().click();
      await p.waitForTimeout(1500);
    }
    await p.mouse.move(700, 900);
    await p.screenshot({ path: out });
  });
  await shot('calendar-week', { viewport: { width: 1400, height: 1003 } }, async (p, out) => {
    await go(p, '/spaces/demo/calendar');
    await pickBg(p, 'mountain');
    await clickText(p, 'Set up staging environ');
    await p.screenshot({ path: out });
  });
  await shot('calendar', { viewport: { width: 1400, height: 1002 } }, async (p, out) => {
    await go(p, '/spaces/demo/calendar');
    await pickBg(p, 'ocean');
    await clickText(p, 'Record product demo vid');
    await p.screenshot({ path: out });
  });
  // Desktop quick-add window (500x160 in apps/desktop). Without a server its store fails to
  // init and shows an error, so swap in the idle hint the real popup shows.
  await shot('popup', { viewport: { width: 500, height: 160 } }, async (p, out) => {
    await go(p, '/spaces/demo/dates');
    await p.evaluate(() => localStorage.setItem('space_id', 'demo'));
    await go(p, '/popup');
    await p.evaluate(() => {
      const e = document.querySelector('span.text-red-400');
      if (e) {
        e.outerHTML =
          '<span class="text-xs text-slate-600">Press <kbd class="rounded bg-white/10 px-1 py-0.5 text-slate-400">Enter</kbd> to add</span>';
      }
    });
    await p.locator('input[aria-label="Task title"]').focus();
    await p.waitForTimeout(500);
    await p.screenshot({ path: out });
  });
  // iPhone 15 Pro viewport at 3x; compose.sh puts it into the frame.
  await shot('phone', { viewport: { width: 393, height: 852 }, dpr: 3, mobile: true }, async (p, out) => {
    await go(p, '/spaces/demo/dates');
    await pickBg(p, 'mountain');
    await p.screenshot({ path: out });
  });

  // Second phone of the README's mobile.png.
  await shot('phone-project', { viewport: { width: 393, height: 852 }, dpr: 3, mobile: true }, async (p, out) => {
    await trimProject(p, '/spaces/demo/projects/p-finance', [2]);
    await pickProjectBg(p, 'ocean');
    await p.screenshot({ path: out });
  });

  if (failures.length) {
    console.log('FAILED:', failures.join(','));
    process.exitCode = 1;
  }
})();
