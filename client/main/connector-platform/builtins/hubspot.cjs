'use strict';

const { reject, record, token, page, updatedDate } = require('./reviewed-list.cjs');
const declaration = require('./hubspot.connector.json');
const pagedTool = 'list_contacts';
const profile = Object.freeze({ revision: 1, size: 10 });
const stages = new Set(['subscriber', 'lead', 'marketingqualifiedlead', 'salesqualifiedlead',
  'opportunity', 'customer', 'evangelist', 'other']);

function contactId(value) {
  if (typeof value !== 'string' || !/^[0-9]{5,20}$/.test(value)) reject();
  return value;
}

function command({ tool, args, cursor }) {
  const keys = Object.keys(record(args));
  if (tool === pagedTool && !keys.length)
    return { action: 'call', tool, arguments: { limit: profile.size,
      ...(cursor === undefined ? {} : { after: token(cursor) }) } };
  if (tool === 'get_contact' && cursor === undefined && keys.length === 1 && keys[0] === 'contact_id')
    return { action: 'call', tool, arguments: { contact_id: contactId(args.contact_id) } };
  reject('SCOPE_DENIED');
}

function entry(contact) {
  if (contact.archived !== false) reject('SCOPE_DENIED');
  // The legacy provider also fetches names and email. Do not pass those
  // fields, custom stage labels or custom stage IDs into the read graph.
  const stage = record(contact.properties).lifecyclestage;
  if (stage !== null && !stages.has(stage)) reject();
  return { id: contactId(contact.id), lifecycleStage: stage ?? 'unset' };
}

function project(request, result) {
  record(result);
  if (request.tool === pagedTool) {
    let next;
    if (Object.hasOwn(result, 'paging')) {
      const paging = record(result.paging);
      next = record(paging.next).after;
      if (next === undefined) reject();
    }
    return page(request, result, { items: 'results', key: 'id', size: profile.size, entry }, next);
  }
  if (request.tool !== 'get_contact' || request.cursor !== undefined) reject('SCOPE_DENIED');
  const row = entry(result);
  if (row.id !== request.args.contact_id) reject();
  return { ...row, updatedDate: updatedDate(result.updatedAt) };
}

module.exports = { declaration, provider: 'hubspot', slot: 'soduwork-hubspot-contacts-read',
  disclosure: '本机可能收到联系人姓名和邮箱，Agent 仅见序号、标准生命周期阶段和日期。',
  target: 'https://api.hubapi.com · Contacts', profile, pagedTool, command, project };
