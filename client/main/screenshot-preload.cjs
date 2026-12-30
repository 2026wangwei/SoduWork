'use strict';
const { contextBridge, ipcRenderer } = require('electron');

async function getCapture() {
  const frame = await ipcRenderer.invoke('screenshot-data');
  if (!frame?.bgra) return frame;
  const { bgra, width, height, theme } = frame;
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width > 32768 || height > 32768 || !ArrayBuffer.isView(bgra) ||
      bgra.byteLength !== width * height * 4 || bgra.byteLength > 64 * 1024 * 1024) {
    throw new Error('无法读取屏幕图像。');
  }
  // The DOM is shared across isolated worlds. Paint the IPC copy here so the
  // full-resolution bitmap never needs a second clone through contextBridge.
  const bytes = new Uint8ClampedArray(bgra.buffer, bgra.byteOffset, bgra.byteLength);
  const pixels = bytes.byteOffset % 4 ? bytes.slice() : bytes;
  const words = new Uint32Array(pixels.buffer, pixels.byteOffset, width * height);
  for (let i = 0; i < words.length; i++) {
    // Little-endian Windows desktop pixels are opaque, even with a zero X byte.
    const pixel = words[i];
    words[i] = 0xff000000 | (pixel & 0xff00) | ((pixel & 0xff) << 16) | ((pixel >>> 16) & 0xff);
  }
  const desktop = document.createElement('canvas');
  desktop.id = 'desktopImage';
  desktop.width = width;
  desktop.height = height;
  desktop.getContext('2d', { alpha: false }).putImageData(new ImageData(pixels, width, height), 0, 0);
  document.getElementById(desktop.id).replaceWith(desktop);
  return { bitmapReady: true, width, height, theme };
}

// Deliberately separate from the work window preload. The editor can only read
// its own frozen display and request explicit copy/save/cancel actions.
contextBridge.exposeInMainWorld('screenshotAPI', {
  getCapture,
  ready: () => ipcRenderer.invoke('screenshot-ready'),
  claim: () => ipcRenderer.invoke('screenshot-claim'),
  finish: input => ipcRenderer.invoke('screenshot-finish', { action: input?.action, dataUrl: input?.dataUrl }),
  cancel: () => ipcRenderer.invoke('screenshot-cancel')
});
