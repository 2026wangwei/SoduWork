'use strict';

const { randomUUID } = require('node:crypto');
const ownership = require('./legacy-native-ownership.cjs');

function create({ app, session, store, actor, guard, backfill, repairOutputs, migrateOwner = ownership.migrate,
  migrateArtifacts = options => require('./legacy-upgrade-artifacts.cjs').migrate(options),
  inspectPackages = options => require('./history-package-migration.cjs').inspect(options),
  interval = 60000, firstDelay = 2000 }) {
  let closed = false, timer, pending;
  function run() {
    if (closed) return Promise.resolve();
    if (pending) return pending;
    pending = scan().finally(() => { pending = null; });
    return pending;
  }
  async function scan() {
    const captured = actor();
    const result = { completed: 0, deferred: 0 };
    if (!captured?.owner || !captured.identity?.hub || !captured.readScope) return result;
    const owner = JSON.stringify([new URL(captured.identity.hub).origin, captured.owner]);
    const assertScope = () => {
      if (closed) throw Error('Local history upgrade stopped');
      guard(captured);
    };
    if (await store.legacyUpgradeNeedsDiscovery()) {
      assertScope();
      let complete = false;
      try { await session.refreshUpgradeInventory(app); complete = true; }
      catch (_) { /* Available archives were indexed. Retry the missing inventories later. */ }
      assertScope(); await store.legacyUpgradeInventory(complete);
    }
    while (await store.legacyUpgradeReconcilePage()) {
      assertScope();
      await new Promise(resolve => setImmediate(resolve));
    }
    let after = '';
    while (!closed) {
      assertScope();
      const rows = await store.legacyUpgradePage(after, owner);
      if (!rows.length) break;
      for (const row of rows) {
        after = row.id;
        assertScope();
        if (session.findBySessionId?.(row.id)?.inFlight?.()) { result.deferred++; continue; }
        const worker = process.pid + '/' + randomUUID(), claim = await store.legacyUpgradeClaim(row.id, worker, owner);
        if (!claim) continue;
        let valid = true;
        const assertCurrent = () => {
          assertScope();
          if (!valid) throw Error('Local history upgrade lease changed');
        };
        const heartbeat = setInterval(() => {
          store.legacyUpgradeRenew(row.id, worker).then(ok => { if (!ok) valid = false; }, () => { valid = false; });
        }, 30000);
        heartbeat.unref?.();
        try {
          assertCurrent();
          if (!claim.done) {
            const status = await migrateOwner({ app, store, row, identity: captured.identity, assertCurrent });
            if (status.status !== 'current' && status.status !== 'migrated') { result.deferred++; continue; }
          }
          assertCurrent();
          // A restarted client can resume at the committed body. Further turns
          // update that same standard row and never enroll a completed ID again.
          const data = claim.body ? await store.deviceHistory(row.id) :
            await backfill(row.id, { verify: assertCurrent, legacyUpgrade: { worker, owner } });
          assertCurrent();
          if (!data?.coverage?.complete || data.nativeConflict || data.imported || !data.digest) {
            result.deferred++; continue;
          }
          const latest = await store.get(row.id);
          if (!latest || latest.id !== row.id || latest.deleted || latest.cached || latest.deviceTransferId) {
            result.deferred++; continue;
          }
          // Historical releases could commit the body and mark the upgrade done
          // before child-process outputs were bound. Review those bytes independently.
          const review = repairOutputs ? await repairOutputs(latest, data, assertCurrent) : { data, complete: true };
          assertCurrent();
          const assets = await migrateArtifacts({ app, session, store, data: review.data, row: latest, identity: captured.identity, assertCurrent });
          assertCurrent();
          if (!assets.complete) { result.deferred++; continue; }
          const digest = assets.digest || review.data.digest;
          const updated = digest === review.data.digest ? review.data : await store.deviceHistory(row.id);
          if (updated?.digest !== digest) { result.deferred++; continue; }
          const packages = claim.done ? null : await inspectPackages({ app, row: latest, data: updated, assertCurrent });
          assertCurrent();
          const unavailable = Math.max(assets.unavailable || 0, review.unavailable || 0);
          const recorded = await store.legacyUpgradeComplete(row.id, worker, owner, digest,
            packages?.needsSelection ?? null, unavailable, review.complete);
          if (recorded && review.complete) result.completed++;
          else result.deferred++;
        } catch (_) { assertScope(); result.deferred++; }
        finally {
          clearInterval(heartbeat);
          await store.legacyUpgradeRelease(row.id, worker);
        }
        await new Promise(resolve => setImmediate(resolve));
      }
    }
    return result;
  }
  function start(delay = firstDelay) {
    if (closed || timer) return;
    timer = setTimeout(async () => {
      timer = null;
      try { await run(); } catch (_) { /* Login changes and a busy database retry on the next pass. */ }
      finally { start(interval); }
    }, delay);
    timer.unref?.();
  }
  return { run, start, async close() { closed = true; clearTimeout(timer); await pending?.catch(() => {}); } };
}

module.exports = { create };
