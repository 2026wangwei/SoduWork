'use strict';

// This table belongs to the one-time upgrade client. Normal clients use only
// replicas, device_history and the native ownership files that the upgrade writes.
function timestamp(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const number = Number(value);
  const millis = Number.isFinite(number) ? number : Date.parse(value);
  return Number.isFinite(millis) && millis > 0 ? millis : null;
}

// Called inside the transaction that writes the body. The first verified
// checkpoint binds the permanent owner; an unsuccessful claim never does.
function checkpoint(db, id, { worker, owner }, digest) {
  if (typeof digest !== 'string' || !digest.trim() || typeof owner !== 'string' || !owner)
    throw Error('Invalid history upgrade checkpoint');
  const changed = db.prepare(`UPDATE upgrade_11321_native SET owner=?,body=?
    WHERE id=? AND done=0 AND body IS NULL AND lease=? AND lease_owner=? AND expires>? AND (owner IS NULL OR owner=?)`)
    .run(owner, digest, id, worker, owner, Date.now(), owner);
  if (changed.changes !== 1) throw Error('History upgrade checkpoint is already committed or the lease changed');
}

function create(db, transaction, projectPage) {
  const readyKey = 'upgrade_1_13_21_native_inventory';
  const startKey = 'upgrade_1_13_21_native_start';
  const discoveryKey = 'upgrade_11321_late_native_discovery';
  const cursorKey = 'upgrade_11321_late_native_cursor';
  const metadata = db.prepare('SELECT value FROM metadata WHERE key=?');
  const save = db.prepare('INSERT OR REPLACE INTO metadata(key,value) VALUES(?,?)');
  db.function('upgrade_11321_timestamp', { deterministic: true }, timestamp);
  let initialized = false;
  function initialize() {
    if (initialized) return;
    transaction(() => {
      db.exec(`CREATE TABLE IF NOT EXISTS upgrade_11321_native (
        id TEXT PRIMARY KEY REFERENCES replicas(id), owner TEXT, body TEXT, done INTEGER NOT NULL DEFAULT 0,
        needs_selection INTEGER NOT NULL DEFAULT 0, unavailable INTEGER NOT NULL DEFAULT 0,
        outputs_reviewed INTEGER NOT NULL DEFAULT 0,
        lease TEXT, lease_owner TEXT, expires INTEGER NOT NULL DEFAULT 0
      )`);
      if (!db.prepare('PRAGMA table_info(upgrade_11321_native)').all().some(column => column.name === 'lease_owner'))
        db.exec('ALTER TABLE upgrade_11321_native ADD COLUMN lease_owner TEXT');
      if (!db.prepare('PRAGMA table_info(upgrade_11321_native)').all().some(column => column.name === 'outputs_reviewed'))
        db.exec('ALTER TABLE upgrade_11321_native ADD COLUMN outputs_reviewed INTEGER NOT NULL DEFAULT 0');
      db.prepare('INSERT OR IGNORE INTO metadata(key,value) VALUES(?,?)').run(startKey, String(Date.now()));
      // An abrupt desktop exit cannot release its lease. On the next launch
      // reclaim only processes the OS confirms are gone. Live or reused PIDs
      // stay fenced by the lease timeout and checkpoint comparisons.
      for (const { lease } of db.prepare('SELECT DISTINCT lease FROM upgrade_11321_native WHERE lease IS NOT NULL').all()) {
        const pid = Number(lease.split('/')[0]);
        if (!Number.isSafeInteger(pid) || pid <= 0 || pid === process.pid) continue;
        try { process.kill(pid, 0); }
        catch (error) {
          if (error.code === 'ESRCH') db.prepare('UPDATE upgrade_11321_native SET lease=NULL,lease_owner=NULL,expires=0 WHERE lease=?').run(lease);
        }
      }
    });
    initialized = true;
  }
  function sealed() { return !!metadata.get(readyKey); }
  function leaseFor(id, worker) {
    return db.prepare('SELECT body,done FROM upgrade_11321_native WHERE id=? AND lease=?').get(id, worker);
  }
  function enroll(range, args, initial = false) {
    // Only the original census may use an undated row already present at the
    // cutoff. A later index write never proves when the native chat existed.
    const created = "coalesce(upgrade_11321_timestamp(json_extract(r.data,'$.createdAt')), " +
      "upgrade_11321_timestamp(json_extract(r.data,'$.at'))" + (initial ? ',r.updated)' : ')');
    db.prepare(`INSERT OR IGNORE INTO upgrade_11321_native(id)
      SELECT r.id FROM replicas r JOIN aliases a ON a.alias=r.id AND a.replica=r.id
      WHERE r.deleted=0 AND coalesce(json_extract(r.data,'$.cached'),0)=0
      AND coalesce(json_extract(r.data,'$.cloud'),0)=0 AND coalesce(json_extract(r.data,'$.workOnly'),0)=0
      AND coalesce(json_extract(r.data,'$.accountProjection'),0)=0 AND coalesce(json_extract(r.data,'$.remoteProjection'),0)=0
      AND coalesce(json_extract(r.data,'$.accountConversation'),0)=0 AND json_extract(r.data,'$.source') IS NULL
      AND coalesce(json_extract(r.data,'$.deviceTransferId'),'')='' AND coalesce(json_extract(r.data,'$.importDigest'),'')=''
      AND coalesce(json_extract(r.data,'$.importedHistory'),0)=0 AND coalesce(json_extract(r.data,'$.adapterId'),'')<>'account-sync'
      AND coalesce(json_extract(r.data,'$.sourceClientId'),'')='' AND coalesce(json_extract(r.data,'$.sourceSessionId'),'')=''
      AND coalesce(json_extract(r.data,'$.sourceLocalId'),'')=''
      AND coalesce(json_extract(r.data,'$.location'),'') IN ('','local') AND coalesce(json_extract(r.data,'$.locationMode'),'') IN ('','local')
      AND ${created} <= (SELECT CAST(value AS INTEGER) FROM metadata WHERE key=?) ${range}`).run(startKey, ...args);
  }
  return {
    enrollRegistered(ids) {
      if (ids.length && sealed()) enroll('AND r.id IN (' + ids.map(() => '?').join(',') + ')', ids);
    },
    legacyUpgradeNeedsDiscovery() { initialize(); return !metadata.get(discoveryKey); },
    legacyUpgradeReconcilePage() {
      initialize();
      return transaction(() => {
        if (!sealed()) return false;
        const cursor = metadata.get(cursorKey)?.value;
        if (cursor === '') return false;
        const after = cursor || '';
        const page = db.prepare('SELECT id FROM replicas WHERE id>? ORDER BY id LIMIT 200').all(after);
        if (page.length) enroll('AND r.id>? AND r.id<=?', [after, page.at(-1).id]);
        save.run(cursorKey, page.length === 200 ? page.at(-1).id : '');
        return page.length === 200;
      });
    },
    legacyUpgradeSealed() { initialize(); return sealed(); },
    legacyUpgradeInventory(complete) {
      initialize();
      return transaction(() => {
        if (complete === true) save.run(discoveryKey, '1');
        if (sealed()) return;
        enroll('', [], true);
        if (complete === true) {
          save.run(readyKey, String(Date.now()));
          save.run(cursorKey, '');
        }
      });
    },
    legacyUpgradePage(after, owner) {
      initialize();
      return projectPage(db.prepare(`SELECT r.* FROM upgrade_11321_native m JOIN replicas r ON r.id=m.id
        JOIN aliases a ON a.alias=r.id AND a.replica=r.id WHERE (m.done=0 OR (m.outputs_reviewed=0 AND m.owner IS NOT NULL
          AND coalesce(json_extract(r.data,'$.adapterId'),'pi')='pi')) AND r.deleted=0 AND m.id>?
        AND (m.owner IS NULL OR m.owner=?) AND m.expires<=? ORDER BY m.id LIMIT 16`).all(after, owner, Date.now()));
    },
    legacyUpgradeClaim(id, worker, owner) {
      initialize();
      return transaction(() => {
        const changed = db.prepare(`UPDATE upgrade_11321_native SET lease=?,lease_owner=?,expires=? WHERE id=? AND (done=0 OR outputs_reviewed=0)
          AND expires<=? AND (owner IS NULL OR owner=?)`).run(worker, owner, Date.now()+120000, id, Date.now(), owner);
        return changed.changes ? leaseFor(id, worker) : null;
      });
    },
    legacyUpgradeRenew(id, worker) {
      return db.prepare('UPDATE upgrade_11321_native SET expires=? WHERE id=? AND lease=?')
        .run(Date.now()+120000, id, worker).changes === 1;
    },
    legacyUpgradeComplete(id, worker, owner, digest, needsSelection = 0, unavailable = 0, outputsReviewed = true) {
      return db.prepare(`UPDATE upgrade_11321_native SET done=1,needs_selection=coalesce(?,needs_selection),unavailable=?,outputs_reviewed=?
        WHERE id=? AND lease=? AND lease_owner=? AND owner=? AND expires>? AND (done=0 OR outputs_reviewed=0) AND length(body)>0
        AND EXISTS(SELECT 1 FROM device_history h JOIN replicas r ON r.id=h.replica
          JOIN aliases a ON a.alias=r.id AND a.replica=r.id WHERE r.id=? AND r.deleted=0 AND h.digest=?)`)
        .run(needsSelection, unavailable, outputsReviewed ? 1 : 0, id, worker, owner, owner, Date.now(), id, digest).changes === 1;
    },
    legacyUpgradeArtifactReview(id, owner) {
      // A passive chat preview must not establish the upgrade's time boundary.
      if (!initialized && !db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='upgrade_11321_native'").get()) return null;
      return db.prepare(`SELECT m.unavailable FROM upgrade_11321_native m JOIN replicas r ON r.id=m.id
        WHERE m.id=? AND m.owner=? AND m.done=1 AND r.deleted=0`).get(id, owner) || null;
    },
    legacyUpgradeUpdatePackages(id, digest, needsSelection) {
      initialize();
      if (!Number.isInteger(needsSelection) || needsSelection < 0 || needsSelection > 2) throw Error('Invalid package count');
      return db.prepare(`UPDATE upgrade_11321_native SET needs_selection=? WHERE id=? AND done=1
        AND EXISTS(SELECT 1 FROM device_history WHERE replica=? AND digest=?)`).run(needsSelection, id, id, digest).changes === 1;
    },
    legacyUpgradeRelease(id, worker) {
      db.prepare('UPDATE upgrade_11321_native SET lease=NULL,lease_owner=NULL,expires=0 WHERE id=? AND lease=?').run(id, worker);
    },
  };
}
module.exports = { create, checkpoint, methods: ['legacyUpgradeNeedsDiscovery', 'legacyUpgradeReconcilePage', 'legacyUpgradeSealed', 'legacyUpgradeInventory', 'legacyUpgradePage', 'legacyUpgradeClaim',
  'legacyUpgradeRenew', 'legacyUpgradeComplete', 'legacyUpgradeUpdatePackages', 'legacyUpgradeArtifactReview', 'legacyUpgradeRelease'] };
