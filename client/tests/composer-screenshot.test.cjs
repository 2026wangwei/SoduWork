'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
function setup(capture, target) {
  const frames = [], calls = [], events = {}, hideEvents = {};
  const hideButton = { disabled: false, addEventListener: (name, handler) => { hideEvents[name] = handler; } };
  const button = { disabled: false, addEventListener: (name, handler) => { events[name] = handler; } };
  button.parentElement = { querySelector: () => hideButton };
  const window = { addEventListener() {}, requestAnimationFrame: callback => frames.push(callback),
    petSay: message => calls.push(['notice', message]), ShortcutSettings: { capture } };
  vm.runInNewContext(read('components/panels/work-composer.js'), { window, File });
  window.WorkComposer.bindScreenshot(button, () => calls.push(['close']), target);
  return { api: window.WorkComposer, window, frames, calls, button, events, hideButton, hideEvents };
}

test('only an open plus menu warms the editor, without starting capture or delaying dismissal', async () => {
  let warms = 0, captures = 0;
  const subject = setup(() => { captures++; });
  subject.window.soduWorkAPI = { async warmScreenshot() { warms++; throw Error('not available'); } };
  const node = () => ({ pointerenter() {}, focus() {}, setAttribute() {}, hasAttribute: () => false, addEventListener(type, fn) { this[type] = fn; } });
  const button = node(), popup = { ...node(), hidden: true, parentElement: node() };
  subject.api.bindMoreKeyboard(button, popup, () => { popup.hidden = true; });
  button.pointerenter(); button.focus(); button.click();
  assert.equal(subject.frames.length, 0);
  popup.hidden = false; button.click();
  popup.hidden = true; subject.frames.shift()();
  assert.equal(warms, 0);
  popup.hidden = false; button.click();
  assert.equal(warms, 0);
  subject.frames.shift()();
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(warms, 1);
  assert.equal(captures, 0);
  assert.deepEqual(subject.calls, []);
  assert.equal(subject.button.disabled, false);
});

test('new and existing conversation menus offer the same screenshot action', () => {
  const { api } = setup(() => {});
  const html = api.screenshotRow('captureButton');
  assert.match(html, /class="wc-more-row" id="captureButton"/);
  assert.match(html, /截图与标注/);
  assert.match(html, /<svg/);
  assert.match(html, /data-screenshot-hide[^>]*aria-label="隐藏当前窗口后截图"/);
  const chat = read('components/panels/work-composer.js');
  const compose = read('components/panels/compose-surface.js');
  assert.match(chat, /screenshotRow\('nchatScreenshot'\)/);
  assert.match(compose, /WorkComposer\.screenshotRow\('cpScreenshot'\)/);
  assert.match(compose, /WorkComposer\.bindScreenshot\(p\.querySelector\('#cpScreenshot'\), ctx\._closeMore, \(\) =>/);
  assert.match(chat, /bindScreenshot\(next && next\.querySelector\('#nchatScreenshot'\), closeMore, options\?\.screenshotTarget\)/);
});
test('screenshot closes and paints away the menu before opening the editor once', async () => {
  const launched = [];
  const subject = setup((mode, options) => { launched.push([mode, options.hideOwner]); return { ok: true }; });
  const pending = subject.events.click();
  await subject.events.click();
  assert.equal(subject.button.disabled, true);
  assert.deepEqual(subject.calls, [['close']]);
  assert.deepEqual(launched, []);
  subject.frames.shift()();
  assert.deepEqual(launched, []);
  subject.frames.shift()();
  await pending;
  assert.deepEqual(launched, [['edit', false]]);
  assert.equal(subject.button.disabled, false);
});

test('hide-window action requests one hidden capture and shares the normal action lock', async () => {
  const launched = [];
  const subject = setup((mode, options) => { launched.push([mode, options.hideOwner]); return { ok: true }; });
  const pending = subject.hideEvents.click(); await subject.events.click(); await subject.hideEvents.click();
  assert.equal(subject.button.disabled, true); assert.equal(subject.hideButton.disabled, true);
  assert.deepEqual(subject.calls, [['close']]); assert.deepEqual(launched, []);
  subject.frames.shift()(); subject.frames.shift()(); await pending;
  assert.deepEqual(launched, [['edit', true]]);
  assert.equal(subject.button.disabled, false); assert.equal(subject.hideButton.disabled, false);
});
test('a failed screenshot restores the menu entry and reports the failure', async () => {
  const subject = setup(() => { throw new Error('屏幕录制权限未开启'); });
  const pending = subject.events.click();
  subject.frames.shift()(); subject.frames.shift()();
  await pending;
  assert.equal(subject.button.disabled, false);
  assert.deepEqual(subject.calls, [['close'], ['notice', '屏幕录制权限未开启']]);
});

function draft() {
  const files = [new File(['keep'], 'existing.txt')];
  return { scope: 'account-A/chat-A', input: { isConnected: true, value: '未发送的文字', focus() { this.focused = true; } },
    attachments: { add(items, source) { assert.equal(source, 'paste'); files.push(...items); }, files: () => files } };
}

test('both menu actions attach the returned crop once, keeping text and existing attachments', async () => {
  for (const hidden of [false, true]) {
    const target = draft(), png = Uint8Array.of(137, 80, 78, 71);
    const subject = setup((mode, options) => {
      assert.equal(mode, 'edit');
      assert.equal(options.attachToComposer, true);
      assert.equal(options.hideOwner, hidden);
      return { ok: true, action: 'copy', png };
    }, () => target);
    const pending = (hidden ? subject.hideEvents : subject.events).click();
    await subject.events.click();
    subject.frames.shift()(); subject.frames.shift()(); await pending;
    const files = target.attachments.files();
    assert.equal(files.length, 2);
    assert.equal(files[0].name, 'existing.txt');
    assert.equal(files[1].type, 'image/png');
    assert.deepEqual(new Uint8Array(await files[1].arrayBuffer()), png);
    assert.equal(target.input.value, '未发送的文字');
    assert.equal(target.input.focused, true);
  }
});

test('a late crop cannot enter another conversation, replaced composer, or restricted draft', async () => {
  for (const change of ['scope', 'input', 'attachments', 'disconnected', 'readOnly', 'blocked']) {
    const target = draft(), next = draft();
    let current = target, finish;
    const subject = setup(() => new Promise(resolve => { finish = resolve; }), () => current);
    const pending = subject.events.click();
    subject.frames.shift()(); subject.frames.shift()(); await Promise.resolve();
    if (change === 'scope') current = { ...target, scope: 'account-B/chat-A' };
    if (change === 'input') current = { ...target, input: next.input };
    if (change === 'attachments') current = { ...target, attachments: next.attachments };
    if (change === 'disconnected') target.input.isConnected = false;
    if (change === 'readOnly') target.input.readOnly = true;
    if (change === 'blocked') current = null;
    finish({ ok: true, action: 'copy', png: Uint8Array.of(1) }); await pending;
    assert.equal(target.attachments.files().length, 1, change);
    assert.equal(next.attachments.files().length, 1, change);
    assert.match(subject.calls.at(-1)[1], /截图已复制/);
  }
});

test('cancel, save, clipboard-only results and failure leave the draft untouched', async () => {
  for (const result of [null, { ok: true, cancelled: true }, { ok: true, action: 'save' }, { ok: true, action: 'copy' }]) {
    const target = draft(), subject = setup(() => result, () => target);
    const pending = subject.events.click();
    subject.frames.shift()(); subject.frames.shift()(); await pending;
    assert.equal(target.attachments.files().length, 1);
    assert.deepEqual(subject.calls, [['close']]);
  }
});
