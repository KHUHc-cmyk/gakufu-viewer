// 移調：MusicXML の中身を、半音 n つぶん動かす（整える層の最初に通す）。
//
// 変えるもの：音の高さ・調号・コード名・TAB の弦の高さ。
// TAB の数字（弦とフレット）は変えない。上げるときはカポ、下げるときは弦を下げるのと同じで、押さえ方はもとのまま。
// 音の名前は「5度の並び」の上で動かす（調号の動きと同じだけ動かすと、臨時記号の付き方がもとの楽譜と同じになる）。
import { elementChildren, firstChild } from './prepare.js';

export const MAX_SEMITONES = 6;

const SEMITONES = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const FIFTHS = ['F', 'C', 'G', 'D', 'A', 'E', 'B']; // 5度の並び（F が -1、C が 0）
const CHROMATIC = [['C', 0], ['C', 1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];

/** 使える値（-6〜+6 の整数）にする */
export function clampSemitones(n) {
  const v = Math.round(Number(n));
  return Number.isFinite(v) ? Math.min(Math.max(v, -MAX_SEMITONES), MAX_SEMITONES) : 0;
}

/** 調号（♯の数。♭は負）を半音 n つ動かす。記号の少ないほうを選ぶ（6つずつで同じときは、もとが♭なら♭） */
export function transposeFifths(fifths, n) {
  const k = (((fifths + 7 * n) % 12) + 12) % 12;
  if (k === 6) return fifths < 0 ? -6 : 6;
  return k > 6 ? k - 12 : k;
}

/** 音の名前を、5度の並びの上で delta だけ動かす。simple なら、Cb・Fb・E#・B# も、ふつうの名前にする（コード名用） */
export function moveName(step, alter, delta, simple = false) {
  const at = FIFTHS.indexOf(step) - 1 + 7 * alter + delta;
  const name = (p) => ({ step: FIFTHS[(((p + 1) % 7) + 7) % 7], alter: Math.floor((p + 1) / 7) });
  let r = name(at);
  const odd = simple && ['Cb', 'Fb', 'E#', 'B#'].includes(r.step + (r.alter === 1 ? '#' : r.alter === -1 ? 'b' : ''));
  if (r.alter >= 2 || (odd && r.alter === 1)) r = name(at - 12);
  else if (r.alter <= -2 || (odd && r.alter === -1)) r = name(at + 12);
  return r;
}

const numberIn = (el, name, fallback = 0) => {
  const c = firstChild(el, name);
  const v = c ? Number.parseFloat(c.textContent) : NaN;
  return Number.isFinite(v) ? v : fallback;
};

function setText(doc, el, name, value, before = null) {
  let c = firstChild(el, name);
  if (value === null) {
    if (c) el.removeChild(c);
    return;
  }
  if (!c) {
    c = doc.createElement(name);
    el.insertBefore(c, before);
  }
  while (c.firstChild) c.removeChild(c.firstChild);
  c.appendChild(doc.createTextNode(String(value)));
}

/** <○-step>・<○-alter>・<○-octave> の3つで書かれた高さ（pre は '' か 'tuning-'）を、半音の番号で返す */
function midiOf(el, pre) {
  const step = firstChild(el, `${pre}step`)?.textContent.trim();
  if (!(step in SEMITONES)) return null;
  return SEMITONES[step] + numberIn(el, `${pre}alter`) + 12 * (numberIn(el, `${pre}octave`) + 1);
}

function setName(doc, el, pre, { step, alter }, octave = null) {
  setText(doc, el, `${pre}step`, step);
  const stepEl = firstChild(el, `${pre}step`);
  setText(doc, el, `${pre}alter`, alter || null, stepEl.nextSibling);
  if (octave !== null) setText(doc, el, `${pre}octave`, octave);
}

function movePitch(doc, pitch, n, delta) {
  const midi = midiOf(pitch, '');
  if (midi === null) return;
  const whole = Math.round(midi);
  const name = moveName(firstChild(pitch, 'step').textContent.trim(), Math.round(numberIn(pitch, 'alter')), delta);
  const octave = Math.round((whole + n - SEMITONES[name.step] - name.alter) / 12) - 1;
  setName(doc, pitch, '', { step: name.step, alter: name.alter + (midi - whole) }, octave); // 4分音のずれは、そのまま残す
}

function moveTuning(doc, details, n, info) {
  const strings = elementChildren(details).filter((c) => c.nodeName === 'staff-tuning');
  if (!strings.length) return;
  // もとからカポの付いた楽譜では、カポの位置で受ける（足りない分だけ、弦を下げる）
  const capo = numberIn(details, 'capo');
  if (!info.fretted) info.capo = capo + n;
  info.fretted = true;
  const left = capo > 0 ? Math.min(0, capo + n) : n;
  if (capo > 0) setText(doc, details, 'capo', Math.max(0, capo + n));
  for (const s of strings) {
    const midi = midiOf(s, 'tuning-');
    if (midi === null) continue;
    const to = Math.round(midi) + left;
    const [step, alter] = CHROMATIC[((to % 12) + 12) % 12];
    setName(doc, s, 'tuning-', { step, alter }, Math.floor(to / 12) - 1);
  }
}

/** ドラム（MIDI の 10 チャンネル）のパートの id */
function drumParts(root) {
  const ids = new Set();
  const list = firstChild(root, 'part-list');
  for (const sp of list ? elementChildren(list) : []) {
    if (sp.nodeName !== 'score-part') continue;
    const inst = firstChild(sp, 'midi-instrument');
    if (inst && numberIn(inst, 'midi-channel') === 10) ids.add(sp.getAttribute('id'));
  }
  return ids;
}

/**
 * 読み込んだ MusicXML を、その場で書き換える。
 * 返り値：{ able, semitones, fretted, capo }
 *  able … 移調できる形（score-partwise）か／fretted … TAB のある楽譜か
 *  capo … 正なら、その数のカポ。負なら、全部の弦を半音その数だけ下げる
 */
export function transposeDocument(doc, n) {
  const root = doc.documentElement;
  const info = { able: root.nodeName === 'score-partwise', semitones: n, fretted: false, capo: 0 };
  if (!info.able || n === 0) return info;
  const drums = drumParts(root);
  for (const part of elementChildren(root)) {
    if (part.nodeName !== 'part' || drums.has(part.getAttribute('id'))) continue;
    let delta = transposeFifths(0, n); // 調号が書かれていない間は、ハ長調とみなす
    for (const measure of elementChildren(part)) {
      for (const el of elementChildren(measure)) {
        if (el.nodeName === 'attributes') {
          for (const c of elementChildren(el)) {
            if (c.nodeName === 'key' && firstChild(c, 'fifths')) {
              const before = numberIn(c, 'fifths');
              const after = transposeFifths(before, n);
              delta = after - before;
              setText(doc, c, 'fifths', after);
              setText(doc, c, 'cancel', null);
            } else if (c.nodeName === 'staff-details') {
              moveTuning(doc, c, n, info);
            }
          }
        } else if (el.nodeName === 'harmony') {
          for (const name of ['root', 'bass']) {
            const c = firstChild(el, name);
            const step = c && firstChild(c, `${name}-step`)?.textContent.trim();
            if (!(step in SEMITONES)) continue;
            setName(doc, c, `${name}-`, moveName(step, Math.round(numberIn(c, `${name}-alter`)), delta, true));
          }
        } else if (el.nodeName === 'note') {
          const pitch = firstChild(el, 'pitch');
          if (!pitch) continue;
          movePitch(doc, pitch, n, delta);
          setText(doc, el, 'accidental', null); // 臨時記号は、調号と音から alphaTab が付ける
        }
      }
    }
  }
  return info;
}

/** 弾く人への知らせ（例：「カポ2」「全部の弦を半音2つ下げる」）。TAB の無い楽譜・移調していない楽譜では空 */
export function capoText(info) {
  if (!info || !info.fretted || info.semitones === 0) return '';
  if (info.capo === 0) return 'カポなし'; // もとがカポつきの楽譜だけ
  return info.capo > 0 ? `カポ${info.capo}` : `全部の弦を半音${-info.capo}つ下げる`;
}

/** 画面に出す数（+2・0・-3） */
export function semitoneText(n) {
  return n > 0 ? `+${n}` : String(n);
}
