/*
 * Deleting one node's address, org/project/nodeid - docs/DELETE_PLAN.md R-2.
 *
 * Its readings under data/ are kept. Rows keyed by org+nodeid alone - the OTA record, an admin's
 * grant, enrolment attempts - follow the board, which may be live in another project now, so they
 * go only when recorded against this project. A denied grant is never removed here: deleting an
 * address must not be a way out of Deny.
 *
 * Returns null when nothing here knows the node, otherwise what was done, for deleteMessage.
 */
import { removeTopicsUnder, fileForwardersNaming, enabledConfigs } from './forwarders.js';

const run = (db, sql, args) => new Promise((res, rej) => db.run(sql, args, function (e) { e ? rej(e) : res(this.changes); }));
const get = (db, sql, args) => new Promise((res, rej) => db.get(sql, args, (e, r) => (e ? rej(e) : res(r))));
const all = (db, sql, args) => new Promise((res, rej) => db.all(sql, args, (e, r) => (e ? rej(e) : res(r))));

/**
 * @param deps { db, config, mqttLogger, notifier, attempts, dropNode, clearRetainedUnder, localOpenSearch }
 *   dropNode and clearRetainedUnder are lib/dynsec-server.js and lib/retained.js's, passed in so tests can stand in
 */
export async function deleteNode(deps, { org, project, nodeid }) {
  const { db, config, mqttLogger, notifier, attempts, dropNode, clearRetainedUnder, localOpenSearch } = deps;
  const path = `${org}/${project}/${nodeid}`;
  const configNodes = config.organizations?.[org]?.projects?.[project]?.nodes;
  const heard = mqttLogger.reportNodes()?.[org]?.[project]?.[nodeid];
  const row = await get(db, 'SELECT 1 FROM nodes WHERE org = ? AND project = ? AND nodeid = ?', [org, project, nodeid]);
  if (!row && !heard && !configNodes?.[nodeid]) return null;

  const report = { deleted: path };
  report.enrolment = (await run(db, 'DELETE FROM nodes WHERE org = ? AND project = ? AND nodeid = ?', [org, project, nodeid])) > 0;
  report.ota = (await run(db, 'DELETE FROM node_ota WHERE org = ? AND project = ? AND nodeid = ?', [org, project, nodeid])) > 0;
  report.approval = (await run(db, "DELETE FROM node_grants WHERE org = ? AND project = ? AND nodeid = ? AND state = 'approved'",
    [org, project, nodeid])) > 0;
  report.stillDenied = !!(await get(db, "SELECT 1 FROM node_grants WHERE org = ? AND nodeid = ? AND state = 'denied'", [org, nodeid]));
  if (attempts && attempts.forOrg(org).some((a) => a.nodeid === nodeid && (a.project || '') === project)) {
    attempts.forget(org, nodeid);
  }

  // Best effort, as for /node_reset: frugal-iot-diagnostic reports a broker account left behind
  report.brokerError = await new Promise((res) => dropNode(config, org, project, nodeid, (err) => res(err ? err.message : null)));
  await new Promise((res) => clearRetainedUnder(config, org, path, (err, result) => {
    if (err) { report.retainedError = err.message; } else { report.retainedCleared = (result && result.deleted) || 0; }
    res();
  }));
  // After the retained messages, or the logger hears them again and remembers the node
  mqttLogger.forgetNode(org, project, nodeid);
  if (configNodes) { delete configNodes[nodeid]; }

  const rules = notifier ? await notifier.removeForNode(path) : { deleted: [], kept: [] };
  report.rulesDeleted = rules.deleted;
  report.rulesKept = rules.kept;

  report.forwarders = await removeTopicsUnder(db, org, path);
  if (report.forwarders.length) {
    try {
      await mqttLogger.setForwarders(org, await enabledConfigs(db, org, localOpenSearch && localOpenSearch()));
    } catch (err) {
      report.forwardersError = err.message;
    }
  }
  report.forwardersInFile = fileForwardersNaming(config.organizations?.[org], path);

  // The Pi's broker keeps its own retained copy, and a bridge relays it back here
  report.bridges = (await all(db, 'SELECT site FROM bridges WHERE org = ? ORDER BY site', [org])).map((b) => b.site);
  return report;
}

// What the admin is told, in a few lines
export function deleteMessage(r) {
  const lines = [`Deleted ${r.deleted}. Its readings are kept.`];
  if (r.brokerError) lines.push(`Broker account not removed: ${r.brokerError}`);
  if (r.retainedError) lines.push(`Retained messages not cleared: ${r.retainedError}`);
  if (r.stillDenied) lines.push('Still denied - clear that on the enrolment list to let it back.');
  if (r.rulesDeleted.length) lines.push(`Notifications deleted: ${r.rulesDeleted.map((x) => x.text).join('; ')}`);
  if (r.rulesKept.length) lines.push(`Notifications kept, as they read other nodes too: ${r.rulesKept.map((x) => x.text).join('; ')}`);
  for (const f of r.forwarders) {
    lines.push(f.disabled ? `Forwarder "${f.name}" switched off - it had no other topics.`
      : `Forwarder "${f.name}": ${f.removed} topic(s) removed.`);
  }
  if (r.forwardersError) lines.push(`Forwarders not reloaded: ${r.forwardersError}`);
  if (r.forwardersInFile.length) lines.push(`Also in the configuration file's forwarders ${r.forwardersInFile.join(', ')} - edit it there.`);
  if (r.bridges.length) lines.push(`If it reports through the Pi at ${r.bridges.join(', ')}, delete it there too.`);
  return lines.join('\n');
}
