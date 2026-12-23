# Frugal IoT Server - Project Documentation

## Project Overview

**Frugal IoT Server** is a Node.js-based IoT platform designed for managing affordable, open-source IoT devices in agroecology and farm settings. It acts as a **Device-Platform** that aggregates data from IoT devices (sensors) and provides integration with **Farm-Platforms** (like LiteFarm and FarmOS).

The server follows the **Farm IoT Interoperability Standard** (defined in API.md), which is a platform-to-platform API specification enabling interoperability between device platforms and farm management platforms.

## Technology Stack

- **Runtime**: Node.js with ES Modules
- **Web Framework**: Express.js v5.0.1
- **Authentication**: Passport.js with LocalStrategy
- **Database**: SQLite3 (frugal-iot.db)
- **Logging**: Custom logger (frugal-iot-logger v1.1.11) that listens to MQTT and logs to disk
- **MQTT**: WebSocket broker integration (wss://frugaliot.naturalinnovation.org/wss)
- **Data Hashing**: hash-wasm v4.12.0 (for MD5 and other hashing)
- **Session Management**: express-session v1.19.0 with cookie-parser
- **File Upload**: multer v2.0.2
- **UI Client**: frugal-iot-client (separate GitHub repo, served from node_modules)

## Project Structure

```
frugal-iot-server/
├── frugal-iot-server.js           # Main server entry point
├── package.json                    # Dependencies and project metadata
├── config.yaml                     # Main configuration file
├── firebase-service-account.json   # Firebase credentials (if applicable)
├── frugal-iot.db                  # SQLite database file
├── config.d/                       # Configuration directory
│   ├── logger.yaml                 # Logger configuration
│   ├── mqtt.yaml                   # MQTT broker configuration
│   ├── server.yaml                 # Server configuration (port, etc.)
│   ├── organizations/              # Organization-specific configs
│   │   ├── dev.yaml               # Developer organization
│   │   └── varta.yaml             # Varta organization
│   └── schema/                     # SenML schema definitions
│       ├── modules.yaml            # Module definitions
│       └── topics.yaml             # MQTT topic schemas
├── data/                           # Data storage directory
│   ├── dev/                        # Developer organization data
│   │   ├── developers/             # Developer projects
│   │   ├── lotus/                  # Lotus project
│   │   └── magi/                   # Magi project
│   └── varta/                      # Varta organization data
├── ota/                            # Over-the-Air update files
│   ├── dev/
│   └── varta/
├── extras/                         # System service files
│   ├── frugaliot.service           # Systemd service file
│   └── mosquitto.conf              # Mosquitto configuration
├── public/                         # Static web assets
│   ├── index.html                  # Main UI
│   ├── manifest.json               # PWA manifest
│   ├── service-worker.js           # Service worker for PWA
│   ├── images/                     # Icon and image assets
│   └── favicon.ico
└── private/                        # Private web files
    └── index.html
```

## Key Features

### 1. **Device Management**
- Manages IoT devices (nodes) that send sensor data via MQTT
- Supports multiple organizations and projects
- Device hierarchies: Organization → Project → Device
- Stores device metadata and configuration

### 2. **Data Management**
- Stores sensor readings in time-series format on disk
- Supports per-device data storage in `data/{org}/{project}/{device-id}/`
- Implements data logging from MQTT topics
- Provides data retrieval API for historical analysis

### 3. **MQTT Integration**
- Connects to MQTT brokers via WebSocket (WSS) for real-time data collection
- Spawns logger that listens to MQTT topics and logs data to disk
- Every actor has its own broker account - see "Broker accounts" below
- Topic structure follows pattern: `{org}/{project}/{device-id}/{module}/{field}`

### 4. **Over-The-Air (OTA) Updates**
- HTTP endpoints for devices to check and download firmware updates
- Web-based admin interface for uploading new binaries
- Directory structure: `ota/{org}/{project}/`
- Devices call: `GET /ota_update/:org/:project/:node/:attribs`

### 5. **Authentication & Authorization**
- User registration system with email and password
- Passport.js-based authentication with session support
- Organization-based permission model
- Role-based access control (admin, user, device-specific permissions)
- Protected endpoints for authenticated users

### 6. **API Endpoints** (See API.md for full specification)

#### Public Endpoints
- `GET /` - Static UI serving (frugal-iot-client)
- `GET /login` - Login form
- `POST /login` - Authenticate user
- `POST /register` - Register new user
- `GET /ota_update/:org/:project/:node/:attribs` - Download OTA update

#### Authenticated Endpoints (requires login)
- `GET /dashboard` - User dashboard
- `GET /config.json` - Organization-specific configuration
- `GET /data/{org}/{project}/{device-id}` - Historical device data
- `GET /private/*` - Private files
- `POST /ota_update` - Upload OTA binary (admin only)

#### MCP (a user's own AI assistant - issue #44; for users: https://github.com/mitra42/frugal-iot/wiki/Using-AI-with-Frugal-IoT)
- `POST /mcp` - MCP Streamable HTTP, stateless, read-only tools (`list_scope`, `describe_node`,
  `get_series`, `summarize_field`, `graph_link`, `map_link`) in `lib/mcp.js`. The protocol is our own, `lib/mcp-protocol.js`
  (initialize, ping, tools/list, tools/call; JSON only, no session) - not `@modelcontextprotocol/sdk`,
  which brought hono, jose, ajv and zod onto every Pi for those four messages. Token of purpose `mcp` (`lib/tokens.js`) or a
  dashboard session; needs `MCP` and `READ` on each project it reads (`mayUseMCP`). Readings come
  through `lib/data-query.js`, so its limits and the read guard are shared with `GET /api/data`.
  A node's own min/max (its display range, never a threshold) come from the logger's `getNodeState`,
  which needs a logger that keeps six-level parameter topics in its current values.
- Each tool call is recorded by `lib/mcp-log.js` in `logs/mcp/<day>.jsonl`, outside `datadir`, mode
  600, pruned after 90 days. It is never served; `npx --no frugal-iot-mcp-log [days] [raw]` summarises
  it. A refused call is logged with its reason, which is the list of what to improve.
- `GET /dashboard/graph.html?device=…&from=…&bucket=…&tz=…` - the client's chart of `/api/data`,
  which `graph_link` links to. It needs a login like `/dashboard/index.html`: see `shouldIBeLoggedIn`.
- `GET /dashboard/map.html?…` - the same parameters as pins on a map, coloured by value, with a slider
  through the buckets; `map_link` links to it. Where each node is comes from `GET /api/locations`
  (`lib/locations.js`): its current location chosen as the dashboard's map chooses (a GPS with a fix,
  else the location set on the dashboard, which is `log: false` and so has no history), and a GPS
  node's bucketed `gps/latitude`/`gps/longitude` - min and max are its box, mean its pin. A node
  with no fix publishes NaN, which `readRows` drops, so no-fix readings never reach a bucket.

