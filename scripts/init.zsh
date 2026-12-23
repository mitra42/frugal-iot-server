#!/usr/bin/env zsh
#
# Prepare the current directory to run a Frugal IoT server: configuration, directories, database.
# Everything a server instance owns lives here, separate from the software itself, which npm keeps
# in node_modules (or which sits in a git clone).
#
# Usage:
#   npx --no frugal-iot-init          # after: npm install frugal-iot-server
#   scripts/init.zsh             # in a git clone, where the config files are already present
#
# Safe to run again, and meant to be run after every upgrade: missing files are added, and existing
# ones are left as they are - except the schema, which belongs to the release, so a changed one is
# installed with the old copy kept beside it (see copy_if_missing).
#
# Quiet about what it leaves alone: it prints only what it changed and what needs looking at, so
# that those stand out. "kept ... (already present)" for every file used to bury the one line that
# mattered - a schema file kept from the release before (2026-12-12).

set -euo pipefail

# Where the package itself lives - :A resolves the npm symlink in node_modules/.bin
PKG="${0:A:h:h}"
DB="./frugal-iot.db"

if ! command -v sqlite3 >/dev/null; then
  echo "Error: sqlite3 command not found - install it with: sudo apt install sqlite3" >&2
  exit 1
fi

if [[ ! -f "${PKG}/frugal-iot-createdb.sql" ]]; then
  echo "Error: cannot find the frugal-iot-server package files (looked in ${PKG})" >&2
  exit 1
fi

# say <line>: print an outcome under the current section's heading, printing the heading first if
# this is the section's first line - so a section where nothing happened prints nothing at all.
SECTION=""
SAID=0
section() { SECTION=$1; }
say() {
  if [[ -n "$SECTION" ]]; then echo "$SECTION"; SECTION=""; fi
  echo "$@"
  SAID=1
}

# ---- 1. Configuration files, copied only if not already here ----
COPIED=()        # which files this run actually created, so existing ones are never rewritten below
REPLACED_TO=()   # schema files replaced by the release's, where the old copy went, and the lines
REPLACED_BAK=()  # that were only in the old copy
REPLACED_OURS=()
# copy_if_missing <packaged file> <local file> [compare]
# "compare" is for a file the release owns - the schema - but that someone may also have added to
# here. When it differs, the release's version is installed either way, because the server reads
# this copy and not the package's:
#  - nothing here that the release lacks: all the release did was add (a new sensor type, a new
#    field), so installing it loses nothing.
#  - something: either it was added here, or the release changed or removed it. Until 2026-12-12
#    the copy was KEPT and those lines shown, on the grounds that only a person can tell which -
#    and an upgrade that removed a line left the server on the old schema, with one line among
#    dozens saying so. The usual case is the release's change, so the release's version goes in,
#    the old copy is kept in ./config-backups/, and the lines only it had are shown, so one that
#    was added here can be put back. NOT beside the file: the server loads every file in config.d
#    whatever its name, so a devices.yaml.bak there would be read as part of the schema.
# Only pass "compare" for files like that - config.yaml, mqtt.yaml and server.yaml are this
# installation's own settings, so of course they differ, and warning about them every time would
# train you to ignore the warning that matters.
# "settings" is for those: they are kept, but a setting the release has and this copy lacks
# entirely is named (scripts/settings-missing.js) - a new one would otherwise pass unnoticed, using
# its default. Missing only, never different, so it is silent unless a release adds something.
copy_if_missing() {
  local from=$1 to=$2 compare=${3:-} ours new
  if [[ -e "$to" ]]; then
    if [[ "$compare" == settings && -e "$from" ]]; then
      new=$(node "${PKG}/scripts/settings-missing.js" "$from" "$to") || true
      if [[ -n "$new" ]]; then
        say "  kept    ${to} - it does not set: ${(j:, :)${(f)new}}"
        say "          the server uses the default for each; to change one, copy it from ${from}"
      fi
    elif [[ "$compare" == compare && -e "$from" ]] && ! cmp -s "$from" "$to"; then
      ours=$(diff "$to" "$from" | sed -n 's/^< //p') || true
      if [[ -z "$ours" ]]; then
        cp "$from" "$to"
        say "  updated ${to} (this release only adds to it)"
      else
        local bak="./config-backups/${to#./}.$(date +%Y%m%d%H%M%S)"
        mkdir -p "${bak:h}"
        cp "$to" "$bak"
        cp "$from" "$to"
        REPLACED_TO+=("$to")
        REPLACED_BAK+=("$bak")
        REPLACED_OURS+=("$ours")
        say "  updated ${to} (this release changes it - old copy in ./config-backups, see below)"
      fi
    fi
  elif [[ -e "$from" ]]; then
    mkdir -p "${to:h}"
    # extras/ holds a directory (grafana/) as well as files, and a plain cp refuses a directory -
    # which under "set -e" ended the whole init, after server.yaml had been created but before it
    # was pointed at node_modules. The re-run then saw an existing server.yaml and left it alone, so
    # "/" 404ed. -R for a directory, so a failure here cannot strand a half-initialised install.
    if [[ -d "$from" ]]; then cp -R "$from" "$to"; else cp "$from" "$to"; fi
    COPIED+=("$to")
    say "  created ${to}"
  fi
}

