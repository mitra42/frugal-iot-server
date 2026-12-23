#!/bin/sh
#
# Install a complete Frugal IoT server - broker, server, service - on an OpenWrt router.
#
# UNTESTED ON REAL HARDWARE. It is install-pi.sh's job done with opkg, procd and BusyBox, written
# from knowledge of OpenWrt rather than from a router. Run scripts/openwrt-preflight.sh first; if that
# reports FAIL, this will too. docs/OPENWRT.md says what to send back when something goes wrong.
#
#   wget -O install-openwrt.sh https://raw.githubusercontent.com/mitra42/frugal-iot-server/main/scripts/install-openwrt.sh
#   sh install-openwrt.sh --org myfarm --name "My Farm" --email you@example.com --phone +61123456789 \
#                         --dir /mnt/sda1/frugal-iot
#
# And to upgrade it later, from wherever it went - nothing else to remember:
#   sh /mnt/sda1/frugal-iot/node_modules/frugal-iot-server/scripts/install-openwrt.sh --upgrade
#
# Plain /bin/sh on purpose - a fresh OpenWrt has neither bash nor zsh. (zsh IS installed here, because
# the server's own setup commands - npx frugal-iot-addorganization and friends - are zsh scripts.)
#
# Passwords not given are generated and printed at the end, and kept in a log readable only by root.
# Safe to run again: each step checks whether it is already done.
#
# What it does NOT do: set up HTTPS (over-the-air updates need it), open anything in the firewall, or
# flash your sensor nodes. It prints the settings to give them.

# ---------------------------------------------------------------- log everything, keep the exit code
# Re-run ourselves with output going to the terminal and a log. A pipe to tee loses the exit status
# in plain sh, so it is passed out through a file.
case " $* " in
  *" --dry-run "*|*" --help "*|*" -h "*) ;;
  *)
    if [ -z "${FRUGAL_INSTALL_LOGGING:-}" ] && [ -f "$0" ]; then
      FRUGAL_INSTALL_LOG="/root/frugal-iot-install-$(date +%Y%m%d-%H%M%S).log"
      ( umask 077; : >> "$FRUGAL_INSTALL_LOG" )
      RC_FILE=$(mktemp)
      export FRUGAL_INSTALL_LOGGING=1 FRUGAL_INSTALL_LOG
      ( sh "$0" "$@" && echo 0 > "$RC_FILE" || echo $? > "$RC_FILE" ) 2>&1 | tee -a "$FRUGAL_INSTALL_LOG"
      RC=$(cat "$RC_FILE"); rm -f "$RC_FILE"
      exit "${RC:-1}"
    fi ;;
esac

set -eu

# ---------------------------------------------------------------- settings and arguments

ORG_ID=""; ORG_NAME=""; ORG_EMAIL=""; ORG_PHONE=""
SUPER_PW=""; LOGIN_PW=""; BROKER_HOST=""
INSTALL_DIR="/opt/frugal-iot"; RUN_USER="root"
ASSUME_YES=0; DRY_RUN=0; FORCE=0; UPGRADE=0; DIR_GIVEN=0; USER_GIVEN=0
BRIDGE_HOST=""; BRIDGE_ACCOUNT=""; BRIDGE_PW=""; REPLICA_TOKEN=""
PACKAGE="frugal-iot-server"
LOG="${FRUGAL_INSTALL_LOG:-none}"
MQ_STATE="/etc/mosquitto/state"

usage() {
  cat <<USAGE
Usage: sh install-openwrt.sh [options]

  --org <id>           organization id, 1-10 lower-case letters or digits. Becomes the first part of
                       every MQTT topic, so it must match what your nodes publish to.
  --name "<name>"      organization display name
  --email <address>    contact address for the organization
  --phone <number>     contact phone, "+" and digits only
  --superuser-password password for this server's administrator login (generated if not given)
  --login-password     web login password for the organization's own account (generated if not given)
  --broker-host <host> what browsers and nodes should call this router. Default: its LAN address.
  --dir <path>         where to install. Default: ${INSTALL_DIR}. Needs ~400 MB free on ext4/f2fs/btrfs,
                       so on most routers this is a USB or SSD drive: --dir /mnt/sda1/frugal-iot
  --user <name>        account to run the server as. Default: root, which is what most OpenWrt
                       services do. A named account is created if it does not exist.
  --yes                never ask anything
  --force              carry on past checks that would otherwise stop the install
  --dry-run            check the arguments and the router, say what would be done, change nothing
  --upgrade            upgrade an existing installation to the latest release. Everything else is
                       read from what is installed - the directory, the account, the organization -
                       so nothing from the first install needs remembering.

 To make this router a bridge to a production server from the start (docs/OPENWRT.md, "Bridging"):
  --bridge <production host> <bridge account>
                       e.g. --bridge frugaliot.example.org bridge-shed. First add the bridge on
                       production's dashboard, which shows a broker password and a replica token;
                       both are asked for. The organization's logins then come from production, so
                       no login is made for it here, and --email, --phone and --name are not needed.
  --bridge-password <pw>, --replica-token <token>
                       give those two on the command line instead of being asked
  --package <spec>     what to npm install instead of the latest release - for testing one that is
                       not released, e.g. --package /mnt/sda1/frugal-iot-server-2.1.4.tgz
  --help
USAGE
  exit "${1:-0}"
}

need_arg() { [ $# -ge 2 ] || { echo "$1 needs a value" >&2; usage 1; }; }

while [ $# -gt 0 ]; do
  case "$1" in
    --org)                 need_arg "$@"; ORG_ID=$2; shift 2 ;;
    --name)                need_arg "$@"; ORG_NAME=$2; shift 2 ;;
    --email)               need_arg "$@"; ORG_EMAIL=$2; shift 2 ;;
    --phone)               need_arg "$@"; ORG_PHONE=$2; shift 2 ;;
    --superuser-password)  need_arg "$@"; SUPER_PW=$2; shift 2 ;;
    --login-password)      need_arg "$@"; LOGIN_PW=$2; shift 2 ;;
    # Gone with the organization's shared broker account (S8). Accepted and ignored, so a command
    # line written for an earlier release still runs.
    --broker-password)     need_arg "$@"; echo "Note: --broker-password is no longer used - every node, browser and logger has its own broker account" >&2; shift 2 ;;
    --broker-host)         need_arg "$@"; BROKER_HOST=$2; shift 2 ;;
    --dir)                 need_arg "$@"; INSTALL_DIR=$2; DIR_GIVEN=1; shift 2 ;;
    --user)                need_arg "$@"; RUN_USER=$2; USER_GIVEN=1; shift 2 ;;
    --upgrade)             UPGRADE=1; shift ;;
    --bridge)              [ $# -ge 3 ] || { echo "--bridge needs two values: <production host> <bridge account>" >&2; usage 1; }
                           BRIDGE_HOST=$2; BRIDGE_ACCOUNT=$3; shift 3 ;;
    --bridge-password)     need_arg "$@"; BRIDGE_PW=$2; shift 2 ;;
    --replica-token)       need_arg "$@"; REPLICA_TOKEN=$2; shift 2 ;;
    --package)             need_arg "$@"; PACKAGE=$2; shift 2 ;;
    --yes|-y)              ASSUME_YES=1; shift ;;
    --force)               FORCE=1; shift ;;
    --dry-run)             DRY_RUN=1; shift ;;
    --help|-h)             usage 0 ;;
    *) echo "Unknown option: $1" >&2; usage 1 ;;
  esac