#### Notifications (docs/NOTIFICATIONS_PLAN.md)
- `/api/notifications` - rules (`GET ?org&project`, `POST`, `PUT /:id`, `DELETE /:id`), who they go to
  (`GET /:id/people`, `POST /:id/subscribers`, `DELETE /:id/subscribers/:userId|me`), and the browsers that
  receive them (`GET /vapid`, `GET`/`POST /push`, `POST /push/remove` by endpoint or id, `POST /push/test`), in `lib/notifications.js`.
  Mounted before the platform API's `/api` router. frugal-iot-logger's `Rules` (`mqttLogger.rules`) decides
  when a rule fires; this stores rules, checks READ again at each delivery, logs, and sends by Web Push
  (`web-push`, key `vapid_private_key` in `config.d/secrets.yaml` - losing it ends every browser's
  subscription). A rule is JSON checked by the logger's `validateRule`, never code.
- `public/service-worker.js` shows a push and tells open pages (`frugaliot:notification`); a click opens
  `/dashboard/?org&project&node`, which the client does not yet act on.

#### API Endpoints (Device-Platform to Farm-Platform)
- `GET /data?device={id}&from={ts}&to={ts}[&bucket=1h&agg=mean,min,max,count&tz=…]` - Request historical data, raw or bucketed; several devices and `+` allowed (`lib/data-query.js`, shared with MCP)
- `GET /locations?node={org/project/node,…}[&from&to&bucket&tz]` - not in API.md: where nodes are, for `map.html` (`lib/locations.js`)
- `POST /users/register` - Register farm platform user
- `POST /devices/register` - Register device to user
- `POST /devices/command` - Send command to device
- `GET /devices/schema?device={id}` - Get device schema

### 7. **Configuration System**
- YAML-based configuration
- Hierarchical config structure:
  - `config.yaml` - Main config
  - `config.d/server.yaml` - Server settings
  - `config.d/mqtt.yaml` - MQTT configuration
  - `config.d/logger.yaml` - Logger settings
  - `config.d/organizations/{org}.yaml` - Per-organization config
  - `config.d/schema/` - Data schema definitions

### 8. **Web Client**
- Progressive Web App (PWA) support
- Service Worker for offline functionality
- Responsive UI with icon support
- Available at `/dashboard` when authenticated

## Important Configuration Notes

### Authorization Model
The server implements three levels of authorization:

1. **Public** (`*`) - Available to everyone
2. **Authenticated** (`A`) - Requires login, not checking org permissions
3. **Organization-based** (`O`) - Authenticated user must belong to correct organization
4. **Admin/Permission-based** (`P`) - Stricter permissions beyond org membership

### Organization Structure
Organizations are defined in `config.d/organizations/{org}.yaml` and include:
- Its display name
- List of projects

### Sessions and Authentication
- Uses Passport.js with LocalStrategy
- Sessions stored via express-session
- User data deserialized from database on each request
- Permissions retrieved from database during deserialization

## Coding Style Preferences

### Indentation
- **Use 2 spaces for indentation** (not tabs or 4 spaces)
- Apply consistently throughout all JavaScript files

### Asynchronous Code
- **`async`/`await` is fine, and preferred for new code** - it reads top to bottom. Existing
  callback code does not need converting; convert it only when it is being rewritten anyway.
- Where the two meet, keep the conversion at the edge: wrap a callback API in a Promise
  (`new Promise((res, rej) => db.get(sql, args, (e, r) => (e ? rej(e) : res(r))))`), or expose an
  error-first `callback(err, result)` from an async function for callers that are still callbacks.
- Avoid bare `.then()` chains; use `await`.
- In Express, an `async` handler must catch and pass errors on (`try { ... } catch (err) { next(err); }`).

### Shell scripts

Everything in `scripts/` is zsh, except `install-pi.sh`, which is bash on purpose: a freshly
flashed Pi has no zsh, and that script is what installs it.

Four things have caused real bugs here, more than once each:

* **`set -euo pipefail` plus command substitution kills the script silently.** A pipeline that
  "fails" harmlessly ends the run before it has printed anything — `grep` finding no match,
  `mosquitto_sub -W` timing out (it *always* exits non-zero), `head -c` closing the pipe on `tr`.
  Write `X=$(...) || true` wherever the failure is expected, or wrap in `( set +o pipefail; ... )`
  the way `install-pi.sh`'s `randpw` does.
* **Reading a root-only file as an ordinary user returns nothing, not a visible error.**
  `cut -d: -f1 /var/lib/mosquitto/passwords` as `pi` is empty, which looks exactly like "that
  account does not exist". Retry with `sudo` whenever the first attempt comes back empty.
* **zsh has special parameters.** `USERNAME` and `HOST` are tied to the real user and machine, so
  assigning to them does not do what it looks like — a script that set `USERNAME` connected to the
  broker as the login user instead. Name them `BROKER_USER`, `BROKER_HOST`.
* **BSD sed (macOS) has no `\b`.** A word-boundary substitution silently does nothing on a
  workstation while working on the Pi. Use python for anything that has to run on both.
