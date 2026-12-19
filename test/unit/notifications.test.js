/*
 * Notifications: rules through the API, firing through the logger's Rules, delivery and who gets it.
 * The push service is stood in for; everything else - SQLite, the router, Rules - is real.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { Database } from 'sqlite3';
import request from 'supertest';
import express from 'express';
import { readFileSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Rules } from 'frugal-iot-logger';
import { createNotifier, createNotificationsRouter, ruleText } from '../../lib/notifications.js';
import { ensureSecrets, vapidPublicKey } from '../../lib/secrets.js';

const SCHEMA = readFileSync('./frugal-iot-createdb.sql', 'utf8');
const L = 'dev/lotus/tank1/tank/level';
const T = 'dev/lotus/gh/sht/temperature';
const MAGI = 'dev/magi/x/sht/temperature';
const below = (topic, value) => ({ op: '<', args: [{ topic }, value] });

const FRED = { id: 5, username: 'fred', permissions: [{ capability: 'READ', org: 'dev', project: 'lotus' }] };
const JO = { id: 6, username: 'jo', permissions: [{ capability: 'READ', org: 'dev', project: 'lotus' }] };
const BOSS = { id: 7, username: 'boss', permissions: [
  { capability: 'READ', org: 'dev', project: '' }, { capability: 'ADMIN', org: 'dev', project: 'lotus' }] };

const loggerClient = {
  schemaModule: (org, module) => ({
    tank: { name: 'Tank', fields: [{ field: 'level', name: 'Level', units: '%' }] },
    sht: { name: 'SHT', fields: [{ field: 'temperature', name: 'Temperature', units: 'Cel' }] },
    relay: { name: 'Relay', fields: [{ field: 'on', name: 'On', type: 'bool', rw: 'w' }] },
  })[module],
  listDevices: (org, project) => [{ id: 'dev/lotus/tank1', title: 'Big tank' }, { id: 'dev/lotus/gh', title: 'Greenhouse' }],
};

let db, rules, notifier, pushes, clock, user, app, failWith, langDir;
const exec = (sql, args = []) => new Promise((res, rej) => db.run(sql, args, (e) => (e ? rej(e) : res())));
const rows = (sql, args = []) => new Promise((res, rej) => db.all(sql, args, (e, r) => (e ? rej(e) : res(r))));
const settle = () => new Promise((r) => setTimeout(r, 20)); // the event handlers are async
const subscription = (n) => ({ endpoint: `https://push.example.org/${n}`, keys: { p256dh: 'p', auth: 'a' } });

function build() {
  rules = new Rules({ now: () => clock });
  notifier = createNotifier({
    db, rules, loggerClient, languagesDir: langDir, now: () => clock,
    send: async (sub, payload) => {
      if (failWith && failWith[sub.endpoint]) throw Object.assign(new Error('nope'), { statusCode: failWith[sub.endpoint] });
      pushes.push({ to: sub.endpoint, ...JSON.parse(payload) });
    },
  });
  app = express();
  app.use((req, res, next) => { req.user = user; req.isAuthenticated = () => !!req.user; next(); });
  app.use('/api/notifications', createNotificationsRouter(notifier, { loggedInOrFail: (req, res, next) => (user ? next() : res.sendStatus(401)) }));
}

async function asUser(u, n, language = 'en') {
  user = u;
  await request(app).post('/api/notifications/push').send({ subscription: subscription(n), language }).expect(201);
}

const create = (body) => request(app).post('/api/notifications').send({ org: 'dev', project: 'lotus', ...body });
const reading = (topic, value, retained = false) => rules.reading(topic, value, new Date(clock), retained);

beforeEach(async () => {
  db = await new Promise((res) => { const d = new Database(':memory:'); d.exec(SCHEMA, () => res(d)); });
  for (const u of [FRED, JO, BOSS]) {
    await exec('INSERT OR IGNORE INTO users (id, username, name) VALUES (?, ?, ?)', [u.id, u.username, u.username]);
    for (const p of u.permissions) await exec('INSERT INTO permissions (id, capability, org, project) VALUES (?, ?, ?, ?)', [u.id, p.capability, p.org, p.project]);
  }
  langDir = mkdtempSync(join(tmpdir(), 'fiot-lang-'));
  writeFileSync(join(langDir, 'fr.yaml'), "Notification added: Notification ajoutée\n'%s - cleared': '%s - terminé'\n");
  pushes = [];
  failWith = null;
  clock = 1_000_000_000;
  build();
});

describe('making a rule', () => {
  it('subscribes its author, and confirms on their browser - "true now" if it is', async () => {
    await asUser(FRED, 'fred-phone');
    reading(L, 5);
    const r = await create({ definition: below(L, 10), label: 'Tank almost empty' }).expect(201);
    expect(r.body).toMatchObject({ label: 'Tank almost empty', subscribed: true, may_edit: true, true_now: true, delivered: { sent: 1, failed: 0 } });
    expect(pushes).toEqual([expect.objectContaining({ to: 'https://push.example.org/fred-phone', title: 'Notification added', body: 'Tank almost empty - true now', readings: 'Level: 5 %' })]);
    expect(await rows('SELECT user_id FROM notification_subscribers')).toEqual([{ user_id: 5 }]);
  });

  it('says when no browser of theirs receives notifications', async () => {
    user = FRED;
    const r = await create({ definition: below(L, 10) }).expect(201);
    expect(r.body.delivered).toEqual({ sent: 0, failed: 0 });
  });

  it('confirms in the language that browser was in', async () => {
    await asUser(FRED, 'fred-phone', 'fr');
    await create({ definition: below(L, 10) }).expect(201);
    expect(pushes[0].title).toBe('Notification ajoutée');
  });

  it('with no label, the rule as text', async () => {
    await asUser(FRED, 'p');
    const r = await create({ definition: { op: 'and', args: [below(L, 10), { op: '>', args: [{ topic: T }, 30] }] } }).expect(201);
    expect(r.body.text).toBe('Level (Big tank) < 10 and Temperature (Greenhouse) > 30');
  });

  const refused = [
    ['a definition outside the grammar', { definition: { op: 'eval', args: ['x'] } }, 400],
    ['code', { definition: 'process.exit()' }, 400],
    ['a topic in another organization', { definition: below('other/lotus/n/tank/level', 1) }, 400],
    ['a project none of its topics are in', { definition: below(L, 1), project: 'magi' }, 400],
    ['a topic its author may not read', { definition: { op: 'or', args: [below(L, 1), below(MAGI, 1)] } }, 403],
    ['a long label', { definition: below(L, 1), label: 'x'.repeat(101) }, 400],
    ['a cooldown that is not whole seconds', { definition: below(L, 1), cooldown_s: 1.5 }, 400],
  ];
  for (const [what, body, status] of refused) {
    it(`refuses ${what}`, async () => {
      user = FRED;
      await create(body).expect(status);
      expect(await rows('SELECT * FROM notification_rules')).toEqual([]);
    });
  }

  it('needs a login', async () => {
    user = null;
    await create({ definition: below(L, 1) }).expect(401);
  });
});

describe('firing', () => {
  let id;
  beforeEach(async () => {
    await asUser(FRED, 'fred-phone');
    reading(L, 50);
    id = (await create({ definition: below(L, 10), label: 'Tank low' }).expect(201)).body.id;
    pushes = [];
  });

  it('a reading crossing the limit reaches the subscriber, with the readings and the card to open', async () => {
    reading(L, 5);
    await settle();
    expect(pushes).toEqual([{
      to: 'https://push.example.org/fred-phone', title: 'Tank low', body: 'Level: 5 %',
      url: '/dashboard/?organization=dev&project=lotus&card=tank1', tag: `rule-${id}`, rule: id, event: 'fired',
    }]);
    const log = await rows("SELECT event, active, readings, sent FROM notification_log WHERE event = 'fired'");
    expect(log).toEqual([{ event: 'fired', active: 1, readings: JSON.stringify({ [L]: 5 }), sent: 1 }]);
  });

  it('clearing is logged, and sent only if asked for', async () => {
    reading(L, 5); reading(L, 50);
    await settle();
    expect(pushes.map((p) => p.event)).toEqual(['fired']);
    await request(app).put(`/api/notifications/${id}`).send({ notify_cleared: true }).expect(200);
    pushes = [];
    reading(L, 5); reading(L, 50);
    await settle();
    expect(pushes.map((p) => p.title)).toEqual(['Tank low - cleared']);
  });

  it('within the cooldown it is logged as suppressed and not sent', async () => {
    reading(L, 5); reading(L, 50);
    clock += 10 * 60 * 1000;
    reading(L, 5);
    await settle();
    expect(pushes).toHaveLength(1);
    expect((await rows('SELECT event FROM notification_log ORDER BY id')).map((r) => r.event)).toEqual(['added', 'fired', 'cleared', 'suppressed']);
  });

  it('every browser of the subscriber; one the push service says has gone is forgotten', async () => {
    await asUser(FRED, 'fred-laptop');
    await asUser(FRED, 'fred-old');
    failWith = { 'https://push.example.org/fred-old': 410 };
    reading(L, 5);
    await settle();
    expect(pushes.map((p) => p.to).sort()).toEqual(['https://push.example.org/fred-laptop', 'https://push.example.org/fred-phone']);
    expect((await rows('SELECT endpoint FROM push_subscriptions')).map((r) => r.endpoint)).not.toContain('https://push.example.org/fred-old');
    expect((await rows("SELECT sent, failed FROM notification_log WHERE event = 'fired'"))[0]).toEqual({ sent: 2, failed: 1 });
  });

  it('a subscriber who has lost READ is not sent it', async () => {
    await exec('DELETE FROM permissions WHERE id = 5');
    reading(L, 5);
    await settle();
    expect(pushes).toEqual([]);
  });

  it('a disabled rule does not fire', async () => {
    await request(app).put(`/api/notifications/${id}`).send({ enabled: false }).expect(200);
    reading(L, 5);
    await settle();
    expect(pushes).toEqual([]);
  });
});

describe('a restart (N-5)', () => {
  it('a rule that fired and is still true does not fire again; one that went true while down does', async () => {
    await asUser(FRED, 'p');
    reading(L, 50); reading(T, 20);
    await create({ definition: below(L, 10) }).expect(201);
    await create({ definition: { op: '>', args: [{ topic: T }, 30] } }).expect(201);
    reading(L, 5);
    await settle();
    pushes = [];

    build(); // a new server process, same database
    await notifier.load();
    clock += 2 * 3600 * 1000;
    reading(L, 4, true); reading(T, 35, true); // the broker's replay
    await settle();
    expect(pushes).toEqual([]);
    reading(L, 4); reading(T, 35); // live readings
    await settle();
    expect(pushes.map((p) => p.body)).toEqual(['Temperature: 35 Cel']);
  });
});

describe('who may see and change a rule (N-7)', () => {
  let id;
  beforeEach(async () => {
    await asUser(FRED, 'p');
    id = (await create({ definition: below(L, 10), label: 'Fred\'s' }).expect(201)).body.id;
  });

  it('anyone with READ sees the project\'s rules; only an administrator sees who hears them (N-12)', async () => {
    user = JO;
    const [seen] = (await request(app).get('/api/notifications?org=dev&project=lotus').expect(200)).body;
    expect(seen).toMatchObject({ id, label: 'Fred\'s', subscribed: false, may_edit: false });
    expect(seen.subscribers).toBeUndefined();
    user = BOSS;
    const [r] = (await request(app).get('/api/notifications?org=dev&project=lotus').expect(200)).body;
    expect(r).toMatchObject({ id, label: 'Fred\'s', subscribed: false, may_edit: true, subscribers: [{ id: 5, name: 'fred' }] });
    user = FRED;
    const [mine] = (await request(app).get('/api/notifications?org=dev&project=lotus').expect(200)).body;
    expect(mine.subscribers).toBeUndefined();
  });

  it('listing a project needs READ on it', async () => {
    user = FRED;
    await request(app).get('/api/notifications?org=dev&project=magi').expect(403);
  });

  it('only its author or an administrator may change or delete it', async () => {
    user = JO;
    await request(app).put(`/api/notifications/${id}`).send({ label: 'mine now' }).expect(403);
    await request(app).delete(`/api/notifications/${id}`).expect(403);
    user = BOSS;
    await request(app).put(`/api/notifications/${id}`).send({ label: 'tidied' }).expect(200);
    await request(app).delete(`/api/notifications/${id}`).expect(200);
    for (const t of ['notification_rules', 'notification_rule_topics', 'notification_subscribers', 'notification_log']) {
      expect(await rows(`SELECT * FROM ${t}`)).toEqual([]);
    }
    reading(L, 1);
    await settle();
    expect(pushes.filter((p) => p.event === 'fired')).toEqual([]);
  });
});

describe('who a rule is sent to (N-12)', () => {
  let id;
  const list = async () => (await request(app).get('/api/notifications?org=dev&project=lotus').expect(200)).body;
  beforeEach(async () => {
    await asUser(FRED, 'p');
    id = (await create({ definition: below(L, 10), label: 'Fred\'s' }).expect(201)).body.id;
    pushes = [];
  });

  it('anyone who may read it adds and removes themselves, and then hears it', async () => {
    await asUser(JO, 'jo-phone');
    expect((await request(app).post(`/api/notifications/${id}/subscribers`).send({}).expect(200)).body).toMatchObject({ subscribed: true });
    expect(pushes).toEqual([]); // no confirmation: it is not their rule
    reading(L, 5);
    await settle();
    expect(pushes.map((p) => p.to).sort()).toEqual(['https://push.example.org/jo-phone', 'https://push.example.org/p']);
    expect((await request(app).delete(`/api/notifications/${id}/subscribers/me`).expect(200)).body).toMatchObject({ subscribed: false });
    expect((await list())[0].subscribed).toBe(false);
  });

  it('only an administrator adds or removes anyone else', async () => {
    user = JO;
    await request(app).post(`/api/notifications/${id}/subscribers`).send({ user_id: 5 }).expect(403);
    await request(app).delete(`/api/notifications/${id}/subscribers/5`).expect(403);
    await request(app).get(`/api/notifications/${id}/people`).expect(403);
    user = BOSS;
    expect((await request(app).get(`/api/notifications/${id}/people`).expect(200)).body).toEqual([{ id: 7, name: 'boss' }, { id: 6, name: 'jo' }]);
    const r = (await request(app).post(`/api/notifications/${id}/subscribers`).send({ user_id: 6 }).expect(200)).body;
    expect(r.subscribers.map((x) => x.id).sort()).toEqual([5, 6]);
    await request(app).delete(`/api/notifications/${id}/subscribers/5`).expect(200);
    expect((await list())[0].subscribers).toEqual([{ id: 6, name: 'jo' }]);
  });

  it('nobody is added to a rule reading what they may not read', async () => {
    user = BOSS;
    const both = (await create({ definition: { op: 'or', args: [below(L, 10), below(MAGI, 3)] } }).expect(201)).body.id;
    expect((await request(app).get(`/api/notifications/${both}/people`).expect(200)).body).toEqual([]);
    await request(app).post(`/api/notifications/${both}/subscribers`).send({ user_id: 5 }).expect(403);
    user = FRED;
    expect((await list()).map((r) => r.id)).toEqual([id]); // its text would say what magi has
    await request(app).post(`/api/notifications/${both}/subscribers`).send({}).expect(403);
  });

  it('a rule that is not there is a 404', async () => {
    user = FRED;
    await request(app).post('/api/notifications/999/subscribers').send({}).expect(404);
  });
});

describe('icons (N-15)', () => {
  it('one from the list starts the notification\'s title; anything else is refused', async () => {
    await asUser(FRED, 'p');
    await create({ definition: below(L, 10), icon: '<b>' }).expect(400);
    const r = (await create({ definition: below(L, 10), label: 'Low', icon: '🚰' }).expect(201)).body;
    expect(r).toMatchObject({ icon: '🚰', text: 'Low' });
    pushes = [];
    reading(L, 5);
    await settle();
    expect(pushes[0].title).toBe('🚰 Low');
    await request(app).put(`/api/notifications/${r.id}`).send({ icon: '' }).expect(200);
    expect((await request(app).get('/api/notifications?org=dev&project=lotus')).body[0].icon).toBe('');
  });
});

describe('browsers', () => {
  it('turned on, listed without their keys, tested, turned off', async () => {
    await asUser(FRED, 'p');
    const list = (await request(app).get('/api/notifications/push').expect(200)).body;
    expect(list).toHaveLength(1);
    expect(JSON.stringify(list)).not.toContain('https://push.example.org');
    expect((await request(app).post('/api/notifications/push/test').expect(200)).body).toEqual({ sent: 1, failed: 0 });
    expect(pushes[0].title).toBe('Test notification');
    await request(app).post('/api/notifications/push/remove').send({ endpoint: 'https://push.example.org/p' }).expect(200);
    expect((await request(app).get('/api/notifications/push').expect(200)).body).toEqual([]);
  });

  it('removed by id from the list - only one of your own', async () => {
    await asUser(FRED, 'p');
    const [mine] = (await request(app).get('/api/notifications/push').expect(200)).body;
    await asUser(JO, 'q');
    expect((await request(app).post('/api/notifications/push/remove').send({ id: mine.id }).expect(200)).body).toEqual({ removed: false });
    await asUser(FRED, 'p');
    expect((await request(app).post('/api/notifications/push/remove').send({ id: mine.id }).expect(200)).body).toEqual({ removed: true });
  });

  it('a browser signed into by someone else moves to them', async () => {
    await asUser(FRED, 'shared');
    await asUser(JO, 'shared');
    expect(await rows('SELECT user_id FROM push_subscriptions')).toEqual([{ user_id: 6 }]);
  });

  it('refuses something that is not a push subscription', async () => {
    user = FRED;
    await request(app).post('/api/notifications/push').send({ subscription: { endpoint: 'http://insecure/' } }).expect(400);
  });
});

describe('the VAPID key', () => {
  it('is generated once as a P-256 key, and its public half is what a browser subscribes with', () => {
    const dir = mkdtempSync(join(tmpdir(), 'fiot-secrets-'));
    const { secrets } = ensureSecrets({}, dir, ['vapid_private_key']);
    const pub = vapidPublicKey(secrets.vapid_private_key);
    expect(Buffer.from(pub, 'base64url')).toHaveLength(65); // uncompressed point
    expect(readFileSync(join(dir, 'secrets.yaml'), 'utf8')).toContain('vapid_private_key');
  });
});

describe('ruleText', () => {
  it('reads in the order it is written, bracketing where it must', () => {
    const name = (t) => t.split('/').pop();
    expect(ruleText({ op: '>', args: [{ topic: T }, { op: '+', args: [{ topic: MAGI }, 3] }] }, name)).toBe('temperature > (temperature + 3)');
    expect(ruleText({ op: 'or', args: [{ op: 'and', args: [below(L, 1), below(T, 2)] }, { op: 'stale', topic: L, seconds: 3600 }] }, name))
      .toBe('(level < 1 and temperature < 2) or no reading from level for 60 min');
  });
  it('says an on/off reading is on or off, by its module\'s name when it is a relay\'s "on"', async () => {
    const R = 'dev/lotus/sonoff/relay/on';
    user = FRED;
    const r = await create({ definition: below(R, 0.5) }).expect(201);
    expect(r.body.text).toBe('Relay is off');
    const both = await create({ definition: { op: 'and', args: [{ op: '>', args: [{ topic: R }, 0.5] }, below(L, 10)] } }).expect(201);
    expect(both.body.text).toBe('Relay (sonoff) is on and Level (Big tank) < 10');
  });
});
