'use strict';

// This narrow adapter reuses the installed personal provider. Keep the
// provider's wire arguments and response shape out of the general reader.
const declaration = require('./gmail.connector.json');
const pagedTool = 'list_messages';
// Bump revision for any change in the upstream contract or projection.
const profile = Object.freeze({ revision: 1, label: 'INBOX', size: 10, format: 'metadata' });
function reject(code = 'RESULT_MISMATCH') { throw Object.assign(Error(code), { code }); }
function messageId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{10,128}$/.test(id)) reject();
  return id;
}

function command({ tool, args, cursor }) {
  if (tool === pagedTool && !Object.keys(args).length) {
    return { action: 'call', tool, arguments: { label_ids: [profile.label], max_results: profile.size,
      ...(cursor === undefined ? {} : { page_token: cursor }) } };
  }
  if (tool === 'get_message' && cursor === undefined && Object.keys(args).length === 1) {
    return { action: 'call', tool, arguments: { message_id: messageId(args.message_id), format: profile.format } };
  }
  reject('SCOPE_DENIED');
}

function project(request, result) {
  if (!result || typeof result !== 'object' || Array.isArray(result) || result.error) reject();
  if (request.tool === pagedTool) {
    // The API can omit an empty array. Do not treat an arbitrary payload
    // or an unexpected envelope as a successful empty search.
    const { messages = [], nextPageToken } = result;
    if (!Array.isArray(messages) || (!Object.hasOwn(result, 'messages') && result.resultSizeEstimate !== 0) ||
        (nextPageToken !== undefined && (!messages.length || typeof nextPageToken !== 'string'))) reject();
    if (messages.length > profile.size) reject('LIMIT_EXCEEDED');
    const rows = messages.map((message, index) => ({ id: messageId(message?.id), position: index + 1 }));
    return { raw: { messages: rows }, ...(nextPageToken === undefined ? {} : { next: nextPageToken }) };
  }
  const { id, labelIds, payload } = result;
  if (id !== request.args.message_id || !Array.isArray(payload?.headers)) reject();
  if (!Array.isArray(labelIds) || !labelIds.includes(profile.label)) reject('SCOPE_DENIED');
  const data = { id };
  for (const header of payload.headers) {
    const key = typeof header?.name === 'string' && header.name.toLowerCase();
    if (key !== 'subject' && key !== 'date') continue;
    const { value } = header;
    if (Object.hasOwn(data, key) || typeof value !== 'string' || value.includes(id) ||
        (typeof result.threadId === 'string' && result.threadId && value.includes(result.threadId))) reject();
    data[key] = value;
  }
  return data;
}

module.exports = { declaration, provider: 'gmail', slot: 'soduwork-gmail-inbox-read', target: 'https://gmail.googleapis.com · INBOX',
  family: 'mail', disclosure: '本机读取收件箱元数据。Agent 可见所选邮件的主题和日期，主题可能含个人信息。',
  profile, pagedTool, command, project };