* **A script run through `npx` must take positional arguments.** npm parses the whole command line
  itself, treats any `--flag` it does not recognise as an unknown config setting, and passes only
  the *values* on — so `npx --no frugal-iot-foo --org myfarm` reaches the script as a bare
  `myfarm`, and it reports an unexpected argument it never asked for. That is why every script
  here takes positional arguments. `npx --no cmd -- --flag value` does work, but relies on whoever
  is typing it knowing that.

## Development Notes

### Never commit

Do not run `git commit` (or `git push`), for changes made by anyone. Every change - whether written
by a person or by an assistant - is reviewed in a separate tool before being committed. Leave work
in the working tree and say what was changed.

### A changed extras/ file does not reach /etc by itself

`frugal-iot-init` copies `extras/` into the install directory but **never overwrites** what is
already there. So `install-pi.sh` reads `node_modules/frugal-iot-server/extras/`, not the install
directory's copy, or a security-relevant change to the shipped broker configuration would never
reach `/etc` however many times the installer was re-run. That is how a broker with no `acl_file`
survived several releases. The same applies by hand: copy from `node_modules/...`, not `./extras`.

Which is also why `frugal-iot-init` does **not** compare its own `extras/` copy any more. That copy
is a fossil it refuses to overwrite, so once a release changes one of these files it differs for
ever and says so at every upgrade, whether or not anything is actually out of date - and a warning
that is always wrong is one you skip past on the day it is right. It checks the file **in use**
instead, found by asking the broker's configuration (`scripts/broker-config.zsh`) and systemd
(`FragmentPath`) where it is - production keeps its broker settings in several hand-written
`conf.d` files and its unit in `/usr/lib/systemd/system`, so "the usual place" found nothing there.
Each is compared in the way it is allowed to differ, and what is printed is the differing lines:

* `mosquitto.conf` → **setting by setting** across every file the broker reads
  (`broker_conf_compare`): a listener by port with its protocol, a path-valued setting only for
  being set at all (a different path is reported as fine), anything else by value. The diagnostic
  uses the same function.
* `aclfile` → wherever `acl_file` points, as a **subset** check: `addbridge-prod` appends a stanza
  per bridge, so the installed file is expected to be a superset and only a missing shipped line
  counts.
* `frugaliot.service` → wherever systemd has it, with `User`, `WorkingDirectory` and `ExecStart`
  normalised, because the installer rewrites those for wherever the server went.
* The AP watchdog files only if the watchdog unit exists - most machines have no setup network.

The schema files in `config.d/schema/` are one of two things `frugal-iot-init` updates by itself. It
always installs the release's version, as the server reads this copy and not the package's. When the
local copy had lines the release lacks, it goes to `./config-backups/` first - NOT beside the file,
as the logger loads every file in `config.d` whatever its name - and those lines are shown. Until
2026-12-12 such a copy was kept, which left production on the 2.1.1 schema after the 2.1.2 upgrade
removed `control_oled_loramesher` and the `loramesher` card entry.

`frugal-iot-init` prints only what it changed or what needs attention (`say`/`section` at the top of
`scripts/init.zsh`): a "kept (already present)" line for every file buried the one line that
mattered. A run with nothing to do prints `Nothing to change`.

The settings files (`config.yaml`, `config.d/server.yaml`, `mqtt.yaml`, `logger.yaml`, `email.yaml`,
`mapping.yaml`) are never updated, but `frugal-iot-init` names any setting the release's copy has and
the local one lacks entirely (`scripts/settings-missing.js`) - otherwise a new one such as `mcplog`
arrives silently and runs on its default. Missing only, never different: an installation's values
are meant to differ, and a note that appears at every upgrade regardless is one nobody reads.

The other is the install directory's `package.json`, which gets this package's `overrides`, followed
by an `npm install`. **npm reads `overrides` only from the top-level project**, and on an install that
is the directory's own `package.json`, so the ones in this package (and the logger's) are silently
ignored there. That is how `npm audit` came to be clean in a checkout and report `uuid` on every Pi.
Any override a dependency needs must be repeated in this package's `package.json`, for the same reason.

None of the first three can be installed with a plain `cp` - see the table in docs/INSTALLATION.md's upgrade
section. `install-pi.sh` refuses to overwrite an `aclfile` that has per-bridge rules in it, and
names the missing lines instead.

### Caching the client: a day, but never `immutable`

These users are often on an expensive link with poor reception, so a request saved matters more than
a minute's freshness - the cache is deliberately long. But `immutable` was wrong: it means "do not
even ask again", and these URLs carry no version (`/dashboard/admin.js` is whatever the release
installed), so it promised something untrue. The difference that matters is that **a reload
revalidates a `max-age` resource and does not revalidate an `immutable` one** - so dropping just
that flag keeps ordinary navigation free of requests while a refresh picks up a new release.

`maxAge: 0` is not the answer either: `frugaliot.css` is re-linked by every web component as it
renders, and rechecking it each time flashes unstyled content on a slow link.

Freshness for an installed PWA is `public/service-worker.js`, not the header: it is cache-first, its
`CACHE_NAME` follows the release, and it installs with `cache: 'reload'`, bypassing the HTTP cache.

Two rules for `urlsToCache`, each of which fails silently:

* **Every entry must return 200 without a session.** `install()` rejects the whole cache if one
  entry fails, so a single 404 or redirect-to-login leaves the PWA with **no cache at all** - and
  the app still works online, so nothing says so. `/dashboard/*.js` and the stylesheet do serve
  unauthenticated; `/dashboard/index.html` 307s to the login page.
* **Never a session-gated page.** A cached `/dashboard/index.html` would be served to a logged-out
  visitor - the case `admin.js` already has a comment about.

Note the version in the URL that neither of these needs: it would allow a year's caching AND instant
release visibility, and it needs the client's module imports to carry it. Not done.

### A node that cannot reach the server over TLS

Enrolment and OTA are the node's only HTTPS connections, and both failed on an ESP32-S2 for two
days' worth of wrong diagnoses. Every step of that was misleading, so:

* **`HTTP -1` means nothing was sent.** It is HTTPClient's own code (connection refused / failed),
  covering DNS, the TCP connect and every TLS failure. So there is no request in the server log and
  nothing on the dashboard's Nodes card - which looks exactly like a node that is not asking. Do not
  go looking there. `WiFiClientSecure::lastError()` names the real failure; both `enrolIfNeeded` and
  the OTA failure path now print it with free heap and largest block.
