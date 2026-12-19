#!/usr/bin/env node
// noinspection NodeCoreCodingAssistance,JSUnresolvedReference

/*
 * Simple server for FrugalIoT
 *
 * It has a few key functions
 * - Static server of UI files (frugal-iot-client) - intentionally agnostic about those files.
 * - Spawn the frugal-iot-logger which listens to MQTT and logs to disk

  Serves up following ....
 * = available to all
 A must be authenticated to see this, but not checking permissions at this point (effectively done through config.json)
 O available only if authenticated in the right organization should be 403 if wrong org
 Δ changed depending on authentication or permissions or organization
 P Tighter permissions than just being in the organization
 X not currently implemented
 *O means currently * should be O

 * /  Static serve frugal-iot-client (TODO-N89 will move to dashboard and put static HTML here).
 O /config.json Return configuration info - depends on user's org
 O /data  Back files from logger for graphing
 A /dashboard serves dashboard via frugal-iot-client
 X /debug repurposed for development - commented out, see the note by the route
 X /echo  Send back headers etc - commented out, see the note by the route
 * /login (get) served under default handler - which might go away TODO-N89 make sure not hidden under dashboards Authentication
 * /login (post) login a user, & redirect (to dashboard typically)
 * /node_modules  Javascript libraries (from frugal-iot-client)
 * /ota_update/:org/:project/:node/:attribs  OTA updates - this is what nodes call
 *Δ /admin (get) dashboard for administrators - includes OTA and will include permission management
 P /ota_update (post) protected place to upload new binaries (OTAUPDATE)
 XP /ota_list/:org list all ota files for an organization
 XP /ota_get/:org/*remainingpath download a binary so the client can flash it over USB
 O  /private Serve up private files under authentication - currently unused
 * /register (post) register a new user
 */
 /*
  How permissions work TODO-N89 rewrite

 Permissions from the user flow perspective
  - /dashboard => authenticate => ( server htmldir OR 303:login?tab=signin )
  - /login => form.
  - post/login => check and set session => ✔︎ 303:dashboard ╳ 303:login?tab=register
  - post/register => create user => ︎✔︎ 303:/dashboard ╳ 303:login?tab=register
  - "/dashboard" should be protected (replaces "/")
  - /config => authenticate => serve config.json || 401:fail || 403:wrong org
  - /config needs place to ask what orgs have permissions for - see below for making that real but add hook here
  - GET/ota NOT protected (as accessed by devices)
  - /data/xxx should depend on orgs have permissions for. TODO-S16

  Permissions from code perspective -
  Half the calls to passport set things up, the others use them. The flow is ...
  POST /login -> 'local' which uses 'LocalStrategy'
  LocalStrategy is defined with three outcomes: error;  ✔︎ { id..phone}  ╳ "incorrect"
    LocalStrategy looks up data in permissions table and adds to user
    Because LocalStrategy specifies session, it uses SerializeUser to store session, and redirects to dashboard
  Other calls checks session - (app.use 'passport.authenticate('session')
  which uses DeserializeUser to access {id...permissions} and adds to req.user
  then
    /config.json checks req.user and uses it to filter config
    /dashboard uses req.isAuthenticated() to check if logged in, if not redirects to /login
    /data checks loggedInOrRedirect ╳ 307->/login and can_READ ╳ 403 ✔︎ serve static
    /private uses loggedInOrRedirect ╳ 307->/login, ✔︎ serve static

  OTA and permissions
  - user goes to /dashboard which redirects to login, and creates session
  - displays tabs including OTA
  - data filled in "Submit" goes to POST /ota_update
  - Code in post /ota_update
  - It creates directory and uploads file and sends back message

  === DONE TO HERE TODO-N89====
  - organization on login.html (for register) should be a dropdown
  - organization on dashboard should be a dropdown based on permissions
  - Only connect to mqtt with credentials from /config\
  - POST/ota protected
  - Add email and email verification
  - Add process for approving permissions (esp membership of "org")
  - /logout
  - /index-template.html figure out how to authenticate in an embedded context
  - restart the logger ....
  - remove unnecessary logging
  - add a /index that has dashboard as a link but also info.
  - see if can remove default "/" handler
  - remove unnecessary console.logging
  - can remove this step-by-step
  - tools for managing users - listing, approving etc
  - fix issues with accessing html from localhost and logger on frugaliot.naturalinnovation.org
  */


// This is a workaround for NodeJS DNS resolution order that is causing issues on frugaliot.naturalinnovation.org if tries to use IPv6
import dns from 'dns';
// Put this at the very top of your `index.js` (before any network/fetch/firebase imports)
if (typeof dns.setDefaultResultOrder === 'function') {
  dns.setDefaultResultOrder('ipv4first');
}

import express from 'express'; // http://expressjs.com/
import morgan from 'morgan'; // https://www.npmjs.com/package/morgan - http request logging

// If you are developing comment out the Production line, and uncomment the Development line
// Production
import { MqttLogger, backfillOpenSearch } from "frugal-iot-logger";  // https://github.com/mitra42/frugal-iot-logger
// Development of Logger
// import { MqttLogger } from "../frugal-iot-logger/index.js";  // https://github.com/mitra42/frugal-iot-logger

// API Integration - Farm IoT Interoperability Standard
import { createAPIRouter, createAPIErrorHandler } from './lib/api-routes.js';
import { createGrafanaRouters } from './lib/grafana.js';
import { createForwardersRouter, enabledConfigs } from './lib/forwarders.js';
import { createAccessRouter } from './lib/opensearch-access.js';
import { buildConfigFor, hasPermissions } from './lib/config-for-user.js';
import { ensureSecrets, addEnrolmentSecret, removeEnrolmentSecret, vapidPublicKey } from './lib/secrets.js';
import { createNotifier, createNotificationsRouter } from './lib/notifications.js';
import { syncUser, syncUserById, syncLoggers, syncNode, dropNode, syncBridge, syncProject, dropProject } from './lib/dynsec-server.js';
import { enrol, ENROL, enrolmentSecretsFor, makeRateLimiter, forgetNode, formerProjects,
         makeAttemptLog, setGrant, clearGrant, readGrants } from './lib/enrol.js';
import { deleteRetained, clearRetainedUnder, clearRetainedUnderProject } from './lib/retained.js';
import { deleteNode, deleteMessage } from './lib/delete-node.js';
import { deleteProject, deleteProjectMessage } from './lib/delete-project.js';
import { orgWideAdmin } from './lib/admin-guards.js';
import { replicaFor, bridgeForToken, noteBridgePull, startReplica } from './lib/replica.js';
import { addMissingColumns } from './lib/schema-columns.js';
import { OTA, otaDecision, recordOta, readOta, forgetOta } from './lib/ota-status.js';
import { createTokenRouter, migrateTokens } from './lib/tokens.js';
import { createLoggerClient } from './lib/logger-client.js';
import { createMcpRouter } from './lib/mcp.js';
import { publicBase as publicBaseOf } from './lib/public-base.js';
import { createMcpLog, startMcpLogPruning } from './lib/mcp-log.js';
import { createPushManager } from './lib/farm-platform-push.js';
import { APIError } from './lib/api-errors.js';

import { access, constants, createReadStream, mkdir, readdir, readFile, rm, stat } from 'fs'; // https://nodejs.org/api/fs.html
import { createGunzip } from 'zlib'; // https://nodejs.org/api/zlib.html - for serving compressed readings
import { startHousekeeping } from './lib/housekeeping.js';
import { createTileCache, parseTile, startTileHousekeeping } from './lib/tiles.js';
import { loggerLocations, startPrefetch } from './lib/tile-prefetch.js';
import { detectSeries } from 'async'; // https://caolan.github.io/async/v3/docs.html
import { createMD5 } from 'hash-wasm';
import multer from 'multer'; // https://www.npmjs.com/package/multer
import path from 'path';

// Imports needed for Authentication
import passport from 'passport';
import LocalStrategy from 'passport-local';
import session from 'express-session'; // https://www.npmjs.com/package/express-session
import sqlite3 from 'sqlite3'; // https://www.npmjs.com/package/sqlite3
import crypto from 'crypto'; /* https://nodejs.org/api/crypto.html */
// import cookieParser from 'cookie-parser'; // https://www.npmjs.com/package/cookie-parser (note comment on https://www.npmjs.com/package/express-session that not needed and conflicts with session)
import {waterfall, each} from 'async';
import { mailInit, mailConfigured, sendMail } from './lib/mailer.js';
import { resetCodeMake, resetCodeCheck, resetRateOk } from './lib/resetcode.js';
import { countLanguages, parseBrowserLanguages } from './lib/language-requests.js';
// import { openDB } from 'sqlite-express-package'; /* appContent, appSelect, validateId, validateAlias, tagCloud, atom, rss,*/

export let config; // Live binding - lib/api-routes.js reads the current value at request time
let mqttLogger = new MqttLogger();
const loginUrl = '/dashboard/login.html';

// Back to the login page with something to say. A form POST can only be answered with a redirect
// and there is no session to hang a message on, so it all goes in the query string, where
// mqtt-login reads it as attributes. "mode" is which of the four forms to show;
// "messagetype" is error or info, which is the difference between a red box and a green one.
function loginRedirect(res, { mode = 'signin', message, messagetype, url }) {
  const q = new URLSearchParams({ mode });
  if (message) { q.set('message', message); }
  if (messagetype) { q.set('messagetype', messagetype); }
  if (url) { q.set('url', url); }   // Encoded here: a return url usually has a query string of its own
  const lang = langOf(url);
  if (lang) { q.set('lang', lang); }
  res.redirect(`${loginUrl}?${q}`);
}
// The language of the page being returned to. login.html reads only its own ?lang=, and without it
// falls back to the browser's language rather than the one picked before signing in.
function langOf(url) {
  if (!url) return null;
  try { return new URL(url, 'http://localhost').searchParams.get('lang'); } catch (e) { return null; }
}
// A password reset link carries its token in the query string, and everything that logs a URL goes
// to the journal, which outlives the ten minutes the token is good for.
function redactUrl(url) {
  return String(url).replace(/([?&]code=)[^&]*/, '$1REDACTED');
}
// Where this server can be reached from outside, for any link it hands out - see lib/public-base.js
function publicBase(req) {
  return publicBaseOf(req, config);
}

const optionsHeaders = {
  'Access-Control-Allow-Origin': '*',
  // Probably Needs: GET, OPTIONS HEAD, do not believe can do POST, PUT, DELETE yet but could be wrong about that.
  'Access-Control-Allow-Methods': 'GET,HEAD,OPTIONS',
  // Needs: Range; User-Agent; Not Needed: Authorization; Others are suggested in some online posts
  'Access-Control-Allow-Headers': 'Cache-Control, Content-Type, Content-Length, Range, User-Agent, X-Requested-With',
};
const responseHeaders = {
  //Need CORS because want to include webcomponents.js from embedded pages
  'Access-Control-Allow-Origin': '*',  // Needed if have CORS issues with things included
  Server: 'express/frugaliot',         // May be worth indicating
  Connection: 'keep-alive',          // Helps with load, its static so after few seconds should drop
  'Keep-Alive': 'timeout=5, max=1000', // Up to 5 seconds idle, 1000 requests max
};
// ============ Helper functions ============
// Note attribs is the otakey e.g. sht30_d1_mini
// The four parameters come from the URL of a route with no login on it (devices call it), so they
// are as untrusted as anything gets here. safeJoin drops any candidate that would leave otadir -
// before this, `..` in a parameter could read a file called firmware.bin from anywhere the process
// could reach. A dropped candidate is simply not looked for, which reads the same to the caller as
// a file that is not there.
function findMostSpecificFile(topdir, org, project, node, attribs, cb) {
  let possfiles = [
    [project, node], // Unlikely - if specify node, should be at the org level
    ['+', node],
    [project, attribs],
    ['+', attribs]
    //TODO-C14 might want to accept other variants on Arduino like sht30.ini.bin
    ].map(x => safeJoin(topdir, org, ...x, 'firmware.bin')).filter((x) => x);
  detectSeries(possfiles, (path, cb1) => {
      access(path, constants.R_OK, (err) => { cb1(null, !err); })},
    cb);
}

// Usage example: calculateFileMd5('path/to/your/file.txt', (err, md5) => { ...})
function calculateFileMd5(filePath, cb) {
  createMD5().then((hash) => {
    const stream = createReadStream(filePath);

    stream.on('data', (data) => {
      hash.update(data);
    });
    stream.on('end', () => {
      const md5 = hash.digest();
      cb(null, md5);
    });
    stream.on('error', (err) => {
      cb(err, null);
    });
  });
}

