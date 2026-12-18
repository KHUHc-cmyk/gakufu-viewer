// 移調の画面のテスト（Playwright の Chromium）。npm run test:ui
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

const xml = (name, text) => ({ name, mimeType: 'application/xml', buffer: Buffer.from(text) });
const AURA = xml('aura_lea_jazz.musicxml', readText('samples/aura_lea_jazz.musicxml')); // 18小節・♯3つ
const JINGLE = xml('jingle_bells_pop.musicxml', readText('samples/jingle_bells_pop.musicxml')); // ♯4つ
const PIANO = xml('piano.musicxml', readText('test/fixtures/scale_piano_two_staves.musicxml')); // TAB なし
const BROKEN = xml('こわれた.musicxml', '<score-partwise><part>');

async function withPage(run, size = { width: 820, height: 1180 }) {
  const context = await browser.newContext({ viewport: size });
  try {
    const page = usePanels(await context.newPage());
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('「ファイルを選ぶ」で'));
    await run(page);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

/** 移調 n・調号 key の楽譜が開き終わり、鳴らせるようになるまで待つ */
const waitKey = (page, n, key) => page.waitForFunction(([label, k]) => {
  const { state } = window.__app;
  return state.playerReady && document.getElementById('transpose-out').textContent === label
    && state.score?.tracks[0].staves[0].bars[0].keySignature === k;
}, [n > 0 ? `+${n}` : String(n), key], { timeout: 60000 });

const capo = (page) => page.textContent('#capo');
const firstPitch = (page) => page.evaluate(() => window.__app.state.score.tracks[0].staves[0].bars.flatMap((b) => b.voices.flatMap((v) => v.beats.flatMap((x) => x.notes)))[0].realValue);

test('移調：楽譜を開く前は押せない。上げるとカポ、下げると弦の案内が出て、0 で戻る', () => withPage(async (page) => {
  for (const id of ['down', 'out', 'up']) assert.equal(await page.isDisabled(`#transpose-${id}`), true);
  await page.setInputFiles('#file', [AURA]);
  await waitKey(page, 0, 3);
  const base = await firstPitch(page);
  assert.equal(await capo(page), '');
  await page.click('#transpose-up');
  await page.click('#transpose-up'); // 続けて押しても、2つ分動く
  await waitKey(page, 2, 5);
  assert.equal(await capo(page), 'カポ2');
  assert.equal(await firstPitch(page), base + 2);
  await page.click('#transpose-out');
  await waitKey(page, 0, 3);
  assert.equal(await capo(page), '');
  for (let i = 0; i < 2; i++) await page.click('#transpose-down');
  await waitKey(page, -2, 1);
  assert.equal(await capo(page), '全部の弦を半音2つ下げる');
  assert.equal(await firstPitch(page), base - 2);
}));

test('移調：6つで止まる。欄を閉じても、アイコンに数が出る', () => withPage(async (page) => {
  await page.setInputFiles('#file', [AURA]);
  await waitKey(page, 0, 3);
  for (let i = 0; i < 6; i++) await page.click('#transpose-up');
  await waitKey(page, 6, -3);
  assert.equal(await page.isDisabled('#transpose-up'), true);
  assert.equal(await capo(page), 'カポ6');
  await page.click('#key-btn');
  assert.equal(await page.isVisible('#transpose-up'), false);
  assert.equal(await page.textContent('#key-badge'), '+6');
  assert.equal(await page.getAttribute('#key-btn', 'aria-pressed'), 'true');
}));

test('移調：同じ小節の位置と、くり返しの範囲が残る。再生中なら続ける', () => withPage(async (page) => {
  await page.setInputFiles('#file', [AURA]);
  await waitKey(page, 0, 3);
  await page.fill('#loop-from', '5');
  await page.fill('#loop-to', '9');
  await page.check('#loop');
  await page.click('#play');
  await page.waitForFunction(() => window.__app.state.currentBar >= 4 && document.getElementById('play').dataset.state === 'playing' && window.__app.api.tickPosition > 0);
  await page.click('#transpose-up');
  await page.click('#transpose-up');
  await waitKey(page, 2, 5);
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  const s = await page.evaluate(() => ({ bar: window.__app.state.currentBar, from: document.getElementById('loop-from').value, to: document.getElementById('loop-to').value, range: !!window.__app.api.playbackRange }));
  assert.ok(s.bar >= 4 && s.bar <= 8, `小節 ${s.bar}`);
  assert.deepEqual([s.from, s.to, s.range], ['5', '9', true]);
  await page.click('#stop');
}));

test('移調：楽譜ごとに覚え、聴き比べで行き来しても、開き直しても残る', () => withPage(async (page) => {
  await page.setInputFiles('#file', [AURA, JINGLE]);
  await waitKey(page, 0, 3);
  await page.waitForFunction(() => [...window.__app.state.files.values()].every((f) => f.shelfId != null));
  await page.click('#transpose-up');
  await waitKey(page, 1, -2);
  await page.click('.slot-btn[data-slot="B"]');
  await waitKey(page, 0, 4);
  assert.equal(await capo(page), '');
  await page.click('.slot-btn[data-slot="A"]');
  await waitKey(page, 1, -2);
  assert.equal(await capo(page), 'カポ1');
  await page.reload();
  await waitKey(page, 1, -2);
  assert.match(await page.evaluate(() => window.__app.state.title), /^Aura.Lea/u);
  assert.equal(await capo(page), 'カポ1');
}));

test('移調：TAB の無い楽譜では、カポの案内を出さない。読めない楽譜では押せない', () => withPage(async (page) => {
  await page.setInputFiles('#file', [PIANO]);
  await page.waitForFunction(() => window.__app.state.playerReady);
  const base = await firstPitch(page);
  await page.click('#transpose-up');
  await page.waitForFunction((v) => window.__app.state.playerReady && window.__app.state.score?.tracks[0].staves[0].bars.flatMap((b) => b.voices.flatMap((x) => x.beats.flatMap((y) => y.notes)))[0].realValue === v, base + 1);
  assert.equal(await capo(page), '');
  await page.setInputFiles('#file', [BROKEN]);
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('読めませんでした'));
  assert.equal(await page.isDisabled('#transpose-up'), true);
}));

test('移調：iPhone の幅でも、横にはみ出さない', () => withPage(async (page) => {
  await page.setInputFiles('#file', [AURA]);
  await waitKey(page, 0, 3);
  await page.click('#transpose-down');
  await waitKey(page, -1, -4);
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
  // 欄は開くときに少し動く（0.16 秒）。動き終わってから測る
  await page.waitForFunction(() => document.getAnimations().length === 0);
  const box = await page.locator('#transpose-up').boundingBox();
  assert.ok(box.x + box.width <= 375 && box.height >= 44 && box.width >= 44, JSON.stringify(box));
}, { width: 375, height: 700 }));