* **`-9984` (X509 - Certificate verification failed) usually means MEMORY, not certificates.** An
  allocation that fails inside the chain walk is reported as `BADCERT_NOT_TRUSTED`, which surfaces
  as a verification failure and is indistinguishable from a genuinely bad chain. The giveaway is
  that it MOVES as memory changes: the same node went `-32512` (SSL - Memory allocation failed) →
  `-9984` → enrolled, as heap was freed a few KB at a time. Check heap before suspecting the chain.
* **An unset clock does NOT break TLS here.** `CONFIG_MBEDTLS_HAVE_TIME_DATE` is unset in every
  chip's sdkconfig, so certificate dates are never checked and a node at 1970 verifies fine. Just as
  well, since most builds have no `System_Time`. The usual "set the time before TLS" advice is wrong
  on this platform, and a guard enforcing it would strand every node without that module.
* **Let's Encrypt now serves `leaf <- YR1 <- Root YR <- ISRG Root X1`.** `rootca.cpp` pins Root YR
  as well as X1, which shortens the walk by a cross-signature. Adding a root is not trusting the
  server's claim about itself - X1 is already compiled in and signs Root YR; verify any replacement
  with `openssl verify -partial_chain -CAfile <X1> <the new root>` before shipping it.

### Where an ESP32's RAM actually goes, and giving TLS the PSRAM

`RAM: 24.2% (used 79332 from 327680)` at the end of a build answers almost none of the question. For
an S2, measured from `firmware.map` and `objdump -h`:

| | bytes | |
| --- | ---: | --- |
| bottom reserve | 16,384 | ROM/bootloader, `0x3FFB0000-0x3FFB4000` |
| `.dram0_reserved_for_iram` | 70,696 | **IRAM - code, out of the same SRAM** |
| `.dram0.data` + `.dram0.bss` | 79,329 | what the build reports |
| heap | 161,256 | `_heap_start` to `_heap_end`, ~153K usable |

* **IRAM is the big invisible one.** Instruction RAM and data RAM are carved from one 320KB SRAM, so
  ~70KB of it is code and can never be heap. Find the real numbers with `_heap_start`/`_heap_end` in
  `firmware.map`, not by subtracting the build's RAM figure from the chip's datasheet total.
* **Of ~153KB of heap, ~94KB is gone before any TLS** - WiFi driver, lwIP, task stacks, LittleFS,
  MQTT. A handshake then wants 33KB in two CONTIGUOUS 16KB blocks
  (`CONFIG_MBEDTLS_SSL_MAX_CONTENT_LEN=16384`, symmetric), so largest-block matters as much as free.
