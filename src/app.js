// 楽譜ビューアの画面。楽譜はブラウザの中で読むだけで、外へは送らない。
import * as alphaTab from '../vendor/alphatab/alphaTab.mjs';
import { loadScore } from './load.js';
import { readIncoming, safeBackUrl } from './incoming.js';
import * as store from './mxml-store.js';
import { MAX_SEMITONES, clampSemitones, capoText, semitoneText } from './transpose.js';
import { findInShelf } from './pdf-shelf.js';
import { barStarts, chordEvents, chordIndexAt, chordParts, clockText, prevBarTarget, sectionSegments, stripPosition } from './chords.js';

const $ = (id) => document.getElementById(id);
const el = {
  file: $('file'),
  back: $('back'),
  toPdf: $('to-pdf'),
  scores: $('scores'),
  fileGroup: $('file-group'),
  status: $('status'),
  play: $('play'),
  stop: $('stop'),
  tempo: $('tempo'),
  tempoOut: $('tempo-out'),
  loop: $('loop'),
  loopFrom: $('loop-from'),
  loopTo: $('loop-to'),
  loopFromHere: $('loop-from-here'),
  loopToHere: $('loop-to-here'),
  metronome: $('metronome'),
  countin: $('countin'),
  transposeDown: $('transpose-down'),
  transposeOut: $('transpose-out'),
  transposeUp: $('transpose-up'),
  capo: $('capo'),
  zoom: $('zoom'),
  parts: $('parts'),
  partButtons: $('part-buttons'),
  partsAll: $('parts-all'),
  position: $('position'),
  score: $('score'),
  offline: $('offline'),
  shelfOpen: $('shelf-open'),
  shelf: $('shelf'),
  shelfClose: $('shelf-close'),
  shelfNote: $('shelf-note'),
  shelfAdd: $('shelf-add'),
  shelfTools: $('shelf-tools'),
  shelfFind: $('shelf-find'),
  shelfOrder: $('shelf-order'),
  shelfList: $('shelf-list'),
  slotButtons: [...document.querySelectorAll('.slot-btn')],
  slotSelects: [...document.querySelectorAll('.slot select')],
  // 下の再生の帯
  dock: $('dock'),
  pnow: $('pnow'),
  chordNow: $('chord-now'),
  chordNext: $('chord-next'),
  beats: $('pbeats'),
  strip: $('pstrip'),
  fill: $('pfill'),
  head: $('phead'),
  time: $('ptime'),
  prevBar: $('prev-bar'),
  nextBar: $('next-bar'),
  loopBtn: $('loop-btn'),
  followBtn: $('follow-btn'),
  // 帯のアイコンと、押すと開く小さい欄（2026-12-18 に上の欄から移した）
  metroBtn: $('metro-btn'),
  speedBtn: $('speed-btn'),
  volumeBtn: $('volume-btn'),
  keyBtn: $('key-btn'),
  loopBadge: $('loop-badge'),
  speedBadge: $('speed-badge'),
  volumeBadge: $('volume-badge'),
  keyBadge: $('key-badge'),
  tempoDown: $('tempo-down'),
  tempoUp: $('tempo-up'),
  volume: $('volume'),
  volumeOut: $('volume-out'),
  toast: $('toast'),
  pops: [...document.querySelectorAll('.ppop')],
  popButtons: [...document.querySelectorAll('.ptools [aria-controls]')],
};

const PlayerState = alphaTab.synth.PlayerState;
const params = new URLSearchParams(location.search);

// iPad の消音モードでも Web Audio の音が出るようにする（Safari 16.4 以降）
try {
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
} catch {
  // 対応していない端末では何もしない
}

// ---------------------------------------------------------------- 設定を覚える（この端末の中だけ）

const SETTINGS_KEY = 'gakufu-viewer:settings';

let backUrl = null; // コード進行練習補助へ戻る URL（受け取ったときに覚える。リポジトリには書かない）

function setBackUrl(url) {
  backUrl = url;
  el.back.hidden = !url;
  if (url) el.back.href = url;
  else el.back.removeAttribute('href');
}

/** 帯の入り切りのボタン（くり返し・画面を追う） */
function setToggle(button, on) {
  button.classList.toggle('on', on);
  button.setAttribute('aria-pressed', String(on));
}
const isOn = (button) => button.getAttribute('aria-pressed') === 'true';

function loadSettings() {
  try {
    const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY));
    return saved && typeof saved === 'object' ? saved : {};
  } catch {
    return {}; // プライベートブラウズなどでは覚えない
  }
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify({
      tempo: Number(el.tempo.value),
      volume: Number(el.volume.value),
      metronome: el.metronome.checked,
      countin: el.countin.checked,
      loop: el.loop.checked,
      follow: isOn(el.followBtn),
      zoom: el.zoom.value,
      shelfOrder: el.shelfOrder.value,
      backUrl,
    }));
  } catch {
    // 覚えられなくても、そのまま使える
  }
}

{
  const saved = loadSettings();
  if (Number.isFinite(saved.tempo)) el.tempo.value = String(saved.tempo);
  el.tempoOut.textContent = `${el.tempo.value}%`;
  if (Number.isFinite(saved.volume)) el.volume.value = String(saved.volume);
  el.metronome.checked = saved.metronome === true;
  el.countin.checked = saved.countin === true;
  el.loop.checked = saved.loop === true; // 範囲は覚えない（楽譜を開くたびに、曲の全部に戻る）
  setToggle(el.loopBtn, el.loop.checked);
  setToggle(el.followBtn, saved.follow !== false); // はじめは、鳴っている所へ画面を動かす（今までと同じ）
  if ([...el.zoom.options].some((o) => o.value === saved.zoom)) el.zoom.value = saved.zoom;
  if ([...el.shelfOrder.options].some((o) => o.value === saved.shelfOrder)) el.shelfOrder.value = saved.shelfOrder;
  setBackUrl(safeBackUrl(saved.backUrl));
}

// ---------------------------------------------------------------- 明暗

function themeColors() {
  const dark = window.pageTheme.isDark(); // src/theme.js
  const ink = dark ? '#f2f2f7' : '#1d1d1f';
  const sub = dark ? '#8e8e93' : '#6e6e73';
  return {
    mainGlyphColor: ink,
    secondaryGlyphColor: ink, // 2つ目以降の声部も薄くしない
    scoreInfoColor: ink,
    staffLineColor: sub,
    barSeparatorColor: sub,
    barNumberColor: sub,
  };
}

function applyTheme() {
  const res = api.settings.display.resources;
  for (const [key, value] of Object.entries(themeColors())) res[key] = alphaTab.model.Color.fromJson(value);
  api.updateSettings();
  if (state.score) api.render();
}

