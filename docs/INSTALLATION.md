# Installing a Frugal IoT server on a Raspberry Pi

This guide installs a **complete, self-contained Frugal IoT server** on a Raspberry Pi:
an MQTT broker (Mosquitto), the Frugal IoT server, the logger that writes sensor data to disk,
and the web UI. Once installed, the Pi works **offline** — your sensor nodes talk to the Pi,
and you view the data from a phone or laptop on the same Wi-Fi. No internet needed after setup.

If you already have a working Linux server (not a Pi), you do not need this document —
see [README.md](https://github.com/mitra42/frugal-iot-server/blob/main/README.md) instead.

**Read the steps in order.** Anything specific to one board is marked in the step it belongs to,
like this:

> **Pi Zero W:** extra detail that only applies to a Zero W. Skip these on a Pi 4.

> **Status:** followed on hardware — a Raspberry Pi 4 through step 9, and a Pi Zero W through step 8
> (see [Tested on](#tested-on)) — and corrected from what those runs found. HTTPS/OTA in step 10 is
> not written yet. Remaining uncertainties are under [Open questions](#open-questions) — please add
> your findings there as you go.

**Already have a Frugal IoT server running and just want a newer version?** Skip everything below
and go to [Upgrading](#upgrading).

**If a step does not do what it says here**, once you reach step 4 you can run
`npx --no frugal-iot-diagnostic` from your install directory — it inspects the whole installation and
reports what looks wrong. See [When something does not work](#when-something-does-not-work).

Adding `quiet` makes it say nothing at all unless something is wrong, and exit non-zero when it
does, so it can be run periodically rather than only when you already have a problem:
`npx --no frugal-iot-diagnostic quiet`. The word has no dash on purpose — npm parses the command
line itself and never passes a flag through to the script, and `-q` is worse still, because it is
npm's own abbreviation for `--quiet`.

---

## Which Raspberry Pi

Any of these work. What differs is only how long the install takes, and how much of a fight it is:

| Board | Install | Notes |
| --- | --- | --- |
| **Pi 4** (or Pi 5, Pi 3) | About half an hour | The straightforward path. 64-bit, everything installs as ready-made binaries. |
| **Pi Zero 2 W** | Expect longer | 64-bit, so it should avoid the long compile below, but shares the Zero's 512 MB. Not yet tested. |
| **Pi Zero W** (the original) | Allow an afternoon | 32-bit ARMv6. One dependency has to be compiled — about 40 minutes — and 512 MB of RAM is not enough without adding swap. Tested and works. |

A Zero W runs the server perfectly well once installed. It is *installing* that is slow, because a
single 1 GHz core has to unpack several hundred packages and compile one of them.


---
### 0. What you need before you start

**Hardware**

* A Raspberry Pi, per the table above. Any RAM size — a running server uses around 250 MB.
  (Measured on a 4 GB Pi 4: 231 MB in use with the server running.)
* A microSD card. 8 GB is enough for the system and software — a working install occupies about
  5 GB — but sensor data accumulates on this card for as long as the server runs, so 16 GB or larger
  is the safer choice. Class 10 / A1 or better.
* The official Raspberry Pi power supply for your board — USB-C on a Pi 4, micro-USB on a Zero.
  Phone chargers frequently cause random reboots and corrupted SD cards — this is the single most
  common cause of "it doesn't work".
* A way to write the SD card from your laptop: a built-in SD slot or a USB card reader.
* Note that you will often need an adapter from the SD format the Pi uses to the SD format of most laptop readers.

> **Pi Zero W:** its Wi-Fi is 2.4 GHz only, so it cannot see a 5 GHz-only network. It has no
> Ethernet socket either, so the cable trick in step 2 is unavailable — have the micro-HDMI cable
> and a keyboard to hand instead. Note micro-USB for power and a micro-USB OTG adapter for the
> keyboard: different cables from a Pi 4.

**Software and information**

* A laptop or desktop (Mac, Windows or Linux) with [Raspberry Pi Imager](https://www.raspberrypi.com/software/) installed.
* The name (SSID) and password of the Wi-Fi network the Pi will join.
* Your two-letter Wi-Fi country code (`GB`, `US`, `IN`, `AU`, …). The Pi's Wi-Fi radio stays
  switched off until a country is set, so this is not optional.

**Assumptions**

* The Pi is **headless** — no monitor, no keyboard. You will drive it entirely over SSH from your laptop.
* The Pi joins your Wi-Fi network, and your laptop is on the same network.
* You are comfortable typing commands into a terminal, but you are not assumed to know Linux administration.
* Anything shown as `<something>` is for you to substitute.

**Have these to hand in case the headless setup does not come up**

* An Ethernet cable from the Pi to your router — the simplest way in if the Pi does not appear on
  the Wi-Fi, and you can then sort the Wi-Fi out over SSH (step 2).
* A micro-HDMI to HDMI cable plus a monitor, and a USB keyboard — for when the Pi is nowhere near the
  router, or you want to see boot messages.

### 1. Write the operating system to the SD card

We use **Raspberry Pi OS Lite** — the version with no desktop. The Pi is a server;
a desktop would only consume memory and SD card space.

1. Insert the SD card into your laptop and start Raspberry Pi Imager.
2. **Choose Device** → your board.
3. **Choose OS** → *Raspberry Pi OS (other)* → *Raspberry Pi OS Lite (64-bit)*.
   * **On a Pi Zero W choose *Raspberry Pi OS Lite (32-bit)*** — the 64-bit images will not boot on
     its ARMv6 processor. (A Pi Zero **2** W is 64-bit, so it takes the 64-bit image like a Pi 4.)
4. **Choose Storage** → your SD card. Check the size shown matches your card — this erases it.
5. Click **Next**. When asked *"Would you like to apply OS customisation settings?"*, choose
   **Edit Settings** — everything below depends on it.
6. Set hostname to `frugaliot` (this guide assumes that name throughout). Click "Next", do **NOT** "Skip Customization"
7. Set your Capital; TimeZone; and Keyboard
8. Set username and password. This guide assumes username `pi`. Choose a real password — the Pi will accept SSH logins.
9. Enter your Wi-Fi SSID, password 
   * And country code if requested - some versions do not request it any more.
   * Type the SSID exactly as the network broadcasts it, including capitals. Imager does not store
     your Wi-Fi password; it converts it into a 64-character key using the SSID, so a mistyped SSID
     produces a key that fails even though the password was right.
   * If the Pi does not join the network, a mistyped SSID or password is much the likeliest cause -
     neither is echoed back to you here, and Imager combines the two into a key, so a slip in either
     looks the same later. Step 2 fixes it in a couple of minutes with `nmtui`.
   * A WPA3 network cannot use the key Imager derives at all, so on one of those expect to finish the
     Wi-Fi setup with `nmtui` regardless.
10. Enable SSH, either choose *Use password authentication* or paste your public key if you already use SSH keys.
11. Leave Raspberry Pi Connect off for now - feel free to experiment with this, as we haven't yet. 
12. Confirm that you want to save settings and write to the card, and click through operating system prompts wanting to stop you ! 

Writing and verifying takes several minutes.

Eject the card, put it in the Pi, connect power.

The first boot resizes the filesystem and reboots itself. Give it **two to three minutes** before
expecting it to answer.

### 2. Log in over the network

From your laptop's terminal:

```
ssh pi@frugaliot.local
```
> **Pi Zero W:** This can take a long time to connect, try `ping frugaliot.local` first to check it is alive

Say `yes` to the fingerprint question, then give the password you set in Imager.

**If that logged you in, go straight to step 3.** The rest of this step is for when it did not.

**If `frugaliot.local` is not found**, the `.local` (mDNS) name is not reaching you. In order of ease:

* Wait another minute and try again — the Pi may still be on its first boot.
* Log in to your Wi-Fi router's admin page and look for a device called `frugaliot` in its
  list of connected clients; note its IP address and use that instead: `ssh pi@192.168.1.42`.
* **Plug an Ethernet cable from the Pi into your router.** Nothing needs configuring — the Pi picks
  up an address, and `ssh pi@frugaliot.local` then works over the cable. This is the least effort
  way in if the Pi is within reach of the router, and once you are logged in you can sort the Wi-Fi
  out over SSH with `nmtui` as below, no monitor or keyboard needed. Unplug the cable afterwards and
  check that Wi-Fi alone still gets you in. (Not an option on a Pi Zero — no Ethernet socket.)
* Plug in the HDMI and keyboard, log in at the console, and run `ip addr` to read the IP address,
  and `sudo journalctl -b | grep -i wpa` to see why Wi-Fi failed. Use this when the Pi is nowhere
  near the router, or when you want to see boot messages.

**If Wi-Fi did not connect at all** — `ip addr` shows no address on `wlan0`, and the journal has
`WPA: 4-Way Handshake failed - pre-shared key may be incorrect` — then the Pi found your network
but was refused. At the console, fix it interactively:

```
sudo nmtui
```

Choose *Activate a connection*, pick your network, and type the Wi-Fi password. (*Edit a
connection* changes the stored one instead.) This works where Imager did not, because you are
giving NetworkManager the passphrase itself rather than the key Imager derived from it.

To see what Imager actually stored, before or after fixing it:

```
sudo grep -H -e ssid -e psk /etc/NetworkManager/system-connections/*.nmconnection
```

A 64-character hexadecimal `psk` is normal — that is your password combined with the SSID, not a
corrupted value. You can check whether it is the *right* key by deriving it yourself and comparing:

```
wpa_passphrase '<SSID exactly as broadcast>' '<the password you typed into Imager>'
```

A key that does not match means the SSID or the password did not reach Imager as intended. A key
that does match, yet still does not connect, is a fault in the profile Imager wrote rather than in
the password — either way `nmtui` is the fix, and it is not worth more time than that.
(`sudo nmcli device wifi list` shows each nearby network's SSID and whether it is WPA2 or WPA3;
WPA3 cannot use a derived key at all.)

## 3-8. The short way: one script

Steps 3 to 8 below can be done for you. Once you can ssh into the Pi (steps 1 and 2, which need a
person with an SD card):

```
curl -fSLO https://raw.githubusercontent.com/mitra42/frugal-iot-server/main/scripts/install-pi.sh
bash install-pi.sh --org myfarm --name "My Farm" --email you@example.com --phone +61123456789
```

It asks for anything it needs that you did not pass, says what it is doing as it goes, and stops at
the first thing that fails - leaving a log, and telling you to run `frugal-iot-diagnostic`.
`--dry-run` checks the arguments and shows the plan without touching the machine.

**It is safe to run again, as many times as you like.** Every step that changes something checks
first and says `already done:` instead, so a run that stopped half way carries on from where it got
to rather than starting over. That matters most on a Pi Zero W, where compiling `sqlite3` takes
about 40 minutes and is not repeated once it has succeeded. It is also how to pick up a fix: re-run
it after upgrading the package and it will put right anything the newer version installs differently.

Three things it will tell you it cannot mend by itself, rather than looping:

* a mosquitto with no dynamic security plugin, which every broker account is created through;
* a `sqlite3` that still will not load after being rebuilt;
* a `/var/lib/mosquitto/dynamic-security.json` that exists while `config.d/secrets.yaml` has no
  `dynsec_admin_password` - a previous run stopped between creating the one and recording the other,
  and the password it chose was never written down. It tells you to delete that file and run again.

**Passwords.** You are asked for the two you will actually type - the `superuser` login and the
organization's web login - twice each, not echoed, and pressing Enter has one generated instead.
`--superuser-password` and `--login-password` skip the prompts, `--random-passwords` generates both,
and `--yes` asks nothing at all, which is what to use over ssh with no terminal. A password you
chose is not written to the log; a generated one has to be, or you would have no way of knowing it.

It also asks for the password of **the login you are using on the Pi** (`pi`, normally), and gives
that same password to the setup network the Pi raises if it ever loses its WiFi - see
[Moving the Pi to another WiFi network](#moving-the-pi-to-another-wifi-network). Then whoever moves
the Pi needs to know only one password. Linux keeps only a scrambled (hashed) form of a login
password, so the installer cannot read it; it checks that what you type matches, so a typing slip
does not give the network a password nobody knows. Press Enter instead to give the network a password
of its own, or pass `--ap-password`. WiFi needs 8 to 63 characters, so a shorter login password
cannot be reused. `--no-setup-ap` leaves the setup network out.

There is no organization *broker* password among them, because there is no such thing any more:
nodes are issued their own credential when they enrol, browsers derive their own when they log in,
and the server's logger has its own. `--broker-password` is accepted from an older command line and
ignored.

**It tells you whether a reboot is needed**, rather than leaving you to wonder — it notices a kernel
or boot-firmware package in the upgrade, the images in `/boot` changing underneath it, and
`/var/run/reboot-required`. If none of those happened it says so, and there is nothing more to do.

Fetch it with `curl -O` and then run it, rather than piping curl into bash - piped, it has no
terminal to ask questions at.

It finishes with a live server and a tested broker. It cannot do step 9, pointing your nodes at it,
because a node learns its broker by being flashed with it - so it prints what to build into them:
the broker host, the organization, and the organization's **enrolment secret**. A node presents that
secret once, is issued a broker credential of its own, and stores it; the secret grants nothing else,
no read and no write. Nor can it do step 10, HTTPS.

The steps below are what it does, in the same order, if you would rather do it by hand or need to
understand what went wrong, otherwise skip to Step 9.


### 3. Update the operating system and install the prerequisites

Logged in, bring the system up to date and reboot:

```
sudo apt update
sudo apt full-upgrade -y
sudo reboot
```

Wait a minute, then `ssh pi@frugaliot.local` again.

**Find the Pi's IP address**, because later steps can need it — for the broker URL if you will view
the dashboard on a phone, and for your sensor nodes. From your laptop:

```
ping -c1 frugaliot.local
```

The address it prints is the Pi's. That is easier than hunting through your router's admin pages,
which you may not have the password for.

**Recommended:** if you can get into your router, give the Pi a fixed (reserved) IP address, so that
address does not change. Sensor nodes and phones then have something stable to talk to even where
`.local` names do not work.

Now the packages the server needs. Which set depends on whether this is a **32-bit or a 64-bit
installation** — and that is not the same question as which board it is, so check rather than assume:

```
dpkg --print-architecture
```

`arm64` is a 64-bit installation; `armhf` is a 32-bit one. **Do not use `uname -m` for this.** It
reports the *kernel*, and Raspberry Pi OS 32-bit boots the 64-bit kernel by default on any board
that can run it — so a Pi 4 running the 32-bit image answers `armv8l` there while every binary on
it is 32-bit.

**If it said `arm64`:**

```
sudo apt install -y nodejs npm sqlite3 zsh
node -v
```

**If it said `armhf`** (any 32-bit installation, on a Pi Zero W or a Pi 4 alike) — three more
packages, because no ready-made binary is published for 32-bit ARM, so part of the server is
compiled in step 4 and a Lite image has no compiler:

```
sudo apt install -y nodejs npm sqlite3 zsh build-essential python3-dev python3-setuptools
node -v
```

> Skipping those three on a 32-bit installation does not fail until step 4, and then it fails deep
> inside pages of `gyp` output, ending in `ModuleNotFoundError: No module named 'distutils'`. If you
> are reading this after seeing that, install them and run step 4 again — nothing is lost.

What each is for:

* `nodejs` — the server needs **Node 20.17 or later**. Current Raspberry Pi OS (Debian 13, trixie)
  provides 20.19.2, which is fine, on 32-bit as well as 64-bit. Older images shipped Node 18, which
  is too old. If `node -v` reports anything below 20.17, install a current version from
  [NodeSource](https://github.com/nodesource/distributions) instead.
* `npm` — installs the server; it is a separate package from `nodejs` on Debian.
* `sqlite3` — the database the server keeps its accounts in.
* `zsh` — the setup commands in step 6 are zsh scripts.
* `build-essential`, `python3-dev`, `python3-setuptools` — only needed where something has to be
  compiled. `python3-setuptools` is the non-obvious one: the build uses node-gyp 8, which imports
  Python's `distutils`, removed in Python 3.12, and setuptools puts an importable `distutils` back.
  Without it step 4 ends in `ModuleNotFoundError: No module named 'distutils'`.

Now two settings that make the SD card last longer. A card wears out from being written to, and
these are the two places the system writes constantly without being asked to:

```
# Cap the systemd journal, which by default is allowed to grow to a tenth of the card
sudo mkdir -p /etc/systemd/journald.conf.d
printf '[Journal]\nSystemMaxUse=16M\nSystemMaxFileSize=4M\n' | sudo tee /etc/systemd/journald.conf.d/frugal-iot.conf
sudo systemctl restart systemd-journald

# Swap out to the card only when there is genuinely no alternative
echo 'vm.swappiness=1' | sudo tee /etc/sysctl.d/99-frugal-iot-swappiness.conf
sudo sysctl --system | grep swappiness
```

The `grep` should print `vm.swappiness = 1`. Both survive a reboot. There is more about what wears a
card out, and how to see whether yours is being written to hard, under
[Wear and tear on the SD card](#wear-and-tear-on-the-sd-card) — but nothing else there needs doing
during the install.

> **Pi Zero W: add swap before going on.** 512 MB is not enough to unpack what step 4 downloads, and
> running out does not fail cleanly — the board stops answering SSH and ping, and has to have its
> power pulled. Raspberry Pi OS enables zram, which is **not** sufficient here, because compressed
> RAM does not help when the working set is genuinely large. Add a real swap file (`dphys-swapfile`
> is not on the Trixie Lite image, so make it directly):
>
> ```
> sudo fallocate -l 2G /swapfile
> sudo chmod 600 /swapfile
> sudo mkswap /swapfile
> sudo swapon /swapfile
> free -h                                              # should show 2.0Gi of swap
> echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
> ```
>
> **No reboot needed** — `swapon` takes effect at once, which the `free -h` line confirms. The
> `/etc/fstab` entry only matters later, so that the swap comes back after a reboot rather than
> having to be turned on by hand. Go straight on to step 4.
>
> Swapping to an SD card is slow, and wears it. That is the trade: the install takes longer, but it
> finishes instead of hanging. The `vm.swappiness=1` set above keeps the swap file available for
> emergencies like this one without it being used routinely afterwards.

### 4. Install the Frugal IoT server

The server is an npm package. Make a directory for this server to live in and install it there —
that directory will hold your configuration, your data, and your database, while npm looks after
the software itself underneath it in `node_modules`.

**On a 64-bit installation** (`dpkg --print-architecture` said `arm64`) — a few minutes, everything
arrives as ready-made binaries and nothing is compiled:

```
mkdir ~/frugal-iot
cd ~/frugal-iot
npm install frugal-iot-server
```

**On a 32-bit installation** (`armhf`) `sqlite3` is compiled here — a few minutes on a Pi 4, about
40 on a Pi Zero W. On a board with under about a gigabyte of memory add `--maxsockets 1 --no-audit
--no-fund`, which makes npm do one thing at a time: that lowers its peak memory as well as being
kinder to the SD card. This is the slow part; leave it running:

```
mkdir ~/frugal-iot
cd ~/frugal-iot
npm install --maxsockets 1 --no-audit --no-fund frugal-iot-server
```

That pulls in the web UI (`frugal-iot-client`) and the logger (`frugal-iot-logger`) as well.

> **Pi Zero W: check that the compiled part actually built.** npm can report success while leaving
> it out, and nothing else looks wrong when that happens — the server just refuses to start later.
>
> ```
> node -e "require('sqlite3'); console.log('sqlite3 native module loads OK')"
> ```
>
> If that throws `Could not locate the bindings file`, build just that package:
>
> ```
> time npm rebuild sqlite3 --foreground-scripts
> ```
>
> **This takes around 40 minutes on a Zero W** — it is compiling SQLite itself on one slow core. As
> long as it is producing output it is working; `--foreground-scripts` is what lets you see that. If
> the board locks up, pull the power, boot it, and run the same command again: work already done is
> kept, so each attempt gets further.
>
> Most of what is being installed is not Frugal IoT. The logger depends on `firebase-admin`, which
> brings in the Google Cloud SDK — around 40 packages and 30 MB — and that is what the board
> struggles with. It is only used by organizations that configure a `firebase:` section.
> TODO make that dependency optional in frugal-iot-logger, so small boards can skip it.

Then set the directory up:

```
npx --no frugal-iot-init
```

This copies in the configuration files, creates the `data`, `ota` and `config.d/organizations`
directories, and creates the database. It never overwrites anything already there, so it is also
what you run after an upgrade to pick up newly added configuration.

Everything from here on is run from `~/frugal-iot`, and `npx` is how you run the server's commands
without having to know where npm put them.

**Point the server at your own broker.** Out of the box the server talks to the shared broker at
naturalinnovation.org. Edit the MQTT config:

```
nano config.d/mqtt.yaml
```

Replace its contents with:

```
broker: ws://frugaliot.local:9012
```

This one URL is used both by the server's own logger and by the browser UI, so it has to be a
WebSocket (`ws://`) address that **your phone or laptop browser** can reach, not just one that
works on the Pi.

> `frugaliot.local` is known to work from a laptop and from an iPhone. Android phones generally
> cannot resolve `.local` names, so if you will view the dashboard on Android, put the Pi's IP
> address here instead — `broker: ws://192.168.1.42:9012`, using the address `ping -c1
> frugaliot.local` reported in step 3 — and reserve that address in your router if you can, so it
> does not change under you.

### 5. Install and configure the MQTT broker (Mosquitto)

Sensor nodes publish their readings to an MQTT broker; the Frugal IoT logger subscribes to it and
writes the readings to disk; the web UI subscribes to it to show live values. On an offline Pi,
the broker runs on the Pi itself.

```
sudo apt install -y mosquitto mosquitto-clients
```

Mosquitto out of the box only listens on the Pi itself, and speaks only plain MQTT. Frugal IoT
needs two listeners: plain MQTT on port 1883 for the sensor nodes, and MQTT-over-WebSockets on
port 9012 for the browser. The package ships that configuration. It names the broker's **dynamic
security plugin**, whose path differs between distributions, so fill that in as you copy it — from
your install directory:

```
cd ~/frugal-iot
PLUGIN=$(ls /usr/lib/*/mosquitto_dynamic_security.so | head -1); echo "$PLUGIN"
sed "s|^plugin PLUGIN_PATH_SET_BY_INSTALLER|plugin ${PLUGIN}|" node_modules/frugal-iot-server/extras/mosquitto.conf \
  | sudo tee /etc/mosquitto/conf.d/frugal-iot.conf >/dev/null
```

If `echo` printed nothing, this mosquitto has no dynamic security plugin, and Frugal IoT cannot work
without it: every account on the broker — each node's, each browser's, the logger's — is created
through it.

(Everything in `/etc/mosquitto/conf.d/` is read in addition to the packaged
`/etc/mosquitto/mosquitto.conf`, which keeps its own settings for logging and persistence.)

It also says how long the broker holds messages for a node that is asleep. Nodes keep their
session with the broker across a sleep, so a setting changed on the dashboard while a node sleeps
is held and handed over when it wakes - up to `max_queued_messages` (1000) per node, for up to
`persistent_client_expiration` (14 days) of not reconnecting, after which the node simply
subscribes afresh. Holding them across a broker restart relies on `persistence true` in the
packaged `mosquitto.conf`, which Raspberry Pi OS and Debian both ship; check with
`grep persistence /etc/mosquitto/mosquitto.conf`.

That file also turns off the broker's per-connection logging, because a node on a weak signal
reconnects constantly and each of those lines is a write to the SD card. Nothing is lost — the
readings themselves are recorded by the server, and everything else the broker says, including why
it refused to start, still goes to `/var/log/mosquitto/mosquitto.log`. If you are chasing a node
that keeps dropping off the network, comment out `connection_messages false` and restart the broker.

That configuration names a password file, and Mosquitto will not start if the file is missing, so
create an empty one. On a Pi it stays empty — every account lives in the plugin:

```
sudo install -o mosquitto -g mosquitto -m 600 /dev/null /var/lib/mosquitto/passwords
```

The plugin keeps its accounts in a state file, which also has to exist before the broker will
start. This creates it, holding the one administrative account the server uses to create all the
others, and records that account's password in `config.d/secrets.yaml`:

```
npx --no frugal-iot-dynsec-init
sudo install -o mosquitto -g mosquitto -m 600 dynamic-security.json /var/lib/mosquitto/dynamic-security.json
rm dynamic-security.json
```

It goes on to tell you to add the two `plugin` lines to the configuration — the file you copied
above already has them.

That makes an empty file belonging to the `mosquitto` user, readable by nobody else — one command
instead of a `touch`, a `chown` and a `chmod`.

> The ownership matters, and is easy to get wrong. Mosquitto warns unless the password file belongs
> to whoever opened it, and the broker runs as the `mosquitto` user — so the file belongs to
> `mosquitto`, and it lives under `/var/lib/mosquitto` (which that user owns) rather than
> `/etc/mosquitto` (which root owns). The plugin's state file is the same, for the same reason.

Start the broker and have it start at every boot:

```
sudo systemctl enable mosquitto
sudo systemctl restart mosquitto
systemctl status mosquitto
```

`systemctl status` should say `active (running)`, and returns you to the prompt. (If the output is
long enough that it opens a pager instead, `q` gets you out.) If it is not running,
`sudo journalctl -u mosquitto -n 50` will show what it objected to.

**Check both listeners are open:**

```
ss -tln | grep -E '1883|9012'
```

Both ports should be listed, on `0.0.0.0` (or `*`) rather than `127.0.0.1` — if they are missing,
Mosquitto did not read the config file. Then check that it is asking for credentials, by
deliberately connecting with a wrong password:

```
mosquitto_sub -h localhost -u nobody -P wrong -t '#'
```

`Connection Refused: not authorised` is the **success** case here — the broker answered and
requires an account. There are no accounts yet but the plugin's own; step 6 creates the first ones,
and there is a fuller test at the end of it.

> If Mosquitto did not start, `npx --no frugal-iot-diagnostic` will tell you why in one step — most often
> that the password file its configuration names does not exist. Note that `systemctl status` and
> the journal only show an exit code; the actual reason is in Mosquitto's own log, which the
> diagnostic reads for you. See [When something does not work](#when-something-does-not-work).

### 6. Create your accounts and your organization

The database was created by `npx --no frugal-iot-init` in step 4, holding two accounts. One is
`everyone`, which nobody logs in as — it exists so that permissions granted to all logged-in users
have somewhere to live. The other is `superuser`, this server's administrator, which is given admin
rights over every organization you create. It starts with no password and cannot be logged into
until you give it one:

```
npx --no frugal-iot-setpassword superuser "<a-good-password>"
```

Use the same command later if you ever need to reset a password — for `superuser` or for any
other account.

Frugal IoT groups devices as **organization → project → device**. Create yours:

```
npx --no frugal-iot-addorganization myfarm "My Farm" you@example.com +61123456789 "<your-login-password>"
```

The arguments are: organization id, display name, your email, your phone (`+` and digits only), and
the password you will log in with. That one command writes `config.d/organizations/myfarm.yaml`,
creates a login account named after the organization (`myfarm`) with that password, grants it admin,
read, write and OTA rights, creates its OTA directory, **and builds the organization's roles and
groups on the broker** — which is why the broker had to be set up first.

* **Organization id `myfarm`** — must be 1–10 lower-case letters or digits. It becomes the first part
  of every MQTT topic, so it must match what your sensor nodes are configured to publish to.
* **There is no organization broker password.** Nodes are issued their own credential when they
  enrol, browsers derive one from your login, and the server's logger has its own.

Two shorter forms create no login. `myfarm "My Farm" <existing-login>` makes a login that already
exists the organization's administrator. `myfarm "My Farm"` leaves only `superuser` able to
administer it — useful for setting a server up before you are onsite: the organization's
administrator registers on the web page there, and `superuser` gives them ADMIN, READ, WRITE and
OTAUPDATE on the dashboard's People card.

**Now the full broker test.** The organization has two broker accounts of the server's own: its
logger, which reads everything in it, and an admin account, which may publish anywhere in it. Their
passwords are derived from `config.d/secrets.yaml`, and these print them — a username, then a
password:

```
node node_modules/frugal-iot-server/scripts/broker-credential.js logger myfarm
node node_modules/frugal-iot-server/scripts/broker-credential.js orgadmin myfarm
```

In your SSH session subscribe as the logger:

```
mosquitto_sub -h localhost -u myfarm-logger -P '<the logger password>' -t 'myfarm/#' -v
```

It should sit there silently — no error, no exit. Open a **second** SSH session to the Pi and
publish something as the admin account:

```
mosquitto_pub -h localhost -u myfarm-admin -P '<the admin password>' -t 'myfarm/test/hello' -m '42'
```

`myfarm/test/hello 42` appearing in the first window proves the plugin's accounts and the port 1883
listener your sensor nodes use are all working. The WebSocket listener on 9012 gets exercised by the
browser in step 7. Leave the subscriber running if you like — it is a useful window onto what your
nodes are doing. (`Ctrl-C` stops it.)

If you get `Connection Refused: not authorised`, the broker does not have the organization's
accounts yet — `addorganization` will have said so if it could not reach the broker. Make it match
the database with `npx --no frugal-iot-rebuild-dynsec`. `npx --no frugal-iot-diagnostic` checks the
logger of every organization you have, and reports which ones the broker actually accepts.

### 7. Start the server by hand and check it

From your install directory — `npx` looks for the server in the current directory's `node_modules`,
so this only works there:

```
cd ~/frugal-iot
npx --no frugal-iot-server
```

> If npx answers with `Need to install the following packages: frugal-iot-server` and asks to
> continue, you are in the wrong directory. Say no, `cd ~/frugal-iot`, and try again — otherwise
> npx fetches a throwaway copy that has none of your configuration.

It lists each configuration file as it reads it, then:

```
readYamlConfigFile ./config.yaml
readYamlConfigDir ./config.d
    ... one line per configuration file ...
Broker ws://frugaliot.local:9012 - organizations: myfarm
Doing OTA updates at /ota_update from /home/pi/frugal-iot/ota
Serving /node_modules from ./node_modules
User Database exists
Opened user database
Exec-ed starting SQL
Created logger client for API integration
Created push manager for Farm-Platform data push
Mounted API routes at /api
Added API error handler
Serving /data from ./data
Server starting on port 8080
mqtt myfarm connecting
mqtt myfarm connect
Subscribing topic myfarm/# 0
```

Check the `Broker` line names your own broker and your organization. The lines that matter most are
the last three: `mqtt myfarm connect` means the server reached the broker and authenticated, and
`Subscribing topic myfarm/#` means it is listening for your nodes. If instead you see repeated
`mqtt myfarm close`, `offline`, or `Not authorized`, the broker URL or the password is wrong — recheck
`config.d/mqtt.yaml` and that the password in `config.d/organizations/myfarm.yaml` matches the `myfarm`
broker account.

Once nodes are reporting, each reading is logged as it arrives, so this output keeps scrolling.

Now open a browser on your laptop or phone at:

```
http://frugaliot.local:8080
```

(or `http://<the Pi's IP>:8080`).

> On a Mac, the browser will ask something like *"Allow Google Chrome Helper to find devices on
> local networks"* the first time. **Allow it** — without that permission the browser cannot look up
> `frugaliot.local`, nor reach the broker at that name, so the page and the live data both fail.

You land on the Frugal IoT home page. Click **Dashboard**, and log in as username `myfarm` with the
login password you gave `frugal-iot-addorganization`. (`superuser` and its password work too.)

Once you are through to the dashboard and have selected your organization, its MQTT status should
show **connected**. That is the browser authenticating to the broker as you, over the
WebSocket listener on port 9012, from a different machine — the last untested piece of the chain.
If it does not connect, check that the `broker:` URL in `config.d/mqtt.yaml` is one this browser can
actually resolve: a phone that cannot look up `.local` names needs the Pi's IP address there instead.

Until a sensor node reports in there will be no data to look at, but the dashboard should load.

> Anything wrong here — the server not starting, `mqtt myfarm close` instead of `connect`, the page not
> loading, the MQTT status not reaching *connected* — is worth a `npx --no frugal-iot-diagnostic` in
> another terminal before digging in by hand. It tests the same chain from the Pi's side: broker
> logins, the three ports, and the web server.

Stop the server with `Ctrl-C` before continuing.

### 8. Run the server as a service

So that it starts automatically at boot and restarts if it crashes. The file that
`npx --no frugal-iot-init` put in `extras/` already describes this installation — user `pi`, installed
into `/home/pi/frugal-iot` — so it needs no editing:

```
sudo cp extras/frugaliot.service /etc/systemd/system/frugaliot.service
sudo systemctl daemon-reload
sudo systemctl enable --now frugaliot
systemctl status frugaliot
```

`enable --now` both starts it and sets it to start at boot. `status` should report
`active (running)`.

> Only if you departed from this guide — a different username, or a directory other than
> `~/frugal-iot` — edit `User`, `WorkingDirectory` and `ExecStart` in
> `/etc/systemd/system/frugaliot.service` to match, then `sudo systemctl daemon-reload` and
> `sudo systemctl restart frugaliot`. `WorkingDirectory` is the important one: it is where the
> server looks for its configuration and database.

To watch its log output, which is where the `mqtt myfarm connect` and incoming-reading messages now go:

```
journalctl -u frugaliot -f
```

Reboot the Pi (`sudo reboot`), wait a couple of minutes, and check `http://frugaliot.local:8080`
still answers. Your server is now installed.

### 8a. A setup network, for when the Pi loses its WiFi

A Pi on WiFi that is moved to another site, or whose router is replaced, cannot be reached, and
changing its WiFi needs a login. [comitup](https://davesteele.github.io/comitup/) fixes that: when
no saved network is in range, the Pi raises a network of its own, `frugaliot-bridge-setup`. Its page
lists the WiFi networks the Pi can see and takes the password for one.
[Moving the Pi to another WiFi network](#moving-the-pi-to-another-wifi-network) is how it is used.

**Write comitup's configuration before installing it.** Installing the package starts it at once,
and without this file it uses its defaults: a network called `comitup-<nnn>` with **no password**,
raised straight away if the Pi has no WiFi connection at that moment.

```
sudo install -m 600 /dev/null /etc/comitup.conf
sudo nano /etc/comitup.conf
```

Put these two lines in it. The password is normally the one for the `pi` login, so that whoever moves
the Pi needs only one. WiFi needs 8 to 63 characters.

```
ap_name: frugaliot-bridge-setup
ap_password: <the pi login password>
```

Do not call it `frugaliot`. comitup announces its name on the network too, and announcing the Pi's own
name a second time stops `frugaliot.local` resolving for up to 15 minutes after each reconnect.

Then install comitup, and the watchdog that covers two ways comitup alone can strand a Pi (the
comments in `extras/frugaliot-ap-watchdog` give both):

```
sudo apt-get install -y -o Dpkg::Options::=--force-confold comitup
sudo install -m 755 node_modules/frugal-iot-server/extras/frugaliot-ap-watchdog /usr/local/sbin/
sudo install -m 644 node_modules/frugal-iot-server/extras/frugaliot-ap-watchdog.service \
                    node_modules/frugal-iot-server/extras/frugaliot-ap-watchdog.timer /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now frugaliot-ap-watchdog.timer
```

`--force-confold` keeps the `/etc/comitup.conf` you just wrote, instead of stopping to ask about the
one the package ships. `systemctl is-active comitup` should say `active`. The Pi stays on its WiFi;
nothing changes until that WiFi goes away.

### 9. Point your sensor nodes at the Pi

A node is flashed with an **enrolment secret**,
presents that once, and is issued a broker credential of its own which it stores. The secret grants only one thing — "create a node in this organization" — so it is not the thing to guard, and a node that is stolen cannot be used to read anyone else's data.

**First, get the enrolment secret.** On the dashboard on the Pi: **gear icon → Nodes → Enrolment secret**. It prints the lines ready to paste. 
(It is also in `config.d/secrets.yaml` as `enrolment_myfarm`.)

**Second, check the project exists.** A node states which project it is in, and enrolling into one the server does not know is refused. The organization you made in step 6 starts with none, so create one on the dashboard before flashing.

Then, on your workstation, in the PlatformIO project's `platformio-secrets-local.ini` for example ...:

```ini
[common]

build_flags_secrets =
    '-D SYSTEM_FRUGAL_ORG="myfarm"'
    '-D SYSTEM_FRUGAL_PROJECT="lotus"'
    '-D SYSTEM_MQTT_HOST="frugaliot.local"'
    '-D SYSTEM_MQTT_ENROL_URL="http://frugaliot.local:8080/enrol"'
    '-D SYSTEM_MQTT_ENROL_SECRET="<the secret from the dashboard>"'
```

Note `http`, not `https`, in the enrol URL: a Pi on your own network has no certificate, and step 10 is where that may change in the future. The defaults in `platformio.ini` point at the production server, so all five
lines are needed to aim a build at your Pi.

The sketch itself calls:

```cpp
frugal_iot.configure_mqtt_enrolled(SYSTEM_MQTT_HOST, SYSTEM_MQTT_ENROL_SECRET);
```

which is already what the examples do. Then rebuild and flash as usual. The node enrols on first boot and appears on the dashboard by itself.

> If the node does not connect, try the Pi's IP address in place of `frugaliot.local`, in both the
> host and the enrol URL. Resolving `.local` names needs mDNS support in the firmware, which is not
> something this guide has confirmed; an IP address avoids the question entirely, which is why step
> 3 suggests reserving one for the Pi in your router.

> A node whose enrolment is refused — wrong secret, unknown project, or awaiting approval — retries
> every half hour rather than giving up, because nobody can reach a node in a field to reboot it.

**To rotate the secret**, add a new line above the old one in `config.d/secrets.yaml` and leave the
old one there until every node flashed with it has enrolled. Deleting it first strands them.

You can watch nodes arriving without involving the UI, using the subscriber from step 6:

```
mosquitto_sub -h localhost -u myfarm-logger -P '<the logger password>' -t 'myfarm/#' -v
```

Every reading from every node should scroll past. Seeing anything here also proves the broker's
port 1883 is reachable from off the Pi, which is what the nodes need.

### 9a. Optional: outgoing mail, so people can reset a forgotten password

Without this, a forgotten password can only be fixed by you, on the Pi, with
`npx --no frugal-iot-setpassword <username> <new-password>`. 

Until you set this up, the login page's "Forgot password?"
link says "Password reset is not available on this server".

An offline Pi cannot send mail at all, so skip this unless it has internet access.

Mail sent straight from a home broadband connection is almost always treated as spam, so this
relays through somebody else's SMTP server rather than sending directly. Gmail is the usual choice
and is written out in full below; any other provider works the same way.

#### With Gmail

Use a Google account you are willing to have the Pi send as. A separate account for the purpose is
better than your own mailbox — the password ends up in a file on an SD card in a shed.

**1. Turn on 2-Step Verification** on that account, at
<https://myaccount.google.com/signinoptions/twosv>.

This is not optional and it is where most people get stuck: **app passwords do not exist until
2-Step Verification is on**. Until then the page in step 2 simply says the setting is not available,
without explaining why.

**2. Create an app password** at <https://myaccount.google.com/apppasswords>.

Type a name for it — anything you will recognise later, such as `Frugal IoT Pi` — and create it.
Google shows you **16 lowercase letters, in four groups of four**, once. Copy them now; you cannot
come back and read it again, only delete it and make another.

The groups are only there to make it readable. **Type it into the config with the spaces removed**,
as one 16-character word.

**3. Fill in `config.d/email.yaml`:**

```yaml
host: smtp.gmail.com
port: 587
user: yourname@gmail.com
pass: "abcdefghijklmnop"          # the 16 characters from step 2, spaces removed
from: Frugal IoT <yourname@gmail.com>
```

Things that catch people out with Gmail specifically:

* **`from:` must be the same address as `user:`.** Gmail rewrites the sender to the account you
  authenticated as, so a different address here does not fail — it quietly arrives as something
  else, which is harder to diagnose than an error. (An address you have set up under Gmail's
  "Send mail as" is the one exception.)
* **`user:` is the full address**, including `@gmail.com`, not just the part before it.
* **`Username and Password not accepted`** in the server's log means the login password was used
  instead of an app password. Gmail has not accepted account passwords over SMTP for years.
* **Port 465 also works** if 587 is blocked where the Pi is; the software works out the encryption
  from the port number, so change nothing else.
* **A free Gmail account can send around 500 messages a day.** Password resets will not come close.
* **Google Workspace administrators can switch app passwords off** for a whole domain. If step 2
  offers you nothing on a work account, that is why, and you will need a real SMTP relay instead.

#### With any other provider

The same four settings, with that provider's SMTP host:

```yaml
host: smtp.example.org
port: 587           # 465 is implicit TLS, 587 and 25 are STARTTLS
user: frugaliot@example.org
pass: an-app-password-not-your-login-password
from: Frugal IoT <frugaliot@example.org>
```

Fastmail, Zoho, Proton (via its bridge) and the rest all issue app passwords in much the same way,
and for the same reason: one leaking off a Pi then costs you one mailbox rather than the account.

#### Checking it, either way

Restart the server and look at its output:

* `Sending mail via smtp.gmail.com:587 as ...` — configured.
* `Not sending mail (no host/from in config.d/email.yaml) ...` — it did not find a `host` and a
  `from`, so the reset link will say it is unavailable.

Then use "Forgot password?" on the login page with your own account. If the mail never arrives, the
reason is in the server's log — the page deliberately gives the same answer whether or not the
address is known to it, so it cannot be used to find out who has an account here.

Two more things worth knowing:

* `pass` sits in a file on the SD card in plain text. Give that mailbox nothing else to lose.
* If the Pi is behind a proxy that does not set `X-Forwarded-Host`, the link in the mail will point
  at the wrong address. Set `baseurl: https://your.address` in the same file.

The reset code itself is stored nowhere — it is a hash of the account, its current password and the
time, valid between five and ten minutes and dead the moment it is used. There is no table to
maintain and nothing to clean up. Restarting the server invalidates any code already sent.

### 10. HTTPS and over-the-air firmware updates

**To be written.** Everything above gives you a plain HTTP server on your local network, which is
all an offline installation needs. HTTPS matters for two things:

* **OTA updates** — ESP32 nodes require HTTPS to download new firmware, so OTA does not work on a
  plain-HTTP LAN install.
* **Reaching the Pi from the internet**, rather than only from the local Wi-Fi.

That section will cover: a DNS name for the Pi, port forwarding on the router, nginx as a reverse
proxy in front of port 8080, and certificates from Let's Encrypt via certbot. Both require the Pi
to have internet access, which is the opposite of the offline case this guide is aimed at.

### 11. Optional: bridge this Pi to a production server

Everything above gives a self-contained Pi. This step also relays its readings to a production
Frugal IoT server, so the same nodes appear on a dashboard elsewhere and can be controlled from
it, while the Pi carries on working on its own whenever the link is down. Skip it if you do not
want that — nothing else depends on it.

The relaying is done by the broker, not by the server: Mosquitto has a "bridge" feature for
connecting to another broker, and the server, the logger and the nodes need no configuration
change at all. This installation ships an example bridge configuration in
`extras/mosquitto-bridge.conf.example`, which explains each setting in place; this section is the
surrounding work.

It comes in three parts, and only the first is a one-off:

* **11a — preparing a production server to accept bridges.** A TLS listener, a certificate, and an
  access-control file. Done once for a given production server.
* **11b — authorizing this Pi on the production server.** One command, run on that server, once per Pi.
* **11c — pointing this Pi at it.** One command, run on the Pi, once per Pi.

**What you get, and what you do not.** While the link is up, readings appear on production within
a second or so. While it is down, the Pi records everything as usual and production simply has a
gap — the readings taken during an outage never reach it. That is a deliberate choice: the
alternative is for the broker to hold them and deliver the backlog on reconnect, but production
timestamps each reading as it arrives, so a day's backlog would arrive claiming to have happened
in the instant the link returned. A gap is honest; that would not be. Controls are treated the
other way round, and *are* queued, so turning something on from production while the Pi is offline
takes effect when it reconnects.

**People, as well as readings.** A bridge relays topics, not accounts, so on its own it does not let
someone registered on production log in here. Step 11b also prints a *replica token*, and step 11c
asks for it; with it, this Pi pulls that organization's logins and permissions from production every
fifteen minutes, so the same people can use this Pi's dashboard — including while production is
unreachable, which is the point of the Pi. It is optional: leave the token blank and the bridge
relays readings as before. Nothing derived from a password travels either way, and each server
issues its own broker credentials, so the same person has different ones on the Pi and on production. Revoking a
permission on production removes it here on the next pull. See SECURITY.md.

**What people may do is production's.** Each pull replaces the Pi's copy of the organization's
permissions - including what is public in it - with production's. So a change made on production
reaches the Pi by itself, and one made on the Pi's dashboard to those people is undone at the next
pull. Logins made on the Pi itself, and their permissions, are the Pi's own and are left alone - but
a login on the Pi with the **same name** as one on production wins, and production's is not taken.
The installer creates a login named after the organization, so if production has one of that name
too, it cannot be used on the Pi; give the people concerned their own logins on production instead.
(An OpenWrt router can be installed as a bridge from the start, which avoids this: docs/OPENWRT.md.)

**Projects are not shared.** Create on the Pi's dashboard each project that has nodes at this site,
with the same name as on production - a node enrols with the Pi, which refuses a project it does not
know. Production's other projects need nothing here: readings only travel from the Pi to production.

#### 11a. Preparing a production server to accept bridges

Once per production server, not per Pi — and if bridging to `frugaliot.naturalinnovation.org`
this has already been done. If so, skip to 11b.

**Add a listener for bridges.** A Mosquitto bridge speaks MQTT or MQTT-over-TLS and cannot use
WebSockets, so the existing `wss://` path that browsers and servers use cannot carry this. It needs
a TLS listener of its own on 8883, and the sensible certificate to give it is the one the web
server already uses for the same hostname — one certificate and one renewal, rather than two.

Find where that certificate actually is, rather than assuming: certbot's own layout under
`/etc/letsencrypt/live/` is only one of several, and a wildcard certificate covering more than one
domain is often installed by hand somewhere else entirely.

```
sudo grep -rn 'SSLCertificateFile\|SSLCertificateKeyFile' /etc/apache2/   # Apache
sudo nginx -T 2>/dev/null | grep ssl_certificate                          # nginx
```

Take the paths for the vhost serving this server's hostname — `sudo apache2ctl -S` says which
vhost that is — and add to production's Mosquitto configuration:

```
listener 8883
protocol mqtt
certfile <the SSLCertificateFile path>
keyfile  <the SSLCertificateKeyFile path>
```

then open 8883 on the firewall.

> **`certfile` must contain the intermediate certificate as well as the server's own**, or bridges
> will refuse to connect even though browsers are happy — a browser can often fill in a missing
> intermediate from cache and a bridge never can. `sudo grep -c 'BEGIN CERTIFICATE' <certfile>`
> should report 2 or more. If it reports 1, concatenate the issuer's chain onto a copy and point
> `certfile` at that.

> **The key's permissions are what usually goes wrong.** Unlike a web server, which reads its key
> as root at startup, Mosquitto drops to the `mosquitto` user *first* and reads the key afterwards,
> so a key left `root:root 0600` stops the broker starting:
>
> ```
> Error: Unable to load server key file "...". Check keyfile.
> OpenSSL Error[0]: error:8000000D:system library::Permission denied
> ```
>
> On Debian the tidy fix is the `ssl-cert` group, which exists for exactly this and which
> `/etc/ssl/private` is already set up to admit:
>
> ```
> sudo adduser mosquitto ssl-cert
> sudo chgrp ssl-cert <keyfile>
> sudo chmod 640 <keyfile>
> ```
>
> The web server is unaffected — root still reads the key as before. If you would rather not widen
> access to a directory holding keys for other domains, copy the certificate and key into
> `/etc/mosquitto/certs` owned `mosquitto:mosquitto` instead, and refresh that copy on renewal.

**Add one line to however this certificate gets renewed:**

```
systemctl reload mosquitto
```

Mosquitto keeps the certificate it loaded at startup, so without this the broker goes on serving
the old one until it happens to be restarted, and bridges start failing once it expires. A reload
is enough — it picks up a replaced certificate without dropping a single connection. Where that
line goes depends on how the certificate is renewed: a certbot deploy hook in
`/etc/letsencrypt/renewal-hooks/deploy/`, `acme.sh`'s `--reloadcmd`, or, if the certificate is
installed by hand, the written procedure for doing that.

> Note the asymmetry with the Pi end below: a *certificate* change needs only `reload`, but adding
> or changing a *bridge* needs a full `restart`, because Mosquitto does not reload bridges.

#### 11b. Authorizing this Pi (on the production server)

Once per Pi, and there are two ways. **Use the dashboard** unless that server's broker has no
dynamic security plugin.

**From the dashboard** — no shell account on the production server needed, which is the point:

1. Log in to production as someone with ADMIN on the organization.
2. Open the organization, gear icon → **Bridges**.
3. Under "Add a bridge", give the Pi a short name — `northfield`, `shed`, `village2`. It only
   distinguishes one Pi from another within an organization, and becomes part of the broker account
   name, so it cannot be changed afterwards without reconfiguring that Pi.
4. Copy the **broker password** and the **replica token** it shows. Both are shown once.

**From a shell on the production server**, which is what to use if its broker predates the plugin:

```
npx --no frugal-iot-addbridge-prod <org-id> <site-name>
```

Either way you end up with a broker account `bridge-<site-name>`, its access-control rules, a
replica token, and the command to run in 11c.

Three things worth knowing, because each is a way this quietly fails:

* **The organization must already exist on the production server**, or the readings will arrive at
  its broker and nothing will record them — that server's logger subscribes per organization,
  driven by the files in its `config.d/organizations/`. If it is missing, add it there first with
  `frugal-iot-addorganization`, using the *same* organization id as this Pi.
* **Each Pi gets its own account**, rather than sharing the organization's, so it can be confined to
  one site and revoked on its own.
* **Doing it again for a site that already exists re-issues both credentials**, and the ones that Pi
  is using stop working — from the dashboard it asks first. That is how to recover from having lost
  them, and how to revoke a Pi you no longer trust; it is not a way to look them up again.

Neither credential is stored anywhere you can read back, so copy both before you lose the output.

#### 11c. Bridging this Pi (run on the Pi)

Once per Pi. Have both credentials from 11b to hand first — it asks for each in turn:

* the **broker password** for `bridge-<site-name>`, which the MQTT bridge authenticates with;
* the **replica token**, which lets this Pi pull production's logins so the same people can log in
  here. Press Enter to skip it: a bridge relays readings perfectly well without one, and you can
  re-run this later to add it.

They are two different credentials for two different connections — MQTT on port 8883 for the first,
HTTPS for the second — so neither substitutes for the other.

```
cd ~/frugal-iot
npx --no frugal-iot-addbridge-pi <org-id> <prod-host> bridge-<site-name>
```

Having asked for those, it checks the far end is reachable and that its certificate is valid for
that name, writes `/etc/mosquitto/conf.d/frugal-iot-bridge.conf` and — if you gave a token —
`config.d/replica.yaml` with the token in `config.d/secrets.yaml`, restarts the broker, and reports
whether the bridge actually connected. It briefly disconnects every node, which they recover from on
their own.

> The configuration goes into `/etc/mosquitto/conf.d/` and not into this installation's
> `config.d/`, to keep the password out of `/config.json`. The file is written mode 600 for the same reason.

To undo it: `sudo rm /etc/mosquitto/conf.d/frugal-iot-bridge.conf && sudo systemctl restart
mosquitto`. The Pi goes back to being self-contained and keeps everything it has recorded.

#### Check it

```
npx --no frugal-iot-diagnostic
```

The **Bridge to a production server** section names the bridge, lists what it relays, and reports
whether it is connected. `CONNECTED` means the link is up. `DOWN`, or a report that it has never
connected, means the address, the credentials or the certificate is wrong — and Mosquitto's own log,
quoted earlier in the same output, says which.

Then confirm at the far end: log in to production's dashboard and look for this Pi's nodes. They
should appear within a couple of minutes, which is however long it takes each node to next report.

**One oddity worth expecting.** Each time the bridge reconnects, the most recent value of every
reading is re-sent to production and recorded there with the reconnect time rather than the time
it was measured. That is one row per topic per outage, and it happens because nodes publish
readings retained. The `duplicates:` rules in `config.d/schema/topics.yaml` absorb it when the
value has not moved and the outage was short; after a long outage the row is written.

**The clock matters more once a Pi is bridged**, because its readings now sit alongside
production's. A bridged Pi has internet access whenever the link is up, so it sets its time from
the network and the problem below mostly goes away — but it still comes up after a power cut
believing whatever it last saved, and anything recorded before it reaches a time server carries
that wrong time.

### Known limitation: the clock on an offline Pi

A Raspberry Pi has no battery-backed clock. While it has internet access it sets its time from the
network and everything is correct — which is what you will see during this install. Fully offline it
cannot: Raspberry Pi OS saves the time periodically and restores that value at boot, so after a
power cut the Pi comes up believing it is whenever it last saved, and the gap never gets made up.

To see whether the Pi's clock is actually right at any moment:

```
timedatectl
```

`System clock synchronized: yes` means it has reached a time server and the clock is trustworthy.
`no`, with `NTP service: active`, means it is trying but has not succeeded — normal on a Pi with no
route to the internet, and the point at which the timestamps below become a concern.

What that affects:

* **Logged data is stamped with the wrong time**, so graphs and history drift after each power cut.
* **Relaying MQTT and watching devices live are unaffected** — the dashboard shows current values
  whatever the Pi believes the date to be.

If timestamps matter to you on an installation with no internet, the fix today is a hardware RTC
module on the Pi's GPIO header. A possible future fix within Frugal IoT itself: the dashboard knows
the time of the phone or laptop viewing it, so it could hand that to the server, which could adopt
it whenever its own clock looks implausible (a date far in the past). Not accurate to the second,
but close enough for sensor data.

---
### Wear and tear on the SD card

SD cards wear out from being written to, and a server recording sensor readings writes all the time.
We have not yet seen a card fail, but plan for one eventually: see [Backups](#backups), and keep
the snapshots somewhere other than the card.

A new installation is set up to write as little as it reasonably can, and the settings are worth
knowing about, because turning one of them back on for debugging and forgetting is easy to do:

| What | Where | Shipped as |
| ---- | ----- | ---------- |
| A line logged for every MQTT message received | `verbose:` in `config.d/logger.yaml` | `false` |
| Readings held in memory and written out periodically instead of one at a time | `flushseconds:` in `config.d/logger.yaml` | `300` (5 minutes) |
| A line logged for every web request | `morgan:` in `config.d/server.yaml` | `false` |
| Old readings compressed, and deleted if the disk fills | `housekeeping:` in `config.d/server.yaml` | compress after 2 days, never delete, keep 10% free |
| A line logged for every device connect and disconnect | `connection_messages` in `extras/mosquitto.conf` | `false` |
| A capped systemd journal, and swapping only as a last resort | `/etc/systemd/journald.conf.d/` and `/etc/sysctl.d/`, both set in step 3 | 16 MB journal, `vm.swappiness=1` |

Nothing in that table needs doing — step 3 and step 5 set all of it up. It is here because turning
one of them back on for debugging and then forgetting is easy to do.

`flushseconds` is the one with a cost attached: readings that have not been written out yet are only
in memory, so pulling the power loses up to five minutes of them. Stopping the server properly
(`sudo service frugaliot stop`, or a restart) writes them out first, and so does looking at a graph.

On a Pi 4 there should be very little swapping in any case — the server and Mosquitto together are a
small load for 1 GB or more. The Pi Zero W is the one to watch, since step 3 adds a 2 GB swap file to
get through the install. To see what is actually happening on your board:

```
cd ~/frugal-iot
npx --no frugal-iot-diagnostic
```

and read the **Wear on the SD card** section, which reports how much has been written since boot,
whether the machine is swapping, and whether each of the settings above is in force. Run it twice a
few days apart — the interesting number is the rate, not the total.

## Backups

`frugal-iot-backup` takes a snapshot of everything on this machine that cannot be rebuilt: the
database, `config.d/` (including `secrets.yaml`), the broker's configuration, password file, ACL
file and TLS certificate, and the server's systemd unit. It finds the broker's files by asking the
broker's own configuration, so it works however this machine is laid out.

Not in it: `data/` (large, and copied separately - see below), `ota/` (rebuilt at each release),
and anything the broker rebuilds or is running on.

First see what it would take, and from where - this writes nothing:

```
cd ~/frugal-iot
npx --no frugal-iot-backup check
```

Then take one now, and install a timer that takes one every night:

```
npx --no frugal-iot-backup
npx --no frugal-iot-backup install
```

Both ask for `sudo`, because the broker's files belong to root and to `mosquitto`. Snapshots go to
`/var/backups/frugal-iot/`, keeping one a day for a week, one a week for a month, one a month for
three months, one a quarter for a year, and one a year for ever - about 20 small files.

**A snapshot holds every credential this server has** - with it, someone can log in as any node or
user on the broker. So each one is mode 600, owned by the account the server runs as, in a directory
nobody else can open. Copy them off the machine the same way: by `rsync` or `scp` as that account,
to a machine you trust as much as this one.

A snapshot on the same SD card is lost with the card, so it only protects against mistakes. To
protect against losing the machine, copy `/var/backups/frugal-iot/` and `data/` somewhere else
regularly - for example from a laptop:

```
rsync -a pi@frugaliot.local:/var/backups/frugal-iot/ ~/frugal-iot-backups/frugaliot/state/
rsync -a pi@frugaliot.local:frugal-iot/data/ ~/frugal-iot-backups/frugaliot/data/
```

Leave out `--delete` on the second: the server may delete old readings to save space, and this way
the copy keeps them.

`npx --no frugal-iot-diagnostic` reports how old the newest snapshot is, and calls it a problem if
the timer is installed and nothing has been written for two days.

### Restoring

Restore onto a machine where the server is already installed - after re-flashing a Pi, run the
installer first, then restore over what it set up. Copy the snapshot onto the machine, then from
the server's directory see what would happen - this changes nothing:

```
npx --no frugal-iot-restore <snapshot>
```

`latest` in place of a file name means the newest one in `/var/backups/frugal-iot/`. Then do it,
in one of two ways:

* **`state`** - onto a machine its own installer set up, laid out however that is. It restores the
  database, `config.d/` (including `secrets.yaml`) and the broker's password file, ACL file and
  account state, each to wherever *this* broker keeps them. It keeps this machine's own broker
  configuration, TLS certificate, systemd unit, `mqtt.yaml` and `server.yaml`.
* **`all`** - onto the same machine, or one laid out exactly like it: everything goes back where it
  came from. Broker configuration files the snapshot does not have are renamed to
  `<name>.pre-restore`, so the broker does not read both.

```
npx --no frugal-iot-restore <snapshot> state
```

If the machine already has logins of its own, add `force` as the last word - it says so rather
than replacing them silently.

Before changing anything it takes a snapshot of what is there into
`/var/backups/frugal-iot/pre-restore/`, so a restore can be undone with the command it prints at the
end. It stops the server and the broker while it works - every node disconnects for a few seconds -
and finishes by checking the broker's accounts against the database and running the diagnostic.
An organization configured on this machine that is not in the snapshot is moved out of `config.d/`
to `organizations.pre-restore/`, since the restored database and broker know nothing of it.

Once it starts changing things it runs as the systemd unit `frugal-iot-restore`, and the terminal
only shows its output - so if your connection drops, it carries on to the end. To see how it is
getting on from a new connection:

```
sudo journalctl -f -t frugal-iot-restore
```

If it stops partway all the same, it starts the broker and the server again, and leaves
`/var/backups/frugal-iot/restore-in-progress` behind. The diagnostic reports that file, with the
command that finishes the restore; running it again is always safe.

`data/` is not in a snapshot: copy it back from wherever it is mirrored.

## Moving the Pi to another WiFi network

This is how to give the Pi a new WiFi network when you cannot log in to it, because it no longer
finds the old one: it has moved to another site, or the router has been replaced. It needs the setup
network from [step 8a](#8a-a-setup-network-for-when-the-pi-loses-its-wifi), which the installer sets
up.

**You need:**

* a phone or laptop;
* the setup network's password - the `pi` login's password, unless the installer said otherwise;
* the name and password of the new WiFi network.

**Then:**

1. Power the Pi up where it is going, and give it about three minutes. It tries every network it
   has saved first, and each one that is not there costs it about half a minute.
2. On the phone or laptop, join the network **`frugaliot-bridge-setup`** with that password. A
   "sign in to network" page should open by itself. If it does not, browse to `http://10.41.0.1`.
3. Choose the new network from the list, and type its password. The setup network disappears as the
   Pi leaves it to join the new one.
4. Join the phone or laptop to the new network too, and check the dashboard at
   `http://frugaliot.local:8080`.
5. **Tell the phone or laptop to forget `frugaliot-bridge-setup`.** Devices rejoin a network they know
   whenever it appears. While anything is connected to the setup network, the Pi stops looking for
   its real WiFi. It gives up waiting after 15 minutes, so nothing is stranded for good, but a phone
   left in the house can delay the Pi's recovery after every power cut.

**If the setup network comes back a minute or so later**, the Pi could not join the network you
chose, usually because the password was mistyped. Join the setup network again and choose it again.

**If `frugaliot.local` does not answer on the new network**, find the Pi's address in the router's
list of connected devices and use that instead, e.g. `http://192.168.1.107:8080`. Some range
extenders, and possibly phone hotspots, pass ordinary traffic but not the lookups that make `.local`
names work.

**If the page will not do it**, log in while you are joined to the setup network, and set the WiFi
by hand as in [step 2](#2-log-in-over-the-network):

```
ssh pi@10.41.0.1
sudo nmtui
```

**A phone hotspot as the new network** works, with two things to know on an iPhone: turn on
*Maximise Compatibility*, and keep the *Personal Hotspot* screen open while the Pi joins. Without
that, the iPhone often ignores a new device.

### What it does by itself

Nobody needs to be there for any of this:

* **After a power cut**, the Pi usually boots faster than the router. It raises the setup network,
  tries its saved networks again every three to six minutes, and rejoins the router once it is up.
* **If a device sits on the setup network**, the Pi stops retrying while it is there - so that you
  are not cut off while you are using the page. After 15 minutes it retries regardless.
* **A network that connects but hands out no address** counts as a failure, and the Pi moves on.
  Without that, a range extender whose router is switched off holds the Pi for ever, because the WiFi
  connection itself succeeds.

### Deleting networks the Pi no longer needs

Every network it has saved costs the Pi about half a minute each time it searches, so remove the
ones it will not see again. This needs a login - the setup page cannot do it:

```
nmcli connection show
sudo nmcli connection delete "<name>"
```

or `sudo nmtui`, then *Edit a connection*. Leave `frugaliot-bridge-setup-0000`, which is the setup
network itself.

### Changing the setup network's password

Changing the `pi` login's password later does **not** change the setup network's. To change that,
edit `ap_password` in `/etc/comitup.conf` (`sudo nano /etc/comitup.conf`), then
`sudo systemctl restart comitup`. The password matters because anyone who has it can point the Pi
at a network of their choosing, and the Pi stops talking to your sensors until that is undone.

What it has been doing is in `sudo tail -50 /var/log/comitup.log`, and the watchdog's part in
`journalctl -u frugaliot-ap-watchdog`.

## When something does not work

From your install directory:

```
cd ~/frugal-iot
npx --no frugal-iot-diagnostic
```

It only looks — it changes nothing — and it ends with a **Summary** of anything it recognises as
broken. It covers most of the checks scattered through this guide, in one pass:

* the machine, the OS, free memory and disk, and whether the clock is synchronized
* the versions of node, npm, sqlite3, mosquitto, and of the three Frugal IoT packages
* what this directory holds: configuration, database, accounts, organizations
* Mosquitto's configuration, **which password file it names and whether that file exists**, who owns
  it, and the accounts in it
* whether Mosquitto and the `frugaliot` service are running, with the last lines of the journal
  **and of Mosquitto's own log**, which is where its startup errors actually appear
* whether the broker refuses a wrong password, and accepts each organization's real one
* whether a bridge to a production server is configured, what it relays, and whether it is
  connected right now (step 11) — the bridge password is not printed
* whether ports 1883, 9012 and 8080 are listening, and whether the web server answers
* whether the broker host in `config.d/mqtt.yaml` resolves from this machine
* how much data the logger has written

Two things to know:

* Mosquitto's log belongs to the `mosquitto` user. The script reads it with `sudo` where it can; if
  it says it could not, run the whole thing as `sudo npx --no frugal-iot-diagnostic`.
* The output is safe to paste into a bug report. Passwords are deliberately not printed — the
  password file is listed by account name only, and organizations by name.

If you have not reached step 4 yet, the command does not exist. Copy
[scripts/diagnostic.zsh](https://github.com/mitra42/frugal-iot-server/blob/main/scripts/diagnostic.zsh)
and [scripts/broker-config.zsh](https://github.com/mitra42/frugal-iot-server/blob/main/scripts/broker-config.zsh),
which it needs, into the same directory on the Pi and run `zsh diagnostic.zsh` instead.

### A topic that will not go away

Nodes publish almost everything **retained**, meaning the broker keeps the last value and gives it
to every new subscriber — which is how a dashboard shows a reading immediately instead of waiting
for the next one. The catch is that a topic published by mistake outlives the mistake. Misspell a
field, rename a module, flash a node with the wrong id, and that topic sits on the broker for ever,
appearing on every dashboard. Fixing the node does not remove it, and neither does restarting the
broker: the only way is to publish an empty message to that exact topic.

An organization's ADMIN does that on the dashboard's **Retained messages** card, which lists what the
broker is holding and deletes what you choose. The server publishes the empty messages itself, as
the organization's admin account, because a browser's own credential may only publish `set/` topics.

> Look before deleting. A node's `min`, `max`, `color` and `wired` settings are retained messages
> too, and they are how the dashboard knows how to draw it — delete those and the node has to be
> restarted before it looks right again.

On a Pi that is bridged to a production server (step 11), deleting here deletes there too: the
bridge forwards the empty message like any other.

---

## Upgrading

To move an existing server to a newer release, from the directory you installed into:

```
cd ~/frugal-iot
npm update frugal-iot-server
npx --no frugal-iot-init
sudo systemctl restart frugaliot
```

Taking those in turn:

* `npm update` fetches the new version of the server, and of the client and logger it depends on.
  It may report vulnerabilities, typically in `uuid`. `frugal-iot-init`, next, is what fixes those,
  so ignore that report and do not run `npm audit fix`.
* `frugal-iot-init` adds any configuration file or directory the new version expects and you do not
  have yet. It never changes your settings, database or data. It also copies the release's
  dependency `overrides` into your `package.json` and re-runs `npm install` - see below.
* `systemctl restart frugaliot` is what actually puts the new version into service — without it the
  old one keeps running from memory, and nothing appears to have changed. (Skip this if you are
  running the server by hand rather than as a service; stop it with `Ctrl-C` and start it again.)

Check it came back up, and is running the version you expect:

```
systemctl status frugaliot
journalctl -u frugaliot -n 30
npm ls frugal-iot-server
```

`frugal-iot-init` leaves your own files alone, with two exceptions, and tells you what differs.
It prints only what it changed or what needs looking at - a run with nothing to do says
`Nothing to change`, and anything it does print is worth reading.

**`package.json`** in the install directory gets the `overrides` section from frugal-iot-server's
own. These pin transitive dependencies (such as `uuid`, deep below the logger) to versions without
known vulnerabilities. npm only reads `overrides` from the top-level project, which here is your
`package.json`, not the package's, so without this step `npm audit` reports problems that a checkout
of the same release does not. When it adds or changes one it prints `set ./package.json override ...`
and runs `npm install` to apply it; `npm audit` should then come back clean.

**The sensor schema** under `config.d/schema/` is the other. It belongs to the release - the server
reads this copy, not the package's - so when the release's version differs, init installs it. If
every line of your copy is still in the new one, all the release did was add, and it says
`updated ... (this release only adds to it)`. If your copy had lines the new one does not, the
release changed or removed them, or you added them: it keeps your copy under `./config-backups/`
and shows just those lines, so you can put back any of your own. Until 2.1.3 it kept your copy
instead, which left a server on the old schema after an upgrade that removed a line.

**The broker's configuration** is compared setting by setting across every file the broker reads,
wherever they are - one `frugal-iot.conf` from the installer, or several files in
`/etc/mosquitto/conf.d/` assembled by hand. Each difference is one line:

```
  missing:     connection_messages false - not set (mosquitto's default applies)
  (fine)       password_file - here /etc/mosquitto/mosquitto_passwords (this release's default is /var/lib/mosquitto/passwords)
```

A file kept at a different path is fine. A `missing:` or `different:` line is something this release
sets that your broker does not. Add it to any file in `/etc/mosquitto/conf.d/`, then
`sudo systemctl restart mosquitto` - or, on a Pi set up by `install-pi.sh`, re-run that.

**"Installed elsewhere from extras/, and different from this release"** covers the ACL file and the
systemd units, found where the broker and systemd say they are. It lists the differing lines,
marked `here only` and `release only`. To bring them up to date on a Pi, re-run the installer:

```
bash node_modules/frugal-iot-server/scripts/install-pi.sh
```

It is safe to re-run: it changes only what is out of date, and it is the *only* correct way to
install these three, because none of them can simply be copied into place:

| file | why a plain `cp` is wrong |
|------|---------------------------|
| `extras/mosquitto.conf` | carries `plugin PLUGIN_PATH_SET_BY_INSTALLER`. The path differs by distribution, so the installer substitutes it. Copied as-is, **the broker will not start.** |
| `extras/aclfile` | `frugal-iot-addbridge-prod` appends a rule per Pi. Copying over it deletes them, and a mosquitto `acl_file` is deny-by-default — so every bridge goes on logging in and reaches nothing at all. |
| `extras/frugaliot.service` | written for user `pi` in `/home/pi/frugal-iot`; the installer rewrites `User`, `WorkingDirectory` and `ExecStart` for wherever this actually went. |

The setup network's watchdog, `extras/frugaliot-ap-watchdog` and its `.service` and `.timer`, *can* be
copied as they are; step 8a has the commands. It is only checked where it is installed. On a Pi
installed before the setup network existed, re-running the installer adds it, and asks once for the
`pi` login's password to give it.

The installer will not overwrite an ACL file that has per-bridge rules in it. If this release adds a
rule to a broker that has them, it says which lines are missing and leaves the file alone for you to
add them by hand, then `sudo systemctl reload mosquitto`.

> **If your broker's configuration was assembled by hand** — several small files in
> `/etc/mosquitto/conf.d/` rather than the single `frugal-iot.conf` the installer writes — do not
> re-run the installer: it would add `frugal-iot.conf` alongside what you already have, declaring the
> same listeners and the same plugin twice. Add the `missing:` and `different:` settings by hand.

> It does not compare `config.yaml`, `config.d/mqtt.yaml`, `config.d/logger.yaml` or
> `config.d/server.yaml`, because those hold your own settings and would differ every time. If a
> release note mentions a new setting in one of them, compare it yourself:
> `diff config.d/server.yaml node_modules/frugal-iot-server/config.d/server.yaml`

Because your own configuration is left alone, an upgraded server goes on behaving exactly as it did,
which for the settings under [Wear and tear on the SD card](#wear-and-tear-on-the-sd-card) means it
goes on writing as often as it did. A server that has been running since before those settings
existed keeps logging every message and every web request, and writing every reading as it arrives —
deliberately, since quietening somebody's server without being asked is not a thing an upgrade should
do. On a Pi, compare the files named above and copy across the settings you want.

Your organizations, accounts, database and logged data are untouched by an upgrade — they live in
this directory, not in `node_modules`.

### One thing to do by hand after upgrading: grant WRITE

Commanding a device through the API (`/devices/action`, `/devices/property`) now requires a **WRITE**
permission, which is separate from READ and is *not* implied by ADMIN. New organizations get it
automatically, but an upgrade does not touch your database, so on an existing server nobody has it
yet and switching a relay on answers 401.

Grant it from the dashboard — **Admin → People**, pick the person, choose `WRITE` — or in one
statement, to everyone who already administers an organization:

```
sqlite3 frugal-iot.db "INSERT OR IGNORE INTO permissions (id, capability, org)
  SELECT id, 'WRITE', org FROM permissions WHERE capability = 'ADMIN';"
sudo systemctl restart frugaliot
```

Check who has it:

```
sqlite3 frugal-iot.db "SELECT id, org FROM permissions WHERE capability = 'WRITE';"
```

Do **not** grant WRITE to id `0`. That row means "every logged-in account", including anyone who has
just registered themselves, and handing them write access is exactly what the WRITE check exists to
prevent. (Read is a different matter — see the `(0, 'READ', ...)` rows, which are there on purpose.)

### And one to clear away: the organization's shared broker account

Each organization used to have one broker account, named after it, whose password was in its
`config.d/organizations/<org>.yaml` as `mqtt_password` and in the broker's password file. Nodes,
browsers and the logger all logged in with it. Every one of them has its own account now, so nothing
uses it - but it can still read and publish anything in that organization, so remove it rather than
leave a credential nobody is watching. `npx --no frugal-iot-diagnostic` names any that are left.

First make sure the organizations' own accounts are there, so the logger has something to use:

```
npx --no frugal-iot-rebuild-dynsec
sudo systemctl restart frugaliot
```

Then, for each organization:

```
sudo -u mosquitto mosquitto_passwd -D /var/lib/mosquitto/passwords <org>
```

The password file is wherever `password_file` in the broker's configuration points. Run this as
whoever owns it, as above, not as root: `mosquitto_passwd` rewrites the file, and rewritten by root it
belongs to root, which the broker - reading it after dropping to `mosquitto` - then cannot. Delete the
`mqtt_password:` line from `config.d/organizations/<org>.yaml`. Finish with
`sudo systemctl reload mosquitto`, which re-reads the password file without dropping anyone.

A node flashed before enrolment existed still logs in with that account, and stops reporting once it
is gone. It needs reflashing with firmware that enrols.

---

## Open questions

Things this guide currently states with less confidence than the rest, to be resolved by
following it on real hardware. Please correct them in place, and delete them from this list, as
they get settled.

**To check while installing**

1. **`.local` from an Android phone** (steps 3, 4) - confirmed working from a laptop (with the
   local-network permission granted on a Mac) and from an iPhone. Android is expected to fail, which
   is what the note in step 4 assumes; worth confirming on a real Android phone.

**Needs information I do not have**

2. **Pi Zero 2 W** - the Zero W notes come from a real install; the Zero 2 W is untested. Being
    64-bit it should take the 64-bit image and avoid the `sqlite3` compile entirely, which is the slow
    part, but it has the same 512 MB and so probably still needs the swap file in step 3.
3. **Bridging to the shared server** — the local broker could optionally bridge to
    naturalinnovation.org so data also reaches the shared server. Not covered here; a later task.
4. **Organization naming** — this guide sets up exactly one organization named `myfarm`, because that
    is the node firmware's default. Is that the right default for a farm installation, or should the
    guide encourage a meaningful organization id (which then has to be set in the node firmware too)?

## Tested on

What the guide has actually been proven against — add a row for each run:

| Date | Board | OS image | Node | Server | Result |
| --- | --- | --- | --- | --- | --- |
| 2026-08-17 | Pi Zero W (original), 512 MB | Raspberry Pi OS Lite **32-bit**, Debian 13 (trixie), kernel 6.18.39+rpt-rpi-v6 | 20.19.2 and npm 9.2.0, both from `apt` — they run on ARMv6 | frugal-iot-server 0.3.5 from npm | Steps 1-8 completed. `sqlite3` had to be compiled: about 40 minutes, after `build-essential python3-dev python3-setuptools` (without setuptools it fails on `distutils`). A 2 GB swap file was required — zram alone was not enough and the board locked up hard without it — and `npm install` was run with `--maxsockets 1`. Step 9 (sensor nodes) not exercised on this board, but the broker publish/subscribe tests in step 6 passed. |
| 2026-08-16 | Pi 4 Model B, 4GB | Raspberryy Pi OS Lite 64-bit, Debian 13.6 (trixie) | 20.19.2 and npm 9.2.0, both from `apt` | frugal-iot-server 0.3.5 from npm | Steps 1-9 completed, plus upgrade over top.  Dashboard reached over `frugaliot.local` from a Mac (Chrome, after allowing local network access) and from an iPhone, MQTT status *connected*. 10 (HTTPS/OTA) not exercised.
