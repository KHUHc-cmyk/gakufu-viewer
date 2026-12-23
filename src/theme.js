// 明るい・暗いを、外から受け取る（枠の中で使うとき。決まりは docs/受け渡しの決まり.md の「明るい・暗い」。2026-12-23）。
// 枠の親が答えないとき・枠でないときは、端末の設定のまま。色の表は、style.css・pdf.css の「prefers-color-scheme: dark」の物をそのまま使う
(function () {
  const DARK = '(prefers-color-scheme: dark)';
  const root = document.documentElement;
  const system = matchMedia(DARK);
  let picked = '';
  const rules = [];
  for (const sheet of document.styleSheets) {
    for (const rule of sheet.cssRules) if (rule.media && rule.media.mediaText === DARK) rules.push(rule);
  }
  // 楽譜の線の色（src/app.js）も、ここの答えを使う
  window.pageTheme = { isDark: () => (picked ? picked === 'dark' : system.matches) };
  const tell = () => document.dispatchEvent(new Event('themechange'));
  function set(next) {
    if (next === picked) return;
    const before = window.pageTheme.isDark();
    picked = next;
    for (const rule of rules) rule.media.mediaText = picked ? (picked === 'dark' ? 'all' : 'not all') : DARK;
    root.style.colorScheme = picked;
    if (window.pageTheme.isDark() !== before) tell();
  }
  system.addEventListener('change', () => { if (!picked) tell(); });
  if (window.parent === window) return;
  window.addEventListener('message', (ev) => {
    if (ev.source !== window.parent || !ev.data || typeof ev.data !== 'object') return;
    if (['light', 'dark', ''].includes(ev.data.gakufuTheme)) set(ev.data.gakufuTheme); // '' は、端末の設定に戻す
  });
  window.parent.postMessage({ gakufuTheme: '?' }, '*'); // 親に、いまの色を聞く（中身のある物は何も渡さない）
})();
