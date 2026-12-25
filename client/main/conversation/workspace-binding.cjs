'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { directoryIdentity, statIdentity } = require('./directory-identity.cjs');
const { assertNoLinks } = require('../plugin-resources');
const metadata = require('./metadata-snapshot.cjs');
const deliveryWorkspaces = require('./delivery-workspace.cjs');
const AUTOMATION_REF = /^chat-([a-z0-9]+)-[a-z0-9]{4}$/;

const changed = reason => Object.assign(Error(reason), { code: 'WORKSPACE_RELOCATION_REQUIRED' });
const cancelled = reason => Object.assign(Error(reason), { code: 'WORKSPACE_RELOCATION_CANCELLED' });
const unavailableRecord = reason => Object.assign(Error(reason), { code: 'WORKSPACE_RECORD_UNAVAILABLE' });
const samePath = (left, right) => Boolean(left && right && !path.relative(left, right));
function observe(cwd) {
  if (!path.isAbsolute(cwd || '')) throw changed('会话工作目录无效');
  const actual = fs.realpathSync.native(cwd);
  const identity = directoryIdentity(actual);
  if (!identity) throw changed('此文件系统无法验证目录身份，请选择支持文件标识的本地工作目录');
  return { cwd: actual, identity };
}
function available(cwd) {
  try { return observe(cwd); } catch { return null; }
}
function fileFor(app, id) {
  if (!id) throw changed('无法确定工作目录所属的会话');
  return path.join(app.getPath('userData'), 'conversation-workspaces',
    crypto.createHash('sha256').update(id).digest('hex') + '.json');
}
function validAutomationRef(binding) {
  const ref = binding.automationRef;
  return ref === undefined || (typeof ref === 'string' && AUTOMATION_REF.test(ref) &&
    ref === path.basename(binding.cwd) && binding.scratchRef === undefined && !binding.deliveryWorkspaceKey &&
    !binding.replaced && !binding.unverifiedAliases?.length);
}
function read(app, id, observed) {
  const file = fileFor(app, id);
  let bytes, stat;
  for (let attempt = 0; attempt < 2; attempt++) {
    try { ({ bytes, stat } = metadata.read(path.dirname(file), file, { maxBytes: 256 * 1024 })); break; }
    catch (error) {
      if (!attempt && error.code === 'ENOENT') return null;
      if (!attempt && error.code === 'CONVERSATION_METADATA_CHANGED') continue;
      if (['EACCES', 'EPERM'].includes(error.code))
        throw unavailableRecord('无法读取会话工作目录记录，请检查本机账号的文件读取权限后重试');
      if (['CONVERSATION_METADATA_CHANGED', 'EBUSY', 'ENOENT'].includes(error.code))
        throw unavailableRecord('会话工作目录记录在读取时变化或被占用，请重新打开会话');
      throw unavailableRecord('无法安全读取会话工作目录记录，请检查本地存储和记录文件是否为普通文件');
    }
  }
  try {
    // Windows backup and text tools can preserve JSON with a Unicode BOM.
    let encoding = 'utf-8';
    if (bytes[0] === 0xff && bytes[1] === 0xfe) encoding = 'utf-16le';
    else if (bytes[0] === 0xfe && bytes[1] === 0xff) encoding = 'utf-16be';
    const value = JSON.parse(new TextDecoder(encoding, { fatal: true }).decode(bytes));
    if (value.version !== 1 || !path.isAbsolute(value.cwd) || typeof value.identity !== 'string' ||
        (value.scratchRef !== undefined && typeof value.scratchRef !== 'string') || !validAutomationRef(value) ||
        (value.deliveryWorkspaceKey !== undefined && !deliveryWorkspaces.validKey(value.deliveryWorkspaceKey)) ||
        (value.replaced !== undefined && typeof value.replaced !== 'boolean') ||
        !Array.isArray(value.aliases) || !Array.isArray(value.unverifiedAliases) ||
        ![...value.aliases, ...value.unverifiedAliases].every(p => typeof p === 'string' && path.isAbsolute(p)))
      throw Error();
    observed?.(stat);
    return value;
  } catch {
    throw unavailableRecord('会话工作目录记录的格式无效，请从可信的本机备份恢复该记录后重试');
  }
}
function check(binding, executionCwd = binding.cwd) {
  const actual = available(executionCwd);
  if (!actual || actual.identity !== binding.identity || !samePath(actual.cwd, binding.cwd))
    throw changed('会话工作目录已移动或被替换，请重新定位工作目录后再发送');
}
function write(app, id, binding, previous) {
  check(binding);
  if (!validAutomationRef(binding)) throw changed('工作目录已变化，请重新打开会话');
  const current = read(app, id);
  if (JSON.stringify(binding) === JSON.stringify(current)) return current;
  if (JSON.stringify(previous) !== JSON.stringify(current)) throw changed('工作目录已变化，请重新打开会话');
  const file = fileFor(app, id), dir = path.dirname(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  assertNoLinks(dir, file);
  // Keep the JSON extension so Windows can replace the binding atomically.
  const temporary = path.join(dir, crypto.randomUUID() + '.tmp.json');
  try {
    fs.writeFileSync(temporary, JSON.stringify(binding), { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally { fs.rmSync(temporary, { force: true }); }
  return binding;
}
function bindDelivery(app, id, binding, workspace) {
  deliveryWorkspaces.root(binding.cwd, workspace);
  if (!workspace || binding.deliveryWorkspaceKey !== undefined && binding.deliveryWorkspaceKey !== workspace.key)
    throw changed('已记录的会话成果目录与当前运行不一致');
  return write(app, id, { ...binding, deliveryWorkspaceKey: workspace.key }, binding);
}
function forget(app, id) {
  require('../access-control/conversation-grants.cjs').forget(app, id);
  const file = fileFor(app, id);
  assertNoLinks(app.getPath('userData'), file);
  fs.rmSync(file, { force: true });
}
function capture(cwd) {
  const actual = observe(cwd);
  return { version: 1, ...actual, aliases: [...new Set([path.resolve(cwd), actual.cwd])], unverifiedAliases: [] };
}
async function sibling(previous) {
  if (!previous.identity) return null;
  // Search only the direct parent, and only on a miss. A larger move can be
  // resolved using the system folder picker without indexing the filesystem.
  try {
    const parent = path.dirname(previous.cwd), entries = await fs.promises.opendir(parent);
    let count = 0, match = null;
    const until = Date.now() + 1500;
    for await (const entry of entries) {
      if (++count > 1024 || Date.now() > until) return null;
      if (!entry.isDirectory()) continue;
      const child = path.join(parent, entry.name);
      let identity;
      try { identity = statIdentity(await fs.promises.stat(child, {bigint: true})); } catch { continue; }
      if (identity === previous.identity) {
        if (match) return null;
        match = available(child);
      }
    }
    return match;
  } catch { return null; }
}
function remountedScratch(previous, current, archivedCwd, workRoot, recorded, ref = previous?.scratchRef) {
  if (process.platform !== 'darwin' || !ref || !current || !workRoot ||
      previous.replaced || previous.unverifiedAliases.length || recorded.nlink !== 1n ||
      !samePath(current.cwd, previous.cwd) || !samePath(current.cwd, archivedCwd)) return null;
  // macOS can renumber the device after a reboot. Only recover a recorded
  // scratch allocation on the profile's local volume, with the same file ID
  // and birth time. Ordinary project bindings still require the full identity.
  const suffix = /^\d+:([1-9]\d*:[1-9]\d*)$/.exec(previous.identity)?.[1];
  if (!suffix || current.identity !== recorded.dev + ':' + suffix) return null;
  const refreshed = { ...previous, identity: current.identity };
  try {
    return fs.statSync(workRoot, { bigint: true }).dev === recorded.dev && at(refreshed, archivedCwd) &&
      require('./device-history-artifacts.cjs').isScratchDirectory(workRoot, archivedCwd, current.cwd, ref) ? refreshed : null;
  } catch { return null; }
}
// Older account-bound Pi automations did not record scratchRef. A later
// resume can change the catalog ref and active adapter, but the original
// Pi header and the first native user submission still identify the run.
function piAutomationOrigin(app, row, birth) {
  const profile = app.getPath('userData'), file = row.path;
  // The ref precedes configuration reads and mkdir. Allow a short delay
  // here only. The recorded inode and nanosecond birth time must match exactly.
  const stamp = AUTOMATION_REF.exec(path.basename(row.cwd))?.[1];
  const allocated = Number.parseInt(stamp, 36);
  if (!Number.isSafeInteger(allocated) || allocated.toString(36) !== stamp || allocated > birth || birth - allocated > 1000 ||
      !file?.startsWith(path.join(profile, 'pi-agent', 'sessions') + path.sep) ||
      path.resolve(file) !== file || !file.endsWith('.jsonl')) return false;
  const { bytes, stat } = metadata.read(profile, file, { prefix: true, maxBytes: 256 * 1024, maxFileBytes: Infinity });
  if (stat.nlink !== 1n) return false;
  const end = bytes.indexOf(10);
  if (end < 0) return false;
  const header = JSON.parse(bytes.toString('utf8', 0, end)), started = Date.parse(header.timestamp);
  if (header.type !== 'session' || header.id !== row.id || header.cwd !== row.cwd || header.parentSession ||
      !(started >= birth && started <= birth + 60000)) return false;
  for (let from = end + 1, to; (to = bytes.indexOf(10, from)) !== -1; from = to + 1) {
    const entry = JSON.parse(bytes.toString('utf8', from, to));
    if (entry.type === 'session' || entry.customType === 'soduwork.workspace.moved') return false;
    if (entry.type === 'message' && entry.message?.role === 'user')
      return !entry.soduworkInherited && typeof entry.message.submissionId === 'string' && /^automation-\S+$/.test(entry.message.submissionId);
  }
  return false;
}
function verifiedAutomation(app, row, actor, binding) {
  const profile = app.getPath('userData'), hub = new URL(actor.identity.hub).origin;
  if (!row.creator?.account || row.creator.account !== require('../device-auth-request').accountId(actor.identity) ||
      new URL(row.creator.hub).origin !== hub) return false;
  const memory = metadata.read(profile, path.join(profile, 'session-memory-bindings', path.basename(fileFor(app, row.id))));
  const saved = JSON.parse(memory.bytes);
  if (memory.stat.nlink !== 1n || !Array.isArray(saved.ids) || (!saved.ids.length && saved.historyProtection !== 'account') ||
      new URL(saved.hub).origin !== hub ||
      !require('../platform-connections/runtime.cjs').scopeMatches(saved.owner, actor.identity, actor.candidates)) return false;
  const record = require('./runtime-segments').read(app, row.id, true);
  if (record && (record.active.adapterId !== row.adapterId || record.cwd !== row.cwd ||
      record.deviceShared || record.deviceTransferId || record.savedCopy)) return false;
  if (row.runtimeConversationId && (!record || row.runtimeConversationId !== row.id)) return false;
  require('./history-access').assertOwner(app, row.id, actor, row);
  if (binding.automationRef) return true;
  // After a runtime switch the index points to the active Runner. Only
  // the original Pi segment can establish how this workspace was allocated.
  const origin = record ? record.segments.find(part => part.adapterId === 'pi' && part.sessionId === row.id) : row;
  if (!origin?.path || (record ? record.originAdapter : row.adapterId) !== 'pi' ||
      (record && record.active.path !== row.path)) return false;
  return piAutomationOrigin(app, { ...row, path: origin.path }, Number(BigInt(binding.identity.split(':')[2]) / 1000000n));
}
async function remountedAutomation(app, id, previous, current, archivedCwd, workRoot, recorded, automation, validate) {
  if (process.platform !== 'darwin' || !automation.actor?.authenticated || !validate || !previous || !current ||
      previous.scratchRef !== undefined || previous.deliveryWorkspaceKey || previous.aliases.length !== 1 ||
      previous.aliases[0] !== current.cwd || archivedCwd !== current.cwd) return null;
  const name = previous.automationRef || path.basename(current.cwd);
  if (!AUTOMATION_REF.test(name) || !workRoot || current.cwd !== path.join(workRoot, 'temp', name)) return null;
  const refreshed = remountedScratch(previous, current, archivedCwd, workRoot, recorded, name);
  if (!refreshed) return null;
  const { actor, row, session } = automation;
  const requirements = require('./requirement-history-preview.cjs');
  const original = candidate => candidate?.id === id && candidate.cwd === current.cwd &&
    requirements.localRow(candidate) && !requirements.eligible(candidate) && !candidate.workOnly &&
    !candidate.deliveryWorkspaceKey && !candidate.continuedSavedCopy && !candidate.savedCopyRunRef;
  if (!original(row) || !session?.indexedHistoryRow) return null;
  const latest = await session.indexedHistoryRow(id);
  if (!original(latest) || latest.path !== row.path || latest.adapterId !== row.adapterId ||
      latest.creator?.account !== row.creator?.account || latest.creator?.hub !== row.creator?.hub) return null;
  await validate();
  try {
    if (!verifiedAutomation(app, latest, actor, previous)) return null;
    const binding = fs.lstatSync(fileFor(app, id), { bigint: true });
    if (binding.nlink !== 1n || binding.dev !== recorded.dev || binding.ino !== recorded.ino ||
        binding.ctimeNs !== recorded.ctimeNs || binding.mtimeNs !== recorded.mtimeNs) return null;
  } catch { return null; }
  // Restore only directory identity. Do not grant scratch artifact ownership.
  return refreshed;
}
// Verify a remount for a protected preview without committing a new binding.
// Execution always runs resolve again against the then-current account.
async function previewRemount(app, row, previous, recorded, { actor, session, workRoot, validate }) {
  if (process.platform !== 'darwin' || !validate || !workRoot) return null;
  const current = available(previous.cwd), root = workRoot({ create: false });
  return remountedScratch(previous, current, row.cwd, root, recorded) ||
    remountedAutomation(app, row.id, previous, current, row.cwd, root, recorded, { actor, row, session }, validate);
}
async function resolve(app, id, archivedCwd, { workRoot, fallback, choose, confirmReplacement, validate, automation } = {}) {
  let recorded;
  const previous = read(app, id, stat => { recorded = stat; });
  const source = previous?.cwd || archivedCwd || fallback?.();
  if (!source || !path.isAbsolute(source)) throw changed('请在来源电脑重新定位工作目录');
  const current = available(source);
  if (previous && current?.identity === previous.identity && samePath(source, current.cwd)) return previous;
  if (!previous && current) return write(app, id, capture(source), null);
  const refreshed = remountedScratch(previous, current, archivedCwd, workRoot, recorded);
  if (refreshed) {
    await validate?.();
    return write(app, id, refreshed, previous);
  }
  if (automation) {
    const restored = await remountedAutomation(app, id, previous, current, archivedCwd, workRoot, recorded, automation, validate);
    if (restored) return write(app, id, restored, previous);
  }
  let next = previous && await sibling(previous);
  if (!next) {
    if (!choose) throw changed('原工作目录不可用，请在来源电脑重新定位工作目录');
    const selected = await choose(source, Boolean(previous?.identity));
    if (!selected) throw cancelled('尚未选择工作目录，会话内容已保留');
    next = observe(selected);
    if (previous && next.identity !== previous.identity) {
      if (!confirmReplacement) throw changed('所选目录与原工作目录的身份不符，请选择改名或移动后的原目录');
      const { protectedPath } = require('../access-control/policy');
      if (protectedPath(selected, false) || protectedPath(next.cwd, false))
        throw changed('所选位置是受保护的目录，请选择普通项目目录');
      const oldPaths = [...new Set([...previous.aliases, ...previous.unverifiedAliases])];
      // An archived native policy may identify a workspace by path alone. A
      // different folder at any old alias cannot disambiguate that policy.
      if (oldPaths.some(old => samePath(old, next.cwd)))
        throw changed('此路径已被其他目录占用。请选择原目录，或选择一个新路径并重新授权');
      if (!await confirmReplacement(source, next.cwd)) throw cancelled('尚未更换工作目录，会话内容已保留');
      await validate?.({ replacement: true });
      check(next);
      if (JSON.stringify(read(app, id)) !== JSON.stringify(previous)) throw changed('工作目录已变化，请重新打开会话');
      require('../access-control/conversation-grants.cjs').forget(app, id);
      return write(app, id, { version: 1, ...next, replaced: true,
        ...(previous.deliveryWorkspaceKey ? { deliveryWorkspaceKey: previous.deliveryWorkspaceKey } : {}),
        aliases: [next.cwd], unverifiedAliases: oldPaths }, previous);
    }
  }
  await validate?.();
  const aliases = [...new Set([...(previous?.aliases || []), next.cwd])];
  const unverifiedAliases = previous?.unverifiedAliases || [...new Set([
    path.resolve(source), require('../access-control/policy').canonical(source)])];
  return write(app, id, {version: 1, ...next, ...(previous?.replaced ? {replaced: true} : {}),
    ...(previous?.deliveryWorkspaceKey ? { deliveryWorkspaceKey: previous.deliveryWorkspaceKey } : {}), aliases, unverifiedAliases}, previous);
}
function matches(binding, old) {
  return Boolean(binding && path.isAbsolute(old || '') &&
    binding.aliases.some(alias => samePath(alias, old)) &&
    !binding.unverifiedAliases.some(alias => samePath(alias, old)));
}
function rebasePolicy(policy, binding) {
  if (!binding || !policy) return policy;
  if (binding.unverifiedAliases.some(alias => samePath(alias, policy.workspaceRoot))) {
    return { ...policy, mode: policy.mode === 'readonly' ? 'readonly' : 'standard',
      revision: policy.revision + 1, workspaceRoot: binding.cwd };
  }
  if (matches(binding, policy.workspaceRoot) && !samePath(policy.workspaceRoot, binding.cwd))
    return { ...policy, workspaceRoot: binding.cwd, revision: policy.revision + 1 };
  return policy;
}
function at(binding, cwd) {
  const actual = available(cwd);
  return Boolean(actual && actual.identity === binding.identity && samePath(actual.cwd, binding.cwd));
}
function ownsScratch(binding, workRoot, cwd, root = binding?.cwd) {
  if (!binding?.scratchRef || binding.automationRef || !workRoot || !samePath(root, binding.cwd) || !at(binding, cwd)) return false;
  try {
    return require('./device-history-artifacts.cjs').isScratchDirectory(workRoot, cwd, binding.cwd, binding.scratchRef);
  } catch { return false; }
}
// Prebuilt work forms used UUID allocations before a runtime ref existed.
// This verifies their original directory for capture only; it grants no policy.
function ownsBoundScratch(binding, workRoot, cwd, root) {
  if (!binding || binding.scratchRef || binding.deliveryWorkspaceKey || binding.replaced || binding.unverifiedAliases.length ||
      !/^chat-[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(path.basename(binding.cwd))) return false;
  return ownsScratch({ ...binding, scratchRef: path.basename(binding.cwd) }, workRoot, cwd, root);
}
function recoverScratch(app, row, workRoot, receipt, originAdapter) {
  if (!workRoot || !receipt?.firstTurnAt || !originAdapter) return;
  let recorded;
  const binding = read(app, row.id, stat => { recorded = stat; });
  if (!binding || binding.scratchRef || binding.automationRef || binding.replaced || binding.unverifiedAliases.length || recorded.nlink !== 1n) return;
  const artifacts = require('./device-history-artifacts.cjs');
  const window = artifacts.allocation(row, workRoot, receipt), firstTurn = artifacts.epoch(receipt.firstTurnAt);
  // Runner timestamps its user event to the second. It can precede a fractional dispatch start.
  if (!window || !firstTurn || firstTurn > window.end) return;
  // A binding first observed after the original run could describe a replacement at the same path.
  if (Number(recorded.ctimeNs) / 1e6 > firstTurn || Number(recorded.mtimeNs) / 1e6 > firstTurn) return;
  if (originAdapter !== 'pi' && require('../agent-runtime/runner-adapter')
    .runnerRefForDispatch('chat:' + receipt.taskId + ':' + originAdapter) !== row.id) return;
  const owned = { ...binding, scratchRef: receipt.taskId };
  const verified = ownsScratch(owned, workRoot, row.cwd) ? owned :
    remountedScratch(owned, available(row.cwd), row.cwd, workRoot, recorded);
  if (verified) write(app, row.id, verified, binding);
}
async function runnerPolicy(app, resume, binding, rpc = require('../runner-runtime').rpc) {
  const segments = require('./runtime-segments');
  const record = segments.read(app, resume.id);
  const ref = record?.active.path || resume.path || resume.id;
  const reply = await rpc('job.session', { ref, historyRead: true, since: 0, limit: 1 }, 5000);
  const data = reply?.data;
  if (!reply?.ok || !data?.ok || data.ref !== ref || data.cli !== resume.adapterId ||
      !samePath(data.workDir, resume.cwd) || data.deviceTransfer?.schemaVersion !== 1 ||
      data.deviceTransfer.quiescent !== true)
    throw changed('原执行段尚未确认结束，请先停止执行或恢复原目录');
  const rules = require('../access-control/policy');
  const value = [data.nextAccessPolicy, data.accessPolicy, record?.accessPolicy].find(policy => policy?.schema);
  if (value && binding.replaced && binding.unverifiedAliases.some(old => samePath(old, data.workDir)) &&
      !binding.unverifiedAliases.some(old => samePath(old, value.workspaceRoot)))
    throw changed('原执行段的授权目录与原工作目录不符，请重新确认权限');
  // Historic CLI permission modes do not carry a portable elevation receipt.
  return value ? rules.normalize(rebasePolicy(value, binding), binding.cwd)
    : rules.create('readonly', binding.cwd);
}
async function pick(window, cwd, known) {
  const options = { title: known ? '选择改名或移动后的原工作目录' : '重新定位工作目录（需重新授权）',
    message: '原工作目录不可用：' + cwd, defaultPath: path.dirname(cwd), properties: ['openDirectory'] };
  const { dialog } = require('electron');
  const result = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
  return !result.canceled && result.filePaths?.[0];
}
async function confirmReplacement(window, old, selected) {
  const options = { type: 'warning', title: '更换本会话的工作目录', message: '所选位置是另一个目录。',
    detail: '原位置：' + old + '\n新位置：' + selected + '\n继续后，在新目录中使用只读或标准权限。原目录的完全访问和具体操作授权将失效。',
    buttons: ['取消', '更换目录并重新授权'], defaultId: 0, cancelId: 0, noLink: true };
  const { dialog } = require('electron');
  const answer = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
  return answer.response === 1;
}
module.exports = { forget, capture, check, write, read, bindDelivery, resolve, matches, rebasePolicy, pick, confirmReplacement,
  samePath, at, previewRemount, ownsScratch, ownsBoundScratch, recoverScratch, runnerPolicy };