done

STEP_N=0
step()  { STEP_N=$((STEP_N+1)); echo; echo "=== ${STEP_N}. $* ==="; }
info()  { echo "    $*"; }
ok()    { echo "    ok: $*"; }
skip()  { echo "    already done: $*"; }
warn()  { echo "    WARNING: $*"; }
die()   { echo; echo "STOPPED: $*" >&2; exit 1; }

on_exit() {
  rc=$?
  if [ "$rc" -ne 0 ] && [ "$DRY_RUN" = 0 ]; then
    echo
    echo "=== Stopped (exit ${rc}) ==="
    echo "Nothing after the last 'ok' above has been done. Run it again once the cause is dealt"
    echo "with - the steps that succeeded are not repeated."
    [ "$LOG" != none ] && echo "The log of this run, to send back if you need help: ${LOG}"
  fi
}
trap on_exit EXIT

randpw() { LC_ALL=C tr -dc 'A-Za-z0-9' < /dev/urandom | head -c 16 || true; }

ask() { # ask <variable> <prompt>
  eval "cur=\${$1:-}"
  [ -n "$cur" ] && return 0
  if [ "$ASSUME_YES" = 1 ] || [ ! -t 0 ]; then
    die "nothing given for '$2', and there is no terminal to ask at. Pass it on the command line - see --help."
  fi
  printf '    %s: ' "$2"; read -r reply
  [ -n "$reply" ] || die "that cannot be empty"
  eval "$1=\$reply"
}

ask_secret() { # ask_secret <variable> <prompt> - as ask, without echoing what is typed
  eval "cur=\${$1:-}"
  [ -n "$cur" ] && return 0
  if [ "$ASSUME_YES" = 1 ] || [ ! -t 0 ]; then
    die "nothing given for '$2', and there is no terminal to ask at. Pass it on the command line - see --help."
  fi
  printf '    %s: ' "$2"
  stty -echo 2>/dev/null || true; read -r reply; stty echo 2>/dev/null || true; echo
  [ -n "$reply" ] || die "that cannot be empty"
  eval "$1=\$reply"
}

# Passwords go inside single quotes on a shell command line, so refuse one that contains a quote
no_quote() { case "$2" in *\'*) die "$1 must not contain a single quote" ;; esac; }

# ---------------------------------------------------------------- package manager
if command -v opkg >/dev/null 2>&1; then PM=opkg
elif command -v apk >/dev/null 2>&1; then PM=apk
else PM=""; fi

pkg_update() { case "$PM" in opkg) opkg update ;; apk) apk update ;; esac; }
pkg_installed() {
  case "$PM" in
    opkg) opkg list-installed 2>/dev/null | grep -q "^$1 " ;;
    apk)  apk info -e "$1" >/dev/null 2>&1 ;;
    *)    return 1 ;;
  esac
}
pkg_available() {
  case "$PM" in
    opkg) opkg list 2>/dev/null | grep -q "^$1 - " ;;
    apk)  apk search -e "$1" 2>/dev/null | grep -q . ;;
    *)    return 1 ;;
  esac
}
pkg_add() { # install packages, stopping on the first that cannot be had, and saying which
  for p in "$@"; do
    pkg_installed "$p" && continue
    case "$PM" in
      opkg) opkg install "$p" ;;
      apk)  apk add "$p" ;;
    esac || die "could not install package '${p}'"
    info "installed ${p}"
  done
}

node_version_ok() { # "v20.17.0" -> succeeds if at least 20.17
  echo "$1" | sed 's/^v//' | awk -F'[.-]' '{ exit !($1 > 20 || ($1 == 20 && $2 >= 17)) }'
}

mount_info() { # "mountpoint fstype" of whatever holds a path (or its nearest existing parent)
  p=$1
  while [ ! -e "$p" ] && [ "$p" != / ]; do p=$(dirname "$p"); done
  p=$(cd "$p" 2>/dev/null && pwd -P || echo "$p")
  awk -v p="$p" '
    { m = $2; pre = (m == "/") ? "/" : (m "/")
      if ((p == m || index(p, pre) == 1) && length(m) >= length(best)) { best = m; fs = $3 } }
    END { print best, fs }' /proc/mounts
}
free_mb() {
  p=$1; while [ ! -e "$p" ] && [ "$p" != / ]; do p=$(dirname "$p"); done
  df -Pk "$p" 2>/dev/null | awk 'NR==2 {print int($4/1024)}'
}

# Run a command as the account that owns the install, from the install directory. npm's cache goes
# under the install directory too: the router's own flash is small, and the default is ~/.npm.
in_dir() {
  # FRUGAL_IOT_INSTALLER: frugal-iot-init and -addorganization leave out advice that this script acts on
  # itself a few steps later (compare the broker with the release; restart the server)
  cmd="export HOME='${INSTALL_DIR}' npm_config_cache='${INSTALL_DIR}/.npm-cache' NPM_CONFIG_UPDATE_NOTIFIER=false FRUGAL_IOT_INSTALLER=1; cd '${INSTALL_DIR}' && $1"
  if [ "$RUN_USER" = root ]; then sh -c "$cmd"; else su -s /bin/sh "$RUN_USER" -c "$cmd"; fi
}

# OpenWrt's BusyBox has no install(1) - it is in the separate coreutils-install package, which
# stopped the first real run at the first file it tried to place. Same effect with cp, chown, chmod
# and mv; the mv makes it atomic, so the broker never sees a half-written file.
put() { # put <mode> <owner> <group> <source> <destination>
  put_tmp="$5.new.$$"
  cp "$4" "$put_tmp" && chown "$2:$3" "$put_tmp" && chmod "$1" "$put_tmp" && mv -f "$put_tmp" "$5"
}

# ---------------------------------------------------------------- is this a machine we can do this on

echo "Frugal IoT server installation - OpenWrt"
[ "$DRY_RUN" = 1 ] && echo "Dry run - nothing will be changed" || echo "Log: ${LOG}"

step "Checking the router"
[ "$(uname -s)" = Linux ] || die "this is $(uname -s), not Linux"
[ "$(id -u)" = 0 ] || die "run this as root - it installs packages and a system service"
if [ -r /etc/openwrt_release ]; then
  . /etc/openwrt_release
  info "${DISTRIB_DESCRIPTION:-OpenWrt}  (${DISTRIB_TARGET:-?}, ${DISTRIB_ARCH:-?})"
elif [ "$FORCE" = 1 ]; then
  warn "not OpenWrt - carrying on because of --force"
  DISTRIB_ARCH=$(uname -m)
else
  die "this does not look like OpenWrt (no /etc/openwrt_release). For Raspberry Pi OS or Debian use install-pi.sh. --force overrides."
fi
[ -n "$PM" ] || die "found neither opkg nor apk"
info "package manager: ${PM}"
[ -r /tmp/sysinfo/model ] && info "board: $(cat /tmp/sysinfo/model)"

