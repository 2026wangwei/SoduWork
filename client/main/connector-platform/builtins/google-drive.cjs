'use strict';

const { reject, record, token, page, updatedDate } = require('./reviewed-list.cjs');
const declaration = require('./google-drive.connector.json');
const pagedTool = 'list_files';
// Policy receipts include this profile. Bump revision for wire or projection changes.
const profile = Object.freeze({ revision: 1, query: 'trashed = false', size: 10 });
const categories = new Map([
  ['application/vnd.google-apps.folder', 'folder'],
  ['application/vnd.google-apps.document', 'document'],
  ['application/vnd.google-apps.spreadsheet', 'spreadsheet'],
  ['application/vnd.google-apps.presentation', 'presentation'],
  ['application/pdf', 'pdf'],
  ['text/plain', 'text'],
]);

function fileId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{10,128}$/.test(id)) reject();
  return id;
}

function command({ tool, args, cursor }) {
  const keys = Object.keys(record(args));
  if (tool === pagedTool && !keys.length) {
    return { action: 'call', tool, arguments: { q: profile.query, page_size: profile.size,
      ...(cursor === undefined ? {} : { page_token: token(cursor) }) } };
  }
  if (tool === 'get_file_metadata' && cursor === undefined && keys.length === 1 && keys[0] === 'file_id')
    return { action: 'call', tool, arguments: { file_id: fileId(args.file_id) } };
  reject('SCOPE_DENIED');
}

function entry(file) {
  if (file.trashed !== undefined && file.trashed !== false) reject('SCOPE_DENIED');
  const mime = file.mimeType;
  if (typeof mime !== 'string' || mime.length > 255 || !/^[A-Za-z0-9.+_-]+\/[A-Za-z0-9.+_-]+$/.test(mime)) reject();
  // A name, a MIME subtype or an owner can carry arbitrary text. Publish only fixed labels.
  const family = mime.split('/')[0];
  const category = categories.get(mime) || (['image', 'audio', 'video'].includes(family) ? family : 'other');
  return { id: fileId(file.id), category };
}

function project(request, result) {
  record(result);
  if (request.tool === pagedTool) {
    if (result.incompleteSearch !== undefined && result.incompleteSearch !== false) reject();
    return page(request, result, { items: 'files', key: 'id', size: profile.size, entry }, result.nextPageToken);
  }
  if (request.tool !== 'get_file_metadata' || request.cursor !== undefined) reject('SCOPE_DENIED');
  const row = entry(result);
  if (row.id !== request.args.file_id || typeof result.modifiedTime !== 'string' || !result.modifiedTime.endsWith('Z')) reject();
  return { ...row, modifiedDate: updatedDate(result.modifiedTime) };
}

module.exports = { declaration, provider: 'google-drive', slot: 'soduwork-google-drive-metadata-read',
  family: 'drive', disclosure: '沿用已有 Drive 只读权限。本机可能收到文件名、链接和所有者，Agent 仅见序号、类型和日期。',
  target: 'https://www.googleapis.com · Google Drive', profile, pagedTool, command, project };
