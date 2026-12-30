/* Interactive checkpoints for existing connections in the desktop conversation. */
(function (global) {
  'use strict';
  const t = text => global.SoduWorkI18n?.translateText?.(text) || text;
  function start(flow, request) {
    const option = (id, label, action, primary = false, extra) =>
      ({ id, label, primary, run: () => flow.answer(action, extra) });
    if (request.paused === true) return flow.ask(request.title, '', [option('resume', '继续', 'resume', true)]);
    if (request.kind === 'confirm' && typeof request.preview === 'string' && request.preview.trim())
      return flow.ask(request.title, request.preview, [option('approve', '确认执行', 'approve', true)]);
    if (request.kind === 'select' && request.reader === true) {
      if (!flow.questions || !Array.isArray(request.options) || request.options.length < 2) return flow.cancel();
      const match = text => typeof text === 'string' && request.options.find(item =>
        item.name === '#' + text.trim().replace(/^#/, ''));
      return flow.questions({
        questions: [{
          key: 'connection', type: 'select', required: true, allowCustom: true, label: t(request.title),
          options: request.options.map(item => ({ value: item.name, label: item.name })),
        }],
        validateReply: text => match(text) ? undefined : '请选择上方连接，或输入完整的连接名称。',
      }, answer => {
        const selected = match(answer?.connection);
        return selected ? flow.answer('select', { key: selected.key }) : flow.cancel();
      });
    }
    if (request.kind === 'select' && Array.isArray(request.options) && request.options.length)
      return flow.ask(request.title, '', request.options.map((item, index) => {
        const account = item.source === 'company' ? '团队' : '个人';
        const label = [t(item.source === 'service' ? '团队账号' : account), item.name,
          global.SoduWorkConnectorTags.format(item.tags)].filter(Boolean).join(' · ');
        return { ...option('use-' + index, label, 'select', false, { key: item.key }), aliases: [String(index + 1)] };
      }));
    if (request.kind === 'retry' && request.retry === true)
      return flow.ask(request.title, request.label, [option('retry', '重试', 'retry', true)]);
    throw new TypeError('Unsupported connector checkpoint');
  }

  global.SoduWorkConnectorRuntimePrompts = Object.freeze({
    start,
    cancel: request => request.paused || request.kind === 'confirm' || request.reader || request.renewing ? 'cancel' : 'pause',
    status(action) {
      if (action === 'pause') return '已暂停连接';
      return action === 'cancel' ? '已取消这次操作。' : '正在核对连接配置…';
    },
    expired: '连接请求已失效，请在当前会话重试',
  });
})(window);