# An upgrade takes the directory and the account from the service the first run installed. Re-running
# with the first install's arguments was the alternative, and leaving out --dir or --user from it
# silently installs a second server into /opt, or rewrites the service to run as root over files
# another account owns.
if [ "$UPGRADE" = 1 ]; then
  INIT_FILE=/etc/init.d/frugaliot
  [ -f "$INIT_FILE" ] || die "--upgrade, but there is no ${INIT_FILE}, so nothing installed here to upgrade. Leave --upgrade out to install."
  WAS_DIR=$(sed -n "s|.*cd '\([^']*\)'.*|\1|p" "$INIT_FILE" | head -1)
  WAS_USER=$(awk '$1 == "procd_set_param" && $2 == "user" {print $3}' "$INIT_FILE" | head -1)
  [ -n "$WAS_DIR" ] || die "could not find the install directory in ${INIT_FILE}. Give it with --dir."
  if [ "$DIR_GIVEN" = 1 ] && [ "$INSTALL_DIR" != "$WAS_DIR" ]; then
    die "--dir ${INSTALL_DIR}, but the installed service runs from ${WAS_DIR}. Leave --dir out to upgrade that one."
  fi
  INSTALL_DIR=$WAS_DIR
  [ "$USER_GIVEN" = 1 ] || RUN_USER=${WAS_USER:-root}
  [ -d "${INSTALL_DIR}/node_modules/frugal-iot-server" ] || die "${INSTALL_DIR} has no node_modules/frugal-iot-server - is the drive mounted?"
  info "upgrading the installation in ${INSTALL_DIR}, run as ${RUN_USER}"
fi

case "${DISTRIB_ARCH:-}" in
  x86_64*|aarch64*) ;;
  *) warn "CPU architecture ${DISTRIB_ARCH:-unknown}: node and the sqlite3 module may not exist for it. openwrt-preflight.sh says whether they do." ;;
esac

MEM_KB=$(awk '/^MemTotal:/ {print $2}' /proc/meminfo 2>/dev/null || echo 0)
info "memory: $((MEM_KB / 1024)) MB"
if [ "$MEM_KB" -lt 240000 ] && [ "$FORCE" != 1 ]; then die "under 256 MB of memory - the server alone uses about 250 MB. --force overrides."; fi
# --loglevel=error: npm's warnings here are about the server's dependencies - deprecations, and an
# engine warning that frugal-iot-init's overrides then resolve - which nobody installing can act on,
# and which read as errors. A real failure is still printed, and stops the install.
NPM_FLAGS="--no-audit --no-fund --loglevel=error"
[ "$MEM_KB" -lt 1200000 ] && NPM_FLAGS="--maxsockets 1 ${NPM_FLAGS}"

set -- $(mount_info "$INSTALL_DIR"); DMNT=${1:-/}; DFS=${2:-?}
DFREE=$(free_mb "$INSTALL_DIR"); DFREE=${DFREE:-0}
info "install into ${INSTALL_DIR}: on ${DMNT} (${DFS}), ${DFREE} MB free"
case "$DFS" in
  vfat|exfat|msdos|ntfs|fuseblk)
    die "${INSTALL_DIR} is on ${DFS}, which has no Unix permissions or symlinks. Use an ext4 drive: --dir /mnt/<drive>/frugal-iot" ;;
esac
if [ "$UPGRADE" = 1 ]; then
  # Most of the 400 MB is already in use by the installation being upgraded
  if [ "$DFREE" -lt 100 ] && [ "$FORCE" != 1 ]; then
    die "only ${DFREE} MB free under ${INSTALL_DIR}; an upgrade wants about 100 MB while npm works. --force overrides."
  fi
elif [ "$DFREE" -lt 400 ] && [ "$FORCE" != 1 ]; then
  die "only ${DFREE} MB free under ${INSTALL_DIR}; about 400 MB is wanted. Attach a drive and use --dir, or --force."
fi

if [ "$UPGRADE" = 1 ]; then
  # The organizations exist already. One is needed only for the broker test and the summary.
  ORGS=$(ls "${INSTALL_DIR}/config.d/organizations/" 2>/dev/null | sed -n 's/\.yaml$//p' || true)
  [ -n "$ORGS" ] || die "no organizations in ${INSTALL_DIR}/config.d/organizations/ - is this a finished installation?"
  [ -n "$ORG_ID" ] || ORG_ID=$(echo "$ORGS" | head -1)
  ORG_NAME="(existing)"
elif [ -n "$BRIDGE_HOST" ]; then
  # A bridge's organization is production's: its people, and what they may do, come from there with
  # the replica token. So no login is made for it here - one would only collide with production's
  # login of the same name, which the replica then refuses to take.
  ask ORG_ID    "Organization id - the same as on production (e.g. myfarm)"
  echo "$ORG_ID" | grep -qE '^[a-z0-9]{1,10}$' || die "organization id must be 1-10 lower-case letters or digits: '${ORG_ID}'"
  [ -n "$ORG_NAME" ] || ORG_NAME=$ORG_ID
  echo "$BRIDGE_HOST" | grep -qE '^[A-Za-z0-9.-]+$' || die "--bridge: '${BRIDGE_HOST}' is not a host name (no https://, no port)"
  echo "$BRIDGE_ACCOUNT" | grep -qE '^bridge-[a-z0-9-]{1,20}$' || die "--bridge: the account is 'bridge-' and the short name given on production, e.g. bridge-shed - got '${BRIDGE_ACCOUNT}'"
  [ -n "$LOGIN_PW" ] && die "--login-password with --bridge: no login is made for a bridged organization; its logins come from production"
  # Asked now, not when they are needed: everything after this runs without anyone at the keyboard
  ask_secret BRIDGE_PW     "Broker password for ${BRIDGE_ACCOUNT}, from production's Add a bridge"
  ask_secret REPLICA_TOKEN "Replica token, from the same place"
else
  ask ORG_ID    "Organization id (1-10 lower-case letters or digits, e.g. myfarm)"
  echo "$ORG_ID" | grep -qE '^[a-z0-9]{1,10}$' || die "organization id must be 1-10 lower-case letters or digits: '${ORG_ID}'"
  ask ORG_NAME  "Organization display name (e.g. My Farm)"
  ask ORG_EMAIL "Contact email"
  ask ORG_PHONE "Contact phone ('+' and digits only)"
  echo "$ORG_PHONE" | grep -qE '^[+]?[0-9]+$' || die "phone must be '+' and digits only: '${ORG_PHONE}'"
fi
[ "$UPGRADE" = 1 ] && [ -n "$BRIDGE_HOST" ] && die "--bridge with --upgrade: to bridge an installed router, use frugal-iot-addbridge-pi - docs/OPENWRT.md, 'Bridging'"
for v in "ORG_NAME:$ORG_NAME" "ORG_EMAIL:$ORG_EMAIL" "SUPER_PW:$SUPER_PW" "LOGIN_PW:$LOGIN_PW" \
         "BRIDGE_PW:$BRIDGE_PW" "REPLICA_TOKEN:$REPLICA_TOKEN" "PACKAGE:$PACKAGE"; do
  no_quote "${v%%:*}" "${v#*:}"
done

GENERATED=""
[ -n "$SUPER_PW" ] || { SUPER_PW=$(randpw); GENERATED="$GENERATED SUPER_PW"; }
[ -n "$LOGIN_PW" ] || [ -n "$BRIDGE_HOST" ] || { LOGIN_PW=$(randpw); GENERATED="$GENERATED LOGIN_PW"; }

# A router has a fixed LAN address, which beats a ".local" name: that needs umdns installed, and
# Android cannot resolve it at all.
if [ -z "$BROKER_HOST" ] && [ "$UPGRADE" = 1 ]; then
  # Whatever the first install chose, or was told with --broker-host
  BROKER_HOST=$(sed -n 's|^broker:[[:space:]]*ws://\([^:/]*\).*|\1|p' "${INSTALL_DIR}/config.d/mqtt.yaml" 2>/dev/null | head -1 || true)