// ---------------------------------------------------------------- alphaTab

const api = new alphaTab.AlphaTabApi(el.score, {
  core: {
    fontDirectory: new URL('../vendor/alphatab/font/', import.meta.url).href,
    useWorkers: true,
  },
  display: {
    layoutMode: alphaTab.LayoutMode.Page,
    scale: Number(el.zoom.value),
    resources: themeColors(),
  },
  player: {
    playerMode: alphaTab.PlayerMode.EnabledSynthesizer,
    soundFont: new URL('../vendor/alphatab/soundfont/sonivox.sf2', import.meta.url).href,
    outputMode: params.get('out') === 'sp'
      ? alphaTab.PlayerOutputMode.WebAudioScriptProcessor
      : alphaTab.PlayerOutputMode.WebAudioAudioWorklets,
    enableCursor: true,
    enableUserInteraction: false, // 小節タップは自前で扱う
    scrollElement: document.scrollingElement,
    scrollMode: isOn(el.followBtn) ? alphaTab.ScrollMode.Continuous : alphaTab.ScrollMode.Off,
    scrollOffsetY: -24, // 上に貼り付く欄は無い（2026-12-18）。段の上を少しあける
  },
});

const state = {
  score: null,
  title: '',
  files: new Map(), // id → { name, bytes, shelfId（本棚の番号。本棚に無ければ null）, semitones（移調）, able（移調できる形か。読むまでは null） }
  nextFileId: 1,
  playerReady: false, // 音源と、いまの楽譜の MIDI の両方がそろった
  readyScore: null, // 最後に MIDI がそろった楽譜（alphaTab のモデル）
  soundFontLoaded: false,
  scoreStatus: '',
  loadToken: 0,
  notice: '', // 次に開いた楽譜の名前の前に、1回だけ出す知らせ
  cache: new Map(), // id → 読み込んだ結果（聴き比べで行き来するとき、読み直さない）
  slots: { A: null, B: null, C: null },
  activeSlot: 'A',
  restored: null, // ページを開いたときに、本棚から自動で開いた楽譜の id
  shelf: [], // 最後に読んだ、本棚の一覧
  pendingPosition: null, // 切り替えの後に戻す位置 { barIndex, fraction, wasPlaying }
  placed: false, // いまの楽譜に、くり返しの範囲と位置を付け終えた
  currentBar: 0, // いまいる小節（0 始まり）。「ここから」「ここまで」で使う
  mutedParts: new Set(), // 鳴らさないパートの名前（楽譜を切り替えても、同じ名前のパートは鳴らさないまま）
};

window.__app = { api, state }; // 画面のテスト用

// ---------------------------------------------------------------- 表示の更新

function setStatus(text) {
  el.status.textContent = text;
}

function isPlaying() {
  return api.playerState === PlayerState.Playing;
}

function refreshButtons() {
  const ready = !!state.score && state.playerReady;
  el.play.disabled = !ready;
  el.stop.disabled = !ready;
  el.prevBar.disabled = !ready;
  el.nextBar.disabled = !ready;
  const playing = ready && isPlaying();
  const label = playing ? '一時停止' : '再生';
  el.play.querySelector('.vh').textContent = label; // 丸いボタンは絵だけ。読み上げとテストは、この字を見る
  el.play.title = label;
  el.play.dataset.state = playing ? 'playing' : 'stopped';
  paintBand();
}

function barCount() {
  return state.score ? state.score.masterBars.length : 0;
}

function showPosition(barIndex) {
  state.currentBar = barIndex;
  // 「小節」の字は、せまい画面では隠す（style.css の .pos-word）。読み上げとテストは、字のまま「小節 3 / 18」
  const word = document.createElement('span');
  word.className = 'pos-word';
  word.textContent = '小節 ';
  el.position.replaceChildren(word, `${barIndex + 1} / ${barCount()}`);
}

/** うまくいかなかった知らせは、ページの頭の文に加えて、帯の上にもしばらく出す（頭はスクロールで見えないことがある） */
let toastTimer = 0;
function showError(text) {
  setStatus(text);
  el.toast.textContent = text;
  el.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    el.toast.hidden = true;
  }, 6000);
}
el.toast.addEventListener('click', () => {
  el.toast.hidden = true;
});

// ---------------------------------------------------------------- 帯のアイコンで開く小さい欄（同時に開くのは1つ）

/** その欄を開く（null なら、全部閉じる）。同じアイコンをもう一度押すと閉じる */
function openPop(id) {
  for (const pop of el.pops) pop.hidden = pop.id !== id;
  for (const b of el.popButtons) b.setAttribute('aria-expanded', String(b.getAttribute('aria-controls') === id));
}
for (const b of el.popButtons) {
  b.addEventListener('click', () => {
    const id = b.getAttribute('aria-controls');
    openPop($(id).hidden ? id : null);
  });
}
// 帯の外（楽譜・ページの頭）を押すと閉じる。帯の中（再生のボタンなど）を押しても、開いたまま
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('#dock')) openPop(null);
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') openPop(null);
});
window.__app.reveal = (selector) => { // 画面のテスト用：その欄の中の物を押す前に、欄を開く
  const pop = document.querySelector(selector)?.closest('.ppop');
  if (pop && pop.hidden) openPop(pop.id);
};

/** アイコンの色と小さい数字を、いまの設定に合わせる（ふつうと違う設定のアイコンだけ色が付く） */
function paintTools() {
  setToggle(el.loopBtn, el.loop.checked);
  const from = Number(el.loopFrom.value);
  const to = Number(el.loopTo.value);
  el.loopBadge.textContent = el.loop.checked && state.score && !(from === 1 && to === barCount()) ? `${Math.min(from, to)}–${Math.max(from, to)}` : '';
  setToggle(el.metroBtn, el.metronome.checked || el.countin.checked);
  const tempo = Number(el.tempo.value);
  setToggle(el.speedBtn, tempo !== 100);
  el.speedBadge.textContent = tempo !== 100 ? `${tempo}` : '';
  const volume = Number(el.volume.value);
  setToggle(el.volumeBtn, volume !== 100);
  el.volumeBadge.textContent = volume !== 100 ? `${volume}` : '';
  const n = state.files.get(el.scores.value)?.semitones ?? 0;
  setToggle(el.keyBtn, !!state.score && n !== 0);
  el.keyBadge.textContent = state.score && n !== 0 ? semitoneText(n) : '';
}

// ---------------------------------------------------------------- 下の再生の帯（2026-12-18。ChordTube の並べ方に寄せた）
// 上から「現在」と「次」のコード（根音に音ごとの色）と拍の目盛り → 区間の帯（押すとそこから）と時間 → 前の小節・再生・次の小節・停止・くり返し・画面を追う

