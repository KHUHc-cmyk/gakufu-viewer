// PDF の楽譜のページ：本棚の控え（1つのファイルに書き出し、あとで戻す）の計算。画面にも保存にも触らない。
// 控えは、圧縮しないふつうの zip：shelf.json（覚えの全部）と pdf/001 名前.pdf …。このアプリが無くても、中の PDF を取り出せる。
// PDF は1本ずつ読み書きする（全部を一度にメモリーに載せない）。

import { cleanNotes, cleanTurn, cleanTurns } from './pdf-ink.js';
import { MAX_SETS, cleanSets, itemId, setName } from './pdf-setlist.js';

export const FORMAT = 'gakufu-viewer-pdf-shelf';
export const VERSION = 1;
const MANIFEST = 'shelf.json';
const MAX_ZIP = 0xffffffff; // ふつうの zip の大きさの上限（4 GB）
const MAX_FILES = 0xffff;
const COPY_MARK = '（控え）';
const NAME_MAX = 40; // セットリストの名前の長さ（pdf-setlist.js と同じ）

// ---------------------------------------------------------------- zip

const CRC_TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

// zip の時刻（2秒きざみ）
function dosTime(date) {
  const day = ((Math.max(1980, date.getFullYear()) - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate();
  const time = (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1);
  return [time, day];
}

// [大きさ（2 か 4）, 値] の並びを、バイト列にする
function pack(fields) {
  const out = new DataView(new ArrayBuffer(fields.reduce((sum, [size]) => sum + size, 0)));
  let at = 0;
  for (const [size, value] of fields) {
    if (size === 2) out.setUint16(at, value, true);
    else out.setUint32(at, value, true);
    at += size;
  }
  return new Uint8Array(out.buffer);
}

// zip を少しずつ組み立てる。add(名前, 中身) をくり返して、finish() で Blob になる
export function zipWriter(date = new Date()) {
  const [time, day] = dosTime(date);
  const parts = [];
  const index = [];
  let size = 0;
  const put = (bytes) => {
    parts.push(new Blob([bytes])); // Blob に移して、読んだ PDF のメモリーを手放せるようにする
    size += bytes.byteLength;
  };
  return {
    add(name, bytes) {
      const label = new TextEncoder().encode(name);
      const crc = crc32(bytes);
      if (index.length >= MAX_FILES || size + bytes.byteLength + label.length > MAX_ZIP - 0xffffff) throw new Error('控えが大きすぎます');
      // 0x0800：名前が UTF-8、という印
      const common = [[2, 20], [2, 0x0800], [2, 0], [2, time], [2, day], [4, crc], [4, bytes.byteLength], [4, bytes.byteLength], [2, label.length], [2, 0]];
      index.push({ label, head: pack([[4, 0x02014b50], [2, 20], ...common, [2, 0], [2, 0], [2, 0], [4, 0], [4, size]]) });
      put(pack([[4, 0x04034b50], ...common]));
      put(label);
      put(bytes);
      return crc;
    },
    finish() {
      const start = size;
      for (const { head, label } of index) {
        put(head);
        put(label);
      }
      put(pack([[4, 0x06054b50], [2, 0], [2, 0], [2, index.length], [2, index.length], [4, size - start], [4, start], [2, 0]]));
      return new Blob(parts, { type: 'application/zip' });
    },
  };
}

async function slice(blob, start, end) {
  return new Uint8Array(await blob.slice(start, end).arrayBuffer());
}

const view = (bytes) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

// zip の目次を読む（名前 → { method, crc, size, offset }）。zip でない・途中で切れているときは null
export async function readIndex(blob) {
  const tailStart = Math.max(0, blob.size - 22 - 0xffff);
  const tail = view(await slice(blob, tailStart, blob.size));
  let end = -1;
  for (let i = tail.byteLength - 22; i >= 0 && end < 0; i--) {
    if (tail.getUint32(i, true) === 0x06054b50) end = i;
  }
  if (end < 0) return null;
  const count = tail.getUint16(end + 10, true);
  const length = tail.getUint32(end + 12, true);
  const start = tail.getUint32(end + 16, true);
  if (start + length > tailStart + end) return null;
  const bytes = await slice(blob, start, start + length);
  const dir = view(bytes);
  const out = new Map();
  let p = 0;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || dir.getUint32(p, true) !== 0x02014b50) return null;
    const labelEnd = p + 46 + dir.getUint16(p + 28, true);
    out.set(new TextDecoder().decode(bytes.subarray(p + 46, labelEnd)), {
      method: dir.getUint16(p + 10, true),
      crc: dir.getUint32(p + 16, true),
      size: dir.getUint32(p + 20, true),
      offset: dir.getUint32(p + 42, true),
    });
    p = labelEnd + dir.getUint16(p + 30, true) + dir.getUint16(p + 32, true);
  }
  return out;
}

