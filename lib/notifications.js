/*
 * Notifications - docs/NOTIFICATIONS_PLAN.md, whose N-n numbers the comments cite.
 *
 * frugal-iot-logger's Rules decides when a rule fires (it sees every reading); this file owns
 * everything with a person in it: the rules in SQLite, who may make, see and hear them, the browsers
 * that receive them, the log, and delivery by Web Push.
 */

import express, { Router } from 'express';
import webpush from 'web-push';
import yaml from 'js-yaml';
import { readFileSync } from 'fs';
import { join } from 'path';
import { validateRule } from 'frugal-iot-logger';
import { hasPermissions } from './config-for-user.js';
import { jsonOnly } from './admin-guards.js';

const MAX_RULES_PER_USER = 100;
const MAX_LABEL = 100;
const MAX_COOLDOWN_S = 7 * 24 * 3600;
const LOG_DAYS = 90;
const PUSH_TTL_S = 24 * 3600; // an alarm a day late is worse than none
const DAY_MS = 24 * 3600 * 1000;
// A rule's icon is one of these or none (N-15); the client offers the same list
export const ICONS = ['🌡️', '💧', '🌱', '🔥', '❄️', '☀️', '🔋', '📶', '🚰', '⚠️', '🔔'];

const promised = (db) => ({
  all: (sql, args = []) => new Promise((res, rej) => db.all(sql, args, (e, r) => (e ? rej(e) : res(r)))),
  get: (sql, args = []) => new Promise((res, rej) => db.get(sql, args, (e, r) => (e ? rej(e) : res(r)))),
  run: (sql, args = []) => new Promise((res, rej) => db.run(sql, args, function (e) { if (e) rej(e); else res(this); })),
});

const parts = (topic) => { const [org, project, node, module, field] = topic.split('/'); return { org, project, node, module, field }; };

// A user as hasPermissions wants one, read from the table rather than a session - delivery has none,
// and a permission taken away must stop delivery without waiting for a login (N-7)
async function userWithPermissions(q, id) {
  const permissions = await q.all('SELECT capability, org, project FROM permissions WHERE id = ? OR id = 0', [id]);
  return { id, permissions };
}

const mayReadAll = (user, topics) => topics.every((t) => { const p = parts(t); return hasPermissions(user, p.org, 'READ', p.project); });
const mayEdit = (user, rule) => Number(rule.owner_id) === Number(user.id) || hasPermissions(user, rule.org, 'ADMIN', rule.project);

// The client's per-language files (frugal-iot-client/languages/<code>.yaml), where a key is its own
// English text - so a language with no file, or no entry, falls back to the key itself
function languageTexts(dir) {
  const cache = new Map();
  const table = (lang) => {
    if (!lang || lang === 'en' || !/^[a-z]{2,3}(-[a-z0-9]+)?$/i.test(lang)) return {};
    if (!cache.has(lang)) {
      try { cache.set(lang, yaml.load(readFileSync(join(dir, `${lang}.yaml`), 'utf8')) || {}); }
      catch { cache.set(lang, {}); }
    }
    return cache.get(lang);
  };
  const get = (lang, key) => table(lang)[key] || key;
  return { get, with: (lang, key, value) => get(lang, key).replace('%s', value) };
}

const round = (v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v);
const minutes = (s) => (s % 60 ? `${s} s` : `${s / 60} min`);
const OP_WORDS = { and: ' and ', or: ' or ' };
// An on/off reading is 1 or 0; the client asks for on as > this and off as < it
const ON_OFF = 0.5;

/*
 * Names for a rule's topics: the schema's field name, with the device's name too when the rule reads
 * more than one device - "Temperature > 20" on its own card, "Level (Tank) < 10" beside another.
 * `name.onOff(topic)` is the name an on/off reading goes by - a relay's "on" is the relay - or null.
 */