fi
if [ -z "$BROKER_HOST" ]; then
  BROKER_HOST=$(uci -q get network.lan.ipaddr 2>/dev/null | sed 's|/.*||' || true)
  [ -n "$BROKER_HOST" ] || BROKER_HOST=$(ip -4 -o addr show br-lan 2>/dev/null | awk '{print $4}' | sed 's|/.*||' | head -1 || true)
  [ -n "$BROKER_HOST" ] || die "could not work out this router's LAN address - say it with --broker-host"
fi
if [ "$UPGRADE" = 1 ]; then info "organizations: $(echo "$ORGS" | tr '\n' ' ')"
else info "organization: ${ORG_ID} (${ORG_NAME})"; fi
[ -n "$BRIDGE_HOST" ] && info "bridge:       to ${BRIDGE_HOST} as ${BRIDGE_ACCOUNT}, logins from there"
[ "$PACKAGE" = frugal-iot-server ] || info "package:      ${PACKAGE} (not the latest release)"
info "broker URL:   ws://${BROKER_HOST}:9012"
info "run as:       ${RUN_USER}"

# Node, from wherever it came. OpenWrt 25.12 has no node package for aarch64 at all, so a router
# like that has it unpacked by hand from a musl build (docs/OPENWRT.md says how). Insisting on the
# package then fails with "no such package" on a router that has a perfectly good node.
NODE_PKGS="node node-npm"
if command -v node >/dev/null 2>&1; then
  node -v >/dev/null 2>&1 || die "node is on this router but will not run. A musl build of node usually needs libstdcpp6 and libatomic1 ($( [ "$PM" = apk ] && echo 'apk add' || echo 'opkg install' ) libstdcpp6 libatomic1)."
  command -v npm >/dev/null 2>&1 || die "node $(node -v) is here but npm is not. Put npm on the PATH, or install node-npm."
  NODE_PKGS=""
  info "node:         $(node -v), already on this router, so no node package is installed"
fi

if [ "$DRY_RUN" = 1 ] && [ "$UPGRADE" = 1 ]; then
  cat <<PLAN

Nothing has been changed. Without --dry-run, this would:
  * npm update frugal-iot-server in ${INSTALL_DIR}, then carry on with the new release's copy of this script
  * install any package the new release needs
  * run frugal-iot-init, which adds new configuration and leaves yours alone
  * bring the broker's configuration and access control list up to date, and restart the broker
  * rebuild the broker's roles and groups, and restart the server
PLAN
  exit 0
fi

if [ "$DRY_RUN" = 1 ]; then
  cat <<PLAN

Nothing has been changed. With the same arguments and without --dry-run, this would:
  * install packages: ${NODE_PKGS:+${NODE_PKGS} }zsh sqlite3-cli curl ca-bundle, and mosquitto with its clients
  * npm install frugal-iot-server into ${INSTALL_DIR}
  * point the broker at ws://${BROKER_HOST}:9012, keeping its state under ${MQ_STATE} (not /var,
    which OpenWrt keeps in RAM and empties at every reboot)
  * configure mosquitto, with listeners on 1883 and 9012, then create the superuser and the ${ORG_ID} organization
${BRIDGE_HOST:+  * bridge the broker to ${BRIDGE_HOST} as ${BRIDGE_ACCOUNT}, and take ${ORG_ID}'s logins from there
}  * install /etc/init.d/frugaliot (procd) and start it
PLAN
  exit 0
fi

# ---------------------------------------------------------------- the new release

# Fetch the release, then hand over to ITS copy of this script: everything below installs what this
# script knows about, and the new release may know more. FRUGAL_UPGRADE_FETCHED stops the hand-over
# repeating; the log wrapper's variables pass through, so it is all one log.
if [ "$UPGRADE" = 1 ] && [ -z "${FRUGAL_UPGRADE_FETCHED:-}" ]; then
  step "Fetching the latest release"
  UPD_PKG="${INSTALL_DIR}/node_modules/frugal-iot-server"
  WAS_VERSION=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "${UPD_PKG}/package.json" | head -1)
  # npm may report vulnerabilities here, usually in uuid. frugal-iot-init, below, fixes them: do not npm audit fix.
  in_dir "npm update ${NPM_FLAGS} frugal-iot-server" || die "npm update failed. The reason is above."
  NOW_VERSION=$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "${UPD_PKG}/package.json" | head -1)
  if [ "$WAS_VERSION" = "$NOW_VERSION" ]; then ok "already the latest: ${NOW_VERSION}"
  else ok "${WAS_VERSION} -> ${NOW_VERSION}"; fi
  [ -f "${UPD_PKG}/scripts/install-openwrt.sh" ] || die "the new release has no scripts/install-openwrt.sh"
  export FRUGAL_UPGRADE_FETCHED=1
  # The arguments were consumed when they were parsed, so pass on what they decided. The directory and
  # account are passed even if they were read from the service, so the new copy upgrades the same one.
  set -- --upgrade --dir "$INSTALL_DIR" --user "$RUN_USER"
  [ "$ASSUME_YES" = 1 ] && set -- "$@" --yes
  [ "$FORCE" = 1 ] && set -- "$@" --force
  [ -n "$BROKER_HOST" ] && set -- "$@" --broker-host "$BROKER_HOST"
  exec sh "${UPD_PKG}/scripts/install-openwrt.sh" "$@"
fi

# ---------------------------------------------------------------- packages

step "Installing packages"
info "refreshing the package list"
pkg_update || die "could not refresh the package list - does the router have internet?"

if pkg_installed mosquitto-ssl || pkg_installed mosquitto-nossl; then MQ_PKG=installed
elif pkg_available mosquitto-ssl; then MQ_PKG=mosquitto-ssl
elif pkg_available mosquitto-nossl; then MQ_PKG=mosquitto-nossl
else die "this package feed has neither mosquitto-ssl nor mosquitto-nossl"; fi
case "$MQ_PKG" in
  mosquitto-nossl) MQ_CLIENT=mosquitto-client-nossl ;;
  *)               MQ_CLIENT=mosquitto-client-ssl ;;
esac
[ "$MQ_PKG" = installed ] && MQ_PKG=""; pkg_installed mosquitto-nossl && MQ_CLIENT=mosquitto-client-nossl

info "free space on the router's own flash before: $(free_mb /) MB"
if [ -n "$NODE_PKGS" ] && ! pkg_available node; then
  die "this package feed has no node (OpenWrt 25.12 has none for aarch64). Install Node.js 20.17 or later yourself - docs/OPENWRT.md, 'If the feed has no node, or too old a one' - then run this again."
fi
# GL.iNet's firmware (OpenWrt 21.02) has node 14: refuse before installing it, not after
if [ -n "$NODE_PKGS" ] && [ "$PM" = opkg ]; then
  FEED_NODE=$(opkg list node 2>/dev/null | awk '$1=="node" {print $3; exit}')
  [ -z "$FEED_NODE" ] || node_version_ok "$FEED_NODE" || die "this package feed's node is ${FEED_NODE}, older than the 20.17 the server needs. Install a newer one yourself - docs/OPENWRT.md, 'If the feed has no node, or too old a one' - then run this again."
