/*
 * lib/delete-node.js - deleting one node's address (docs/DELETE_PLAN.md R-2, R-4). SQLite, the
 * notifier and the logger's Rules are real; the broker and the logger's MQTT side are stood in for.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { Database } from 'sqlite3';
import { readFileSync } from 'fs';
import { Rules } from 'frugal-iot-logger';
import { createNotifier } from '../../lib/notifications.js';
import { deleteNode, deleteMessage } from '../../lib/delete-node.js';
import { makeAttemptLog } from '../../lib/enrol.js';

const SCHEMA = readFileSync('./frugal-iot-createdb.sql', 'utf8');
const OLD = { org: 'dev', project: 'umahpupa', nodeid: 'esp32-ac3d7a' };
const PATH = 'dev/umahpupa/esp32-ac3d7a';
const BOSS = { id: 7, username: 'boss', permissions: [{ capability: 'READ', org: 'dev', project: '' }, { capability: 'ADMIN', org: 'dev', project: '' }] };

let db, config, logger, notifier, attempts, calls;
const exec = (sql, args = []) => new Promise((res, rej) => db.run(sql, args, (e) => (e ? rej(e) : res())));
const rows = (sql, args = []) => new Promise((res, rej) => db.all(sql, args, (e, r) => (e ? rej(e) : res(r))));
const below = (topic, value) => ({ op: '<', args: [{ topic }, value] });

const deps = () => ({
  db, config, mqttLogger: logger, notifier, attempts,
  dropNode: (cfg, org, project, nodeid, cb) => { calls.push(['dropNode', `${org}/${project}/${nodeid}`]); cb(null); },
  clearRetainedUnder: (cfg, org, prefix, cb) => { calls.push(['clearRetained', prefix]); cb(null, { deleted: 3 }); },
  localOpenSearch: () => undefined,
});

beforeEach(async () => {
  db = await new Promise((res) => { const d = new Database(':memory:'); d.exec(SCHEMA, () => res(d)); });
  await exec('INSERT OR IGNORE INTO users (id, username, name) VALUES (?, ?, ?)', [BOSS.id, BOSS.username, BOSS.username]);
  calls = [];
  config = { organizations: { dev: { projects: {
    umahpupa: { nodes: { 'esp32-ac3d7a': { 'frugal_iot/name': 'Old' } } },
    lotus: { nodes: { 'esp32-ac3d7a': { lastseen: 'x' } } },
  } } } };
  logger = {
    reportNodes: () => ({ dev: { umahpupa: { 'esp32-ac3d7a': {} } } }),
    forgetNode: (org, project, nodeid) => calls.push(['forgetNode', `${org}/${project}/${nodeid}`]),
    setForwarders: async (org, configs) => calls.push(['setForwarders', org, configs]),
  };
  notifier = createNotifier({ db, rules: new Rules({ now: () => 0 }), loggerClient: { schemaModule: () => undefined, listDevices: () => [] },
    languagesDir: '.', send: async () => {} });
  attempts = makeAttemptLog();
});

describe('deleteNode', () => {
  it('knows nothing of a node nobody has heard of', async () => {
    expect(await deleteNode(deps(), { org: 'dev', project: 'umahpupa', nodeid: 'nobody' })).toBeNull();
    expect(calls).toEqual([]);
  });

  it('removes the enrolment, broker account, retained topics and the logger\'s memory - in that order', async () => {
    await exec('INSERT INTO nodes (org, project, nodeid, password, enrolled_at) VALUES (?, ?, ?, ?, ?)', ['dev', 'umahpupa', 'esp32-ac3d7a', 'pw', 1]);
    const r = await deleteNode(deps(), OLD);
    expect(r).toMatchObject({ deleted: PATH, enrolment: true, retainedCleared: 3, brokerError: null });
    expect(calls.map((c) => c[0])).toEqual(['dropNode', 'clearRetained', 'forgetNode']);
    expect(await rows('SELECT * FROM nodes')).toEqual([]);
    expect(config.organizations.dev.projects.umahpupa.nodes).toEqual({});
  });

  it('leaves the board\'s records alone when they belong to the project it lives in now', async () => {
    await exec("INSERT INTO node_ota (org, project, nodeid, result, changed_at) VALUES ('dev', 'lotus', 'esp32-ac3d7a', 'current', 1)");
    await exec("INSERT INTO node_grants (org, project, nodeid, state, created_at) VALUES ('dev', 'lotus', 'esp32-ac3d7a', 'approved', 1)");
    attempts.record({ org: 'dev', project: 'lotus', nodeid: 'esp32-ac3d7a', reason: 'x', durable: false });
    const r = await deleteNode(deps(), OLD);
    expect(r).toMatchObject({ ota: false, approval: false });
    expect(await rows('SELECT * FROM node_ota')).toHaveLength(1);
    expect(await rows('SELECT * FROM node_grants')).toHaveLength(1);
    expect(attempts.forOrg('dev')).toHaveLength(1);
    expect(config.organizations.dev.projects.lotus.nodes['esp32-ac3d7a']).toBeDefined();
  });

  it('removes this project\'s OTA record, approval and attempts', async () => {
    await exec("INSERT INTO node_ota (org, project, nodeid, result, changed_at) VALUES ('dev', 'umahpupa', 'esp32-ac3d7a', 'current', 1)");
    await exec("INSERT INTO node_grants (org, project, nodeid, state, created_at) VALUES ('dev', 'umahpupa', 'esp32-ac3d7a', 'approved', 1)");
    attempts.record({ org: 'dev', project: 'umahpupa', nodeid: 'esp32-ac3d7a', reason: 'x', durable: false });
    const r = await deleteNode(deps(), OLD);
    expect(r).toMatchObject({ ota: true, approval: true, stillDenied: false });
    expect(await rows('SELECT * FROM node_ota')).toEqual([]);
    expect(await rows('SELECT * FROM node_grants')).toEqual([]);
    expect(attempts.forOrg('dev')).toEqual([]);
  });

  it('never removes a denial - deleting is not a way out of Deny', async () => {
    await exec("INSERT INTO node_grants (org, project, nodeid, state, created_at) VALUES ('dev', 'umahpupa', 'esp32-ac3d7a', 'denied', 1)");
    const r = await deleteNode(deps(), OLD);
    expect(r.stillDenied).toBe(true);
    expect(await rows('SELECT state FROM node_grants')).toEqual([{ state: 'denied' }]);
    expect(deleteMessage(r)).toContain('Still denied');
  });

  it('deletes a notification that reads only this node, and keeps one that reads another too', async () => {
    const only = await notifier.create(BOSS, { org: 'dev', project: 'umahpupa', definition: below(`${PATH}/sht/temperature`, 5), label: 'Cold' });
    const both = await notifier.create(BOSS, { org: 'dev', project: 'umahpupa', label: 'Either',
      definition: { op: 'or', args: [below(`${PATH}/sht/temperature`, 5), below('dev/umahpupa/other/sht/temperature', 5)] } });
    // "_" would match any character in a LIKE
    const lookalike = await notifier.create(BOSS, { org: 'dev', project: 'umahpupa', definition: below('dev/umahpupa/esp32-ac3d7aX/sht/temperature', 5), label: 'Other' });
    const r = await deleteNode(deps(), OLD);
    expect(r.rulesDeleted.map((x) => x.id)).toEqual([only.id]);
    expect(r.rulesKept.map((x) => x.id)).toEqual([both.id]);
    expect((await rows('SELECT id FROM notification_rules ORDER BY id')).map((x) => x.id)).toEqual([both.id, lookalike.id]);
    expect(deleteMessage(r)).toContain('Notifications kept, as they read other nodes too: Either');
  });

  it('takes its topics out of stored forwarders, switching off one left with none, and tells the logger', async () => {
    const add = (name, topics, enabled = 1) => exec(`INSERT INTO forwarders (org, type, name, enabled, config, created_at, updated_at)
      VALUES ('dev', 'gsheet', ?, ?, ?, 1, 1)`, [name, enabled, JSON.stringify({ url: 'https://x', intervalSeconds: 60, topics })]);
    await add('Sheet', [`${PATH}/sht/humidity`, 'dev/umahpupa/other/sht/humidity']);
    await add('Only it', [`${PATH}/sht/humidity`]);
    await add('Pattern', ['dev/umahpupa/+/sht/#']);
    const r = await deleteNode(deps(), OLD);
    expect(r.forwarders).toEqual([
      { id: 1, name: 'Sheet', removed: 1, disabled: false },
      { id: 2, name: 'Only it', removed: 0, disabled: true },
    ]);
    const saved = await rows('SELECT name, enabled, config FROM forwarders ORDER BY id');
    expect(JSON.parse(saved[0].config).topics).toEqual(['dev/umahpupa/other/sht/humidity']);
    expect(saved[1].enabled).toBe(0);
    expect(JSON.parse(saved[1].config).topics).toEqual([`${PATH}/sht/humidity`]); // never emptied
    expect(JSON.parse(saved[2].config).topics).toEqual(['dev/umahpupa/+/sht/#']);
    const told = calls.find((c) => c[0] === 'setForwarders');
    expect(told[2].map((f) => f.topics)).toEqual([['dev/umahpupa/other/sht/humidity'], ['dev/umahpupa/+/sht/#']]);
  });

  it('reports forwarders in the YAML file, and the Pis it may come through', async () => {
    config.organizations.dev.forwarders = [{ type: 'gsheet', topics: ['x/y/z'] }, { type: 'gsheet', topics: [`${PATH}/sht/humidity`] }];
    await exec("INSERT INTO bridges (org, site, token, created_at) VALUES ('dev', 'farmpi', 't', 1)");
    const r = await deleteNode(deps(), OLD);
    expect(r.forwardersInFile).toEqual(['#2 (gsheet)']);
    expect(r.bridges).toEqual(['farmpi']);
    expect(deleteMessage(r)).toContain('If it reports through the Pi at farmpi, delete it there too.');
  });

  it('carries on when the broker cannot be reached, and says what was left', async () => {
    const d = deps();
    d.dropNode = (cfg, org, project, nodeid, cb) => cb(new Error('broker was unavailable'));
    d.clearRetainedUnder = (cfg, org, prefix, cb) => cb(new Error('The broker did not answer'));
    const r = await deleteNode(d, OLD);
    expect(deleteMessage(r)).toContain('Broker account not removed: broker was unavailable');
    expect(deleteMessage(r)).toContain('Retained messages not cleared: The broker did not answer');
    expect(config.organizations.dev.projects.umahpupa.nodes).toEqual({});
  });
});