function startServer() {
  const server = app.listen(config.server.port); // Intentionally same port as Python gateway defaults to, api should converge
  console.log('Server starting on port %s', config.server.port);
  server.on('error', (err) => {
    if (err.code === 'EADDRINUSE') {
      console.log('A server, probably another copy of this, is already listening on port %s', config.server.port);
    } else {
      console.log('Server hit error %o', err);
      throw (err); // Will be uncaught exception
    }
  });
}
function isUnsafe(arr) {
  return arr.some( x => x && (x.includes("/") || x === ".." ))
}
// Build a path under topdir out of untrusted components, or return null if the result would not be
// inside topdir. Resolve first and then ask where the answer landed: the reverse - looking for ".."
// in the components and removing it - is what the two functions this replaced did, and both were
// defeatable. A single-pass replace of "../" turns "....//" back into "../" rather than removing it,
// and Express has already decoded "%2e%2e" and "..%2f" by the time a route sees them, so there is
// nothing distinctive left to search for. Where the resolved path is cannot be argued with.
// Callers must treat null as "refuse the request" - it is not a path.
function safeJoin(topdir, ...parts) {
  if (parts.some((x) => (x === undefined) || (x === null) || (x === ''))) return null;
  const root = path.resolve(topdir);
  const wanted = path.resolve(root, path.join(...parts.map(String)));
  return ((wanted === root) || wanted.startsWith(root + path.sep)) ? wanted : null;
}

function adminUrl(req, message, lang) {
  return `${(req.body && req.body.url) || "/dashboard/"}?message=${encodeURIComponent(message)}&lang=${lang || (req.body && req.body.lang) || "EN"}`;
}
// Every path must answer. It used to answer only /ota_update and XHR, so anything else that reached
// here - res.sendFile of a missing /favicon.ico or /service-worker.js, i.e. a wrong publicdir -
// left the request open until the client timed out, which looks like a dead server, not a 404.
function clientErrorHandler(err, req, res, next) {
  if (res.headersSent) { next(err); return; } // Express's default handler closes the connection
  // send/serve-static/sendFile set status: 404 for a missing file (ENOENT, ENOTDIR), 403 etc.
  const status = err.status || err.statusCode || 500;
  if (status >= 500) console.log("ERROR", err);
  else console.log("ERROR", status, req.method, req.originalUrl, err.code || err.message);
  if (req.url === "/ota_update" && !req.xhr) {
    res.redirect(adminUrl(req, err.message));
  } else {
    res.status(status).type('text/plain').send(status === 404 ? 'Not found' : 'Something failed!');
  }
}
const sqlPeoplePermList = `
  SELECT u.id, u.name, p.capability, p.project
  FROM users u
  INNER JOIN permissions p ON u.id = p.id AND p.org = ?
;`;
const sqlPeopleList = `
    SELECT u.id, u.name
    FROM users u
;`;
const sqlAddPermission = `
  INSERT INTO permissions (id, capability, org, project) VALUES (?, ?, ?, ?)
;`;
function get_people_list(org, cb) {
  db.all(sqlPeoplePermList, [org], (err, rows1) => {
    if (err) {
      cb(err);
    } else {
      db.all(sqlPeopleList, [], (err, rows2) => {
        if (err) {
          cb(err);
        } else {
          cb(null, { peopleperms: rows1, people: rows2 });  //{peopleperms: [{ id, name, capability }], people: [{id, name}]}
        }
      })
    }});
}
/*
 * Nodes that asked to enrol and were refused. Module level because two things need it: POST /enrol
 * writes to it and GET /nodes_list reads it, and they are in different scopes.
 *
 * Kept in memory and written through to the node_attempts table - see makeAttemptLog. It used to be
 * memory alone, which meant a restart hid a node that was asking for up to the half hour until its
 * next attempt.
 */
const enrolAttempts = makeAttemptLog();

// Which nodes have enrolled in an organization. No password, obviously - the point of the list is
// to know what exists and to be able to forget one.
/*
 * The Pis bridging to this server for one organization.
 *
 * The token is deliberately not selected: it is the credential a Pi presents to pull replicated
 * logins, and this list is rendered in a browser. "site" is also the bridge's broker account name
 * ("bridge-<site>"), which is what ties a row here to the live state the broker publishes on
 * $SYS/broker/connection/<clientid>/state.
 */
const sqlBridgesList = `
  SELECT site, created_at, last_pull FROM bridges WHERE org = ? ORDER BY site
;`;
const sqlNodesList = `
  SELECT project, nodeid, lora, enrolled_at FROM nodes WHERE org = ? ORDER BY project, nodeid
;`;
/*
 * Every node the organization knows anything about, with one state each (SECURITY.md S12):
 *
 *   enrolled  it has a credential
 *   approved  an admin has said its next request may be accepted
 *   denied    an admin has stopped it
 *   failed    it asked and was refused - which is how an admin learns it exists at all
 *
 * Three sources, because they answer different questions: the nodes table is what exists, node_grants
 * is what an admin decided, and the in-memory attempt log is who is asking now. A node that has never
 * connected appears only in the third, which is exactly the node needing attention.
 */
function send_nodes_list(req, res) {
  const org = req.params.org;
  db.all(sqlNodesList, [org], (err, enrolled) => {
    if (err) { return res.status(500).send(err.message); }
    readGrants(db, org, (gerr, grants) => {
      if (gerr) { return res.status(500).send(gerr.message); }
      const byId = new Map();
      for (const n of enrolled) {
        byId.set(n.nodeid, { ...n, state: 'enrolled' });
      }
      for (const g of grants) {
        const row = byId.get(g.nodeid) || { project: g.project, nodeid: g.nodeid, lora: 0, enrolled_at: null };
        // A decision outranks "enrolled": a denied node still has a nodes row until it is forgotten
        byId.set(g.nodeid, { ...row, state: g.state, decided_by: g.created_by, decided_at: g.created_at });
      }
      for (const a of enrolAttempts.forOrg(org)) {
        if (byId.has(a.nodeid)) {
          // Still asking despite being enrolled or decided - worth showing, not worth reclassifying
          Object.assign(byId.get(a.nodeid),
            { asked_at: a.at, asked_from: a.from, asked_reason: a.reason, asked_count: a.count });
          continue;
        }
        byId.set(a.nodeid, {
          project: a.project, nodeid: a.nodeid, lora: 0, enrolled_at: null, state: 'failed',
          asked_at: a.at, asked_from: a.from, asked_reason: a.reason, asked_count: a.count,
        });
      }
      readOta(db, org, (oerr, otas) => {
        if (oerr) { return res.status(500).send(oerr.message); }
        for (const o of otas) {
          const ota = { ota_result: o.result, ota_size: o.offered_size, ota_free: o.free_space,
            ota_changed_at: o.changed_at, ota_updated_at: o.updated_at };
          if (byId.has(o.nodeid)) {
            Object.assign(byId.get(o.nodeid), ota);
          } else {
            // Updating its firmware, but on a shared login rather than one of its own
            byId.set(o.nodeid, { project: o.project, nodeid: o.nodeid, lora: 0, enrolled_at: null,
              state: 'unenrolled', ...ota });
          }
        }
        const rows = [...byId.values()].sort((x, y) =>
          (x.project || '').localeCompare(y.project || '') || x.nodeid.localeCompare(y.nodeid));
        res.status(200).json(rows);
      });
    });
  });
}

function send_people_list(req, res) {
  // TODO-N89 list all People for an organization
  get_people_list(req.params.org, (err, people) => {
    if (err) {
      res.status(500).send(err.message); // Errors are internal, unexpected
    } else {
      res.status(200).json(people);
    }
  });
}

// Sessions older than this hold that user's permissions from before the change - see the middleware
// after passport.authenticate('session')
const permissionsChangedAt = new Map(); // user id -> when it last changed
function notePermissionsChanged(id) {
  permissionsChangedAt.set(Number(id), Date.now());
}

// project is optional: '' means the whole organization, which is what a caller that knows nothing
// about projects sends - so the admin UI keeps working unchanged until it grows a project field.
function add_permission(id, capability, org, project, cb) {
  project = project || '';
  if ((id === undefined)
    || (capability === undefined) || (capability.length < 2)
    || (org === undefined) || (org.length < 2)) {
    cb(new Error("Invalid parameters"));
  } else {
    waterfall([
      (cb) => db.get('SELECT COUNT(id) FROM users WHERE id = ?', [id], cb),
      (n_users, cb) => { if (n_users["COUNT(id)"] != 1) { cb(new Error("User not found")); } else { cb(null); }},
      (cb) => db.get('SELECT COUNT(id) FROM permissions WHERE id = ? AND capability = ? AND org = ? AND project = ?', [id, capability, org, project], cb),
      (n_perms, cb) => { if (n_perms["COUNT(id)"] != 0) { cb(new Error("Duplicate permission")); } else { cb(null); }},
      (cb) => db.run(sqlAddPermission, [id, capability, org, project], cb),
      (cb) => { notePermissionsChanged(id); cb(null); },
      // The database has changed, so the broker's idea of this user is now stale. Best effort.
      (cb) => { syncUserById(db, config, id, () => cb(null)); },
    ], cb);
  }
}
function permissions_delete(id, capability, org, project, cb) {
  project = project || '';
  if ((id === undefined)
    || (capability === undefined) || (capability.length < 2)
    || (org === undefined) || (org.length < 2)) {
    cb(new Error("Invalid parameters"));
  } else {
    waterfall([
      (cb) => db.get('DELETE FROM permissions WHERE id = ? AND capability = ? AND org = ? AND project = ?', [id,capability,org,project], cb),
      (cb) => { notePermissionsChanged(id); cb(null); },
      // Revoking has to reach the broker, or the credential already in a browser keeps working -
      // which is the whole of SEC-1's second requirement.
      (cb) => { syncUserById(db, config, id, () => cb(null)); },
    ], cb);
  }
}

const sqlProjectsList = `
  SELECT id, name FROM projects WHERE org = ?
;`;
const sqlAddProject = `
  INSERT INTO projects (org, id, name) VALUES (?, ?, ?)
;`;
function get_projects_list(org, cb) {
  db.all(sqlProjectsList, [org], (err, rows) => {
    if (err) {
      cb(err);
    } else {
      cb(null, rows); // [{id, name}]
    }
  });
}
function send_projects_list(req, res) {
  get_projects_list(req.params.org, (err, projects) => {
    if (err) {
      res.status(500).send(err.message); // Errors are internal, unexpected
    } else {
      res.status(200).json(projects);
    }
  });
}
// Ensure config.organizations[org].projects[id].name = name, creating intermediate objects as needed
function addProjectToConfig(org, id, name) {
  let oo = config.organizations;
  let o = (oo[org] || (oo[org] = {}));
  let pp = (o.projects || (o.projects = {}));
  let p = (pp[id] || (pp[id] = {}));
  p.name = name;
}
// Read the projects table for every configured organization and add them to config.organizations
function loadProjectsIntoConfig(cb) {
  each(Object.keys(config.organizations), (org, cb) => {
    get_projects_list(org, (err, projects) => {
      if (err) {
        cb(err);
      } else {
        projects.forEach(({id, name}) => addProjectToConfig(org, id, name));
        cb(null);
      }
    });
  }, cb);
}
const projectIdRegex = /^[a-z0-9]+$/;
// Exported for reuse by lib/api-routes.js (POST /farm_register creates the project if it doesn't already exist)
export function add_project(org, id, name, cb) {
  if ((org === undefined) || (org.length < 2)
    || (id === undefined) || (id.length < 1) || !projectIdRegex.test(id)
    || (name === undefined) || (name.length < 1)) {
    cb(new Error("Invalid parameters - id must be lower-case letters and numbers only"));
  } else {
    waterfall([
      (cb) => db.get('SELECT COUNT(id) FROM projects WHERE org = ? AND id = ?', [org, id], cb),
      (n_projects, cb) => { if (n_projects["COUNT(id)"] != 0) { cb(new Error("Already Exists")); } else { cb(null); }},
      (cb) => db.run(sqlAddProject, [org, id, name], cb),
      (cb) => {
        addProjectToConfig(org, id, name);
        let orgClient = mqttLogger.clients[org];
        if (orgClient) {
          orgClient.watchProject(id, config.organizations[org].projects[id]);
        }
        // Let its nodes announce on it, or they enrol and report but never appear. Best effort:
        // the project exists either way, and syncProject says what to run if this fails.
        syncProject(config, { org, project: id }, () => cb(null));
      },
    ], cb);
  }
}

