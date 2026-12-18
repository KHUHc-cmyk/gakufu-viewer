// 下の再生の帯の計算（src/chords.js）
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { barStarts, chordEvents, chordIndexAt, chordParts, clockText, pitchClass, prevBarTarget, sectionSegments, stripPosition } from '../src/chords.js';

// alphaTab の楽譜の形を、使う所だけまねる。bars は小節ごとの [[tick, コード名], ...]（パートごと）
function fakeScore({ bars = 4, ticks = 3840, tracks = [], sections = {} } = {}) {
  const masterBars = Array.from({ length: bars }, (_, i) => ({
    index: i,
    calculateDuration: () => (typeof ticks === 'function' ? ticks(i) : ticks),
    timeSignatureNumerator: 4,
    section: sections[i] === undefined ? null : { marker: sections[i], text: '' },
  }));
  return {
    masterBars,
    tracks: tracks.map((perBar) => ({
      staves: [{
        bars: masterBars.map((_, b) => ({
          voices: [{ beats: (perBar[b] ?? [[0, null]]).map(([at, name]) => ({ playbackStart: at, chord: name ? { name } : null })) }],
        })),
      }],
    })),
  };
}

test('音名の高さ：シャープ・フラット・全角の記号', () => {
  assert.equal(pitchClass('C'), 0);
  assert.equal(pitchClass('F#'), 6);
  assert.equal(pitchClass('Bb'), 10);
  assert.equal(pitchClass('E♭'), 3);
  assert.equal(pitchClass('Cb'), 11);
  assert.equal(pitchClass('H'), null);
});

test('コード名を根音・残り・ベース音に分ける', () => {
  assert.deepEqual(chordParts('Am7/G'), { root: 'A', rootPc: 9, rest: 'm7', bass: 'G', bassPc: 7 });
  assert.deepEqual(chordParts('F#m7b5'), { root: 'F#', rootPc: 6, rest: 'm7b5', bass: '', bassPc: null });
  assert.deepEqual(chordParts('Bbmaj7'), { root: 'Bb', rootPc: 10, rest: 'maj7', bass: '', bassPc: null });
  assert.equal(chordParts('Eb/Bb').bassPc, 10);
  assert.equal(chordParts('C6/9').bass, ''); // 「/9」はベース音ではない
  assert.equal(chordParts('C6/9').rest, '6/9');
  assert.equal(chordParts('N.C.'), null);
  assert.equal(chordParts(''), null);
});

test('コードの並び：位置の順・同じ位置は先のパート・同じコードが続けば1つ', () => {
  const score = fakeScore({
    tracks: [
      [[[0, 'C']], [[0, 'C']], [[0, 'Am'], [1920, 'F']], [[0, null]]],
      [[[0, 'X']], [[960, 'G']], [[0, 'Dm']], [[0, 'G7']]],
    ],
  });
  assert.deepEqual(chordEvents(score), [
    { bar: 0, at: 0, name: 'C' },
    { bar: 1, at: 960, name: 'G' },
    { bar: 2, at: 0, name: 'Am' },
    { bar: 2, at: 1920, name: 'F' },
    { bar: 3, at: 0, name: 'G7' },
  ]);
});

test('いまのコードの番号', () => {
  const events = [{ bar: 0, at: 0 }, { bar: 2, at: 0 }, { bar: 2, at: 1920 }];
  assert.equal(chordIndexAt(events, 0, 0), 0);
  assert.equal(chordIndexAt(events, 1, 3000), 0);
  assert.equal(chordIndexAt(events, 2, 1919), 1);
  assert.equal(chordIndexAt(events, 2, 1920), 2);
  assert.equal(chordIndexAt([{ bar: 1, at: 0 }], 0, 100), -1);
});

test('帯の位置：小節の長さが違っても、全体の中の割合', () => {
  const score = fakeScore({ bars: 3, ticks: (i) => (i === 1 ? 1920 : 3840) });
  const starts = barStarts(score);
  assert.deepEqual(starts, [0, 3840, 5760, 9600]);
  assert.equal(stripPosition(starts, 0, 0), 0);
  assert.equal(stripPosition(starts, 1, 0.5), 4800 / 9600);
  assert.equal(stripPosition(starts, 2, 1), 1);
  assert.equal(stripPosition([0], 0, 0), 0);
});

test('区間の帯：区間の名前があれば、それで区切る', () => {
  const score = fakeScore({ bars: 12, sections: { 0: 'イントロ', 4: 'Aメロ', 8: 'サビ' } });
  const segs = sectionSegments(score);
  assert.deepEqual(segs.map((s) => [s.from, s.to, s.label]), [[0, 3, 'イントロ'], [4, 7, 'Aメロ'], [8, 11, 'サビ']]);
  assert.ok(Math.abs(segs[0].share - 1 / 3) < 1e-9);
});

test('区間の帯：整える層が拍の文字へ移した名前（sectionLabel）でも区切る', () => {
  const score = fakeScore({ bars: 8 });
  score.masterBars[0].sectionLabel = 'サビ';
  score.masterBars[5].sectionLabel = 'Aメロ';
  assert.deepEqual(sectionSegments(score).map((s) => [s.from, s.to, s.label]), [[0, 4, 'サビ'], [5, 7, 'Aメロ']]);
});

test('区間の帯：最初の小節に名前が無くても、頭から始める', () => {
  const segs = sectionSegments(fakeScore({ bars: 6, sections: { 2: 'A' } }));
  assert.deepEqual(segs.map((s) => [s.from, s.to, s.label]), [[0, 1, ''], [2, 5, 'A']]);
});

test('区間の帯：名前が無ければ4小節ずつ。長い曲は区切りが16までになるよう広げる', () => {
  assert.deepEqual(sectionSegments(fakeScore({ bars: 10 })).map((s) => [s.from, s.to, s.label]), [[0, 3, '1'], [4, 7, '5'], [8, 9, '9']]);
  const long = sectionSegments(fakeScore({ bars: 100 }));
  assert.ok(long.length <= 16, String(long.length));
  assert.equal(long[1].from % 4, 0);
  assert.equal(long[long.length - 1].to, 99);
  assert.deepEqual(sectionSegments(fakeScore({ bars: 0 })), []);
});

test('前の小節：頭から1拍の中なら1つ前、それより後ろならその小節の頭', () => {
  assert.equal(prevBarTarget(5, 0.1, 4), 4);
  assert.equal(prevBarTarget(5, 0.3, 4), 5);
  assert.equal(prevBarTarget(0, 0, 4), 0);
  assert.equal(prevBarTarget(3, 0.2, 3), 2);
});

test('時間の字', () => {
  assert.equal(clockText(0), '0:00');
  assert.equal(clockText(5400), '0:05');
  assert.equal(clockText(150000), '2:30');
  assert.equal(clockText(-1), '0:00');
});