fi
# shellcheck disable=SC2086
pkg_add ca-bundle ${NODE_PKGS} zsh sqlite3-cli curl ${MQ_PKG} ${MQ_CLIENT}
info "free space on the router's own flash after:  $(free_mb /) MB"
# Written to the log on purpose: which mosquitto parts this OpenWrt ships is the main unknown
case "$PM" in
  opkg) info "mosquitto packages in this feed: $(opkg list 2>/dev/null | awk '/^(lib)?mosquitto/ {printf "%s ", $1}')" ;;
  apk)  info "mosquitto packages in this feed: $(apk search mosquitto 2>/dev/null | tr '\n' ' ')" ;;
esac

NODE_VERSION=$(node -v)
info "node ${NODE_VERSION}, npm $(npm -v)"
node_version_ok "$NODE_VERSION" || die "node ${NODE_VERSION} is older than the 20.17 the server needs - docs/OPENWRT.md, 'If the feed has no node, or too old a one'"
command -v mosquitto_ctrl >/dev/null 2>&1 || die "no mosquitto_ctrl after installing ${MQ_CLIENT} - the dynamic security plugin cannot be set up without it"
command -v mosquitto_pub >/dev/null 2>&1 || die "no mosquitto_pub - the broker test cannot run"
command -v mosquitto_sub >/dev/null 2>&1 || die "no mosquitto_sub - the broker test cannot run"
ok "packages installed"

# ---------------------------------------------------------------- the account that runs it

step "The account the server runs as"
if [ "$RUN_USER" = root ]; then
  info "root - as most OpenWrt services run. Use --user <name> to run as a separate account."
else
  if id "$RUN_USER" >/dev/null 2>&1; then
    skip "user ${RUN_USER} exists"
  else
    # BusyBox adduser: -D no password, -H no home directory. The shell is /bin/false, so everything
    # run as this account goes through "su -s /bin/sh".
    if command -v adduser >/dev/null 2>&1 && adduser -D -H -s /bin/false -h "$INSTALL_DIR" "$RUN_USER" 2>/dev/null; then :
    elif command -v useradd >/dev/null 2>&1 && useradd -M -s /bin/false -d "$INSTALL_DIR" "$RUN_USER"; then :
    else die "could not create user ${RUN_USER}. Install the 'shadow-useradd' package, or leave --user out to run as root."; fi
    ok "created user ${RUN_USER}"
  fi
fi
mkdir -p "$INSTALL_DIR"
[ "$RUN_USER" = root ] || chown "$RUN_USER" "$INSTALL_DIR"

# ---------------------------------------------------------------- the server

step "Installing the Frugal IoT server"
PKG_DIR="${INSTALL_DIR}/node_modules/frugal-iot-server"
if [ -d "$PKG_DIR" ]; then
  skip "already installed in ${INSTALL_DIR}"
else
  # shellcheck disable=SC2086
  in_dir "npm install ${NPM_FLAGS} '${PACKAGE}'" || die "npm install failed. The reason is above."
  ok "installed"
fi
info "server $(in_dir "node -e \"console.log(require('${PKG_DIR}/package.json').version)\"")"

step "Checking the compiled part of sqlite3 actually loads"
if in_dir "node -e \"require('sqlite3')\"" >/dev/null 2>&1; then
  ok "sqlite3 loads"
else
  in_dir "node -e \"require('sqlite3')\"" 2>&1 | tail -5 | sed 's/^/    /' || true
  die "sqlite3 will not load on this router. It is a compiled module, and the ready-made binary the server relies on is probably not published for this CPU and C library (OpenWrt uses musl). The messages above are what to send back."
fi

step "Setting up the server's directory"
in_dir "npx --no frugal-iot-init" || die "frugal-iot-init failed"
ok "configuration, directories and database in place"

step "Pointing the server at this router's own broker"
MQTT_YAML="${INSTALL_DIR}/config.d/mqtt.yaml"
CURRENT_BROKER=$(sed -n 's/^broker:[[:space:]]*//p' "$MQTT_YAML" 2>/dev/null | head -1 || true)
WANTED_BROKER="ws://${BROKER_HOST}:9012"
if [ "$CURRENT_BROKER" = "$WANTED_BROKER" ]; then
  skip "broker already ${WANTED_BROKER}"
else
  in_dir "printf '# This router is its own broker - see docs/OPENWRT.md\nbroker: %s\n' '${WANTED_BROKER}' > '${MQTT_YAML}'"
  ok "broker set to ${WANTED_BROKER} (was ${CURRENT_BROKER:-unset})"
fi

# ---------------------------------------------------------------- the broker

step "Configuring the broker"
# Who mosquitto drops to after reading its configuration. Everything it opens afterwards - the
# password file, the ACL, the plugin's state - has to belong to that account.
MQ_CONF=/etc/mosquitto/mosquitto.conf
MQ_USER=$(awk '/^[[:space:]]*user[[:space:]]/ {print $2}' "$MQ_CONF" 2>/dev/null | tail -1 || true)
[ -n "$MQ_USER" ] || MQ_USER=mosquitto
id "$MQ_USER" >/dev/null 2>&1 || { warn "no '${MQ_USER}' account on this router - the broker will use 'nobody'"; MQ_USER=nobody; }
MQ_GROUP=$(id -gn "$MQ_USER")
info "the broker runs as ${MQ_USER}:${MQ_GROUP}"

mkdir -p /etc/mosquitto/conf.d "$MQ_STATE"
chown "$MQ_USER:$MQ_GROUP" "$MQ_STATE"; chmod 700 "$MQ_STATE"

# OpenWrt's /var is /tmp, i.e. RAM. The shipped configuration keeps the password file and the dynamic
# security state in /var/lib/mosquitto, which here would be gone at every reboot - taking every
# account with it - so both are redirected to ${MQ_STATE}.
SRC_CONF="${PKG_DIR}/extras/mosquitto.conf"; [ -f "$SRC_CONF" ] || die "no extras/mosquitto.conf in ${PKG_DIR}"
SRC_ACL="${PKG_DIR}/extras/aclfile";         [ -f "$SRC_ACL" ]  || die "no extras/aclfile in ${PKG_DIR}"

# The main configuration must read conf.d, and must keep its persistence somewhere that survives a
# reboot: retained values are how the dashboard shows something the moment it opens.
if [ ! -f "$MQ_CONF" ]; then
  printf 'user %s\npersistence true\npersistence_location %s/\ninclude_dir /etc/mosquitto/conf.d\n' "$MQ_USER" "$MQ_STATE" > "$MQ_CONF"
  ok "wrote ${MQ_CONF}"