// 目次の1つの中身（ArrayBuffer）。壊れているとき・圧縮し直してあるときは null
export async function readEntry(blob, entry) {
  if (!entry || entry.method !== 0) return null;
  const head = view(await slice(blob, entry.offset, entry.offset + 30));
  if (head.byteLength < 30 || head.getUint32(0, true) !== 0x04034b50) return null;
  const start = entry.offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
  const bytes = await slice(blob, start, start + entry.size);
  return bytes.length === entry.size && crc32(bytes) === entry.crc ? bytes.buffer : null;
}

// ---------------------------------------------------------------- 控えの中身

const BAD_IN_NAME = new Set([...'/:*?"<>|', String.fromCharCode(92)]);

// 控えの中の、PDF の置き場所（ファイルの名前に使えない字は「_」にする）
export function pathFor(n, name) {
  const safe = [...String(name ?? '')].map((ch) => (BAD_IN_NAME.has(ch) || ch.codePointAt(0) < 32 ? '_' : ch)).join('').slice(0, 120);
  const base = safe.toLowerCase().endsWith('.pdf') ? safe : `${safe}.pdf`;
  return `pdf/${String(n).padStart(3, '0')} ${base}`;
}

function two(n) {
  return String(n).padStart(2, '0');
}

export function dayText(date) {
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

// 控えのファイルの名前（同じ日に2回作っても、分かれるように、時刻も入れる）
export function backupName(date = new Date()) {
  return `楽譜の本棚の控え ${dayText(date)} ${two(date.getHours())}${two(date.getMinutes())}.zip`;
}

// 本棚の全部を、控えにする。
// source：{ list(), bytesOf(id), notesOf(id), sets() }（src/pdf-store.js と同じ形）。progress(何本目, 全部の本数)
// 返り値：{ blob, count, missing（読めなかった PDF の名前）, record（控えの覚え。recordOf）}
export async function makeBackup(source, { date = new Date(), progress = () => {} } = {}) {
  const zip = zipWriter(date);
  const items = [];
  const missing = [];
  const shelf = await source.list();
  for (const [i, meta] of shelf.entries()) {
    progress(i + 1, shelf.length);
    const bytes = await source.bytesOf(meta.id);
    if (!bytes) {
      missing.push(meta.name);
      continue;
    }
    const file = pathFor(items.length + 1, meta.name);
    zip.add(file, new Uint8Array(bytes));
    items.push({ ...meta, file, notes: (await source.notesOf(meta.id)) ?? null });
  }
  const manifest = { format: FORMAT, version: VERSION, made: date.getTime(), items, sets: await source.sets() };
  zip.add(MANIFEST, new TextEncoder().encode(JSON.stringify(manifest)));
  return { blob: zip.finish(), count: items.length, missing, record: recordOf(manifest.made, items) };
}

// 控えを開く。返り値：{ index, items, sets, record（作った日が読めなければ null）} か { error: 'not-backup'・'newer' }
export async function openBackup(blob) {
  const index = await readIndex(blob).catch(() => null);
  const bytes = index ? await readEntry(blob, index.get(MANIFEST)).catch(() => null) : null;
  let raw = null;
  try {
    raw = bytes ? JSON.parse(new TextDecoder().decode(bytes)) : null;
  } catch {
    raw = null;
  }
  if (!raw || raw.format !== FORMAT || !Array.isArray(raw.items)) return { error: 'not-backup' };
  if (!(raw.version <= VERSION)) return { error: 'newer' };
  const items = raw.items.filter((m) => m && Number.isInteger(m.id) && typeof m.name === 'string' && typeof m.file === 'string' && Number.isFinite(m.size));
  return { index, items, sets: cleanSets(raw.sets, items.map((m) => m.id)), record: cleanRecord(recordOf(raw.made, items)) };
}

// ---------------------------------------------------------------- 控えの覚え（最後に作った日）と、本棚に出す知らせ

export const REMIND_DAYS = 30; // 控えを作ってから、これだけたったら、作り直しを勧める

// 同じ PDF かどうかは、名前と大きさで見る（本棚・戻すときと同じ決まり）
const keyOf = (meta) => `${meta.size}|${meta.name}`;

// 控えの覚え：{ made（作った時刻）, keys（控えに入っている PDF）}
export function recordOf(made, items) {
  return { made, keys: items.map(keyOf) };
}

// 端末に覚えておいたものを、決まった形に直す（読めなければ null）
export function cleanRecord(raw) {
  if (!raw || !Number.isFinite(raw.made) || raw.made <= 0 || !Array.isArray(raw.keys)) return null;
  return { made: raw.made, keys: raw.keys.filter((key) => typeof key === 'string') };
}

// 何日前か（時刻でなく、日付で数える）
function daysSince(made, now) {
  const day = (date) => Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
  return Math.max(0, Math.round((day(now) - day(new Date(made))) / 86400000));
}

// 本棚に出す、控えの1行。返り値：{ text, due（控えを勧めるとき true）}
export function backupLine(record, shelf, now = new Date()) {
  if (!record) {
    if (!shelf.length) return { text: '', due: false };
    return { text: '控えを作った記録は、まだありません。下の「控えを作る・戻す」で作っておくと、消えても戻せます。', due: true };
  }
  const made = new Date(record.made);
  const days = daysSince(record.made, now);
  const ago = days === 0 ? '今日' : days === 1 ? '昨日' : `${days}日前`;
  const keys = new Set(record.keys);
  const left = shelf.filter((meta) => !keys.has(keyOf(meta))).length;
  const due = left > 0 || (shelf.length > 0 && days >= REMIND_DAYS);
  return {
    text: `控えを最後に作った日：${made.getFullYear()}年${made.getMonth() + 1}月${made.getDate()}日（${ago}）${left ? `。控えに入っていない PDF が ${left} 本あります` : ''}${due ? '。作り直しをおすすめします' : ''}`,
    due,
  };
}

// 保存したものが、いつ消えるかの1文。
// Safari（iPad・iPhone のブラウザは全部）は、7日さわらないサイトの保存を消す（https://webkit.org/tracking-prevention/）。
// ホーム画面に置いて開いたときは、その決まりの外。ほかのサイトの枠の中では、もっと早く消えることがある
export function lossText({ apple = false, standalone = false, framed = false } = {}) {
  if (!apple || (standalone && !framed)) return 'ブラウザのデータを消すと、本棚も空になります';
  if (framed) return 'ブラウザのデータを消したときのほか、7日使わないだけでも、本棚と書き込みが消えることがあります。このタブの中の本棚は、もっと早く消えることもあります';
  return 'ブラウザのデータを消したときのほか、7日使わないだけでも、本棚と書き込みが消えることがあります';
}

// ---------------------------------------------------------------- 戻す（本棚にあるものは、消さない・書き換えない）

const count = (value) => Object.keys(value).length;
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// 本棚の覚え（meta・notes）の、空いている所だけを、控えの覚え（item）で埋める。
// 返り値：{ patch（meta に足す分。無ければ null）, notes（書き直すしおり・書き込み。無ければ null）, kept（控えと違う中身が本棚にあり、本棚の側を残したか）}
export function fill(meta, notes, item) {
  const pages = Number.isInteger(item.pages) && item.pages > 0 ? item.pages : null;
  const limit = pages ?? Infinity;
  const mine = cleanNotes(notes);
  const theirs = cleanNotes(item.notes, limit);
  const patch = {};
  let kept = false;

  if (!meta.opened) {
    if (Number.isFinite(item.opened) && item.opened > 0) patch.opened = item.opened;
    if (pages && pages !== meta.pages) patch.pages = pages;
    if (Number.isInteger(item.lastPage) && item.lastPage >= 1 && item.lastPage <= limit && item.lastPage !== (meta.lastPage ?? 1)) patch.lastPage = item.lastPage;
  }
  const myTurn = { turn: cleanTurn(meta.turn), turns: cleanTurns(meta.turns, Infinity) };
  const theirTurn = { turn: cleanTurn(item.turn), turns: cleanTurns(item.turns, limit) };
  if (!same(myTurn, theirTurn) && (theirTurn.turn || count(theirTurn.turns))) {
    if (myTurn.turn || count(myTurn.turns)) kept = true;
    else Object.assign(patch, theirTurn);
  }

  let changed = false;
  for (const key of ['marks', 'ink', 'links']) {
    if (!count(theirs[key]) || same(mine[key], theirs[key])) continue;
    if (count(mine[key])) {
      kept = true;
    } else {
      mine[key] = theirs[key];
      changed = true;
    }
  }
  return { patch: count(patch) ? patch : null, notes: changed ? mine : null, kept };
}

// 控えのセットリストのうち、本棚に足すもの。ids：控えの PDF の番号 → 本棚の番号。
// 同じ名前・同じ曲順のものは足さない。名前が同じで曲順が違うものは、名前に「（控え）」を付けて別に足す
export function setsToAdd(mine, theirs, ids) {
  const out = [];
  const all = [...mine];
  let over = 0;
  for (const set of theirs) {
    const items = set.items
      .filter((item) => ids.has(itemId(item)))
      .map((item) => (typeof item === 'number' ? ids.get(item) : { ...item, id: ids.get(item.id) }));
    const copy = `${set.name.slice(0, NAME_MAX - COPY_MARK.length)}${COPY_MARK}`;
    if (all.some((s) => (s.name === set.name || s.name === copy) && same(s.items, items))) continue;
    if (all.length >= MAX_SETS) {
      over += 1;
      continue;
    }
    const row = { name: setName(all.some((s) => s.name === set.name) ? copy : set.name, all.length + 1), items, made: set.made };
    all.push(row);
    out.push(row);
  }
  return { rows: out, over };
}

// 控えを本棚に戻す。store は src/pdf-store.js と同じ形。同じ PDF かどうかは、名前と大きさで見る（store.put と同じ決まり）。
// 途中で止まっても、もう一度同じ控えを戻せば、残りが入る。
// 返り値：{ added（入れた本数）, filled（書き込みなどを足した本数）, kept（違う書き込みなどがあり、本棚の側を残した名前）, failed（戻せなかった名前）, sets, over, touched（覚えを足した PDF の番号）}
export async function restoreBackup(store, blob, backup, { progress = () => {} } = {}) {
  const result = { added: 0, filled: 0, kept: [], failed: [], sets: 0, over: 0, touched: [] };
  const ids = new Map();
  const shelf = await store.list();
  for (const [i, item] of backup.items.entries()) {
    progress(i + 1, backup.items.length);
    try {
      let meta = shelf.find((m) => m.name === item.name && m.size === item.size) ?? null;
      const isNew = !meta;
      if (isNew) {
        const bytes = await readEntry(blob, backup.index.get(item.file));
        if (!bytes) throw new Error('読めません');
        meta = await store.put(item.name, bytes);
        shelf.push(meta);
      }
      ids.set(item.id, meta.id);
      const { patch, notes, kept } = fill(meta, isNew ? null : await store.notesOf(meta.id), item);
      if (notes) await store.saveNotes(meta.id, notes);
      if (patch) await store.update(meta.id, patch);
      if (isNew) result.added += 1;
      else if (notes || patch) result.filled += 1;
      if (notes || patch) result.touched.push(meta.id);
      if (kept) result.kept.push(item.name);
    } catch {
      result.failed.push(item.name);
    }
  }
  const mine = cleanSets(await store.sets(), shelf.map((m) => m.id));
  const { rows, over } = setsToAdd(mine, backup.sets, ids);
  for (const row of rows) await store.saveSet(row);
  result.sets = rows.length;
  result.over = over;
  return result;
}