section "Configuration:"
copy_if_missing "${PKG}/config.yaml" "./config.yaml" settings
for f in logger.yaml mqtt.yaml server.yaml email.yaml mapping.yaml; do
  copy_if_missing "${PKG}/config.d/${f}" "./config.d/${f}" settings
done
# The schema describes the sensor types the software understands, so a release changing it matters
for f in "${PKG}"/config.d/schema/*.yaml(N); do
  copy_if_missing "$f" "./config.d/schema/${f:t}" compare
done
# Copied so that mosquitto.conf and frugaliot.service can be there to read and install from.
#
# NOT compared against the packaged copy. This copy is never overwritten - that is the whole point
# of copy_if_missing - so once a release changes one of these it differs for ever, and says so at
# every upgrade whether or not anything is actually out of date. A warning that is always wrong is
# one you learn to skip past, and then miss on the day it is right. What matters is not whether
# this copy is current but whether the file actually in use is, so that is what is checked, below,
# where it really lives.
for f in "${PKG}"/extras/*(N); do
  copy_if_missing "$f" "./extras/${f:t}"
done

# ---- 1b. Secrets this server generates for itself ----
# Kept in config.d like everything else - that directory is not served (the static mounts are
# publicdir, htmldir, datadir, privatedir and node_modules), and what does reach a browser goes
# through unsafeCopyConfigFor, which withholds this section. Mode 600 because these are secrets
# whatever else is true.
#
# Never regenerated: rotating session_secret logs everyone out, and rotating user_secret invalidates
# every browser's broker credential until its next login. Both are recoverable, neither should
# happen because somebody re-ran init.
#
# Written here as well as by the server (lib/secrets.js fills in anything missing at startup) so
# that a permissions problem with this directory shows up now, while somebody is watching the
# install, rather than in the journal at first boot. The server appends only what it does not find,
# so the two cannot fight, and a release adding a new secret needs no change here.
if [[ ! -e ./config.d/secrets.yaml ]]; then
  # ( set +o pipefail ) because head closing the pipe makes tr fail, which under pipefail would
  # end the script - see the note in claude.md about this exact trap.
  randsecret() { ( set +o pipefail; LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 43 ); }
  mkdir -p ./config.d
  # No "secrets:" wrapper inside the file: readConfigFromDir keys each config.d file by its own
  # name, so this file's contents land at config.secrets - the same way server.yaml's contents land
  # at config.server. A wrapper here would give config.secrets.secrets.
  cat > ./config.d/secrets.yaml <<YAML
# Secrets belonging to this server. Generated by frugal-iot-init; never served to a browser
# (unsafeCopyConfigFor withholds this whole file's section). Not in git, and worth backing up
# alongside frugal-iot.db.

# Signs the session cookie. Changing it ends every session.
session_secret: "$(randsecret)"

# Mixed into each user's derived MQTT password. Changing it invalidates every browser's broker
# credential until its next login, and nothing else.
user_secret: "$(randsecret)"
YAML
  chmod 600 ./config.d/secrets.yaml
  COPIED+=("./config.d/secrets.yaml")
  say "  created ./config.d/secrets.yaml (generated secrets, mode 600)"
else
  chmod 600 ./config.d/secrets.yaml
fi

# ---- 1a. Point server.yaml at the web client this instance actually has ----
# The packaged server.yaml may have been published from a development checkout, where the client is
# a sibling directory (../frugal-iot-client). When installed with npm the client is a dependency,
# under this directory's node_modules, so correct the two paths rather than trusting how it shipped.
# Only ever applied to a file this run created - an existing server.yaml is somebody's own setup.
if [[ "$PKG" == */node_modules/frugal-iot-server && " ${COPIED[*]} " == *" ./config.d/server.yaml "* ]]; then
  # Drop every existing form of these two settings (the commented alternatives as well, so the file
  # cannot end up with the same key twice) and state them once for this installation.
  sed -i.bak \
    -e '/^[#[:space:]]*htmldir:/d' \
    -e '/^[#[:space:]]*nodemodulesdir:/d' \
    -e '/^[#[:space:]]*publicdir:/d' \
    -e '/^[#[:space:]]*privatedir:/d' \
    -e '/[Pp]roduction mode/d' \
    -e '/[Dd]evelopment mode/d' \
    -e '/path to the private directory/d' \
    ./config.d/server.yaml
  rm -f ./config.d/server.yaml.bak
  cat >> ./config.d/server.yaml <<'YAML'