else
  [ -f "${MQ_CONF}.pre-frugal" ] || cp -p "$MQ_CONF" "${MQ_CONF}.pre-frugal"
  grep -qE '^[[:space:]]*include_dir' "$MQ_CONF" || { printf '\ninclude_dir /etc/mosquitto/conf.d\n' >> "$MQ_CONF"; ok "added include_dir to ${MQ_CONF}"; }
  if grep -qE '^[[:space:]]*persistence[[:space:]]' "$MQ_CONF"; then
    sed -i 's/^[[:space:]]*persistence[[:space:]].*/persistence true/' "$MQ_CONF"
  else
    printf 'persistence true\n' >> "$MQ_CONF"
  fi
  PLOC=$(awk '/^[[:space:]]*persistence_location[[:space:]]/ {print $2}' "$MQ_CONF" | tail -1)
  case "$PLOC" in
    ""|/tmp*|/var/*|/run/*)
      if [ -n "$PLOC" ]; then sed -i "s|^[[:space:]]*persistence_location[[:space:]].*|persistence_location ${MQ_STATE}/|" "$MQ_CONF"
      else printf 'persistence_location %s/\n' "$MQ_STATE" >> "$MQ_CONF"; fi
      ok "persistence moved from '${PLOC:-unset}' to ${MQ_STATE}/ so it survives a reboot (original saved as ${MQ_CONF}.pre-frugal)" ;;
    *) skip "persistence already at ${PLOC}" ;;
  esac
fi

# The ACL goes in first: the configuration names it, and the broker will not start without it
if [ ! -e /etc/mosquitto/aclfile ]; then
  put 600 "$MQ_USER" "$MQ_GROUP" "$SRC_ACL" /etc/mosquitto/aclfile
  ok "access control list installed"
else
  T1=$(mktemp); T2=$(mktemp)
  grep -vE '^[[:space:]]*(#|$)' "$SRC_ACL" > "$T1" || true
  grep -vE '^[[:space:]]*(#|$)' /etc/mosquitto/aclfile > "$T2" || true
  ACL_MISSING=$(grep -vxFf "$T2" "$T1" || true)
  ACL_ADDED=$(grep -cE '^[[:space:]]*user[[:space:]]' /etc/mosquitto/aclfile || true)
  rm -f "$T1" "$T2"
  if [ -z "$ACL_MISSING" ]; then skip "/etc/mosquitto/aclfile already has every rule this release ships"
  elif [ "${ACL_ADDED:-0}" = 0 ]; then
    put 600 "$MQ_USER" "$MQ_GROUP" "$SRC_ACL" /etc/mosquitto/aclfile
    ok "access control list brought up to date"
  else
    warn "/etc/mosquitto/aclfile is missing rules this release ships and holds ${ACL_ADDED} added by hand, which replacing it would delete. Add these yourself:"
    echo "$ACL_MISSING" | sed 's/^/        /'
  fi
fi

# The dynamic security plugin, if this mosquitto has one
DYNSEC_SO=""
for cand in /usr/lib/mosquitto/mosquitto_dynamic_security.so /usr/lib/mosquitto_dynamic_security.so \
            /usr/lib/*/mosquitto_dynamic_security.so /usr/lib/*/mosquitto/mosquitto_dynamic_security.so; do
  [ -f "$cand" ] && { DYNSEC_SO=$cand; break; }
done
DYNSEC_JSON="${MQ_STATE}/dynamic-security.json"
SECRETS="${INSTALL_DIR}/config.d/secrets.yaml"
# Required: every broker account - node, browser, logger - is created through it, and since S8 there
# is no shared organization password for anything to fall back to.
if [ -z "$DYNSEC_SO" ]; then
  die "no mosquitto dynamic security plugin on this router (mosquitto_dynamic_security.so). Every broker account is created through it, so without it nothing could connect."
elif ! command -v mosquitto_ctrl >/dev/null 2>&1; then
  die "the dynamic security plugin is there (${DYNSEC_SO}) but there is no mosquitto_ctrl to initialise it - install mosquitto-client-ssl"
elif [ -f "$DYNSEC_JSON" ]; then
  if grep -q '^dynsec_admin_password:' "$SECRETS" 2>/dev/null; then skip "dynamic security already initialised"
  else
    die "${DYNSEC_JSON} exists but ${SECRETS} has no dynsec_admin_password - a previous run stopped between the two. Remove ${DYNSEC_JSON} and run this again."
  fi
else
  DYNSEC_PW=$(randpw)
  if printf '%s\n%s\n' "$DYNSEC_PW" "$DYNSEC_PW" | mosquitto_ctrl dynsec init "$DYNSEC_JSON" frugal-admin >/dev/null 2>&1 && [ -s "$DYNSEC_JSON" ]; then
    chown "$MQ_USER:$MQ_GROUP" "$DYNSEC_JSON"; chmod 600 "$DYNSEC_JSON"
    {
      echo ""
      echo "# The broker account the server uses to create and remove other accounts, over"
      echo "# \$CONTROL/dynamic-security/v1. Created by install-openwrt.sh."
      echo "dynsec_admin_user: \"frugal-admin\""
      echo "dynsec_admin_password: \"${DYNSEC_PW}\""
    } >> "$SECRETS"
    chmod 600 "$SECRETS"; [ "$RUN_USER" = root ] || chown "$RUN_USER" "$SECRETS"
    ok "dynamic security initialised; admin credential saved to config.d/secrets.yaml"
  else
    rm -f "$DYNSEC_JSON"
    die "mosquitto_ctrl dynsec init failed, and the broker cannot work without dynamic security"
  fi
fi

# The shipped configuration, with the plugin path and the state directory filled in
TMP_CONF=$(mktemp)
sed -e "s|^plugin PLUGIN_PATH_SET_BY_INSTALLER|plugin ${DYNSEC_SO}|" \
    -e "s|/var/lib/mosquitto/|${MQ_STATE}/|g" "$SRC_CONF" > "$TMP_CONF"
if cmp -s "$TMP_CONF" /etc/mosquitto/conf.d/frugal-iot.conf 2>/dev/null; then
  skip "/etc/mosquitto/conf.d/frugal-iot.conf already current"
else
  put 644 root root "$TMP_CONF" /etc/mosquitto/conf.d/frugal-iot.conf
  ok "configuration installed at /etc/mosquitto/conf.d/frugal-iot.conf"
fi
rm -f "$TMP_CONF"

PWFILE=$(grep -hE '^[[:space:]]*password_file[[:space:]]' /etc/mosquitto/conf.d/frugal-iot.conf | tail -1 | awk '{print $2}' || true)
[ -n "$PWFILE" ] || die "no password_file line in /etc/mosquitto/conf.d/frugal-iot.conf"
if [ -f "$PWFILE" ]; then skip "password file ${PWFILE} exists"
else put 600 "$MQ_USER" "$MQ_GROUP" /dev/null "$PWFILE"; ok "empty password file created at ${PWFILE}"; fi

# Everything the broker opens after dropping privileges must be its own. mosquitto_passwd run as
# root rewrites the password file as root, and the broker then cannot read it - so this is repeated
# after each step below that touches it.
fix_broker_files() {
  [ -e "$PWFILE" ] && { chown "$MQ_USER:$MQ_GROUP" "$PWFILE"; chmod 600 "$PWFILE"; }
  [ -e "$DYNSEC_JSON" ] && { chown "$MQ_USER:$MQ_GROUP" "$DYNSEC_JSON"; chmod 600 "$DYNSEC_JSON"; }
  [ -e /etc/mosquitto/aclfile ] && { chown "$MQ_USER:$MQ_GROUP" /etc/mosquitto/aclfile; chmod 600 /etc/mosquitto/aclfile; }
  return 0
}
broker_listening() { netstat -ln 2>/dev/null | grep -q "[:.]$1 "; }
restart_broker() {
  fix_broker_files
  /etc/init.d/mosquitto enable
  /etc/init.d/mosquitto restart
  sleep 3
  if ! pidof mosquitto >/dev/null 2>&1; then
    echo "Mosquitto did not start. What it logged:" >&2
    logread -e mosquitto 2>/dev/null | tail -15 >&2 || true
    die "the broker is not running (see above)"
  fi
  broker_listening 1883 || die "the broker is running but not listening on 1883"
  broker_listening 9012 || die "the broker is running but not listening on 9012 - its websockets listener. This mosquitto build probably has no websockets support, and the browser dashboard cannot work without it."
}
restart_broker
ok "broker running, listening on 1883 and 9012"

# Before S8 every organization had one broker account, named after it, shared by its nodes, browsers
# and logger - and the first OpenWrt installs created one. Nothing uses it now, but it can still read
# and publish anything in that organization. Not removed here: a node flashed before enrolment
# existed still logs in with it, and would go silent.
for OYAML in "${INSTALL_DIR}"/config.d/organizations/*.yaml; do
  [ -f "$OYAML" ] || continue
  O=$(basename "$OYAML" .yaml)
  if grep -q "^${O}:" "$PWFILE" 2>/dev/null; then
    warn "the broker still has '${O}', the organization's old shared account. Once no node depends on it (any"
    warn "node flashed before enrolment existed does, and needs reflashing first), remove it with:"
    info "    mosquitto_passwd -D ${PWFILE} ${O} && chown ${MQ_USER}:${MQ_GROUP} ${PWFILE} && chmod 600 ${PWFILE}"
    info "    /etc/init.d/mosquitto restart"
    info "and delete the mqtt_password: line from ${OYAML}"
  fi
done

# ---------------------------------------------------------------- accounts

step "Creating the administrator login"
if in_dir "sqlite3 frugal-iot.db \"SELECT 1 FROM users WHERE username='superuser' AND hashed_password IS NOT NULL;\"" | grep -q 1; then
  skip "superuser already has a password"
  SUPER_PW="(unchanged - set by an earlier run)"   # not the one generated above, which was never used
else
  in_dir "npx --no frugal-iot-setpassword superuser '${SUPER_PW}'" >/dev/null
  ok "superuser password set"
fi

step "Creating the organization"
ORG_CREATED=0
if [ "$UPGRADE" = 1 ]; then
  skip "upgrading - organizations are left as they are"
  LOGIN_PW="(unchanged - set by an earlier run)"
elif [ -f "${INSTALL_DIR}/config.d/organizations/${ORG_ID}.yaml" ]; then
  skip "organization ${ORG_ID} already exists"
  LOGIN_PW="(unchanged - set by an earlier run)"
elif [ -n "$BRIDGE_HOST" ]; then
  # The two-argument form: the organization, and no login - its people come from production
  in_dir "npx --no frugal-iot-addorganization '${ORG_ID}' '${ORG_NAME}'"
  ok "organization ${ORG_ID} created, with no login of its own"
  ORG_CREATED=1
else
  # Writes the organization's yaml, creates a login account of the same name with that password,
  # grants it admin, makes its OTA directory, and builds its roles and groups on the broker
  in_dir "npx --no frugal-iot-addorganization '${ORG_ID}' '${ORG_NAME}' '${ORG_EMAIL}' '${ORG_PHONE}' '${LOGIN_PW}'"
  ok "organization ${ORG_ID} created"
  ORG_CREATED=1
fi

step "Creating the broker's roles and groups"
# addorganization does this for a new organization (and says if it failed); it is run here for a
# re-run, where the organization already existed. Idempotent, and how a release that adds a rule
# delivers it.
if [ "$ORG_CREATED" = 1 ]; then
  info "done when the organization was created, in the step above"
else
  in_dir "npx --no frugal-iot-rebuild-dynsec"
  ok "roles and groups built from the database"
fi

step "Testing the broker end to end"
# The organization's logger account (which reads it) should receive what its admin account (which may
# publish anywhere in it) sends. Both are derived from user_secret, and the rebuild just created them.
TEST_TOPIC="${ORG_ID}/installtest/hello"
CRED=$(in_dir "node node_modules/frugal-iot-server/scripts/broker-credential.js logger '${ORG_ID}'") || die "could not work out the logger's broker credential"
L_USER=$(echo "$CRED" | sed -n 1p); L_PW=$(echo "$CRED" | sed -n 2p)
CRED=$(in_dir "node node_modules/frugal-iot-server/scripts/broker-credential.js orgadmin '${ORG_ID}'") || die "could not work out the admin broker credential"
A_USER=$(echo "$CRED" | sed -n 1p); A_PW=$(echo "$CRED" | sed -n 2p)
SUB_OUT=$(mktemp)
mosquitto_sub -h localhost -u "$L_USER" -P "$L_PW" -t "$TEST_TOPIC" -C 1 -W 10 > "$SUB_OUT" 2>&1 &
SUB_PID=$!
sleep 2
mosquitto_pub -h localhost -u "$A_USER" -P "$A_PW" -t "$TEST_TOPIC" -m '42' || true
wait "$SUB_PID" 2>/dev/null || true
if grep -qx '42' "$SUB_OUT"; then
  ok "published and received on ${TEST_TOPIC}"
else
  echo "The broker did not deliver a test message. It said:" >&2
  cat "$SUB_OUT" >&2
  rm -f "$SUB_OUT"
  die "broker test failed"
fi
rm -f "$SUB_OUT"

# ---------------------------------------------------------------- the bridge

if [ -n "$BRIDGE_HOST" ]; then
  step "Bridging to ${BRIDGE_HOST}"
  if [ -e /etc/mosquitto/conf.d/frugal-iot-bridge.conf ]; then
    skip "/etc/mosquitto/conf.d/frugal-iot-bridge.conf exists. To change it, run frugal-iot-addbridge-pi with --replace"
  else
    # As root, whoever the server runs as: it writes the broker's configuration and restarts it.
    # Before the server starts, which is when it first pulls production's logins.
    sh -c "cd '${INSTALL_DIR}' && FRUGAL_IOT_INSTALLER=1 zsh node_modules/frugal-iot-server/scripts/addbridge-pi.zsh \
      --org '${ORG_ID}' --host '${BRIDGE_HOST}' --account '${BRIDGE_ACCOUNT}' \
      --password '${BRIDGE_PW}' --replica-token '${REPLICA_TOKEN}'" \
      || die "could not set up the bridge. The reason is above."
    [ -f "${INSTALL_DIR}/config.d/replica.yaml" ] || die "the bridge is set up, but config.d/replica.yaml was not written - see above"
    [ "$RUN_USER" = root ] || chown "$RUN_USER" "${INSTALL_DIR}/config.d/replica.yaml" "${INSTALL_DIR}/config.d/secrets.yaml"
    ok "bridged; ${ORG_ID}'s logins will come from ${BRIDGE_HOST}"
  fi
fi

# ---------------------------------------------------------------- the service

step "Running the server as a service"
# procd, not systemd. It has no "working directory" setting, so the command changes directory itself,
# and "respawn 3600 10 0" restarts the server for ever, ten seconds after each exit. Output goes to
# the system log: read it with "logread -e frugaliot".
USER_LINE=""
[ "$RUN_USER" = root ] || USER_LINE="  procd_set_param user ${RUN_USER}"
TMP_INIT=$(mktemp)
cat > "$TMP_INIT" <<INIT
#!/bin/sh /etc/rc.common
# Written by install-openwrt.sh. The Frugal IoT server.
START=95
STOP=10
USE_PROCD=1

start_service() {
  procd_open_instance
  procd_set_param command /bin/sh -c "cd '${INSTALL_DIR}' && exec '${INSTALL_DIR}/node_modules/.bin/frugal-iot-server'"
${USER_LINE}
  procd_set_param env HOME='${INSTALL_DIR}'
  procd_set_param respawn 3600 10 0
  procd_set_param stdout 1
  procd_set_param stderr 1
  procd_close_instance
}
INIT
if cmp -s "$TMP_INIT" /etc/init.d/frugaliot 2>/dev/null; then
  skip "/etc/init.d/frugaliot already current"
else
  put 755 root root "$TMP_INIT" /etc/init.d/frugaliot
  ok "/etc/init.d/frugaliot installed, running as ${RUN_USER} from ${INSTALL_DIR}"
fi
rm -f "$TMP_INIT"
/etc/init.d/frugaliot enable
# stop then start, not restart: on a first install procd has nothing to delete and prints "Command failed:
# ubus call service delete ... (Not found)", which is harmless but looks like a failure
/etc/init.d/frugaliot stop >/dev/null 2>&1 || true
/etc/init.d/frugaliot start

step "Checking the server answers"
PORT=$(sed -n 's/^port:[[:space:]]*//p' "${INSTALL_DIR}/config.d/server.yaml" 2>/dev/null | head -1 || true)
PORT=${PORT:-8080}
CODE=""; i=0
while [ "$i" -lt 20 ]; do
  CODE=$(curl -s -o /dev/null -w '%{http_code}' -m 5 "http://localhost:${PORT}/" || true)
  [ "$CODE" = 200 ] && break
  # "/" is the static front page; the login page is the thing that proves the dashboard is served
  CODE2=$(curl -s -o /dev/null -w '%{http_code}' -m 5 "http://localhost:${PORT}/dashboard/login.html" || true)
  [ "$CODE2" = 200 ] && { CODE=200; break; }
  sleep 2; i=$((i+1))
