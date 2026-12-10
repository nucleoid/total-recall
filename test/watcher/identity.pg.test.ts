import assert from 'node:assert/strict';
import test from 'node:test';
import pg from 'pg';
import { setPoolForTesting, withScopedClient } from '../../src/db.js';
import { withFileSyncClient } from '../../src/watcher/identity.js';
import { commitPreparedFile, deleteObservedFile, type FileSyncInput } from '../../src/watcher/sync.js';

// Uses only connection-local TEMP fixtures, never application tables or roles.
const dsn = process.env.WATCHER_TEST_DATABASE_URL;
const keyId = '550e8400-e29b-41d4-a716-446655440000';
const agentId = 'de553fde-94ed-4415-952f-70d1700dfe54';
const previousKey = process.env.FILE_SYNC_KEY_ID;
const pool = dsn ? new pg.Pool({ connectionString: dsn, max: 1 }) : null;
const scoped = <T>(fn: (client: pg.PoolClient) => Promise<T>) => withScopedClient(
  { namespaces: ['projects'], keyId, isAdmin: false }, fn,
);

test.before(async () => {
  if (!pool) return;
  setPoolForTesting(pool);
  await pool.query(`
    CREATE TEMP TABLE api_keys (
      id uuid PRIMARY KEY, enabled boolean, revoked_at timestamptz,
      expires_at timestamptz, namespaces text[], permissions text[], max_access_level text
    );
    CREATE TEMP TABLE memories (
      id uuid PRIMARY KEY, content text, embedding text, source text,
      namespace text, tags text[], metadata jsonb, client_id text, source_key text,
      agent_id uuid, embedding_provider text, embedding_model text,
      embedding_dimensions integer, memory_kind text, valid_from timestamptz,
      access_level text DEFAULT 'normal', deleted_at timestamptz,
      superseded_at timestamptz, consolidated_into_id uuid, updated_at timestamptz,
      UNIQUE (client_id, source_key)
    );
    CREATE TEMP TABLE sync_state (file_path text PRIMARY KEY, content_hash text, last_synced timestamptz);
    ALTER TABLE memories ENABLE ROW LEVEL SECURITY;
    ALTER TABLE memories FORCE ROW LEVEL SECURITY;
    CREATE POLICY watcher_uuid_scope ON memories FOR ALL
    USING (
      namespace = ANY(ARRAY(SELECT jsonb_array_elements_text(current_setting('app.allowed_namespaces')::jsonb)))
      AND current_setting('app.current_key_id')::uuid IS NOT NULL
    ) WITH CHECK (
      namespace = ANY(ARRAY(SELECT jsonb_array_elements_text(current_setting('app.allowed_namespaces')::jsonb)))
      AND current_setting('app.current_key_id')::uuid IS NOT NULL
    );
  `);
});

test.beforeEach(async () => {
  if (!pool) return;
  process.env.FILE_SYNC_KEY_ID = keyId;
  await pool.query('TRUNCATE api_keys, memories, sync_state');
  await pool.query(`INSERT INTO api_keys VALUES ($1, true, NULL, NULL,
    ARRAY['personal','projects','shared'], ARRAY['read','write','delete'], 'normal')`, [keyId]);
});

test.after(async () => {
  setPoolForTesting(null);
  await pool?.end();
  if (previousKey === undefined) delete process.env.FILE_SYNC_KEY_ID;
  else process.env.FILE_SYNC_KEY_ID = previousKey;
});

const input = (): FileSyncInput => ({
  relPath: 'memory/uuid-fixture.md', hash: 'fixture-hash', namespace: 'projects',
  source: 'watcher-fixture', agentId,
  chunks: [{ content: 'normal source', vectorStr: '[0.1]', sourceKey: 'file-sync:uuid-fixture:(root)',
    tags: [], metadata: { file: 'memory/uuid-fixture.md' } }],
});

test('real PostgreSQL reproduces the legacy textual key UUID failure', { skip: !dsn }, async () => {
  await assert.rejects(() => withScopedClient(
    { namespaces: ['projects'], keyId: 'file-sync', isAdmin: false },
    (client) => client.query(`INSERT INTO memories (id, namespace) VALUES (gen_random_uuid(), 'projects')`),
  ), /invalid input syntax for type uuid: "file-sync"/);
});

test('registered key completes reconciliation without changing source owner or admin authority', { skip: !dsn }, async () => {
  await commitPreparedFile(input());
  const state = await scoped(async client => {
    const row = (await client.query('SELECT client_id,agent_id,content FROM memories')).rows[0];
    const authority = (await client.query(`SELECT current_setting('app.current_key_id') key_id,
      current_setting('app.current_key_is_admin') is_admin,
      current_setting('app.allowed_namespaces') namespaces`)).rows[0];
    return { row, authority };
  });
  assert.deepEqual(state.row, { client_id: 'file-sync', agent_id: agentId, content: 'normal source' });
  assert.deepEqual(state.authority, { key_id: keyId, is_admin: 'false', namespaces: '["projects"]' });
  await deleteObservedFile({ relPath: input().relPath, namespace: 'projects' });
  assert.equal(await scoped(async c => (await c.query('SELECT count(*)::int n FROM memories')).rows[0].n), 0);
});

test('disabled, revoked, expired, wrong-namespace, excessive-permission and excessive-access keys fail before mutation', { skip: !dsn }, async () => {
  const changes = [
    "enabled = false", "revoked_at = statement_timestamp()",
    "expires_at = statement_timestamp() - interval '1 second'",
    "namespaces = ARRAY['personal']", "permissions = ARRAY['read','write','delete','admin']",
    "permissions = ARRAY['read','write']", "max_access_level = 'secret'",
  ];
  for (const change of changes) {
    await pool!.query(`UPDATE api_keys SET enabled=true, revoked_at=NULL, expires_at=NULL,
      namespaces=ARRAY['personal','projects','shared'], permissions=ARRAY['read','write','delete'],
      max_access_level='normal'`);
    await pool!.query(`UPDATE api_keys SET ${change}`);
    let called = false;
    await assert.rejects(() => withFileSyncClient('projects', async () => { called = true; }), /does not authorize/);
    assert.equal(called, false, change);
  }
});

test('normal-access file reconciliation preserves existing higher-sensitivity source rows', { skip: !dsn }, async () => {
  const fixture = input();
  await scoped(c => c.query(`INSERT INTO memories
    (id,namespace,client_id,source_key,content,metadata,access_level)
    VALUES (gen_random_uuid(),'projects','file-sync',$1,'protected source',$2,'secret')`,
    [fixture.chunks[0].sourceKey, JSON.stringify({ file: fixture.relPath })]));
  await commitPreparedFile(fixture);
  await deleteObservedFile({ relPath: fixture.relPath, namespace: 'projects' });
  const rows = await scoped(c => c.query('SELECT content,access_level FROM memories'));
  assert.deepEqual(rows.rows, [{ content: 'protected source', access_level: 'secret' }]);
});
