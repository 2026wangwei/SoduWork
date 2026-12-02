(function (global) {
  'use strict';
  const places = new Map([
    ['desktop', '桌面'], ['downloads', '下载文件夹'], ['documents', '文档文件夹'],
    ['pictures', '图片文件夹'], ['music', '音乐'], ['videos', '视频文件夹'],
  ]);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { isKnownPlace: place => places.has(place) };
    return;
  }
  if (!global.soduWorkAPI || !/^Win/.test(global.navigator.platform)) return;

  const t = source => global.SoduWorkI18n?.t(source, source) || source;
  function choose() {
    return new Promise(resolve => {
      const dialog = document.createElement('dialog');
      const title = document.createElement('h2');
      title.textContent = t('快捷访问');
      dialog.className = 'windows-file-places';
      dialog.setAttribute('aria-label', title.textContent);
      const list = document.createElement('div');
      dialog.append(title, list);
      function finish(place) {
        dialog.close();
        dialog.remove();
        resolve(place);
      }
      for (const [place, label] of [...places, ['', '浏览其他位置'], [null, '取消']]) {
        const button = document.createElement('button');
        button.type = 'button';
        button.textContent = t(label);
        button.addEventListener('click', () => finish(place));
        list.append(button);
      }
      dialog.addEventListener('cancel', event => { event.preventDefault(); finish(null); });
      document.body.append(dialog);
      dialog.showModal();
    });
  }

  function bindInput(input, onError) {
    if (!input || typeof global.showOpenFilePicker !== 'function') return;
    input.addEventListener('click', async event => {
      event.preventDefault();
      try {
        const place = await choose();
        if (place === null || !input.isConnected) return;
        if (!place) {
          input.showPicker();
          return;
        }
        const handles = await global.showOpenFilePicker({ startIn: place, multiple: input.multiple });
        const files = await Promise.all(handles.map(handle => handle.getFile()));
        if (!input.isConnected) return;
        const selection = new DataTransfer();
        files.forEach(file => selection.items.add(file));
        input.files = selection.files;
        input.dispatchEvent(new Event('change', { bubbles: true }));
      } catch (error) {
        if (error.name !== 'AbortError') onError(error);
      }
    });
  }
  global.SoduWorkFilePlaces = { choose, bindInput };
})(globalThis);
