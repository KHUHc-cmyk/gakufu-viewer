// PDF の楽譜のページ：本棚の控え（src/pdf-backup.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { crc32, zipWriter, readIndex, readEntry, pathFor, backupName, makeBackup, openBackup, restoreBackup, fill, setsToAdd, recordOf, cleanRecord, backupLine, lossText } from '../src/pdf-backup.js';

const bytes = (text) => new TextEncoder().encode(text);
const copy = (value) => JSON.parse(JSON.stringify(value));

/** 本棚の代わり（src/pdf-store.js と同じ形） */
function fakeStore() {
  const metas = new Map();
  const data = new Map();
  const notes = new Map();
  const sets = new Map();
  let next = 1;
  return {
    failPut: null,
    async list() { return [...metas.values()].map(copy); },
    async bytesOf(id) { return data.get(id)?.slice(0) ?? null; },
    async notesOf(id) { return copy(notes.get(id) ?? null); },
    async sets() { return [...sets.values()].map(copy); },
    async put(name, buffer) {
      if (this.failPut === name) throw new Error('空きが足りない');
      const meta = { id: next++, name, size: buffer.byteLength, pages: null, lastPage: 1, added: 1, opened: 0 };
      metas.set(meta.id, meta);
      data.set(meta.id, buffer);
      return copy(meta);
    },
    async update(id, patch) { metas.set(id, { ...metas.get(id), ...copy(patch) }); },
    async saveNotes(id, value) { notes.set(id, copy(value)); },
    async saveSet(set) {
      const row = { ...copy(set), id: set.id ?? next++ };
      sets.set(row.id, row);
      return row;
    },
    drop(id) { metas.delete(id); data.delete(id); notes.delete(id); },
  };
}

const NOTES = { marks: [{ page: 2, name: 'サビ' }], ink: { 1: [{ t: 'red', p: [0.1, 0.2, 0.3, 0.4] }] }, links: { 3: [{ x: 0.5, y: 0.5, to: 1 }] } };

async function fullStore() {
  const store = fakeStore();
  await store.put('消した曲.pdf', bytes('%PDF-x').buffer); // 番号が、戻した先とずれるように
  const a = await store.put('夕べのワルツ.pdf', bytes('%PDF-aaa').buffer);
  const b = await store.put('A/B: "集".pdf', bytes('%PDF-bbbb').buffer);
  store.drop(1);
  await store.update(a.id, { pages: 4, lastPage: 3, opened: 500, turn: 90, turns: { 2: 180 } });
  await store.saveNotes(a.id, NOTES);
  await store.saveSet({ name: 'ライブ', items: [b.id, { id: a.id, from: 2, to: 3 }, b.id], made: 77 });
  return store;
}

async function backupOf(store) {
  const { blob } = await makeBackup(store);
  return { blob, backup: await openBackup(blob) };
}