const band = {
  events: [], // 楽譜のコード名（chords.js の chordEvents）
  starts: [0], // 小節の頭の位置
  segs: [], // 区間の帯の区切り
  bar: 0, // いまの小節（0 始まり）
  fraction: 0, // 小節の中の位置（0〜1）
  time: null, // [経った時間, 全体]（ミリ秒。alphaTab の知らせから）
  frame: 0,
};

/** 楽譜を開いたとき（null なら、閉じたとき）に、帯の中身を作り直す */
function setupBand(score) {
  band.events = score ? chordEvents(score) : [];
  band.starts = score ? barStarts(score) : [0];
  band.segs = score ? sectionSegments(score) : [];
  band.bar = 0;
  band.fraction = 0;
  band.time = null;
  el.pnow.classList.toggle('empty', !band.events.length); // コード名の無い楽譜では、コードの段を出さない
  el.strip.querySelectorAll('.pseg').forEach((b) => b.remove());
  for (const s of band.segs) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'pseg';
    b.style.flex = `${s.share} 1 0`;
    b.textContent = s.label;
    b.dataset.bar = String(s.from);
    b.setAttribute('aria-label', `${s.label ? `${s.label}（${s.from + 1}小節目）` : `${s.from + 1}小節目`}から`);
    el.strip.insertBefore(b, el.fill);
  }
  el.chordNow.dataset.name = el.chordNext.dataset.name = ' '; // 名前は前後の空白を落としてあるので、空白1つとは重ならない（次の fillChord で必ず描き直す）
  paintBand();
}

/** コード名を、根音とベース音に色を付けて入れる（字は楽譜のまま） */
function fillChord(node, name) {
  if (node.dataset.name === (name ?? '')) return;
  node.dataset.name = name ?? '';
  node.textContent = '';
  const parts = name ? chordParts(name) : null;
  if (!parts) {
    node.textContent = name || '―';
    return;
  }
  const colored = (text, pc) => {
    const s = document.createElement('span');
    s.textContent = text;
    if (pc !== null) s.style.color = `var(--pc-${pc})`;
    return s;
  };
  node.append(colored(parts.root, parts.rootPc), parts.rest);
  if (parts.bass) node.append('/', colored(parts.bass, parts.bassPc));
}

/** 拍の目盛りを、いまの小節の拍の数にそろえて、鳴っている拍まで色を付ける */
function paintBeats() {
  const mb = state.score?.masterBars[band.bar];
  const count = Math.min(Math.max(mb?.timeSignatureNumerator ?? 4, 1), 12);
  if (el.beats.children.length !== count) {
    el.beats.textContent = '';
    for (let i = 0; i < count; i++) el.beats.appendChild(document.createElement('span'));
  }
  const on = isPlaying() ? Math.floor(band.fraction * count + 1e-6) : -1;
  [...el.beats.children].forEach((s, i) => s.classList.toggle('on', i <= on));
}

function paintBand() {
  if (!el.dock) return;
  const score = state.score;
  const mb = score?.masterBars[band.bar];
  if (band.events.length) {
    const tick = mb ? band.fraction * mb.calculateDuration() : 0;
    const k = score ? chordIndexAt(band.events, band.bar, tick) : -1;
    // 止めているときも、いまの位置のコード（▶ で鳴り始めるコード）と、その次
    fillChord(el.chordNow, k >= 0 ? band.events[k].name : null);
    fillChord(el.chordNext, band.events[k + 1]?.name ?? null);
  }
  paintBeats();
  const pct = `${stripPosition(band.starts, band.bar, band.fraction) * 100}%`;
  el.head.style.left = pct;
  el.fill.style.width = pct;
  el.head.hidden = !score;
  el.strip.querySelectorAll('.pseg').forEach((b, i) => {
    const s = band.segs[i];
    b.classList.toggle('now', !!score && !!s && band.bar >= s.from && band.bar <= s.to);
  });
  el.time.textContent = band.time ? `${clockText(band.time[0])} / ${clockText(band.time[1])}` : '';
}

function scheduleBandPaint() {
  if (band.frame) return;
  band.frame = requestAnimationFrame(() => {
    band.frame = 0;
    paintBand();
  });
}

/** tick（再生の位置）を「何小節目の、どのあたりか」にする */
function locateTick(tick) {
  if (!state.score || !api.tickCache) return null;
  const found = api.tickCache.findBeat(new Set(state.score.tracks.map((t) => t.index)), tick);
  if (!found) return null;
  const mb = found.masterBar;
  const length = Math.max(1, mb.end - mb.start);
  // 再生側（ワーカー）から返る位置は、時間と tick の換算で 1〜2 tick 手前にずれる。小節の頭へ移ったのに、前の小節の終わりと見ないよう、次の小節の頭にそろえる
  if (mb.end - tick <= 5 && mb.masterBar.index + 1 < barCount()) return { barIndex: mb.masterBar.index + 1, fraction: 0 };
  return { barIndex: mb.masterBar.index, fraction: Math.min(Math.max((tick - mb.start) / length, 0), 0.999) };
}

/** その小節の頭へ移る（鳴っていれば、そこから鳴り続ける） */
function seekBar(index) {
  if (!state.score || !api.tickCache) return;
  const i = Math.min(Math.max(index, 0), barCount() - 1);
  api.tickPosition = api.tickCache.getMasterBarStart(state.score.masterBars[i]);
  showPosition(i);
  band.bar = i;
  band.fraction = 0;
  scheduleBandPaint();
}

el.strip.addEventListener('click', (e) => {
  const b = e.target.closest('.pseg');
  if (b) seekBar(Number(b.dataset.bar));
});
el.prevBar.addEventListener('click', () => {
  const beats = state.score?.masterBars[band.bar]?.timeSignatureNumerator ?? 4;
  seekBar(prevBarTarget(band.bar, isPlaying() ? band.fraction : 0, beats));
});
el.nextBar.addEventListener('click', () => {
  if (band.bar + 1 < barCount()) seekBar(band.bar + 1);
});
el.followBtn.addEventListener('click', () => {
  const on = !isOn(el.followBtn);
  setToggle(el.followBtn, on);
  api.settings.player.scrollMode = on ? alphaTab.ScrollMode.Continuous : alphaTab.ScrollMode.Off;
  api.updateSettings();
  saveSettings();
});

// 帯の高さぶん、楽譜の下をあける（小さい欄は、帯のすぐ上に開く）
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--dock-h', `${el.dock.offsetHeight}px`);
}).observe(el.dock);

