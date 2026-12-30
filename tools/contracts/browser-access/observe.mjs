import { action, attach } from './chrome.mjs';
import { until } from './lab.mjs';

// Installed by the lab before the temporary popup starts. Count API calls
// without recording their arguments, page contents, messages or credentials.
export function observe() {
  const counts = globalThis.counts = { scripts: 0, readers: 0 };
  const execute = chrome.scripting.executeScript.bind(chrome.scripting);
  chrome.scripting.executeScript = options => {
    counts.scripts++;
    if (options.files?.includes('reader.js')) counts.readers++;
    return execute(options);
  };
  // Preserve only the dispatch count across popup destruction on navigation.
  for (const method of ['connectNative', 'sendNativeMessage']) {
    const send = chrome.runtime[method].bind(chrome.runtime);
    chrome.runtime[method] = (...args) => {
      localStorage.dispatches = String(Number(localStorage.dispatches || 0) + 1);
      return send(...args);
    };
  }
}

export const counts = popup => popup.evaluate('({ ...counts, dispatches: Number(localStorage.dispatches || 0) })');

// Ask Chrome for the navigation status in a new isolated world. No DOM,
// headers, cookies, payloads or site-provided JavaScript are evaluated.
async function checkStatus(page, frameId) {
  const { executionContextId } = await page.call('Page.createIsolatedWorld', { frameId });
  if (!Number.isSafeInteger(executionContextId)) throw Error('LOGIN_UNAVAILABLE');
  const { result, exceptionDetails } = await page.call('Runtime.evaluate', {
    contextId: executionContextId, returnByValue: true, awaitPromise: true,
    expression: `new Promise(resolve => {
      const report = () => resolve(performance.getEntriesByType('navigation')[0]?.responseStatus);
      if (performance.getEntriesByType('navigation')[0]?.loadEventStart) report();
      else addEventListener('load', report, { once: true });
    })`,
  });
  if (exceptionDetails || result?.value !== 200) throw Error('LOGIN_UNAVAILABLE');
  return result.value;
}

// This function is also exercised offline against real 200 and 404 documents.
export async function verifyTab(lab, input) {
  const { origin } = new URL(input);
  const { targetId } = await lab.send('Target.createTarget', { url: 'about:blank' });
  const page = await attach(lab.send, targetId);
  const navigation = await page.call('Page.navigate', { url: input });
  if (navigation.errorText || !navigation.loaderId) throw Error('LOGIN_UNAVAILABLE');
  // Require the same top-level document throughout the negative check.
  async function unchanged() {
    const { frameTree: { frame } } = await page.call('Page.getFrameTree');
    return frame.url === input && frame.loaderId === navigation.loaderId && frame.securityOrigin === origin &&
      !frame.unreachableUrl && frame.mimeType === 'text/html';
  }
  await until(unchanged, 'login navigation');
  const status = await checkStatus(page, navigation.frameId);
  const popup = await action(lab, { url: input });
  const state = await popup.waitState('SCOPE_DENIED');
  const sameTab = () => popup.evaluate('chrome.tabs.query({active:true, currentWindow:true})' +
    '.then(([tab]) => tab.url === ' + JSON.stringify(input) + ' && tab.status === "complete" && !tab.pendingUrl)');
  await until(sameTab, 'tab completion', 12000);
  const evidence = await counts(popup);
  if (!await sameTab() || !await unchanged() || lab.traffic.assets || lab.traffic.unexpected ||
      evidence.scripts !== 0 || evidence.readers !== 0 || evidence.dispatches !== 0)
    throw Error('UNVERIFIED_BOUNDARY');
  return { status, state, scripts: evidence.scripts, readers: evidence.readers, dispatches: evidence.dispatches };
}