function namer(loggerClient, topics) {
  const nodes = new Set(topics.map((t) => t.split('/').slice(0, 3).join('/')));
  const lookup = (topic) => {
    const p = parts(topic);
    const mod = loggerClient && loggerClient.schemaModule ? loggerClient.schemaModule(p.org, p.module) : undefined;
    return { p, mod, f: mod && (mod.fields || []).find((x) => x.field === p.field) };
  };
  const withDevice = (text, p) => {
    if (nodes.size < 2) return text;
    const dev = loggerClient && loggerClient.listDevices
      ? loggerClient.listDevices(p.org, p.project).find((d) => d.id === `${p.org}/${p.project}/${p.node}`) : undefined;
    return `${text} (${(dev && dev.title) || p.node})`;
  };
  const name = (topic) => {
    const { p, f } = lookup(topic);
    return withDevice((f && f.name) || `${p.module}/${p.field}`, p);
  };
  name.onOff = (topic) => {
    const { p, mod, f } = lookup(topic);
    if (!f || (f.type !== 'bool')) return null;
    return withDevice(((p.field === 'on') && mod.name) || f.name || p.field, p);
  };
  return name;
}

function unitsOf(loggerClient, topic) {
  const p = parts(topic);
  const mod = loggerClient && loggerClient.schemaModule ? loggerClient.schemaModule(p.org, p.module) : undefined;
  const f = mod && (mod.fields || []).find((x) => x.field === p.field);
  return (f && f.units) || '';
}

// The rule as text, for a notification with no label of its own. The client makes its own from
// usableName for the card; this is what a phone shows. English joining words for now.
export function ruleText(node, name) {
  if (typeof node === 'number') return String(node);
  if (node.op === undefined) return name(node.topic);
  const args = (node.args || []).map((a) => {
    const t = ruleText(a, name);
    return (a && typeof a === 'object' && (a.op === 'and' || a.op === 'or' || (a.op && '+-*/'.includes(a.op)))) ? `(${t})` : t;
  });
  if (OP_WORDS[node.op]) return args.join(OP_WORDS[node.op]);
  if (node.op === 'not') return `not ${args[0]}`;
  if (node.op === 'for') return `${args[0]} for ${minutes(node.seconds)}`;
  if (node.op === 'stale') return `no reading from ${name(node.topic)} for ${minutes(node.seconds)}`;
  const onOff = name.onOff && node.args && node.args[0] && (typeof node.args[0].topic === 'string') && (node.args[1] === ON_OFF) && name.onOff(node.args[0].topic);
  if (onOff && (node.op === '>')) return `${onOff} is on`;
  if (onOff && (node.op === '<')) return `${onOff} is off`;
  return `${args[0]} ${node.op} ${args[1]}`;
}

/*
 * The part of the server that is not HTTP: loads rules into the logger's Rules, logs what they do,
 * and delivers. `send` is web-push's sendNotification, replaceable in tests.
 */