* **mbedTLS never uses PSRAM unless told.** Ordinary `malloc` does - `CONFIG_SPIRAM_USE_MALLOC=1`
  and anything over `CONFIG_SPIRAM_MALLOC_ALWAYSINTERNAL` (4096) goes external - but `esp_config.h`
  sets `MBEDTLS_PLATFORM_STD_CALLOC` to a function that demands `MALLOC_CAP_INTERNAL`
  (`CONFIG_MBEDTLS_INTERNAL_MEM_ALLOC=1`). So a board can have 2MB free and fail to allocate 16KB.
  `System_Frugal::pre_setup()` swaps it with `mbedtls_platform_set_calloc_free()` - which works only
  because it is `STD_CALLOC` (a function pointer's initial value) and not `CALLOC_MACRO`. Gated on
  `ESP.getPsramSize()` at RUNTIME, not on `BOARD_HAS_PSRAM`, which board files set for modules also
  sold without the die. Keep the fallback to internal: hardware AES/GCM/SHA/MPI use DMA, and
  external-RAM buffers are the least travelled path there.
* **TinyUSB costs 23.5KB of DRAM on a USB-CDC board**, which is the whole reason an S2 differs from
  a C3 running the identical sketch (79,332 vs 42,060 static). NCM, MSC and HID-host buffers, for
  classes a sensor node never uses, and they cannot be dropped individually - one precompiled object
  each in `libarduino_tinyusb.a`. `ARDUINO_USB_CDC_ON_BOOT=0` reclaims it all plus 57KB of flash,
  but an S2 Mini has no UART bridge chip, so that costs the serial console entirely.
* **AsyncTCP's service task stack is 16KB of HEAP** (`8192 * 2`), invisible in the build's RAM
  figure. It is an `#ifndef`, so `-D CONFIG_ASYNC_TCP_STACK_SIZE=4096` reclaims 12KB with no
  rebuild - ample for handlers that parse a form and print a status page.

### custom_sdkconfig: works in principle, blocked here

`CONFIG_MBEDTLS_ASYMMETRIC_CONTENT_LEN` would cut the outgoing record buffer to 4KB on every board,
PSRAM boards included. pioarduino supports `custom_sdkconfig` per env, and the settings do apply -
but the IDF rebuild it triggers fails on this machine with
`ModuleNotFoundError: No module named 'SCons.Tool.FortranCommon'`, which is a PlatformIO Core /
SCons problem, not a configuration one. Installing the platform's pinned `tool-scons` 4.8.1 did not
help; Core keeps using its own. Two things to know before trying again:

* **All projects must carry the SAME custom_sdkconfig or none.** `check_reinstall_frwrk` in the
  platform's `arduino.py` reinstalls the whole framework whenever an env WITHOUT it is built after
  one with it - and `ota_build` walks ~20 example projects, each with its own `platformio.ini`.
* **It leaves debris that silently changes later builds**: `sdkconfig.defaults` (3372 generated
  lines), `sdkconfig.<env>`, `CMakeLists.txt`, `dependencies.lock` and a 176MB
  `managed_components/`, in the project directory. Delete them if the attempt is abandoned.

### PlatformIO: a compile error in a file you did not touch

A damaged `.pio/libdeps` reports the failure against an unrelated source file, and can take the
scons database with it - two builds in a row failing differently for no reason. The real message is
further up: `FileNotFoundError: .pio/libdeps/<env>/<Library>/src/...`. Delete that one library
directory so PlatformIO refetches it, rather than trusting the file it named.

### Starting the Server

```bash
npm install
npm update  # Get latest frugal-iot-client
node frugal-iot-server.js
```

Expected startup output:
- Configuration files read
- MQTT connections initialized per organization
- Logger started listening to MQTT topics
- Server listening on configured port (default 8080)
- Web client served from frugal-iot-client

### Production Deployment

The server is typically deployed as a systemd service:
```bash
sudo cp extras/frugaliot.service /usr/lib/systemd/system/
sudo systemctl enable frugaliot
sudo service frugaliot start
```

**Important**: OTA updates require HTTPS, so the server should be deployed behind a reverse proxy (nginx/Apache) with SSL.
Behind one, set `baseurl` in `config.d/server.yaml` to the public address. Every link the server hands
out - MCP chart links, the enrolment URL in node builds, device schemas, reset emails - comes from
`lib/public-base.js`, and without it they point at the proxy's `http://127.0.0.1:8080`.

## SenML Data Format

The server external API uses **SenML** (Sensor Measurement Lists) per RFC 8428 for all sensor data:

```json
[
  {"bn": "dev/org/esp32-123456/", "bt": 1.276020076001e+09},
  {"n": "sht/temperature", "v": 32.0, "u": "Cel"},
  {"n": "sht/humidity", "v": 85.2, "u": "%RH"}
]
```

- `bn` = Base name (device identifier)
- `bt` = Base time (Unix timestamp)
- `n` = Field name (module/field format)
- `v` = Value
- `u` = Unit

## Device Schema

Each device has a schema mapping fields to semantic meaning:

```json
{
  "device-platform-device-id": "dev/org/esp32-123456",
  "farm-platform-device-id": "farm-device-1",
  "modules": {
    "sht": {
      "fields": [
        {"field": "temperature", "type": "float", "units": "Cel", "rw": "r"},
        {"field": "humidity", "type": "float", "units": "%RH", "rw": "r"}
      ]
    }
  }
}
```

## Database Schema

The server uses SQLite for user management and permissions:
- `users` table - User accounts with id, name, email, password
- `permissions` table - User-to-organization mappings with role/capability info

## Common Development Tasks

### Adding a New Organization

```
npx --no frugal-iot-addorganization <org-id> "<name>" <email> <phone> "<login-password>"
sudo systemctl restart frugaliot    # organizations are only read at startup
```

Run from the server's own directory. The script writes `config.d/organizations/{org}.yaml`, creates
the OTA directory, creates a login named after the organization with that password, adds the
`permissions` rows, and runs `frugal-iot-rebuild-dynsec`. That last step is the one easiest to miss:
nothing else creates an organization's roles and groups on the broker - not the server at startup -
and without them the server cannot create its logger account, so nothing in it is recorded.

Two shorter forms create no login: `<org-id> "<name>" <existing-login>` makes an existing login its
administrator, and `<org-id> "<name>"` leaves only the superuser, so the server side can be done
before going onsite; the administrator registers there and the superuser grants them permissions on
the dashboard's People card, with no restart. The forms are told apart by argument count alone,
since the scripts take positional arguments (see Shell scripts above).

There is **no organization broker password** any more (S8). Each organization once had a broker
account named after it, shared by its nodes, browsers and logger, with the password in its yaml as
`mqtt_password`. Every one of those has its own account now. `lib/config-for-user.js` still withholds
`mqtt_password`, for an organization file that predates this, and the diagnostic reports an
`<org>` account left in a broker's password file. The scripts that used to log in as `<org>` use the
plugin's admin account for `$SYS` (the bridge state) and `scripts/broker-credential.js` for the
organization's own logger and admin accounts.

### Adding a New Device
- Device connects to MQTT broker
- Logger automatically creates data directory structure
- Device appears in UI under its organization/project

### Modifying Routes

Most routes are defined in `frugal-iot-server.js` — the dashboard, login and registration,
`/config.json`, `/data`, `/private`, and OTA.

The platform-to-platform API of API.md is not there: it is a router built by
`createAPIRouter()` in `lib/api-routes.js` (`/platforms/*`, `/farms/*`, `/devices/*` and its own
`/data`), mounted under a prefix by the main file. Add an API endpoint there, not here.

### Updating OTA Binaries
- Upload via admin dashboard (`POST /ota_update`)
- Files stored in `ota/{org}/{project}/`
- Devices fetch latest via `GET /ota_update/{org}/{project}/{node}/{attribs}`
- A file bigger than the node's OTA slot (its `x-ESP32-free-space` / `x-ESP8266-free-space` header)
  is not sent: 304, and logged "NOT SENT". The node would refuse it anyway, saying why only on serial
  - an S2 Mini flashed before `min_spiffs` has 1,310,720-byte slots. Each node's outcome (`current`,
  `sent`, `too_big`) and when it last updated is kept in `node_ota`, written only on a change, and
  shown in the Nodes card's Firmware column (`lib/ota-status.js`)

## Known Limitations (See API.md Section 11)

1. User-device relationship model not fully specified
2. Notification configuration not yet defined
3. MQTT transport details incomplete
4. Multi-device data: requesting it is supported (API.md 6.2), pushing is still one device per pack
5. Authentication scheme deferred to future version
6. Device discovery mechanism not defined
7. Device status/diagnostics not yet standardized

## Related Projects

- **frugal-iot-client** - UI client (separate GitHub repo)
- **frugal-iot-logger** - MQTT listener and data logger
- **frugal-iot** - the node firmware (ESP32/ESP8266). On this machine the working checkout is
  `~/Documents/Arduino/frugal-iot-demo/lib/Frugal-IoT` - a library inside the PlatformIO project
  `~/Documents/Arduino/frugal-iot-demo`, whose own `src/main.cpp` is the sketch under development.
  This is always where the node code is. It is deliberately *not* alongside the other three repos
  in `~/git/github_mitra42/`, and two nearby directories look like it but are not:
  `~/Documents/Arduino/frugal-iot-OLD` is a stale checkout, and `~/temp/frugal-iot` is a server
  *install*.