// ---------------------------------------------------------------- 画面スリープを止める

let wakeLock = null;

async function holdWakeLock() {
  if (!('wakeLock' in navigator) || wakeLock || document.visibilityState !== 'visible') return;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    wakeLock = null; // 電池が少ないときなどは断られる。再生は続ける
  }
}

function releaseWakeLock() {
  if (wakeLock) {
    wakeLock.release().catch(() => {});
    wakeLock = null;
  }
}

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible' && isPlaying()) holdWakeLock();
});

// ---------------------------------------------------------------- 楽譜を開く

// 見本は出さない（2026-10-11 に外した）。開くのは、選んだファイル・本棚の楽譜・ほかのツールから受け取った楽譜だけ
const EMPTY_TEXT = '「ファイルを選ぶ」で、楽譜を開いてください';

function bytesFor(value) {
  const entry = state.files.get(value);
  if (!entry) throw new Error('ファイルが見つかりません');
  return entry.bytes;
}

function nameFor(value) {
  return state.files.get(value)?.name ?? '';
}

/** いまの位置を「何小節目の、どのあたりか」で覚える */
function capturePosition() {
  if (!state.score || !api.tickCache) return null;
  const tick = api.tickPosition;
  const found = api.tickCache.findBeat(new Set(state.score.tracks.map((t) => t.index)), tick);
  if (!found) return { barIndex: 0, fraction: 0, wasPlaying: isPlaying() };
  const mb = found.masterBar;
  const length = Math.max(1, mb.end - mb.start);
  return {
    barIndex: mb.masterBar.index,
    fraction: Math.min(Math.max((tick - mb.start) / length, 0), 0.999),
    wasPlaying: isPlaying(),
  };
}

/** 開き直した後に戻す位置。まだ開き終わっていないとき（続けて押したとき）は、待っている位置をそのまま使う */
function positionToKeep() {
  return state.playerReady ? capturePosition() : state.pendingPosition;
}

/** 覚えた位置を、いまの楽譜の tick にする（小節が足りなければ最後の小節） */
function tickForPosition(pos) {
  const bars = state.score.masterBars;
  const mb = bars[Math.min(pos.barIndex, bars.length - 1)];
  const start = api.tickCache.getMasterBarStart(mb);
  return Math.round(start + pos.fraction * mb.calculateDuration());
}

async function readScore(value) {
  if (state.cache.has(value)) return state.cache.get(value);
  const bytes = bytesFor(value);
  const entry = state.files.get(value);
  const semitones = entry.semitones;
  const result = await loadScore(alphaTab, bytes, api.settings, globalThis, semitones);
  entry.able = result.transpose.able;
  if (entry.semitones === semitones) state.cache.set(value, result); // 読んでいる間に移調が変わったら、覚えない
  return result;
}

/**
 * 楽譜を開く。keep を渡すと、くり返しの範囲を残し、読み込んだ後にその位置へ移る（再生していたら続ける）。
 */
async function open(value, keep = null) {
  const token = ++state.loadToken;
  if (outputStarting) {
    await outputStarting.promise;
    if (token !== state.loadToken) return;
  }
  if (keep && keep.wasPlaying) api.pause();
  else api.stop();
  state.pendingPosition = keep;
  state.score = null;
  state.scoreStatus = '';
  state.playerReady = false;
  setupBand(null);
  refreshButtons();
  setStatus('楽譜を読んでいます…');
  try {
    const result = await readScore(value);
    if (token !== state.loadToken) return;
    state.score = result.score;
    state.placed = false;
    el.capo.textContent = capoText(result.transpose);
    refreshTranspose();
    state.title = result.score.title || nameFor(value);
    el.loopFrom.max = el.loopTo.max = String(barCount());
    if (!keep) {
      el.loopFrom.value = '1';
      el.loopTo.value = String(barCount()); // はじめの範囲は、曲の全部（「くり返し」に印を付けるだけで、通してくり返す）
      showPosition(0); // 止めていても「小節 1 / 18」と出す
    }
    paintTools();
    const again = api.score === result.score && state.readyScore === result.score;
    api.renderScore(result.score, result.score.tracks.map((t) => t.index));
    setupBand(result.score);
    if (keep) {
      band.bar = Math.min(keep.barIndex, barCount() - 1);
      band.fraction = keep.fraction;
    }
    renderParts();
    const notes = [];
    if (result.mode === 'raw') notes.push('整えずにそのまま表示');
    if (result.applied && result.applied.hammerPullsMissed + result.applied.harmonicsMissed > 0) {
      notes.push(`付け直せなかった奏法 ${result.applied.hammerPullsMissed + result.applied.harmonicsMissed}個`);
    }
    state.scoreStatus = `${state.notice}${state.title}（${barCount()}小節）${notes.length ? `・${notes.join('・')}` : ''}`;
    state.notice = '';
    setStatus(state.soundFontLoaded ? state.scoreStatus : '音源を読み込んでいます…');
    noteOpened(value);
    if (again) onReady(); // いまと同じ楽譜を開き直したときは、alphaTab が MIDI を作り直さず、playerReady も届かない
  } catch (e) {
    if (token !== state.loadToken) return;
    console.error(e);
    state.pendingPosition = null; // 読めなかった楽譜の後に開く楽譜へ、位置を持ち越さない
    el.capo.textContent = '';
    refreshTranspose();
    showError(`この楽譜は読めませんでした：${e && e.message ? e.message : e}`);
  }
}

el.scores.addEventListener('change', () => {
  setActiveSlot(slotOf(el.scores.value));
  open(el.scores.value);
});

// ---------------------------------------------------------------- 移調（楽譜ごと。半音ずつ）

function refreshTranspose() {
  const entry = state.files.get(el.scores.value);
  const n = entry?.semitones ?? 0;
  const able = !!entry && entry.able === true;
  el.transposeOut.textContent = semitoneText(n);
  el.transposeOut.disabled = !able;
  el.transposeDown.disabled = !able || n <= -MAX_SEMITONES;
  el.transposeUp.disabled = !able || n >= MAX_SEMITONES;
  paintTools();
}

/** いまの楽譜を半音 n つ動かして、同じ小節の位置から開き直す（再生していたら続ける） */
function setTranspose(n) {
  const id = el.scores.value;
  const entry = state.files.get(id);
  const next = clampSemitones(n);
  if (!entry || entry.able !== true || entry.semitones === next) return;
  entry.semitones = next;
  state.cache.delete(id);
  refreshTranspose();
  if (entry.shelfId != null) store.setSemitones(entry.shelfId, next).catch(() => {});
  const keep = positionToKeep() ?? { barIndex: state.currentBar, fraction: 0, wasPlaying: false };
  open(id, keep);
}

