// PDF の楽譜のページ：本棚の控え（作る・戻す）の、画面のテスト（Playwright の Chromium）。npm run test:ui
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { usePanelsIn } from './panels.js';
import { startServer } from './server.js';
import { root } from '../test/helpers.js';
import { makePdf } from '../test/fixtures/make-pdf.js';

let server;
let baseUrl;
let browser;

before(async () => {
  ({ server, url: baseUrl } = await startServer(root));
  browser = usePanelsIn(await chromium.launch());
});

after(async () => {
  await browser?.close();
  server?.close();
});

const FILES = [
  { name: '夕べのワルツ.pdf', mimeType: 'application/pdf', buffer: makePdf(3) },
  { name: 'カノン.pdf', mimeType: 'application/pdf', buffer: makePdf(2) },
];

async function openPage(context) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => {
    if (m.type() === 'error' || m.text().startsWith('Warning:')) errors.push(m.text());
  });
  await page.goto(`${baseUrl}pdf.html`);
  await page.waitForFunction(() => window.__pdf && document.getElementById('status').textContent === '');
  return { page, errors };
}

function waitNote(page, start) {
  return page.waitForFunction((text) => document.getElementById('backup-note').textContent.startsWith(text), start);
}

function waitTitle(page, title, position) {
  return page.waitForFunction(([t, p]) => document.getElementById('title').textContent === t && document.getElementById('position').textContent === p, [title, position]);
}

async function openBackupPanel(page) {
  await page.click('#shelf-open');
  await page.click('#backup summary');
  await page.waitForSelector('#backup-make', { state: 'visible' });
}

test('控え：作って保存し、別の端末（空の本棚）に戻すと、PDF・ページ・しおり・書き込み・セットリストが戻る', async () => {
  const first = await browser.newContext({ viewport: { width: 820, height: 1180 } });
  const second = await browser.newContext({ viewport: { width: 820, height: 1180 } });
  try {
    const { page, errors } = await openPage(first);
    await page.setInputFiles('#file', FILES);
    await page.waitForFunction(() => document.getElementById('status').textContent === '2 本を本棚に入れました');
    await page.click('#next');
    await waitTitle(page, '夕べのワルツ', '2 / 3');
    // しおり
    await page.click('#marks-open');
    await page.fill('#mark-name', 'サビ');
    await page.click('#mark-add');
    await page.click('#marks-close');
    // セットリスト
    await page.click('#sets-open');
    await page.fill('#set-name', 'ライブ');
    await page.click('#set-add');
    await page.waitForSelector('#set-songs', { state: 'visible' });
    await page.click('#set-song-add');
    await page.waitForFunction(() => window.__pdf.state.sets[0]?.items.length === 1);
    await page.click('#sets-close');
    // 書き込み：書いた直後（まだ本棚に書き終わっていないうち）に、控えを作る
    await page.click('#ink');
    const box = await page.locator('#stage .sheet').first().boundingBox();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.5, { steps: 5 });
    await page.mouse.up();
    const ink = await page.evaluate(() => JSON.stringify(window.__pdf.state.notes.ink));
    assert.notEqual(ink, '{}');
    await openBackupPanel(page);
    assert.ok(await page.isHidden('#backup-save'));
    await page.click('#backup-make');
    await waitNote(page, 'できました（2 本');
    const [download] = await Promise.all([page.waitForEvent('download'), page.click('#backup-save')]);
    assert.match(download.suggestedFilename(), /^楽譜の本棚の控え [0-9]{4}-[0-9]{2}-[0-9]{2} [0-9]{4}[.]zip$/);
    const file = { name: download.suggestedFilename(), mimeType: 'application/zip', buffer: fs.readFileSync(await download.path()) };
    await waitNote(page, '控えを渡しました');

    // 同じ本棚に戻しても、何も増えない
    await page.setInputFiles('#backup-file', file);
    await waitNote(page, '足すものはありませんでした');
    // とじると、欄は畳まれ、知らせも消える
    await page.click('#shelf-close');
    await page.click('#shelf-open');
    assert.ok(await page.isHidden('#backup-make'));
    assert.equal(await page.textContent('#backup-note'), '');
    assert.deepEqual(errors, []);

    const other = await openPage(second);
    await openBackupPanel(other.page);
    await other.page.setInputFiles('#backup-file', file);
    await waitNote(other.page, 'PDF を 2 本戻しました／セットリストを 1 つ戻しました');
    await other.page.waitForFunction(() => document.querySelectorAll('#shelf-list .shelf-item').length === 2);
    // 空の本棚に全部戻したときは、その控えの日付が出る
    assert.match(await lastText(other.page), /^控えを最後に作った日：.*日（(今日|昨日)）$/);
    await other.page.reload();
    await waitTitle(other.page, '夕べのワルツ', '2 / 3');
    const got = await other.page.evaluate(() => {
      const { notes, sets, meta } = window.__pdf.state;
      return { ink: JSON.stringify(notes.ink), marks: notes.marks, set: sets[0]?.name, ok: sets[0]?.items.length === 1, id: meta.id };
    });
    assert.equal(got.ink, ink);
    assert.deepEqual(got.marks, [{ page: 2, name: 'サビ' }]);
    assert.deepEqual([got.set, got.ok], ['ライブ', true]);

    // 開いている PDF を、書き込みの無いものに入れ替えてから戻すと、その場で書き込みが出る
    other.page.once('dialog', (d) => d.accept());
    await other.page.click('#shelf-open');
    await other.page.click('#shelf-list li:has-text("夕べのワルツ") .shelf-del');
    await other.page.waitForFunction(() => document.querySelectorAll('#shelf-list .shelf-item').length === 1);
    await other.page.click('#shelf-close');
    await other.page.setInputFiles('#file', [FILES[0]]);
    await waitTitle(other.page, '夕べのワルツ', '1 / 3');
    await openBackupPanel(other.page);
    await other.page.setInputFiles('#backup-file', file);
    await waitNote(other.page, '本棚にあった 1 本に、書き込みなどを足しました');
    await other.page.waitForFunction((want) => JSON.stringify(window.__pdf.state.notes.ink) === want, ink);
    assert.deepEqual(other.errors, []);
  } finally {
    await first.close();
    await second.close();
  }
});

