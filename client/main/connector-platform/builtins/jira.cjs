'use strict';

const { reject, record, token, page, updatedDate } = require('./reviewed-list.cjs');
const declaration = require('./jira.connector.json');
const pagedTool = 'search_issues_jql';
// The bundled search has no page-size parameter. Reject oversized pages
// whole rather than discarding rows or changing the upstream tool.
const profile = Object.freeze({ revision: 1, size: 100,
  jql: 'assignee = currentUser() ORDER BY updated DESC, key ASC' });

function issueKey(value) {
  if (typeof value !== 'string' || !/^[A-Z][A-Z0-9]{0,9}-[1-9][0-9]{0,19}$/.test(value)) reject();
  return value;
}

function command({ tool, args, cursor }) {
  const keys = Object.keys(record(args));
  if (tool === pagedTool && !keys.length)
    return { action: 'call', tool, arguments: { jql: profile.jql,
      ...(cursor === undefined ? {} : { next_page_token: token(cursor) }) } };
  if (tool === 'get_issue' && cursor === undefined && keys.length === 1 && keys[0] === 'issue_id_or_key')
    return { action: 'call', tool, arguments: { issue_id_or_key: issueKey(args.issue_id_or_key) } };
  reject('SCOPE_DENIED');
}

function entry(issue) {
  // Names, summaries and status labels are free text. Only a known category
  // may cross the projection boundary. The issue key stays with the host.
  const fields = record(issue.fields);
  const status = record(fields.status);
  const category = record(status.statusCategory).key;
  if (!['new', 'indeterminate', 'done'].includes(category)) reject();
  return { key: issueKey(issue.key), statusCategory: category };
}

function project(request, result) {
  record(result);
  if (request.tool === pagedTool) {
    const { isLast, nextPageToken } = result;
    if (isLast !== undefined && isLast !== (nextPageToken === undefined)) reject();
    return page(request, result, { items: 'issues', key: 'key', size: profile.size, entry }, nextPageToken);
  }
  if (request.tool !== 'get_issue' || request.cursor !== undefined) reject('SCOPE_DENIED');
  const row = entry(result);
  if (row.key !== request.args.issue_id_or_key) reject();
  return { ...row, updatedDate: updatedDate(result.fields.updated) };
}

module.exports = { declaration, provider: 'jira', slot: 'soduwork-jira-assigned-read',
  disclosure: '按列表查询时的负责人筛选，详情不复核转派。本机收到工单摘要，Agent 仅见序号、状态类别和日期。',
  target: 'Jira Cloud · currentUser()', profile, pagedTool, command, project };
