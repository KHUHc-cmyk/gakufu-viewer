// 楽譜(MXML) の本棚：開いた楽譜を、この端末のブラウザの中（IndexedDB）に保存する。外へは何も送らない。
// PDF の本棚（pdf-store.js）とは、別のデータベースに置く。
// 保存できない端末（プライベートブラウズなど）では、ページを開いている間だけ覚える。
// meta：{ id, name, size, title, bars, added, opened, semitones（移調。無ければ 0） }／data：{ id, bytes（Uint8Array） }
import { openDb, wrap, done } from './pdf-store.js';

const SHELF = { name: 'gakufu-viewer-mxml', version: 1, stores: [['meta', { keyPath: 'id', autoIncrement: true }], ['data', { keyPath: 'id' }]] };
const EXTENSIONS = ['.musicxml', '.mxl', '.xml'];

let memory = null; // 保存できないときの代わり（{ meta: Map, data: Map, next }）

async function db() {
  if (memory) return null;
  try {
    return await openDb(SHELF);
  } catch {
    memory ??= { meta: new Map(), data: new Map(), next: 1 };
    return null;
  }
}

/** 本棚に出す名前（楽譜の拡張子を取る。Guitar Pro などの拡張子は残す） */
export function scoreName(name) {
  const text = String(name ?? '');
  const ext = EXTENSIONS.find((e) => text.toLowerCase().endsWith(e));
  return ext && text.length > ext.length ? text.slice(0, -ext.length) : text;
}

export function sameBytes(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

// この端末に残せるかどうか（残せないと、ページを閉じたときに本棚が空になる）
export async function persistent() {
  return (await db()) !== null;
}

// 本棚の一覧（最近開いた順。まだ開いていないものは後ろで、入れたのが新しい順）。楽譜の中身は読まない
export async function list() {
  const d = await db();
  const rows = d ? await wrap(d.transaction('meta').objectStore('meta').getAll()) : [...memory.meta.values()].map((m) => ({ ...m }));
  return rows.sort((a, b) => b.opened - a.opened || b.added - a.added || b.id - a.id);
}

// 楽譜の中身（Uint8Array）。無ければ null
export async function bytesOf(id) {
  const d = await db();
  if (!d) return memory.data.get(id)?.slice() ?? null;
  const row = await wrap(d.transaction('data').objectStore('data').get(id));
  return row?.bytes ?? null;
}

/**
 * 本棚に入れて、その番号を返す。名前も中身も同じものがあれば、それを使う。
 * 楽譜は、音を1つ直しても大きさが変わらないことがあるので、大きさでなく中身で比べる。
 * 名前が同じで中身が違うもの（作り直した楽譜など）は、上書きせずに別のものとして入れる。
 * info：{ title, bars }（一覧に出すもの）
 */
export async function put(name, bytes, info) {
  for (const meta of await list()) {
    if (meta.name !== name || meta.size !== bytes.length) continue;
    const old = await bytesOf(meta.id);
    if (old && sameBytes(old, bytes)) return meta.id;
  }
  const row = { name, size: bytes.length, title: info.title, bars: info.bars, added: Date.now(), opened: 0 };
  const d = await db();
  if (!d) {
    row.id = memory.next++;
    memory.meta.set(row.id, row);
    memory.data.set(row.id, bytes.slice());
    return row.id;
  }
  const tx = d.transaction(['meta', 'data'], 'readwrite');
  const finished = done(tx);
  finished.catch(() => {}); // 途中で失敗したときは、下の wrap のほうで知らせる
  const id = await wrap(tx.objectStore('meta').put(row));
  tx.objectStore('data').put({ id, bytes });
  await finished;
  return id;
}

// 開いた時刻を付ける（次にページを開いたとき、いちばん新しいものを開く）
export function markOpened(id) {
  return change(id, { opened: Date.now() });
}

// 移調（半音の数）を覚える
export function setSemitones(id, semitones) {
  return change(id, { semitones });
}

async function change(id, values) {
  const d = await db();
  if (!d) {
    const meta = memory.meta.get(id);
    if (meta) Object.assign(meta, values);
    return;
  }
  const tx = d.transaction('meta', 'readwrite');
  const finished = done(tx);
  finished.catch(() => {});
  const meta = await wrap(tx.objectStore('meta').get(id));
  if (meta) tx.objectStore('meta').put({ ...meta, ...values });
  await finished;
}

// 本棚から消す（この端末の中の写しだけ。もとのファイルは消えない）
export async function remove(id) {
  const d = await db();
  if (!d) {
    memory.meta.delete(id);
    memory.data.delete(id);
    return;
  }
  const tx = d.transaction(['meta', 'data'], 'readwrite');
  tx.objectStore('meta').delete(id);
  tx.objectStore('data').delete(id);
  await done(tx);
}
