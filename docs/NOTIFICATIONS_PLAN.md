 # Notifications - plan

Status: phase 1 built and tested in each repo: the logger's rules module (`frugal-iot-logger/rules.js`);
the server side - tables, `/api/notifications`, VAPID, delivery, the log, and the service worker's
`push`/`notificationclick`; and the client (`frugal-iot-client/notifications.js`) - rules on the data
tree, the form on a device's back, the project's Notifications card, `?card=`, and the Network card's
tap. Tried on Chrome on macOS: saving, the confirmation, rules firing as a room heats, and a click
opening the card. macOS can block Chrome's notifications while Chrome reports them allowed - only
Send test shows that. Not yet: a phone (Android Chrome, an installed PWA on iOS).

Phase 2 (N-11 to N-15) built and tested in the server and client; not yet tried in a browser.

Decisions are numbered N-n so code comments and later discussion can cite them.

## Why

Today you only find out that a tank is low or a greenhouse is too hot by opening the dashboard. The
card UI design (`frugal-iot-client/docs/CARDS_UX.md`) lists alerts and notifications as deferred.

## What is already here

- **A service worker at scope `/`** (`public/service-worker.js`) and `public/manifest.json`. Web Push
  needs exactly that; it has `install`, `activate` and `fetch` handlers today, and needs `push` and
  `notificationclick`.
- **The logger sees every reading**, runs in this process (`frugal-iot-server.js:154`), keeps the
  current value of every topic in `currentValue`, and already knows which deliveries are retained
  replays (it declines to log them) - which N-5 relies on.
- **`notification_queue` and `lib/farm-platform-push.js`** are a different thing - pushing to external
  farm platforms, never reviewed. Nothing here uses them (N-9).

## N-1 A rule is not a field's max/min

A field's `max`/`min` are UX constraints - the range a sensor can read, what a gauge or slider spans
(0-100 for a percentage). A warning point is a different number ("tell me below 10"), and often there
is more than one per field. So rules are their own objects, with their own limits, and never read
`max`/`min`.

The MCP tools used to say the opposite, and `summarize_field` defaulted to a node's max as its
threshold. Fixed on this branch: `describe_node` reports `display_range`, and `summarize_field` only
measures time beyond a threshold it is given. Once rules exist, the limits in a node's rules are what
MCP could offer as thresholds.

## N-2 A rule is a structured tree, never code

The meaning needs to grow beyond one comparison, for example:

```
(dev/lotus/esp32-1234/sht/temperature > 20) and (dev/lotus/esp32-abcd/tank/level < 10)
```

It is stored as **JSON** and evaluated by a small interpreter in the logger - not a JavaScript
expression, even one only the back end writes. The database is restored from backups
(`BACKUP_PLAN.md`), edited by hand in an emergency, and might one day be imported from another server;
anything that turns a stored string into code makes each of those a way to run code on the server. An
interpreter for the grammar below is a few dozen lines and needs no sandbox.

### The grammar

Every node is `{op, args}`, and there are two kinds: a **value** (a number) and a **condition** (true or
false). A rule is a condition.

| Kind | Node | Meaning |
| --- | --- | --- |
| value | `3` | a constant |
| value | `{topic: "dev/lotus/esp32-1234/sht/temperature"}` | the latest reading |
| value | `{op: "+" \| "-" \| "*" \| "/", args: [v, v]}` | arithmetic |
| condition | `{op: ">" \| "<" \| ">=" \| "<=" \| "==" \| "!=", args: [v, v], hysteresis?}` | compare two values |
| condition | `{op: "and" \| "or", args: [c, ...]}`, `{op: "not", args: [c]}` | combine |
| condition | `{op: "stale", topic, seconds}` | no reading for that long - the device has gone quiet (N-5) |
| condition | `{op: "for", args: [c], seconds}` | `c` has held continuously that long - one spike does not alert |

So the example above is:

```json
{ "op": "and", "args": [
  { "op": ">", "args": [{ "topic": "dev/lotus/esp32-1234/sht/temperature" }, 20], "hysteresis": 1 },
  { "op": "<", "args": [{ "topic": "dev/lotus/esp32-abcd/tank/level" }, 10] }
] }
```

and "inside is more than 3 degrees warmer than outside" is:

```json
{ "op": ">", "args": [
  { "topic": "dev/lotus/esp32-1234/sht/temperature" },
  { "op": "+", "args": [{ "topic": "dev/lotus/esp32-abcd/sht/temperature" }, 3] }
] }
```

