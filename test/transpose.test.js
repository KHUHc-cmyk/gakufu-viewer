// 移調（src/transpose.js）のテスト
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { load, readText, eachNote, alphaTab } from './helpers.js';
import { transposeFifths, moveName, clampSemitones, capoText, semitoneText } from '../src/transpose.js';

const ALL = [-6, -5, -4, -3, -2, -1, 1, 2, 3, 4, 5, 6];
const notesOf = (r) => r.score.tracks.flatMap((t) => t.staves.flatMap((s) => [...eachNote(s)].map(({ note }) => ({ value: note.realValue, string: note.string, fret: note.fret, drum: s.isPercussion }))));
const chordsOf = (r) => r.score.tracks.flatMap((t) => t.staves.flatMap((s) => s.bars.flatMap((b) => b.voices.flatMap((v) => v.beats.filter((x) => x.chordId).map((x) => s.chords.get(x.chordId).name)))));
const keyOf = (r) => r.score.tracks[0].staves[0].bars[0].keySignature;

function midiKeys(r) {
  const file = new alphaTab.midi.MidiFile();
  new alphaTab.midi.MidiFileGenerator(r.score, r.settings, new alphaTab.midi.AlphaSynthMidiFileHandler(file)).generate();
  return file.events.filter((e) => e.type === alphaTab.midi.MidiEventType.NoteOn && !e.isMetronome).map((e) => e.noteKey);
}

const part = (id, body) => `<part id="${id}">${body}</part>`;
const score = (parts, list = '<score-part id="P1"><part-name>a</part-name></score-part>') => `<score-partwise version="4.0"><part-list>${list}</part-list>${parts}</score-partwise>`;
const note = (pitch, rest = '') => `<note>${pitch}<duration>4</duration><voice>1</voice><type>whole</type>${rest}</note>`;
const pitch = (step, alter, octave) => `<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${octave}</octave></pitch>`;
const attrs = (fifths, more = '') => `<attributes><divisions>1</divisions><key><fifths>${fifths}</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef>${more}</attributes>`;
const harmony = (root, alter, kind, bass = '') => `<harmony><root><root-step>${root}</root-step>${alter ? `<root-alter>${alter}</root-alter>` : ''}</root><kind>${kind}</kind>${bass ? `<bass><bass-step>${bass}</bass-step></bass>` : ''}</harmony>`;

for (const file of ['samples/aura_lea_jazz.musicxml', 'samples/jingle_bells_pop.musicxml', 'test/fixtures/scale_guitar_tab_extras.musicxml']) {
  test(`${file}：-6〜+6 で、五線の音も鳴る音も全部その数だけ動き、TAB の数字と奏法は変わらない`, async () => {
    const text = readText(file);
    const before = await load(text);
    const a = notesOf(before);
    const am = midiKeys(before);
    assert.ok(a.length > 0 && am.length > 0);
    for (const n of ALL) {
      const after = await load(text, n);
      assert.deepEqual(notesOf(after), a.map((x) => ({ ...x, value: x.value + n })), `半音 ${n}`);
      assert.deepEqual(midiKeys(after), am.map((v) => v + n), `半音 ${n} の MIDI`);
      assert.deepEqual(after.applied, before.applied);
      assert.equal(chordsOf(after).length, chordsOf(before).length);
      assert.equal(keyOf(after), transposeFifths(keyOf(before), n));
      assert.equal(after.transpose.fretted, true);
      assert.equal(after.transpose.capo, n);
      assert.equal(after.score.stylesheet.globalDisplayTuning, false);
    }
  });
}

test('0 のときは、いままでと同じ（弦の音名の表示も変えない）', async () => {
  const r = await load(readText('samples/aura_lea_jazz.musicxml'));
  assert.deepEqual(r.transpose, { able: true, semitones: 0, fretted: false, capo: 0 });
  assert.equal(r.score.stylesheet.globalDisplayTuning, true);
});

