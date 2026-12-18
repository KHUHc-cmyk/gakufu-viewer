// 楽譜(MXML) の本棚の画面のテスト（Playwright の Chromium）。npm run test:ui
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from './server.js';
import { usePanels } from './panels.js';
import { root, readText, incomingHash } from '../test/helpers.js';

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
const AURA = xml('aura_lea_jazz.musicxml', readText('samples/aura_lea_jazz.musicxml')); // 18小節
const JINGLE = xml('jingle_bells_pop.musicxml', readText('samples/jingle_bells_pop.musicxml')); // 16小節
const GUITAR = readText('test/fixtures/scale_guitar_tab_extras.musicxml'); // 4小節
const SCALE = xml('おんかい.musicxml', GUITAR);
const BROKEN = xml('こわれた.musicxml', '<score-partwise><part>');

async function withPage(size, run) {
  const context = await browser.newContext({ viewport: size });
  try {
    const page = usePanels(await context.newPage());
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const outside = [];
    page.on('request', (r) => {
      const u = new URL(r.url());
      if (u.hostname !== '127.0.0.1' && !['blob:', 'data:'].includes(u.protocol)) outside.push(r.url());
    });
    await page.goto(baseUrl);
    await waitEmpty(page);
    await run(page, context);
    assert.deepEqual(errors, []);
    assert.deepEqual(outside, []);
  } finally {
    await context.close();
  }
}

const waitEmpty = (page) => page.waitForFunction(() => document.getElementById('status').textContent.includes('「ファイルを選ぶ」で'));

/** bars 小節の楽譜が開き、並び終わって、鳴らせるまで待つ */
async function waitShown(page, bars) {
  await page.waitForFunction((n) => {
    const { api, state } = window.__app;
    const lookup = api.renderer.boundsLookup;
    return state.score?.masterBars.length === n && state.playerReady && lookup
      && new Set(lookup.staffSystems.flatMap((s) => s.bars.map((b) => b.index))).size === n;
  }, bars, { timeout: 60000 });
}

/** 選んだファイルが、全部 本棚に入るまで待つ */
const waitKept = (page, count) => page.waitForFunction((n) => [...window.__app.state.files.values()].filter((f) => f.shelfId != null).length === n, count);

const names = (page) => page.$$eval('#shelf-list .shelf-item .name', (ns) => ns.map((n) => n.textContent));
const slots = (page) => page.$$eval('.slot select', (ss) => ss.map((s) => s.selectedOptions[0].textContent));

async function openShelf(page, count) {
  await page.click('#shelf-open');
  await page.waitForFunction((n) => document.querySelectorAll('#shelf-list .shelf-item').length === n, count);
}

const TABLET = { width: 820, height: 1180 };

test('楽譜の本棚：空のときは、そう出て、探す欄は出さない', () => withPage(TABLET, async (page) => {
  await page.click('#shelf-open');
  await page.waitForSelector('#shelf-list .hint');
  assert.match(await page.textContent('#shelf-list'), /まだありません/);
  assert.ok(await page.isHidden('#shelf-tools'));
  assert.ok(await page.isHidden('#shelf-add'));
  await page.click('#shelf-close');
  assert.ok(await page.isHidden('#shelf'));
}));

test('楽譜の本棚：開いた楽譜が残り、読み直すと最後に開いた楽譜から始まる。本棚からも開ける', () => withPage(TABLET, async (page) => {
  await page.setInputFiles('#file', [AURA, JINGLE]);
  await waitShown(page, 18);
  await waitKept(page, 2);

  await page.reload();
  await waitShown(page, 18);
  assert.deepEqual(await slots(page), [AURA.name, '（なし）', '（なし）']);
  await page.click('#play');
  await page.waitForFunction(() => document.getElementById('play').dataset.state === 'playing');
  await page.click('#stop');

  await openShelf(page, 2);
  assert.deepEqual(await names(page), ['aura_lea_jazz', 'jingle_bells_pop']);
  assert.equal(await page.getAttribute('#shelf-list li:first-child .shelf-item', 'aria-current'), 'true');
  assert.match(await page.textContent('#shelf-list li:first-child .sub'), /18小節/);
  // 本棚から開くと、空いている B に入って、聴き比べられる
  await page.click('#shelf-list li:nth-child(2) .shelf-item');
  assert.ok(await page.isHidden('#shelf'));
  await waitShown(page, 16);
  assert.deepEqual(await slots(page), [AURA.name, JINGLE.name, '（なし）']);
  // 同じものをもう一度開いても、増えない
  await openShelf(page, 2);
  const before = await page.evaluate(() => window.__app.state.loadToken);
  await page.click('#shelf-list li:nth-child(1) .shelf-item');
  await page.waitForFunction((n) => window.__app.state.loadToken > n, before);
  await waitShown(page, 16); // いま開いている楽譜を開き直しても、鳴らせる
  assert.equal(await page.locator('#file-group option').count(), 2);
  assert.equal(await page.isDisabled('#play'), false);

  // 最後に開いたほうから始まる
  await page.reload();
  await waitShown(page, 16);
}));

