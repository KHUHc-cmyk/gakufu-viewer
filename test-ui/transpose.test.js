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

/**
 * 移調 n・調号 key の楽譜が開き終わり、鳴らせて、画面に並び終わるまで待つ。
 * 並び終わる前に小節の少ない楽譜へ替えると、前の楽譜の描画の結果が遅れて届き、alphaTab の中で例外になる（docs/覚え書き.md。画面は次の描画で直る）
 */
const waitKey = (page, n, key) => page.waitForFunction(([label, k]) => {
  const { api, state } = window.__app;
  const last = state.score?.tracks[0].staves[0].bars.at(-1).voices[0].beats.at(-1);
  return state.playerReady && !!last && !!api.renderer.boundsLookup?.findBeat(last) && document.getElementById('transpose-out').textContent === label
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
  // 鳴らし直した直後は、alphaTab が「曲の頭の拍」の知らせを遅れて届け、小節が一瞬だけ 0 になる（すぐ範囲の中に戻る。重い PC では数十ミリ秒）。
  // 見る瞬間によって落ちるので、範囲の中で鳴っているところを待つ。範囲が消えて曲の頭から鳴ったときは、5小節目まで 10 秒ほどかかるので、5秒で落ちる
  await page.waitForFunction(() => {
    const { currentBar } = window.__app.state;
    return document.getElementById('play').dataset.state === 'playing' && currentBar >= 4 && currentBar <= 8 && window.__app.api.tickPosition > 0;
  }, null, { timeout: 5000 });
  const s = await page.evaluate(() => ({ from: document.getElementById('loop-from').value, to: document.getElementById('loop-to').value, range: !!window.__app.api.playbackRange }));
  assert.deepEqual([s.from, s.to, s.range], ['5', '9', true]);
  await page.click('#stop');
}));

/** くり返し 5〜9 を鳴らして 7小節目まで進め、そのときの位置（tick）を返す */
async function playBar7InLoop(page) {
  await page.fill('#loop-from', '5');
  await page.fill('#loop-to', '9');
  await page.check('#loop');
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing' && window.__app.api.tickPosition > 0);
  await page.evaluate(() => { const { api, state } = window.__app; api.tickPosition = api.tickCache.getMasterBarStart(state.score.masterBars[6]); });
  await page.waitForFunction(() => window.__app.state.currentBar === 6);
  return page.evaluate(() => window.__app.api.tickPosition);
}

/**
 * 前の位置より先へ、鳴り進んでいるのを待つ。範囲の頭（5小節目）へ戻ったときは、ここまで 6 秒ほどかかるので、4秒で落ちる。
 * 位置の数字だけなら、戻す直前に一瞬だけ合うことがあるので、半拍ぶん先まで進むのを見る
 */
const goesOnFrom = (page, tick) => page.waitForFunction(
  (t) => document.getElementById('play').dataset.state === 'playing' && window.__app.api.tickPosition > t + 480, tick, { timeout: 4000 });

test('移調：くり返し中でも、範囲の頭へ戻らず、鳴っていた小節から続く。続けて押しても同じ', () => withPage(async (page) => {
  await page.setInputFiles('#file', [AURA]);
  await waitKey(page, 0, 3);
  const tick = await playBar7InLoop(page);
  await page.click('#transpose-up');
  await waitKey(page, 1, -2);
  await goesOnFrom(page, tick);
  // 1回目を読み終わる前に、2回目を押す
  const next = await page.evaluate(() => {
    const { api } = window.__app;
    const now = api.tickPosition;
    document.getElementById('transpose-up').click();
    setTimeout(() => document.getElementById('transpose-up').click(), 0);
    return now;
  });
  await waitKey(page, 3, 0);
  await goesOnFrom(page, next);
  await page.click('#stop');
}));

test('聴き比べ：くり返し中に A／B を切り替えても、範囲の頭へ戻らず、同じ小節から続く', () => withPage(async (page) => {
  await page.setInputFiles('#file', [AURA, JINGLE]); // どちらも 4/4 なので、同じ小節の同じ所は、位置の数字も同じ
  await waitKey(page, 0, 3);
  const tick = await playBar7InLoop(page);
  await page.click('.slot-btn[data-slot="B"]');
  await waitKey(page, 0, 4);
  await goesOnFrom(page, tick);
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