# Files that belong to the software rather than to this server - set by frugal-iot-init.
# datadir and otadir are left pointing here, because that content is this server's own.
htmldir: ./node_modules/frugal-iot-client
nodemodulesdir: ./node_modules
publicdir: ./node_modules/frugal-iot-server/public
privatedir: ./node_modules/frugal-iot-server/private
YAML
  say "  set     ./config.d/server.yaml to serve the client from ./node_modules"
fi

# ---- 2. Directories this instance writes to ----
section "Directories:"
for d in config.d/organizations data ota; do
  if [[ ! -d "$d" ]]; then
    mkdir -p "$d"
    say "  created ${d}/"
  fi
done

# ---- 3. Database - creating tables it does not have yet, leaving any data alone ----
section "Database:"
# Every run applies the CREATE TABLE IF NOT EXISTS script, which adds any table a release brought
# and touches nothing else - so on an existing database there is nothing worth saying.
FRESH_DB=0
[[ -f "$DB" ]] || FRESH_DB=1
sqlite3 "$DB" < "${PKG}/frugal-iot-createdb.sql"
(( FRESH_DB )) && say "  created ${DB}"

# ---- 3a. Schema changes that CREATE TABLE IF NOT EXISTS cannot make ----
# Adding permissions.project needs the UNIQUE constraint changed as well, and SQLite cannot alter a
# constraint - so the table is rebuilt. Guarded on the column being absent, because init runs on
# every upgrade. See scripts/migrate-permissions-project.sql for what it does and why.
PERM_COLS=$(sqlite3 "$DB" "pragma table_info(permissions);" | cut -d'|' -f2) || true
if ! print -r -- "$PERM_COLS" | grep -qx project; then
  # A rebuild is the one change here that is not a no-op if it goes wrong, so keep a copy first.
  DB_BACKUP="${DB}.bak-$(date +%Y%m%d%H%M%S)"
  cp "$DB" "$DB_BACKUP"
  if sqlite3 "$DB" < "${PKG}/scripts/migrate-permissions-project.sql"; then
    say "  updated ${DB} (added permissions.project; existing rows are organization-wide)"
    say "          previous copy kept at ${DB_BACKUP}"
  else
    echo "  ERROR: failed to add permissions.project to ${DB}" >&2
    echo "         the database is unchanged; a copy from before the attempt is at ${DB_BACKUP}" >&2
    exit 1
  fi