- **Farm Platforms**: LiteFarm, FarmOS (integrating partners)
- **Related IoT**: OurSci (another device platform)

## Security Considerations

- All production deployments MUST use HTTPS
- MQTT connections use WSS (WebSocket Secure)
- Authentication tokens exchanged during platform registration
- Device commands validated against schema (type, min/max, rw permissions)
- Authorization enforced at organization level

## Broker accounts: who has which credential

Every actor has its own broker account, created and maintained by the server through mosquitto's
dynamic security plugin. `lib/dynsec-plan.js` is the single description of what should exist; both
"apply" and "report differences" are driven from it, which is what makes *the database is the source
of truth, and the broker can be rebuilt from it* a fact rather than a claim
(`npx --no frugal-iot-rebuild-dynsec`, or `... check` to report only).

| Actor | Account | Password | Can do |
| --- | --- | --- | --- |
| User | `user/<login>` | Derived: `HMAC(user_secret, login ‖ hashed_password)` | Groups per capability: read its organization, publish `set/` only |
| Node | `<org>/<project>/<nodeid>` | Random at enrolment, **stored in the `nodes` table** | Read its organization, publish only its own subtree |
| LoRa gateway | as a node, plus `<org>-gateways` | as a node | Also publish anywhere in the organization |
| Logger | `<org>-logger` | Derived: `HMAC(user_secret, 'logger:' ‖ org)` | Read its organization, publish `set/` only |
| Server itself | `frugal-admin` | In `config.d/secrets.yaml` | Drive the plugin |
| Server, per organization | `<org>-admin` | Derived: `HMAC(user_secret, 'orgadmin:' ‖ org)` | Publish anywhere in that organization — only to clear retained messages |

Four reasons behind that table, each of which cost something to find out:

* **A user's is derived from the STORED HASH, not the plaintext.** The server only holds the
  plaintext for the few milliseconds of a login POST, so anything derived from it could not be
  recomputed for a session restored from a cookie. Deriving from the hash means `/config.json` can
  answer at any time, two concurrent logins agree, and changing the login password retires the old
  broker credential by itself.
* **A node's is random and stored, not derived.** A node keeps its copy in LittleFS and cannot
  recompute anything, so a derivation secret going missing would strand the whole fleet.
* **Clearing a retained message needs an account that can forge a reading.** "Forget this topic"
  IS a publish - an empty retained payload - and the broker cannot tell it from an invented value.
  So it is done by the server (`POST /retained_delete/:org` → `lib/retained.js`) as `<org>-admin`,
  not by the browser as it used to be. Two traps: that role belongs to **no group**, so nothing can
  drift into it, and a browser's failed attempt looked like a success, because an MQTT 3.1.1 broker
  PUBACKs a QoS 1 publish before deciding whether to allow it.
* **User accounts are prefixed `user/`.** `addorganization.zsh` creates a login named after the
  organization, and until S8 the organization's own broker account had that same name - so an
  unprefixed dynsec client called `myfarm` would have taken it over, and because a dynsec answer is
  final for a client it knows, the shared password every node used would have stopped working. Kept
  since: a broker upgraded from then may still have that account until it is removed by hand.

Secrets live in `config.d/secrets.yaml` (never served: `lib/config-for-user.js` withholds the
section). `lib/secrets.js` generates anything missing **and writes it back**, so an installation
upgraded from before that file fixes itself once instead of quietly using a value that changes on
every restart.

### Developing against production's live data

A laptop running the server against the production broker cannot create accounts on it, so since
S4 it has nothing to hand a browser and the dashboard says "No broker credential for this login".
To restore it, put the **production server's** `user_secret` in the laptop's `config.d/secrets.yaml`
and add `broker_managed_elsewhere: true` there. The laptop then derives exactly the credentials
production issued.

Three things that follow:

* **Do not copy `dynsec_admin_user`/`dynsec_admin_password` as well.** They would let the laptop
  create and delete accounts on the production broker, and - because a derived password depends on
  the user's stored hash - a laptop with a stale copy of the database would silently RESET the
  broker password of anyone whose login password had changed since, breaking their production
  dashboard until they logged in again.
* **A stale database copy shows up as a refused browser**, not as wrong data: that user's hash
  differs, so the derived password is not the one the broker holds.
* **Enrolment, node reset and `frugal-iot-rebuild-dynsec` refuse** on such a server. They create
  accounts, and it has no credential to do that with. That is the intended limit, not a bug.

The secret is the access control: it is never committed, so a checkout of this repository reaches
no live data on its own.

### Replicated users on a bridged Pi

A Pi that bridges to production pulls that organization's logins with `GET /replica/:org`
(`lib/replica.js`), and they land in the **same** `users` and `permissions` tables as local ones,
with `id >= 1000` (`REPLICA_ID_OFFSET`). Three things follow, and each is easy to miss:

* **Any query over those tables is now asking about both kinds.** `id >= REPLICA_ID_OFFSET` is what
  distinguishes them; `isReplicatedId()` is the one place that decides.
* **Each pull replaces that organization's replicated rows** - and its id-0 ("everyone") rows, since
  what is public is production's to say too; they were once only added to, so un-publishing on
  production never reached the Pi. That is how revocation works, so a local row that strayed above
  the offset would be deleted on the next poll.
* **The offset, not the production id.** Both machines allocate from `AUTOINCREMENT` starting at 2 -
  `addorganization` creates a login on the Pi too - so production's ids collide with local ones.

Nothing derived from a password is replicated: each server derives its own broker credentials from
its own `user_secret`, so the same person has different broker passwords on the Pi and on
production, and neither could compute the other's.

### A node that cannot come back

Two guards in the firmware existed to stop a hot loop and instead stranded exactly the nodes that
needed help. Both are gone, and it is worth knowing why before adding another:

* **Enrolment was attempted once per boot.** So a node whose enrolment secret had been withdrawn,
  or that was waiting to be approved on the dashboard, got one refusal and never asked again - and
  nobody can reach a node in a field to reboot it. It now asks every half hour, from `loop()`.
  Half an hour **only on a node that stays awake**: the timer is a RAM variable and deep sleep
  discards it, so a deep-sleeping node asks once per wake - six times an hour at the default
  ten-minute cycle. That is wanted, and it is why the server's per-node rate limit is 12 an hour and
  not 5; see the note on `makeRateLimiter`.
* **Pinning only ISRG Root X1 stopped being enough.** Let's Encrypt now serves
  `leaf <- YR1 <- Root YR <- X1`, so a node pinning X1 alone walks two intermediates and a
  cross-signature. OpenSSL accepts that chain against X1; an ESP32 returned mbedTLS **-9984**
  (`X509 - Certificate verification failed`) on the identical chain and anchor. `rootca.cpp` now
  pins **Root YR as well**, making the path one intermediate with no cross-signature and one fewer
  4096-bit RSA verification. Adding it is not trusting the server's own claim about its root: X1 is
  already compiled in and X1 signs Root YR, so verify any replacement with
  `openssl verify -partial_chain -CAfile <X1> <the new root>` before shipping it. Keep X1 too.
* **-9984 does not prove the certificate is at fault.** An allocation that fails partway through the
  chain walk is reported as a verification failure, and the handshake wants two *contiguous* 16KB
  record buffers (`CONFIG_MBEDTLS_SSL_MAX_CONTENT_LEN`, no asymmetric setting) plus the peer chain.
  So a node with plenty of free heap in small pieces fails exactly like one with a bad chain - which
  is why the enrolment failure prints the largest block and not only the total.
* **An unset clock does NOT break TLS here, however much it looks like it should.** ESP32 Arduino
  ships mbedTLS with `CONFIG_MBEDTLS_HAVE_TIME_DATE` unset on every chip
  (`~/.platformio/packages/framework-arduinoespressif32-libs/*/sdkconfig`), so certificate validity
  dates are not checked at all and a node at 1970 verifies a chain fine. Which is just as well,
  since most nodes are built without `System_Time` and never set a clock - but it also means the
  familiar "set the time before TLS" advice is wrong on this platform, and a guard enforcing it
  would strand every node that has no Time module.
* **A failure before the request is sent is invisible on the server.** `HTTP -1` from HTTPClient is
  DNS, a refused connection, or any TLS handshake failure - so nothing arrives, nothing is logged,
  and nothing appears on the dashboard, which looks exactly like a node that is not asking. One
  number over several unrelated problems, so the node now asks rather than guesses:
  `WiFiClientSecure::lastError()` names the mbedTLS failure, and its absence means the failure was
  before the handshake. Free heap is printed too - a handshake wants tens of kilobytes.
* **`noteAuthFailure` gave up when the node had nothing stored.** That is the state of a node which
  has *just* discarded a refused credential, so the one node most in need of enrolling was the one
  that stopped asking.

The server side of that is `node_grants`: `approved` accepts the next request whatever secret it
presents and is consumed on use, `denied` deletes the broker account and refuses enrolment. Keyed on
`(org, nodeid)` and never on the project, because a node states its own project and could otherwise
return under a different one.

An admin can only approve a node they can SEE, and the only way a node becomes visible is by asking
and being refused - a node id is not discoverable from the server. So `node_attempts` is a diagnostic
of the same rank as the grant itself, and two things that seemed like sensible economies each made a
node asking indistinguishable from a node that was dead:

* **It was in memory only.** The argument was the one that keeps `last_seen` out of the `nodes`
  table - no database write per event - but the rate is nothing like it: attempts are capped at 20
  per organization per hour, repeats are throttled to one write a minute, and a rate-limited request
  is not written at all. What it cost was that a restart hid an asking node for the half hour until
  its next attempt.
* **A malformed request was not recorded**, on the grounds that an admin cannot act on it. They
  cannot approve it - but a project mistyped in a node's data tree (`Lotus`, `my-farm`) fails the
  name check, and the only symptom was silence everywhere. The fix is in the firmware, and seeing
  the row is what points there. The limiter therefore runs BEFORE the shape check now, since it is
  the only thing bounding what an unauthenticated caller can put in that table, and nothing is
  recorded under an org that is not itself a legal name.

The dashboard shows the refusal reason in words, because the codes are deliberately vague to the
*node* (probing an org name should learn nothing) while an admin needs the difference: "secret
wrong" and "project not registered" have different fixes and neither is approving the node.

### Talking to the dynamic security plugin

Three things about it that are not in the documentation and each of which fails confusingly:

* **Commands go to `$CONTROL/dynamic-security/v1`; replies come back on
  `$CONTROL/dynamic-security/v1/response`.** Subscribe to the command topic - the obvious guess -
  and you get no reply *while the commands still execute*, so things happen and nothing answers.
* **Every "already ..." error means "nothing to do"**, and the wording differs per command: "Role
  already exists", "Group is already in this role", "Client is already in this group". Treat them
  all as success or a re-run aborts part-way through, which is worse than not re-running at all.
* **Re-adding a role a client already has answers "Internal error"** - `mosquitto_ctrl` says the
  same, so it is the plugin's wording, and it is indistinguishable from a real fault. Read the
  client first and send only what is missing.

And when inspecting state by hand: **group membership is stored on the group in
`dynamic-security.json`, not on the client.** Reading that file makes every client look like it
belongs to nothing. `mosquitto_ctrl ... dynsec getClient <name>` shows the truth.

## Performance Notes

- Data stored on disk for scalability
- Each device gets its own directory hierarchy
- Logger runs in same process.
- Session state stored server-side
- No built-in caching layer (consider adding for historical data queries)

## MQTT, Mosquitto and bridges

Measured on mosquitto 2.0.21 (Pi) and 2.0.20 (production), not read off a web page. Each of these
was got wrong first.

### What mosquitto reads, and as whom

Mosquitto reads its **configuration** as root and *then* drops to the `mosquitto` user. So a config
file may be mode 600 root — the bridge one should be, since it holds a password. But it reads the
**TLS key**, the **password file** and the **ACL file** *after* dropping, so all three must be
readable by the `mosquitto` user or the broker refuses to start, with an error that says nothing
about ownership (`Unable to load server key file ... Permission denied`).