test('楽譜の本棚：自動で開いた楽譜があっても、3本選べば A・B・C に入る', () => withPage(TABLET, async (page) => {
  await page.setInputFiles('#file', [AURA]);
  await waitShown(page, 18);
  await waitKept(page, 1);
  await page.reload();
  await waitShown(page, 18);
  await page.waitForFunction(() => window.__app.state.restored);
  await page.setInputFiles('#file', [SCALE, JINGLE, xml('もう1本.musicxml', GUITAR)]);
  await waitShown(page, 4);
  assert.deepEqual(await slots(page), [SCALE.name, JINGLE.name, 'もう1本.musicxml']);
  assert.equal(await page.getAttribute('.slot-btn[data-slot="A"]', 'aria-pressed'), 'true');
}));

test('楽譜の本棚：同じ中身は1つ。名前が同じで中身が違えば2つ並ぶ。読めない楽譜は入れない', () => withPage(TABLET, async (page) => {
  await page.setInputFiles('#file', [SCALE, BROKEN]);
  await waitShown(page, 4);
  await waitKept(page, 1);
  const before = await page.evaluate(() => window.__app.state.loadToken);
  await page.setInputFiles('#file', [SCALE]);
  await page.waitForFunction((n) => window.__app.state.loadToken > n, before);
  await waitShown(page, 4);
  // 音を1つ直しただけの、同じ名前・同じ大きさの楽譜
  const changed = GUITAR.replace('<step>E</step>', '<step>F</step>');
  assert.notEqual(changed, GUITAR);
  assert.equal(changed.length, GUITAR.length);
  await page.setInputFiles('#file', [xml(SCALE.name, changed)]);
  await waitKept(page, 2);
  await page.waitForTimeout(300);
  await openShelf(page, 2);
  assert.deepEqual(await names(page), ['おんかい', 'おんかい']);
  for (const sub of await page.$$eval('#shelf-list .shelf-item .sub', (ns) => ns.map((n) => n.textContent))) assert.match(sub, /に入れた$/);
}));

test('楽譜の本棚：名前で探す・並びを変える（並びは覚える）', () => withPage(TABLET, async (page) => {
  await page.setInputFiles('#file', [SCALE, AURA, JINGLE]);
  await waitShown(page, 4);
  await waitKept(page, 3);
  await openShelf(page, 3);
  await page.fill('#shelf-find', 'オンカイ');
  assert.deepEqual(await names(page), ['おんかい']);
  await page.fill('#shelf-find', 'zzz');
  assert.equal(await page.textContent('#shelf-list .hint'), '「zzz」に合う楽譜は、ありません。');
  await page.fill('#shelf-find', '');
  await page.selectOption('#shelf-order', 'name');
  const sorted = await names(page);
  assert.ok(sorted.indexOf('aura_lea_jazz') < sorted.indexOf('jingle_bells_pop'));
  await page.reload();
  await waitShown(page, 4);
  await openShelf(page, 3);
  assert.equal(await page.inputValue('#shelf-order'), 'name');
  assert.deepEqual(await names(page), sorted);
}));

test('楽譜の本棚：「消す」は2回押して消す。開いている楽譜は開いたまま、もう一度入れられる', () => withPage(TABLET, async (page) => {
  await page.setInputFiles('#file', [AURA, JINGLE]);
  await waitShown(page, 18);
  await waitKept(page, 2);
  await openShelf(page, 2);
  const del = (n) => page.locator(`#shelf-list li:nth-child(${n}) .shelf-del`);
  await del(1).click();
  assert.equal(await del(1).textContent(), '本当に消す');
  await del(2).click(); // ほかの行を押すと、前の行は戻る
  assert.equal(await del(1).textContent(), '消す');
  assert.equal(await page.locator('#shelf-list .shelf-item').count(), 2);
  assert.ok(await page.isHidden('#shelf-add'));
  await del(1).click();
  await del(1).click();
  await page.waitForFunction(() => document.querySelectorAll('#shelf-list .shelf-item').length === 1);
  assert.deepEqual(await names(page), ['jingle_bells_pop']);
  assert.equal(await page.evaluate(() => window.__app.state.score.masterBars.length), 18);
  await page.click('#shelf-add');
  await page.waitForFunction(() => document.querySelectorAll('#shelf-list .shelf-item').length === 2);
  assert.ok(await page.isHidden('#shelf-add'));
}));