done
if [ "$CODE" = 200 ]; then
  ok "http://localhost:${PORT}/ answered 200"
else
  echo "The server is not answering on port ${PORT} (last response: ${CODE:-none}). What it logged:" >&2
  logread -e frugaliot 2>/dev/null | tail -30 >&2 || true
  if [ "$CODE" = 404 ]; then
    echo "A 404 means the server is up but cannot find its web pages. Look at publicdir and htmldir in" >&2
    echo "${INSTALL_DIR}/config.d/server.yaml: after a normal install they point into ./node_modules." >&2
    echo "If publicdir is still './public', an earlier frugal-iot-init stopped part-way and its re-run" >&2
    echo "left server.yaml alone. Set publicdir, privatedir, htmldir as in the packaged server.yaml." >&2
  fi
  die "server not answering"
fi
ls /etc/rc.d/ 2>/dev/null | grep -q 'frugaliot$' && ok "will start again at boot"

REPLICATED=""
if [ -n "$BRIDGE_HOST" ]; then
  # The server pulls as it starts. Wait for it, so the summary can say whether it worked.
  i=0
  while [ "$i" -lt 15 ]; do
    REPLICATED=$(sqlite3 "${INSTALL_DIR}/frugal-iot.db" "SELECT count(*) FROM users WHERE id >= 1000" 2>/dev/null || true)
    [ "${REPLICATED:-0}" -gt 0 ] 2>/dev/null && break
    sleep 2; i=$((i+1))
  done
  if [ "${REPLICATED:-0}" -gt 0 ] 2>/dev/null; then
    ok "${REPLICATED} login(s) for ${ORG_ID} pulled from ${BRIDGE_HOST}"
  else
    warn "no logins pulled from ${BRIDGE_HOST} yet. It retries every 15 minutes; what went wrong is in: logread -e frugaliot | grep -i replica"
  fi
