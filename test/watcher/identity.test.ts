import assert from 'node:assert/strict';
import test from 'node:test';
import { fileSyncKeyId } from '../../src/watcher/identity.js';

test('watcher authority rejects a legacy label, missing config, and malformed UUIDs', () => {
  const previous = process.env.FILE_SYNC_KEY_ID;
  delete process.env.FILE_SYNC_KEY_ID;
  try {
    for (const value of [undefined, '', 'file-sync', ' 550e8400-e29b-41d4-a716-446655440000', '550e8400-e29b-41d4-a716-446655440000\n']) {
      assert.throws(() => fileSyncKeyId(value), /registered dedicated file-sync key/);
    }
    const id = '550e8400-e29b-41d4-a716-446655440000';
    assert.equal(fileSyncKeyId(id), id);
    assert.equal(fileSyncKeyId(id.toUpperCase()), id);
  } finally {
    if (previous === undefined) delete process.env.FILE_SYNC_KEY_ID;
    else process.env.FILE_SYNC_KEY_ID = previous;
  }
});
