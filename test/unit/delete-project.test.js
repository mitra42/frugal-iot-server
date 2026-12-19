/*
 * lib/delete-project.js - deleting a project (docs/DELETE_PLAN.md R-5). SQLite, the notifier and the
 * logger's Rules are real; the broker and the logger's MQTT side are stood in for.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { Database } from 'sqlite3';
import { readFileSync } from 'fs';
import { Rules } from 'frugal-iot-logger';
import { createNotifier } from '../../lib/notifications.js';
import { deleteProject, deleteProjectMessage } from '../../lib/delete-project.js';
import { removeProject } from '../../lib/dynsec-sync.js';
import { clearRetainedUnderProject } from '../../lib/retained.js';
import { makeAttemptLog } from '../../lib/enrol.js';

const SCHEMA = readFileSync('./frugal-iot-createdb.sql', 'utf8');
const BOSS = { id: 7, username: 'boss', permissions: [{ capability: 'READ', org: 'dev', project: '' }, { capability: 'ADMIN', org: 'dev', project: '' }] };
const below = (topic, value) => ({ op: '<', args: [{ topic }, value] });

let db, config, logger, notifier, attempts, calls, changedUsers;
const exec = (sql, args = []) => new Promise((res, rej) => db.run(sql, args, (e) => (e ? rej(e) : res())));
const rows = (sql, args = []) => new Promise((res, rej) => db.all(sql, args, (e, r) => (e ? rej(e) : res(r))));

const deps = (over = {}) => ({
  db, config, mqttLogger: logger, notifier, attempts,
  dropNode: (cfg, org, project, nodeid, cb) => { calls.push(['dropNode', nodeid]); cb(null); },
  clearRetainedUnder: (cfg, org, prefix, cb) => { calls.push(['clearRetained', prefix]); cb(null, { deleted: 1 }); },
  clearRetainedUnderProject: (cfg, org, project, cb) => { calls.push(['clearProject', `${org}/${project}`]); cb(null, { deleted: 2 }); },
  dropProject: (cfg, p, cb) => { calls.push(['dropProject', `${p.org}/${p.project}`]); cb(null); },
  permissionsChanged: async (ids) => { changedUsers.push(...ids); },
  localOpenSearch: () => undefined,
  ...over,
});

beforeEach(async () => {
  db = await new Promise((res) => { const d = new Database(':memory:'); d.exec(SCHEMA, () => res(d)); });
  await exec('INSERT OR IGNORE INTO users (id, username, name) VALUES (?, ?, ?)', [BOSS.id, BOSS.username, BOSS.username]);
  await exec("INSERT INTO projects (org, id, name) VALUES ('dev', 'umahpupa', 'Umah Pupa'), ('dev', 'lotus', 'Lotus')");
  calls = [];
  changedUsers = [];
  config = { organizations: { dev: { projects: {
    umahpupa: { name: 'Umah Pupa', nodes: { a: {} } },
    lotus: { name: 'Lotus', nodes: { c: {} } },
  } } } };
  logger = {
    reportNodes: () => ({ dev: { umahpupa: { b: {} }, lotus: { c: {} } } }),
    forgetNode: (org, project, nodeid) => calls.push(['forgetNode', nodeid]),
    unwatchProject: (org, project) => calls.push(['unwatch', `${org}/${project}`]),
    setForwarders: async () => calls.push(['setForwarders']),
  };
  notifier = createNotifier({ db, rules: new Rules({ now: () => 0 }), loggerClient: { schemaModule: () => undefined, listDevices: () => [] },
    languagesDir: '.', send: async () => {} });
  attempts = makeAttemptLog();
});

describe('deleteProject', () => {
  it('knows nothing of a project nobody has heard of', async () => {
    expect(await deleteProject(deps(), { org: 'dev', project: 'nope' })).toBeNull();
  });

  it('refuses a project that is not registered here, changing nothing', async () => {
    config.organizations.dev.projects.fromyaml = { nodes: { z: {} } };
    const r = await deleteProject(deps(), { org: 'dev', project: 'fromyaml' });
    expect(r.refused).toMatch(/not registered here/);
    expect(calls).toEqual([]);
  });

  it('deletes every node it knows of - enrolled, heard, or listed - then the project, leaving others', async () => {
    await exec("INSERT INTO nodes (org, project, nodeid, password, enrolled_at) VALUES ('dev', 'umahpupa', 'e', 'pw', 1), ('dev', 'lotus', 'c', 'pw', 1)");
    const r = await deleteProject(deps(), { org: 'dev', project: 'umahpupa' });
    expect(r.nodes.map((n) => n.deleted)).toEqual(['dev/umahpupa/a', 'dev/umahpupa/b', 'dev/umahpupa/e']);
    expect(calls.filter((c) => c[0] === 'dropNode').map((c) => c[1])).toEqual(['a', 'b', 'e']);
    // The project's own retained topics after its nodes', the broker rules after the permissions
    const order = calls.map((c) => c[0]).filter((c) => ['clearProject', 'dropProject', 'unwatch'].includes(c));
    expect(order).toEqual(['clearProject', 'dropProject', 'unwatch']);
    expect(await rows('SELECT id FROM projects')).toEqual([{ id: 'lotus' }]);
    expect(await rows('SELECT nodeid FROM nodes')).toEqual([{ nodeid: 'c' }]);
    expect(Object.keys(config.organizations.dev.projects)).toEqual(['lotus']);
    expect(deleteProjectMessage(r)).toMatch(/^Deleted dev\/umahpupa\. Its readings are kept\.\nNodes deleted: a, b, e/);
  });

  it('stops before removing the project if retained messages cannot be cleared, so it can be tried again', async () => {
    const r = await deleteProject(deps({ clearRetainedUnder: (cfg, org, prefix, cb) => cb(new Error('The broker did not answer')) }),
      { org: 'dev', project: 'umahpupa' });
    expect(r.stopped).toBe('a: The broker did not answer');
    expect(await rows("SELECT id FROM projects WHERE id = 'umahpupa'")).toHaveLength(1);
    expect(config.organizations.dev.projects.umahpupa).toBeDefined();
    expect(deleteProjectMessage(r)).toMatch(/^Stopped before deleting dev\/umahpupa/);
  });

  it('removes its notification rules, permissions and farm mappings - and tells the users\' sessions', async () => {
    await notifier.create(BOSS, { org: 'dev', project: 'umahpupa', definition: below('dev/umahpupa/x/sht/temperature', 5), label: 'Cold' });
    const other = await notifier.create(BOSS, { org: 'dev', project: 'lotus', definition: below('dev/lotus/c/sht/temperature', 5), label: 'Lotus' });
    await exec("INSERT INTO permissions (id, capability, org, project) VALUES (5, 'READ', 'dev', 'umahpupa'), (6, 'WRITE', 'dev', 'umahpupa'), (5, 'READ', 'dev', 'lotus'), (8, 'READ', 'dev', '')");
    await exec("INSERT INTO api_farms (platform_id, farm_id, org, project) VALUES (1, 'farm9', 'dev', 'umahpupa'), (1, 'farm2', 'dev', 'lotus')");
    const r = await deleteProject(deps(), { org: 'dev', project: 'umahpupa' });
    expect(r.rulesDeleted.map((x) => x.text)).toEqual(['Cold']);
    expect((await rows('SELECT id FROM notification_rules')).map((x) => x.id)).toEqual([other.id]);
    expect(changedUsers.sort()).toEqual([5, 6]);
    expect(await rows('SELECT id, project FROM permissions ORDER BY id')).toEqual([{ id: 5, project: 'lotus' }, { id: 8, project: '' }]);
    expect(r.farmsUnmapped).toEqual(['farm9']);
    expect(await rows('SELECT farm_id FROM api_farms')).toEqual([{ farm_id: 'farm2' }]);
  });

  it('takes the project\'s topics out of forwarders, including patterns within it', async () => {
    await exec(`INSERT INTO forwarders (org, type, name, enabled, config, created_at, updated_at)
      VALUES ('dev', 'opensearch', 'Search', 1, ?, 1, 1)`, [JSON.stringify({ node: 'https://x', topics: ['dev/umahpupa/+/sht/#', 'dev/lotus/+/sht/#'] })]);
    const r = await deleteProject(deps(), { org: 'dev', project: 'umahpupa' });
    expect(r.forwarders).toEqual([{ id: 1, name: 'Search', removed: 1, disabled: false }]);
    expect(JSON.parse((await rows('SELECT config FROM forwarders'))[0].config).topics).toEqual(['dev/lotus/+/sht/#']);
  });

  it('removes leftover records of nodes nobody listed, keeping a denial', async () => {
    await exec("INSERT INTO node_ota (org, project, nodeid, result, changed_at) VALUES ('dev', 'umahpupa', 'ghost', 'current', 1)");
    await exec("INSERT INTO node_grants (org, project, nodeid, state, created_at) VALUES ('dev', 'umahpupa', 'g1', 'approved', 1), ('dev', 'umahpupa', 'g2', 'denied', 1)");
    attempts.record({ org: 'dev', project: 'umahpupa', nodeid: 'asker', reason: 'x', durable: false });
    await deleteProject(deps(), { org: 'dev', project: 'umahpupa' });
    expect(await rows('SELECT * FROM node_ota')).toEqual([]);
    expect(await rows('SELECT nodeid FROM node_grants')).toEqual([{ nodeid: 'g2' }]);
    expect(attempts.forOrg('dev')).toEqual([]);
  });
});

describe('removeProject', () => {
  it('removes the announce rule, groups and roles one at a time, carrying on past ones that never existed', async () => {
    const sent = [];
    const dynsec = { raw: (commands, cb) => {
      sent.push(...commands);
      cb(commands[0].command === 'deleteGroup' ? new Error('Group not found') : null);
    } };
    await new Promise((resolve, reject) => removeProject(dynsec, { org: 'dev', project: 'umahpupa' }, (err) => (err ? reject(err) : resolve())));
    expect(sent).toEqual([
      { command: 'removeRoleACL', rolename: 'dev-discover', acltype: 'publishClientSend', topic: 'dev/umahpupa' },
      { command: 'deleteGroup', groupname: 'dev-umahpupa-read' },
      { command: 'deleteGroup', groupname: 'dev-umahpupa-write' },
      { command: 'deleteRole', rolename: 'dev-umahpupa-read' },
      { command: 'deleteRole', rolename: 'dev-umahpupa-write' },
    ]);
  });

  it('stops on a real failure', async () => {
    const dynsec = { raw: (commands, cb) => cb(new Error('Internal error')) };
    const err = await new Promise((resolve) => removeProject(dynsec, { org: 'dev', project: 'umahpupa' }, resolve));
    expect(err.message).toBe('Internal error');
  });
});

describe('clearRetainedUnderProject', () => {
  it('refuses anything that is not one project name', async () => {
    for (const project of ['', '+', '#', 'a/b']) {
      const err = await new Promise((resolve) => clearRetainedUnderProject({}, 'dev', project, resolve));
      expect(err.status).toBe(400);
    }
  });
});
