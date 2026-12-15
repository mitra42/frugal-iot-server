# Notifications - plan

Status: plan, nothing built yet. Spans three repos: the rule engine goes in **frugal-iot-logger**, storage,
permissions and delivery in **frugal-iot-server**, and the editing UI in **frugal-iot-client** (the
back of a card). WhatsApp and other channels come later, behind the same engine (Phase 3).

Decisions are numbered N-n so code comments and later discussion can cite them.

## Why

Today you only find out that a tank is low or a greenhouse is too hot by opening the dashboard. The
card UI design (`frugal-iot-client/docs/CARDS_UX.md`) lists alerts and notifications as deferred.

## What is already here

- **A service worker at scope `/`** (`public/service-worker.js`) and `public/manifest.json`. Web Push
  needs exactly that; it has `install`, `activate` and `fetch` handlers today, and needs `push` and
  `notificationclick`.
- **The logger sees every reading**, runs in this process (`frugal-iot-server.js:154`), and keeps the
  current value of every topic in `currentValue`, parameters included.
- **`notification_queue` and `lib/farm-platform-push.js`** are a different thing - pushing to external
  farm platforms, never reviewed. Nothing here reuses them; the new tables get names that cannot be
  confused with them (N-9).

## N-1 A rule is not a field's max/min

A field's `max`/`min` are UX constraints - the range a sensor can read, what a gauge or slider spans
(0-100 for a percentage). A warning point is a different number ("tell me below 10"), and often there
is more than one per field. So rules are their own objects, with their own limits, and never read
`max`/`min`.

**Flagged, not part of this plan:** `lib/mcp.js:75` tells Claude the opposite - that `max`/`min` are
"configured thresholds" and "too high means above that configured max", and `summarize_field` uses
them as the default threshold (`lib/mcp.js:292`). If N-1 is right, the MCP wording, and
`logger-client.js:237`, want correcting. Once rules exist, a rule's limit is what MCP should offer as
a threshold instead.

Mitra: Please fix this. 

## N-2 A rule is a structured tree, never code

The meaning needs to grow beyond one comparison, for example:

```
(dev/lotus/esp32-1234/sht/temperature > 20) and (dev/lotus/esp32-abcd/tank/level < 10)
```

It is stored as **JSON**, and evaluated by a small interpreter in the logger:

```json
{ "and": [
  { "topic": "dev/lotus/esp32-1234/sht/temperature", "op": ">", "value": 20, "hysteresis": 1 },
  { "topic": "dev/lotus/esp32-abcd/tank/level",      "op": "<", "value": 10 }
] }
```

Not a JavaScript expression, even one only the back end writes. The database is restored from
backups (`BACKUP_PLAN.md`), edited by hand in an emergency, and might one day be imported from
another server; anything that turns a stored string into code makes each of those a way to run code
on the server. An interpreter for the grammar below is a few dozen lines, and needs no sandbox.

The grammar, to start:

| Node | Meaning |
| --- | --- |
| `{topic, op, value, hysteresis?}` | compare a reading with a constant; `op` is `>` `<` `>=` `<=` `==` `!=` |
| `{topic, op, topic2}` | compare two readings (inside vs outside temperature) |
| `{stale: topic, seconds}` | no reading for that long - the device has gone quiet (N-5) |
| `{and: [...]}`, `{or: [...]}`, `{not: x}` | combine |
| `{for: x, seconds}` | `x` has held continuously for that long - stops one spike from alerting |

The server validates a rule against this grammar (and against N-7) on every write, and turns it into
text for display (`Tank level < 10 and Temperature > 20`), using each topic's name. The client never
sends anything but this JSON; the server never stores anything it has not validated.

Mitra: If the client understands the JSON, then it can probably turn it into text as it has things like `usableName`

Later, if needed: arithmetic (`a - b > 5`), rate of change, time of day. Each is a new node type, so
old rules keep their meaning.

Mitra: lets think about the json and the grammar. For example could have { topic, op='+', constant or value} then combine them as eg 
```
{ and: [
	{ topic: 'foo', op '>', expr: { topic, op='+', value: 3 } } }
]}
```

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

## N-5 A restart is not an event

At startup the broker replays retained values, and the logger restarts with no rule state. The first
evaluation of each rule after a restart **sets its state without firing** - otherwise every restart
sends every alarm that happens to be true. 