export function createNotifier({ db, rules, loggerClient, vapid, languagesDir, send, now = Date.now }) {
  const q = promised(db);
  const texts = languageTexts(languagesDir || '.');
  const byId = new Map(); // rule id -> row, with topics and the parsed definition
  if (!send) {
    if (vapid) webpush.setVapidDetails(vapid.subject, vapid.publicKey, vapid.privateKey);
    send = (sub, payload, opts) => webpush.sendNotification(sub, payload, opts);
  }

  const withTopics = async (row) => {
    const topics = (await q.all('SELECT topic_path FROM notification_rule_topics WHERE rule_id = ?', [row.id])).map((r) => r.topic_path);
    return { ...row, topics, definition: typeof row.definition === 'string' ? JSON.parse(row.definition) : row.definition };
  };

  async function state(id) {
    const last = await q.get('SELECT active FROM notification_log WHERE rule_id = ? ORDER BY at DESC, id DESC LIMIT 1', [id]);
    const fired = await q.get("SELECT MAX(at) AS at FROM notification_log WHERE rule_id = ? AND event = 'fired'", [id]);
    return { active: !!(last && last.active), lastFiredAt: (fired && fired.at) ?? undefined };
  }

  // Into the logger's Rules. With no state it is new or edited: it takes its state from the readings
  // already there and fires nothing (N-5). Returns whether it is true now.
  function engage(rule, st) {
    byId.set(rule.id, rule);
    if (!rule.enabled) { rules.remove(rule.id); return undefined; }
    return rules.add({ id: rule.id, definition: rule.definition, cooldownSeconds: rule.cooldown_s, ...(st || {}) });
  }

  async function load() {
    for (const row of await q.all('SELECT * FROM notification_rules')) {
      try { engage(await withTopics(row), await state(row.id)); }
      catch (err) { console.error(`Notification rule ${row.id} not loaded:`, err.message); }
    }
  }

  // Written in the order the events happened, whatever delivery takes: the latest row is a rule's
  // state after a restart
  let logged = Promise.resolve();
  function log(ruleId, event, active, readings, at) {
    const row = logged.then(() => q.run('INSERT INTO notification_log (rule_id, event, active, readings, at) VALUES (?, ?, ?, ?, ?)',
      [ruleId, event, active ? 1 : 0, JSON.stringify(readings || {}), at]));
    logged = row.catch(() => {});
    return row.then((r) => r.lastID);
  }

  function urlFor(rule) {
    const p = parts(rule.topics[0] || `${rule.org}/${rule.project}/`);
    // card, not node: the dashboard's node parameter shows that one device instead of its project
    return `/dashboard/?organization=${encodeURIComponent(p.org)}&project=${encodeURIComponent(p.project)}&card=${encodeURIComponent(p.node || '')}`;
  }

  // `title` names the rule on a card, which shows the icon on its own; `shown` is a notification's
  function describe(rule) {
    const name = namer(loggerClient, rule.topics);
    const title = rule.label || ruleText(rule.definition, name);
    return { name, title, shown: rule.icon ? `${rule.icon} ${title}` : title };
  }

  function readingsText(rule, readings, name) {
    return rule.topics
      .filter((t) => readings && readings[t] !== undefined && readings[t] !== null)
      .map((t) => `${name(t)}: ${round(readings[t])}${unitsOf(loggerClient, t) ? ` ${unitsOf(loggerClient, t)}` : ''}`)
      .join(', ');
  }

  // To every browser of one user. A browser the push service says has gone is forgotten.
  async function toUser(userId, payloadFor) {
    const counts = { sent: 0, failed: 0 };
    for (const sub of await q.all('SELECT * FROM push_subscriptions WHERE user_id = ?', [userId])) {
      try {
        await send({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
          JSON.stringify(payloadFor(sub.language)), { TTL: PUSH_TTL_S, urgency: 'high' });
        counts.sent++;
        await q.run('UPDATE push_subscriptions SET last_ok = ?, last_error = NULL WHERE id = ?', [now(), sub.id]);
      } catch (err) {
        counts.failed++;
        if (err.statusCode === 404 || err.statusCode === 410) {
          await q.run('DELETE FROM push_subscriptions WHERE id = ?', [sub.id]);
        } else {
          await q.run('UPDATE push_subscriptions SET last_error = ? WHERE id = ?', [String(err.statusCode || err.message).slice(0, 200), sub.id]);
        }
      }
    }
    return counts;
  }

  // To every subscriber who may still read every topic the rule reads (N-7)
  async function toSubscribers(rule, payloadFor) {
    const counts = { sent: 0, failed: 0 };
    const subs = await q.all("SELECT user_id FROM notification_subscribers WHERE rule_id = ? AND channel = 'webpush'", [rule.id]);
    for (const { user_id } of subs) {
      if (!mayReadAll(await userWithPermissions(q, user_id), rule.topics)) continue;
      const c = await toUser(user_id, payloadFor);
      counts.sent += c.sent; counts.failed += c.failed;
    }
    return counts;
  }

  async function onEvent(event, { id, at, values }) {
    const rule = byId.get(id);
    if (!rule) return;
    try {
      const logId = await log(id, event, event !== 'cleared', values, at);
      if (event === 'fired' || (event === 'cleared' && rule.notify_cleared)) {
        const { name, shown } = describe(rule);
        const body = readingsText(rule, values, name);
        const counts = await toSubscribers(rule, (lang) => ({
          title: event === 'fired' ? shown : texts.with(lang, '%s - cleared', shown),
          body, url: urlFor(rule), tag: `rule-${rule.id}`, rule: rule.id, event,
        }));
        await q.run('UPDATE notification_log SET sent = ?, failed = ? WHERE id = ?', [counts.sent, counts.failed, logId]);
      }
    } catch (err) {
      console.error(`Notification rule ${id} ${event}:`, err.message);
    }
  }
  for (const event of ['fired', 'cleared', 'suppressed']) rules.on(event, (e) => onEvent(event, e));

  // Saving a rule tells its author, which also proves notifications reach them at all (N-5)
  async function confirm(rule, userId, trueNow, heading) {
    const { name, shown } = describe(rule);
    const values = rules.readings(rule.id);
    return toUser(userId, (lang) => ({
      title: texts.get(lang, heading),
      body: trueNow ? texts.with(lang, '%s - true now', shown) : shown,
      url: urlFor(rule), tag: `rule-${rule.id}`, rule: rule.id, event: 'added',
      ...(trueNow ? { readings: readingsText(rule, values, name) } : {}),
    }));
  }

  async function prune() {
    // Keeping each rule's latest row, which is its state across a restart
    await q.run(`DELETE FROM notification_log WHERE at < ? AND id NOT IN
      (SELECT MAX(id) FROM notification_log GROUP BY rule_id)`, [now() - LOG_DAYS * DAY_MS]);
  }

  let pruneTimer = null;
  async function start() {
    await load();
    await prune();
    pruneTimer = setInterval(() => prune().catch((err) => console.error('Pruning notification_log:', err.message)), DAY_MS);
    pruneTimer.unref?.();
  }
  function stop() { if (pruneTimer) clearInterval(pruneTimer); pruneTimer = null; }

  // ---- what the routes call

  // Checks a rule from a request, returning what to store, or throwing { status, message }
  function check(user, body, existing) {
    const fail = (status, message) => { throw Object.assign(new Error(message), { status }); };
    const definition = body.definition !== undefined ? body.definition : existing && existing.definition;
    let topics;
    try { ({ topics } = validateRule(definition)); }
    catch (err) { fail(400, `definition: ${err.message}`); }
    const org = existing ? existing.org : String(body.org || '');
    const project = existing ? existing.project : String(body.project || '');
    if (topics.some((t) => parts(t).org !== org)) fail(400, 'Every topic must be in the rule\'s organization');
    if (!topics.some((t) => parts(t).project === project)) fail(400, 'The rule\'s project must be one its topics are in');
    if (!mayReadAll(user, topics)) fail(403, 'You may not read every topic this rule reads');
    const label = body.label !== undefined ? String(body.label).trim() : (existing ? existing.label : '');
    if (label.length > MAX_LABEL) fail(400, `label is at most ${MAX_LABEL} characters`);
    const cooldown = body.cooldown_s !== undefined ? body.cooldown_s : (existing ? existing.cooldown_s : 3600);
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > MAX_COOLDOWN_S) fail(400, `cooldown_s is a whole number of seconds up to ${MAX_COOLDOWN_S}`);
    const icon = body.icon !== undefined ? String(body.icon || '') : ((existing && existing.icon) || '');
    if (icon && !ICONS.includes(icon)) fail(400, 'icon must be one of the list, or none');
    const flag = (k, def) => (body[k] !== undefined ? (body[k] ? 1 : 0) : (existing ? existing[k] : def));
    return { org, project, definition, topics, label, icon, cooldown_s: cooldown, notify_cleared: flag('notify_cleared', 0), enabled: flag('enabled', 1) };
  }

  async function saveTopics(id, topics) {
    await q.run('DELETE FROM notification_rule_topics WHERE rule_id = ?', [id]);
    for (const t of topics) await q.run('INSERT INTO notification_rule_topics (rule_id, topic_path) VALUES (?, ?)', [id, t]);
  }

  async function create(user, body) {
    const r = check(user, body);
    const owned = await q.get('SELECT COUNT(*) AS n FROM notification_rules WHERE owner_id = ?', [user.id]);
    if (owned.n >= MAX_RULES_PER_USER) throw Object.assign(new Error(`At most ${MAX_RULES_PER_USER} rules each`), { status: 400 });
    const at = now();
    const { lastID: id } = await q.run(`INSERT INTO notification_rules
      (org, project, owner_id, definition, label, icon, enabled, cooldown_s, notify_cleared, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [r.org, r.project, user.id, JSON.stringify(r.definition), r.label, r.icon, r.enabled, r.cooldown_s, r.notify_cleared, at, at]);
    await saveTopics(id, r.topics);
    // A rule made on a card is a project rule its author is subscribed to (N-7)
    await q.run("INSERT INTO notification_subscribers (rule_id, user_id, channel) VALUES (?, ?, 'webpush')", [id, user.id]);
    return saved(id, user, 'Notification added');
  }

  async function update(user, id, body) {
    const existing = await get(id);
    if (!existing) return undefined;
    if (!mayEdit(user, existing)) throw Object.assign(new Error('Only its author or an administrator may change this rule'), { status: 403 });
    const r = check(user, body, existing);
    await q.run(`UPDATE notification_rules SET definition = ?, label = ?, icon = ?, enabled = ?, cooldown_s = ?,
      notify_cleared = ?, updated_at = ? WHERE id = ?`,
      [JSON.stringify(r.definition), r.label, r.icon, r.enabled, r.cooldown_s, r.notify_cleared, now(), id]);
    await saveTopics(id, r.topics);
    return saved(id, user, 'Notification changed');
  }

  async function saved(id, user, heading) {
    const rule = await get(id);
    // Its state starts afresh from the readings, but an edit does not reset the cooldown (N-4)
    const trueNow = engage(rule, { lastFiredAt: (await state(id)).lastFiredAt });
    await log(id, 'added', trueNow === true, rules.readings(id), now());
    const delivered = rule.enabled ? await confirm(rule, user.id, trueNow === true, heading) : { sent: 0, failed: 0 };
    return { ...(await present(rule, user)), true_now: trueNow ?? null, delivered };
  }

  async function remove(user, id) {
    const existing = await get(id);
    if (!existing) return false;
    if (!mayEdit(user, existing)) throw Object.assign(new Error('Only its author or an administrator may delete this rule'), { status: 403 });
    await drop(id);
    return true;
  }

  async function drop(id) {
    rules.remove(id);
    byId.delete(id);
    for (const table of ['notification_rule_topics', 'notification_subscribers', 'notification_log']) {
      await q.run(`DELETE FROM ${table} WHERE rule_id = ?`, [id]);
    }
    await q.run('DELETE FROM notification_rules WHERE id = ?', [id]);
  }

  // A node being deleted (DELETE_PLAN.md R-4): a rule reading only it goes too; one that also reads
  // another node is left for its author, and returned so the admin is told.
  async function removeForNode(nodePath) {
    const prefix = `${nodePath}/`;
    // substr, not LIKE - "_" in a topic is a LIKE wildcard
    const ids = (await q.all('SELECT DISTINCT rule_id FROM notification_rule_topics WHERE substr(topic_path, 1, ?) = ?',
      [prefix.length, prefix])).map((r) => r.rule_id);
    const deleted = [];
    const kept = [];
    for (const id of ids) {
      const rule = await get(id);
      if (!rule) continue;
      const entry = { id, text: describe(rule).title };
      if (rule.topics.every((t) => t.startsWith(prefix))) {
        await drop(id);
        deleted.push(entry);
      } else {
        kept.push(entry);
      }
    }
    return { deleted, kept };
  }

  // Every rule belonging to a deleted project (DELETE_PLAN.md R-5)
  async function removeForProject(org, project) {
    const deleted = [];
    for (const { id } of await q.all('SELECT id FROM notification_rules WHERE org = ? AND project = ?', [org, project])) {
      const rule = await get(id);
      deleted.push({ id, text: describe(rule).title });
      await drop(id);
    }
    return deleted;
  }

  async function get(id) {
    const row = await q.get('SELECT * FROM notification_rules WHERE id = ?', [id]);
    return row && withTopics(row);
  }

  async function present(rule, user) {
    const st = rules.state(rule.id);
    const fired = await q.get("SELECT MAX(at) AS at FROM notification_log WHERE rule_id = ? AND event = 'fired'", [rule.id]);
    const subscribers = await q.all(`SELECT s.user_id AS id, u.name, u.username FROM notification_subscribers s
      LEFT JOIN users u ON u.id = s.user_id WHERE s.rule_id = ?`, [rule.id]);
    const admin = hasPermissions(user, rule.org, 'ADMIN', rule.project);
    return {
      id: rule.id, org: rule.org, project: rule.project, owner_id: rule.owner_id,
      definition: rule.definition, topics: rule.topics, label: rule.label, icon: rule.icon || '', text: describe(rule).title,
      enabled: !!rule.enabled, cooldown_s: rule.cooldown_s, notify_cleared: !!rule.notify_cleared,
      active: !!(st && st.active), last_fired: (fired && fired.at) ?? null,
      subscribed: subscribers.some((s) => Number(s.id) === Number(user.id)),
      may_edit: mayEdit(user, rule),
      ...(admin ? { subscribers: subscribers.map((s) => ({ id: s.id, name: s.name || s.username || String(s.id) })) } : {}),
    };
  }

  // Every rule in a project, so anyone may add themselves to one (N-12) - except one that also reads
  // a project this user may not, whose very text would say what is there. Its administrator sees all.
  async function list(user, org, project) {
    const admin = hasPermissions(user, org, 'ADMIN', project);
    const out = [];
    for (const row of await q.all('SELECT * FROM notification_rules WHERE org = ? AND project = ? ORDER BY id DESC', [org, project])) {
      const rule = await withTopics(row);
      if (admin || mayReadAll(user, rule.topics)) out.push(await present(rule, user));
    }
    return out;
  }

  // ---- who a rule is sent to (N-12): an ADMIN for anyone, anyone else only for themselves

  const failWith = (status, message) => { throw Object.assign(new Error(message), { status }); };
  async function ruleFor(user, id) {
    const rule = await get(id);
    if (!rule) failWith(404, 'No such rule');
    return { rule, admin: hasPermissions(user, rule.org, 'ADMIN', rule.project) };
  }

  // The people an ADMIN may add: those who could read everything it reads, and are not on it yet
  async function people(user, id) {
    const { rule, admin } = await ruleFor(user, id);
    if (!admin) failWith(403, 'Only an administrator may add other people');
    const on = new Set((await q.all('SELECT user_id FROM notification_subscribers WHERE rule_id = ?', [id])).map((r) => Number(r.user_id)));
    const out = [];
    for (const u of await q.all('SELECT id, name, username FROM users ORDER BY name, username')) {
      if (on.has(Number(u.id)) || !mayReadAll(await userWithPermissions(q, u.id), rule.topics)) continue;
      out.push({ id: u.id, name: u.name || u.username || String(u.id) });
    }
    return out;
  }

  async function subscribe(user, id, userId) {
    const { rule, admin } = await ruleFor(user, id);
    const target = Number(userId);
    if ((target !== Number(user.id)) && !admin) failWith(403, 'Only an administrator may add other people');
    if (!mayReadAll(await userWithPermissions(q, target), rule.topics)) failWith(403, 'They may not read every topic this rule reads');
    await q.run("INSERT OR IGNORE INTO notification_subscribers (rule_id, user_id, channel) VALUES (?, ?, 'webpush')", [id, target]);
    return present(rule, user);
  }

  async function unsubscribe(user, id, userId) {
    const { rule, admin } = await ruleFor(user, id);
    const target = Number(userId);
    if ((target !== Number(user.id)) && !admin) failWith(403, 'Only an administrator may remove other people');
    await q.run('DELETE FROM notification_subscribers WHERE rule_id = ? AND user_id = ?', [id, target]);
    return present(rule, user);
  }

  async function subscribePush(user, { subscription, language }, userAgent) {
    const s = subscription || {};
    const keys = s.keys || {};
    if (typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || s.endpoint.length > 1000
      || typeof keys.p256dh !== 'string' || typeof keys.auth !== 'string') {
      throw Object.assign(new Error('subscription must be what PushManager.subscribe returned'), { status: 400 });
    }
    const lang = /^[a-z]{2,3}(-[a-z0-9]+)?$/i.test(language || '') ? language : 'en';
    // One browser, one row: signing in as someone else on it moves it to them
    await q.run(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, language, user_agent, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id,
      p256dh = excluded.p256dh, auth = excluded.auth, language = excluded.language, user_agent = excluded.user_agent`,
      [user.id, s.endpoint, keys.p256dh, keys.auth, lang, String(userAgent || '').slice(0, 300), now()]);
  }

  const browsers = (user) => q.all(`SELECT id, language, user_agent, created_at, last_ok, last_error
    FROM push_subscriptions WHERE user_id = ? ORDER BY id`, [user.id]);
  // By endpoint from the browser itself, or by id from the list of this person's browsers
  const unsubscribePush = async (user, { endpoint, id } = {}) => (id !== undefined
    ? await q.run('DELETE FROM push_subscriptions WHERE user_id = ? AND id = ?', [user.id, Number(id)])
    : await q.run('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?', [user.id, String(endpoint || '')])).changes > 0;
  const test = (user) => toUser(user.id, (lang) => ({
    title: texts.get(lang, 'Test notification'), body: texts.get(lang, 'Notifications reach this browser'), url: '/dashboard/', tag: 'test',
  }));

  return {
    start, stop, load, prune, create, update, remove, removeForNode, removeForProject, get, list, people, subscribe, unsubscribe,
    subscribePush, unsubscribePush, browsers, test,
    publicKey: vapid && vapid.publicKey,
  };
}

