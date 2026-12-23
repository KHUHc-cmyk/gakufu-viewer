// 枠の中で使うとき、明るい・暗いを親から受け取る（Playwright の Chromium）。npm run test:ui
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { startServer } from './server.js';
import { readText, root } from '../test/helpers.js';

let server, parent, baseUrl, parentUrl, browser;
const LIGHT = 'rgb(255, 255, 255)', DARK = 'rgb(28, 28, 30)';

before(async () => {
  ({ server, url: baseUrl } = await startServer(root));
  // 別のサイトの親（番号の違うサーバー）。聞かれたら window.answer を返す
  const html = (page) => `<!doctype html><script>addEventListener('message', (e) => { if (e.data && e.data.gakufuTheme === '?') { window.asked = true; if (window.answer) e.source.postMessage({ gakufuTheme: window.answer }, '*'); } }); window.answer = new URLSearchParams(location.search).get('a');</script><iframe src="${baseUrl}${page}" style="width:900px;height:600px"></iframe>`;
  ({ server: parent, url: parentUrl } = await startServer(root, 0, new Map([['/mxml.html', html('')], ['/pdf-in.html', html('pdf.html')]])));
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.close();
  parent?.close();
});

const bg = (frame) => frame.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
const wait = (frame, color) => frame.waitForFunction((c) => getComputedStyle(document.documentElement).backgroundColor === c, color);

async function open(path, colorScheme) {
  const page = await (await browser.newContext({ colorScheme })).newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(parentUrl + path);
  await page.waitForFunction(() => window.asked);
  const frame = page.frames().find((f) => f.url().startsWith(baseUrl));
  const send = (value) => page.evaluate((v) => document.querySelector('iframe').contentWindow.postMessage({ gakufuTheme: v }, '*'), value);
  return { page, frame, send, errors };
}

for (const [name, path] of [['MXML', 'mxml.html'], ['PDF', 'pdf-in.html']]) {
  test(`明るい・暗い：枠の親が答えた色になり、空なら端末の設定に戻る（${name}）`, async () => {
    const { page, frame, send, errors } = await open(path + '?a=dark', 'light');
    await wait(frame, DARK);
    await send('light');
    await wait(frame, LIGHT);
    await page.emulateMedia({ colorScheme: 'dark' }); // 選んだ後は、端末の設定が替わっても動かない
    assert.equal(await bg(frame), LIGHT);
    await send('');
    await wait(frame, DARK);
    await send('red'); // 知らない値は読み飛ばす
    assert.equal(await bg(frame), DARK);
    assert.deepEqual(errors, []);
    await page.context().close();
  });
}

test('明るい・暗い：答えない親・枠でないときは、端末の設定のまま', async () => {
  const { page, frame } = await open('mxml.html', 'dark');
  assert.equal(await bg(frame), DARK);
  await page.context().close();
  const alone = await (await browser.newContext({ colorScheme: 'light' })).newPage();
  await alone.goto(baseUrl);
  await alone.evaluate(() => window.postMessage({ gakufuTheme: 'dark' }, '*'));
  await alone.waitForTimeout(100);
  assert.equal(await bg(alone), LIGHT);
  await alone.context().close();
});

test('明るい・暗い：開いている楽譜の線の色も替わる', async () => {
  const { page, frame, send } = await open('mxml.html?a=dark', 'light');
  await frame.setInputFiles('#file', { name: 'a.musicxml', mimeType: 'application/xml', buffer: Buffer.from(readText('samples/aura_lea_jazz.musicxml')) });
  const ink = (color) => frame.waitForFunction((c) => [...document.querySelectorAll('#score svg text, #score svg path, #score svg g')].some((e) => getComputedStyle(e).fill === c), color, { timeout: 15000 });
  await ink('rgb(242, 242, 247)');
  await send('light');
  await ink('rgb(29, 29, 31)');
  await page.context().close();
});