Mitra: agreed, note that we know when a state is replayed, the logger already uses that to avoid logging.  Maybe never trigger a rule based on a replayed state. 

The same holds for a rule just created or edited: if it is
already true, say so in the UI ("this is true now") rather than sending a notification.

Mitra: I think its useful to send a notification if true at setup, its not noise then, its confirmation.  I also think its useful to have a way to test notification capability - especially if it can get blocked by permissions. Maybe a notification saying "Rule has been added: xxxxx "

`stale` needs the same care: right after a restart, nothing has reported yet. A device counts as
stale only once the server has been up longer than the rule's `seconds`.

## N-6 Edited on the back of a card

Rules belong with the device they watch, so they are edited on the card's back - not in the admin
tab, and not in a separate notifications page.

- **Simple, on the back**: a reading of this device, above/below, a value, and who hears (me / everyone
  on the project). This covers most rules.
- **Under ADVANCED**: hysteresis, cooldown, `for`, "tell me when it clears", and compound rules - a
  second condition, possibly on another device, picked with something like `mqtt-choosetopic`.
- A compound rule shows on the back of **each** card it mentions, so it is found from either device.
- The card's front can show a small mark while one of its rules is true.
  
Mitra: Agree on all, I think it reasonable that "ADVANCED" could open the admin tab with all rules for that user (in this project). With the new rule at the top and selected (if selection is relevant)? 

**The first version looks like the hysteresis control.** `controlhysteresis` already has the shape of
a simple rule - `now`, `greater`, `limit`, `hysteresis`, `out` - and its summary already reads as one
(`MqttTopicGroupControlHysteresis.summaryText`). A server-side "notify" control with the same fields
lets the card reuse that UI and its summary, with "notify" where `out` would drive a relay. The
difference is that its settings go to the server, not the node (N-6a).

Mitra: Agreed, whichever makes most sense from a code perspective - reusing this UI or building new. 

### N-6a The server's control does not live in the node's topics

Tempting: let the notify control publish `dev/lotus/esp32-1234/set/notify1/limit` so the existing
widgets work unchanged. But the node owns its `set/` subtree - it subscribes to it, retains it, and
would see a module it does not have - and MQTT ACLs say who may write a topic, not who may be told
about it. So:

- The rule is saved through a **REST API** (`/api/rules`), checked against N-7.

  Mitra: Lets call it `/api/notifications` 

- The client puts the server's rules into the data tree as groups on the node they mention, so the  card renders them like any other group and the widgets edit them; a change goes to the API instead  of being published. Where exactly that switch lives is the client's main design question
  (`renderMaybeWired` is the one place widgets decide between input and display).

### N-6b Enabling notifications is per browser, not per card

Push permission belongs to a browser on a device. The first time someone makes a rule that notifies
them, the browser asks; after that, a project-level or user-level place lists the devices
that receive notifications and lets them turn one off or send a test. iOS only offers push to an
installed PWA, so on an iPhone that place says "Add to Home Screen first" instead of asking.

## N-7 Who may do what

- A rule that notifies **only its author** needs READ on every project its topics are in.
- A rule that notifies **everyone on a project** needs WRITE on that project - it changes what other people receive.
  
  Mitra: For now, only allow users to setup rules for themself.  Maybe a user with Admin should see the Advanced Rules list with names of who gets them and ability to send to another person (probably by duplicating the rule?)

- Anyone with READ on a project may subscribe to its project-wide rules, and unsubscribe themselves.
  
  Mitra: This is a slightly different design, where rules exist and then there is a list of subscribers, I think I prefer that .... in which case for normal users, creating a rule on a card adds a new project-wide rule, and subscribes themselves to it. 
  
- Delivery re-checks READ when sending, not only when the rule was made - a user who loses access stops receiving, without anyone remembering to delete their rules.
- Possibly a new capability (`NOTIFY`, as `MCP` is one) so an organization can turn the whole thing off. Open question.

Cross-project rules are allowed within one organization, subject to the above. Not across
organizations.

## N-8 Channels are adapters

One event - rule, value(s), time, the card to open - and a channel per way of delivering it.