const moveTranspose = (step) => setTranspose((state.files.get(el.scores.value)?.semitones ?? 0) + step);
el.transposeDown.addEventListener('click', () => moveTranspose(-1));
el.transposeUp.addEventListener('click', () => moveTranspose(1));
el.transposeOut.addEventListener('click', () => setTranspose(0));

// ---------------------------------------------------------------- 聴き比べ（A／B／C）

const SLOT_NAMES = ['A', 'B', 'C'];

function slotOf(value) {
  if (state.activeSlot && state.slots[state.activeSlot] === value) return state.activeSlot;
  return SLOT_NAMES.find((n) => state.slots[n] === value) ?? null;
}

function setActiveSlot(name) {
  state.activeSlot = name;
  for (const b of el.slotButtons) b.setAttribute('aria-pressed', String(b.dataset.slot === name));
}

/** A／B／C の選び欄に、開ける楽譜を並べ直す */
function refreshSlotOptions() {
  for (const select of el.slotSelects) {
    const name = select.dataset.slot;
    select.textContent = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '（なし）';
    select.appendChild(none);
    for (const opt of el.scores.querySelectorAll('option')) {
      const o = document.createElement('option');
      o.value = opt.value;
      o.textContent = opt.textContent;
      select.appendChild(o);
    }
    select.value = state.slots[name] ?? '';
  }
}

function switchToSlot(name) {
  const value = state.slots[name];
  if (!value) {
    setStatus(`${name} に楽譜を選んでください`);
    return;
  }
  setActiveSlot(name);
  if (value === el.scores.value && state.score) return;
  const keep = positionToKeep();
  el.scores.value = value;
  open(value, keep);
}

for (const b of el.slotButtons) b.addEventListener('click', () => switchToSlot(b.dataset.slot));
for (const select of el.slotSelects) {
  select.addEventListener('change', () => {
    const name = select.dataset.slot;
    state.slots[name] = select.value || null;
    state.restored = null; // 本人が選んだ後は、場所を空けない
    if (state.activeSlot === name && select.value) {
      state.activeSlot = null; // いまの楽譜と違えば切り替える
      switchToSlot(name);
    }
  });
}

/**
 * 新しく開いたファイルを、空いている A→B→C に入れる（もう入っているものは、そのまま）。
 * 入りきらないときは、ページを開いたときに自動で開いた楽譜の場所を空ける（3本を選べば、A・B・C に入るように）
 */
function assignFilesToSlots(ids) {
  const fresh = ids.filter((id) => !SLOT_NAMES.some((n) => state.slots[n] === id));
  let free = SLOT_NAMES.filter((n) => !state.slots[n]);
  const held = SLOT_NAMES.find((n) => state.restored && state.slots[n] === state.restored);
  if (held && fresh.length > free.length && !ids.includes(state.restored)) {
    state.slots[held] = null;
    free = SLOT_NAMES.filter((n) => !state.slots[n]);
  }
  fresh.slice(0, free.length).forEach((id, i) => {
    state.slots[free[i]] = id;
  });
}

/** 楽譜（[{ name, bytes, shelfId }]）を「開いたファイル」に足し、1本目を開く。もう並んでいるものは、それを使う */
async function addScores(list) {
  const added = [];
  for (const f of list) {
    const same = [...state.files].find(([, old]) => old.name === f.name && store.sameBytes(old.bytes, f.bytes));
    if (same) {
      same[1].shelfId ??= f.shelfId ?? null;
      if (!added.includes(same[0])) added.push(same[0]);
      continue;
    }
    const id = `file:${state.nextFileId++}`;
    state.files.set(id, { name: f.name, bytes: f.bytes, shelfId: f.shelfId ?? null, semitones: clampSemitones(f.semitones ?? 0), able: null });
    const opt = document.createElement('option');
    opt.value = id;
    opt.textContent = f.name;
    el.fileGroup.appendChild(opt);
    added.push(id);
  }
  if (added.length) {
    el.scores.hidden = false;
    assignFilesToSlots(added);
    refreshSlotOptions();
    el.scores.value = added[0];
    setActiveSlot(slotOf(added[0]));
    await open(added[0]);
  }
  return added;
}

el.file.addEventListener('change', async () => {
  const files = [...el.file.files];
  el.file.value = ''; // 同じファイルをもう一度選べるように
  const list = [];
  for (const f of files) list.push({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) });
  for (const id of await addScores(list)) await keepOnShelf(id);
});

// ---------------------------------------------------------------- 本棚（この端末のブラウザの中だけに残す。外へは送らない）

const shelfTitle = (meta) => store.scoreName(meta.name);

/** いま開いている楽譜の id（開いていなければ null） */
function currentId() {
  return state.score ? el.scores.value : null;
}

/** 開いた時刻を本棚に付ける */
function noteOpened(id) {
  const shelfId = state.files.get(id)?.shelfId;
  if (shelfId != null) store.markOpened(shelfId).catch(() => {});
}

/** 「開いたファイル」の楽譜を、本棚に入れる。読めない楽譜は入れない */
async function keepOnShelf(id) {
  const entry = state.files.get(id);
  if (entry.shelfId != null) return;
  let score;
  try {
    // 開いていない楽譜は、読めるかを見るだけ（読んだ結果は覚えておかない。たくさん選ばれたとき、重くならないように）
    score = (state.cache.get(id) ?? await loadScore(alphaTab, entry.bytes, api.settings)).score;
  } catch {
    return; // 選んだときに「読めませんでした」と出る
  }
  try {
    entry.shelfId = await store.put(entry.name, entry.bytes, { title: score.title || '', bars: score.masterBars.length });
    await store.setSemitones(entry.shelfId, entry.semitones); // 前に入れた同じ楽譜があれば、いまの画面の移調に合わせる
    if (currentId() === id) await store.markOpened(entry.shelfId);
  } catch (e) {
    console.warn(e);
    state.scoreStatus += `・「${store.scoreName(entry.name)}」は本棚に入れられませんでした（端末の空きが足りないかもしれません）`;
    if (state.soundFontLoaded) setStatus(state.scoreStatus);
  }
  if (!el.shelf.hidden) await renderShelf();
}

async function openFromShelf(shelfId) {
  let meta = null;
  let bytes = null;
  try {
    meta = (await store.list()).find((m) => m.id === shelfId) ?? null;
    bytes = meta ? await store.bytesOf(shelfId) : null;
  } catch (e) {
    console.warn(e);
  }
  if (!meta || !bytes) {
    showError('本棚から読めませんでした。「ファイルを選ぶ」で、もう一度開いてください');
    return;
  }
  await addScores([{ name: meta.name, bytes, shelfId, semitones: meta.semitones }]);
}