// Recursively walk a directory, callback with a list of files that pass matches(filename)
function readFilesRecursively(dir, matches, callback) {
  let results = [];

  function walk(relativeDir, done) {
    readdir(`${dir}/${relativeDir}`, { withFileTypes: true }, (err, entries) => {
      if (err) return done(err);

      let pending = entries.length;
      if (!pending) return done(null);

      entries.forEach(entry => {
        const relativePath = path.join(relativeDir, entry.name);

        if (entry.isDirectory()) {
          walk(relativePath, err => {
            if (err) return done(err);
            if (!--pending) done(null);
          });
        } else {
          if (matches(entry.name)) {
            results.push(relativePath);
          }
          if (!--pending) done(null);
        }
      });
    });
  }

  walk("", err => {
    if (err) return callback(err);
    callback(null, results);
  });
}
function match_firmware( filepath) {
  return filepath.endsWith('firmware.bin');
}
function get_ota_dirs(org, cb) {
  let dir = `${config.server.otadir}/${org}`;
  readFilesRecursively(dir, match_firmware, (err, files) => {
    if (err) {
      console.error("Error reading ota files:", org, err);
      cb(err);
    } else {
      cb(null, files.map(x => x.slice(0, -13))); // strip trailing "/firmware.bin"
    }
  });
}
// ============ Authentication related =========
let db; // For storing users
const dbpath = "./frugal-iot.db"; // TODO-N89 where should this live - make sure not somewhere the server will serve it.
function openOrCreateDatabase(cb) {
  access(dbpath, (constants.W_OK | constants.R_OK), (err) => {
    if (err) {
      console.log("Opening user database");

      db = new sqlite3.Database(dbpath, sqlite3.OPEN_CREATE | sqlite3.OPEN_READWRITE, (err) => {
        if (err) {
          cb(err);
        } else {
          console.log("Created user database");
          execSqlStart(cb);
        }
      });
    } else {
      console.log("User Database exists");
      db = new sqlite3.Database(dbpath, sqlite3.OPEN_READWRITE, (err) => {
        if (err) {
          cb(err);
        } else {
          console.log("Opened user database");
          execSqlStart(cb);
        }
      });
    }
  });
}

// Runs frugal-iot-createdb.sql (CREATE TABLE IF NOT EXISTS ...) so any tables added since the db was first created also get created.
// The same file can be run by hand on a new installation: sqlite3 frugal-iot.db < frugal-iot-createdb.sql
// Resolved relative to this file, not the working directory, so it is found however the server is started.
const sqlstartpath = new URL('./frugal-iot-createdb.sql', import.meta.url);
function execSqlStart(cb) {
  readFile(sqlstartpath, 'utf8', (err, sqlstart) => {
    if (err) {
      cb(err);
    } else {
      db.exec(sqlstart, (err) => {
        if (err) {
          cb(err);
        } else {
          console.log("Exec-ed starting SQL");
          // A column added to an existing table, which CREATE TABLE IF NOT EXISTS cannot do
          // Then tables replaced by another, which needs the columns first
          addMissingColumns(db, (err2) => (err2 ? cb(err2)
            : migrateTokens(db, (err3) => (err3 ? cb(err3) : cb(null, db)))));
        }
      });
    }
  });
}

// Look somebody up by whatever they typed into the one "Username or email" box on the login page.
// Username first, so that a username with an "@" in it still works, then email - which is not
// declared UNIQUE in the schema, so take the first match rather than assuming there is only one.
function findUserByLogin(login, cb) {
  db.get('SELECT * FROM users WHERE username = ?', [ login ], function(err, user) {
    if (err || user || !String(login || '').includes('@')) { return cb(err, user); }
    db.get('SELECT * FROM users WHERE email = ? COLLATE NOCASE', [ login ], cb);
  });
}

// This verifies the user, and if successful returns a data structure via cb
// see passport.authenticate('local'... for where it gets used
passport.use(new LocalStrategy(function verify(username, password, cb) {
  findUserByLogin(username, function(err, user) {
    if (err) { return cb(err); }
    if (!user) { return cb(null, false, { message: 'Incorrect username or password+' }); }
    // TODO- - maybe just import pbkdf2 and timingSafeEqual ?
    crypto.pbkdf2(password, user.salt, 310000, 32, 'sha256', function(err, hashedPassword) {
      if (err) { return cb(err); }
      // noinspection JSUnresolvedReference
      if (!crypto.timingSafeEqual(user.hashed_password, hashedPassword)) {
        return cb(null, false, { message: 'Incorrect username or password*' });
      }
      db.all('SELECT * FROM permissions WHERE id = ? or id = 0', [ user.id ], function(err, permissions) {
        // permissions is [{ id, capability, org, project }]
        console.log("User",user.id, "with permissions", permissions.map(x => x.capability + " " +x.org + (x.project ? "/" + x.project : "")).join(","));
        if (err) {
          return cb(err);
        }
        // Bring this user's broker account into line with what the database says, and get the
        // credential their browser will use. Deliberately not fatal: if the broker cannot be
        // reached the login still succeeds and the dashboard loses live data, which is far better
        // than not being able to log in at all. The credential is derived, so it is returned either
        // way and a later frugal-iot-rebuild-dynsec makes the broker agree.
        syncUser(db, config, user, (serr, cred) => {
          if (serr && !cred) console.log("No broker credential for", user.username, "-", serr.message);
          return cb(null, {
            id: user.id, username: user.username, organization: user.organization,
            name: user.name, email: user.email, phone: user.phone, permissions,
            mqtt_username: cred && cred.username, mqtt_password: cred && cred.password,
          }); // TO-ADD-REGISTRATION-FIELD
        });
      });
    });
  });
}));

// Helper functions - use as middleware for get, put and use
// TODO-N89 this might go away, replaced by shouldIBeLoggedIn - note that /login will be served from default handler which might go away
function loggedInOrRedirect(req, res, next) {
  if (req.isAuthenticated()) {
    next();
  } else {
    // If originalUrl is /private/index.html then req.url is just /index.html
    const q = new URLSearchParams({ mode: 'signin', message: 'Please login', url: req.originalUrl });
    // Never store this one. The paths behind it are fetched by script as well as navigated to - the
    // dashboard asks for /data/.../<date>.csv - so a redirect kept in a cache would go on sending a
    // browser that has since logged in to the login page, and that arrives as a 200 full of HTML
    // where the caller expected CSV.
    res.set('Cache-Control', 'no-store');
    res.redirect(307, `${loginUrl}?${q}`);
  }
}
// hasPermissions now lives in lib/config-for-user.js and is re-exported here, because the config
// filtering needs it and that had to be testable without booting a server.
export { hasPermissions };
// Like hasPermissions, but not org-scoped - true if the user has the capability on ANY org.
function hasPermissionsAny(user, permission) {
  return user.permissions.some(x => x.capability == permission);
}
// Note that uploads check directly rather than using this
function can_OTAUPDATE(req, res, next) {
  if (req.isAuthenticated() && hasPermissions(req.user, req.params.org, "OTAUPDATE")) {
    next();
  } else {
    res.sendStatus(401); // Just fail - shouldnt happen and anyway lost the file by now
  }
}
// Listing and downloading firmware is for anyone who can push it or flash it; deleting stays OTAUPDATE.
function can_OTAUPDATE_or_OTAFLASH(req, res, next) {
  if (req.isAuthenticated() && (hasPermissions(req.user, req.params.org, "OTAUPDATE")
      || hasPermissions(req.user, req.params.org, "OTAFLASH"))) {
    next();
  } else {
    res.sendStatus(401);
  }
}
// Exported for reuse by lib/api-routes.js - reads org from req.params.org or res.locals.org, so callers must set one of those first.
export function can_READ(req, res, next) {
  const org = req.params.org || res.locals.org;
  if (req.isAuthenticated() && hasPermissions(req.user, org, "READ")) {
    next();
  } else {
    console.log("Failing permission to Read", req.user, org);
    res.sendStatus(401);
  }
}
// Exported for reuse by lib/api-routes.js - reads org from req.params.org or res.locals.org, so callers must set one of those first.
// Note WRITE is not implied by READ, or by ADMIN: an administrator who should also be able to change
// a device needs a WRITE row of their own. Anything that changes a device must use this and not
// can_READ - see the API's /devices/action, where using can_READ meant any reader could command any
// device.
export function can_WRITE(req, res, next) {
  const org = req.params.org || res.locals.org;
  if (req.isAuthenticated() && hasPermissions(req.user, org, "WRITE")) {
    next();
  } else {
    console.log("Failing permission to Write", req.user, org);
    res.sendStatus(401);
  }
}
// Not used as check direct in Multer storage, (since Multer fills the body) but use as template for other permissions (and then delete this comment)
// Exported for reuse by lib/api-routes.js - reads org from req.params.org, so callers without an :org URL segment must set it first.
export function can_ADMIN(req, res, next) {
  if (req.isAuthenticated() && hasPermissions(req.user, req.params.org, "ADMIN")) {
    next();
  } else {
    console.log("Failing permission to Admin", req.user, req.params.org);
    res.sendStatus(401);
  }
}
// Whoever can flash a board can enrol it, so reading the enrolment secret needs no more than OTAFLASH.
function can_ADMIN_or_OTAFLASH(req, res, next) {
  if (req.isAuthenticated() && (hasPermissions(req.user, req.params.org, "ADMIN")
      || hasPermissions(req.user, req.params.org, "OTAFLASH"))) {
    next();
  } else {
    res.sendStatus(401);
  }
}
// Exported for reuse by lib/api-routes.js - for resources (like api_platforms) that aren't scoped to a
// single org, valid if the user has ADMIN on ANY org, rather than a specific one.
export function can_ADMIN_SOME(req, res, next) {
  if (req.isAuthenticated() && hasPermissionsAny(req.user, "ADMIN")) {
    next();
  } else {
    console.log("Failing permission to Admin (any org)", req.user);
    res.sendStatus(401);
  }
}
// Exported for reuse by lib/api-routes.js - like can_ADMIN, but for JSON API routes where the org isn't
// a URL :org segment (so Express has no built-in 404 for an unrecognised org to fall back on). Looks for
// the org in res.locals.org (set by an earlier middleware, for routes that must derive it from a compound
// field), then req.body.org, then req.query.org; confirms it actually exists before delegating to can_ADMIN.
export function can_ADMIN_JSON(req, res, next) {
  const org = res.locals.org || req.body?.org || req.query?.org;
  if (!org) {
    return next(new APIError('invalid_request', 'Missing or invalid organization'));
  }
  if (!config.organizations || !config.organizations[org]) {
    return next(new APIError('org_not_found', `Organization '${org}' does not exist on this platform`));
  }
  req.params.org = org;
  can_ADMIN(req, res, next);
}
export function loggedInOrFail(req, res, next) {
  if (req.isAuthenticated()) {
    next();
  } else {
    console.log("Not logged in, generally should not happen");
    res.sendStatus(401); // Just fail - this should not happen as Dashboard should be protected
  }
}
// While serving from frugal-iot-client it is only the dashboard we want to protect
// as need user to be logged in to access config etc
// Note if originalUrl is /dashboard/index.html then req.path is just /index.html
function shouldIBeLoggedIn(req, res, next) {
  //console.log("XXX shouldIBeLoggedIn", req.user, req.params.org);
  // req.path, not req.url: the latter carries the query string, and the page is reached with one in
  // ordinary use - login.html passes "lang" back - so /dashboard/?lang=fr would match neither name
  // here and be served to whoever asked.
  // graph.html and map.html as well: a link to one (MCP's graph_link, map_link) is often the first
  // page someone opens
  if ((['/','/index.html','/graph.html','/map.html'].includes(req.path)) && !req.isAuthenticated()) {
    console.log(`Not authenticated redirecting ${req.url} for login`);
    // Capture the full original URL as-is in "url" (so e.g. /data?... comes back with all its params
    // intact), encoded so its own query string can't corrupt this redirect's query string. Carry "lang"
    // over as its own top-level param (from req.query, not duplicated into "url") so login.html itself
    // renders in the right language.
    const q = new URLSearchParams({ mode: 'signin', message: 'Please login', url: req.originalUrl });
    if (req.query.lang) { q.set('lang', req.query.lang); }
    // Whether a browser is logged in has to be asked again every time, so say so rather than
    // relying on a 307 being uncacheable by default - as loggedInOrRedirect does for the same reason.
    res.set('Cache-Control', 'no-store');
    res.redirect(307, `${loginUrl}?${q}`);
  } else {
    next();
  }
}


// Note: the schema this used to hold inline now lives in frugal-iot-createdb.sql, read by execSqlStart above.