| Channel | Phase | Notes |
| --- | --- | --- |
| **Web Push** | 1 | `web-push` npm library; VAPID keys in `config.d/secrets.yaml` (a backup item - losing them invalidates every subscription). Laptop Chrome/Edge/Firefox/Safari, Android, iOS 16.4+ installed PWA only. Not in-app browsers. |
| **Telegram bot** | 3 | Free, no template approval; the cheapest way to prove the adapter. |
| **WhatsApp** | 3 | Cloud API or Twilio. Verified business number; alerts start conversations, so they must use **pre-approved templates** (`{{1}} on {{2}} is {{3}}`), paid per message per country. Needs phone numbers with recorded consent. |
| **SMS** | later | Paid, but reaches phones with no data plan. |
| **Email** | later | Good for a daily digest rather than alarms. |

A message's text is built at send time in the recipient's language, with the same per-language files the client uses (`frugal-iot-client/docs/LANGUAGES_PLAN.md`).

Mitra: Agreed, but maybe a rule needs an editable text field, so for example a rule like 
".../soil/humidity > 10 and tank/level < 3" might get edited as "Soil dry and tank almost empty" 
I think this will be important for low literacy users (which are a target demographic)

Clicking a notification should open the dashboard on that card. The client has no URL for that
today; `frugaliot:cardopen` does it from inside the page, so it needs a query parameter
(`/dashboard/?project=…&node=…`) that fires it.

Mitra: When adding a URL to open a particular card, it would be good to add that functionality to  the Network display - so tapping a block opens that card. 

## N-9 Tables

```
notify_rules          id, org, project, owner_id, audience ('me' | 'project'), definition JSON,
                      label, enabled, cooldown_s, notify_cleared, created_at, updated_at
notify_rule_topics    rule_id, topic_path            -- which cards show it; which projects N-7 checks
notify_subscribers    rule_id, user_id, channel      -- who hears a project rule
push_subscriptions    id, user_id, endpoint UNIQUE, p256dh, auth, user_agent, created_at,
                      last_ok, last_error            -- one per browser; deleted when the push service says 410
notify_log            id, rule_id, event ('fired' | 'cleared' | 'suppressed'), values JSON, at,
                      sent, failed
```

`notify_log` is both the history a card can show ("last fired Tuesday 14:02") and the first place to
look when someone says they did not get an alert. Pruned after 90 days, like `logs/mcp/`.

## N-10 Not here: the server acting on devices

A notify control shaped like the hysteresis control raises the obvious next step: let its `out` be
wired, so the server switches a pump. That is server-side automation, and it changes what happens when
the server or the link is down - a node's own control keeps working offline, a server's does not.
Worth its own plan; nothing in this one should rule it out.

## Phases

1. **One device, one person, Web Push.**
   - Logger: rules module with the comparison, `stale` and `and/or/not` nodes; hysteresis, cooldown,
     no firing on restart (N-4, N-5). Tests.
   - Server: tables, `/api/rules`, VAPID, `/api/push/subscribe`, delivery with READ re-check, `notify_log`.
   - Service worker: `push` and `notificationclick`; bump `CACHE_NAME`.
   - Client: the simple rule on a card's back (hysteresis-control shaped), enabling push, a test
     button, the `?node=` link.
2. **Compound rules and sharing.** Cross-device conditions under ADVANCED, `for`, project-wide rules
   and subscribing to them, the card front's mark, history on the card.
3. **Other channels.** Telegram, then WhatsApp; the user's phone number and consent; message templates
   per language.

## Open questions

- A `NOTIFY` capability per organization, or just READ/WRITE (N-7)?
  Mitra: just READ/WRITE 
  
- Default cooldown, and whether quiet hours belong in phase 1.
  Mitra: I think quieting notifications is typically something done by a user on a  device i.e. a user says "Silent from 7p-7a". Does this interact with the phone, for example when my phone is in Silent it blocks notifications from all apps. 
  
- How the client's widgets save to `/api/rules` instead of publishing (N-6a).
  
  Mitra: Unsure how this is a problem? Just https 
  
- Whether a rule on a device that is removed from the project is deleted, disabled, or left to fail
  N-7.
  Mitra: I think a delete button is useful (on the page for admins. 
- Whether to correct the MCP's reading of `max`/`min` now or when rules exist (N-1)
  Mitra; now
