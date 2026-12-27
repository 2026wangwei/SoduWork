'use strict';

const path = require('node:path');
const { fileURLToPath } = require('node:url');
const { current } = require('./dsh-plugins.cjs');
const translate = text => require('../native-locale.cjs').translate(text);
const messages = {
  DSH_ACCOUNT_CHANGED: '请先登录当前工作台，切换账号后请重新打开扩展管理。',
  DSH_CANCELLED: '操作已取消。',
  DSH_INDEX_STALE: '扩展索引已更新，请刷新并重新选择版本。',
  DSH_MARKET_INVALID_SOURCE: '请输入可信的公网 HTTPS 索引地址，不要包含账号、参数或片段。',
  DSH_MARKET_TOO_LARGE: '索引超过 64 MiB，请使用较小的索引源。',
  DSH_UNAVAILABLE: '请先安装支持组合包的 DSH 并启用桌面适配器。',
  DSH_NO_BUNDLE: '请先启用至少一个 DSH 扩展。',
  DSH_PNPM_MISSING: '管理 DSH 扩展需要安装 Node.js 和 pnpm。',
  DSH_INCOMPATIBLE: '扩展与当前 DSH 版本或系统不兼容。',
  DSH_MARKET_INCOMPATIBLE: '请求的版本与当前 DSH 不兼容。',
  DSH_ENABLED: '更新前请先停用该扩展。',
  DSH_RUNNING: '请先停止扩展运行，再修改已安装的组合包。',
  DSH_BUSY: '正在处理其他扩展操作，请稍后再试。',
  DSH_PACKAGE_FAILED: '安装或移除失败，请核对扩展来源和网络。',
  DSH_PROFILE_FAILED: '无法读取专用配置，请检查 DSH 安装及依赖版本。',
  DSH_INVALID_REQUEST: '扩展清单、来源或指定版本无效。',
  DSH_TOOL_LIMIT: '扩展工具过多或工具定义过大，请减少同时启用的扩展。',
  RPC_TIMEOUT: '扩展操作超时，请刷新状态。',
};
const fields = {
  status: [], start: [], stop: [], refresh: ['source', 'locale'],
  search: ['query', 'locale', 'offset', 'limit'], install: ['name', 'version', 'revision'],
  enable: ['name', 'enabled'], remove: ['name'],
};
function valid(action, data) {
  if (typeof action !== 'string' || !Object.hasOwn(fields, action) || !data || typeof data !== 'object' ||
      Array.isArray(data)) return false;
  return Object.entries(data).every(([key, v]) => {
    if (!fields[action].includes(key)) return false;
    if (key === 'enabled') return typeof v === 'boolean';
    if (key === 'offset' || key === 'limit') return Number.isSafeInteger(v) && v >= 0;
    return typeof v === 'string' && v.length <= (key === 'source' ? 4096 : 256);
  });
}

function trusted(view, frame) {
  try {
    return !!view && view.mainFrame === frame && frame.parent == null &&
      fileURLToPath(frame.url) === path.resolve(__dirname, '../../desk.html');
  } catch { return false; }
}

function install({ app, ipcMain, workspace, dialog }) {
  ipcMain.handle('dsh-extension-request', async (event, action, payload = {}) => {
    const view = workspace()?.webContents;
    const frame = event.senderFrame;
    const allowed = () => view === workspace()?.webContents && event.sender === view && trusted(view, frame);
    if (!allowed() || !valid(action, payload)) return { ok: false, error: translate('仅当前工作台可管理 DSH 扩展。') };
    try {
      const adapter = current(app);
      if (!adapter) return { ok: false, error: translate(messages.DSH_UNAVAILABLE) };
      const data = await adapter.manage(action, payload);
      if (allowed()) return { ok: true, data };
    } catch (error) {
      // Never surface renderer-controlled text, raw package manager output,
      // local paths or exceptions originating in extension code.
      const fallback = action === 'refresh' ? '无法读取索引，请检查网络和 DSH 索引格式。'
        : action === 'start' ? '原生扩展启动失败，请检查 DSH 版本、宿主服务和已启用的组合包。'
        : 'DSH 扩展操作失败，请刷新状态后重试。';
      return { ok: false, error: translate(Object.hasOwn(messages, error?.code) ? messages[error.code] : fallback) };
    }
    return { ok: false, error: translate(messages.DSH_ACCOUNT_CHANGED) };
  });

  return async function confirm(action, data) {
    const win = workspace();
    const view = win?.webContents, frame = view?.mainFrame;
    if (!trusted(view, frame)) return false;
    let message, detail;
    if (action === 'install') {
      message = '安装 DSH 原生扩展？';
      const src = data.source;
      const origin = src.type === 'git' ? src.url + '\n' + src.commit + (src.path ? ' / ' + src.path : '')
        : src.registry || translate('pnpm 配置的默认源');
      detail = data.name + '@' + data.version + '\n' + origin +
        '\n\n' + translate('将下载此版本及其依赖，安装后默认停用。仅安装你信任的来源。');
    } else if (action === 'start') {
      message = '运行以下 DSH 原生扩展？';
      detail = data.map(item => item.name + '@' + item.version).join('\n') +
        '\n\n' + translate('扩展会以你的系统用户权限执行代码，可读写文件和访问网络。独立进程不能隔离这些权限。仅运行你信任的扩展。');
    } else if (action === 'invoke') {
      message = '允许本次 DSH 扩展工具调用？';
      detail = data.adapterId + '  /  ' + data.name + '\n\n' + data.args;
    } else return false;
    detail = detail.replace(/[\u202a-\u202e\u2066-\u2069]/g,
      ch => '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
    if (detail.length > 4000) throw Object.assign(Error(), { code: 'DSH_INVALID_REQUEST' });
    // Localize only our copy. Package identities, sources and tool arguments
    // must stay exactly as displayed, even if they happen to match a UI label.
    const { response } = await dialog.showMessageBox(win, {
      type: 'warning', message: translate(message), detail,
      buttons: [translate('取消'), translate('允许此次操作')], defaultId: 0, cancelId: 0, noLink: true,
    });
    return response === 1 && workspace() === win && trusted(view, frame);
  };
}

module.exports = { install };