// Called by /config.json to build a safe json to return
function addLoggedNodesToConfig() {
  // TODO-N89 TODO-90 this should strip out any sensitive information like passwords
  let configPlusNodes = config; // pointer to, not copy of
  let nodes = mqttLogger.reportNodes(); // { orgid, { projectid, { nodeid: lastseen } }
  let oo = configPlusNodes.organizations; // pointer into it
  Object.entries(nodes).forEach(([orgid, projects]) => {
    let o = (oo[orgid] || (oo[orgid] = {}));
    let pp = (o.projects || (o.projects = {}));
    // noinspection JSCheckFunctionSignatures
    Object.entries(projects).forEach(([projectid, nodes]) => {
      let p = (pp[projectid] || (pp[projectid] = {}));
      let nn = (p.nodes || (p.nodes = {}));
      // noinspection JSCheckFunctionSignatures
      Object.entries(nodes).forEach(([nodeid, vals]) => {
        nn[nodeid] = vals;
      });
    });
  });
}
/*
 * A node has enrolled in a new project, so its old address is retired: enrolment, broker account,
 * retained messages, and what the logger and /config.json remember of it.
 *
 * Done here, once it has arrived, rather than when the move is asked for. A sleeping node only gets
 * the move when it next wakes, and it needs its old credential to receive it - removed earlier, the
 * node would be refused, enrol again in the OLD project, and never hear of the move.
 */
function retireFormerHome(org, project, nodeid, cb) {
  waterfall([
    (cb1) => forgetNode(db, org, project, nodeid, (err) => cb1(err)),
    // Best effort, as for /node_reset - frugal-iot-diagnostic reports anything left behind.
    (cb1) => dropNode(config, org, project, nodeid, () => cb1(null)),
    (cb1) => clearRetainedUnder(config, org, `${org}/${project}/${nodeid}`, (err, result) => {
      if (err) { console.error("Retained messages for", `${org}/${project}/${nodeid}`, "not cleared:", err.message); }
      cb1(null, result);
    }),
    (result, cb1) => {
      // After the retained messages, or the logger would hear them again and remember the node.
      mqttLogger.forgetNode(org, project, nodeid);
      const nodes = config.organizations?.[org]?.projects?.[project]?.nodes;
      if (nodes) { delete nodes[nodeid]; }
      console.log("Node", nodeid, "moved out of", `${org}/${project}`, "-",
        result ? `${result.deleted} retained topic(s) cleared` : "retained topics left");
      cb1(null);
    },
  ], (err) => {
    if (err) { console.error("Could not retire", `${org}/${project}/${nodeid}:`, err.message); }
    cb(null);
  });
}

// See lib/config-for-user.js - kept there so it can be tested without starting a server.
function unsafeCopyConfigFor(user) {
  return buildConfigFor(config, user);
}
// ============ End Helper functions ============

const app = express();


// Things done on any query
app.use((req, res, next) => {
  res.set(responseHeaders);
  /*
  //Not doing this - not applicable to this server, and "/" is routed explicitly
  if (req.url.length > 1 && req.url.endsWith('/')) { // Strip trailing slash
    req.url = req.url.slice(0, req.url.length - 1);
    console.log(`Rewriting url to ${req.url}`);
  }
  */
  next();
});

//app.use(cookieParser()); // Not required - see comment on https://www.npmjs.com/package/express-session

// Respond to options - not sure if really needed, but seems to help in other servers.
app.options('/', (req, res) => {
  res.set(optionsHeaders);
  res.sendStatus(200);
});

// app.use(express.json()); // Uncomment if expecting Requests with a JSON body http://expressjs.com/en/5x/api.html#express.json

// Start the recognition of specific URL paths

