'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { assertNoLinks } = require('../plugin-resources');
const { connectionScope } = require('../platform-connections/runtime.cjs');

const locked = '本机连接器安全存储不可用，请解锁系统密钥库后重试';
const changed = '连接已变化，请刷新后重试';

// Keep disabled declarations outside the executable directory. The directory
// and authenticated-data prefix are selected by trusted callers only.
function vault(options) { return createVault(options, 'personal'); }
function definitionVault(options) { return createVault(options, 'definitions'); }
function bindingVault(options) { return createVault(options, 'reader-bindings'); }
function browserVault(options) { return createVault(options, 'browser-pins'); }

function createVault({ app, safeStorage, identityOf }, directory) {
  const root = app.getPath('userData');
  function filename(owner) {
    if (!/^[0-9a-f]{32}$/.test(owner)) throw Error(locked);
    const target = path.join(root, 'platform-connections', directory, owner + '.bin');
    assertNoLinks(root, target);
    return target;
  }

  function available() {
    if (safeStorage?.isEncryptionAvailable() !== true) throw Error(locked);
    const backend = safeStorage.getSelectedStorageBackend?.();
    if (backend === 'basic_text' || (process.platform === 'linux' &&
        safeStorage.getSelectedStorageBackend && (!backend || backend === 'unknown'))) throw Error(locked);
  }

  function unwrap(bytes) {
    // Electron v10 on Linux is the basic backend, even if the current
    // process now has a working keyring. macOS and Windows use other rules.
    if (!Buffer.isBuffer(bytes) || !bytes.length ||
        (process.platform === 'linux' && bytes.subarray(0, 3).equals(Buffer.from('v10')))) throw Error(locked);
    const value = safeStorage.decryptString(bytes);
    const key = Buffer.from(value, 'base64');
    if (key.length !== 32 || key.toString('base64') !== value ||
        bytes.equals(key) || bytes.equals(Buffer.from(value))) throw Error(locked);
    return key;
  }

  function read(owner) {
    try {
      const file = filename(owner);
      const stat = fs.lstatSync(file, { throwIfNoEntry: false });
      if (!stat) return { generation: '', entries: [], operations: [], grants: {} };
      available();
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > 64 * 1024 * 1024) throw Error();
      const envelope = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (envelope.version !== 1) throw Error();
      const bytes = name => Buffer.from(envelope[name], 'base64');
      const key = unwrap(bytes('key'));
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, bytes('iv'));
      decipher.setAAD(Buffer.from(directory + '-v1:' + owner));
      decipher.setAuthTag(bytes('tag'));
      const state = JSON.parse(Buffer.concat([decipher.update(bytes('data')), decipher.final()]));
      if (!state.generation || !Array.isArray(state.entries) || !Array.isArray(state.operations)) throw Error();
      return state;
    } catch { throw Error(locked); }
  }

  async function guard(owner) {
    if (connectionScope(await identityOf(app)) !== owner) throw Error('登录账号已切换，请重新打开连接器');
  }

  async function save(owner, state, validate) {
    await guard(owner);
    commit(owner, state, validate);
  }

  function commit(owner, state, validate) {
    if (state.generation !== read(owner).generation) throw Error(changed);
    validate?.();
    write(owner, state);
  }

  async function update(owner, mutate) {
    await guard(owner);
    // Token rotation cannot be replayed. Read and modify the latest account
    // snapshot synchronously so independent rotations preserve each other.
    const state = read(owner);
    mutate(state);
    write(owner, state);
  }

  function write(owner, state) {
    let temp;
    try {
      available();
      const file = filename(owner);
      const generation = crypto.randomUUID();
      const key = crypto.randomBytes(32), iv = crypto.randomBytes(12);
      // Never replace the previous snapshot unless the keystore can
      // recover the newly protected key before any bytes reach disk.
      const wrapped = safeStorage.encryptString(key.toString('base64'));
      if (!unwrap(wrapped).equals(key)) throw Error(locked);
      const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
      cipher.setAAD(Buffer.from(directory + '-v1:' + owner));
      const bytes = Buffer.concat([cipher.update(JSON.stringify({ ...state, generation })), cipher.final()]);
      const payload = JSON.stringify({ version: 1, iv: iv.toString('base64'), data: bytes.toString('base64'),
        tag: cipher.getAuthTag().toString('base64'), key: wrapped.toString('base64') });
      if (payload.length > 64 * 1024 * 1024) throw Error();
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      assertNoLinks(root, file);
      temp = file + '.' + crypto.randomUUID() + '.next';
      fs.writeFileSync(temp, payload, { flag: 'wx', mode: 0o600, flush: true });
      fs.renameSync(temp, file);
      state.generation = generation;
    } catch {
      try { if (temp) fs.unlinkSync(temp); } catch { /* No staged ciphertext. */ }
      throw Error(locked);
    }
  }
  // Only the desktop's isolated connector stores participate in a synchronous
  // cutover. Recheck the synchronous identity and generation on every write.
  function saveNow(owner, state, validate) {
    if (connectionScope(identityOf(app)) !== owner) throw Error(changed);
    commit(owner, state, validate);
  }
  return { read, save, update, guard, ...(directory === 'personal' ? {} : { saveNow }) };
}

module.exports = { vault, definitionVault, bindingVault, browserVault, changed, locked };
