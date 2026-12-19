-- Schema for the Frugal IoT server's user database (frugal-iot.db)
--
-- Run by the server at every startup (execSqlStart in frugal-iot-server.js), so any tables added
-- here since a database was first created get created on the next restart.
--
-- Can also be run by hand, e.g. before scripts/addorganization.zsh on a new installation:
--   sqlite3 frugal-iot.db < frugal-iot-createdb.sql
--
-- Everything here must be CREATE ... IF NOT EXISTS - it runs against existing databases.

-- TODO check on size of fields hashed_password and salt
-- TO-ADD-REGISTRATION-FIELD
CREATE TABLE IF NOT EXISTS `users` (
  `id` INTEGER PRIMARY KEY AUTOINCREMENT,
  `username` TEXT UNIQUE,
  `hashed_password` BLOB,
  `salt` BLOB '',
  `organization` varchar(20) NOT NULL DEFAULT '',
  `name` TEXT,
  `email` TEXT,
  `phone` TEXT
);
-- `project` scopes a permission to one project of an organization. Empty string means the whole
-- organization, which is how every row created before this column existed behaves.
--
-- NOT NULL DEFAULT '' rather than nullable, and that matters: SQLite treats NULLs as DISTINCT in a
-- UNIQUE constraint, so with a nullable column `(2,'READ','dev',NULL)` could be inserted twice and
-- the constraint that used to prevent duplicate organization-wide rows would silently stop working.
-- An empty string compares equal to itself, so uniqueness holds. It also keeps the queries simple:
-- `project = ?` everywhere, never `IS NULL`.
CREATE TABLE IF NOT EXISTS `permissions` (
  `id` INTEGER NOT NULL,
  `capability` TEXT NOT NULL,
  `org` TEXT NOT NULL,
  `project` TEXT NOT NULL DEFAULT '',
  UNIQUE(`id`, `capability`, `org`, `project`)
);
-- One row per node that has enrolled, holding the broker credential it was issued.
--
-- The password is stored, not derived: a node keeps its copy in LittleFS and cannot recompute
-- anything, so deriving it from a secret would mean that losing the secret strands the whole fleet.
-- Storing it here is also what makes "the database is the source of truth, and dynsec can be
-- rebuilt from it" true for nodes as well as users.
--
-- No last_seen column on purpose: the logger already tracks that in memory and serves it through
-- reportNodes(), and writing it here would be a database write per reading - the SD-card wear the
-- logger's own buffering exists to avoid.
--
-- `lora` records whether the firmware was built with LoRaMesher, declared at enrolment. It decides
-- whether the node joins <org>-gateways, which grants the broader publish a gateway cannot avoid
-- needing (it republishes other nodes' readings under its own account). Scoped by what the build
-- can do rather than by what it is doing at the time, because any node that sees WiFi can promote
-- itself to gateway at runtime.
CREATE TABLE IF NOT EXISTS `nodes` (
  `org` TEXT NOT NULL,
  `project` TEXT NOT NULL,
  `nodeid` TEXT NOT NULL,
  `password` TEXT NOT NULL,
  `lora` INTEGER NOT NULL DEFAULT 0,
  `enrolled_at` INTEGER NOT NULL,
  UNIQUE(`org`, `project`, `nodeid`)
);

-- A Pi authorised to bridge into this server, and the token it pulls users with (SECURITY.md S11).
--
-- A bridge relays topics, not accounts, so a person who logs into this server has no account on the
-- Pi's broker. GET /replica/:org lets the Pi fetch the logins and permissions for the organizations
-- it hosts, so the same people can log in there - including when this server is unreachable, which
-- is the reason the Pi exists.
--
-- Nothing derived from a password travels: the Pi authenticates the login itself against the
-- replicated hash and derives its own broker credential from its own user_secret, so the two
-- brokers issue different passwords for the same person and neither secret is shared.
--
-- One token per Pi per organization, so one site can be revoked without disturbing another. The
-- token is a bearer credential for reading that organization's logins - not for changing anything.
CREATE TABLE IF NOT EXISTS `bridges` (
  `org` TEXT NOT NULL,
  `site` TEXT NOT NULL,
  `token` TEXT NOT NULL,
  `created_at` INTEGER NOT NULL,
  `last_pull` INTEGER,
  -- Where the bridge's broker password lives, and so whether frugal-iot-rebuild-dynsec may set it:
  -- 'derived' (issued by the dashboard), 'password_file' (frugal-iot-addbridge-prod), or NULL for a
  -- row from before this was recorded. See bridgesToSync in lib/dynsec-plan.js. Added after the
  -- table first shipped, so lib/schema-columns.js adds it to an existing database.
  `credential` TEXT,
  UNIQUE(`org`, `site`)
);

-- Where an organization's readings are forwarded to (OpenSearch, Google Sheets), added from the
-- dashboard's admin tab - see lib/forwarders.js. They are in addition to any "forwarders:" in the
-- organization's YAML file, which stays as it is and is shown there read-only.
--
-- `config` is JSON in the same form as a YAML entry, minus "type". It includes passwords and API
-- keys, in the clear, as the YAML file does: this database is not served and is backed up with the
-- rest of the server, and the dashboard is only ever told THAT a secret is set, never its value.
CREATE TABLE IF NOT EXISTS `forwarders` (
  `id` INTEGER PRIMARY KEY AUTOINCREMENT,
  `org` TEXT NOT NULL,
  `type` TEXT NOT NULL,
  `name` TEXT NOT NULL,
  `enabled` INTEGER NOT NULL DEFAULT 1,
  `config` TEXT NOT NULL,
  `created_at` INTEGER NOT NULL,
  `updated_at` INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS `forwarders_org` ON `forwarders` (`org`);

-- A token a program uses to act as a user - Grafana reading history, Claude through /mcp, a
-- Farm-Platform calling the API. See lib/tokens.js, which is the only code that reads this table.
--
-- Only a SHA-256 of the token is kept, so a copy of this database does not hand out working
-- credentials - the token itself is shown once, when it is issued. It is 32 random bytes, which is
-- why a plain hash is enough and no salt or slow hash is needed. One token per name, so one can be
-- revoked without disturbing another; issuing a name again replaces its token.
--
-- `org` is '' for a token not tied to one organization (MCP), not NULL, for the reason given for
-- permissions.project above: NULLs are distinct in a UNIQUE constraint.
--
-- Grafana's tokens were in a table of their own, grafana_tokens, until this replaced it;
-- migrateTokens in lib/tokens.js moves an old database's rows here.
CREATE TABLE IF NOT EXISTS `api_tokens` (
  `id` INTEGER PRIMARY KEY AUTOINCREMENT,
  `purpose` TEXT NOT NULL,           -- grafana, mcp, platform
  `org` TEXT NOT NULL DEFAULT '',
  `user_id` INTEGER NOT NULL,        -- whose permissions it acts with, as they are when it is used
  `name` TEXT NOT NULL,
  `token_hash` TEXT NOT NULL UNIQUE,
  `created_at` INTEGER NOT NULL,
  `last_used` INTEGER,               -- Approximate - only rewritten if more than an hour old, to spare the SD card
  UNIQUE(`purpose`, `org`, `user_id`, `name`)
);

-- An admin's decision about one node, for the Enrolled column on the dashboard's Nodes card
-- (SECURITY.md S12). Two states are worth storing:
--
--   approved  the next enrolment request from this node id is accepted whatever secret it presents,
--             and without having to prove it holds a credential - for a node whose secret was
--             withdrawn, or that was flashed with none, and which cannot be reached physically.
--             Consumed on use, so an approval admits one node once.
--   denied    its broker account is deleted and enrolment is refused - the kill switch for a node
--             publishing bad readings.
--
-- Keyed by (org, nodeid), NOT by project: a node states its own project, so keying on it would let
-- a denied node return by claiming a different one.
--
-- Persisted, because a restart must not un-deny a node. So is node_attempts below, for a
-- different reason - see the note there.
CREATE TABLE IF NOT EXISTS `node_grants` (
  `org` TEXT NOT NULL,
  `project` TEXT NOT NULL DEFAULT '',
  `nodeid` TEXT NOT NULL,
  `state` TEXT NOT NULL,
  `created_by` TEXT NOT NULL DEFAULT '',
  `created_at` INTEGER NOT NULL,
  UNIQUE(`org`, `nodeid`)
);

CREATE TABLE IF NOT EXISTS `projects` (
  `org` TEXT NOT NULL,
  `id` TEXT NOT NULL,
  `name` TEXT NOT NULL,
  UNIQUE(`org`, `id`)
);
CREATE TABLE IF NOT EXISTS `api_platforms` (
 `id` INTEGER PRIMARY KEY AUTOINCREMENT,
 `name` TEXT UNIQUE NOT NULL, -- name of platform e.g. 'Lite Farm'
 `userid` INTEGER, -- Userid of Farm platform on Frugal-IoT
 `base_url` TEXT, -- For pushing to platform (in farm-platform-push.js)
 `auth_token` TEXT, -- This is auth_token for Frugal-IoT to authenticate to Farm platform when pushing
 `cookie_name` TEXT, -- Name of auth token for Frugal-IoT -> Farm Platform
 FOREIGN KEY(`userid`) REFERENCES `users(id)`
);
-- Note its possible for a farm on a platform to refer to more than one project on Frugal IoT
-- in which case there will be more than one record here with same platform_id+farm_id
CREATE TABLE IF NOT EXISTS `api_farms` (
  `id` INTEGER PRIMARY KEY AUTOINCREMENT,
  `platform_id` INTEGER, -- index into api_platforms
  `farm_id` TEXT NOT NULL, -- reference on the other platform
  `org` TEXT NOT NULL, -- if of org in Frugal IoT
  `project` TEXT NOT NULL, -- id of project in Frugal IoT
  FOREIGN KEY(`platform_id`) REFERENCES `api_platforms(id)`
);

-- ==== Tables for the Farm IoT Interoperability Standard (see API.md) ====
-- These were previously created by initializeSchema() in lib/database.js, which now runs this file.
-- TODO-API farm_platforms overlaps with api_platforms above, and users_farm_platform needs reviewing
-- TODO-API-AUTH may need to edit farm_platforms once authentication is figured out
CREATE TABLE IF NOT EXISTS farm_platforms (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT UNIQUE NOT NULL,
  base_url TEXT NOT NULL, -- For pushing to platform (in farm-platform-push.js)
  auth_token TEXT NOT NULL, -- This is auth_token for Frugal-IoT to authenticate to Farm platform when pushing
  cookie_name TEXT NOT NULL, -- Name of auth token for Frugal-IoT -> Farm Platform
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
);
-- Users registered with Farm Platforms
CREATE TABLE IF NOT EXISTS users_farm_platform (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  farm_platform_user_id TEXT NOT NULL,
  farm_platform_id TEXT NOT NULL,
  device_platform_user_id TEXT NOT NULL,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  UNIQUE(farm_platform_user_id, farm_platform_id),
  FOREIGN KEY(farm_platform_id) REFERENCES farm_platforms(name)
);
-- TODO-API registerDeviceToUser() in lib/database.js reads and writes a device_farm_mappings table
-- that nothing creates - either add it here or drop that function.
-- Data push queue
CREATE TABLE IF NOT EXISTS data_push_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  farm_platform_id TEXT NOT NULL,
  senml_packet TEXT NOT NULL,
  retry_count INTEGER DEFAULT 0,
  last_retry DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(farm_platform_id) REFERENCES farm_platforms(name)
);
-- Notification queue
CREATE TABLE IF NOT EXISTS notification_queue (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  farm_platform_id TEXT NOT NULL,
  notification_packet TEXT NOT NULL,
  retry_count INTEGER DEFAULT 0,
  last_retry DATETIME,
  created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY(farm_platform_id) REFERENCES farm_platforms(name)
);

-- Two users every server needs, with the ids the rest of the code assumes.
-- OR IGNORE so re-running this leaves existing rows - in particular the real row 1 - untouched.
--
-- id 0 "everyone": not an account anyone logs in as. Permission rows with id 0 apply to every
-- logged-in user (see "or id = 0" in the server's LocalStrategy), and this row supplies the name
-- shown for them by sqlPeopleList in the permission-management UI.
--
-- id 1: this server's superuser, which addorganization.zsh grants ADMIN on every organization
-- it creates. Seeded with no password, so it cannot be logged into until one is set:
--   scripts/setpassword.zsh superuser <password>
-- Seeding it also reserves id 1, so the first real account created gets id 2 rather than
-- silently becoming the superuser.
INSERT OR IGNORE INTO `users` (`id`, `username`, `name`, `organization`) VALUES (0, 'everyone', 'Everyone', '');
INSERT OR IGNORE INTO `users` (`id`, `username`, `name`, `organization`) VALUES (1, 'superuser', 'Superuser', '');

-- Every node that asked to enrol and was refused, for the Nodes card on the dashboard.
--
-- This is the ONLY way an administrator learns that a node exists: a node id is not discoverable
-- from the server, so a node nobody can reach physically can only announce itself by asking and
-- being refused. The rows are therefore UNTRUSTED - anyone can make an id appear by attempting
-- enrolment - so each keeps when it asked, from where, and why it was refused, for an administrator
-- to recognise rather than to trust.
--
-- Persisted, although it was in memory first and the reasoning for that was not wrong: the nodes
-- table has no last_seen column because that would be a database write per reading. But an
-- enrolment attempt is not a reading. It is capped by the rate limiter at 20 per organization per
-- hour, repeats from one node are throttled to one write a minute, and a rate-limited request is
-- not written at all - so the write rate here is a few rows an hour, not one per reading.
--
-- What losing them on a restart cost was the thing this table exists to give: a node retries only
-- every half hour, so a server restart made a node that was asking invisible for up to thirty
-- minutes, which is indistinguishable from a node that is not asking at all. That is precisely the
-- case an administrator is trying to diagnose.
--
-- Keyed by (org, nodeid) like node_grants, and for the same reason: a node states its own project,
-- so keying on it would let one node occupy several rows by varying what it claims.
CREATE TABLE IF NOT EXISTS `node_attempts` (
  `org` TEXT NOT NULL,
  `project` TEXT NOT NULL DEFAULT '',
  `nodeid` TEXT NOT NULL,
  `reason` TEXT NOT NULL DEFAULT '',
  `from_addr` TEXT NOT NULL DEFAULT '',
  `at` INTEGER NOT NULL,
  `count` INTEGER NOT NULL DEFAULT 1,
  UNIQUE(`org`, `nodeid`)
);

-- Which languages browsers ask for, counted at each sign-in, to choose what to translate next - see
-- lib/language-requests.js. Codes only: nothing records who asked.
CREATE TABLE IF NOT EXISTS `language_requests` (
  `code` TEXT PRIMARY KEY, -- lower-case, as the browser sent it: hi-in, pt-br
  `count` INTEGER NOT NULL,
  `last_seen` INTEGER NOT NULL,
  `supported` INTEGER NOT NULL -- 1 if the client had a file for it at the last count
);

-- Each node's latest firmware update outcome, for the Nodes card - see lib/ota-status.js. Written
-- only when it changes, so a node checking hourly with nothing new costs no write. Keyed by
-- (org, nodeid) like node_attempts, as a node states its own project; untrusted like it too.
CREATE TABLE IF NOT EXISTS `node_ota` (
  `org` TEXT NOT NULL,
  `project` TEXT NOT NULL DEFAULT '',
  `nodeid` TEXT NOT NULL,
  `md5` TEXT NOT NULL DEFAULT '',  -- what the node said it runs
  `result` TEXT NOT NULL,          -- current, sent or too_big
  `offered_size` INTEGER,          -- bytes of the file it would be offered
  `free_space` INTEGER,            -- bytes its OTA slot takes, as it said; NULL if it did not
  `changed_at` INTEGER NOT NULL,   -- when any of these last changed
  `updated_at` INTEGER,            -- when it was first seen running new firmware
  UNIQUE(`org`, `nodeid`)
);

-- Notifications - see docs/NOTIFICATIONS_PLAN.md and lib/notifications.js. A rule belongs to a
-- project; its subscribers are who hear it. `definition` is JSON in the grammar of N-2, never code,
-- and nothing is written here that frugal-iot-logger's validateRule has not accepted.
CREATE TABLE IF NOT EXISTS `notification_rules` (
  `id` INTEGER PRIMARY KEY AUTOINCREMENT,
  `org` TEXT NOT NULL,
  `project` TEXT NOT NULL,
  `owner_id` INTEGER NOT NULL,
  `definition` TEXT NOT NULL,
  `label` TEXT NOT NULL DEFAULT '',          -- the author's words, never translated (N-8a)
  `enabled` INTEGER NOT NULL DEFAULT 1,
  `cooldown_s` INTEGER NOT NULL DEFAULT 3600,
  `notify_cleared` INTEGER NOT NULL DEFAULT 0,
  `icon` TEXT NOT NULL DEFAULT '',           -- one of ICONS in lib/notifications.js (N-15)
  `created_at` INTEGER NOT NULL,
  `updated_at` INTEGER NOT NULL
);
-- Which cards show a rule, and which projects its READ check covers
CREATE TABLE IF NOT EXISTS `notification_rule_topics` (
  `rule_id` INTEGER NOT NULL,
  `topic_path` TEXT NOT NULL,
  PRIMARY KEY (`rule_id`, `topic_path`)
);
CREATE INDEX IF NOT EXISTS `notification_rule_topics_topic` ON `notification_rule_topics` (`topic_path`);
CREATE TABLE IF NOT EXISTS `notification_subscribers` (
  `rule_id` INTEGER NOT NULL,
  `user_id` INTEGER NOT NULL,
  `channel` TEXT NOT NULL DEFAULT 'webpush',
  PRIMARY KEY (`rule_id`, `user_id`, `channel`)
);
-- One row per browser that has turned notifications on. Deleted when the push service says it has
-- gone (404/410). `language` is the page's, at the time, so a message is in what that screen reads.
CREATE TABLE IF NOT EXISTS `push_subscriptions` (
  `id` INTEGER PRIMARY KEY AUTOINCREMENT,
  `user_id` INTEGER NOT NULL,
  `endpoint` TEXT NOT NULL UNIQUE,
  `p256dh` TEXT NOT NULL,
  `auth` TEXT NOT NULL,
  `language` TEXT NOT NULL DEFAULT 'en',
  `user_agent` TEXT NOT NULL DEFAULT '',
  `created_at` INTEGER NOT NULL,
  `last_ok` INTEGER,
  `last_error` TEXT
);
-- What each rule did. Also each rule's state across a restart (N-5): `active` is the rule's state
-- after the event, and the latest row is read back at startup.
CREATE TABLE IF NOT EXISTS `notification_log` (
  `id` INTEGER PRIMARY KEY AUTOINCREMENT,
  `rule_id` INTEGER NOT NULL,
  `event` TEXT NOT NULL,                     -- added, fired, cleared, suppressed
  `active` INTEGER NOT NULL,
  `readings` TEXT NOT NULL DEFAULT '{}',     -- JSON, topic -> value at the time
  `at` INTEGER NOT NULL,
  `sent` INTEGER NOT NULL DEFAULT 0,
  `failed` INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS `notification_log_rule` ON `notification_log` (`rule_id`, `at`);