fi

# ---- 3b. Dependency overrides, which npm reads only from THIS directory's package.json ----
# frugal-iot-server's package.json carries "overrides" that fix vulnerable transitive dependencies
# (uuid, below firebase-admin in the logger). npm honours overrides only in the top-level project,
# and here that is this directory's package.json, which just lists frugal-iot-server - so the
# package's own overrides are ignored, and "npm audit" on an install reports what it reports clean
# in a checkout. Copied here so that they apply. A dependency needing an override has to have it
# repeated in the server's package.json, since the logger's own is ignored for the same reason.
#
# The release's value replaces a different one here: these exist to raise a floor, and a stale one
# would bring the vulnerability back. One a release drops is left in place - it is harmless.
if [[ "$PKG" == */node_modules/frugal-iot-server && -f ./package.json ]]; then
  section "Dependencies:"
  OVR_SET=$(node -e '
    const fs = require("fs");
    const want = JSON.parse(fs.readFileSync(process.argv[1])).overrides || {};
    const local = JSON.parse(fs.readFileSync("./package.json"));
    const have = local.overrides || {};
    const changed = Object.keys(want).filter(k => JSON.stringify(have[k]) !== JSON.stringify(want[k]));
    if (changed.length) {
      local.overrides = { ...have, ...want };
      fs.writeFileSync("./package.json", JSON.stringify(local, null, 2) + "\n");
    }
    console.log(changed.map(k => k + " " + JSON.stringify(want[k])).join("\n"));
  ' "${PKG}/package.json") || OVR_SET="ERROR"
  if [[ "$OVR_SET" == ERROR ]]; then
    echo "  ERROR: could not read or update ./package.json - its overrides are unchanged" >&2
  elif [[ -n "$OVR_SET" ]]; then
    for l in ${(f)OVR_SET}; do say "  set     ./package.json override ${l}"; done
    # The override changes nothing in node_modules until npm installs again
    if npm install --no-fund --no-audit; then
      say "  updated ./node_modules to match"
    else
      echo "  ERROR: npm install failed - run it again in $(pwd) before restarting the server" >&2
    fi
  fi
fi

# ---- 4. Is what was installed FROM extras/ still current? ----
# The files in extras/ are templates for files that live somewhere else - the broker's
# configuration, its ACL, the systemd units. Whether this directory's copy matches the release says
# nothing about any of them, so the question is asked of the file actually in use - found by asking
# the broker and systemd where that is, never by assuming a Pi's layout. Production's broker
# configuration is several hand-written files in conf.d, its unit is in /usr/lib/systemd/system, and
# checking "the usual place" there reported everything as absent, which was true and no help.
#
# Each is compared in the way it is allowed to differ, and what is reported is the lines that
# differ, not an instruction to go and diff it:
#  - the broker's configuration, setting by setting across every file it reads
#    (broker_conf_compare in scripts/broker-config.zsh)
#  - aclfile as a subset: addbridge-prod appends a stanza per bridge, so only a line this release
#    ships and the installed file lacks is a finding
#  - frugaliot.service with User, WorkingDirectory and ExecStart normalised, because the installer
#    rewrites those for whoever runs it and wherever the server went
STALE=()        # "installed|packaged" - and STALE_LINES, what differs, in the same order
STALE_LINES=()
UNREADABLE=()   # there, but not readable even with sudo -n

# norm_text <how>: settings only - comments and blank lines gone - with what an installer
# legitimately rewrites reduced to its name. Reads its standard input.
norm_text() {
  local expr='s#^##'
  [[ $1 == service ]] && expr='s#^(User|WorkingDirectory|ExecStart)=.*#\1=(set by the installer)#'
  sed -E "$expr" | grep -vE '^[[:space:]]*(#|$)' || true
}

# check_installed <packaged file> <installed path> <exact|service|subset>
# The installed file is read with broker_conf_cat, which retries with sudo -n: the aclfile is
# mosquitto:mosquitto 600, so reading it plainly as the service user always fails.
check_installed() {
  local from=$1 to=$2 how=$3 here lines
  [[ -e "$from" && -e "$to" ]] || return 0
  if ! here=$(broker_conf_cat "$to"); then
    UNREADABLE+=("$to")
    return 0
  fi
  case "$how" in
    subset)
      # awk, not comm: OpenWrt's BusyBox is built without comm. Lines of the release's file that are not in here.
      lines=$(awk 'NR==FNR {have[$0]=1; next} !($0 in have)' <(print -r -- "$here" | norm_text exact) <(norm_text exact < "$from" | sort -u) |
        sed 's/^/release only: /') || true
      ;;
    *)
      # "here" and "release", from diff's < and >; its hunk headers say nothing to a reader
      lines=$(diff <(print -r -- "$here" | norm_text "$how") <(norm_text "$how" < "$from") |
        sed -n -e 's/^< /here only:    /p' -e 's/^> /release only: /p') || true
      ;;
  esac
  if [[ -n "$lines" ]]; then
    STALE+=("${to}|${from}")
    STALE_LINES+=("$lines")
  fi
}

