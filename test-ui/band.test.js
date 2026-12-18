// 下の再生の帯（2026-12-18。ChordTube の並べ方に寄せた）の画面のテスト。npm run test:ui
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from './server.js';
import { usePanels } from './panels.js';
import { root, readText } from '../test/helpers.js';

let server;
let baseUrl;
let browser;

before(async () => {
  ({ server, url: baseUrl } = await startServer(root));
  browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
});

after(async () => {
  await browser?.close();
  server?.close();
});

// Aura Lea（18小節）：イントロ 1〜2・Aメロ 3〜10・サビ 11〜18。コード名つき
const AURA = { name: 'aura_lea_jazz.musicxml', mimeType: 'application/xml', buffer: Buffer.from(readText('samples/aura_lea_jazz.musicxml')) };

async function openAura(width, height) {
  const page = usePanels(await browser.newPage({ viewport: { width, height } }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(baseUrl);
  await page.waitForFunction(() => window.__app);
  await page.setInputFiles('#file', [AURA]);
  await page.waitForSelector('#play:not([disabled])', { timeout: 60000 });
  await page.waitForFunction(() => window.__app.api.renderer.boundsLookup?.staffSystems.length > 0);
  return { page, errors };
}

const barNow = (page) => page.evaluate(() => window.__app.state.currentBar);
const nearBarStart = (page, i) => page.waitForFunction((n) => {
  const { api, state } = window.__app;
  return Math.abs(api.tickPosition - api.tickCache.getMasterBarStart(state.score.masterBars[n])) <= 5;
}, i);

test('帯：区間の名前で区切り、押すとその区間の頭へ移る', async () => {
  const { page, errors } = await openAura(820, 1180);
  const labels = await page.$$eval('.pseg', (bs) => bs.map((b) => b.textContent));
  assert.deepEqual(labels, ['イントロ(Intro)', 'Aメロ(Verse)', 'サビ(Chorus)']);
  await page.click('.pseg:nth-of-type(3)');
  await nearBarStart(page, 10);
  assert.equal(await barNow(page), 10);
  assert.match(await page.textContent('#position'), /小節 11 [/] 18/);
  // 再生側から返る位置が少し手前にずれても、前の区間に戻らない
  await page.waitForTimeout(300);
  assert.equal(await page.getAttribute('.pseg:nth-of-type(3)', 'class'), 'pseg now');
  assert.equal(await page.evaluate(() => document.querySelectorAll('.pseg.now').length), 1);
  assert.deepEqual(errors, []);
  await page.close();
});

test('帯：次の小節・前の小節（止めているときは1つ前）', async () => {
  const { page } = await openAura(820, 1180);
  await page.click('#next-bar');
  await nearBarStart(page, 1);
  await page.click('#next-bar');
  await nearBarStart(page, 2);
  await page.click('#prev-bar');
  await nearBarStart(page, 1);
  assert.equal(await barNow(page), 1);
  await page.close();
});

test('帯：「現在」と「次」にコード名が出て、根音に色が付く', async () => {
  const { page } = await openAura(820, 1180);
  assert.equal(await page.isVisible('#pnow'), true);
  // 頭で止めているときも、「現在」に最初のコード、「次」にその次
  const events = await page.evaluate(async () => (await import('/src/chords.js')).chordEvents(window.__app.state.score).map((e) => e.name));
  assert.ok(events.length >= 2);
  assert.equal(await page.textContent('#chord-now'), events[0]);
  assert.equal(await page.textContent('#chord-next'), events[1]);
  const color = await page.$eval('#chord-now span', (s) => s.style.color);
  assert.match(color, /^var[(]--pc-[0-9]+[)]$/);
  await page.close();
});

test('帯：くり返しのアイコンで欄が開き、入り切りがアイコンの色に出る。画面を追うは入り切りできて覚える', async () => {
  const { page } = await openAura(820, 1180);
  await page.click('#loop-btn');
  assert.equal(await page.isVisible('#pop-loop'), true);
  assert.equal(await page.isChecked('#loop'), false);
  await page.click('#loop');
  assert.equal(await page.isChecked('#loop'), true);
  assert.equal(await page.getAttribute('#loop-btn', 'aria-pressed'), 'true');
  await page.click('#loop');
  assert.equal(await page.getAttribute('#loop-btn', 'aria-pressed'), 'false');
  assert.equal(await page.getAttribute('#follow-btn', 'aria-pressed'), 'true');
  await page.click('#follow-btn');
  assert.equal(await page.getAttribute('#follow-btn', 'aria-pressed'), 'false');
  assert.equal(await page.evaluate(() => window.__app.api.settings.player.scrollMode), 0); // Off
  await page.reload();
  await page.waitForFunction(() => window.__app);
  assert.equal(await page.getAttribute('#follow-btn', 'aria-pressed'), 'false');
  await page.close();
});

for (const [width, height] of [[375, 629], [812, 375], [1180, 820]]) {
  test(`帯：幅 ${width}×${height} で、ボタンが1画面に収まり、横にはみ出さない`, async () => {
    const { page } = await openAura(width, height);
    const out = await page.evaluate(() => {
      const ids = ['prev-bar', 'play', 'next-bar', 'stop', 'loop-btn', 'follow-btn', 'metro-btn', 'speed-btn', 'volume-btn', 'key-btn', 'set-btn', 'position'];
      return ids.filter((id) => {
        const r = document.getElementById(id).getBoundingClientRect();
        return r.width === 0 || r.left < 0 || r.right > window.innerWidth + 0.5 || r.bottom > window.innerHeight + 0.5;
      });
    });
    assert.deepEqual(out, []);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth));
    await page.close();
  });
}
