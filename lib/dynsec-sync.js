/*
 * Making the broker match the database, and reporting where it does not.
 *
 * Both directions come from lib/dynsec-plan.js, so "apply" and "check" cannot disagree about what
 * the answer should be - which is what makes "the database is the source of truth and dynsec can be
 * rebuilt from it" a fact rather than a claim.
 */

import { desiredRolesAndGroups, groupsForUser, groupsForNode, groupsForLogger,
         derivePassword, deriveLoggerPassword, deriveOrgAdminPassword, deriveBridgePassword, names } from './dynsec-plan.js';

// ---- reading the database -------------------------------------------------------------------
// Every (org, project) any permission row mentions, plus every organization in the config, so an
// organization with no permissions yet still gets its groups.
export function readScopes(db, configOrgs, cb) {
  db.all('SELECT DISTINCT org, project FROM permissions', [], (err, rows) => {
    if (err) return cb(err);
    const seen = new Set();
    const scopes = [];
    const add = (org, project) => {
      const k = `${org} ${project || ''}`;
      if (!seen.has(k)) { seen.add(k); scopes.push({ org, project: project || '' }); }
    };
    for (const org of configOrgs || []) add(org, '');
    for (const r of rows) add(r.org, r.project);
    cb(null, scopes);
  });
}

// The id-0 "everyone" rows: what anybody, logged in or not, may read.
export function readPublics(db, cb) {
  db.all("SELECT org, project FROM permissions WHERE id = 0 AND capability = 'READ'", [], (err, rows) =>
    err ? cb(err) : cb(null, rows.map((r) => ({ org: r.org, project: r.project || '' }))));
}

// The organization's registered projects. Used for two things that must agree: which project topics
// a node may announce on, and which projects enrolment will accept.
export function readProjects(db, cb) {
  db.all('SELECT org, id AS project FROM projects', [], (err, rows) =>
    err ? cb(err) : cb(null, rows.map((r) => ({ org: r.org, project: r.project }))));
}

// A user's effective rows - the same "or id = 0" the session itself uses, so the broker and the web
// side can never disagree about what somebody has.
export function readUserRows(db, id, cb) {
  db.all('SELECT capability, org, project FROM permissions WHERE id = ? or id = 0', [id], cb);
}

// ---- applying -------------------------------------------------------------------------------
/*
 * Create every role and group the plan calls for, and set their ACLs. Idempotent: re-running is how
 * the rebuild tool works, and how a release that adds a rule delivers it.
 */
export function applyRolesAndGroups(dynsec, scopes, publics, projects, bridges, cb) {
  const { roles, groups } = desiredRolesAndGroups(scopes, publics, projects, bridges);
  const create = [];
  const acls = [];
  for (const [rolename, list] of Object.entries(roles)) {
    create.push({ command: 'createRole', rolename });
    for (const a of list) {
      acls.push({ command: 'addRoleACL', rolename, acltype: a.acltype, topic: a.topic,
                  priority: 0, allow: !!a.allow });
    }
  }
  for (const groupname of Object.keys(groups)) create.push({ command: 'createGroup', groupname });

  const links = [];
  for (const [groupname, g] of Object.entries(groups)) {
    for (const rolename of g.roles) links.push({ command: 'addGroupRole', groupname, rolename });
  }
  // Unauthenticated connections land in the public group, so an embedded page needs no credential.
  links.push({ command: 'setAnonymousGroup', groupname: names.publicGroup });

  dynsec.idempotent(create, (err) => {
    if (err) return cb(err);
    dynsec.idempotent(acls, (err2) => {
      if (err2) return cb(err2);
      dynsec.idempotent(links, cb);
    });
  });
}

/*
 * One user: make sure the client exists, its password is the derived one, and its group membership
 * matches its permissions - adding and REMOVING, because a revoked permission has to take effect.
 */
