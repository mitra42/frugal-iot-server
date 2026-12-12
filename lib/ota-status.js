/*
 * What each node's firmware updates did, for the dashboard's Nodes card.
 *
 * A node asks GET /ota_update about once an hour, sending the MD5 of what it runs and (ESP32 and
 * ESP8266 alike) how big an image its OTA slot can take, as x-<chip>-free-space. Until this was kept,
 * all an administrator had was a log line per request, and one failure in particular could not be
 * seen at all: an image bigger than the node's slot is refused by the node before it downloads
 * anything, and only its serial says why. So the server sent the file every hour, the node refused
 * it every hour, and the log read "different MD5" for ever (SHT roof, 2026-12-12: an S2 Mini
 * flashed in June with the 1,310,720-byte default slots, offered a 1,351,760-byte release).
 *
 * Results, as stored and as the client shows them:
 *   current   the node runs the file it would be offered
 *   sent      it was sent the file - an update it has not yet reported running
 *   too_big   the file does not fit the node's slot, so it was not sent (304); only a USB flash with
 *             a larger partition table can fix that
 *
 * updated_at is when the node was first seen running different firmware from the last recorded -
 * i.e. when an update took. That is what to look at after pushing a release.
 *
 * Written only when something here changes, not on every request: the nodes table has no last_seen
 * for the same reason (frugal-iot-createdb.sql), the SD-card wear of a write per request. A node
 * checking hourly with nothing new writes nothing.
 *
 * Keyed by (org, nodeid), as node_attempts is: the node states its own project. Like node_attempts,
 * the rows are UNTRUSTED - the route has no login, so anyone can make one appear by asking - and a
 * row is only made when there is a firmware file for the request, i.e. for an org and key that exist.
 */

export const OTA = { CURRENT: 'current', SENT: 'sent', TOO_BIG: 'too_big' };

// What to do with one request. freeSpace is NaN when the node did not say, and then the file is sent.
export function otaDecision({ fileMd5, fileSize, nodeMd5, freeSpace }) {
  let result = OTA.SENT;
  if (fileMd5 === nodeMd5) {
    result = OTA.CURRENT;
  } else if ((freeSpace > 0) && (fileSize > freeSpace)) {
    result = OTA.TOO_BIG;
  }
  return result;
}

// The row to store after a request, or null when nothing worth writing has changed.
export function nextOtaRow(prev, { org, project, nodeid, result, nodeMd5, fileSize, freeSpace, now }) {
  const md5 = nodeMd5 || '';
  const free = (freeSpace > 0) ? freeSpace : null;
  const updatedAt = (prev && prev.md5 && md5 && (prev.md5 !== md5)) ? now : (prev ? prev.updated_at : null);
  const changed = !prev || (prev.md5 !== md5) || (prev.result !== result)
    || (prev.offered_size !== fileSize) || (prev.free_space !== free);
  return changed
    ? { org, project, nodeid, md5, result, offered_size: fileSize, free_space: free, changed_at: now, updated_at: updatedAt }
    : null;
}

// As enrol.js's: a request's node id is untrusted, and this one makes a row
const NODEID = /^[A-Za-z0-9_-]{1,64}$/;

export function recordOta(db, req, cb = () => {}) {
  if (!NODEID.test(req.nodeid || '')) return cb(null);
  db.get('SELECT md5, result, offered_size, free_space, updated_at FROM node_ota WHERE org = ? AND nodeid = ?',
    [req.org, req.nodeid], (err, prev) => {
      const row = err ? null : nextOtaRow(prev, req);
      if (!row) return cb(err || null);
      db.run(`INSERT INTO node_ota (org, project, nodeid, md5, result, offered_size, free_space, changed_at, updated_at)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(org, nodeid) DO UPDATE SET project = excluded.project, md5 = excluded.md5,
                result = excluded.result, offered_size = excluded.offered_size, free_space = excluded.free_space,
                changed_at = excluded.changed_at, updated_at = excluded.updated_at`,
        [row.org, row.project, row.nodeid, row.md5, row.result, row.offered_size, row.free_space,
          row.changed_at, row.updated_at], cb);
    });
}

export function readOta(db, org, cb) {
  db.all('SELECT project, nodeid, result, offered_size, free_space, changed_at, updated_at FROM node_ota WHERE org = ?',
    [org], cb);
}

export function forgetOta(db, org, nodeid, cb = () => {}) {
  db.run('DELETE FROM node_ota WHERE org = ? AND nodeid = ?', [org, nodeid],
    function (err) { cb(err, this && this.changes); });
}
