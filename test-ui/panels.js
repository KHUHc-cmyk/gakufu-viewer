// 帯のアイコンで開く小さい欄（2026-12-18）の中の物を、テストで押す・書く前に、その欄を開く。
// 本人の操作と同じく、欄が閉じていればアイコンを押した形にする（app.js の window.__app.reveal）
const ACTIONS = ['click', 'fill', 'check', 'uncheck', 'selectOption'];

export function usePanels(page) {
  for (const name of ACTIONS) {
    const original = page[name].bind(page);
    page[name] = async (selector, ...rest) => {
      if (typeof selector === 'string') await page.evaluate((s) => window.__app?.reveal?.(s), selector).catch(() => {});
      return original(selector, ...rest);
    };
  }
  return page;
}
