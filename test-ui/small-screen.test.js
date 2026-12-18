// 小さい画面（iPhone の縦と横）で、再生中の楽譜が操作の欄にかくれないことのテスト（Playwright の Chromium）。npm run test:ui
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from './server.js';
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

const AURA = { name: 'aura_lea_jazz.musicxml', mimeType: 'application/xml', buffer: Buffer.from(readText('samples/aura_lea_jazz.musicxml')) };

async function withPage(width, height, run) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true });
  try {
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(baseUrl);
    await page.waitForFunction(() => window.__app);
    await page.setInputFiles('#file', [AURA]);
    await page.waitForFunction(() => window.__app.state.playerReady && !document.getElementById('play').disabled);
    await run(page);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
}

const barHeight = (page) => page.evaluate(() => document.getElementById('toolbar').offsetHeight);
const playing = (page, state) => page.waitForFunction((s) => document.getElementById('play').dataset.state === s, state);

/** いまの小節の印が、操作の欄の下から始まり、高さの8割以上が画面に入るまで待つ（段の高さは、端末の字の形で数 px 変わる。横向きは余りが少ない） */
async function cursorInView(page) {
  let seen = null;
  for (let i = 0; i < 75; i++) {
    seen = await page.evaluate(() => {
      const bar = document.getElementById('toolbar').getBoundingClientRect();
      const c = document.querySelector('.at-cursor-bar')?.getBoundingClientRect();
      return c ? { barBottom: bar.bottom, top: c.top, height: c.height, screen: window.innerHeight } : null;
    });
    if (seen && seen.height > 50 && seen.top >= seen.barBottom - 2 && seen.screen - seen.top >= seen.height * 0.8) return;
    await page.waitForTimeout(200);
  }
  assert.fail(`いまの小節が見えない：${JSON.stringify(seen)}`);
}

for (const [name, width, height, rows] of [['縦', 375, 629, 2], ['タブの枠の中の縦', 375, 525, 2], ['横', 812, 331, 1]]) {
  test(`小さい画面（iPhone の${name}）：再生を押すと欄がたたまれ、いまの小節が見える`, () => withPage(width, height, async (page) => {
    assert.ok((await barHeight(page)) <= Math.ceil(height * 0.6), 'ひらいていても、欄は画面の6割まで');
    assert.equal(await page.isVisible('#loop'), true);
    await page.click('#play');
    await playing(page, 'playing');
    assert.equal(await page.textContent('#fold'), 'ひらく');
    assert.ok((await barHeight(page)) <= rows * 52 + 10, `たたんだ欄は ${rows} 行`);
    await cursorInView(page);
    await page.waitForFunction(() => document.getElementById('position').textContent !== ''); // 小節の番号は、最初の音が鳴ってから出る
    for (const id of ['#play', '#stop', '#tempo', '#tempo-out', '#position', '#fold']) assert.equal(await page.isVisible(id), true, id);
  }));
}

test('小さい画面：鳴っている間にひらいたら、ひらいたまま。一時停止でも変わらず、次の再生でたたむ', () => withPage(375, 629, async (page) => {
  await page.click('#play');
  await playing(page, 'playing');
  await page.click('#fold');
  await page.waitForTimeout(500);
  assert.equal(await page.textContent('#fold'), 'たたむ');
  await page.click('#play');
  await playing(page, 'stopped');
  assert.equal(await page.textContent('#fold'), 'たたむ');
  await page.click('#play');
  await playing(page, 'playing');
  assert.equal(await page.textContent('#fold'), 'ひらく');
}));

// 2026-12-18：再生のボタンは下の帯へ移した。小節の数は、帯のボタンの行の右に出る
test('小さい画面：小節の番号が3けたでも、下の帯のボタンの行が1行に収まり、はみ出さない', () => withPage(375, 629, async (page) => {
  const place = await page.evaluate(() => {
    const word = document.createElement('span');
    word.className = 'pos-word';
    word.textContent = '小節 ';
    document.getElementById('position').replaceChildren(word, '100 / 120');
    const box = (id) => document.getElementById(id).getBoundingClientRect();
    const play = box('play');
    const pos = box('position');
    return { playMid: play.top + play.height / 2, posMid: pos.top + pos.height / 2, posRight: pos.right, width: window.innerWidth };
  });
  assert.ok(Math.abs(place.playMid - place.posMid) < 4, JSON.stringify(place));
  assert.ok(place.posRight <= place.width, JSON.stringify(place));
}));

for (const [name, width, height] of [['縦', 820, 1106], ['横', 1180, 746], ['タブの枠の中の横', 1180, 676]]) {
  test(`iPad の${name}：再生を押しても、欄はひらいたまま`, () => withPage(width, height, async (page) => {
    const open = await barHeight(page);
    await page.click('#play');
    await playing(page, 'playing');
    await cursorInView(page);
    assert.equal(await page.textContent('#fold'), 'たたむ');
    assert.equal(await barHeight(page), open);
  }));
}
