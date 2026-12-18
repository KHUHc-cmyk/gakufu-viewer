// 画面のテスト（Playwright の Chromium）。npm run test:ui
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from './server.js';
import { usePanels } from './panels.js';
import { root, makeMxl, readText, incomingHash } from '../test/helpers.js';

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

// 見本だった2本（いまは、テストの材料）。はじめは楽譜が開かないので、ふつうのテストは、この2本をファイルで開いてから始める
const AURA = { name: 'aura_lea_jazz.musicxml', mimeType: 'application/xml', buffer: Buffer.from(readText('samples/aura_lea_jazz.musicxml')) };
const JINGLE = { name: 'jingle_bells_pop.musicxml', mimeType: 'application/xml', buffer: Buffer.from(readText('samples/jingle_bells_pop.musicxml')) };

function waitPlayable(page) {
  return page.waitForSelector('#play:not([disabled])', { timeout: 60000 });
}

/** Aura Lea（18小節）を A、Jingle Bells（16小節）を B に入れて、A が開いて並ぶまで待つ */
async function openDefaults(page) {
  await page.waitForFunction(() => window.__app);
  await page.setInputFiles('#file', [AURA, JINGLE]);
  await waitPlayable(page);
  await page.waitForFunction(() => {
    const lookup = window.__app.api.renderer.boundsLookup;
    return lookup && new Set(lookup.staffSystems.flatMap((s) => s.bars.map((b) => b.index))).size === 18;
  });
}

/**
 * ページを開く。hash があれば、受け取った楽譜が開くまで待つ。無ければ、材料の2本を開く。
 * empty を true にすると、何も開かずに「ファイルを選ぶ」の知らせが出た所で返す。
 */
async function openPage(width, height, colorScheme = 'light', hash = '', empty = false) {
  const page = usePanels(await browser.newPage({ viewport: { width, height }, colorScheme }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // 外へ出る通信が無いことを確かめる
  const outside = [];
  page.on('request', (r) => {
    const u = new URL(r.url());
    if (!['127.0.0.1', 'localhost'].includes(u.hostname) && !['blob:', 'data:'].includes(u.protocol)) outside.push(r.url());
  });
  await page.goto(baseUrl + hash);
  if (empty) {
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('ファイルを選ぶ'));
  } else if (hash) {
    await waitPlayable(page);
    await page.waitForFunction(() => window.__app.api.renderer.boundsLookup?.staffSystems.length > 0);
  } else {
    await openDefaults(page);
  }
  return { page, errors, outside };
}

function renderedBarCount(page) {
  return page.evaluate(() => {
    const lookup = window.__app.api.renderer.boundsLookup;
    return new Set(lookup.staffSystems.flatMap((s) => s.bars.map((b) => b.index))).size;
  });
}

function overflow(page) {
  return page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}

async function tapBar(page, index) {
  const p = await page.evaluate((i) => {
    const bar = window.__app.api.renderer.boundsLookup.staffSystems.flatMap((s) => s.bars).find((b) => b.index === i).realBounds;
    // 下の再生の帯（画面の下に固定）に隠れないよう、その小節を画面の真ん中あたりへ動かしてから押す
    const top = document.querySelector('.at-surface').getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, Math.max(0, top + bar.y + bar.h / 2 - window.innerHeight / 2));
    const r = document.querySelector('.at-surface').getBoundingClientRect();
    return { x: r.left + bar.x + bar.w / 2, y: r.top + bar.y + bar.h / 2 };
  }, index);
  await page.mouse.click(p.x, p.y);
}

for (const [width, height] of [[820, 1180], [1180, 820]]) {
  test(`幅 ${width}px：楽譜が開き、小節の数が合い、横にはみ出さない`, async () => {
    const { page, errors, outside } = await openPage(width, height);
    assert.equal(await page.evaluate(() => window.__app.state.score.masterBars.length), 18);
    assert.equal(await renderedBarCount(page), 18);
    assert.ok((await overflow(page)) <= 0, '横にはみ出さない');
    assert.match(await page.textContent('#status'), /18小節/);
    assert.deepEqual(errors, []);
    assert.deepEqual(outside, []);
    await page.close();
  });

  test(`幅 ${width}px：再生ボタンの状態が変わる`, async () => {
    const { page } = await openPage(width, height);
    assert.equal(await page.getAttribute('#play', 'data-state'), 'stopped');
    assert.equal(await page.textContent('#play'), '再生');
    await page.click('#play');
    await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
    assert.equal(await page.textContent('#play'), '一時停止');
    await page.click('#play');
    await page.waitForFunction(() => document.getElementById('play').dataset.state === 'stopped');
    assert.equal(await page.textContent('#play'), '再生');
    await page.close();
  });
}