The same trap makes `mosquitto_passwd` dangerous: run as root it rewrites the password file owned
by root, and the broker can then no longer read it. Run it as the file's owner —
`addbridge-prod.zsh` works out who that is.

### Reload versus restart

* A replaced **certificate** is picked up by `systemctl reload`, dropping no connections.
* The **password file** and **ACL file** are re-read on reload too.
* **Bridges are not.** Adding or changing one needs a full restart, briefly dropping every node.

### Bridges

* A bridge speaks MQTT or MQTT-over-TLS only — **it cannot use WebSockets**, and `address` takes no
  URL scheme. The `wss://` endpoint browsers use cannot carry one; production needs its own TLS
  listener (8883).
* `certfile` must contain the intermediate as well as the leaf. A browser can often fill in a
  missing intermediate from cache; a bridge never can.
* Loop protection is `try_private`, on by default, and works between two mosquittos. MQTT has no
  hop count, so three brokers in a cycle — or a non-mosquitto peer — would loop for ever.
* `cleansession` defaults to false and should stay there. `true` makes the remote re-send every
  retained message on *every* reconnect, which on a flaky link is a burst of duplicate readings.
* **The QoS on a `topic` line decides what an outage costs.** At 0, anything published while the
  far end is unreachable is dropped — a gap. At 1 the broker queues it and delivers the backlog on
  reconnect, where the receiving logger stamps every reading with its arrival time, so a day's
  outage arrives claiming to have happened in one instant. A gap is honest; that is not. Readings
  are bridged at QoS 0 deliberately.
* Even at QoS 0, the last retained value of each topic is re-sent on reconnect — so expect one row
  per topic per outage carrying the reconnect timestamp.
* `notifications` (on by default) publishes a retained `1`/`0` to
  `$SYS/broker/connection/<remote_clientid>/state` on **both** brokers. That is what
  `frugal-iot-diagnostic` reads to say whether a bridge is up.

### Access control

`acl_file` is **deny-by-default**: naming one stops every account that has no rule in it, so the
rule granting the existing organizations has to land in the same change as the one restricting a
new account. `pattern readwrite %u/#` gives each account its own topic tree. It is shipped in
`extras/aclfile` and installed by `install-pi.sh`, as **mosquitto:mosquitto mode 600** — not root
644, which 2.0.21 accepts while warning on every start that a future version will refuse it.

Two things measured on 2.0.21 that are not obvious:

* **A bridge's local side is exempt from the ACL**, in both directions, with no `local_username` and
  no anonymous rule. So adding an `acl_file` to a Pi does not interrupt its bridge.
* **`pattern readwrite %u/#` does not match `$SYS`**, so it breaks `frugal-iot-diagnostic`'s
  bridge-state check. `pattern read $SYS/broker/connection/+/state` restores that one topic; a bare
  `topic` line would not, because those apply to anonymous clients only. Mosquitto warns that the
  pattern contains no `%u` — harmless, and the only way to say "every authenticated account".
* **`systemctl reload mosquitto` on a Pi with a bridge logs `Unable to open config file
  ...frugal-iot-bridge.conf` and `Error found at mosquitto.conf:13`.** Harmless — password and ACL
  changes still take effect, and the bridge is unaffected — but alarming in the log. The cause is
  that a reload re-reads the configuration as the `mosquitto` user, after privileges have been
  dropped, and the bridge file is 600 root by design. Only a *start* reads it as root.

### What the logger does with what arrives

* **Only five-level topics** (`org/project/node/module/field`) are written to disk. Sets, six-level
  parameters and the two-level quickdiscover are all dropped by `shouldLog`. So duplicate delivery
  only costs duplicate *rows* on that one shape — which is why the bridge's topic rules deliberately
  put their unavoidable overlap on the `set` topics.
* Readings are timestamped by the **receiving** server as they arrive, not by the node. Any replay
  or backfill scheme has to deal with that.
* Nodes publish nearly everything **retained, at QoS 1** — readings, and their min/max/colour/wiring
  too. A topic published by mistake therefore outlives the mistake, and fixing the node does not
  remove it; the dashboard's Retained messages card publishes the empty message that does.

### Credentials

`/config.json` serves the configuration to any logged-in browser, minus what
`lib/config-for-user.js` withholds - `secrets` (`config.d/secrets.yaml`) and, per organization,
`mqtt_password`, `logger_password` and `forwarders`. Anything secret must be in one of those, or
outside `config.d/` altogether. A bridge's password goes in `/etc/mosquitto/conf.d/`, and each Pi
gets its own broker account.

## Troubleshooting

### First, run the diagnostic

When an installation misbehaves - a user's, a Pi, a router - the first step is to ask whoever is at
it to run, from the install directory (say which one, with a `cd`):

```sh
cd <install dir> && npx --no frugal-iot-diagnostic
```

and paste the whole output, before guessing at causes. It reads the files that matter as the server
would, and most of what has gone wrong in practice (a missing served directory, a broker account, the
ACL, a bridge) it already names. If a problem took a round of guessing and the diagnostic did not
name it, add a check for it to `scripts/diagnostic.zsh` - reported only when it fails, so a clean run
stays short.

### Common Issues

1. **MQTT Connection Failed**: Check `config.d/mqtt.yaml` and verify broker URL
2. **OTA Updates Not Working**: Ensure HTTPS is enabled and proper CORS headers set
3. **Data Not Appearing**: Check logger is running and MQTT topics match device configuration
4. **Authentication Fails**: Verify user exists in database and organization matches in permissions table
5. **PWA Icon Not Showing**: Check `manifest.json` and image paths in `public/images/`

## Future Enhancements (from code comments)

- TODO-89: Move to dashboard-centric architecture
- TODO-S16: Implement per-organization data access controls
- Formal registration protocol for platform-to-platform setup
- Device schema discovery mechanism
- Multi-device query support
- Standardized diagnostic/status endpoints