test('コード名：Aura Lea を +2 すると、A の曲が B の曲になる', async () => {
  const text = readText('samples/aura_lea_jazz.musicxml');
  const names = async (n) => [...new Set(chordsOf(await load(text, n)))];
  assert.deepEqual(await names(0), ['A', 'Bb7', 'B7', 'E7', 'C#7', 'F#m', 'Eb7', 'D', 'Db7', 'C7']);
  assert.deepEqual(await names(2), ['B', 'C7', 'C#7', 'F#7', 'D#7', 'G#m', 'F7', 'E', 'Eb7', 'D7']);
  // Cb7・Fb7 は出さずに、B7・E7 にする
  const bad = /^[A-G](##|bb)|^(Cb|Fb|E#|B#)/;
  for (const n of ALL) for (const c of await names(n)) assert.doesNotMatch(c, bad, `半音 ${n}`);
});

test('分数コードは、ベース音もいっしょに動く', async () => {
  const xml = score(part('P1', `<measure number="1">${attrs(0)}${harmony('C', 0, 'major', 'E')}${note(pitch('C', 0, 4))}</measure>`));
  assert.deepEqual(chordsOf(await load(xml, 2)), ['D/F#']);
  assert.deepEqual(chordsOf(await load(xml, -2)), ['Bb/D']);
});

test('TAB の無い楽譜：音が動き、カポの知らせは出ない。オクターブの境も正しい', async () => {
  const xml = score(part('P1', `<measure number="1">${attrs(0)}${note(pitch('B', 0, 3))}</measure><measure number="2">${note(pitch('C', 0, 4))}</measure>`));
  assert.deepEqual(notesOf(await load(xml)).map((x) => x.value), [59, 60]);
  for (const n of ALL) {
    const r = await load(xml, n);
    assert.deepEqual(notesOf(r).map((x) => x.value), [59 + n, 60 + n], `半音 ${n}`);
    assert.equal(capoText(r.transpose), '');
  }
});

test('途中で調が変わる楽譜：それぞれの調号が動く', async () => {
  const xml = score(part('P1', `<measure number="1">${attrs(0)}${note(pitch('C', 0, 4))}</measure><measure number="2"><attributes><key><fifths>-3</fifths></key></attributes>${note(pitch('E', -1, 4))}</measure>`));
  const r = await load(xml, 2);
  assert.deepEqual(r.score.tracks[0].staves[0].bars.map((b) => b.keySignature), [2, -1]);
  assert.deepEqual(notesOf(r).map((x) => x.value), [62, 65]);
});

test('ドラムのパートは動かさない', async () => {
  const list = '<score-part id="P1"><part-name>a</part-name></score-part><score-part id="P2"><part-name>d</part-name><midi-instrument id="P2-I1"><midi-channel>10</midi-channel></midi-instrument></score-part>';
  const m = `<measure number="1">${attrs(0)}${note(pitch('C', 0, 4))}</measure>`;
  const { transposeDocument } = await import('../src/transpose.js');
  const { env } = await import('./helpers.js');
  const doc = new env.DOMParser().parseFromString(score(part('P1', m) + part('P2', m), list), 'application/xml');
  transposeDocument(doc, 2);
  const steps = [...Array.from(doc.getElementsByTagName('step'))].map((e) => e.textContent);
  assert.deepEqual(steps, ['D', 'C']);
});

test('もとからカポ2の楽譜：カポの位置で受け、足りない分は弦を下げる', async () => {
  const tuning = [['E', 2], ['A', 2], ['D', 3], ['G', 3], ['B', 3], ['E', 4]].map(([s, o], i) => `<staff-tuning line="${i + 1}"><tuning-step>${s}</tuning-step><tuning-octave>${o}</tuning-octave></staff-tuning>`).join('');
  const xml = score(part('P1', `<measure number="1">${attrs(0, `<staff-details><staff-lines>6</staff-lines>${tuning}<capo>2</capo></staff-details>`)}${note(pitch('D', 0, 3), '<notations><technical><string>4</string><fret>0</fret></technical></notations>')}</measure>`));
  const base = notesOf(await load(xml))[0].value;
  for (const [n, text] of [[1, 'カポ3'], [-1, 'カポ1'], [-2, 'カポなし'], [-3, '全部の弦を半音1つ下げる']]) {
    const r = await load(xml, n);
    assert.equal(notesOf(r)[0].value, base + n, `半音 ${n}`);
    assert.equal(capoText(r.transpose), text);
  }
});

test('整える層を通さないもの（MusicXML でないもの）は、移調できないと返す', async () => {
  const { loadScore } = await import('../src/load.js');
  const fake = { importer: { ScoreLoader: { loadScoreFromBytes: () => ({}) } } };
  const r = await loadScore(fake, new Uint8Array([1, 2, 3]), null, globalThis, 2);
  assert.equal(r.transpose.able, false);
  assert.equal(r.transpose.semitones, 0);
});

test('調号・音名・値の計算', () => {
  assert.equal(transposeFifths(3, 2), 5);
  assert.equal(transposeFifths(3, -3), 6);
  assert.equal(transposeFifths(-3, 3), -6);
  assert.equal(transposeFifths(0, 1), -5);
  assert.deepEqual(moveName('F', 1, 2), { step: 'G', alter: 1 });
  assert.deepEqual(moveName('B', -1, -5), { step: 'C', alter: -1 });
  assert.deepEqual(moveName('B', -1, -5, true), { step: 'B', alter: 0 });
  assert.deepEqual([9, -9, 2.4, '3', null, 'x', undefined].map(clampSemitones), [6, -6, 2, 3, 0, 0, 0]);
  assert.deepEqual([2, 0, -3].map(semitoneText), ['+2', '0', '-3']);
  assert.equal(capoText({ fretted: true, semitones: 2, capo: 2 }), 'カポ2');
  assert.equal(capoText({ fretted: true, semitones: -2, capo: -2 }), '全部の弦を半音2つ下げる');
  assert.equal(capoText(null), '');
});
