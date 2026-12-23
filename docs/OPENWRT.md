# Running a Frugal IoT server on an OpenWrt router

**Status: worked once, on one router, after fixes.** The Raspberry Pi installation
([INSTALLATION.md](INSTALLATION.md)) is proven; this is the same thing re-done for OpenWrt. The first
real run - an OpenWrt One, OpenWrt 25.12.5, see [Tested on](#tested-on) - needed five attempts and
found ten problems, which are fixed or described below. Expect the next router to find more. This document says what a router needs, gives two scripts - a preflight that checks the router and an installer - says how to fix what the preflight finds, and says what to send back.

## What you are installing

A Frugal IoT server is three programs on one machine:

* **mosquitto**, an MQTT broker. Small sensor boards (ESP32s) publish readings to it, and the
  dashboard in your browser listens to it.
* **the Frugal IoT server**, a Node.js program. It serves the dashboard on port 8080, keeps the
  user logins and settings in an SQLite database, and writes every reading to disk.
* nothing else. No cloud, no internet needed once it is installed.

The router is simply where they run. It does not stop being a router.

## What the router needs

Run the preflight script (below) and it checks every line of this table for you.

|                | Needed                                                                                                                                                                    | Why                                                                                                                                                                                                                                                                                                                                                                                                           |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **CPU**        | **aarch64 or x86_64.** 32-bit ARM might work. **MIPS will not** (Node.js has no MIPS build at all, so older and cheaper routers - the GL.iNet AR300M, for one - are out). | OpenWrt's `node` package is only built for some CPUs, and the database module (`sqlite3`) is a compiled binary that has to exist for that CPU and for OpenWrt's C library (musl). Both are most likely on 64-bit.                                                                                                                                                                                             |
| **Memory**     | **512 MB or more**                                                                                                                                                        | The server alone uses about 250 MB once running, on top of the router's own software. A router with 256 MB cannot do it (a Cudy with 233 MB usable was refused).                                                                                                                                                                                                                                              |
| **Storage**    | **About 400 MB free** on ext4, f2fs or btrfs                                                                                                                              | The software is ~100 MB; npm needs room to work; readings accumulate. **Most routers' own flash is far too small**, so this means a USB stick or SSD, set up as extroot or just mounted, and `--dir` pointing at it. Not FAT, exFAT or NTFS: the install needs symlinks and Unix permissions. The image may also lack the USB storage driver - see [A drive the router can see](#a-drive-the-router-can-see). |
| **Node.js**    | **20.17 or later**, and npm                                                                                                                                               | From OpenWrt's feed if it has one - **OpenWrt 25.12 has none for aarch64**, and GL.iNet's firmware (21.02) has only node 14; either way it is unpacked by hand from a musl build ([how](#if-the-feed-has-no-node-or-too-old-a-one)). The preflight and the installer accept either.                                                                                                                           |
| **mosquitto**  | A build with **websockets**                                                                                                                                               | The browser dashboard connects over websockets. If the router's mosquitto has none, the dashboard cannot work.                                                                                                                                                                                                                                                                                                |
|                | The **dynamic security plugin**, and `mosquitto_ctrl`                                                                                                                     | Every broker account - each node's, each user's, the logger's - is created through it. There is no shared organization password to fall back to, so the installer stops without it.                                                                                                                                                                                                                           |
| **Network**    | Internet access while installing                                                                                                                                          | opkg and npm download from their own servers.                                                                                                                                                                                                                                                                                                                                                                 |
| **Free ports** | 1883 (nodes), 9012 (dashboard websocket), 8080 (dashboard)                                                                                                                | Nothing on OpenWrt uses these by default; LuCI is on 80/443.                                                                                                                                                                                                                                                                                                                                                  |

Better to have, not required: a fixed LAN address (a router has one already), and a drive that
tolerates constant small writes - the server logs readings all day, which is hard on a cheap USB stick.

## Doing it

You need `ssh` access to the router as root. On the router, fetch the two scripts from the `main` branch:

```sh
B=https://raw.githubusercontent.com/mitra42/frugal-iot-server/main/scripts
wget -O openwrt-preflight.sh $B/openwrt-preflight.sh
wget -O install-openwrt.sh   $B/install-openwrt.sh
```

If `wget` complains about https, the router has no TLS support for it yet
(`apk add ca-bundle libustream-mbedtls`, or `opkg update && opkg install ...` on older releases), or download the files on your computer
and copy them across with `scp`.

### 1. Preflight - on each candidate router

Run this first, before changing anything: it says what the router lacks, and step 2 says what to do
about each thing it finds.

```sh
sh openwrt-preflight.sh --dir /mnt/sda1/frugal-iot --install 2>&1 | tee preflight.txt
```

* `--dir` is where you intend to put the server: a path on the drive. The default is `/opt/frugal-iot`.
  If the drive is not set up yet, give the path it will have - the preflight then says what is missing.
* Without `--install` it only reads things, and refreshes the package list. **With `--install` it
  installs node, mosquitto and the other packages**, after asking, so that it can try mosquitto and
  sqlite3 for real rather than guess. That is the same set the installer would put there anyway, but it
  does use the router's own flash: it prints how much is free first. If the flash is nearly full, run
  it without `--install` first.
* It ends with `PASS`/`WARN`/`FAIL` counts and a verdict. **Please send the whole of `preflight.txt`
  for every router you try**, including the ones that fail - which ones fail, and why, is the most
  useful thing this stage can tell us.

Which router to choose is then mostly: one with no `FAIL`, a USB port with a decent drive in it, and
512 MB or more.

### 2. Fixing what the preflight finds

Two `FAIL`s have a fix here, both found on real routers: no usable drive, and no node (or too old a one) in the package feed. Anything else, send `preflight.txt`. Each fix ends by running the preflight again.

Commands are shown for `apk` (OpenWrt 25.12 and later); on older releases - and on GL.iNet's own firmware, which is an older OpenWrt - use `opkg update` once, then `opkg install` instead of `apk add`.

#### A drive the router can see

When the preflight's Storage section says `only ... MB free`, `No USB, SD or NVMe drive is visible`,
or that the directory `is on vfat` / `exfat` / `ntfs`. A USB drive formatted ext4 was invisible on the
test router because the image carried no USB storage driver:

```sh
apk add kmod-usb-storage kmod-fs-ext4 block-mount e2fsprogs
block info                          # is the drive listed now? what is it called? what TYPE?
```

**If `block info` shows it as `vfat`, `exfat` or `ntfs`**, reformat it as ext4 here, on the router -
a Mac or Windows machine cannot make ext4 (macOS Disk Utility offers only exFAT, FAT and Mac
formats). This **erases the drive**, so first check from its size in `block info` that `/dev/sda1`
really is it. GL.iNet's firmware may have mounted it by itself, hence the `umount`:

```sh
umount /dev/sda1                    # "not mounted" is fine
mkfs.ext4 -L frugal /dev/sda1
```

Then tell the router to mount it at boot:

`block detect` writes every mount **disabled** (`enabled='0'`), so `block mount` straight after it
mounts nothing and `df` says `can't find mount point`. The `uci set` line enables the one for
`/mnt/sda1`, whichever entry it is:

```sh
block detect > /etc/config/fstab    # NOTE: replaces your mount configuration - if you already have
                                    #   mounts there, add the new one by hand (LuCI: System > Mount Points)
uci set "$(uci show fstab | sed -n "s/\.target='\/mnt\/sda1'\$//p").enabled=1"
uci commit fstab
block mount
df -h /mnt/sda1                     # should show the drive's size
```

Check that the drive is mounted again after a reboot (`df -h /mnt/sda1`, or LuCI's Mount Points), or
the server will not find its files and will not start.

Then run the preflight again - it is still where you downloaded it, so there is no need to fetch it:

```sh
cd ~
sh openwrt-preflight.sh --dir /mnt/sda1/frugal-iot --install 2>&1 | tee preflight.txt
```

#### If the feed has no node, or too old a one

When the preflight's feed check says `no node package in this feed`, or `node v14... is older than the
20.17 the server needs` (GL.iNet's firmware). An sqlite3 `FAIL` in the same run is usually the same
problem - test it again once node is fixed. Node.js publishes
musl builds, which is what OpenWrt uses, at <https://unofficial-builds.nodejs.org/download/release/>.
Pick a version of 20.17 or later (24.9.0 worked) and the file for your CPU: `linux-arm64-musl` for
aarch64, `linux-x64-musl` for x86_64. **Take the `.tar.gz`, not the `.tar.xz`** - BusyBox `tar` cannot
unpack xz. Put it on the drive, not the router's flash:

If an older run of the preflight installed the feed's too-old node, remove it first, or it stays in
the way: `opkg remove node-npm node` (`apk del ...` on 25.12).

```sh
cd /mnt/sda1
wget https://unofficial-builds.nodejs.org/download/release/v24.9.0/node-v24.9.0-linux-arm64-musl.tar.gz
tar xzf node-v24.9.0-linux-arm64-musl.tar.gz
rm node-v24.9.0-linux-arm64-musl.tar.gz      # the unpacked directory is what is used - keep that
for t in node npm npx; do ln -sf /mnt/sda1/node-v24.9.0-linux-arm64-musl/bin/$t /usr/bin/$t; done
apk add libstdcpp6 libatomic1       # the musl build needs both
node -v; npm -v
```

If `node -v` says a library is missing, that is the `apk add` line. The preflight and installer then
see node on the router and do not look for a package.

The musl build is made on a newer musl than OpenWrt 21.02's. If `node -v` fails with
`symbol not found` rather than a missing library, that is why, and the way on is a newer OpenWrt - on a GL.iNet router, OpenWrt's own release for it in place of GL.iNet's firmware.

Then run the preflight again - it is still where you downloaded it, so there is no need to fetch it:

```sh
cd ~
sh openwrt-preflight.sh --dir /mnt/sda1/frugal-iot --install 2>&1 | tee preflight.txt
```

### 3. Install - on the one you pick

**If this router will relay to a production server** (a bridge), do not use this command: go to
[Bridging to a production server](#bridging-to-a-production-server), which has one thing to do on
production first and its own install command.

```sh
sh install-openwrt.sh --org myfarm --name "My Farm" --email you@example.com \
     --phone +61123456789 --dir /mnt/sda1/frugal-iot
```

* `--org` is 1-10 lower-case letters or digits. It becomes the first part of every MQTT topic, and
  the sensor boards must be flashed with the same one. Pick something you will keep.
* Passwords you do not give are generated and printed at the end. The whole run is also logged to
  `/root/frugal-iot-install-<date>.log` (readable only by root; the generated passwords are in it).
* `--dry-run` checks the arguments and the router and says what it would do, changing nothing.
* It is safe to run again after a failure: steps already done are skipped. Give it the **same**
  `--org` and `--dir` as before - a different `--org` creates a second organization. Passwords already
  set are left alone, and the summary says "unchanged" rather than printing a made-up one.
* It runs the server as root, as most OpenWrt services do. `--user frugal` creates and uses a
  separate account instead, which is tidier but is another thing that has not been tried.

When it finishes it prints the dashboard address and the settings the sensor boards need.

### 4. If something goes wrong

Send back:

1. `preflight.txt`
2. the install log (`/root/frugal-iot-install-*.log`) - or just the end of the terminal output
3. `logread -e frugaliot | tail -50` and `logread -e mosquitto | tail -50`
4. the output of `apk list -I | grep -E 'mosquitto|node|sqlite|zsh'` (`opkg list-installed | grep ...`
   on older releases)

## What is different from a Raspberry Pi, and why it might fail

The installer is the Pi one, redone, so these are the places it can be wrong:

* **No systemd.** The service is a procd init script, `/etc/init.d/frugaliot`. Control it with
  `service frugaliot restart`. Logs go to the system log: `logread -e frugaliot`.
* **`/var` is RAM.** On OpenWrt `/var` is `/tmp`, emptied at every reboot. The broker's password file
  and account database would normally live in `/var/lib/mosquitto`, which would lose every account on
  restart, so the installer keeps them in `/etc/mosquitto/state` and points the configuration there.
  It also moves mosquitto's own persistence (the retained values) there if it was set to a
  RAM path; the original configuration is kept as `/etc/mosquitto/mosquitto.conf.pre-frugal`.
* **No bash, no zsh, no sudo, no apt.** The installer is plain `sh` and installs zsh itself (the
  server's own commands are zsh scripts). BusyBox lacks `install(1)` (it is in `coreutils-install`),
  which stopped the first run, so the installer places files with `cp`, `chown`, `chmod` and `mv`
  instead; and its `tar` cannot unpack `.xz`. `stat`, `sed`, `grep` and `su` worked.
* **The sqlite3 module.** The most likely single failure. If a binary does not exist for your CPU
  and musl, `npm install` will try to compile it, and there is no compiler. The installer stops there
  with the error. A fix exists (compile it on another machine, or use a build environment) but it
  is a different project.
* **The mosquitto package.** Which parts OpenWrt builds in - websockets, the dynamic security plugin,
  `mosquitto_ctrl` - is the main thing nobody here knows. The preflight tries each
  one, and the installer lists every mosquitto package the feed offers into the log.
* **No WiFi fallback network.** On the Pi, a setup network is raised if its WiFi is lost. A router is
  the access point, so this is skipped.
* **Time.** Routers without a battery clock start at an old date until NTP runs. The server stamps
  readings when they arrive, so check the router has the right time.

## After it is running

* **Do not open the ports to the internet.** OpenWrt accepts LAN connections and refuses WAN ones by
  default; leave 1883, 9012 and 8080 that way. HTTPS (needed for over-the-air firmware updates to the
  boards) is not covered here.
* **If `http://<router>:8080/` answers 404** (the dashboard at `/dashboard` may still work), the
  server cannot find its own web pages. An install whose `frugal-iot-init` failed part-way and was
  re-run - as on the first OpenWrt run, before `init` was fixed - keeps a `config.d/server.yaml`
  with `publicdir: ./public`. Set these in `<install dir>/config.d/server.yaml`, then
  `service frugaliot restart`:
  ```yaml
  htmldir: ./node_modules/frugal-iot-client
  nodemodulesdir: ./node_modules
  publicdir: ./node_modules/frugal-iot-server/public
  privatedir: ./node_modules/frugal-iot-server/private
  ```
  Without `publicdir` the home page, `/about.html` and the PWA's `service-worker.js` are missing too.
* **`cd /mnt/sda1/frugal-iot && npx --no frugal-iot-diagnostic`** checks the broker, the server and
  their configuration, and names what is wrong. If something misbehaves, send its whole output. It
  knows it is on a router, but has had less use here than on a Pi - anything it reports that plainly
  does not apply is worth sending too.
* **Removing it:**
  ```sh
  service frugaliot stop; /etc/init.d/frugaliot disable; rm /etc/init.d/frugaliot
  rm -rf /mnt/sda1/frugal-iot                     # your install directory: this deletes the readings too
  rm /etc/mosquitto/conf.d/frugal-iot.conf /etc/mosquitto/aclfile; rm -rf /etc/mosquitto/state
  cp /etc/mosquitto/mosquitto.conf.pre-frugal /etc/mosquitto/mosquitto.conf   # if it exists
  /etc/init.d/mosquitto restart
  ```

## Bridging to a production server

Optional. A bridge relays the router's readings to a production server as well, so the nodes appear
on its dashboard too, while the router carries on by itself whenever the link is down. It is the same
as bridging a Pi - docs/INSTALLATION.md step 11 explains what you get and why.

**Decide before installing**, because the installer does it in one go with `--bridge` (below), and
that is better than adding a bridge afterwards: the organization's logins then come only from
production. Installed without `--bridge`, the router has a login of its own named after the
organization, and production's login of that name, if there is one, can never be used on the router.

**Same organization id on both.** It is the first part of every topic, so `--org` must be the
production organization's id (`dev`, `myfarm`...). Production must have that organization already.

#### Before installing: add the bridge on production

On production's dashboard, as an ADMIN of the organization: the organization's gear icon →
**Bridges** → "Add a bridge", with a short name for this router - `shed`, `northfield`. It only tells
one bridge from another, and the broker account becomes `bridge-<short name>`. It shows a **broker
password** and a **replica token**, once each: copy both. (Production must already accept bridges -
a TLS listener on 8883; INSTALLATION.md 11a, done once per production server.)

#### Installing as a bridge

In place of step 3's command:

```sh
cd ~
sh install-openwrt.sh --org <org-id> --dir /mnt/sda1/frugal-iot \
     --bridge <production host> bridge-<short name>
```

e.g. `--org dev --dir /mnt/sda1/frugal-iot --bridge frugaliot.naturalinnovation.org bridge-shed`.
It asks for the broker password and the replica token at the start, then needs nobody until it
finishes. `--name`, `--email` and `--phone` are not needed, and no login is made for the
organization: production's people arrive when the server starts, with what they may do there, and
the summary says how many. The superuser is the only login of the router's own.

#### What is not shared

* **Projects.** Create on the router's dashboard each project that has nodes at this site, with the
  same name as on production - for a site that is all one project, just that one. A node enrols with
  the router, which refuses a project it does not know. Production's other projects need nothing
  here: their readings never come to the router.
* **What people may do is production's.** Every fifteen minutes the router replaces its copy of the
  organization's permissions - including what is public - with production's, so a change made on
  production reaches the router by itself, and one made on the router's dashboard to those people is
  undone at the next pull. The superuser, and anyone given a login on the router itself, are the
  router's own and are left alone.

#### Bridging a router installed without `--bridge`

```sh
cd /mnt/sda1/frugal-iot
npx --no frugal-iot-addbridge-pi <org-id> <production host> bridge-<short name>
service frugaliot restart
```

It asks for the password, then the token, restarts the broker (nodes reconnect by themselves) and
says whether the bridge connected; the restart starts the pulling of logins. The installer's login
named after the organization stays, with the drawback above.

To undo a bridge: `rm /etc/mosquitto/conf.d/frugal-iot-bridge.conf && /etc/init.d/mosquitto restart`.

## Upgrading

Run the installer that is already in your install directory (use your own directory in place of
`/mnt/sda1/frugal-iot`), with `--upgrade`:

```sh
sh /mnt/sda1/frugal-iot/node_modules/frugal-iot-server/scripts/install-openwrt.sh --upgrade
```

That is the whole of it - there is no separate `npm update` or restart. 

`--dry-run --upgrade` first, if you want to see what it will do. It:

* reads the install directory, the account the server runs as, and the broker address from what the first install set up/
* runs `npm update frugal-iot-server`, and hands over to the **new** release's copy of the installer for the rest - so a release that changes the broker's configuration delivers that change too;
* runs `frugal-iot-init`, brings the broker's configuration and access list up to date, rebuilds the broker's roles and groups, restarts the server, and checks that it answers.

Your logins, organizations, readings and settings are not touched. Do not use the
`install-openwrt.sh` you downloaded for the first install: it is the old release's.

Three things it reports rather than does, so read what it prints:

* **`npm update` may report vulnerabilities**, typically in `uuid`. Ignore that and do not run
  `npm audit fix`; `frugal-iot-init`, a moment later, applies the release's fixes for them.
* **`frugal-iot-init` may list broker settings or access-list lines as missing**, and advise
  `systemctl`. Ignore that too: it runs before the installer updates the broker, and the installer's
  next steps install them, saying if any cannot be (an access list with rules you added by hand is
  left for you, with the missing lines named). What `init` says about the schema (lines only your
  old copy had, kept under `./config-backups/`), and any new setting it says your `config.d/*.yaml` lacks, is worth reading - an upgrade never changes
  your settings, so a new one runs on its default until you add it.
* **A router first installed with a release before 2.0.14 still has the organization's old shared broker
  account**, named after the organization. Nothing uses it any more, but it can read and publish
  anything in the organization, so remove it. The installer warns and prints the commands, with
  your paths: `mosquitto_passwd -D` on the password file, put its ownership back to the broker's
  account, restart mosquitto, and delete `mqtt_password:` from the organization's yaml. A node
  flashed before enrolment existed still logs in with that account, so reflash any such node first,
  or it goes silent.

Afterwards, `logread -e frugaliot` shows the server starting, and the installer's last lines give the
version now running.

## Tested on

| Date | Router | OpenWrt | Node | Server | Result |
| --- | --- | --- | --- | --- | --- |
| 2026-11 | OpenWrt One (Banana Pi), MediaTek Filogic, aarch64_cortex-a53, 986 MB; USB drive, ext4, mounted at `/mnt/sda1` | 25.12.5 with LibreMesh, `apk`, kernel 6.12.94 | v24.9.0 and npm 11.6.0, unpacked by hand (no node in the aarch64 feed) | 2.0.8 | Installed and running: broker (websockets and dynamic security both present), organization, procd service, dashboard. Took five runs: no USB storage driver; no node package; no `install` command; `frugal-iot-init` failing on `extras/grafana`, which also left `server.yaml` unconfigured and made `/` answer 404. All now handled by the scripts or described above, except the `init` fix, which needs a server release to reach a router. |