/** ページを開いたとき：本棚にあれば、最後に開いた楽譜を開く。開いたら true */
async function openLast() {
  try {
    const meta = (await store.list())[0];
    const bytes = meta ? await store.bytesOf(meta.id) : null;
    if (!bytes) return false;
    if (state.files.size) return true; // 読んでいる間に、ほかの楽譜が開かれた
    [state.restored] = await addScores([{ name: meta.name, bytes, shelfId: meta.id, semitones: meta.semitones }]);
    return true;
  } catch (e) {
    console.warn(e);
    return false;
  }
}

async function renderShelf() {
  let keep = false;
  try {
    state.shelf = await store.list();
    keep = await store.persistent();
  } catch (e) {
    console.warn(e);
    state.shelf = [];
  }
  el.shelfNote.textContent = keep
    ? '楽譜は、この端末のブラウザの中だけに保存します（外へは送りません）。「消す」で消えるのは、ここに保存した写しだけです。ブラウザのデータを消すと、本棚も空になります。'
    : 'この端末では保存できないので、ページを閉じると本棚は空になります。';
  drawShelf();
}

function dateText(time) {
  const d = new Date(time);
  const two = (n) => String(n).padStart(2, '0');
  return `${d.getMonth() + 1}/${d.getDate()} ${d.getHours()}:${two(d.getMinutes())}`;
}

// 本棚の一覧を描く（探す言葉と並び順は、欄のいまの値）
function drawShelf() {
  const current = state.files.get(currentId());
  el.shelfAdd.hidden = !current || current.shelfId != null;
  el.shelfTools.hidden = !state.shelf.length;
  const rows = findInShelf(state.shelf, el.shelfFind.value, el.shelfOrder.value, shelfTitle).map((meta) => {
    const li = document.createElement('li');
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'btn shelf-item';
    open.dataset.id = String(meta.id);
    if (current && current.shelfId === meta.id) open.setAttribute('aria-current', 'true');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = shelfTitle(meta);
    const sub = document.createElement('span');
    sub.className = 'sub';
    const notes = [`${meta.bars}小節`];
    if (meta.title && meta.title !== shelfTitle(meta)) notes.unshift(meta.title);
    // 名前が同じものは、入れた時刻で見分ける
    if (state.shelf.some((m) => m.id !== meta.id && shelfTitle(m) === shelfTitle(meta))) notes.push(`${dateText(meta.added)} に入れた`);
    sub.textContent = notes.join('・');
    open.append(name, sub);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'btn sub shelf-del';
    del.dataset.del = String(meta.id);
    del.textContent = '消す';
    del.setAttribute('aria-label', `「${shelfTitle(meta)}」を本棚から消す`);
    li.append(open, del);
    return li;
  });
  if (!rows.length) {
    const li = document.createElement('li');
    li.className = 'hint';
    li.textContent = state.shelf.length
      ? `「${el.shelfFind.value.trim()}」に合う楽譜は、ありません。`
      : 'まだありません。「ファイルを選ぶ」で開いた楽譜が、ここに並びます。';
    rows.push(li);
  }
  el.shelfList.replaceChildren(...rows);
}

function setShelfOpen(open) {
  el.shelf.hidden = !open;
  if (!open) return;
  el.shelfFind.value = ''; // 開くたびに、全部を出す
  renderShelf();
}

el.shelfOpen.addEventListener('click', () => setShelfOpen(true));
el.shelfClose.addEventListener('click', () => setShelfOpen(false));
el.shelf.addEventListener('click', (e) => {
  if (e.target === el.shelf) setShelfOpen(false); // 外の暗い所を押しても閉じる
});
el.shelfFind.addEventListener('input', drawShelf);
el.shelfOrder.addEventListener('change', () => {
  saveSettings();
  drawShelf();
});
el.shelfAdd.addEventListener('click', () => {
  const id = currentId();
  if (id) keepOnShelf(id);
});
el.shelfList.addEventListener('click', async (e) => {
  const open = e.target.closest('[data-id]');
  const del = e.target.closest('[data-del]');
  if (open) {
    setShelfOpen(false);
    await openFromShelf(Number(open.dataset.id));
  } else if (del && !del.classList.contains('sure')) {
    // 1回目は聞くだけ。確かめの小窓（confirm）は、ほかのサイトの枠の中では出ないことがあるので使わない
    drawShelf(); // ほかの行の「本当に消す」を戻す
    const again = el.shelfList.querySelector(`[data-del="${del.dataset.del}"]`);
    again.classList.add('sure');
    again.textContent = '本当に消す';
  } else if (del) {
    const id = Number(del.dataset.del);
    for (const entry of state.files.values()) if (entry.shelfId === id) entry.shelfId = null; // 開いている楽譜は、開いたまま
    await store.remove(id).catch((err) => console.warn(err));
    await renderShelf();
  }
});

// ---------------------------------------------------------------- ほかのツールから受け取る（URL の # より後ろ）

/** 受け取った楽譜があれば開く。開いたら true */
async function openIncoming() {
  if (location.hash.length < 2) return false;
  try {
    const incoming = await readIncoming(location.hash);
    if (incoming.back) {
      setBackUrl(incoming.back);
      saveSettings();
    }
    if (!incoming.scores.length) return false;
    addScores(incoming.scores);
    return true;
  } catch (e) {
    console.error(e);
    state.notice = `受け取った楽譜を読めませんでした（${e && e.message ? e.message : e}）／`;
    return false;
  }
}

// 開いたままの画面に、次の楽譜が渡されたとき
window.addEventListener('hashchange', async () => {
  if (!(await openIncoming()) && state.notice) {
    showError(state.notice.slice(0, -1));
    state.notice = '';
  }
});

// ---------------------------------------------------------------- 再生

// alphaTab 1.8.4：再生を始めてから音の出口（AudioWorklet）が動き出すまでの短い間に止めると、
// 中で例外になり、無音の出口が1つつながったまま残る。出口が動き出すまで、止める操作を待つ。
let outputStarting = null; // 再生を頼んでから、出口が動き出すまでの間だけ入っている

function markOutputStarting() {
  let resolve;
  const entry = { promise: new Promise((r) => { resolve = r; }) };
  entry.done = () => {
    if (outputStarting === entry) outputStarting = null;
    resolve();
  };
  outputStarting = entry;
  setTimeout(entry.done, 1000); // 合図が来なくても、止める操作を待たせ続けない
}

// alphaTab の出口は、くり返しにした音源（loop）を start したときに動き出す
const startSource = AudioBufferSourceNode.prototype.start;
AudioBufferSourceNode.prototype.start = function start(...args) {
  const result = startSource.apply(this, args);
  if (this.loop && outputStarting) outputStarting.done();
  return result;
};

