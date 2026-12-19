// 帯のアイコンで開く小さい欄（2026-12-18 楽譜(MXML)・2026-12-19 楽譜(PDF)）の中の物を、テストで押す・書く前に、その欄を開く。
// 本人の操作と同じく、欄が閉じていればアイコンを押した形にする（app.js の window.__app.reveal・pdf-app.js の window.__pdf.reveal）
const ACTIONS = ['click', 'fill', 'check', 'uncheck', 'selectOption'];

export function usePanels(page) {
  for (const name of ACTIONS) {
    const original = page[name].bind(page);
    page[name] = async (selector, ...rest) => {
      if (typeof selector === 'string') await page.evaluate((s) => (window.__app?.reveal ?? window.__pdf?.reveal)?.(s), selector).catch(() => {});
      return original(selector, ...rest);
    };
  }
  return page;
}

/** このブラウザ（と、そこから作る context）で開くページを、全部 usePanels にする */
export function usePanelsIn(browser) {
  const wrapContext = (context) => {
    const newPage = context.newPage.bind(context);
    context.newPage = async (...args) => usePanels(await newPage(...args));
    return context;
  };
  const newPage = browser.newPage.bind(browser);
  browser.newPage = async (...args) => usePanels(await newPage(...args));
  const newContext = browser.newContext.bind(browser);
  browser.newContext = async (...args) => wrapContext(await newContext(...args));
  return browser;
}