fi

# ---------------------------------------------------------------- what is left to do

ENROL_SECRET=$(grep -A1 "^enrolment_${ORG_ID}:" "$SECRETS" 2>/dev/null | tail -1 | sed -e 's/^[[:space:]]*-[[:space:]]*//' -e 's/^"//' -e 's/"$//' || true)

if [ "$UPGRADE" = 1 ]; then
  cat <<SUMMARY

=======================================================================
 Frugal IoT is upgraded and running: $(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "${PKG_DIR}/package.json" | head -1)
=======================================================================

 Dashboard      http://${BROKER_HOST}:${PORT}/
 Installed in   ${INSTALL_DIR}, running as ${RUN_USER}
 Log of this run ${LOG}

 Logins, organizations, readings and your own settings are as they were. Any WARNING above, and
 anything frugal-iot-init said it kept or found missing, is what is left to look at.

SUMMARY
  exit 0
fi

shown() {
  eval "shown_v=\${$1}"
  case "$shown_v" in "("*) echo "$shown_v"; return ;; esac   # not set by this run
  case " $GENERATED " in *" $1 "*) echo "$shown_v" ;; *) echo "(the one you gave)" ;; esac
}

if [ -n "$BRIDGE_HOST" ]; then
  ORG_LOGINS="${ORG_ID}'s logins are production's: ${REPLICATED:-0} so far, re-read every 15 minutes"
  PROJECT_NOTE="with the same name as on production, for each project with nodes at this site"
  BRIDGE_NOTE=" Bridged to ${BRIDGE_HOST}. Whether the link is up: the diagnostic, above."
else
  BRIDGE_NOTE=" To relay this router's readings to a production server as well (a bridge), see
 docs/OPENWRT.md, \"Bridging to a production server\"."
  ORG_LOGINS="${ORG_ID} / $(shown LOGIN_PW)"
  PROJECT_NOTE="before flashing any node"
fi

cat <<SUMMARY

=======================================================================
 Frugal IoT is installed and running.
=======================================================================

 Dashboard      http://${BROKER_HOST}:${PORT}/

 Logins         superuser / $(shown SUPER_PW)
                ${ORG_LOGINS}
 (Change either with: cd ${INSTALL_DIR} && npx --no frugal-iot-setpassword <login> "<password>")

 Broker         ws://${BROKER_HOST}:9012        for browsers
                ${BROKER_HOST}:1883             for sensor nodes

 Installed in   ${INSTALL_DIR}, running as ${RUN_USER}
 Log of this run ${LOG}   (readable only by root; any generated password above is in it)

 Still to do:

 1. A project. Create one on the dashboard, ${PROJECT_NOTE}: a node says which
    project it is in, and enrolling into one this server does not know is refused.

 2. Your sensor nodes. In the PlatformIO project's platformio-secrets-local.ini:

        build_flags_local =
            '-D SYSTEM_FRUGAL_ORG="${ORG_ID}"'
            '-D SYSTEM_FRUGAL_PROJECT="<the project from 1>"'
            '-D SYSTEM_MQTT_HOST="${BROKER_HOST}"'
            '-D SYSTEM_MQTT_ENROL_URL="http://${BROKER_HOST}:${PORT}/enrol"'
            '-D SYSTEM_MQTT_ENROL_SECRET="${ENROL_SECRET:-see the dashboard, gear icon -> Nodes}"'

    http and not https, because this router has no certificate yet, so no over-the-air updates.

 3. The firewall. By default OpenWrt accepts connections from the LAN and refuses them from the
    WAN, which is what you want: do NOT forward or open ports 1883, 9012 or ${PORT} to the internet.

 Useful:
     logread -e frugaliot        the server's log
     logread -e mosquitto        the broker's log
     service frugaliot restart
     cd ${INSTALL_DIR} && npx --no frugal-iot-diagnostic     what to run, and send, if something is wrong

${BRIDGE_NOTE}

SUMMARY