/*
 * /api/notifications - mounted before the platform API's /api router, so its paths are found first.
 * Every route is for a logged-in dashboard user; permissions come from the session, as elsewhere,
 * and delivery re-reads them from the table.
 */
export function createNotificationsRouter(notifier, { loggedInOrFail }) {
  const router = Router();
  const body = [jsonOnly, express.json({ limit: '16kb' })];
  const wrap = (fn) => async (req, res, next) => {
    try { await fn(req, res); }
    catch (err) {
      if (err.status) return res.status(err.status).json({ error: err.message, message: err.message });
      next(err);
    }
  };
  const ruleId = (req) => Number(req.params.id);

  router.use(loggedInOrFail, (req, res, next) => { res.set('Cache-Control', 'no-store'); next(); });

  router.get('/vapid', (req, res) => {
    if (!notifier.publicKey) return res.status(503).json({ error: 'Notifications are not set up on this server' });
    res.json({ publicKey: notifier.publicKey });
  });
  router.get('/push', wrap(async (req, res) => res.json(await notifier.browsers(req.user))));
  router.post('/push', ...body, wrap(async (req, res) => {
    await notifier.subscribePush(req.user, req.body || {}, req.get('User-Agent'));
    res.status(201).json({ subscribed: true });
  }));
  router.post('/push/remove', ...body, wrap(async (req, res) => {
    res.json({ removed: await notifier.unsubscribePush(req.user, req.body || {}) });
  }));
  router.post('/push/test', wrap(async (req, res) => res.json(await notifier.test(req.user))));

  router.get('/', wrap(async (req, res) => {
    const org = String(req.query.org || '');
    const project = String(req.query.project || '');
    if (!hasPermissions(req.user, org, 'READ', project)) return res.status(403).json({ error: 'No READ on that project' });
    res.json(await notifier.list(req.user, org, project));
  }));
  router.post('/', ...body, wrap(async (req, res) => res.status(201).json(await notifier.create(req.user, req.body || {}))));
  router.put('/:id', ...body, wrap(async (req, res) => {
    const r = await notifier.update(req.user, ruleId(req), req.body || {});
    if (!r) return res.status(404).json({ error: 'No such rule' });
    res.json(r);
  }));
  router.get('/:id/people', wrap(async (req, res) => res.json(await notifier.people(req.user, ruleId(req)))));
  router.post('/:id/subscribers', ...body, wrap(async (req, res) => {
    const userId = (req.body && req.body.user_id !== undefined) ? req.body.user_id : req.user.id;
    res.json(await notifier.subscribe(req.user, ruleId(req), userId));
  }));
  router.delete('/:id/subscribers/:userId', wrap(async (req, res) => {
    // "me", so a page need not know its own user's id
    const userId = (req.params.userId === 'me') ? req.user.id : req.params.userId;
    res.json(await notifier.unsubscribe(req.user, ruleId(req), userId));
  }));
  router.delete('/:id', wrap(async (req, res) => {
    const done = await notifier.remove(req.user, ruleId(req));
    res.status(done ? 200 : 404).json({ deleted: done });
  }));
  return router;
}