test('楽譜の本棚：受け取った楽譜は、自分では入らず、「いまの楽譜を本棚に入れる」で入る', () => withPage(TABLET, async (page) => {
  await page.setInputFiles('#file', [AURA]);
  await waitShown(page, 18);
  await waitKept(page, 1);
  const hash = await incomingHash([{ name: '練習用', text: GUITAR }]);
  // 開いたままの画面に渡されたときも、開き直したときも、受け取った楽譜が開く
  await page.evaluate((h) => { location.hash = h; }, hash);
  await waitShown(page, 4);
  await page.reload();
  await waitShown(page, 4);
  assert.deepEqual(await slots(page), ['練習用', '（なし）', '（なし）']);
  await openShelf(page, 1);
  assert.deepEqual(await names(page), ['aura_lea_jazz']);
  await page.click('#shelf-add');
  await page.waitForFunction(() => document.querySelectorAll('#shelf-list .shelf-item').length === 2);
  assert.deepEqual(await names(page), ['練習用', 'aura_lea_jazz']);
}));

test('楽譜の本棚：保存できない端末でも、楽譜は開けて、そう知らせる', async () => {
  const context = await browser.newContext({ viewport: TABLET });
  try {
    const page = usePanels(await context.newPage());
    await page.addInitScript(() => Object.defineProperty(window, 'indexedDB', { value: undefined }));
    await page.goto(baseUrl);
    await waitEmpty(page);
    await page.setInputFiles('#file', [SCALE]);
    await waitShown(page, 4);
    await waitKept(page, 1);
    await openShelf(page, 1);
    assert.match(await page.textContent('#shelf-note'), /ページを閉じると本棚は空になります/);
  } finally {
    await context.close();
  }
});

test('楽譜の本棚：オフラインでも、本棚の楽譜から始まる', () => withPage(TABLET, async (page, context) => {
  await page.setInputFiles('#file', [AURA]);
  await waitShown(page, 18);
  await waitKept(page, 1);
  await page.waitForFunction(() => document.getElementById('offline').textContent.includes('保存済み'));
  await context.setOffline(true);
  await page.reload();
  await waitShown(page, 18);
}));

test('楽譜の本棚：せまい画面（幅 375）でも、横にはみ出さない。楽譜の印が、本棚の上に出ない', () => withPage({ width: 375, height: 700 }, async (page) => {
  await page.setInputFiles('#file', [xml('とても長い名前の楽譜をここに置いてはみ出さないかを確かめる.musicxml', GUITAR), AURA]);
  await waitShown(page, 4);
  await waitKept(page, 2);
  await openShelf(page, 2);
  const box = await page.evaluate(() => {
    const shelf = document.querySelector('#shelf .shelf-box');
    const right = Math.max(...[...shelf.querySelectorAll('button, select, input')].filter((n) => n.offsetParent).map((n) => n.getBoundingClientRect().right));
    // どの点でも、いちばん手前にあるのは本棚
    let covered = true;
    for (let x = 5; x < innerWidth; x += 20) {
      for (let y = 5; y < innerHeight; y += 20) if (!document.elementFromPoint(x, y)?.closest('#shelf')) covered = false;
    }
    const z = [...document.querySelectorAll('#score *')].map((n) => Number(getComputedStyle(n).zIndex) || 0);
    return { scroll: shelf.scrollWidth, client: shelf.clientWidth, right, inner: innerWidth, covered, maxZ: Math.max(...z), isolated: getComputedStyle(document.getElementById('score-wrap')).isolation };
  });
  assert.ok(box.scroll <= box.client, `欄が横にはみ出している（${box.scroll} > ${box.client}）`);
  assert.ok(box.right <= box.inner, `欄が画面の外にある（${box.right} > ${box.inner}）`);
  assert.ok(box.covered, '楽譜が本棚の上に出ている');
  assert.ok(box.maxZ < 20 || box.isolated === 'isolate', `楽譜の中の重なりの順（${box.maxZ}）が、本棚より上`);
}));