export function applyUser(dynsec, { username, hashedPassword, rows, userSecret }, cb) {
  const want = groupsForUser(rows);
  const password = derivePassword(userSecret, username, hashedPassword);
  // The broker account is "user/<login>", never the bare login - see names.userClient for why.
  const client_id = names.userClient(username);
  dynsec.idempotent([{ command: 'createClient', username: client_id, password }], (err) => {
    if (err) return cb(err);
    dynsec.getClient(client_id, (err2, client) => {
      if (err2) return cb(err2);
      const haveGroups = ((client && client.groups) || []).map((g) => g.groupname || g);
      const haveRoles = ((client && client.roles) || []).map((r) => r.rolename || r);
      const cmds = [{ command: 'setClientPassword', username: client_id, password }];
      for (const g of want.groups) {
        if (!haveGroups.includes(g)) cmds.push({ command: 'addGroupClient', groupname: g, username: client_id });
      }
      for (const g of haveGroups) {
        if (!want.groups.includes(g) && g !== names.publicGroup) {
          cmds.push({ command: 'removeGroupClient', groupname: g, username: client_id });
        }
      }
      // Only roles the client does not already have. Re-adding one answers "Internal error", which
      // says nothing about what is wrong and is not distinguishable from a real failure - the same
      // wording mosquitto_ctrl gets, so it is the plugin's, not ours. Reading the client first and
      // sending only what is missing avoids having to interpret it at all.
      for (const r of want.roles) {
        if (!haveRoles.includes(r)) cmds.push({ command: 'addClientRole', username: client_id, rolename: r });
      }
      dynsec.idempotent(cmds, (err3) => cb(err3, { username: client_id, password, groups: want.groups }));
    });
  });
}

// One node. Its password is random and stored in the database, not derived - a node keeps its copy
// in LittleFS and cannot recompute anything (SECURITY-REVIEW.md section 9).
export function applyNode(dynsec, { org, project, nodeid, password, lora }, cb) {
  const username = names.nodeClient(org, project, nodeid);
  const groups = groupsForNode(org, project, { lora });
  dynsec.idempotent([{ command: 'createClient', username, password }], (err) => {
    if (err) return cb(err);
    const cmds = [{ command: 'setClientPassword', username, password }];
    for (const g of groups) cmds.push({ command: 'addGroupClient', groupname: g, username });
    dynsec.idempotent(cmds, (err2) => cb(err2, { username, groups }));
  });
}

/*
 * The logger's account for one organization. Its password is derived, so this is safe to re-run and
 * the server can compute the same value to hand the logger at startup.
 */
export function applyLogger(dynsec, { org, userSecret }, cb) {
  const username = names.loggerClient(org);
  const password = deriveLoggerPassword(userSecret, org);
  const groups = groupsForLogger(org);
  dynsec.idempotent([{ command: 'createClient', username, password }], (err) => {
    if (err) return cb(err);
    dynsec.getClient(username, (err2, client) => {
      if (err2) return cb(err2);
      const have = ((client && client.groups) || []).map((g) => g.groupname || g);
      const cmds = [{ command: 'setClientPassword', username, password }];
      for (const g of groups) {
        if (!have.includes(g)) cmds.push({ command: 'addGroupClient', groupname: g, username });
      }
      dynsec.idempotent(cmds, (err3) => cb(err3, { username, password, groups }));
    });
  });
}

/*
 * The server's administrative account for one organization. Given the clear role DIRECTLY rather
 * than through a group, so there is no group anything else could be added to by mistake.
 */
export function applyOrgAdmin(dynsec, { org, userSecret }, cb) {
  const username = names.orgAdminClient(org);
  const password = deriveOrgAdminPassword(userSecret, org);
  const role = names.clearRole(org);
  dynsec.idempotent([{ command: 'createClient', username, password }], (err) => {
    if (err) return cb(err);
    dynsec.getClient(username, (err2, client) => {
      if (err2) return cb(err2);
      const haveRoles = ((client && client.roles) || []).map((r) => r.rolename || r);
      const cmds = [{ command: 'setClientPassword', username, password }];
      if (!haveRoles.includes(role)) cmds.push({ command: 'addClientRole', username, rolename: role });
      dynsec.idempotent(cmds, (err3) => cb(err3, { username, password }));
    });
  });
}

/*
 * One Pi bridge's broker account.
 *
 * Its role is attached DIRECTLY rather than through a group, like the org admin's, because the role
 * names this one account in its state rule - a group would invite a second bridge being put in it,
 * which would let each publish the other's connection state.
 *
 * Nothing here needs root, which is the point: addbridge-prod.zsh had to run mosquitto_passwd and
 * edit /etc/mosquitto/aclfile, so only someone with a shell on the server could add a bridge.
 */
