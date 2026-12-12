// lib/ota-status.js: what /ota_update does with a request, and what it records for the Nodes card
import { describe, it, expect, beforeEach } from 'vitest';
import { Database } from 'sqlite3';
import { readFileSync } from 'fs';
import { OTA, otaDecision, nextOtaRow, recordOta, readOta, forgetOta } from '../../lib/ota-status.js';

const SCHEMA = readFileSync('./frugal-iot-createdb.sql', 'utf8');
const OLD = 'a'.repeat(32);
const NEW = 'b'.repeat(32);

describe('otaDecision', () => {
  it('sends nothing to a node already running the file', () => {
    expect(otaDecision({ fileMd5: NEW, fileSize: 100, nodeMd5: NEW, freeSpace: 50 })).toBe(OTA.CURRENT);
  });
  it('sends a file that fits', () => {
    expect(otaDecision({ fileMd5: NEW, fileSize: 1310720, nodeMd5: OLD, freeSpace: 1310720 })).toBe(OTA.SENT);
  });
  it('does not send a file bigger than the node says its slot is - SHT roof', () => {
    expect(otaDecision({ fileMd5: NEW, fileSize: 1351760, nodeMd5: OLD, freeSpace: 1310720 })).toBe(OTA.TOO_BIG);
  });
  it('sends when the node did not say how much room it has', () => {
    expect(otaDecision({ fileMd5: NEW, fileSize: 1351760, nodeMd5: OLD, freeSpace: NaN })).toBe(OTA.SENT);
  });
});

describe('nextOtaRow', () => {
  const req = (over) => ({ org: 'dev', project: 'lotus', nodeid: 'esp32-ac3d7a', result: OTA.SENT,
    nodeMd5: OLD, fileSize: 1000, freeSpace: 2000, now: 10, ...over });

  it('records the first request', () => {
    expect(nextOtaRow(undefined, req())).toMatchObject({ result: OTA.SENT, md5: OLD, changed_at: 10, updated_at: null });
  });
  it('writes nothing when nothing has changed - an hourly check costs no write', () => {
    const prev = nextOtaRow(undefined, req());
    expect(nextOtaRow(prev, req({ now: 20 }))).toBeNull();
  });
  it('notes when the node is first seen running new firmware', () => {
    const prev = nextOtaRow(undefined, req());
    expect(nextOtaRow(prev, req({ nodeMd5: NEW, result: OTA.CURRENT, now: 30 })))
      .toMatchObject({ result: OTA.CURRENT, updated_at: 30 });
  });
  it('keeps when it last updated across later changes', () => {
    const updated = { ...nextOtaRow(undefined, req()), md5: NEW, result: OTA.CURRENT, updated_at: 30 };
    expect(nextOtaRow(updated, req({ nodeMd5: NEW, result: OTA.TOO_BIG, now: 40 })))
      .toMatchObject({ result: OTA.TOO_BIG, updated_at: 30 });
  });
});

describe('recordOta / readOta / forgetOta', () => {
  let db;
  beforeEach(() => new Promise((done) => {
    db = new Database(':memory:');
    db.exec(SCHEMA, done);
  }));
  const record = (r) => new Promise((done) => recordOta(db, r, done));
  const read = () => new Promise((done) => readOta(db, 'dev', (e, rows) => done(rows)));

  it('stores, updates in place, and forgets', async () => {
    await record({ org: 'dev', project: 'lotus', nodeid: 'esp32-ac3d7a', result: OTA.TOO_BIG,
      nodeMd5: OLD, fileSize: 1351760, freeSpace: 1310720, now: 1 });
    await record({ org: 'dev', project: 'lotus', nodeid: 'esp32-ac3d7a', result: OTA.CURRENT,
      nodeMd5: NEW, fileSize: 1351760, freeSpace: 1966080, now: 2 });
    const rows = await read();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ result: OTA.CURRENT, free_space: 1966080, updated_at: 2 });
    const changes = await new Promise((done) => forgetOta(db, 'dev', 'esp32-ac3d7a', (e, n) => done(n)));
    expect(changes).toBe(1);
    expect(await read()).toHaveLength(0);
  });
  it('makes no row for a node id that is not one', async () => {
    await record({ org: 'dev', project: 'lotus', nodeid: '../etc', result: OTA.SENT,
      nodeMd5: OLD, fileSize: 1, freeSpace: 2, now: 1 });
    expect(await read()).toHaveLength(0);
  });
});
