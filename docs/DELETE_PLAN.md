# Deleting nodes and projects, and remembering when a node was last seen - plan

Status: R-2, R-3 and R-4 built (`lib/delete-node.js`, `POST /node_delete`, the 🗑 on Admin → Nodes,
`test/unit/delete-node.test.js`). R-1 built in frugal-iot-logger (`readLastSeen`/`writeLastSeen`,
`lastseenseconds` and `statedir` in `config.d/logger.yaml`). R-5 built (`lib/delete-project.js`,
`POST /project_delete`, `test/unit/delete-project.test.js`). R-7 built (the Last Seen tooltip in
`admin.js`'s `nodesTableFor`). Nothing here is left to build. Decisions are numbered R-n so code comments and later discussion can
cite them.

## Why

The dashboard's Admin → Nodes list fills up with nodes that will never report again: boards flashed
once during development, and the old address of a node that moved project before `retireFormerHome`
existed (`dev/umahpupa/esp32-ac3d7a` is one - it reports in `dev/lotus` now). There is no way to get
rid of them, and nothing to tell a node that died a year ago from one that has not reported since
this morning's restart - both read "Never seen".

Deleting a project is the next step, and it is mostly "delete each of its nodes" plus the project's
own records, so both are planned here.

## What is already here

- **Where a row in the Nodes list comes from.** The client reads `organizations.<org>.projects.<p>.nodes`
  out of `/config.json`. `addLoggedNodesToConfig()` fills that from the logger's `reportNodes()`,
  which merges two things it holds in memory:
  - `lastseen`, from `this.projects`, set by `quickdiscover()` when a node announces itself on
    `<org>/<project>`. Lost on every restart.
  - `frugal_iot/name`, `frugal_iot/description`, `ota/key`, from `currentValue`. These are retained,
    and the broker replays them when the logger subscribes - so a node that once published them
    stays in the list forever.
- **Mosquitto keeps retained messages across its own restart** (`persistence true` in the packaged
  `/etc/mosquitto/mosquitto.conf`; see `extras/mosquitto.conf`). They never expire.
  `persistent_client_expiration 14d` applies to sessions, not to retained messages.
- **`retireFormerHome(org, project, nodeid)`** (`frugal-iot-server.js`) already retires one address:
  `forgetNode` (the `nodes` row), `dropNode` (broker account), `clearRetainedUnder` (retained
  topics), then `mqttLogger.forgetNode` - after the retained messages, or the logger hears them again -
  and the node's entry in `config…nodes`.
- **`/node_reset`** is recovery, not deletion: it forgets the enrolment and OTA record so the node can
  enrol afresh, and keeps everything else.
- **`add_project`** inserts into `projects`, adds it to `config`, has the logger `watchProject` it,
  and `syncProject` adds the `<org>/<project>` announce ACL to `<org>`'s discover role.

## R-1 lastseen is persisted by the logger, in a file, at its flush

The logger owns `lastseen`, so the logger keeps it - not the server's database, which only knows
enrolled nodes and which `frugal-iot-createdb.sql` deliberately keeps free of per-reading writes.

- **One JSON file per organization**, `{ project: { nodeid: iso-date } }`, a few KB.
- **Outside `data/`**, so nothing that serves `data/` can serve it: `state/lastseen-<org>.json`
  (`statedir` in `config.d/logger.yaml`). Added to `BACKUP_PLAN.md`'s list. `lastseenseconds: 0`
  keeps it in memory only, as before.
- **Written only when something changed**, at most every `lastseenseconds` (default 3600) in
  `config.d/logger.yaml`, and once more from `catchSignals` on SIGTERM/SIGINT. Temp file and
  rename, as `housekeeping.js` does, so a power cut leaves the old file and not half a new one.
- **Read in `watchProject`**, before subscribing, so `this.projects[pid]` starts with what was known.
  A quickdiscover after that simply overwrites it.

Wear: at most 24 small rewrites a day per organization, against the thousands of CSV rows the
flush already writes. Pulling the power loses at most an hour of last-seen times, which only matters
for a node that reported in that hour and not since.

No seeding from the data files (R-1 deliberately starts empty): most of the nodes without a date are
the ones about to be deleted. A node with no record still reads "Never seen" - meaning, from now on,
"not since this was introduced", which is what the client should say (R-7).

## R-2 Deleting a node is retireFormerHome plus what a move keeps

`deleteNode(deps, {org, project, nodeid})` in `lib/delete-node.js`, used by the route below and later
by project deletion. `retireFormerHome` is left as it was: it runs unattended when a node moves, with
nobody to tell about a kept rule or a switched-off forwarder.

1. The `nodes` row (its enrolment and broker password).
2. The `node_ota` row, an **approved** `node_grants` row, and the enrolment attempt - each **only if
   recorded against this project**. They are keyed by org+nodeid and follow the board, so deleting
   the old address of a node that moved must not touch its records in the project it lives in now.
3. A **denied** grant is never removed, and the reply says it is still denied. A denial is the kill
   switch and is keyed by org+nodeid precisely so a node cannot escape it.
4. `dropNode` - the broker account. Best effort, as for `/node_reset`.
5. `clearRetainedUnder(org/project/nodeid)` - name, description, OTA key, location, settings.
6. `mqttLogger.forgetNode` - after 5. Already removes it from `this.projects`, so the next lastseen
   save (R-1) drops it too.
7. Delete from `config…nodes`.
8. Notification rules - R-4.
9. **Forwarders stored in the database**: the node's topics are removed from each topic list, and
   the logger is given the new set. One left with no topics is **switched off with its list
   unchanged**, since an empty list means "everything" to OpenSearch. A pattern such as
   `dev/lotus/+/sht/#` does not name the node and is left. Forwarders in the organization's YAML are
   read-only from the dashboard, so they are reported, to be edited there.
10. **Bridges**: if the organization has any, the reply names them - the Pi's broker has its own
   retained copy, and the bridge relays it back, so the node is deleted on the Pi too.

**Kept: the readings under `data/<org>/<project>/<nodeid>/`.** Deleting a node is housekeeping of
live state; history is cheap, already backed up, and may be wanted later. Removing it is a shell
job, and the response says so.

**A node that is still running will come back**: it announces, reports, and (if its credential is
gone) enrols again with the organization's secret. That is right for a stale entry. For a board that
must not return, Deny is the tool, and the confirm text says so in a few words.

## R-3 The route and the button

- `POST /node_delete/:org`, `{ project, nodeid }`, `loggedInOrFail`, `can_ADMIN` - the same guard as
  `/node_reset`. 404 if the server knows nothing of the node (no `nodes` row, no `reportNodes` entry,
  nothing in `config…nodes`). Returns what it did, so a partial failure (broker unreachable) is
  visible, and `message` - those facts as a few English lines (`deleteMessage`).
- Client: a 🗑 per row of the Admin → Nodes table (`nodesTableFor`, not the API tab's farm table),
  `window.confirm(getStringWith("Delete %s?", project/nodeId))`, then `refreshNodesTable()`. The
  enrolled list (`getEnrolledNodes`) refreshes too.

## R-4 Notification rules that name a deleted node

A rule's topics are in `notification_rule_topics`. A rule **all** of whose topics are under the node
is deleted with it, through the notifier's own `remove` (it also drops `rules.remove(id)` from the
logger). A rule that also names another node is **kept** and reported in the response - its author
decides; it will simply never be true while one of its readings is missing.

## R-5 Deleting a project

`deleteProject` in `lib/delete-project.js`; `POST /project_delete/:org`, `{ project }`, `can_ADMIN`
and `orgWideAdmin` - an administrator of one project may not delete it. The client asks for the
project id to be typed, not just OK - it removes every node in it.

1. **Refuse** (409) a project with no `projects` row - one from `config.d/organizations/<org>.yaml`
   would come back at the next start. (None are today.)
2. **Every node** - the union of `nodes` rows, `reportNodes()` and `config…nodes` - through
   `deleteNode` (R-2), one at a time.
3. **Stop** (502, the `projects` row kept, so it can be deleted again) if retained messages cannot
   be cleared. The logger reads the whole organization, and a node it still hears is listed in
   `/config.json` - which recreates the project there.
4. What nodes nobody listed left behind: `node_ota` rows, **approved** grants (a denial is kept, as
   in R-2) and enrolment attempts recorded against the project.
5. **Retained topics under `<org>/<project>`** - `clearRetainedUnderProject`, which refuses anything
   but one project name.
6. **Notification rules** with this `project` - all of them (`notifier.removeForProject`). A rule
   in another project that reads one of its nodes is kept and reported, as in R-4.
7. **Permissions** rows with this `project`. Treated as a revocation: each user's session is ended
   and their broker account synced, as `permissions_delete` does.
8. **`api_farms`** rows for it, reported - a Farm-Platform loses a mapping.
9. **Forwarders**, as in R-2, for every topic under `<org>/<project>` - which here includes patterns
   such as `dev/lotus/+/sht/#`.
10. **Broker** (`dropProject`, after 7 so the users have left its groups): the `<org>/<project>`
   announce ACL from `<org>-discover`, then the project's read/write groups and roles, one command at
   a time, carrying on past "not found". `frugal-iot-rebuild-dynsec` only adds, so it cannot be left
   to that. Reported, not fatal.
11. **Logger**: `unwatchProject` - unsubscribe from `<org>/<project>`, forget its values and
   last-seen times.
12. **`projects` row, last**, then `config.organizations[org].projects[project]`.

Kept, as for a node: `data/<org>/<project>/`. Not touched: Grafana dashboards and OpenSearch indices
(outside this server), and the client's per-project card layout in `localStorage`, which is harmless.

Client: a 🗑 on each row of the Admin → Projects list, shown only to an administrator of the whole
organization. Deleting the project the page is showing alerts the reply and reloads the dashboard,
which returns to the organization (`restoreLastPlace` checks the project still exists); deleting
another refreshes the list and `server_config`.

## R-6 Order of building

1. R-2 + R-3 + R-4: delete one node, from the Nodes table. Clears the backlog of dev boards.
2. R-1: persisted lastseen.
3. R-5: delete a project.

## R-7 What "Never seen" says

Once R-1 exists, a node with no date has not announced since persistence began. The admin table keeps
the words "Never seen" - short (`terse UI`), and true from the server's point of view - and a
tooltip says "Not since the server began recording it". The card's `STATUS_TEXT.never` in the client
is a different thing (no message in this browser session) and is not changed.

## Open questions

- The server's replies are English only, as `/node_state`'s and `/node_reset`'s are.
