import { until } from './lab.mjs';

export async function attach(send, targetId) {
  const { sessionId } = await send('Target.attachToTarget', { targetId, flatten: true });
  const call = (method, params) => send(method, params, sessionId);
  async function evaluate(expression) {
    const { result, exceptionDetails } = await call('Runtime.evaluate', {
      expression, awaitPromise: true, returnByValue: true
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  }
  async function click(id) {
    const pos = await evaluate(`(() => {
      const {x, y, width, height} = document.getElementById(${JSON.stringify(id)}).getBoundingClientRect();
      if (!width || !height) throw new Error('Control not visible');
      return {x:x+width/2, y:y+height/2};
    })()`);
    for (const type of ['mousePressed', 'mouseReleased']) {
      await call('Input.dispatchMouseEvent', { type, ...pos, button: 'left', clickCount: 1 });
    }
  }
  function waitState(...states) {
    return until(async () => {
      const step = await evaluate('document.body?.dataset.state');
      if (!step || ['init', 'busy', 'sending'].includes(step)) return false;
      if (!states.includes(step)) throw new Error('Expected ' + states.join('/') + ', got ' + step);
      return step;
    }, states.join('/'));
  }
  return { evaluate, click, call, waitState, targetId };
}

export async function openSite(lab, site) {
  const url = lab.origins[site] + '/' + site + '.html';
  const { targetId } = await lab.send('Target.createTarget', { url });
  const page = await attach(lab.send, targetId);
  await until(() => page.evaluate('document.readyState === "complete" && !!document.getElementById("login-a")'), site);
  return { ...page, url };
}

export async function action(lab, page) {
  const { send, id } = lab;
  const tabs = (await send('Target.getTargets', { filter: [{ type: 'tab' }] })).targetInfos;
  const targets = tabs.filter(t => t.url === page.url);
  if (targets.length !== 1) throw new Error('Expected one fixture tab');
  const popupUrl = 'chrome-extension://' + id + '/share.html';
  if ((await send('Target.getTargets')).targetInfos.some(t => t.url === popupUrl)) {
    throw new Error('Previous popup still open');
  }
  await send('Extensions.triggerAction', { id, targetId: targets[0].targetId });
  const popup = await until(async () => (await send('Target.getTargets')).targetInfos
    .find(t => t.url === popupUrl), 'action popup');
  const view = await attach(send, popup.targetId);
  async function close() {
    await view.evaluate('window.close()');
    await until(async () => !(await send('Target.getTargets')).targetInfos
      .some(t => t.targetId === popup.targetId), 'popup closure');
  }
  return { ...view, close };
}