test('CRC：決まった見本の値と合う', () => {
  assert.equal(crc32(bytes('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0);
});

test('控えは、ふつうの zip：ほかのソフト（Python）で開けて、日本語の名前と中身が合う', async (t) => {
  const { blob } = await makeBackup(await fullStore());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gakufu-'));
  const file = path.join(dir, 'a.zip');
  try {
    fs.writeFileSync(file, Buffer.from(await blob.arrayBuffer()));
    const code = "import zipfile,sys,json;z=zipfile.ZipFile(sys.argv[1]);print(json.dumps([z.testzip(),z.namelist(),z.read(z.namelist()[0]).decode()]))";
    let out = null;
    for (const py of ['python3', 'python', 'py']) {
      try {
        out = execFileSync(py, ['-I', '-c', code, file], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
        break;
      } catch {
        // 次の名前で試す
      }
    }
    if (!out) return t.skip('Python が無い');
    assert.deepEqual(JSON.parse(out), [null, ['pdf/001 夕べのワルツ.pdf', 'pdf/002 A_B_ _集_.pdf', 'shelf.json'], '%PDF-aaa']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('名前：ファイルの名前に使えない字を直す。控えの名前に日付と時刻が入る', () => {
  assert.equal(pathFor(7, `a${String.fromCharCode(92)}b`), 'pdf/007 a_b.pdf');
  assert.equal(pathFor(12, 'x.PDF'), 'pdf/012 x.PDF');
  assert.equal(backupName(new Date(2026, 11, 3, 9, 5)), '楽譜の本棚の控え 2026-12-03 0905.zip');
});

test('空の本棚に戻す：PDF・前回のページ・向き・しおり・書き込み・とび先・セットリストが、全部戻る', async () => {
  const { blob, backup } = await backupOf(await fullStore());
  const store = fakeStore();
  const r = await restoreBackup(store, blob, backup);
  assert.deepEqual([r.added, r.filled, r.kept, r.failed, r.sets], [2, 0, [], [], 1]);
  const [a, b] = await store.list();
  assert.equal(a.name, '夕べのワルツ.pdf');
  assert.deepEqual([a.pages, a.lastPage, a.opened, a.turn, a.turns], [4, 3, 500, 90, { 2: 180 }]);
  assert.equal(b.name, 'A/B: "集".pdf');
  assert.equal(new TextDecoder().decode(await store.bytesOf(b.id)), '%PDF-bbbb');
  assert.deepEqual(await store.notesOf(a.id), NOTES);
  const [set] = await store.sets();
  assert.equal(set.name, 'ライブ');
  assert.deepEqual(set.items, [b.id, { id: a.id, from: 2, to: 3 }, b.id], '曲の番号は、戻した先の番号になる');

  // もう一度戻しても、増えない・変わらない
  const before = [await store.list(), await store.sets()];
  const again = await restoreBackup(store, blob, backup);
  assert.deepEqual([again.added, again.filled, again.kept, again.sets], [0, 0, [], 0]);
  assert.deepEqual([await store.list(), await store.sets()], before);
});

test('本棚にある PDF：違う書き込みは本棚の側を残し、空いている所だけを足す', async () => {
  const from = await fullStore();
  const { blob, backup } = await backupOf(from);
  const [a] = await from.list();
  const mine = { marks: [], ink: { 1: [{ t: 'blue', p: [0.9, 0.9] }] }, links: {} };
  await from.saveNotes(a.id, mine);
  await from.update(a.id, { lastPage: 1 });
  const r = await restoreBackup(from, blob, backup);
  assert.deepEqual([r.added, r.filled, r.kept, r.touched], [0, 1, ['夕べのワルツ.pdf'], [a.id]]);
  assert.deepEqual(await from.notesOf(a.id), { marks: NOTES.marks, ink: mine.ink, links: NOTES.links });
  assert.equal((await from.list())[0].lastPage, 1, '前回のページは、本棚の側のまま');
});

test('覚えを埋める：向きが違うときは本棚の側を残す。ページの数を越える覚えは入れない', () => {
  const meta = { opened: 5, turn: 180 };
  assert.deepEqual(fill(meta, null, { turn: 90, pages: 2 }), { patch: null, notes: null, kept: true });
  assert.deepEqual(fill({ opened: 5 }, null, { turn: 90, pages: 2 }).patch, { turn: 90, turns: {} });
  const r = fill({ opened: 0 }, null, { pages: 1, lastPage: 9, opened: 3, notes: NOTES });
  assert.deepEqual(r.patch, { opened: 3, pages: 1 });
  assert.deepEqual(r.notes, { marks: [], ink: NOTES.ink, links: {} });
});

test('セットリスト：同じものは足さず、曲順が違うものは「（控え）」を付けて足す。数の上限を越えない', () => {
  const ids = new Map([[1, 11], [2, 12]]);
  const theirs = [{ id: 1, name: 'ライブ', items: [1, 2], made: 7 }];
  assert.equal(setsToAdd([{ name: 'ライブ', items: [11, 12] }], theirs, ids).rows.length, 0);
  const { rows } = setsToAdd([{ name: 'ライブ', items: [12] }], theirs, ids);
  assert.deepEqual(rows, [{ name: 'ライブ（控え）', items: [11, 12], made: 7 }]);
  assert.equal(setsToAdd([{ name: 'ライブ', items: [12] }, ...rows], theirs, ids).rows.length, 0, '2回戻しても増えない');
  const many = Array.from({ length: 50 }, (_, i) => ({ name: `s${i}`, items: [] }));
  assert.deepEqual(setsToAdd(many, theirs, ids), { rows: [], over: 1 });
  const long = 'あ'.repeat(40);
  const copied = setsToAdd([{ name: long, items: [] }], [{ name: long, items: [1], made: 1 }], ids).rows[0].name;
  assert.ok(copied.length === 40 && copied.endsWith('（控え）'));
});

test('途中で入らなかった PDF は知らせて、残りは入れる。もう一度戻すと、残りが入る', async () => {
  const { blob, backup } = await backupOf(await fullStore());
  const store = fakeStore();
  store.failPut = '夕べのワルツ.pdf';
  const r = await restoreBackup(store, blob, backup);
  assert.deepEqual([r.added, r.failed], [1, ['夕べのワルツ.pdf']]);
  store.failPut = null;
  assert.equal((await restoreBackup(store, blob, backup)).added, 1);
  assert.equal((await store.list()).length, 2);
});

test('読めない控え：別のファイル・途中で切れたもの・新しい版は断る。PDF の1本だけ壊れていれば、それだけを外す', async () => {
  const { blob } = await makeBackup(await fullStore());
  assert.equal((await openBackup(new Blob(['%PDF-1.4']))).error, 'not-backup');
  assert.equal((await openBackup(new Blob([]))).error, 'not-backup');
  assert.equal((await openBackup(blob.slice(0, blob.size - 30))).error, 'not-backup');
  const other = zipWriter();
  other.add('a.txt', bytes('x'));
  assert.equal((await openBackup(other.finish())).error, 'not-backup');
  const newer = zipWriter();
  newer.add('shelf.json', bytes(JSON.stringify({ format: 'gakufu-viewer-pdf-shelf', version: 2, items: [] })));
  assert.equal((await openBackup(newer.finish())).error, 'newer');

  const raw = Buffer.from(await blob.arrayBuffer());
  raw[raw.indexOf('%PDF-aaa') + 6] ^= 1;
  const broken = new Blob([raw]);
  const index = await readIndex(broken);
  assert.equal(await readEntry(broken, index.get('pdf/001 夕べのワルツ.pdf')), null);
  const r = await restoreBackup(fakeStore(), broken, await openBackup(broken));
  assert.deepEqual([r.added, r.failed], [1, ['夕べのワルツ.pdf']]);
});

// ---------------------------------------------------------------- 控えの覚えと、本棚に出す知らせ

const at = (y, m, d, h = 12) => new Date(y, m - 1, d, h);
const A = { name: '夕べのワルツ.pdf', size: 10 };
const B = { name: 'カノン.pdf', size: 20 };

test('控えの覚え：作ったときと、その控えを開いたときで同じ。入っている PDF は名前と大きさで見る', async () => {
  const date = at(2026, 12, 24);
  const { blob, record } = await makeBackup(await fullStore(), { date });
  assert.equal(record.made, date.getTime());
  assert.equal(record.keys.length, 2);
  assert.deepEqual((await openBackup(blob)).record, record);
});

test('控えの覚え：壊れたものは、無いものとして扱う', () => {
  for (const raw of [null, 5, {}, { made: 'x', keys: [] }, { made: 0, keys: [] }, { made: 1 }]) assert.equal(cleanRecord(raw), null);
  assert.deepEqual(cleanRecord({ made: 1, keys: ['a', 2], extra: 1 }), { made: 1, keys: ['a'] });
});

test('控えの1行：無い・新しい・増えた・古い', () => {
  const record = recordOf(at(2026, 12, 24, 23).getTime(), [A]);
  const line = (shelf, now, r = record) => backupLine(r, shelf, now);
  assert.deepEqual(line([], at(2026, 12, 24), null), { text: '', due: false });
  assert.equal(line([A], at(2026, 12, 24), null).due, true);
  assert.deepEqual(line([A], at(2026, 12, 24, 23)), { text: '控えを最後に作った日：2026年12月24日（今日）', due: false });
  // 1時間後でも、日付が変われば「昨日」
  assert.deepEqual(line([A], at(2026, 12, 25, 0)), { text: '控えを最後に作った日：2026年12月24日（昨日）', due: false });
  assert.deepEqual(line([A], at(2027, 1, 22)), { text: '控えを最後に作った日：2026年12月24日（29日前）', due: false });
  assert.deepEqual(line([A], at(2027, 1, 23)), { text: '控えを最後に作った日：2026年12月24日（30日前）。作り直しをおすすめします', due: true });
  assert.deepEqual(line([A, B, { ...A, size: 11 }], at(2026, 12, 25)), { text: '控えを最後に作った日：2026年12月24日（昨日）。控えに入っていない PDF が 2 本あります。作り直しをおすすめします', due: true });
  // 本棚が空なら、日付だけ（作り直しは勧めない）。時計が戻っていても、「今日」とする
  assert.deepEqual(line([], at(2027, 6, 1)).due, false);
  assert.match(line([A], at(2026, 12, 1)).text, /（今日）$/);
});

test('消えることの知らせ：7日の決まりは Safari だけ。ホーム画面に置いたものは対象外で、枠の中はもっと早い', () => {
  const plain = lossText();
  assert.ok(!plain.includes('7日'));
  assert.equal(lossText({ apple: true, standalone: true }), plain);
  assert.equal(lossText({ framed: true }), plain);
  assert.match(lossText({ apple: true }), /7日使わないだけでも、本棚と書き込みが消えることがあります$/);
  assert.match(lossText({ apple: true, framed: true }), /7日.*もっと早く/);
  assert.match(lossText({ apple: true, standalone: true, framed: true }), /もっと早く/);
});