// Both of these are commented out rather than deleted: each was added to debug one specific thing
// and neither is needed in normal running. They sit here, above the session middleware, so nothing
// authenticates them - /debug in particular listed every node, project and topic the logger knows
// about to anyone who asked. Uncomment whichever is wanted while debugging, and comment it out
// again afterwards.
//app.get('/echo', (req, res) => {
//  res.status(200).json(req.headers);
//});
// This /debug can be freely rewritten to help debug stuff, nothing should rely on what it does remaining constant
//app.get('/debug', (req, res) => {
//  res.status(200).json(mqttLogger.reportNodes());
//});
// Stick this as middleware to debug
// noinspection JSUnusedLocalSymbols
function debugRoutes(req, res, next) {
  console.log(req.url);
  next();
}
// Main for server
// Everything is read relative to the working directory, so being in the wrong one is the most
// common way to fail to start - say so plainly rather than reporting ENOENT on ./config.yaml.
access('./config.yaml', constants.R_OK, (err) => {
  if (err) {
    console.error(`No config.yaml in ${process.cwd()}`);
    console.error("Run this from the directory this server was installed into - the one holding");
    console.error("config.d and frugal-iot.db. If it is a new directory, set it up with: npx frugal-iot-init");
    process.exit(1);
  }
});
mqttLogger.readYamlConfig('.', (err, configobj) => {
  // Note side effect leaves copy of config in the mqttLogger
  if (err) {
    console.error(err);
  } else {
    /* global */ config = configobj;
    // Summarize rather than dumping the whole config: it is mostly the sensor schema, and an
    // organization file from before S8 may still hold an mqtt_password, which should not be going
    // to the console and the journal.
    console.log("Broker", config.mqtt.broker, "- organizations:", Object.keys(config.organizations).join(", ") || "(none)");
    console.log(mailInit(config.email));
    // Could genericize config defaults
    // HTTP request logging. "morgan: false" in config.d/server.yaml turns it off completely, which
    // matters on a machine running from an SD card: every request logged is a line to the journal,
    // and so a write that wears the card. Absent means log, so an existing server is unaffected by
    // this setting arriving. The older top-level config.yaml setting still works if anyone set it.
    let morganFormat = (config.server.morgan !== undefined) ? config.server.morgan : config.morgan;
    if (morganFormat === false) {
      console.log("Not logging HTTP requests (morgan: false in config.d/server.yaml)");
    } else {
      if (!morganFormat || (morganFormat === true)) { // Unset, or "morgan: true" meaning just turn it on
        morganFormat = ':method :url :req[range] :status :res[content-length] :response-time ms :req[referer]'
      }
      // Seems to be writing to syslog which is being cycled.
      morgan.token('url', (req) => redactUrl(req.originalUrl || req.url)); // see redactUrl
      app.use(morgan(morganFormat)); // see https://www.npmjs.com/package/morgan )
    }

    if (config.server.otadir.startsWith("./")) {
      config.server.otadir = process.cwd() + config.server.otadir.substring(1);
    }

    /* Example headers note chip-id.hex is the last 3 bytes of the mac address
    ["Host", "192.168.1.178:8080", "User-Agent", "ESP8266-http-Update", "Connection", "close",
    "+-ESP8266-Chip-ID", "9807700", "+-ESP8266-STA-MAC", "48:3F:DA:95:A7:54", "+-ESP8266-AP-MAC", "4A:3F:DA:95:A7:54",
    "+-ESP8266-free-space", "1720320", "+-ESP8266-sketch-size", "375392",
    "+-ESP8266-sketch-md5", "f690516f5d9872b960335c43d03289d9", "+-ESP8266-chip-size", "4194304",
    "+-ESP8266-sdk-version", "2.2.2-dev(38a443e)", "+-ESP8266-mode", "sketch",  "+-ESP8266-version", "01.02.03",
    "Content-Length", "0"]
     */

    // No request logging of its own: morgan, above, is the one switch for it, and on an SD card
    // every line is a write.

    // Nodes enrol here to get their own broker credential. Deliberately not behind a session: a node
    // has no session, and this is what replaces the shared password compiled into its firmware.
    // Authenticated by the organization's enrolment secret, which grants only enrolment.
    //
    // Body is JSON, so express.json() has to have run - it is added below for /api, and this route
    // brings its own parser rather than depending on the order of the two.
    const enrolLimiter = makeRateLimiter();
    app.post('/enrol', express.json({ limit: '4kb' }), (req, res) => {
      enrol({ db, config, limiter: enrolLimiter,
              syncNode: (node, cb) => syncNode(config, node, cb),
              // So a refusal reaches the dashboard's Nodes card, which is the only way an admin
              // learns that a node exists and is asking (SECURITY.md S12).
              attempts: enrolAttempts, from: req.ip },
        req.body, (err, cred) => {
          if (!err) {
            console.log("Enrolled", cred.username, req.body.lora ? "(LoRa-capable)" : "");
            res.status(200).json(cred);
            const { org, project, nodeid } = req.body;
            formerProjects(db, org, project, nodeid, (ferr, olds) => {
              if (ferr) { return console.error("Could not look for", nodeid, "elsewhere:", ferr.message); }
              each(olds, (old, cb) => retireFormerHome(org, old, nodeid, cb), () => {});
            });
            return;
          }
          const status = {
            [ENROL.BAD_REQUEST]: 400,
            [ENROL.REFUSED]: 403,
            [ENROL.RATE_LIMITED]: 429,
            [ENROL.NEEDS_RESET]: 409,
            [ENROL.NO_PROJECT]: 404,
            [ENROL.DENIED]: 403,
            [ENROL.BROKER]: 503,
          }[err.code] || 500;
          // Every attempt is logged, successful or not: anyone holding an enrolment secret can add a
          // fictitious node, which is a far smaller privilege than the password it replaces but
          // should not be invisible.
          console.log(`Enrolment refused (${err.code || 'error'}) for`,
            `${req.body && req.body.org}/${req.body && req.body.project}/${req.body && req.body.nodeid}:`,
            err.message);
          res.status(status).json({ error: err.code || 'error', message: err.message });
        });
    });

    /*
     * What a bridged Pi may know about this server's people (SECURITY.md S11).
     *
     * Authenticated by a bearer token, one per Pi per organization, issued by
     * frugal-iot-addbridge-prod - not by a session, because there is no person here: the Pi asks
     * for itself, on a timer.
     *
     * Read-only, and scoped to the organization the token was issued for. What it returns is
     * logins, the stored password hashes and the permission rows - nothing derived from a password,
     * and no secret of this server's: the Pi authenticates logins itself and derives its own broker
     * credentials from its own user_secret.
     */
    app.get('/replica/:org', (req, res) => {
      const auth = req.get('Authorization') || '';
      const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
      bridgeForToken(db, token, (err, bridge) => {
        if (err) { return res.status(500).json({ error: err.message }); }
        // Same answer for an unknown token and for a token belonging to another organization: a
        // bridge should not be able to discover which organizations exist here.
        if (!bridge || bridge.org !== req.params.org) {
          return res.status(403).json({ error: 'Not a bridge for this organization' });
        }
        replicaFor(db, bridge.org, (rerr, payload) => {
          if (rerr) { return res.status(500).json({ error: rerr.message }); }
          noteBridgePull(db, bridge.org, bridge.site);
          res.status(200).json(payload);
        });
      });
    });

    console.log("Doing OTA updates at /ota_update from", config.server.otadir);
    app.get('/ota_update/:org/:project/:node/:attribs', (req, res) => {
      //Intentionally no login
      const version = req.headers['x-esp8266-version'] || req.headers['x-esp32-version'];
      // Note not using version - we match MD5s instead
      const currentMD5 = req.headers['x-esp8266-sketch-md5'] || req.headers['x-esp32-sketch-md5'];
      //console.log("GET: parms=", req.params, "version:", version, "md5", currentMD5);
      // sendFile insists on absolute file names or root-ed
      findMostSpecificFile(config.server.otadir, req.params.org, req.params.project, req.params.node, req.params.attribs,
        (err, path) => {
          if (err) {
            console.error(err);
            res.sendStatus(304);
          } else {
            if (path) {
              // The node's OTA slot, which an image must fit - see lib/ota-status.js
              const freeSpace = Number(req.headers['x-esp8266-free-space'] || req.headers['x-esp32-free-space']);
              stat(path, (serr, st) => {
                calculateFileMd5(path, (err, md5) => {
                  const fileSize = (!serr && st) ? st.size : 0;
                  const result = otaDecision({ fileMd5: md5, fileSize, nodeMd5: currentMD5, freeSpace });
                  console.log(req.params.node, ": found OTA file at", path, "with ", (md5 === currentMD5) ? "matching " : "different ","MD5=", md5,
                    (result === OTA.TOO_BIG) ? `- NOT SENT: ${fileSize} bytes, node has room for ${freeSpace}` : '');
                  if (db) {
                    recordOta(db, { org: req.params.org, project: req.params.project, nodeid: req.params.node,
                      result, nodeMd5: currentMD5, fileSize, freeSpace, now: Date.now() },
                      (rerr) => { if (rerr) console.error("OTA status not recorded:", rerr.message); });
                  }
                  if (result === OTA.SENT) {
                    res.sendFile(path);
                  } else {
                    res.sendStatus(304);
                  }
                });
              });
            } else { // None of the paths matched
              console.log(req.params.node, ": No OTA file for", req.url);
              res.sendStatus(304);
            }
          }
        });
    });

    // Serve Node modules at /node_modules - the libraries the web client loads, such as chart.js
    // and luxon, which it asks for by that path.
    //
    // Two places to look, because where those libraries sit depends on how the client got here:
    //  - installed with npm, they are hoisted to this directory's own node_modules alongside the
    //    client, and there is no node_modules inside the client at all;
    //  - working from a checkout of the client (whether htmldir points at it, or node_modules holds
    //    an "npm link" symlink to it), they are in that checkout's own node_modules, and npm has
    //    removed the hoisted copies as no longer needed.
    // Both are offered, the client's own first, and express falls through to the next when a file is
    // not in the one before. So neither layout needs configuring, and getting it wrong is not a
    // thing that can happen.
    // Both default to where npm puts things, so a server.yaml that says nothing about either still
    // works, and a missing setting does not turn into an obscure error from express.static
    if (!config.server.nodemodulesdir) config.server.nodemodulesdir = './node_modules';
    if (!config.server.htmldir) config.server.htmldir = './node_modules/frugal-iot-client';
    const clientNodeModules = path.join(config.server.htmldir, 'node_modules');
    console.log("Serving /node_modules from", clientNodeModules, "then", config.server.nodemodulesdir);
    const routerNM = express.Router();
    app.use('/node_modules', routerNM);
    //routerData.use('/', (req, res, next) => { console.log("NM:", req.url); next(); });
    /*
     * Revalidated, not cached for a day.
     *
     * These URLs are not versioned - "/node_modules/mqtt/dist/mqtt.esm.js" serves whatever this
     * release installed - so "immutable" was a promise the server could not keep. It means "never
     * even ask again", so a browser went on running the previous release's code for up to 24 hours
     * after an upgrade, with no way to know it was doing so. That is also why deploying to the test
     * Pi appeared to do nothing.
     *
     * Still a day - these users are often on an expensive link with poor reception, so a request
     * saved is worth more than a minute's freshness. What changes is only `immutable`, and the
     * difference between the two is exactly the one that matters here: a RELOAD revalidates a
     * max-age resource and does not revalidate an immutable one. So ordinary navigation still costs
     * no requests, while a refresh picks up a new release instead of being told not to ask for a
     * day. ETag and Last-Modified, which express.static already sends, make that a 304.
     *
     * Freshness for an installed PWA is the service worker's job, not this header's: it is
     * cache-first, its CACHE_NAME follows the release, and it fetches with cache 'reload' on
     * install, which bypasses this cache entirely.
     *
     * The complete answer is a version in the URL, which would allow a year here AND appear the
     * instant a release changed it. That needs the client's module imports to carry the version, so
     * it is not a one-line change - noted, not done.
     */
    const revalidate = { maxAge: 1000 * 60 * 60 * 24 };
    routerNM.use(
      express.static(clientNodeModules, revalidate),
      express.static(config.server.nodemodulesdir, revalidate)
    );

    openOrCreateDatabase((err, db) => {
      if (err) {
        console.error("Error opening or creating database", err);
      } else {
        loadProjectsIntoConfig((err) => {
          if (err) {
            console.error("Error loading projects into config", err);
          }
        });
        // Reload the nodes that were asking to enrol when this server last stopped, so a restart
        // does not hide them until each retries - which for a node is half an hour away.
        enrolAttempts.useDatabase(db, (err, loaded) => {
          if (err) {
            console.error("Could not read past enrolment attempts", err.message);
          } else if (loaded) {
            console.log("Enrolment attempts pending:", loaded);
          }
        });
        // app.use(express.json()); // Not needed
        app.use(express.urlencoded({ extended: true })); // Passport will not function without this
        app.set('trust proxy', 1); // trust first proxy - see note in https://www.npmjs.com/package/express-session
        // TODO-N89 note need to setup session store, defaults to memory store which is not good for production
        // TODO-N89 think about cookie timeout and add "keep me logged in on this device" option that controls it
        // The session secret signs the cookie, so a known one would let anyone mint a validly-signed
        // one. That alone is not a way in - the cookie carries only a session id and the session
        // lives server-side, so a forged one names no session - but it was the express-session
        // README's own 'keyboard cat', which is not a state to leave a server in.
        //
        // frugal-iot-init writes these, but a server upgraded from a release before that has none,
        // so anything missing is generated AND written to config.d/secrets.yaml here. Generating
        // without saving would end every session on every restart, and the symptom does not point
        // at the cause, so it would be lived with rather than fixed.
        // One enrolment secret per organization, as a list so that rotating one does not strand
        // nodes already flashed with the old value. Generated here if absent, so adding an
        // organization needs no extra step and an existing installation fixes itself.
        const enrolNames = Object.keys(config.organizations || {})
          .filter((org) => !enrolmentSecretsFor(config, org).length)
          .map((org) => `enrolment_${org}`);
        const secretsResult = ensureSecrets(config.secrets, './config.d',
          ['session_secret', 'user_secret', 'vapid_private_key', ...enrolNames]);
        config.secrets = secretsResult.secrets;   // so the rest of this run sees them
        if (secretsResult.generated.length) {
          if (secretsResult.written) {
            console.log("Generated", secretsResult.generated.join(", "),
              "and saved them to config.d/secrets.yaml");
          } else {
            console.error("Could not write config.d/secrets.yaml:", secretsResult.error);
            console.error("  Generated", secretsResult.generated.join(", "), "for this run only, so",
              "every restart will log everyone out until that file is writable.");
          }
        }
        app.use(session({
          secret: config.secrets.session_secret,
          resave: false,
          saveUninitialized: false,
          // "lax": the browser does not send the session cookie on a request made by a page on ANOTHER site
          // (a form posted from there, a hidden image, a frame), only when the user themselves navigates
          // here, e.g. by following a link. That is what stops another site acting as a logged-in
          // administrator. Not "strict", which would also drop it on a link from an email or chat, so
          // the first click on one would arrive logged out. Chrome and Edge already treat a cookie with
          // no SameSite as lax; this makes it so for every browser.
          cookie: { secure: 'auto', sameSite: 'lax' }  // TODO-N89 cant be secure: true while testing on HTTP
        }));
        // This defines he function that will be used to turn user data returned from database into object for the session
        passport.serializeUser(function(user, cb) {
          process.nextTick(function() {
            console.log("Serializing");
            // TO-ADD-REGISTRATION-FIELD
            return cb(null, {
              id: user.id,
              username: user.username,
              organization: user.organization,
              name: user.name,
              email: user.email,
              phone: user.phone,
              permissions: user.permissions,
              // The broker credential this user's browser will use, derived at login by
              // lib/dynsec-server.js. Kept in the session because that is where the rest of the
              // login's results live, and sessions are in memory - so it dies with the process and
              // is derived again at the next login. /config.json serves it from here.
              mqtt_username: user.mqtt_username,
              mqtt_password: user.mqtt_password,
              loginAt: Date.now(), // So a permission change can tell which sessions predate it
            });
          });
        });
        // Define a function that turns data extracted from the session into an object
        // This is called in call to passport.authenticate below
        passport.deserializeUser(function(user, cb) {
          process.nextTick(function() {
            //console.log("XXX14 Deserializing");
            return cb(null, user);
          });
        });
        //https://www.passportjs.org/howtos/password/

        // Check if have a session, and if so store in req.user, uses function defined in deserializeUser above
        app.use(passport.authenticate('session')); // Add user to req.user

        // End any session that predates a change to that user's permissions.
        //
        // The session carries the permissions read at login, and can_READ, can_ADMIN and the rest
        // read them from there - so without this a change takes effect only when the user next logs
        // in. Granting is merely confusing; revoking is worse, because someone whose ADMIN has been
        // taken away keeps it until their session ends.
        //
        // Rather than re-reading the table on every request to catch something this rare, note when
        // a user's permissions changed and end the sessions older than that. They log in again,
        // which is a small price for a change that happens a handful of times.
        //
        // In memory on purpose: express-session's default store keeps the sessions in this process
        // too, so the two are lost together on a restart and neither can outlive the other.
        app.use((req, res, next) => {
          const changedAt = req.user && permissionsChangedAt.get(Number(req.user.id));
          if (changedAt && (!req.user.loginAt || (changedAt > req.user.loginAt))) {
            console.log("Permissions changed for", req.user.id, "- ending the session made before it");
            // Carry on unauthenticated: a page redirects to login, /config.json answers 401 and the
            // client redirects itself
            return req.logout((err) => (err ? next(err) : next()));
          }
          next();
        });

        // ===== API Integration: Farm IoT Interoperability Standard =====
        // Its tables are in frugal-iot-createdb.sql, already run by execSqlStart above, so there is
        // nothing to initialize here (lib/database.js still exports initializeSchema for the tests).

        // Create logger client with direct reference to mqttLogger
        const loggerClient = createLoggerClient(mqttLogger);
        console.log("Created logger client for API integration");

        // Create push manager for Farm-Platform data delivery
        const pushManager = createPushManager(db, null);
        console.log("Created push manager for Farm-Platform data push");

        // Enable JSON parsing for API POST endpoints
        app.use(express.json());

        // Notifications - lib/notifications.js, docs/NOTIFICATIONS_PLAN.md. The logger's Rules decides
        // when a rule fires; this stores, delivers and serves them. Mounted before the platform API's
        // /api router so its paths are found first. VAPID's subject is how a push service reaches
        // whoever runs this server, so it is the server's own address where one is configured.
        const notifier = createNotifier({
          db, rules: mqttLogger.rules, loggerClient,
          languagesDir: path.join(config.server.htmldir, 'languages'),
          vapid: {
            privateKey: config.secrets.vapid_private_key,
            publicKey: vapidPublicKey(config.secrets.vapid_private_key),
            subject: (config.server && config.server.baseurl) || (config.email && config.email.baseurl)
              || 'https://github.com/mitra42/frugal-iot',
          },
        });
        notifier.start().catch((err) => console.error("Notifications did not start:", err.message));
        app.use('/api/notifications', createNotificationsRouter(notifier, { loggedInOrFail }));

        // Mount API routes
        const apiRouter = createAPIRouter(db, config.server.datadir, loggerClient, pushManager, { publicBase });
        app.use('/api', apiRouter);
        console.log("Mounted API routes at /api");

        // History for Grafana, by bearer token - see lib/grafana.js and docs/GRAFANA.md
        const grafana = createGrafanaRouters(db, config.server.datadir, loggerClient, { loggedInOrFail, can_READ });
        app.use('/grafana', grafana.data);
        app.use('/grafana_token', grafana.admin);
        // Each user's own tokens not tied to an organization - for MCP, see lib/tokens.js
        app.use('/tokens', createTokenRouter(db, { loggedInOrFail }));
        // A user's own Claude, asking about the readings they may see - lib/mcp.js, issue #44
        // Every tool call, one line each, read only on this machine - lib/mcp-log.js
        const mcpLog = createMcpLog(config.server.mcplog);
        startMcpLogPruning(mcpLog);
        app.use('/mcp', createMcpRouter({ db, dataDir: config.server.datadir, loggerClient, organizations: () => config.organizations || {}, log: mcpLog, publicBase }));

        // Where each organization's readings are forwarded, edited from the admin tab - lib/forwarders.js
        app.use('/forwarders', createForwardersRouter(db, mqttLogger, () => config.organizations || {}, { loggedInOrFail, can_ADMIN }, { localOpenSearch: () => config.opensearch, backfill: backfillOpenSearch, dataDir: config.server.datadir }));
        app.use('/opensearch_access', createAccessRouter(() => config.organizations || {}, { loggedInOrFail, can_READ }, () => config.opensearch));
        console.log("Mounted Grafana routes at /grafana");

        // Add API error handler
        app.use(createAPIErrorHandler()); // createAPIErrorHandler returns a function to use as error handler
        console.log("Added API error handler");

        // Start push queue processor (runs every 5 seconds)
        const pushQueueInterval = setInterval(async () => {
          try {
            const result = await pushManager.processPushQueue();
            if (result.processed > 0 || result.failed > 0) {
              console.log(`[Push Queue] ${result.message}`);
            }
          } catch (err) {
            console.error('[Push Queue] Error:', err.message);
          }
        }, 5000);

        // ===== End API Integration =====

        app.post('/login',
          (req,res,next) => {
            console.log("Trying to login with redirect to",req.body.url);
            // This is ugly, but I cannot see how to pass the URL to passport.authenticate options
            // Default the destination rather than trusting every caller to supply one - a missing
            // form field should still land somewhere, here and in the success handler below.
            const returnTo = req.body.url || '/dashboard';
            const failureQuery = new URLSearchParams({
              mode: 'signin', messagetype: 'error',
              message: 'Incorrect username or password', url: returnTo });
            const lang = langOf(returnTo);
            if (lang) { failureQuery.set('lang', lang); }
            passport.authenticate('local', {
              session: true,
              //failWithError: true,
              failureRedirect: `${loginUrl}?${failureQuery}`,
              // No successRedirect: on success passport calls next(), which counts and then redirects
              // In failure case will also be messages in the session which need clearing out TODO-N89
              //failureRedirect: `${loginUrl}?register=false&message=Incorrect+username+or+password&url=${req.body.url}`,
            })(req, res, next);
          },
          // Counted only once signed in, so failed attempts cannot pad the numbers. Not waited for.
          (req, res) => {
            const codes = parseBrowserLanguages(req.body.browserlangs);
            if (codes.length) {
              console.log("Browser languages", codes.join(','));
              countLanguages(db, config.server.htmldir, codes, (err) => {
                if (err) console.error("Could not count browser languages:", err.message);
              });
            }
            res.redirect(req.body.url || '/dashboard');
          }
        );
        app.post('/register', (req, res) => {
          console.log("username=", req.body.username); // may want to log registrations
          //console.log("password=", req.body.password);
          const username = req.body.username;
          const password = req.body.password;
          const organization = req.body.organization; //TODO-N89 should be validated and can only be "dev" without approval
          crypto.randomBytes(16, (err, salt) => {
            if (err) {
              res.status(500).send('Internal error 688' );
            } else {
              crypto.pbkdf2(password, salt, 310000, 32, 'sha256', (err, hashedPassword) => {
                if (err) {
                  res.status(500).send('Internal error 692' );
                } else {
                  // TO-ADD-REGISTRATION-FIELD
                  db.run('INSERT INTO users (username, hashed_password, salt, organization, name, email, phone) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    [username, hashedPassword, salt, organization, req.body.name, req.body.email, req.body.phone], (err) => {
                      if (err) {
                        console.log(err);
                        loginRedirect(res, { mode: 'register', messagetype: 'error',
                          message: 'Registration failed', url: req.body.url });
                      } else {
                        loginRedirect(res, { mode: 'signin', messagetype: 'info',
                          message: 'Registration successful - please login', url: req.body.url });
                      }
                    });
                }
              });
            }
          });
        });

        // ---------- Forgotten password ----------
        // Nothing is stored: the code is an HMAC over the account and a five-minute slot, so it
        // expires by arithmetic and stops working the moment the password changes. See
        // lib/resetcode.js. The mail carries both a link (a long token) and six digits to type.
        app.post('/forgotpassword', (req, res) => {
          const login = String(req.body.username || '').trim();
          const url = req.body.url;
          // The same answer whether or not the account exists, so this form cannot be used to find
          // out who has an account here.
          const sameAnswer = { mode: 'reset', messagetype: 'info', url,
            message: 'If that account exists we have emailed a reset code' };
          if (!mailConfigured()) {
            return loginRedirect(res, { mode: 'signin', messagetype: 'error', url,
              message: 'Password reset is not available on this server' });
          }
          if (!resetRateOk('send', login.toLowerCase())) {
            return loginRedirect(res, { mode: 'forgot', messagetype: 'error', url,
              message: 'Too many attempts - please wait a few minutes' });
          }
          findUserByLogin(login, (err, user) => {
            if (err) { console.error("Looking up", login, "for a password reset:", err.message); }
            if (!user || !user.email) { return loginRedirect(res, sameAnswer); }
            const { code, token } = resetCodeMake(user);
            const q = new URLSearchParams({ mode: 'reset', username: user.username, code: token });
            if (url) { q.set('url', url); }
            const link = `${publicBase(req)}${loginUrl}?${q}`;
            const text = [
              `Somebody asked to reset the Frugal IoT password for ${user.username}.`,
              ``,
              `Open this link:`,
              link,
              ``,
              `or type this code into the reset form: ${code}`,
              ``,
              `Either works for the next ten minutes at most. If it was not you, ignore this mail -`,
              `nothing has changed and nothing will until the code is used.`,
            ].join('\n');
            sendMail({ to: user.email, subject: 'Frugal IoT password reset', text }, (err) => {
              // Still the same answer: telling them the mail failed would also tell an outsider
              // that the account exists. It is logged loudly instead, because a server whose SMTP
              // is broken looks from the outside exactly like one that is working.
              if (err) { console.error("Could not send reset mail for", user.username, "-", err.message); }
              loginRedirect(res, sameAnswer);
            });
          });
        });
        app.post('/resetpassword', (req, res) => {
          const login = String(req.body.username || '').trim();
          const url = req.body.url;
          const notValid = { mode: 'reset', messagetype: 'error', url,
            message: 'That code is not valid or has expired' };
          if (!resetRateOk('check', login.toLowerCase())) {
            return loginRedirect(res, { mode: 'reset', messagetype: 'error', url,
              message: 'Too many attempts - please wait a few minutes' });
          }
          if (!req.body.password) { return loginRedirect(res, notValid); }
          findUserByLogin(login, (err, user) => {
            if (err) { console.error("Looking up", login, "to reset a password:", err.message); }
            if (!user || !resetCodeCheck(user, String(req.body.code || '').trim())) {
              return loginRedirect(res, notValid);
            }
            crypto.randomBytes(16, (err, salt) => {
              if (err) { return res.status(500).send('Internal error 1101'); }
              crypto.pbkdf2(req.body.password, salt, 310000, 32, 'sha256', (err, hashedPassword) => {
                if (err) { return res.status(500).send('Internal error 1103'); }
                db.run('UPDATE users SET hashed_password = ?, salt = ? WHERE id = ?',
                  [hashedPassword, salt, user.id], (err) => {
                    if (err) {
                      console.error("Could not reset the password for", user.username, "-", err.message);
                      return loginRedirect(res, notValid);
                    }
                    console.log("Password reset for", user.username);
                    // The broker credential is derived from the stored hash, so changing the
                    // password changes it - which is a useful property (the old one dies by
                    // itself) but only if the broker is told. They have to sign in again anyway,
                    // and that would sync it too; doing it here means the old credential stops
                    // working now rather than whenever they next appear.
                    syncUserById(db, config, user.id, () => {
                      loginRedirect(res, { mode: 'signin', messagetype: 'info', url,
                        message: 'Password reset - please sign in' });
                    });
                  });
              });
            });
          });
        });

        app.get('/config.json',
          loggedInOrFail,  // Config is only returned if user is logged in.
          (req,res) => {
            addLoggedNodesToConfig();
            let oo = unsafeCopyConfigFor(req.user);
            // TODO-N89 should check which orgs approved
            res.status(200).json(oo);
          },
        );
        app.get('/ota_list/:org',
          loggedInOrFail,
          can_OTAUPDATE_or_OTAFLASH,
          (req,res) => {
            // TODO-N89 list all OTA files for an organization
            get_ota_dirs(req.params.org, (err, dirs) => {
              if (err) {
                res.status(500).send(err.message);
              } else {
                res.status(200).json(dirs); // Strip off /firmware.bin
              }
            });
          }
        );
        // Delete an OTA file
        app.get('/ota_delete/:org/*remainingpath',
          loggedInOrFail,
          can_OTAUPDATE,
          (req,res) => {
            let dirpath = safeJoin(config.server.otadir, req.params.org, ...[].concat(req.params.remainingpath));
            if (!dirpath) {
              res.status(400).send("Bad path");
              return;
            }
            console.log("Deleting OTA file", dirpath);
            rm(dirpath, { recursive: true, force: true }, (err, unused) => {
              if (err) {
                console.error("Error deleting ota files:", dirpath, err);
                res.status(500).send(err.message);
              } else {
                get_ota_dirs(req.params.org, (err, dirs) => {
                  if (err) {
                    res.status(500).send(err.message);
                  } else {
                    res.status(200).json(dirs);
                  }
                });
              }
            });
          }
        );
        // Download an OTA binary so the client can flash it over USB (see FLASH_PLAN.md in
        // frugal-iot-client). Deliberately not /ota_update, which is unauthenticated for devices
        // and answers 304 rather than sending bytes.
        app.get('/ota_get/:org/*remainingpath',
          loggedInOrFail,
          can_OTAUPDATE_or_OTAFLASH,
          (req,res) => {
            let filepath = safeJoin(config.server.otadir, req.params.org, ...[].concat(req.params.remainingpath), 'firmware.bin');
            if (!filepath) {
              res.status(400).send("Bad path");
              return;
            }
            console.log("Sending OTA file", filepath);
            res.sendFile(filepath, {}, (err) => {
              if (err) {
                console.error("Error sending ota file:", filepath, err);
                if (!res.headersSent) res.status(404).send(err.message);
              }
            });
          }
        );
        app.get('/people_list/:org',
          loggedInOrFail,
          can_ADMIN, // Gets org from URL
          send_people_list,
        );
        app.get('/add_permission/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL
          (req,res, next) => {
            add_permission(req.query.id, req.query.capability, req.params.org, req.query.project, (err) => {
              if (err) {
                res.status(400).send(err.message);
              } else {
                next();
              }
            });
          },
          send_people_list,
        );
        app.get('/permissions_delete/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL
          (req,res, next) => {
            permissions_delete(req.query.id, req.query.capability, req.params.org, req.query.project, (err) => {
              if (err) {
                res.status(400).send(err.message);
              } else {
                next();
              }
            });
          },
          send_people_list,
        );
        app.get('/nodes_list/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL
          send_nodes_list,
        );
        /*
         * Which Pis bridge to this server, and when each last checked in.
         *
         * last_pull is stamped by lib/replica.js every time a Pi collects this organization's
         * logins, so it answers "is that Pi alive" without needing the broker at all. Whether the
         * BRIDGE itself is up is a different question, answered by the retained message the broker
         * publishes on $SYS/broker/connection/<account>/state - which the dashboard subscribes to
         * directly, since it already holds an MQTT connection. The two differ in a way worth
         * seeing: a Pi that is up with a broken bridge still pulls logins.
         */
        app.get('/bridges_list/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL
          (req, res) => {
            db.all(sqlBridgesList, [req.params.org], (err, rows) => {
              if (err) { return res.status(500).send(err.message); }
              res.json(rows.map((r) => ({ ...r, account: `bridge-${r.site}` })));
            });
          },
        );
        /*
         * Forget a node, so it can enrol again and be issued a new credential.
         *
         * The same job as frugal-iot-resetnode, for somebody who administers an organization but has
         * no shell on the server - which is most people who will need it. A node whose filesystem
         * has been erased cannot prove it is itself, and this is what says "yes, it really is".
         *
         * POST, not GET, unlike the older admin routes beside it (/add_permission,
         * /permissions_delete). Those are GETs that change things, which means a link or an image
         * tag can trigger them against anybody with a live admin session - see SEC-17. Rather than
         * add another, this one is a POST; the older ones want the same treatment together.
         */
        /*
         * Delete retained messages, on behalf of an organization's admin.
         *
         * The browser used to publish the empty payloads itself. It cannot any more - since S4 its
         * broker credential may publish to "set/" topics only - and it failed silently, because a
         * QoS 1 publish is acknowledged whether or not the broker will act on it. See
         * lib/retained.js for why widening the browser's rights is the wrong repair.
         */
        /*
         * The organization's enrolment secrets (SECURITY.md S10).
         *
         * An admin has to compile one into firmware, and until this existed only shell access could
         * read it. Its own route, never /config.json: that is served to every logged-in user, and
         * lib/config-for-user.js withholds the whole secrets section for exactly this reason.
         *
         * A list, not one value. Rotating means adding a new secret while the old is still
         * accepted, or every node already flashed with the old value and not yet enrolled is
         * stranded. So: add, reflash at leisure, then delete.
         */
        app.get('/enrolment_secret/:org',
          loggedInOrFail,
          can_ADMIN_or_OTAFLASH,  // Gets org from URL - sees only their own organization's; rotating stays ADMIN
          (req, res) => {
            const org = req.params.org;
            // Worth a line: this is the one route that hands a secret to a browser.
            console.log("Enrolment secrets read by", req.user.username, "for", org);
            res.status(200).json({
              org,
              secrets: enrolmentSecretsFor(config, org),
              // Baked into a node's build, so it must be the address nodes reach, not the proxy's
              enrol_url: `${publicBase(req)}/enrol`,
            });
          },
        );
        app.post('/enrolment_secret/:org',
          loggedInOrFail,
          can_ADMIN,
          (req, res) => {
            const org = req.params.org;
            addEnrolmentSecret('./config.d', org, enrolmentSecretsFor(config, org), (err, result) => {
              // The in-memory copy either way, so POST /enrol accepts the new secret at once; a
              // failed write means it works until the next restart, which is worth saying.
              config.secrets[`enrolment_${org}`] = result.list;
              console.log("Enrolment secret added by", req.user.username, "for", org,
                          err ? `(NOT saved: ${err.message})` : '');
              res.status(200).json({
                org, secrets: result.list, saved: !err,
                message: err
                  ? `Added, but config.d/secrets.yaml could not be written (${err.message}) - it will be gone after a restart.`
                  : 'Added. Existing secrets still work, so nodes already flashed are unaffected.',
              });
            });
          },
        );
        app.delete('/enrolment_secret/:org',
          loggedInOrFail,
          can_ADMIN,
          express.json({ limit: '4kb' }),
          (req, res) => {
            const org = req.params.org;
            const secret = (req.body && req.body.secret) || '';
            if (!secret) { return res.status(400).json({ error: 'secret is required' }); }
            removeEnrolmentSecret('./config.d', org, secret, enrolmentSecretsFor(config, org),
              (err, result) => {
                if (!result.removed) {
                  return res.status(404).json({ error: 'That is not one of this organization\'s secrets' });
                }
                config.secrets[`enrolment_${org}`] = result.list;
                console.log("Enrolment secret withdrawn by", req.user.username, "for", org,
                            err ? `(NOT saved: ${err.message})` : '');
                res.status(200).json({
                  org, secrets: result.list, saved: !err,
                  message: result.list.length
                    ? 'Withdrawn. A node flashed with it can no longer enrol.'
                    : 'Withdrawn. No secrets left, so no new node can enrol until one is added or the server restarts.',
                });
              });
          },
        );
        app.post('/retained_delete/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL - and deleteRetained checks every topic is inside it
          express.json({ limit: '512kb' }),   // a few thousand topic names
          (req, res) => {
            const topics = (req.body && req.body.topics) || [];
            deleteRetained(config, req.params.org, topics, (err, result) => {
              if (err) { return res.status(err.status || 500).json({ error: err.message }); }
              console.log("Retained messages deleted by", req.user.username, "-",
                          req.params.org, result.deleted, "topic(s)");
              res.status(200).json(result);
            });
          },
        );
        /*
         * An admin's decision about one node (SECURITY.md S12): approved, denied, or cleared.
         *
         * `denied` is the kill switch the system otherwise lacks - for a node publishing bad
         * readings. It works by taking the credential away at the BROKER, not by anything on the
         * node: the node still holds its copy, is refused, discards it after five refusals, asks to
         * enrol, and is refused again by the stored decision. Its own nodes row is forgotten too,
         * so that clearing the denial later lets it enrol normally instead of being asked to prove
         * a password it no longer has.
         */
        app.post('/node_state/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL
          express.json({ limit: '4kb' }),
          (req, res) => {
            const org = req.params.org;
            const { project, nodeid, state } = req.body || {};
            if (!nodeid || !state) {
              return res.status(400).json({ error: 'nodeid and state are required' });
            }
            if (!['approved', 'denied', 'cleared'].includes(state)) {
              return res.status(400).json({ error: 'state must be approved, denied or cleared' });
            }
            const finish = (message) => {
              console.log("Node", state, "by", req.user.username, "-", org, project || '?', nodeid);
              res.status(200).json({ org, project, nodeid, state, message });
            };
            if (state === 'cleared') {
              return clearGrant(db, org, nodeid, (err) => {
                if (err) { return res.status(500).json({ error: err.message }); }
                finish('Cleared. It may enrol again with a valid enrolment secret.');
              });
            }
            setGrant(db, { org, project, nodeid, state, by: req.user.username }, (err) => {
              if (err) { return res.status(500).json({ error: err.message }); }
              if (state === 'approved') {
                return finish('Approved. Its next request is accepted, whatever secret it presents. ' +
                              'It may take a few minutes to ask again.');
              }
              // Denied: take the credential away, and forget the node so that clearing this later
              // does not leave it unable to prove a password it has already discarded.
              forgetNode(db, org, project || '', nodeid, () => {
                dropNode(config, org, project || '', nodeid, (derr) => {
                  finish(derr
                    ? `Denied. The broker account could not be removed (${derr.message}) - run frugal-iot-rebuild-dynsec.`
                    : 'Denied. Its broker account is gone and it cannot enrol again until this is cleared.');
                });
              });
            });
          },
        );
        /*
         * Add a Pi bridge, or re-issue an existing one's credentials.
         *
         * The dashboard equivalent of frugal-iot-addbridge-prod, and it exists because that script
         * needs root: it writes the password file and edits /etc/mosquitto/aclfile. Here the
         * account and its rules go into the dynamic-security plugin, which the server can drive
         * with the credential it already holds - so an organization's admin can add a bridge
         * without anybody having a shell on this machine.
         *
         * The password is DERIVED from user_secret and the row's created_at, so nothing new is
         * stored and frugal-iot-rebuild-dynsec can recreate the account exactly. Re-running this
         * for a site that already exists moves created_at, which changes the derived password and
         * mints a new replica token - deliberately, since that is how a Pi's credentials are
         * rotated, and it revokes the old ones.
         *
         * POST because it changes things: a GET here could be triggered against a live admin
         * session by any page that can make this browser fetch a URL (SEC-17).
         */
        app.post('/bridge_add/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL - an admin may add a bridge only to their own organization
          express.json({ limit: '4kb' }),
          (req, res) => {
            const org = req.params.org;
            const site = String((req.body && req.body.site) || '').trim();
            // The site becomes a broker account name and an MQTT topic level, so keep it to what
            // is safe in both, and to what the Pi's own config can carry unquoted.
            if (!/^[a-z0-9][a-z0-9-]{0,19}$/.test(site)) {
              return res.status(400).json({ error:
                'Site must be 1-20 characters, lower-case letters, digits and hyphens, starting with a letter or digit' });
            }
            const now = Date.now();
            const token = crypto.randomBytes(32).toString('base64url');
            // Whether this re-issues a bridge that exists, because then the Pi already has a bridge
            // configuration, and the command it is given has to say --replace or it refuses
            db.get('SELECT 1 AS found FROM bridges WHERE org = ? AND site = ?', [org, site], (gerr, existing) => {
            if (gerr) { return res.status(500).json({ error: gerr.message }); }
            // credential 'derived' is what lets frugal-iot-rebuild-dynsec recreate this account,
            // and tells it apart from one authorized with addbridge-prod - see bridgesToSync
            db.run(`INSERT INTO bridges (org, site, token, created_at, credential) VALUES (?, ?, ?, ?, 'derived')
                    ON CONFLICT(org, site) DO UPDATE SET token = excluded.token,
                                                         created_at = excluded.created_at,
                                                         credential = excluded.credential`,
              [org, site, token, now], (err) => {
                if (err) { return res.status(500).json({ error: err.message }); }
                syncBridge(config, { org, site, createdAt: now }, (serr, result) => {
                  if (serr) {
                    // The row is written but the broker has no account, so the Pi could not connect.
                    // Say so plainly rather than handing over a credential that does not work.
                    return res.status(500).json({ error:
                      `The bridge was recorded but its broker account could not be created: ${serr.message}` });
                  }
                  console.log("Bridge added by", req.user.username, "-", org, site);
                  res.status(200).json({
                    site,
                    account: result.username,
                    password: result.password,
                    replica_token: token,
                    // The command to run on the Pi. Neither secret is in it on purpose: that
                    // script prompts for both precisely so they stay out of the Pi's shell history,
                    // and putting them here would undo that. Re-issuing needs --replace, which npm
                    // would swallow without the "--" ahead of it - hence the flag form there.
                    command: existing
                      ? `npx --no frugal-iot-addbridge-pi -- --org ${org} --host <this-server-fqdn> --account ${result.username} --replace`
                      : `npx --no frugal-iot-addbridge-pi ${org} <this-server-fqdn> ${result.username}`,
                  });
                });
              });
            });
          },
        );
        app.post('/node_reset/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL - an organization admin may reset only their own nodes
          express.json({ limit: '4kb' }),
          (req, res) => {
            const { project, nodeid } = req.body || {};
            if (!project || !nodeid) {
              return res.status(400).json({ error: 'project and nodeid are required' });
            }
            // Its firmware record too - the only thing a node on a shared login has here to forget
            forgetOta(db, req.params.org, nodeid, (oerr, otaChanges) => {
            forgetNode(db, req.params.org, project, nodeid, (err, changes) => {
              if (err || oerr) { return res.status(500).json({ error: (err || oerr).message }); }
              if (!changes) {
                return otaChanges
                  ? res.status(200).json({ reset: `${req.params.org}/${project}/${nodeid}`, message: 'Forgotten.' })
                  : res.status(404).json({ error: `No enrolled node ${project}/${nodeid}` });
              }
              console.log("Node reset by", req.user.username, "-", req.params.org, project, nodeid);
              // Remove the broker account too. Best effort: enrolling recreates it, and
              // frugal-iot-diagnostic reports anything left behind as drift.
              dropNode(config, req.params.org, project, nodeid, (derr) => {
                res.status(200).json({
                  reset: `${req.params.org}/${project}/${nodeid}`,
                  brokerAccountRemoved: !derr,
                  message: derr
                    ? 'Forgotten. The broker account could not be removed, which is harmless - enrolling replaces it.'
                    : 'Forgotten. The node will enrol again and be issued a new credential.',
                });
              });
            });
            });
          },
        );
        // Delete a node's address for good - docs/DELETE_PLAN.md R-2. /node_reset is recovery, and keeps it.
        app.post('/node_delete/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL
          express.json({ limit: '4kb' }),
          async (req, res) => {
            const fail = (status, message) => res.status(status).json({ error: message, message });
            const { project, nodeid } = req.body || {};
            // Each becomes one topic level, so nothing that could widen it
            if (!/^[A-Za-z0-9_.-]{1,64}$/.test(project || '') || !/^[A-Za-z0-9_.-]{1,64}$/.test(nodeid || '')) {
              return fail(400, 'project and nodeid are required');
            }
            // can_ADMIN passes an administrator of any one project of the organization
            if (!hasPermissions(req.user, req.params.org, 'ADMIN', project)) {
              return fail(403, `Not an administrator of ${project}`);
            }
            try {
              const report = await deleteNode({ db, config, mqttLogger, notifier, attempts: enrolAttempts,
                dropNode, clearRetainedUnder, localOpenSearch: () => config.opensearch },
                { org: req.params.org, project, nodeid });
              if (!report) { return fail(404, `Nothing known of ${project}/${nodeid}`); }
              console.log("Node deleted by", req.user.username, "-", report.deleted);
              res.status(200).json({ ...report, message: deleteMessage(report) });
            } catch (err) {
              console.error("Could not delete", `${req.params.org}/${project}/${nodeid}:`, err.message);
              fail(500, err.message);
            }
          },
        );
        // Delete a project and every node in it - docs/DELETE_PLAN.md R-5
        app.post('/project_delete/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL
          orgWideAdmin,
          express.json({ limit: '4kb' }),
          async (req, res) => {
            const fail = (status, message) => res.status(status).json({ error: message, message });
            const { project } = req.body || {};
            if (!/^[a-z0-9]{1,32}$/.test(project || '')) { return fail(400, 'project is required'); }
            const permissionsChanged = async (ids) => {
              for (const id of ids) {
                notePermissionsChanged(id);
                await new Promise((resolve) => syncUserById(db, config, id, () => resolve()));
              }
            };
            try {
              const report = await deleteProject({ db, config, mqttLogger, notifier, attempts: enrolAttempts,
                dropNode, clearRetainedUnder, clearRetainedUnderProject, dropProject, permissionsChanged,
                localOpenSearch: () => config.opensearch },
                { org: req.params.org, project });
              if (!report) { return fail(404, `No project ${project}`); }
              if (report.refused) { return fail(409, report.refused); }
              console.log("Project", report.stopped ? "partly deleted" : "deleted", "by", req.user.username, "-", report.deleted);
              res.status(report.stopped ? 502 : 200).json({ ...report, message: deleteProjectMessage(report) });
            } catch (err) {
              console.error("Could not delete", `${req.params.org}/${project}:`, err.message);
              fail(500, err.message);
            }
          },
        );
        app.get('/projects_list/:org',
          loggedInOrFail,
          can_ADMIN, // Gets org from URL
          send_projects_list,
        );
        app.get('/add_project/:org',
          loggedInOrFail,
          can_ADMIN,  // Gets org from URL
          (req,res, next) => {
            add_project(req.params.org, req.query.id, req.query.name, (err) => {
              if (err) {
                res.status(400).send(err.message);
              } else {
                next();
              }
            });
          },
          send_projects_list,
        );
        // Log out and go back to the login page. There was no way to do this at all before, which
        // matters more now that a permissions change ends the session and people log in again.
        app.get('/logout', (req, res, next) => {
          // With a url to come back to: without one, POST /login has no successRedirect, so on a
          // *successful* login passport calls next(), nothing else handles POST /login, and express
          // answers "Cannot POST /login" - which looks like a broken login rather than a missing
          // parameter.
          req.logout((err) => (err ? next(err) : loginRedirect(res, { url: '/dashboard' })));
        });

        //  /dashboard is served statically, to logged in users //TODO-N89 restrict orgs to those have permissions for (maybe handled via /config.org )
        const routerDashboard = express.Router();
        app.use('/dashboard', routerDashboard);
        routerDashboard.use(
          shouldIBeLoggedIn, // redirect to ./login.html if not logged in then back here
          //(req,res,next) => {console.log("XXX back to /dashboard handler for", req.url); next(); }, // Log attempt
          //(req,res,next) => {console.log("XXX", config.server.htmldir); next(); }, // Log attempt
          // Cached for a day but not immutable - see the note on routerNM above. This is the mount
          // that serves the dashboard's own code, which changes every release at the same URL.
          express.static(config.server.htmldir, revalidate) // Serve static
        );

        // Map tiles, kept here so the map works offline. Behind the login, or every server would be a
        // free proxy to OpenStreetMap. Off unless config.d/mapping.yaml turns it on.
        const mapping = config.mapping || {};
        if (mapping.cache && mapping.cache.enabled) {
          const tiles = createTileCache({ ...mapping.cache, sources: mapping.sources });
          console.log("Serving /tiles from", tiles.dir, "for", Object.keys(tiles.sources).join(", "));
          startTileHousekeeping(tiles);
          if (mapping.prefetch && mapping.prefetch.enabled) {
            startPrefetch(tiles, mapping.prefetch, () => loggerLocations(mqttLogger));
          }
          app.get('/tiles/:source/:z/:x/:y', loggedInOrFail, (req, res) => {
            const t = parseTile(req.params.z, req.params.x, req.params.y);
            if (!t) { res.sendStatus(404); return; }
            tiles.get(req.params.source, t, (err, file) => {
              if (!file) { res.sendStatus(404); return; }
              res.set('Cache-Control', 'private, max-age=86400');
              res.sendFile(path.resolve(file));
            });
          });
        }

        // Serve frugal-iot-logger data at /data but configure where to get them.
        console.log("Serving /data from", config.server.datadir);
        // Nothing ever removed old readings, so a server left running filled its disk - which on a
        // field node takes the whole machine down. This compresses days gone by and, if asked to,
        // removes the oldest ones. See lib/housekeeping.js for what the settings mean.
        startHousekeeping(config.server.datadir, config.server.housekeeping);
        //TODO-N89 should be authenticated to correct org
        const routerData = express.Router();
        app.use('/data', routerData);
        // Important that these aren't cached, or the data will not be updated.
        routerData.use(
          loggedInOrRedirect,
          // The organization for the permission check comes out of the path, and express.static
          // resolves "." and ".." afterwards - so before this, a request naming one organization
          // and reading another's file passed the check: /data/dev/../varta/x.csv was authorised as
          // "dev" and served varta's file. Percent-encoding (%2e%2e, ..%2f) did the same, and a
          // browser hides it by normalising the path itself - but curl --path-as-is, or any script
          // writing its own request, does not. Decoding and normalising here means the organization
          // checked is the one whose file express.static will actually reach.
          (req,res,next) => {
            let decoded;
            try {
              decoded = decodeURIComponent(req.path);
            } catch (e) { // A malformed escape; nothing legitimate sends one
              res.sendStatus(400);
              return;
            }
            // path.posix, not path: a URL separator is "/" whoever is running the server.
            res.locals.org = path.posix.normalize(decoded).split("/")[1];
            next(); }, //
          can_READ,
          // Nothing logged here on purpose - morgan already reports the URL and status of this same
          // request, and on an SD card each duplicated line is another write.
          // The logger holds recent readings in memory rather than writing each one to the card as
          // it arrives, so write them out before serving the files, or today's would be short of
          // the last few minutes. Reading data is rare compared with recording it, and this costs
          // nothing when there is nothing waiting.
          // The guard is for an installation whose logger predates flush() - it would rather serve
          // data a few minutes out of date than fail the request
          (req, res, next) => { if (mqttLogger.flush) { mqttLogger.flush(() => next()); } else { next(); } },
          // Readings from days gone by get compressed (see lib/housekeeping.js) but are still
          // asked for by their ".csv" name, so answer one of those with the ".csv.gz" if that is
          // what is on disk. A browser decompresses a gzip Content-Encoding itself, so the client
          // needed no change; anything that says it does not want gzip - curl, by default - gets
          // it decompressed here instead.
          (req, res, next) => {
            if (!req.path.endsWith('.csv')) { next(); return; }
            // req.path comes from the URL, so it has to be checked before being used as a path
            const wanted = path.resolve(config.server.datadir, '.' + path.normalize(req.path));
            if (!wanted.startsWith(path.resolve(config.server.datadir) + path.sep)) { next(); return; }
            access(wanted, constants.R_OK, (err) => {
              if (!err) { next(); return; } // Not compressed - serve it in the ordinary way
              access(wanted + '.gz', constants.R_OK, (err1) => {
                if (err1) { next(); return; } // Neither exists - let express.static give the 404
                res.setHeader('Content-Type', 'text/csv; charset=utf-8');
                if (req.acceptsEncodings('gzip')) {
                  res.setHeader('Content-Encoding', 'gzip');
                  createReadStream(wanted + '.gz').pipe(res);
                } else {
                  createReadStream(wanted + '.gz').pipe(createGunzip()).pipe(res);
                }
              });
            });
          },
          express.static(config.server.datadir, {immutable: false})
        );


        // OTA Uploads are multipart (multipart/form-data) from a form handled by multer
        const storage = multer.diskStorage({
          destination: function (req, file, cb) {
            if (isUnsafe([req.body.organization, req.body.project, req.body.deviceid, req.body.otakey])) {
              return cb(new Error("Parameters may not contain '/'"));
            }
            // An upload that names no organization is a different fault from one the user is not
            // allowed to make, and without this they are indistinguishable: hasPermissions can
            // never match an undefined org, so a form that fails to send the field reports itself
            // as a permission problem and sends whoever is debugging it to the permissions table.
            // Note multer fills req.body only from the parts that arrive before the file, so a
            // field the form sends *after* the file is missing here too, even though it was sent.
            if (!req.body.organization) {
              return cb(new Error("No organization sent with the upload - the form must send an 'organization' field, ahead of the file"));
            }
            // Shouldnt actually happen, as dashboard should only show compliant orgs, so this would be a hack (or bad timing)
            if (!hasPermissions(req.user, req.body.organization, "OTAUPDATE")) {
              return cb(new Error(`Permission denied to OTAUPDATE for organization '${req.body.organization}'`));
            }
            let dir;
            if (!req.body.otakey) {
              return cb(new Error("must specify either OTA key or Device ID"));
            } else {
              dir = safeJoin(config.server.otadir, req.body.organization,
                req.body.project || '+', req.body.otakey);
              if (!dir) {
                return cb(new Error("Parameters may not name a directory outside the OTA directory"));
              }
            }
            mkdir(dir, {recursive: true}, (err, unusedpath) => {
              if (err) {
                if (err) console.error("Error creating directory should not happen", dir);
                return cb(err);
              } else {
                cb(null, dir); // Pass the full dir, not the directory returned from mkdir
              }
            });
          },
          filename: function (req, file, cb) {
            if ((file.originalname !== "firmware.bin") && (!file.originalname.endsWith(".ino.bin"))) {
              // TODO-S18 not sure what case of filenames is in Windows
              return cb(new Error("Filename should be 'firmware.bin' or end in '.ino.bin'"));
            }
            //const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9)
            cb(null, "firmware.bin");
          }
        })
        //console.log("XXX END OF ELEVATABLE"); // No idea what this line meant !
        const multerupload = multer({ storage: storage });
        app.post('/ota_update',
          loggedInOrFail,
          // can_OTAUPDATE, // Dont need as multerupload -> storage checks specifically
          multerupload.single('file'), // Put file details in req.file
          (req,res,next) => {
            console.log("OTA update posted", req.file.size, "to", req.file.path);
            // /dashboard/?message=OTA binary uploaded&lang=XX
            res.redirect(adminUrl(req,"OTA binary uploaded"));
          },
        );

        // Serve private files under /private - needs authentication
        const routerPrivate = express.Router();
        app.use('/private', routerPrivate);
        routerPrivate.use(
          loggedInOrRedirect,
          //(req,res,next) => { console.log("/private handler authenticated by session for", req.url); next(); },
          // TODO-N89 should configure where /private is - maybe in frugal-iot-client
          express.static(config.server.privatedir, { immutable: true, maxAge: 1000 * 60 * 60 * 24 }));

        // Serve service worker with no-cache to allow updates
        app.get('/service-worker.js', (req, res) => {
          res.set('Cache-Control', 'no-cache');
          res.sendFile(path.resolve(config.server.publicdir, 'service-worker.js'));
        });

        // Serve favicon with caching
        app.get('/favicon.ico', (req, res) => {
          res.set('Cache-Control', 'public, max-age=86400'); // Cache for 1 day
          res.set('Content-Type', 'image/x-icon');
          res.sendFile(path.resolve(config.server.publicdir, 'favicon.ico'));
        });

        // Serve HTML files from a configurable location
        // A day, but not immutable, so a reload can pick up a new release - see the note on
        // routerNM above. Keeping it cached is what stops frugaliot.css being rechecked on every
        // component render, which would flash unstyled on a slow link.
        // This has to come AFTER all the more specific paths like /data etc
        // Default catches rest (especially "/" so should be last)
        app.use(
          express.static(config.server.publicdir, revalidate)
        );
        app.use(clientErrorHandler);
        // Now start the server
        startServer();

        // And the logger - but give it its OWN broker account first, and create that account before
        // it tries to use it.
        //
        // It used to connect as the organization itself, with readwrite over the whole topic tree,
        // which meant a confused or compromised logger could invent sensor readings. Its own account
        // is in <org>-read and <org>-write, and <org>-write is set/-only - so it can still publish
        // the platform API's device commands (which is why it needs write at all) and can no longer
        // forge a reading.
        //
        // Not fatal if the broker cannot be reached: syncLoggers reports it and hands back the
        // derived credentials anyway, and the logger connects once the broker and the account are
        // there.
        syncLoggers(config, Object.keys(config.organizations || {}), (err, creds) => {
          Object.entries(creds || {}).forEach(([org, cred]) => {
            const o = config.organizations[org];
            if (!o) return;
            // Separate field names rather than overwriting mqtt_password, so that
            // config.organizations[x].mqtt_password means the same thing in memory as it does in
            // the file it came from. Withheld from browsers - see lib/config-for-user.js.
            o.logger_userid = cred.username;
            o.logger_password = cred.password;
          });
          // Forwarders kept in the database go to the logger before it starts, so they are running when
          // the broker connects. One that cannot be read is reported and the logger starts without it.
          Promise.all(Object.keys(config.organizations || {}).map(async (org) => {
            try { await mqttLogger.setForwarders(org, await enabledConfigs(db, org, config.opensearch)); }
            catch (ferr) { console.error(`Could not load the forwarders for ${org}:`, ferr.message); }
          })).then(() => mqttLogger.start());
        });

        // On a bridged Pi, keep production's logins and permissions in step (SECURITY.md S11).
        // Does nothing unless config.d/replica.yaml says where to pull from, so a production
        // server and a standalone Pi are unaffected.
        startReplica(config, db, {
          onUser: (id) => syncUserById(db, config, id),
        });
      }
    });
  }
});


