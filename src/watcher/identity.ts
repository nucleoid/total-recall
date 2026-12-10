import { withScopedClient, type ScopedClient } from '../db.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The legacy source owner is text; transaction authority must be a real key UUID. */
export function fileSyncKeyId(value = process.env.FILE_SYNC_KEY_ID): string {
  if (value === undefined || value.length !== 36 || !UUID.test(value)) {
    throw new Error('FILE_SYNC_KEY_ID must be the UUID of a registered dedicated file-sync key');
  }
  return value.toLowerCase();
}

// Check under the same transaction and hold the authority row against concurrent
// revocation until reconciliation commits. No admin or specialized-worker role is
// accepted. The watcher creates and reconciles only normal-access file sources.
const AUTHORITY_SQL = `
SELECT id FROM api_keys
WHERE id = $1::uuid AND enabled AND revoked_at IS NULL
  AND (expires_at IS NULL OR expires_at > statement_timestamp())
  AND $2 = ANY(namespaces) AND max_access_level = 'normal'
  AND permissions @> ARRAY['read', 'write', 'delete']::text[]
  AND permissions <@ ARRAY['read', 'write', 'delete']::text[]
FOR SHARE
`;

export async function withFileSyncClient<T>(
  namespace: string,
  fn: (client: ScopedClient) => Promise<T>,
): Promise<T> {
  const keyId = fileSyncKeyId();
  return withScopedClient({ namespaces: [namespace], keyId, isAdmin: false }, async (client) => {
    const authority = await client.query(AUTHORITY_SQL, [keyId, namespace]);
    if (authority.rowCount !== 1) {
      throw new Error('File-sync key is unavailable or does not authorize normal-access reconciliation in this namespace');
    }
    return fn(client);
  });
}