test('暗い設定でも開け、横にはみ出さない', async () => {
  const { page, errors } = await openPage(820, 1180, 'dark');
  assert.equal(await renderedBarCount(page), 18);
  assert.ok((await overflow(page)) <= 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test('小節をタップすると、その小節の頭へ移る', async () => {
  const { page } = await openPage(820, 1180);
  await tapBar(page, 4);
  await page.waitForFunction(() => {
    const { api, state } = window.__app;
    // 再生側（ワーカー）から返る位置は、時間と tick の換算で 1〜2 tick ずれることがある
    return Math.abs(api.tickPosition - api.tickCache.getMasterBarStart(state.score.masterBars[4])) <= 5;
  });
  assert.match(await page.textContent('#position'), /小節 5 [/] 18/);
  await page.close();
});

test('テンポ・くり返し・メトロノーム・カウントイン', async () => {
  const { page } = await openPage(1180, 820);
  await page.fill('#tempo', '70');
  await page.dispatchEvent('#tempo', 'input');
  assert.equal(await page.textContent('#tempo-out'), '70%');
  assert.equal(await page.evaluate(() => window.__app.api.playbackSpeed), 0.7);

  await page.fill('#loop-from', '3');
  await page.fill('#loop-to', '6');
  await page.check('#loop');
  const range = await page.evaluate(() => {
    const { api, state } = window.__app;
    const mb = state.score.masterBars;
    return {
      looping: api.isLooping,
      start: api.playbackRange.startTick,
      end: api.playbackRange.endTick,
      expectedStart: api.tickCache.getMasterBarStart(mb[2]),
      expectedEnd: api.tickCache.getMasterBarStart(mb[5]) + mb[5].calculateDuration(),
    };
  });
  assert.equal(range.looping, true);
  assert.equal(range.start, range.expectedStart);
  assert.equal(range.end, range.expectedEnd);
  await page.uncheck('#loop');
  assert.equal(await page.evaluate(() => window.__app.api.isLooping), false);

  await page.check('#metronome');
  await page.check('#countin');
  assert.deepEqual(await page.evaluate(() => [window.__app.api.metronomeVolume, window.__app.api.countInVolume]), [1, 1]);
  await page.close();
});

test('テンポは 200% まで上げられ、数字を押すと 100% に戻る', async () => {
  const { page, errors } = await openPage(1180, 820);
  await page.fill('#tempo', '200');
  await page.dispatchEvent('#tempo', 'input');
  assert.equal(await page.textContent('#tempo-out'), '200%');
  assert.equal(await page.evaluate(() => window.__app.api.playbackSpeed), 2);
  // 2倍の速さで、実際に先へ進む
  await page.click('#play');
  await page.waitForFunction(() => window.__app.state.currentBar >= 2, null, { timeout: 15000 });
  await page.click('#stop');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'stopped');
  assert.match(await page.textContent('#position'), /小節 1 [/] 18/);
  await page.click('#tempo-out');
  assert.equal(await page.textContent('#tempo-out'), '100%');
  assert.equal(await page.inputValue('#tempo'), '100');
  assert.equal(await page.evaluate(() => window.__app.api.playbackSpeed), 1);
  assert.deepEqual(errors, []);
  await page.close();
});

test('「ここから」「ここまで」で、いまの小節がくり返しの範囲に入る', async () => {
  const { page, errors } = await openPage(820, 1180);
  await tapBar(page, 4);
  await page.click('#loop-from-here');
  // はじめの範囲は、曲の全部（1〜18）。5 から始めると、5〜18 になる
  assert.deepEqual([await page.inputValue('#loop-from'), await page.inputValue('#loop-to')], ['5', '18']);
  await tapBar(page, 7);
  await page.click('#loop-to-here');
  assert.deepEqual([await page.inputValue('#loop-from'), await page.inputValue('#loop-to')], ['5', '8']);
  await page.check('#loop');
  const range = await page.evaluate(() => {
    const { api, state } = window.__app;
    const mb = state.score.masterBars;
    return {
      start: api.playbackRange.startTick,
      end: api.playbackRange.endTick,
      expectedStart: api.tickCache.getMasterBarStart(mb[4]),
      expectedEnd: api.tickCache.getMasterBarStart(mb[7]) + mb[7].calculateDuration(),
    };
  });
  assert.equal(range.start, range.expectedStart);
  assert.equal(range.end, range.expectedEnd);
  // 範囲より前の小節で「ここまで」を押すと、始まりも同じ小節にそろう
  await page.uncheck('#loop');
  await tapBar(page, 1);
  await page.click('#loop-to-here');
  assert.deepEqual([await page.inputValue('#loop-from'), await page.inputValue('#loop-to')], ['2', '2']);
  // 範囲より後ろの小節で「ここから」を押すと、終わりも同じ小節にそろう
  await tapBar(page, 6);
  await page.click('#loop-from-here');
  assert.deepEqual([await page.inputValue('#loop-from'), await page.inputValue('#loop-to')], ['7', '7']);
  assert.deepEqual(errors, []);
  await page.close();
});

test('くり返し：はじめの範囲は曲の全部。印を付けるだけで通してくり返し、全部のときは色を付けない', async () => {
  const { page, errors } = await openPage(820, 1180);
  assert.deepEqual([await page.inputValue('#loop-from'), await page.inputValue('#loop-to')], ['1', '18']);
  await page.check('#loop');
  const whole = await page.evaluate(() => {
    const { api, state } = window.__app;
    const mb = state.score.masterBars;
    const last = mb[mb.length - 1];
    return {
      looping: api.isLooping,
      start: api.playbackRange.startTick,
      end: api.playbackRange.endTick,
      expectedEnd: api.tickCache.getMasterBarStart(last) + last.calculateDuration(),
    };
  });
  assert.equal(whole.looping, true);
  assert.equal(whole.start, 0);
  assert.equal(whole.end, whole.expectedEnd);
  const tinted = () => page.$$eval('.at-selection div', (ds) => ds.length);
  assert.equal(await tinted(), 0, '全部のときは色を付けない');
  // 範囲をせばめると色が付き、全部に戻すと消える
  await page.fill('#loop-to', '4');
  await page.dispatchEvent('#loop-to', 'change');
  await page.waitForFunction(() => document.querySelectorAll('.at-selection div').length > 0);
  await page.fill('#loop-to', '18');
  await page.dispatchEvent('#loop-to', 'change');
  await page.waitForFunction(() => document.querySelectorAll('.at-selection div').length === 0);
  // 小節の数が違う楽譜を開くと、範囲はその曲の全部になり、くり返しの印は残る
  await page.click('#stop');
  await page.selectOption('#scores', { label: 'jingle_bells_pop.musicxml' });
  await waitShown(page, 16);
  assert.deepEqual([await page.inputValue('#loop-from'), await page.inputValue('#loop-to')], ['1', '16']);
  assert.equal(await page.isChecked('#loop'), true);
  assert.equal(await page.evaluate(() => window.__app.api.isLooping), true);
  assert.equal(await tinted(), 0);
  assert.deepEqual(errors, []);
  await page.close();
});

test('楽譜の大きさを変えても、小節の数が合い、横にはみ出さない', async () => {
  const { page, errors } = await openPage(820, 1180);
  const height = () => page.evaluate(() => document.querySelector('.at-surface').getBoundingClientRect().height);
  const before = await height();
  for (const [value, bigger] of [['1.25', true], ['0.8', false]]) {
    await page.selectOption('#zoom', value);
    await page.waitForFunction(
      ([h, up]) => {
        const now = document.querySelector('.at-surface').getBoundingClientRect().height;
        return up ? now > h * 1.05 : now < h * 0.95;
      },
      [before, bigger],
    );
    assert.equal(await renderedBarCount(page), 18);
    assert.ok((await overflow(page)) <= 0, `大きさ ${value} で横にはみ出さない`);
  }
  // 大きさを変えた後も、小節のタップが合う
  await tapBar(page, 6);
  assert.match(await page.textContent('#position'), /小節 7 [/] 18/);
  assert.deepEqual(errors, []);
  await page.close();
});

test('上に貼り付く欄は無い。帯のアイコンで小さい欄が開き、同じアイコン・楽譜を押すと閉じる', async () => {
  const { page, errors } = await openPage(820, 1180);
  assert.equal(await page.evaluate(() => document.getElementById('toolbar')), null);
  // ページの頭は、スクロールで流れる
  await page.evaluate(() => window.scrollTo(0, 600));
  assert.ok(await page.evaluate(() => document.getElementById('head').getBoundingClientRect().bottom < 0));
  for (const [button, pop] of [['#loop-btn', '#pop-loop'], ['#metro-btn', '#pop-metro'], ['#speed-btn', '#pop-speed'], ['#volume-btn', '#pop-volume'], ['#key-btn', '#pop-key'], ['#set-btn', '#pop-set']]) {
    await page.click(button);
    assert.equal(await page.isVisible(pop), true, pop);
    assert.equal(await page.getAttribute(button, 'aria-expanded'), 'true');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.ppop:not([hidden])').length), 1, '開くのは1つだけ');
    // 欄は帯のすぐ上に収まる
    const box = await page.evaluate((id) => {
      const r = document.querySelector(id).getBoundingClientRect();
      return { top: r.top, bottom: r.bottom, right: r.right, dock: document.getElementById('dock').getBoundingClientRect().top };
    }, pop);
    assert.ok(box.top >= 0 && box.bottom <= box.dock + 0.5 && box.right <= 820, JSON.stringify(box));
  }
  await page.click('#set-btn');
  assert.equal(await page.isVisible('#pop-set'), false);
  // 再生を押しても開いたまま。楽譜を押すと閉じる
  await page.click('#speed-btn');
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  assert.equal(await page.isVisible('#pop-speed'), true);
  await page.click('#play');
  await tapBar(page, 2);
  assert.equal(await page.isVisible('#pop-speed'), false);
  assert.deepEqual(errors, []);
  await page.close();
});

test('速さ・音量・移調のアイコンは、ふつうと違うときだけ色と数字が付く', async () => {
  const { page } = await openPage(820, 1180);
  for (const id of ['#speed-btn', '#volume-btn', '#key-btn', '#metro-btn', '#loop-btn']) assert.equal(await page.getAttribute(id, 'aria-pressed'), 'false', id);
  await page.click('#tempo-down');
  await page.click('#tempo-down');
  assert.equal(await page.textContent('#tempo-out'), '90%');
  assert.equal(await page.textContent('#speed-badge'), '90');
  assert.equal(await page.getAttribute('#speed-btn', 'aria-pressed'), 'true');
  assert.equal(await page.evaluate(() => window.__app.api.playbackSpeed), 0.9);
  await page.click('#tempo-out');
  assert.equal(await page.textContent('#speed-badge'), '');
  await page.fill('#volume', '60');
  await page.dispatchEvent('#volume', 'input');
  assert.equal(await page.textContent('#volume-out'), '60%');
  assert.equal(await page.textContent('#volume-badge'), '60');
  assert.equal(await page.evaluate(() => window.__app.api.masterVolume), 0.6);
  await page.check('#countin');
  assert.equal(await page.getAttribute('#metro-btn', 'aria-pressed'), 'true');
  await page.fill('#loop-to', '6');
  await page.check('#loop');
  assert.equal(await page.textContent('#loop-badge'), '1–6');
  assert.equal(await page.getAttribute('#loop-btn', 'aria-pressed'), 'true');
  await page.close();
});

test('読めないファイルや再生の不具合は、ページの頭が見えなくても、帯の上に知らせが出る', async () => {
  const { page } = await openPage(820, 1180);
  await page.setInputFiles('#file', { name: 'こわれた.musicxml', mimeType: 'application/xml', buffer: Buffer.from('<score-partwise>') });
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('読めませんでした'));
  assert.equal(await page.isVisible('#toast'), true);
  await page.click('#toast');
  assert.equal(await page.isVisible('#toast'), false);
  await page.evaluate(() => window.scrollTo(0, 600));
  await page.evaluate(() => window.__app.api.error.trigger(new Error('試験')));
  assert.equal(await page.isVisible('#toast'), true);
  assert.match(await page.textContent('#toast'), /うまく動きませんでした/);
  assert.match(await page.textContent('#status'), /うまく動きませんでした/);
  await page.close();
});

test('テンポ・メトロノーム・カウントイン・大きさ・くり返しの印は、開き直しても残る', async () => {
  const { page, errors } = await openPage(820, 1180);
  await page.fill('#tempo', '150');
  await page.dispatchEvent('#tempo', 'input');
  await page.dispatchEvent('#tempo', 'change');
  await page.check('#metronome');
  await page.selectOption('#zoom', '1.25');
  await page.fill('#loop-to', '6');
  await page.check('#loop');
  await page.reload();
  await openDefaults(page);
  assert.equal(await page.inputValue('#tempo'), '150');
  assert.equal(await page.textContent('#tempo-out'), '150%');
  assert.equal(await page.isChecked('#metronome'), true);
  assert.equal(await page.isChecked('#countin'), false);
  assert.equal(await page.inputValue('#zoom'), '1.25');
  // くり返しは印だけ覚える。範囲は覚えず、曲の全部に戻る
  assert.equal(await page.isChecked('#loop'), true);
  assert.deepEqual([await page.inputValue('#loop-from'), await page.inputValue('#loop-to')], ['1', '18']);
  assert.equal(await page.evaluate(() => window.__app.api.isLooping), true);
  assert.deepEqual(
    await page.evaluate(() => {
      const { api } = window.__app;
      return [api.playbackSpeed, api.metronomeVolume, api.countInVolume, api.settings.display.scale];
    }),
    [1.5, 1, 0, 1.25],
  );
  assert.deepEqual(errors, []);
  await page.close();
});

// ---------------------------------------------------------------- ほかのツールから受け取る

const BACK = 'https://script.google.com/macros/s/TEST_ID/exec';

test('受け取り：URL で渡された楽譜が開き、A に入り、戻るボタンが出る', async () => {
  const jingle = readText('samples/jingle_bells_pop.musicxml');
  const hash = await incomingHash([{ name: '8ビート_丸サ進行_C.musicxml', text: jingle }], BACK);
  const { page, errors, outside } = await openPage(820, 1180, 'light', hash);
  await waitReadyFor(page, 16);
  assert.match(await page.textContent('#status'), /16小節/);
  assert.equal(await page.textContent('#scores option:checked'), '8ビート_丸サ進行_C.musicxml');
  assert.equal(await page.getAttribute('.slot-btn[data-slot="A"]', 'aria-pressed'), 'true');
  assert.equal(await page.inputValue('select[data-slot="A"]'), 'file:1');
  assert.equal(await page.isVisible('#back'), true);
  assert.equal(await page.getAttribute('#back', 'href'), BACK);
  assert.ok((await overflow(page)) <= 0, '戻るボタンが出ても横にはみ出さない');
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  await page.click('#stop');

  // 開いたままの画面に、次の楽譜が渡される（A は残り、B に入る）
  const aura = readText('samples/aura_lea_jazz.musicxml');
  const next = await incomingHash([{ name: 'バラード_丸サ進行_C.musicxml', text: aura }], BACK);
  await page.evaluate((h) => { location.hash = h; }, next);
  await waitReadyFor(page, 18);
  assert.equal(await page.textContent('#scores option:checked'), 'バラード_丸サ進行_C.musicxml');
  assert.equal(await page.inputValue('select[data-slot="A"]'), 'file:1');
  assert.equal(await page.inputValue('select[data-slot="B"]'), 'file:2');
  assert.equal(await page.getAttribute('.slot-btn[data-slot="B"]', 'aria-pressed'), 'true');

  // 戻り先は端末に覚える（次に # なしで開いても、戻るボタンが出る）
  await page.goto(baseUrl);
  await page.waitForFunction(() => document.getElementById('status').textContent.includes('ファイルを選ぶ'));
  assert.equal(await page.getAttribute('#back', 'href'), BACK);
  assert.equal(await page.isDisabled('#play'), true); // 受け取るものが無ければ、楽譜は開かない
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  await page.close();
});

test('受け取り：2本を一度に渡すと、A と B に入って聴き比べられる', async () => {
  const hash = await incomingHash([
    { name: 'い.musicxml', text: readText('samples/jingle_bells_pop.musicxml') },
    { name: 'ろ.musicxml', text: readText('samples/aura_lea_jazz.musicxml') },
  ]);
  const { page } = await openPage(1180, 820, 'light', hash);
  await waitReadyFor(page, 16);
  assert.equal(await page.inputValue('select[data-slot="A"]'), 'file:1');
  assert.equal(await page.inputValue('select[data-slot="B"]'), 'file:2');
  await page.click('.slot-btn[data-slot="B"]');
  await waitReadyFor(page, 18);
  await page.close();
});

test('受け取り：はじめは戻るボタンが無く、知らない戻り先は受け取らない', async () => {
  const hash = await incomingHash([], 'https://example.com/exec');
  const { page, errors } = await openPage(820, 1180, 'light', hash, true);
  assert.equal(await page.isVisible('#back'), false);
  assert.equal(await page.getAttribute('#back', 'href'), null);
  assert.equal(await page.isDisabled('#play'), true); // 楽譜が無ければ、何も開かない
  assert.deepEqual(errors, []);
  await page.close();
});

test('受け取り：壊れた中身のときは、知らせを出す（楽譜は開かない。開いていた楽譜はそのまま）', async () => {
  const { page } = await openPage(820, 1180, 'light', '#name=x&z=AAAA_-__', true);
  const status = await page.textContent('#status');
  assert.match(status, /受け取った楽譜を読めませんでした/);
  assert.match(status, /ファイルを選ぶ/);
  assert.equal(await page.isDisabled('#play'), true);
  // 開いたままの画面に壊れたものが渡されたときも、知らせる（いまの楽譜はそのまま）
  await openDefaults(page);
  await page.evaluate(() => { location.hash = '#z=AAAA_-__&n=2'; });
  await page.waitForFunction(() => document.getElementById('status').textContent.startsWith('受け取った楽譜を読めませんでした'));
  assert.equal(await page.evaluate(() => window.__app.state.score.masterBars.length), 18);
  await page.close();
});

test('ファイルを選ぶ：.musicxml と .mxl を一度に開ける', async () => {
  const { page, errors } = await openPage(820, 1180, 'light', '', true);
  const guitar = readText('test/fixtures/scale_guitar_tab_extras.musicxml');
  await page.setInputFiles('#file', [
    { name: '音階.musicxml', mimeType: 'application/xml', buffer: Buffer.from(guitar) },
    { name: '音階.mxl', mimeType: 'application/octet-stream', buffer: Buffer.from(makeMxl(guitar)) },
  ]);
  await page.waitForFunction(() => /4小節/.test(document.getElementById('status').textContent));
  await page.waitForSelector('#play:not([disabled])');
  // 描画はワーカーで後から終わるので、新しい楽譜の小節が並ぶまで待つ
  await page.waitForFunction(() => {
    const lookup = window.__app.api.renderer.boundsLookup;
    return lookup && new Set(lookup.staffSystems.flatMap((s) => s.bars.map((b) => b.index))).size === 4;
  });
  assert.equal(await renderedBarCount(page), 4);
  const options = await page.$$eval('#file-group option', (os) => os.map((o) => o.textContent));
  assert.deepEqual(options, ['音階.musicxml', '音階.mxl']);

  await page.selectOption('#scores', { label: '音階.mxl' });
  await page.waitForFunction(() => /4小節/.test(document.getElementById('status').textContent) && window.__app.state.playerReady);
  assert.equal(await page.evaluate(() => window.__app.state.score.tracks[0].staves.length), 1);
  assert.deepEqual(errors, []);
  await page.close();
});

test('読めないファイルを選ぶと、日本語で知らせる', async () => {
  const { page } = await openPage(820, 1180);
  await page.setInputFiles('#file', [{ name: 'メモ.txt', mimeType: 'text/plain', buffer: Buffer.from('これは楽譜ではありません') }]);
  await page.waitForFunction(() => /読めませんでした/.test(document.getElementById('status').textContent));
  await page.close();
});

// ---------------------------------------------------------------- 聴き比べ

function currentTick(page) {
  return page.evaluate(() => window.__app.api.tickPosition);
}

function barStart(page, index) {
  return page.evaluate((i) => window.__app.api.tickCache.getMasterBarStart(window.__app.state.score.masterBars[i]), index);
}

async function waitReadyFor(page, bars) {
  await page.waitForFunction((n) => {
    const { state } = window.__app;
    return state.playerReady && state.score && state.score.masterBars.length === n && state.pendingPosition === null;
  }, bars);
}

test('聴き比べ：はじめは楽譜が開かず、A・B・C とも空。開いた2本は A・B に入り、A が選ばれる', async () => {
  const { page, errors, outside } = await openPage(820, 1180, 'light', '', true);
  assert.equal(await page.isVisible('#scores'), false); // 楽譜が無い間は、選び欄を出さない
  assert.equal(await page.isDisabled('#play'), true);
  assert.equal(await page.evaluate(() => window.__app.state.score), null);
  for (const slot of ['A', 'B', 'C']) {
    // 選べるのは「（なし）」だけ（見本は無い）
    assert.deepEqual(await page.$$eval(`select[data-slot="${slot}"] option`, (os) => os.map((o) => o.textContent)), ['（なし）']);
  }
  assert.ok((await overflow(page)) <= 0);
  await page.click('.slot-btn[data-slot="A"]');
  assert.match(await page.textContent('#status'), /A に楽譜を選んでください/);

  await openDefaults(page);
  assert.equal(await page.isVisible('#scores'), true);
  assert.equal(await page.getAttribute('.slot-btn[data-slot="A"]', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('.slot-btn[data-slot="B"]', 'aria-pressed'), 'false');
  assert.equal(await page.inputValue('select[data-slot="A"]'), 'file:1');
  assert.equal(await page.inputValue('select[data-slot="B"]'), 'file:2');
  assert.equal(await page.inputValue('select[data-slot="C"]'), '');
  assert.deepEqual(errors, []);
  assert.deepEqual(outside, []);
  assert.ok((await overflow(page)) <= 0);
  await page.close();
});

test('聴き比べ：止まっているとき、B に切り替えても同じ小節の頭にいる', async () => {
  const { page } = await openPage(1180, 820);
  await tapBar(page, 4);
  await page.waitForFunction(() => /小節 5/.test(document.getElementById('position').textContent));
  await page.click('.slot-btn[data-slot="B"]');
  await waitReadyFor(page, 16);
  assert.match(await page.textContent('#status'), /Jingle/);
  assert.equal(await page.getAttribute('.slot-btn[data-slot="B"]', 'aria-pressed'), 'true');
  assert.equal(await page.getAttribute('.slot-btn[data-slot="A"]', 'aria-pressed'), 'false');
  const start = await barStart(page, 4);
  await page.waitForFunction((s) => Math.abs(window.__app.api.tickPosition - s) <= 5, start);
  assert.match(await page.textContent('#position'), /小節 5 [/] 16/);
  assert.equal(await page.inputValue('#scores'), 'file:2');
  await page.close();
});

test('聴き比べ：再生中に切り替えると、同じあたりの小節から再生が続く', async () => {
  const { page } = await openPage(1180, 820);
  await tapBar(page, 2);
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  await page.waitForTimeout(800);
  const before = await page.evaluate(() => {
    const { api, state } = window.__app;
    return api.tickCache.findBeat(new Set([0]), api.tickPosition).masterBar.masterBar.index;
  });
  await page.click('.slot-btn[data-slot="B"]');
  await waitReadyFor(page, 16);
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  const after = await page.evaluate(() => {
    const { api } = window.__app;
    return api.tickCache.findBeat(new Set([0]), api.tickPosition).masterBar.masterBar.index;
  });
  assert.ok(after >= before && after <= before + 1, `切り替え前 ${before + 1} 小節・後 ${after + 1} 小節`);
  await page.click('#play');
  await page.close();
});

test('聴き比べ：くり返しの範囲は、切り替えても残る', async () => {
  const { page } = await openPage(1180, 820);
  await page.fill('#loop-from', '3');
  await page.fill('#loop-to', '6');
  await page.check('#loop');
  await page.click('.slot-btn[data-slot="B"]');
  await waitReadyFor(page, 16);
  assert.equal(await page.inputValue('#loop-from'), '3');
  assert.equal(await page.inputValue('#loop-to'), '6');
  const ok = await page.evaluate(() => {
    const { api, state } = window.__app;
    return api.isLooping && api.playbackRange.startTick === api.tickCache.getMasterBarStart(state.score.masterBars[2]);
  });
  assert.equal(ok, true);
  await page.click('.slot-btn[data-slot="A"]');
  await waitReadyFor(page, 18);
  assert.match(await page.textContent('#status'), /Aura/);
  await page.close();
});

test('聴き比べ：選んだファイルは、空いている A→B→C に入る', async () => {
  const { page } = await openPage(820, 1180, 'light', '', true);
  const guitar = readText('test/fixtures/scale_guitar_tab_extras.musicxml');
  await page.setInputFiles('#file', [
    { name: '一つ目.musicxml', mimeType: 'application/xml', buffer: Buffer.from(guitar) },
    { name: '二つ目.mxl', mimeType: 'application/octet-stream', buffer: Buffer.from(makeMxl(guitar)) },
  ]);
  await waitReadyFor(page, 4);
  const labels = await page.$$eval('.slot select', (ss) => ss.map((s) => s.selectedOptions[0].textContent));
  assert.deepEqual(labels, ['一つ目.musicxml', '二つ目.mxl', '（なし）']);
  assert.equal(await page.getAttribute('.slot-btn[data-slot="A"]', 'aria-pressed'), 'true');
  await page.click('.slot-btn[data-slot="C"]');
  assert.match(await page.textContent('#status'), /C に楽譜を選んでください/);
  // 3本目は、空いている C に入って開く
  await page.setInputFiles('#file', [JINGLE]);
  await waitShown(page, 16);
  assert.equal(await page.inputValue('select[data-slot="C"]'), 'file:3');
  assert.equal(await page.getAttribute('.slot-btn[data-slot="C"]', 'aria-pressed'), 'true');
  // 4本目は、入る所が無い（開くが、A・B・C は変わらない）
  await page.setInputFiles('#file', [AURA]);
  await waitShown(page, 18);
  assert.deepEqual(await page.$$eval('.slot select', (ss) => ss.map((s) => s.value)), ['file:1', 'file:2', 'file:3']);
  assert.deepEqual(await page.$$eval('.slot-btn', (bs) => bs.map((b) => b.getAttribute('aria-pressed'))), ['false', 'false', 'false']);
  await page.close();
});

// ---------------------------------------------------------------- 長い楽譜・すばやい操作

// 材料の楽譜の小節をくり返して、長い楽譜を作る（実物でいちばん長いのは 131小節）
function makeLong(xml, bars) {
  const open = '<measure ';
  const close = '</measure>';
  const first = xml.indexOf(open);
  const last = xml.lastIndexOf(close) + close.length;
  const measures = xml.slice(first, last).split(close).filter((m) => m.includes(open)).map((m) => m.slice(m.indexOf(open)) + close);
  const out = [];
  for (let i = 0; i < bars; i++) {
    const m = measures[i % measures.length];
    const a = m.indexOf('number="') + 8;
    out.push(m.slice(0, a) + (i + 1) + m.slice(m.indexOf('"', a)));
  }
  return xml.slice(0, first) + out.join('') + xml.slice(last);
}

test('131小節の長い楽譜：開けて、全部の小節が並び、横にはみ出さず、再生できる', async () => {
  const { page, errors } = await openPage(820, 1180);
  const long = makeLong(readText('samples/aura_lea_jazz.musicxml'), 131);
  await page.setInputFiles('#file', [{ name: '長い曲.musicxml', mimeType: 'application/xml', buffer: Buffer.from(long) }]);
  await waitReadyFor(page, 131);
  await page.waitForFunction(() => window.__app.api.renderer.boundsLookup?.staffSystems.flatMap((s) => s.bars).length >= 131);
  assert.equal(await renderedBarCount(page), 131);
  assert.ok((await overflow(page)) <= 0, '横にはみ出さない');
  assert.match(await page.textContent('#status'), /131小節/);
  // 最後の小節までスクロールしてタップし、そこから鳴らせる
  await page.evaluate(() => {
    const bar = window.__app.api.renderer.boundsLookup.staffSystems.flatMap((s) => s.bars).find((b) => b.index === 130).realBounds;
    const top = document.querySelector('.at-surface').getBoundingClientRect().top + window.scrollY;
    window.scrollTo(0, top + bar.y + bar.h / 2 - window.innerHeight / 2);
  });
  await tapBar(page, 130);
  await page.waitForFunction(() => /小節 131 /.test(document.getElementById('position').textContent));
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  await page.click('#play');
  assert.deepEqual(errors, []);
  await page.close();
});

test('再生の直後に止めても、エラーにならず、音の出口が残らない', async () => {
  const page = usePanels(await browser.newPage({ viewport: { width: 820, height: 1180 } }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // つながったままの音の出口（AudioWorkletNode）を数える
  await page.addInitScript(() => {
    window.__outputs = [];
    const Original = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Original {
      constructor(...args) {
        super(...args);
        const record = { connected: false };
        window.__outputs.push(record);
        const connect = this.connect.bind(this);
        const disconnect = this.disconnect.bind(this);
        this.connect = (...a) => { record.connected = true; return connect(...a); };
        this.disconnect = (...a) => { record.connected = false; return disconnect(...a); };
      }
    };
  });
  await page.goto(baseUrl);
  await openDefaults(page);
  const connected = () => page.evaluate(() => window.__outputs.filter((o) => o.connected).length);
  const doubleTap = () => page.evaluate(() => { const b = document.getElementById('play'); b.click(); b.click(); });

  // 最初の再生（音の出口の部品を読み込む間）と、2回目以降の両方で試す
  for (let i = 0; i < 2; i++) {
    await doubleTap();
    await page.waitForFunction(() => window.__outputs.length > 0 && window.__outputs.every((o) => !o.connected));
    await page.waitForTimeout(300);
    assert.equal(await page.getAttribute('#play', 'data-state'), 'stopped');
    assert.equal(await connected(), 0);
    // その後も、ふつうに再生して止められる
    await page.click('#play');
    await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing' && window.__app.api.tickPosition > 0);
    assert.equal(await connected(), 1);
    await page.click('#play');
    await page.waitForFunction(() => document.getElementById('play').dataset.state === 'stopped');
    await page.waitForFunction(() => window.__outputs.every((o) => !o.connected));
  }
  // 再生の直後に「停止」を押しても同じ
  await page.evaluate(() => { document.getElementById('play').click(); document.getElementById('stop').click(); });
  await page.waitForTimeout(1500);
  assert.equal(await connected(), 0);
  assert.equal(await page.getAttribute('#play', 'data-state'), 'stopped');
  assert.deepEqual(errors, []);
  await page.close();
});

// ---------------------------------------------------------------- 鳴らすパート

async function openTwoParts(page) {
  const xml = readText('test/fixtures/scale_two_parts.musicxml');
  await page.setInputFiles('#file', [{ name: '2パート.musicxml', mimeType: 'application/xml', buffer: Buffer.from(xml) }]);
  await waitShown(page, 1);
}

// 描画はワーカーで後から終わる。終わる前に小節の少ない楽譜へ替えると、前の楽譜の描画の結果が遅れて届き、
// alphaTab の中で例外になる（画面は次の描画で直る）。替える前に、いまの楽譜が並び終わるのを待つ
async function waitShown(page, bars) {
  await waitReadyFor(page, bars);
  await page.waitForFunction((n) => {
    const lookup = window.__app.api.renderer.boundsLookup;
    return lookup && new Set(lookup.staffSystems.flatMap((s) => s.bars.map((b) => b.index))).size === n;
  }, bars);
}

function partStates(page) {
  return page.$$eval('.part-btn', (bs) => bs.map((b) => `${b.textContent}:${b.getAttribute('aria-pressed')}`));
}

test('鳴らすパート：1パートの楽譜では出ず、2パートの楽譜ではパートごとのボタンが出る', async () => {
  const { page, errors } = await openPage(820, 1180);
  assert.equal(await page.isVisible('#parts'), false);
  await openTwoParts(page);
  assert.equal(await page.isVisible('#parts'), true);
  assert.deepEqual(await partStates(page), ['Flute:true', 'Guitar:true']);
  assert.ok((await overflow(page)) <= 0, '行が増えても横にはみ出さない');

  await page.click('.part-btn:has-text("Guitar")');
  assert.deepEqual(await partStates(page), ['Flute:true', 'Guitar:false']);

  // 1パートの楽譜に替えると行が消え、戻ると、鳴らさないパートはそのまま
  await page.selectOption('#scores', { index: 0 });
  await waitShown(page, 18);
  assert.equal(await page.isVisible('#parts'), false);
  await page.selectOption('#scores', { label: '2パート.musicxml' });
  await waitShown(page, 1);
  assert.deepEqual(await partStates(page), ['Flute:true', 'Guitar:false']);

  await page.click('#parts-all');
  assert.deepEqual(await partStates(page), ['Flute:true', 'Guitar:true']);
  assert.deepEqual(errors, []);
  await page.close();
});

test('鳴らすパート：ボタンで消したパートの音だけが出なくなる', async () => {
  const page = usePanels(await browser.newPage({ viewport: { width: 820, height: 1180 } }));
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // 音の出口に測る部品（AnalyserNode）をつないで、出ている音を確かめる
  await page.addInitScript(() => {
    const Original = window.AudioWorkletNode;
    window.AudioWorkletNode = class extends Original {
      constructor(...args) {
        super(...args);
        const analyser = this.context.createAnalyser();
        analyser.fftSize = 8192;
        analyser.smoothingTimeConstant = 0;
        window.__analyser = analyser;
        const connect = this.connect.bind(this);
        this.connect = (...a) => { connect(analyser); return connect(...a); };
      }
    };
  });
  await page.goto(baseUrl);
  await openDefaults(page);
  await openTwoParts(page);
  await page.check('#loop');
  await page.fill('#loop-to', '1');
  await page.dispatchEvent('#loop-to', 'change');
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing' && window.__analyser);

  // 2.5秒（1小節より長く）測る。peak＝音の大きさ、low＝ギターの音域（240〜370Hz）の強さ。
  // フルートは1オクターブ上（523Hz〜）なので、フルートだけのときは low が下がる
  const measure = () => page.evaluate(async () => {
    const a = window.__analyser;
    const wave = new Float32Array(a.fftSize);
    const freq = new Float32Array(a.frequencyBinCount);
    const hz = a.context.sampleRate / a.fftSize;
    let peak = 0;
    let low = -200;
    await new Promise((r) => setTimeout(r, 1000)); // 先に作ってある音（約0.5秒ぶん）が鳴り終わるのを待つ
    const end = performance.now() + 2500;
    while (performance.now() < end) {
      a.getFloatTimeDomainData(wave);
      a.getFloatFrequencyData(freq);
      for (const v of wave) peak = Math.max(peak, Math.abs(v));
      low = Math.max(low, ...freq.slice(Math.floor(240 / hz), Math.ceil(370 / hz)));
      await new Promise((r) => setTimeout(r, 40));
    }
    return { peak, low };
  });

  const both = await measure();
  assert.ok(both.peak > 0.01, `2つとも鳴る（${JSON.stringify(both)}）`);

  await page.click('.part-btn:has-text("Flute")');
  const guitarOnly = await measure();
  assert.ok(guitarOnly.peak > 0.01, `ギターは鳴る（${JSON.stringify(guitarOnly)}）`);
  assert.ok(guitarOnly.low > both.low - 10, `ギターの音域は残る（${JSON.stringify({ both, guitarOnly })}）`);

  await page.click('.part-btn:has-text("Guitar")');
  const none = await measure();
  assert.ok(none.peak < 0.001, `2つとも消すと無音（${JSON.stringify(none)}）`);

  await page.click('.part-btn:has-text("Flute")');
  const fluteOnly = await measure();
  assert.ok(fluteOnly.peak > 0.01, `フルートは鳴る（${JSON.stringify(fluteOnly)}）`);
  assert.ok(fluteOnly.low < both.low - 20, `ギターの音域が消える（${JSON.stringify({ both, fluteOnly })}）`);

  // 楽譜を開き直しても（MIDI を作り直しても）、消したパートは鳴らないまま
  await page.click('#stop');
  await page.selectOption('#scores', { index: 0 });
  await waitShown(page, 18);
  await page.selectOption('#scores', { label: '2パート.musicxml' });
  await waitShown(page, 1);
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  const again = await measure();
  assert.ok(again.peak > 0.01, `開き直してもフルートは鳴る（${JSON.stringify(again)}）`);
  assert.ok(again.low < both.low - 20, `開き直してもギターは鳴らない（${JSON.stringify({ both, again })}）`);

  // 1パートの楽譜は、同じチャンネルを消していても鳴る
  await page.click('#stop');
  await page.click('.part-btn:has-text("Flute")');
  await page.selectOption('#scores', { index: 0 });
  await waitShown(page, 18);
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  const sample = await measure();
  assert.ok(sample.peak > 0.01, `1パートの楽譜は鳴る（${JSON.stringify(sample)}）`);

  assert.deepEqual(errors, []);
  await page.close();
});

// ---------------------------------------------------------------- オフライン

test('オフライン：一度開けば、電波が無くても、ページが開き、ファイルを開いて再生できる', async () => {
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 } });
  const page = usePanels(await context.newPage());
  await page.goto(baseUrl);
  await openDefaults(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null || document.getElementById('offline').textContent !== '');
  await page.waitForFunction(() => document.getElementById('offline').textContent.includes('保存済み'));

  await context.setOffline(true);
  await page.reload();
  await openDefaults(page);
  assert.match(await page.textContent('#status'), /18小節/);
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  await page.click('#play');
  await page.click('.slot-btn[data-slot="B"]');
  await waitReadyFor(page, 16);
  // ?out=sp 付きでも開ける
  await page.goto(`${baseUrl}?out=sp`);
  await openDefaults(page);
  await context.close();
});

test('新しい版：保存済みでも、電波があれば、開き直した1回目から新しいページが出る', async () => {
  const overrides = new Map();
  const { server: second, url } = await startServer(root, 0, overrides);
  const context = await browser.newContext({ viewport: { width: 820, height: 1180 } });
  const page = usePanels(await context.newPage());
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  // 途中で落ちても、サーバーと画面を閉じる（閉じないと、テストが終わらない）
  try {
    await page.goto(url);
    await openDefaults(page);
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null && document.getElementById('offline').textContent.includes('保存済み'));
    assert.equal(await page.title(), '楽譜ビューア(MXML)');

    // 新しい版を出した（ページと src/ のファイルが変わった）
    overrides.set('/index.html', readText('index.html').replace('<title>楽譜ビューア(MXML)</title>', '<title>楽譜ビューア（新しい版）</title>'));
    overrides.set('/src/style.css', `${readText('src/style.css')} #hint { letter-spacing: 3px; }`);
    await page.reload();
    await openDefaults(page);
    assert.equal(await page.title(), '楽譜ビューア（新しい版）');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('hint')).letterSpacing), '3px');

    // そのあと電波が無くなっても、いま出した新しい版が開いて、再生できる
    await context.setOffline(true);
    await page.reload();
    await openDefaults(page);
    assert.equal(await page.title(), '楽譜ビューア（新しい版）');
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('hint')).letterSpacing), '3px');
    await page.click('#play');
    await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
    second.close();
  }
});