const lastText = (page) => page.textContent('#backup-last');
const isDue = (page) => page.evaluate(() => document.getElementById('backup-last').classList.contains('due'));

test('控えの日付：無いときは勧め、保存できたときだけ日付が付き、開き直しても残る。増えた PDF と、古い控えを知らせる', async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 700 } });
  try {
    const { page, errors } = await openPage(context);
    // 本棚が空のうちは、何も出さない
    await page.click('#shelf-open');
    await page.waitForFunction(() => document.getElementById('shelf-note').textContent !== '');
    assert.equal(await lastText(page), '');
    assert.ok(await page.isHidden('#backup-last'));
    await page.click('#shelf-close');

    await page.setInputFiles('#file', [FILES[0]]);
    await waitTitle(page, '夕べのワルツ', '1 / 3');
    await openBackupPanel(page);
    await page.waitForFunction(() => document.getElementById('backup-last').textContent.startsWith('控えを作った記録は、まだありません'));
    assert.ok(await isDue(page));

    // 作っただけ・共有の画面を閉じただけでは、日付は付かない
    await page.click('#backup-make');
    await waitNote(page, 'できました（1 本');
    assert.match(await lastText(page), /まだありません/);
    await page.evaluate(() => {
      navigator.canShare = () => true;
      navigator.share = async () => { throw new DOMException('閉じた', 'AbortError'); };
    });
    await page.click('#backup-save');
    await page.waitForTimeout(100);
    assert.match(await lastText(page), /まだありません/);
    assert.equal(await page.evaluate(() => localStorage.getItem('gakufu-viewer:pdf-backup')), null);

    // 渡せたら、日付が付く
    await page.evaluate(() => { navigator.share = async () => {}; });
    await page.click('#backup-save');
    await waitNote(page, '控えを渡しました');
    assert.match(await lastText(page), /^控えを最後に作った日：[0-9]{4}年[0-9]{1,2}月[0-9]{1,2}日（今日）$/);
    assert.ok(!(await isDue(page)));

    // 開き直しても残る。PDF を足すと、入っていない本数を知らせる
    await page.reload();
    await waitTitle(page, '夕べのワルツ', '1 / 3');
    await page.setInputFiles('#file', [FILES[1]]);
    await waitTitle(page, 'カノン', '1 / 2');
    await page.click('#shelf-open');
    await page.waitForFunction(() => document.getElementById('backup-last').textContent.endsWith('（今日）。控えに入っていない PDF が 1 本あります。作り直しをおすすめします'));
    assert.ok(await isDue(page));
    const box = await page.evaluate(() => {
      const el = document.querySelector('#shelf .shelf-box');
      return { scroll: el.scrollWidth, client: el.clientWidth };
    });
    assert.ok(box.scroll <= box.client, '欄が横にはみ出している');

    // その PDF を消すと、知らせも消える
    page.once('dialog', (d) => d.accept());
    await page.click('#shelf-list li:has-text("カノン") .shelf-del');
    await page.waitForFunction(() => document.getElementById('backup-last').textContent.endsWith('（今日）'));
    await page.click('#shelf-close');

    // 古い控え（40日前）
    await page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('gakufu-viewer:pdf-backup'));
      localStorage.setItem('gakufu-viewer:pdf-backup', JSON.stringify({ ...saved, made: Date.now() - 40 * 86400000 }));
    });
    await page.click('#shelf-open');
    await page.waitForFunction(() => document.getElementById('backup-last').textContent.endsWith('日（40日前）。作り直しをおすすめします'));
    assert.ok(await isDue(page));
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('本棚の知らせ：Safari では、7日使わないと消えることがあると出す。枠の中・ホーム画面・ほかのブラウザで文が変わる', async () => {
  const note = async (setup, framed = false) => {
    const context = await browser.newContext({ viewport: { width: 820, height: 1180 } });
    try {
      if (setup) await context.addInitScript(setup);
      const page = await context.newPage();
      if (framed) {
        await page.goto(baseUrl);
        await page.setContent(`<iframe src="${baseUrl}pdf.html" style="width:800px;height:1100px"></iframe>`);
      } else {
        await page.goto(`${baseUrl}pdf.html`);
      }
      const target = framed ? await (await page.waitForSelector('iframe')).contentFrame() : page;
      await target.waitForFunction(() => window.__pdf && document.getElementById('status').textContent === '');
      await target.click('#shelf-open');
      await target.waitForFunction(() => document.getElementById('shelf-note').textContent !== '');
      return await target.textContent('#shelf-note');
    } finally {
      await context.close();
    }
  };
  const safari = () => { Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.' }); };
  const home = () => {
    Object.defineProperty(Navigator.prototype, 'vendor', { get: () => 'Apple Computer, Inc.' });
    Object.defineProperty(Navigator.prototype, 'standalone', { get: () => true });
  };
  const plain = await note(null);
  assert.match(plain, /外へは送りません.*ブラウザのデータを消すと、本棚も空になります（「控えを作る・戻す」で備えられます）。$/);
  assert.equal(await note(home), plain);
  const week = await note(safari);
  assert.match(week, /外へは送りません.*7日使わないだけでも、本棚と書き込みが消えることがあります（「控えを作る・戻す」で備えられます）。$/);
  assert.match(await note(safari, true), /7日使わないだけでも.*このタブの中の本棚は、もっと早く消えることもあります/);
});

test('控え：空の本棚では作らない。控えでないファイルは断り、本棚は変わらない', async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 700 } });
  try {
    const { page, errors } = await openPage(context);
    await openBackupPanel(page);
    await page.click('#backup-make');
    await waitNote(page, '本棚が空なので');
    assert.ok(await page.isHidden('#backup-save'));
    await page.setInputFiles('#backup-file', { name: 'べつ.zip', mimeType: 'application/zip', buffer: Buffer.from('zip ではない') });
    await waitNote(page, '「べつ.zip」は、本棚の控えとして読めません');
    assert.ok(await page.isEnabled('#backup-make'));
    const box = await page.evaluate(() => {
      const el = document.querySelector('#shelf .shelf-box');
      return { scroll: el.scrollWidth, client: el.clientWidth };
    });
    assert.ok(box.scroll <= box.client, '欄が横にはみ出している');
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});
