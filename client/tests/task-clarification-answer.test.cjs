'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { asksForInput } = require('../main/pi-session/task-clarification.cjs');

const user = {role:'user', submissionId:'current', text:'Prepare an article'};
const question = '等待需求补充：请提供已获授权的采访材料。';
const answer = text => ({role:'assistant', done:true, blocks:[{kind:'text', text}]});
const result = (...messages) => ({ok:true, snapshot:{messages}});
const check = text => asksForInput(result(user, answer(text)), user.submissionId);

test('recognizes the original writing clarification and direct requests that defer work', () => {
  for (const text of [
    '这项需求要求先确认再成文。请先确认主题、体裁、篇幅、用途。确认后我再动笔。',
    '动笔前需要先明确用途。请确认：你希望写给哪些读者？',
    'Before I start, please confirm the reporting period.',
    'Could you provide the approved figures? Once you confirm, I will finish the report.',
  ]) assert.equal(check(text), true, text);
});

test('completed text deliverables, instructions, suggestions and examples stay ordinary', () => {
  for (const text of [
    '安装流程整理如下。开始前请确认已关闭正在运行的应用。随后运行安装程序，选择目标目录，再重新打开应用。以上就是完整操作步骤。',
    '报告已按要求整理完毕。审批流程规定：开始前，请提供签字材料；随后经办人负责存档。',
    '我已写完初稿。你希望采用更轻松的文风吗？',
    'Before installation, please confirm the voltage. Connect the cable and press Start.',
    '动笔前，我已确认读者范围。以下是全文；请审阅。',
  ]) assert.equal(check(text), false, text);
});

test('requires the actual final marker outside quotations and fenced or indented code', () => {
  assert.equal(check('材料说明。'.repeat(5000) + '\r\n' + question + '\r\n'), true);
  assert.equal(check('Summary\nWaiting for requirement input: Which approved source should I use?'), true);
  for (const text of [question + '\n以上仅为示例。', '> ' + question, '    ' + question,
    '```markdown\n' + question, '~~~~\n' + question + '\n~~~~', '````\n```\n' + question + '\n```\n````',
    '说明。\n> Before I start, please confirm the reporting period.']) assert.equal(check(text), false, text);
});

test('uses only the last settled assistant in the current submission or a proven new legacy boundary', () => {
  const old = {role:'user', text:'Earlier request', sentAt:10};
  const current = {role:'user', text:'New request', sentAt:20};
  assert.equal(asksForInput(result(old, answer(question), current, answer(question)), 'current', {...old}), true);
  for (const [view, previous] of [
    [result(old, answer(question)), old],
    [result(current, answer(question))],
    [result(old, answer(question), current, answer(question)), {...old, text:'unrelated'}],
    [result({...user, submissionId:'foreign'}, answer(question))],
    [result(old, answer(question), user)],
    [result(user, answer(question), answer('The report is complete.'))],
    [result(user, {...answer(question), done:false})],
    [result(user, {role:'assistant', blocks:[{kind:'thinking', text:question}]})],
    [result(user, {role:'assistant', blocks:{}})],
    [{ok:false, snapshot:{messages:[user, answer(question)]}}],
  ]) assert.equal(asksForInput(view, 'current', previous), false);
});
