// PDF の楽譜のページ：本棚の控え（作る・戻す）の、画面のテスト（Playwright の Chromium）。npm run test:ui
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { chromium } from 'playwright';
import { startServer } from './server.js';
import { root } from '../test/helpers.js';
import { makePdf } from '../test/fixtures/make-pdf.js';

let server;
let baseUrl;
let browser;

before(async () => {
  ({ server, url: baseUrl } = await startServer(root));
  browser = await chromium.launch();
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

test('控え：空の本棚では作らない。控えでないファイルは断り、本棚は変わらない', async () => {
  const context = await browser.newContext({ viewport: { width: 375, height: 700 } });
  try {
    const { page, errors } = await openPage(context);
    if (!(await page.isVisible('#shelf-open'))) await page.click('#fold');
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