export function applyBridge(dynsec, { org, site, createdAt, userSecret }, cb) {
  const username = names.bridgeClient(site);
  const password = deriveBridgePassword(userSecret, site, createdAt);
  const role = names.bridgeRole(site);
  dynsec.idempotent([{ command: 'createClient', username, password }], (err) => {
    if (err) return cb(err);
    dynsec.getClient(username, (err2, client) => {
      if (err2) return cb(err2);
      const haveRoles = ((client && client.roles) || []).map((r) => r.rolename || r);
      const cmds = [{ command: 'setClientPassword', username, password }];
      if (!haveRoles.includes(role)) cmds.push({ command: 'addClientRole', username, rolename: role });
      dynsec.idempotent(cmds, (err3) => cb(err3, { username, password, org }));
    });
  });
}

export function removeBridge(dynsec, site, cb) {
  dynsec.raw([{ command: 'deleteClient', username: names.bridgeClient(site) },
              { command: 'deleteRole', rolename: names.bridgeRole(site) }], (err) => cb(err));
}

/*
 * A deleted project (DELETE_PLAN.md R-5): its announce rule, and the roles and groups a
 * project-scoped permission made. One command at a time, as any of them may never have existed -
 * a batch fails as a whole on the first "not found". Groups before roles, so no group is left
 * pointing at a deleted role.
 */
export function removeProject(dynsec, { org, project }, cb) {
  const commands = [
    { command: 'removeRoleACL', rolename: names.discoverRole(org), acltype: 'publishClientSend', topic: `${org}/${project}` },
    { command: 'deleteGroup', groupname: names.readGroup(org, project) },
    { command: 'deleteGroup', groupname: names.writeGroup(org, project) },
    { command: 'deleteRole', rolename: names.readRole(org, project) },
    { command: 'deleteRole', rolename: names.writeRole(org, project) },
  ];
  const next = (i) => {
    if (i >= commands.length) return cb(null);
    dynsec.raw([commands[i]], (err) => {
      if (err && !/not found/i.test(err.message)) return cb(err);
      next(i + 1);
    });
  };
  next(0);
}

export function removeUser(dynsec, username, cb) {
  dynsec.raw([{ command: 'deleteClient', username: names.userClient(username) }], (err) => {
    if (err && /not found/i.test(err.message)) return cb(null);
    cb(err);
  });
}

// ---- checking -------------------------------------------------------------------------------
/*
 * What differs between the database and the broker, changing nothing. This is what
 * frugal-iot-rebuild-dynsec --check reports and what scripts/diagnostic.zsh calls: reporting drift
 * is useful more often than repairing it.
 */
export function checkRolesAndGroups(dynsec, scopes, publics, projects, bridges, cb) {
  const { roles, groups } = desiredRolesAndGroups(scopes, publics, projects);
  const differences = [];
  dynsec.listRoles((err, haveRoles) => {
    if (err) return cb(err);
    for (const r of Object.keys(roles)) {
      if (!haveRoles.includes(r)) differences.push(`role missing: ${r}`);
    }
    // A role existing is not enough: <org>-discover is created empty with its organization and
    // gains a rule per registered project, so it existed while missing the very rule that let a
    // new project's nodes announce - and this said "matches" while the dashboard showed no devices.
    const present = Object.keys(roles).filter((r) => haveRoles.includes(r) && roles[r].length);
    dynsec.raw(present.map((rolename) => ({ command: 'getRole', rolename })), (errR, responses) => {
      if (errR) return cb(errR);
      const acls = {};
      for (const r of responses || []) {
        if (r && r.data && r.data.role) acls[r.data.role.rolename] = r.data.role.acls || [];
      }
      present.forEach((rolename) => {
        const have = acls[rolename] || [];
        for (const a of roles[rolename]) {
          if (!have.some((h) => h.acltype === a.acltype && h.topic === a.topic && !!h.allow === !!a.allow)) {
            differences.push(`rule missing: ${rolename} ${a.allow ? 'allow' : 'deny'} ${a.acltype} ${a.topic}`);
          }
        }
      });
      checkGroups();
    });
  });
  function checkGroups() {
    dynsec.listGroups((err2, haveGroups) => {
      if (err2) return cb(err2);
      for (const g of Object.keys(groups)) {
        if (!haveGroups.includes(g)) differences.push(`group missing: ${g}`);
      }
      dynsec.getAnonymousGroup((err3, anon) => {
        // Not an error if the plugin will not say - only report a definite mismatch
        if (!err3 && anon !== names.publicGroup) {
          differences.push(`anonymous group is ${anon || '(unset)'}, expected ${names.publicGroup}`);
        }
        cb(null, differences);
      });
    });
  }
}
