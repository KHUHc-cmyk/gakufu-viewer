// 小さい画面（iPhone の縦と横）で、再生中の楽譜が下の帯にかくれないことのテスト（2026-12-18：上の欄をやめ、帯だけにした）（Playwright の Chromium）。npm run test:ui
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

const AURA = { name: 'aura_lea_jazz.musicxml', mimeType: 'application/xml', buffer: Buffer.from(readText('samples/aura_lea_jazz.musicxml')) };

async function withPage(width, height, run) {
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: true });
  try {
    const page = usePanels(await context.newPage());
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

const dockHeight = (page) => page.evaluate(() => document.getElementById('dock').offsetHeight);
const playing = (page, state) => page.waitForFunction((s) => document.getElementById('play').dataset.state === s, state);

/** いまの小節の印が、画面の上から始まり、高さの8割以上が帯より上に入るまで待つ（段の高さは、端末の字の形で数 px 変わる。横向きは余りが少ない） */
async function cursorInView(page) {
  let seen = null;
  for (let i = 0; i < 75; i++) {
    seen = await page.evaluate(() => {
      const dock = document.getElementById('dock').getBoundingClientRect();
      const c = document.querySelector('.at-cursor-bar')?.getBoundingClientRect();
      return c ? { top: c.top, height: c.height, dockTop: dock.top } : null;
    });
    if (seen && seen.height > 50 && seen.top >= -2 && seen.dockTop - seen.top >= seen.height * 0.8) return;
    await page.waitForTimeout(200);
  }
  assert.fail(`いまの小節が見えない：${JSON.stringify(seen)}`);
}

// 帯の高さの上限：縦は2行のボタン（約 190px）、横は1行（約 55px）
for (const [name, width, height, most] of [['縦', 375, 629, 200], ['タブの枠の中の縦', 375, 525, 200], ['横', 812, 331, 60]]) {
  test(`小さい画面（iPhone の${name}）：帯は ${most}px まで。再生すると、いまの小節が見える`, () => withPage(width, height, async (page) => {
    assert.ok((await dockHeight(page)) <= most, `帯の高さ ${await dockHeight(page)}`);
    await page.click('#play');
    await playing(page, 'playing');
    await cursorInView(page);
    await page.waitForFunction(() => document.getElementById('position').textContent !== '');
    for (const id of ['#play', '#stop', '#position', '#speed-btn', '#metro-btn', '#loop-btn', '#set-btn']) assert.equal(await page.isVisible(id), true, id);
    // 小さい欄も画面に収まる（横は高さが足りないので、欄の中で動かす）
    await page.click('#loop-btn');
    const box = await page.evaluate(() => {
      const r = document.getElementById('pop-loop').getBoundingClientRect();
      return { top: r.top, left: r.left, right: r.right, dock: document.getElementById('dock').getBoundingClientRect().top, w: window.innerWidth };
    });
    assert.ok(box.top >= 0 && box.left >= 0 && box.right <= box.w && box.top < box.dock, JSON.stringify(box));
  }));
}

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
  test(`iPad の${name}：帯は1段のボタンで、再生すると、いまの小節が見える`, () => withPage(width, height, async (page) => {
    assert.ok((await dockHeight(page)) <= 200, `帯の高さ ${await dockHeight(page)}`);
    const rows = await page.evaluate(() => Math.abs(document.getElementById('play').getBoundingClientRect().top - document.getElementById('set-btn').getBoundingClientRect().top) < 20);
    assert.equal(rows, true, '再生とアイコンが同じ行');
    await page.click('#play');
    await playing(page, 'playing');
    await cursorInView(page);
  }));
}
