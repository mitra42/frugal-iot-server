/*
 * Deleting a project - docs/DELETE_PLAN.md R-5. Each node goes through deleteNode, then what the
 * project itself held. Its readings under data/ are kept.
 *
 * The projects row goes last, so a deletion stopped part way leaves a project that can be deleted
 * again. It stops if retained messages cannot be cleared: the logger reads the whole organization,
 * and a node it still hears is listed in /config.json - under a project that would no longer exist.
 *
 * Returns null for a project nothing knows, { refused } for one not registered here, and otherwise
 * what was done, for deleteProjectMessage.
 */
import { deleteNode } from './delete-node.js';
import { removeTopicsUnder, fileForwardersNaming, enabledConfigs } from './forwarders.js';

const run = (db, sql, args) => new Promise((res, rej) => db.run(sql, args, function (e) { e ? rej(e) : res(this.changes); }));
const get = (db, sql, args) => new Promise((res, rej) => db.get(sql, args, (e, r) => (e ? rej(e) : res(r))));
const all = (db, sql, args) => new Promise((res, rej) => db.all(sql, args, (e, r) => (e ? rej(e) : res(r))));
const callback = (fn, ...args) => new Promise((res) => fn(...args, (err, result) => res({ err, result })));

/**
 * @param deps  deleteNode's, plus { clearRetainedUnderProject, dropProject, permissionsChanged(ids) }
 *   permissionsChanged ends those users' sessions and updates their broker accounts, as revoking does
 */
export async function deleteProject(deps, { org, project }) {
  const { db, config, mqttLogger, notifier, attempts, clearRetainedUnderProject, dropProject, permissionsChanged, localOpenSearch } = deps;
  const path = `${org}/${project}`;
  const projects = config.organizations?.[org]?.projects;
  const row = await get(db, 'SELECT name FROM projects WHERE org = ? AND id = ?', [org, project]);
  if (!row) {
    return projects?.[project] ? { refused: `${path} is not registered here - it may be in config.d/organizations/${org}.yaml` } : null;
  }

  const report = { deleted: path, nodes: [] };
  const ids = new Set([
    ...(await all(db, 'SELECT nodeid FROM nodes WHERE org = ? AND project = ?', [org, project])).map((n) => n.nodeid),
    ...Object.keys(mqttLogger.reportNodes()?.[org]?.[project] || {}),
    ...Object.keys(projects?.[project]?.nodes || {}),
  ]);
  for (const nodeid of [...ids].sort()) {
    const r = await deleteNode(deps, { org, project, nodeid });
    if (!r) continue;
    report.nodes.push(r);
    if (r.retainedError) return { ...report, stopped: `${nodeid}: ${r.retainedError}` };
  }

  // What a node nobody listed left behind
  await run(db, 'DELETE FROM node_ota WHERE org = ? AND project = ?', [org, project]);
  await run(db, "DELETE FROM node_grants WHERE org = ? AND project = ? AND state = 'approved'", [org, project]);
  if (attempts) {
    attempts.forOrg(org).filter((a) => (a.project || '') === project).forEach((a) => attempts.forget(org, a.nodeid));
  }
  const retained = await callback(clearRetainedUnderProject, config, org, project);
  if (retained.err) return { ...report, stopped: retained.err.message };
  report.retainedCleared = (retained.result && retained.result.deleted) || 0;

  report.rulesDeleted = notifier ? await notifier.removeForProject(org, project) : [];

  const users = (await all(db, 'SELECT DISTINCT id FROM permissions WHERE org = ? AND project = ?', [org, project])).map((p) => p.id);
  await run(db, 'DELETE FROM permissions WHERE org = ? AND project = ?', [org, project]);
  await permissionsChanged(users);
  report.permissionsRemoved = users.length;

  report.farmsUnmapped = (await all(db, 'SELECT DISTINCT farm_id FROM api_farms WHERE org = ? AND project = ?', [org, project])).map((f) => f.farm_id);
  await run(db, 'DELETE FROM api_farms WHERE org = ? AND project = ?', [org, project]);

  report.forwarders = await removeTopicsUnder(db, org, path);
  if (report.forwarders.length) {
    try {
      await mqttLogger.setForwarders(org, await enabledConfigs(db, org, localOpenSearch && localOpenSearch()));
    } catch (err) {
      report.forwardersError = err.message;
    }
  }
  report.forwardersInFile = fileForwardersNaming(config.organizations?.[org], path);

  // After the permissions, so their holders have already left its groups
  const broker = await callback(dropProject, config, { org, project });
  report.brokerError = broker.err ? broker.err.message : null;
  mqttLogger.unwatchProject(org, project);
  await run(db, 'DELETE FROM projects WHERE org = ? AND id = ?', [org, project]);
  if (projects) { delete projects[project]; }

  report.bridges = (await all(db, 'SELECT site FROM bridges WHERE org = ? ORDER BY site', [org])).map((b) => b.site);
  return report;
}

// What the admin is told, in a few lines
export function deleteProjectMessage(r) {
  const lines = [];
  if (r.stopped) {
    lines.push(`Stopped before deleting ${r.deleted}: ${r.stopped}`, 'Try again once the broker can be reached.');
  } else {
    lines.push(`Deleted ${r.deleted}. Its readings are kept.`);
  }
  if (r.nodes.length) lines.push(`Nodes deleted: ${r.nodes.map((n) => n.deleted.split('/').pop()).join(', ')}`);
  const denied = r.nodes.filter((n) => n.stillDenied).map((n) => n.deleted.split('/').pop());
  if (denied.length) lines.push(`Still denied: ${denied.join(', ')}`);
  const accounts = [...new Set(r.nodes.map((n) => n.brokerError).filter(Boolean))];
  if (accounts.length) lines.push(`Broker accounts not removed: ${accounts.join('; ')}`);
  const kept = r.nodes.flatMap((n) => n.rulesKept);
  if (kept.length) lines.push(`Notifications in other projects that read it, kept: ${kept.map((x) => x.text).join('; ')}`);
  if (r.stopped) return lines.join('\n');
  if (r.rulesDeleted.length) lines.push(`Notifications deleted: ${r.rulesDeleted.map((x) => x.text).join('; ')}`);
  if (r.permissionsRemoved) lines.push(`Permissions removed from ${r.permissionsRemoved} people.`);
  if (r.farmsUnmapped.length) lines.push(`Farm-Platform farms no longer mapped: ${r.farmsUnmapped.join(', ')}`);
  const forwarders = [...r.nodes.flatMap((n) => n.forwarders), ...r.forwarders];
  const switchedOff = [...new Set(forwarders.filter((f) => f.disabled).map((f) => f.name))];
  const trimmed = [...new Set(forwarders.filter((f) => !f.disabled).map((f) => f.name))];
  if (trimmed.length) lines.push(`Forwarders with topics removed: ${trimmed.join(', ')}`);
  if (switchedOff.length) lines.push(`Forwarders switched off - they had no other topics: ${switchedOff.join(', ')}`);
  const inFile = [...new Set([...r.nodes.flatMap((n) => n.forwardersInFile), ...r.forwardersInFile])];
  if (inFile.length) lines.push(`Also in the configuration file's forwarders ${inFile.join(', ')} - edit it there.`);
  if (r.brokerError) lines.push(`Broker rules not removed: ${r.brokerError}`);
  if (r.bridges.length) lines.push(`If it reports through the Pi at ${r.bridges.join(', ')}, delete it there too.`);
  return lines.join('\n');
}