# Where systemd keeps a unit, if it has one - /etc/systemd/system on a Pi, /usr/lib/systemd/system
# on production
unit_path() {
  command -v systemctl >/dev/null 2>&1 || return 0
  systemctl show -p FragmentPath --value "$1" 2>/dev/null || true
}

# An installer (install-pi.sh, install-openwrt.sh) runs this BEFORE it installs the release's broker
# configuration and service, so comparing them here only lists what the installer is about to fix -
# a page of "missing" that a first-time reader takes for errors. FRUGAL_IOT_INSTALLER says so.
INSTALLER=${FRUGAL_IOT_INSTALLER:-}
# Advice differs on a router: no sudo or systemd, and its installer is the one to re-run
if [[ -f /etc/openwrt_release ]]; then
  REINSTALL="re-running install-openwrt.sh --upgrade does that"
  RESTART_MQ="/etc/init.d/mosquitto restart"
else
  REINSTALL="on a Pi set up by install-pi.sh, re-running it does that"
  RESTART_MQ="sudo systemctl restart mosquitto"
fi

# The broker: what it reads, asked of its own configuration
source "${PKG}/scripts/broker-config.zsh"
BROKER_CONF_FILES=()
BROKER_CONF_UNREADABLE=()
[[ -z "$INSTALLER" ]] && broker_conf_read
BROKER_FINDINGS=""
if (( ${#BROKER_CONF_FILES} )); then
  BROKER_FINDINGS=$(broker_conf_compare "${PKG}/extras/mosquitto.conf")
  broker_setting acl_file
  [[ -n "$BROKER_SETTING" ]] && check_installed "${PKG}/extras/aclfile" "$BROKER_SETTING" subset
fi

SERVICE_UNIT=""
[[ -z "$INSTALLER" ]] && SERVICE_UNIT=$(unit_path frugaliot.service)
[[ -n "$SERVICE_UNIT" ]] && check_installed "${PKG}/extras/frugaliot.service" "$SERVICE_UNIT" service
# The setup network's watchdog exists only on a Pi with WiFi that install-pi.sh gave one. Anywhere
# else it is simply not there, and saying so at every upgrade was noise.
WATCHDOG_UNIT=""
[[ -z "$INSTALLER" ]] && WATCHDOG_UNIT=$(unit_path frugaliot-ap-watchdog.service)
if [[ -n "$WATCHDOG_UNIT" ]]; then
  check_installed "${PKG}/extras/frugaliot-ap-watchdog.service" "$WATCHDOG_UNIT" exact
  check_installed "${PKG}/extras/frugaliot-ap-watchdog.timer" "$(unit_path frugaliot-ap-watchdog.timer)" exact
  check_installed "${PKG}/extras/frugaliot-ap-watchdog" /usr/local/sbin/frugaliot-ap-watchdog exact
fi

if (( ${#REPLACED_TO} )); then
  SAID=1
  echo
  echo "Schema files replaced by this release's version. These lines were only in the old copy:"
  for i in {1..${#REPLACED_TO}}; do
    echo "  ${REPLACED_TO[$i]}   (old copy: ${REPLACED_BAK[$i]})"
    print -r -- "${REPLACED_OURS[$i]}" | head -10 | sed 's/^/      /'
    (( $(print -r -- "${REPLACED_OURS[$i]}" | wc -l) > 10 )) && echo "      ..."
  done
  echo "Usually that is just what the release changed or removed, and nothing needs doing. If you"
  echo "added any of them yourself, copy them back from the old copy. Then restart the server."
fi

if [[ -n "$BROKER_FINDINGS" ]]; then
  SAID=1
  echo
  echo "The broker's configuration, compared setting by setting with this release's"
  echo "extras/mosquitto.conf, across the ${#BROKER_CONF_FILES} file(s) it reads:"
  BROKER_REAL=0
  for l in ${(f)BROKER_FINDINGS}; do
    case ${l%%$'\t'*} in
      missing)   echo "  missing:     ${l#*$'\t'}"; (( BROKER_REAL++ )) || true ;;
      differs)   echo "  different:   ${l#*$'\t'}"; (( BROKER_REAL++ )) || true ;;
      elsewhere) echo "  (fine)       ${l#*$'\t'}" ;;
    esac
  done
  if (( BROKER_REAL )); then
    echo "To bring it in line, put the settings above in any file in /etc/mosquitto/conf.d/ -"
    echo "${REINSTALL} - then: ${RESTART_MQ}"
  fi
fi
(( ${#BROKER_CONF_UNREADABLE} )) &&
  { SAID=1; echo; echo "Broker configuration not readable as $(id -un), so the comparison above is incomplete: ${(j:, :)BROKER_CONF_UNREADABLE}"; }

if (( ${#STALE} )); then
  SAID=1
  echo
  echo "Installed elsewhere from extras/, and different from this release:"
  for i in {1..${#STALE}}; do
    echo "  ${STALE[$i]%%|*}"
    print -r -- "${STALE_LINES[$i]}" | sed 's/^/      /'
  done
  echo "Bring them in line by hand - change the \"here only\" lines to the \"release only\" ones - or"
  echo "${REINSTALL}. The whole difference, if you want it:"
  for e in $STALE; do echo "  sudo diff ${e%%|*} ${e#*|}"; done
fi

if (( ${#UNREADABLE} )); then
  SAID=1
  echo
  echo "There, but not readable as $(id -un) without a sudo password, so not compared: ${(j:, :)UNREADABLE}"
  echo "To compare them too: sudo -v, then run this again"
fi

if [[ -n "$INSTALLER" ]]; then
  :   # the installer carries on with the next steps itself, and says what is left at the end
elif (( FRESH_DB )); then
  echo
  echo "Ready. Next:"
  echo "  npx --no frugal-iot-setpassword superuser <password>            # so you can log in as the administrator"
  echo "  npx --no frugal-iot-addorganization <org-id> <name> <email> <phone> <login-password>"
  echo "  npx --no frugal-iot-server                                      # start it"
elif (( SAID )); then
  echo
  echo "Restart the server for any of the above to take effect."
else
  echo "Nothing to change - this directory is up to date with the release."
fi