function startPlaying() {
  markOutputStarting();
  api.play();
}

el.play.addEventListener('click', async () => {
  if (!state.score) return;
  if (outputStarting) await outputStarting.promise;
  else if (!isPlaying()) markOutputStarting();
  api.playPause();
});
el.stop.addEventListener('click', async () => {
  if (outputStarting) await outputStarting.promise;
  api.stop();
  if (el.loop.checked) applyLoop();
  showStartPosition();
});

/** 止めた後・最後まで鳴り終えた後の位置（くり返しの範囲の頭か、曲の頭） */
function showStartPosition() {
  if (!state.score) return;
  showPosition(el.loop.checked ? clampBar(el.loopFrom) : 0);
}

function applyTempo() {
  const v = Number(el.tempo.value);
  el.tempoOut.textContent = `${v}%`;
  api.playbackSpeed = v / 100;
  paintTools();
}

function applyVolume() {
  const v = Number(el.volume.value);
  el.volumeOut.textContent = `${v}%`;
  api.masterVolume = v / 100;
  paintTools();
}

/** テンポ・メトロノーム・カウントインを、画面の欄のとおりに再生側へ伝える */
function applyPlayerSettings() {
  applyTempo();
  applyVolume();
  api.metronomeVolume = el.metronome.checked ? 1 : 0;
  api.countInVolume = el.countin.checked ? 1 : 0;
}

el.tempo.addEventListener('input', applyTempo);
el.tempo.addEventListener('change', saveSettings);
el.tempoOut.addEventListener('click', () => {
  el.tempo.value = '100';
  applyTempo();
  saveSettings();
});
/** 速さを 5% ずつ動かす（50〜200%） */
function stepTempo(step) {
  el.tempo.value = String(Math.min(200, Math.max(50, Number(el.tempo.value) + step)));
  applyTempo();
  saveSettings();
}
el.tempoDown.addEventListener('click', () => stepTempo(-5));
el.tempoUp.addEventListener('click', () => stepTempo(5));
el.volume.addEventListener('input', applyVolume);
el.volume.addEventListener('change', saveSettings);

el.metronome.addEventListener('change', () => {
  api.metronomeVolume = el.metronome.checked ? 1 : 0;
  paintTools();
  saveSettings();
});
el.countin.addEventListener('change', () => {
  api.countInVolume = el.countin.checked ? 1 : 0;
  paintTools();
  saveSettings();
});

// ---------------------------------------------------------------- 鳴らすパート（パートが2つ以上の楽譜だけ）

const PART_LABELS = { chords: 'コード', bass: 'ベース', drums: 'ドラム' };

/** パートごとの名前（同じ名前が2つ以上あるときは、番号を付けて見分ける） */
function partNames(score) {
  const names = score.tracks.map((t) => {
    const name = (t.name || '').trim();
    return PART_LABELS[name.toLowerCase()] ?? (name || `パート ${t.index + 1}`);
  });
  return names.map((n, i) => (names.indexOf(n) === names.lastIndexOf(n) ? n : `${n} ${i + 1}`));
}

/** 画面のボタンのとおりに、再生側へ伝える（鳴らさないパートを後に伝える。チャンネルが重なっても、消すほうを優先する） */
function applyParts() {
  if (!state.score || !state.playerReady) return;
  const tracks = state.score.tracks;
  const names = partNames(state.score);
  const muted = tracks.length > 1 ? tracks.filter((t, i) => state.mutedParts.has(names[i])) : [];
  api.changeTrackMute(tracks.filter((t) => !muted.includes(t)), false);
  if (muted.length) api.changeTrackMute(muted, true);
}

function renderParts() {
  el.partButtons.textContent = '';
  const tracks = state.score ? state.score.tracks : [];
  el.parts.hidden = tracks.length < 2;
  if (tracks.length < 2) return;
  for (const name of partNames(state.score)) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'part-btn';
    b.textContent = name;
    b.setAttribute('aria-pressed', String(!state.mutedParts.has(name)));
    b.addEventListener('click', () => {
      if (!state.mutedParts.delete(name)) state.mutedParts.add(name);
      b.setAttribute('aria-pressed', String(!state.mutedParts.has(name)));
      applyParts();
    });
    el.partButtons.appendChild(b);
  }
}

el.partsAll.addEventListener('click', () => {
  state.mutedParts.clear();
  renderParts();
  applyParts();
});

// ---------------------------------------------------------------- 楽譜の大きさ

el.zoom.addEventListener('change', () => {
  api.settings.display.scale = Number(el.zoom.value);
  api.updateSettings();
  if (state.score) api.render();
  saveSettings();
});

// ---------------------------------------------------------------- くり返し

function clampBar(input) {
  const n = barCount();
  let v = Math.round(Number(input.value));
  if (!Number.isFinite(v)) v = 1;
  v = Math.min(Math.max(v, 1), Math.max(n, 1));
  input.value = String(v);
  return v - 1;
}

function firstBeatOf(barIndex) {
  for (const track of state.score.tracks) {
    for (const staff of track.staves) {
      const beats = staff.bars[barIndex]?.voices[0]?.beats;
      if (beats && beats.length) return beats[0];
    }
  }
  return null;
}

function lastBeatOf(barIndex) {
  for (const track of state.score.tracks) {
    for (const staff of track.staves) {
      const beats = staff.bars[barIndex]?.voices[0]?.beats;
      if (beats && beats.length) return beats[beats.length - 1];
    }
  }
  return null;
}

function applyLoop() {
  if (!state.score || !api.tickCache) return;
  paintTools();
  if (!el.loop.checked) {
    api.playbackRange = null;
    api.isLooping = false;
    api.clearPlaybackRangeHighlight();
    return;
  }
  let from = clampBar(el.loopFrom);
  let to = clampBar(el.loopTo);
  if (to < from) {
    [from, to] = [to, from];
    el.loopFrom.value = String(from + 1);
    el.loopTo.value = String(to + 1);
  }
  const fromBar = state.score.masterBars[from];
  const toBar = state.score.masterBars[to];
  const startTick = api.tickCache.getMasterBarStart(fromBar);
  const endTick = api.tickCache.getMasterBarStart(toBar) + toBar.calculateDuration();
  api.playbackRange = { startTick, endTick };
  api.isLooping = true;
  highlightLoop(from, to);
  paintTools();
  if (api.tickPosition < startTick || api.tickPosition >= endTick) api.tickPosition = startTick;
}