Rules for the interpreter:

- **A missing reading is unknown, not false**, and so is anything computed from it. `and`/`or` use
  three values (false `and` unknown is false; true `or` unknown is true), and a rule that is unknown
  neither fires nor clears. A device that has never reported cannot raise an alarm, and one that goes
  quiet is what `stale` is for.
- **The server validates every write** against the grammar - kinds in the right places, known ops,
  topics the author may read (N-7) - and bounds its size (depth, number of topics) so evaluation stays
  cheap. It never stores anything it has not validated; the client sends nothing but this JSON.
- Later, if wanted: `min`, `max`, `abs`, rate of change, time of day. Each is a new op, so old rules keep
  their meaning.

### Showing a rule as text

Both ends turn a rule into text, for different purposes:

- **The client**, for the card and the editor: it has `usableName` for every topic, so
  `Tank level < 10 and Temperature > 20` reads in the names people already see.
- **The server**, for a notification's text when the rule has no label of its own (N-8a): from the
  schema's names, through the logger's `schemaModule`.

## N-3 Evaluated in the logger, delivered by the server

- **`frugal-iot-logger`** gets a rules module with no database and no network: given rules and the
  stream of readings, it emits `fired` and `cleared`. It indexes rules by the topics they mention, so a
  reading only re-evaluates the rules that read it, and a timer (once a minute is enough) re-evaluates
  rules with `stale` or `for`. Testable with no server, the way the client's data tree is.
- **`frugal-iot-server`** owns everything with a user in it: the rules in SQLite, who may make and see
  them (N-7), push subscriptions, the channels (N-8), and the log of what fired (N-9). It loads rules
  into the logger at startup and on every change.

This keeps the logger usable on its own, as it is now.

## N-4 Notify on the change, not the state

A rule fires when it goes from false to true, and not again until it has gone false and back.
Around that:

- **Hysteresis** per comparison, as in the node's `controlhysteresis`: `level < 10` with hysteresis 1
  fires below 10 and clears above 11, so a level hovering at 10 does not alert every reading.
- **Cooldown** per rule (default 1 hour): a rule that clears and fires again inside it is logged but
  not sent.
- **Cleared** is sent only if the rule asks for it ("tell me when it's back").

People turn notifications off the first time they are noisy, so these defaults matter more than any
feature.

## N-5 A restart is not an event; creating a rule is

- **A retained delivery never fires a rule.** The logger already knows when a delivery is the broker
  replaying its store rather than a node reporting; such a value updates what the rule reads but
  cannot cause a transition. Only a live reading can.
- **A rule's state survives a restart**, read back from its last `fired` or `cleared` in
  `notification_log`. So a rule that fired before the restart and is still true does not fire again,
  and one that became true while the server was down fires on the first live reading.
- **`stale`** counts as true only once the server has been up longer than the rule's `seconds` - right
  after a restart nothing has reported yet.
- **Saving a rule sends a confirmation**: "Notification added: Soil dry and tank almost empty", with
  "- true now" if it is. That is not noise, since the person just asked for it, and it is the first
  test that notifications reach them at all - which is exactly what fails when a browser's permission
  is off (N-6b).

## N-6 Edited on the back of a card

Rules belong with the device they watch, so they start on the card's back.

- **On the device's back**: the rules that mention this device, each as its label or its text, with a
  mark while it is true and when it last fired; and a simple form - a reading of this device,
  above/below, a value, a label - with Save. This covers most rules.
- **ADVANCED opens the project's back on a Notifications section** with this rule at the top and
  selected - the same move as the OTA list's ⚡ opening the Flash section (`frugaliot:flashfile`). That
  section lists the rules this user receives in the project and is where hysteresis, cooldown, `for`,
  "tell me when it clears", and compound rules (a second condition, perhaps on another device, picked
  like `mqtt-choosetopic`) are edited. For an ADMIN it lists every rule in the project (N-7).
- A compound rule shows on the back of **each** card it mentions, so it is found from either device.
- The card's front shows a small mark while one of its rules is true.

As built in phase 1: hysteresis and "tell me when it clears" are on the device's form after all -
hysteresis as the control's own `± [ ]`, inline, because a card's back folds nothing away but its
Advanced (`CARDS_UX.md` 3.3) and a second fold failed that test. Cooldown stays at its default. The
ADVANCED link waits for phase 2, when the Notifications section has compound rules to edit; for now
that section lists the rules (each device a link to its card), this person's browsers, and Test.

