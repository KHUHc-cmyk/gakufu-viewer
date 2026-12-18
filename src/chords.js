// 画面の下の再生の帯（2026-12-18。ChordTube の並べ方に寄せた）で使う計算。画面には触らない（Node のテストで確かめる）。
// 「現在」と「次」のコード・区間の帯・帯の上の位置・前と次の小節。

const LETTER_PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARPS = '#♯';
const FLATS = 'b♭';

/** 音名（C・F#・Bb など）の高さ 0〜11。読めなければ null */
export function pitchClass(text) {
  const t = String(text ?? '');
  if (!(t.charAt(0) in LETTER_PC)) return null;
  let pc = LETTER_PC[t.charAt(0)];
  for (const c of t.slice(1)) {
    if (SHARPS.includes(c)) pc += 1;
    else if (FLATS.includes(c)) pc -= 1;
    else return null;
  }
  return ((pc % 12) + 12) % 12;
}

/** 根音の長さ（C=1・F#=2・Bb=2）。根音で始まらなければ 0 */
function rootLength(text) {
  if (!(text.charAt(0) in LETTER_PC)) return 0;
  let n = 1;
  while (n < text.length && (SHARPS.includes(text.charAt(n)) || FLATS.includes(text.charAt(n)))) n++;
  return n;
}

/**
 * コード名を「根音・残り・ベース音」に分ける（根音とベース音に、音ごとの色を付けるため）。
 * 例 Am7/G → { root: 'A', rootPc: 9, rest: 'm7', bass: 'G', bassPc: 7 }。根音で始まらない（N.C. など）ときは null
 */
export function chordParts(name) {
  const text = String(name ?? '').trim();
  const n = rootLength(text);
  if (!n) return null;
  let rest = text.slice(n);
  let bass = '';
  const slash = rest.lastIndexOf('/');
  if (slash >= 0) {
    const tail = rest.slice(slash + 1);
    if (tail && rootLength(tail) === tail.length) {
      bass = tail;
      rest = rest.slice(0, slash);
    }
  }
  return {
    root: text.slice(0, n),
    rootPc: pitchClass(text.slice(0, n)),
    rest,
    bass,
    bassPc: bass ? pitchClass(bass) : null,
  };
}

/**
 * 楽譜のコード名を、出てくる順に並べる：[{ bar（小節の番号・0 始まり）, at（小節の頭からの tick）, name }]。
 * どのパートのコード名でもよい（同じ位置に2つあれば、先のパート）。同じコードが続くときは1つにまとめる。
 */
export function chordEvents(score) {
  const events = [];
  const bars = score?.masterBars ?? [];
  for (let b = 0; b < bars.length; b++) {
    const seen = new Map(); // at → name
    for (const track of score.tracks) {
      for (const staff of track.staves) {
        const bar = staff.bars[b];
        if (!bar) continue;
        for (const voice of bar.voices) {
          for (const beat of voice.beats) {
            const name = beat.chord?.name?.trim();
            if (name && !seen.has(beat.playbackStart)) seen.set(beat.playbackStart, name);
          }
        }
      }
    }
    for (const [at, name] of [...seen].sort((x, y) => x[0] - y[0])) {
      const last = events[events.length - 1];
      if (!last || last.name !== name) events.push({ bar: b, at, name });
    }
  }
  return events;
}

/** いま鳴っているコードの番号（bar 小節目の、頭から tick の所）。まだコードが出ていなければ -1 */
export function chordIndexAt(events, bar, tick) {
  let found = -1;
  for (let i = 0; i < events.length; i++) {
    const e = events[i];
    if (e.bar < bar || (e.bar === bar && e.at <= tick)) found = i;
    else break;
  }
  return found;
}

/** 小節の頭の位置（tick。くり返し記号は数えない）。最後に全体の長さを足して、小節の数＋1 個 */
export function barStarts(score) {
  const starts = [0];
  for (const mb of score?.masterBars ?? []) starts.push(starts[starts.length - 1] + mb.calculateDuration());
  return starts;
}

/** 帯の上の位置（0〜1）：bar 小節目の、fraction（0〜1）の所 */
export function stripPosition(starts, bar, fraction) {
  const total = starts[starts.length - 1];
  if (!total || bar < 0) return 0;
  const i = Math.min(bar, starts.length - 2);
  const at = starts[i] + Math.min(Math.max(fraction, 0), 1) * (starts[i + 1] - starts[i]);
  return Math.min(at / total, 1);
}

/**
 * 区間の帯の区切り：[{ from, to（小節の番号・0 始まり・両端を含む）, label, share（全体の中の割合） }]。
 * 楽譜に区間の名前（MusicXML の rehearsal。Aメロ・サビなど）があれば、それで区切る。
 * 無ければ、小節の番号で区切る（4小節ずつ。区切りが 16 を越える長い曲は、4 の倍数で広げる）。
 */
export function sectionSegments(score) {
  const bars = score?.masterBars ?? [];
  const n = bars.length;
  if (!n) return [];
  const starts = barStarts(score);
  const segs = [];
  // 整える層（prepare.js）は、重なりを避けて練習番号を拍の文字へ移し、名前を sectionLabel に残す
  const labelOf = (mb) => (mb.section ? (mb.section.marker || mb.section.text || '').trim() : mb.sectionLabel);
  if (bars.some((mb) => labelOf(mb) !== undefined && labelOf(mb) !== null)) {
    bars.forEach((mb, i) => {
      const label = labelOf(mb);
      if (i === 0 || (label !== undefined && label !== null)) segs.push({ from: i, label: label ?? '' });
    });
  } else {
    const size = Math.max(4, Math.ceil(n / 16 / 4) * 4);
    for (let i = 0; i < n; i += size) segs.push({ from: i, label: String(i + 1) });
  }
  const total = starts[n] || 1;
  segs.forEach((s, k) => {
    s.to = (k + 1 < segs.length ? segs[k + 1].from : n) - 1;
    s.share = (starts[s.to + 1] - starts[s.from]) / total;
  });
  return segs;
}

/**
 * 「前の小節」で移る小節：小節の頭から1拍の中なら1つ前、それより後ろならその小節の頭（音楽の再生と同じ。コード進行練習補助の帯と同じ決まり）。
 * beats は、いまの小節の拍の数。fraction は、小節の中の位置（0〜1）
 */
export function prevBarTarget(bar, fraction, beats) {
  if (bar <= 0) return 0;
  return fraction * Math.max(beats, 1) < 1 ? bar - 1 : bar;
}

/** 秒を「分:秒」に（0:05・2:30） */
export function clockText(ms) {
  const s = Math.max(0, Math.round((Number(ms) || 0) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