/**
 * くり返しの範囲に色を付ける。
 * 楽譜を替えた直後は、並びの情報がまだ前の楽譜のままのことがあり、そのまま頼むと alphaTab の中で例外になる。
 * 新しい楽譜の拍が並びの情報に入るまでは付けず、描画が終わったときにもう一度付ける。
 * 範囲が曲の全部のときは、色を付けない（楽譜がぜんぶ色付きになって、見づらい）。
 */
function highlightLoop(from, to) {
  if (from === 0 && to === barCount() - 1) {
    api.clearPlaybackRangeHighlight();
    return;
  }
  const lookup = api.renderer.boundsLookup;
  const a = firstBeatOf(from);
  const b = lastBeatOf(to);
  if (a && b && lookup && lookup.findBeat(a) && lookup.findBeat(b)) api.highlightPlaybackRange(a, b);
}

api.postRenderFinished.on(() => {
  if (!state.score || !el.loop.checked) return;
  const from = clampBar(el.loopFrom);
  const to = clampBar(el.loopTo);
  highlightLoop(Math.min(from, to), Math.max(from, to));
});

el.loop.addEventListener('change', () => {
  applyLoop();
  saveSettings();
});
el.loopFrom.addEventListener('change', applyLoop);
el.loopTo.addEventListener('change', applyLoop);

/** いまいる小節を、くり返しの範囲の端に入れる */
function setLoopEdge(input) {
  if (!state.score) return;
  const bar = String(state.currentBar + 1);
  input.value = bar;
  // 範囲が逆さになるときは、もう片方も同じ小節にそろえる
  if (Number(el.loopFrom.value) > Number(el.loopTo.value)) {
    (input === el.loopFrom ? el.loopTo : el.loopFrom).value = bar;
  }
  applyLoop();
}

el.loopFromHere.addEventListener('click', () => setLoopEdge(el.loopFrom));
el.loopToHere.addEventListener('click', () => setLoopEdge(el.loopTo));

// ---------------------------------------------------------------- 小節タップで頭出し

function barAt(x, y) {
  const lookup = api.renderer.boundsLookup;
  if (!lookup) return -1;
  for (const system of lookup.staffSystems) {
    const sb = system.realBounds;
    if (y < sb.y || y > sb.y + sb.h) continue;
    let best = -1;
    let bestDist = Infinity;
    for (const bar of system.bars) {
      const b = bar.realBounds;
      const dist = x < b.x ? b.x - x : x > b.x + b.w ? x - (b.x + b.w) : 0;
      if (dist < bestDist) {
        bestDist = dist;
        best = bar.index;
      }
    }
    return best;
  }
  return -1;
}

el.score.addEventListener('click', (e) => {
  if (!state.score || !api.tickCache) return;
  const surface = el.score.querySelector('.at-surface') ?? el.score;
  const rect = surface.getBoundingClientRect();
  const index = barAt(e.clientX - rect.left, e.clientY - rect.top);
  if (index < 0) return;
  seekBar(index);
});

// ---------------------------------------------------------------- alphaTab の知らせ

api.soundFontLoad.on((e) => {
  if (e.total > 0 && !state.soundFontLoaded && state.loadToken > 0) setStatus(`音源を読み込んでいます… ${Math.floor((e.loaded / e.total) * 100)}%`);
});
// 注意：alphaTab 1.8.4 では api.midiLoaded に登録すると、中で同じ getter を呼び続けて止まる（ワーカー使用時）。
// playerReady は「音源と MIDI がそろった」ときに、楽譜を読み込むたびに届くので、こちらを使う。
api.soundFontLoaded.on(() => {
  state.soundFontLoaded = true;
  if (state.scoreStatus) setStatus(state.scoreStatus);
});
function onReady() {
  state.readyScore = api.score;
  state.soundFontLoaded = true;
  // 次の楽譜を読んでいる間に、前の楽譜の知らせが遅れて届くことがある。ここで進むと、戻す位置を使い切ってしまう
  if (!state.score) return;
  state.playerReady = true;
  if (state.scoreStatus) setStatus(state.scoreStatus);
  refreshButtons();
  applyPlayerSettings();
  applyParts();
  // alphaTab 1.8.4 は、1回の読み込みで playerReady を4回届ける。範囲を入れるたびに、再生側は範囲の頭へ移るので、
  // 範囲と位置を付けるのは1回目だけにする（読み込みの頼みは4回とも先に送ってあるので、1回目に付けても消えない）
  if (state.placed) return;
  state.placed = true;
  if (el.loop.checked) applyLoop();
  const keep = state.pendingPosition;
  state.pendingPosition = null;
  if (keep && state.score && api.tickCache) {
    const tick = tickForPosition(keep);
    const range = api.playbackRange;
    if (!range || (tick >= range.startTick && tick < range.endTick)) api.tickPosition = tick;
    showPosition(Math.min(keep.barIndex, barCount() - 1));
    if (keep.wasPlaying) startPlaying();
  }
}
api.playerReady.on(onReady);
api.playerStateChanged.on((e) => {
  refreshButtons();
  if (e.state === PlayerState.Playing) holdWakeLock();
  else releaseWakeLock();
});
api.playedBeatChanged.on((beat) => {
  showPosition(beat.voice.bar.index);
});
// 帯の位置・現在のコード・時間（鳴っている間はこまめに届く。描くのは画面の書き換えごとに1回）
api.playerPositionChanged.on((e) => {
  band.time = [e.currentTime, e.endTime];
  const at = locateTick(e.currentTick);
  if (at) {
    band.bar = at.barIndex;
    band.fraction = at.fraction;
  }
  scheduleBandPaint();
});
api.playerFinished.on(showStartPosition);
api.error.on((e) => {
  console.error(e);
  showError(`うまく動きませんでした：${e && e.message ? e.message : e}`);
});

document.addEventListener('themechange', applyTheme);

// ---------------------------------------------------------------- オフライン

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').then(
    () => navigator.serviceWorker.ready.then(() => {
      el.offline.textContent = 'この端末に保存済み（電波が無くても開けます）';
    }),
    () => {
      // 保存できない環境（プライベートブラウズなど）では、ふつうに使う
    },
  );
}

// 枠の中（コード進行練習補助のタブ）で開いているときは、PDF のページへの行き来を出さない（タブで切り替える）
if (window.top === window.self) el.toPdf.hidden = false;

el.volumeOut.textContent = `${el.volume.value}%`;
paintTools();
refreshSlotOptions();
setActiveSlot('A');
// 残しておいてもらえるように頼む（断られても、そのまま使える）
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
openIncoming().then(async (opened) => {
  if (opened || (await openLast())) return;
  setStatus(`${state.notice}${EMPTY_TEXT}`);
  state.notice = '';
});