**A form with Save, not live widgets.** The simple rule has the shape of `controlhysteresis` - reading,
greater/less, limit, hysteresis - and its text can follow that control's summary. But the control's
widgets are `MqttTransmitter`s that publish each change as it is made, while a rule is validated and
saved as a whole. So it is a small light-DOM form that POSTs to the API; reusing the hysteresis UI
means reusing its layout and summary, not its elements.

### N-6a The server's rules do not live in the node's topics

Tempting: let the rule publish `dev/lotus/esp32-1234/set/notify1/limit` so the existing widgets work
unchanged. But the node owns its `set/` subtree - it subscribes to it, retains it, and would see a
module it does not have - and MQTT ACLs say who may write a topic, not who may be told about it. So:

- Rules are saved through a **REST API at `/api/notifications`**, checked against N-7.
- The client keeps them on the data tree - `projectMt.notifications`, fetched with the project, and a
  `nodeMt.notifications` getter for the rules that mention that node - so a card reads resolved values
  and does not walk anything (the client's own rule).
- The card front's "true now" mark needs the state to reach an open page. To start, fetch on load and
  when a push arrives (the service worker can `postMessage` to open pages); live updates without a push
  are a phase 2 question.

### N-6b Enabling notifications is per browser, not per card

Push permission belongs to a browser on a device. The first time someone saves a rule, the browser
asks; after that, the Notifications section lists the browsers that receive this user's
notifications, with a Test button and a way to remove one. iOS only offers push to an installed PWA,
so on an iPhone that place says "Add to Home Screen first" instead of asking.

**Quiet hours are the phone's job.** Do Not Disturb / Focus on iOS, Android, macOS and Windows silences
web push like any app's notifications - delivered to the notification centre, without sound. So the
server keeps no quiet hours; each person sets them per device, which is where they already do. The
flip side: a web notification cannot break through Do Not Disturb (iOS critical alerts are for
native apps only). On Android an installed PWA appears as an app, so it can probably be allowed
through Do Not Disturb - to check. An alarm that must wake someone may be a reason for a later
channel (N-8).

## N-7 Who may do what

**Rules and subscribers are separate**: a rule belongs to a project, and a list of subscribers says who
hears it. Creating a rule on a card makes a project rule and subscribes its author.

Phase 1:

- Anyone with **READ** on every project a rule's topics are in may create it, and is its only
  subscriber. No WRITE is needed - it changes nothing anyone else receives.
- A rule's author, or an **ADMIN** on the project, may edit or delete it.
- An ADMIN sees every rule in the project with its subscribers' names, and may add another person as a
  subscriber - rather than duplicating the rule, so an edit reaches everyone on it. They need READ on
  every project the rule reads.
- Delivery re-checks READ when sending, not only when the rule was made - a user who loses access
  stops receiving, without anyone remembering to delete their rules.
- No new capability: READ, and ADMIN for managing other people's.

Phase 2 (N-12): anyone with READ sees the project's rules and may subscribe or unsubscribe themselves.

Cross-project rules are allowed within one organization. Not across organizations.

A rule whose device has left the project stays, shown in the admin list as "device not in project"
with a Delete button; it cannot fire, since nothing reports to it.

## N-8 Channels are adapters

One event - rule, label, value(s), time, the card to open - and a channel per way of delivering it.

| Channel | Phase | Notes |
| --- | --- | --- |
| **Web Push** | 1 | `web-push` npm library; VAPID keys in `config.d/secrets.yaml` (a backup item - losing them invalidates every subscription). Laptop Chrome/Edge/Firefox/Safari, Android, iOS 16.4+ installed PWA only. Not in-app browsers. |
| **Telegram bot** | 3 | Free, no template approval; the cheapest way to prove the adapter. |
| **WhatsApp** | 3 | Cloud API or Twilio. Verified business number; alerts start conversations, so they must use **pre-approved templates** (`{{1}} on {{2}} is {{3}}`), paid per message per country. Needs phone numbers with recorded consent. |
| **SMS** | later | Paid, but reaches phones with no data plan. |
| **Email** | later | Good for a daily digest rather than alarms. |

### N-8a A rule has a label, in its author's words

A rule's text - `soil/humidity < 10 and tank/level < 3` - is for whoever wrote it. The person woken by
it needs "Soil dry and tank almost empty". So each rule has an editable **label**, which is the
notification's title, the rule's name on the card, and the `{{1}}` of a WhatsApp template. This
matters most for low-literacy users, who are a target: the label is short, in their language, in their
words. It is never translated - it is already in the language its author chose.

The rest of a message - the values, "cleared", "Notification added" - is built at send time in the
recipient's language, with the same per-language files the client uses
(`frugal-iot-client/docs/LANGUAGES_PLAN.md`). With no label, the title is the rule's text (N-2).

An icon per rule, picked from a short list, may help as much as the label does - phase 2.

### N-8b Opening the right card

Clicking a notification opens the dashboard on that card. The client has no URL for that today;
`frugaliot:cardopen` does it from inside the page, so it needs a query parameter
(`/dashboard/?organization=…&project=…&card=…`) that fires it - `card`, not `node`, because the
wrapper already reads `node` as "show only this device". While there: tapping a device in the project's
Network card should open that card too - the same event, from inside the page.

## N-9 Tables

```
notification_rules        id, org, project, owner_id, definition JSON, label, enabled, cooldown_s,
                          notify_cleared, created_at, updated_at
notification_rule_topics  rule_id, topic_path        -- which cards show it; which projects N-7 checks
notification_subscribers  rule_id, user_id, channel  -- who hears it
push_subscriptions        id, user_id, endpoint UNIQUE, p256dh, auth, user_agent, created_at,
                          last_ok, last_error        -- one per browser; deleted when the push service says 410
notification_log          id, rule_id, event ('fired' | 'cleared' | 'suppressed' | 'added'),
                          values JSON, at, sent, failed
```

`notification_log` is the history a card shows ("last fired Tuesday 14:02"), each rule's state across a
restart (N-5), and the first place to look when someone says they did not get an alert. Pruned after
90 days, like `logs/mcp/` - keeping each rule's latest `fired`/`cleared` however old.

The existing `notification_queue` is farm-platform's; when `farm-platform-push.js` is reviewed it
should be renamed to say so.

## N-10 Not here: the server acting on devices

A rule shaped like the hysteresis control raises the obvious next step: give it an `out` that is
wired, so the server switches a pump. That is server-side automation, and it changes what happens when
the server or the link is down - a node's own control keeps working offline, a server's does not.
Worth its own plan; nothing in this one should rule it out.

## Phases

1. **One device, one person, Web Push.**
   - Logger: rules module - values, comparisons, `and/or/not`, `stale`; three-valued; hysteresis,
     cooldown; retained deliveries never fire; state loaded from outside (N-2, N-4, N-5). Tests.
   - Server: tables, `/api/notifications` (rules, subscribe a browser, test), VAPID, delivery with READ
     re-check, `notification_log`, the confirmation on save, text from a rule with no label.
   - Service worker: `push` and `notificationclick`, `postMessage` to open pages; bump `CACHE_NAME`.
   - Client: rules on the data tree; the simple form and list on a device's back; enabling push; the
     Notifications section (this user's rules and browsers, Test); the `?card=` link and the Network
     card's tap.
2. **Compound rules and sharing.** Cross-device conditions and arithmetic in the Notifications
   section, `for`, ADMIN's view with subscribers, the card front's mark, live state, icons.
3. **Other channels.** Telegram, then WhatsApp; the user's phone number and consent; message templates
   per language.

## Phase 2 in detail

The logger already evaluates the whole grammar, including `for` and arithmetic, and the server already
validates it; phase 2 is almost all editing and showing.

### N-11 The editor, on the project's Notifications card

One editor, which edits every rule - the device's form stays for the simple case. A rule in it is:

```
Notify me when  [all of ▾]                                   all of = and, any of = or
  [Hot Office ▾][Temperature ▾]  [above ▾]  [ 28 ]  ± [ 1 ]        🗑
  [any of ▾]                                                       🗑
     [Tank ▾][Level ▾]           [below ▾]  [ 10 ]  ± [   ]        🗑
     [Hot Office ▾][Battery ▾]   [below ▾]  [ 3.3 ]  ± [   ]       🗑
     + condition
  + condition
For at least [ 5 ] min                          blank = at once (`for`)
Label [ Too hot and tank low ]   Icon [🔥▾]
[x] Also when it clears    Not again within [ 60 ] min (cooldown)    [x] On
[Save] [Cancel]
```

- **A condition** is a reading compared with a value. The value is a number, or another reading
  plus or minus a number (`inside > outside + 3`). That covers the grammar's useful cases; the device
  and reading pickers are the project's devices and each one's `notifiableTopics`.
- **A condition can instead be "no reading from [device] for [n] min"** (`stale`) - the device has
  gone quiet - picked from the comparison's ▾.
- **Nested all/any.** The ▾ that starts a condition - a device, or "no reading from" - also offers
  "all of" and "any of", which turn that row into a group of its own, indented, with its own
  "+ condition". So `(temp > 28) and (tank empty or battery flat)` is the sketch above. The
  grammar's limit (8 deep, 50 nodes) is far beyond what fits on a phone. A rule the editor cannot
  show - `not`, other arithmetic - is listed and can be deleted, but not edited; nothing in the UI
  makes one.
- **"On"** is `enabled`: a rule paused without losing it.
- The device's form gets **Advanced**, which opens this editor with what the form holds, and a
  compound rule's ✎ on a device's back opens it on that rule - `frugaliot:ruleedit {ruleId}`, the
  same move as OTA's ⚡ to Flash (N-6). The device's form no longer needs to grow.

### N-12 ADMIN adds and removes people

On the Notifications card an ADMIN's rule shows "Sent to: Ann, Raj ✕" and a person picker. The
picker lists the people with READ on every project the rule reads (N-7) - the server answers that,
since only it knows the users. A rule with nobody on it stays, for an ADMIN to delete or reuse.

**Anyone with READ sees the project's rules and may add or remove themselves** - "Send to me" /
"Stop sending to me" on each rule - but nobody else. This is N-7's "later", brought into phase 2: the
list on the Notifications card becomes every rule in the project for everyone, not only the ones
they hear, and a rule on a device's back shows to all who can read that device.

- `GET /api/notifications/:id/people` - candidates, ADMIN only.
- `POST /api/notifications/:id/subscribers {user_id}`, `DELETE /api/notifications/:id/subscribers/:userId`
  - ADMIN for anyone, anyone with READ on everything the rule reads for themselves.
- Subscribers' names stay ADMIN-only; everyone else sees only whether they themselves are on it.
- A person added is not sent the "Notification added" confirmation - it is not their rule, and it
  would be the first they hear of it from an alarm they did not ask for. They see it on the card.

### N-13 The mark on a card's front

While any of a device's rules is true, its front and its summary show 🔔 among the status chips,
with the rules' names as its title; tapping it turns the card to its back. From `nodeMt`
(a getter, `activeNotifications`), like every chip.

### N-14 Live state: a refresh button, not polling

The page asks the server for its project's rules only when it has a reason: when the project
opens, after this page saves or deletes one, when a push reaches this browser (the service worker
tells the page - one request per notification, not per MQTT message), and when someone presses
**⟳** beside the Notifications heading. No polling, so a page left open by many people costs
nothing. The cost: a rule this browser is not sent can show a stale ● until ⟳ or a reload.

Not chosen: publishing rule state on MQTT shows every rule's label to anyone who can read the
project's topics; Server-Sent Events add a long-lived connection per page.

### N-15 Icons

A rule may have an icon from a fixed list - 🌡️ 💧 🌱 🔥 ❄️ ☀️ 🔋 📶 🚰 ⚠️ 🔔 - shown before its label
on the cards and at the start of the notification's title. An emoji, not an image: a notification's
`icon` must be an image URL and is the app's own on most phones, so the title is where it shows.
The server checks it is in the list. `notification_rules.icon`, added by `lib/schema-columns.js`.

As built: the device's form sends a rule it cannot show - another device's reading, an icon, a
cooldown or "On" changed - to the editor too, so saving the form never drops what the editor set.
"Send to me" asks this browser's permission, as saving does.

On/off readings - a relay's "on", a control's "out" - are offered after the numbers, as "Is on" /
"Is off" with no number or hysteresis. Stored as `> 0.5` / `< 0.5` (the logger keeps on/off as 1/0),
so the rule grammar is unchanged; the server's text reads "Relay is off". Of the on/off topics a
device is told rather than reports, only "on" is offered: the others are settings, like a control's
"Greater Than".

### N-16 Not in phase 2

The rule's text in the recipient's language (the joining words are English - N-2's server text);
other channels (phase 3).

## Open questions

- Whether an installed Android PWA can be let through Do Not Disturb, and so whether an "alarm" channel
  is needed sooner (N-6b).
- Live "true now" on an open page without a push (N-6a) - a ⟳ button (N-14).
