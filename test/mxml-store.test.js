// 楽譜(MXML) の本棚の保存（Node には IndexedDB が無いので、「保存できない端末」の代わりのほうを通る。
// IndexedDB のほうは、画面のテスト test-ui/mxml-shelf.test.js で確かめる）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as store from '../src/mxml-store.js';
import { findInShelf } from '../src/pdf-shelf.js';

const bytes = (text) => new TextEncoder().encode(text);

test('本棚に出す名前：楽譜の拡張子だけを取る', () => {
  assert.equal(store.scoreName('夜の歌.musicxml'), '夜の歌');
  assert.equal(store.scoreName('夜の歌.MXL'), '夜の歌');
  assert.equal(store.scoreName('a.b.xml'), 'a.b');
  assert.equal(store.scoreName('riff.gp5'), 'riff.gp5');
  assert.equal(store.scoreName('.xml'), '.xml');
  assert.equal(store.scoreName('受け取った楽譜 1'), '受け取った楽譜 1');
});

test('本棚：入れる・並ぶ・読む・消す。同じ中身は1つ、名前が同じで中身が違うものは別に残す', async () => {
  assert.equal(await store.persistent(), false);
  const a = await store.put('曲.musicxml', bytes('<C/>'), { title: '曲', bars: 4 });
  assert.equal(await store.put('曲.musicxml', bytes('<C/>'), { title: '曲', bars: 4 }), a);
  // 大きさは同じで、中身が違う（音を1つ直しただけの楽譜）
  const b = await store.put('曲.musicxml', bytes('<D/>'), { title: '曲', bars: 4 });
  assert.notEqual(b, a);
  const c = await store.put('別の名前.musicxml', bytes('<C/>'), { title: '', bars: 8 });
  assert.equal((await store.list()).length, 3);
  assert.equal(new TextDecoder().decode(await store.bytesOf(a)), '<C/>');
  assert.equal(new TextDecoder().decode(await store.bytesOf(b)), '<D/>');

  await store.markOpened(a);
  assert.deepEqual((await store.list()).map((m) => m.id), [a, c, b]); // 開いたものが先頭。ほかは、入れたのが新しい順

  await store.remove(a);
  assert.equal(await store.bytesOf(a), null);
  assert.deepEqual((await store.list()).map((m) => m.id), [c, b]);
  await store.markOpened(a); // 消した後に付けても、何も起きない
  assert.equal((await store.list()).length, 2);
});

test('本棚を探す・並べる：名前の作り方を渡せる（拡張子では見つからない）', () => {
  const items = ['カノン 10.musicxml', 'カノン 2.mxl'].map((name, id) => ({ id, name }));
  const nameOf = (m) => store.scoreName(m.name);
  assert.deepEqual(findInShelf(items, 'かのん', 'name', nameOf).map((m) => m.id), [1, 0]);
  assert.deepEqual(findInShelf(items, 'xml', 'opened', nameOf), []);
});
