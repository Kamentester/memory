import { randomUUID } from 'node:crypto';
import { chmodSync, closeSync, linkSync, lstatSync, mkdirSync, mkdtempSync, openSync, realpathSync, rmSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, normalize } from 'node:path';
import { backup, DatabaseSync } from 'node:sqlite';
import { fail, invalid, transaction } from './contract.mjs';
import { graph, graphDDL, audienceMigration, nodeStatusMigration } from './graph.mjs';
import { work, workDDL } from './work.mjs';
import { collaborationDDL } from './collaboration.mjs';
import { adoptionDDL, occurrenceDDL } from './playbook.mjs';
import { sessionProfileDDL } from './session-profile.mjs';
import { operatorReview, reviewDDL } from './review.mjs';
import { blocksDDL } from './blocks.mjs';
import { artifactMigration } from './task-evidence.mjs';
import { knowledgeMaintenance, maintenanceDDL } from './knowledge-maintenance.mjs';
import { portableExchange } from './portable-exchange.mjs';
import { decisionHandoff } from './decision.mjs';

function privateStat(path, checkKind) {
  const stat = lstatSync(path);
  if (!checkKind(stat) || (stat.mode & 0o077) || (process.getuid && stat.uid !== process.getuid())) {
    fail('unsafe_store', 'Use a private local directory and database owned by this account. Symlinks are refused.');
  }
}
function privateDirectory(path) {
  if (typeof path !== 'string' || !isAbsolute(path) || normalize(path) !== path || basename(path) === '' || dirname(path) === path) {
    invalid('Supply a normalized absolute database path.');
  }
  return dirname(path);
}
function databasePath(path, init) {
  const directory = privateDirectory(path);
  if (init) mkdirSync(directory, { recursive: true, mode: 0o700 });
  privateStat(directory, stat => stat.isDirectory());
  const file = join(realpathSync(directory), basename(path));
  if (init) {
    try { closeSync(openSync(file, 'wx', 0o600)); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  privateStat(file, stat => stat.isFile() && stat.nlink === 1);
  return file;
}
const appId = 0x4d454d31;
const version = 10;

async function backupStore(db, destination, storeId) {
  const directory = privateDirectory(destination);
  privateStat(directory, stat => stat.isDirectory());
  const target = join(realpathSync(directory), basename(destination));
  const scratch = mkdtempSync(join(dirname(target), '.memory-backup-'));
  try {
    const staged = join(scratch, 'snapshot.sqlite');
    await backup(db, staged);
    chmodSync(staged, 0o600);
    const check = new DatabaseSync(staged, { readOnly: true });
    try {
      check.exec('PRAGMA trusted_schema=OFF;');
      const integrity = check.prepare('PRAGMA integrity_check').all();
      if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok' ||
          check.prepare('SELECT store_id FROM memory_meta WHERE id=1').get()?.store_id !== storeId) {
        fail('backup_invalid', 'The backup did not pass validation. No backup was saved.');
      }
    } finally { check.close(); }
    try { linkSync(staged, target); }
    catch (error) {
      if (error.code === 'EEXIST') fail('backup_exists', 'Choose a new backup path. Memory does not overwrite files.');
      throw error;
    }
    return { store_id: storeId, schema_version: version, backed_up: true };
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
export function connect(path, { init, scope, workingWrite, apply, operator, shared = false }) {
  let db;
  try {
    const file = databasePath(path, init);
    db = new DatabaseSync(file, { readOnly: !(init || workingWrite || apply || operator) });
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=2500;');
    let initialized = false;
    const application = () => db.prepare('PRAGMA application_id').get().application_id;
    function evidenceSchema() {
      if (!db.prepare("SELECT name FROM pragma_table_info('nodes') WHERE name='audience'").get()) db.exec(audienceMigration);
      if (!db.prepare("SELECT name FROM pragma_table_info('check_receipts') WHERE name='artifacts'").get()) db.exec(artifactMigration);
      db.exec(maintenanceDDL);
    }
    function addNodeStatus() {
      if (!db.prepare("SELECT name FROM pragma_table_info('nodes') WHERE name='status'").get()) db.exec(nodeStatusMigration);
    }
    if (init) transaction(db, () => {
      if (application() === appId) {
        const previous = db.prepare('PRAGMA user_version').get().user_version;
        if ([2, 3, 4, 5, 6, 7, 8, 9].includes(previous)) {
          db.exec(`${previous === 2 ? collaborationDDL : ''} ${previous <= 3 ? adoptionDDL : ''} ${previous <= 4 ? sessionProfileDDL : ''} ${previous <= 5 ? reviewDDL : ''} ${previous <= 6 ? occurrenceDDL : ''} ${previous <= 7 ? blocksDDL : ''} PRAGMA user_version=${version};`);
          if (previous <= 8) evidenceSchema();
          addNodeStatus();
        }
        return;
      }
      if (application() !== 0 || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
        fail('wrong_store', 'This file contains another application’s data.');
      }
      db.exec(`CREATE TABLE memory_meta (id INTEGER PRIMARY KEY CHECK (id=1), store_id TEXT NOT NULL) STRICT;
        ${graphDDL} ${workDDL} ${collaborationDDL} ${adoptionDDL} ${sessionProfileDDL} ${reviewDDL} ${occurrenceDDL} ${blocksDDL}
        PRAGMA application_id=${appId}; PRAGMA user_version=${version};`);
      evidenceSchema();
      addNodeStatus();
      db.prepare('INSERT INTO memory_meta VALUES (1,?)').run(randomUUID());
      initialized = true;
    });
    if (application() !== appId || db.prepare('PRAGMA user_version').get().user_version !== version) {
      fail('wrong_store', 'Use a supported Memory database. Run init to upgrade an older Memory collection.');
    }
    const store_id = db.prepare('SELECT store_id FROM memory_meta WHERE id=1').get()?.store_id;
    if (!store_id) fail('wrong_store', 'The Memory database has no collection identity.');
    const store = { state: { store_id, initialized, schema_version: version, scope, working_write: workingWrite,
        ...(shared ? { audience: 'shared' } : {}) },
      close: () => db.close(), graph: graph(db, store_id, apply, shared), work: work(db, scope, workingWrite, operator, store_id) };
    store.backup = destination => backupStore(db, destination, store_id);
    store.readSnapshot = run => transaction(db, run, false);
    store.decision = decisionHandoff(db, store.graph, store.state);
    store.maintenance = knowledgeMaintenance(db, store.graph, { operator: operator && apply, shared });
    store.exchange = portableExchange({ graph: store.graph, work: store.work, scope, storeId: store_id, operator: operator && apply });
    return { ...store, review: operatorReview(db, store, operator && apply) };
  } catch (error) {
    db?.close();
    if (error.code === 'ENOENT') fail('store_unavailable', 'Initialize the selected database with the CLI.');
    throw error;
  }
}
