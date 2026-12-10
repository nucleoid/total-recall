# File-watcher transaction identity

The watcher owns imported sources with the **text** `memories.client_id =
'file-sync'`. This is not a registered API-key ID. Transaction-local
`app.current_key_id` must instead contain a real registered key UUID: metadata
and connector RLS policies use UUID-key relationships. Do not change source
ownership, cast arbitrary names to UUIDs, or grant the watcher admin authority.

## Configuration and provisioning

Set `FILE_SYNC_KEY_ID` on the watcher process only, to the UUID returned by the
supported `npm run create-key` provisioning command. It is an identifier, **not
the raw API token**. The watcher uses its existing restricted DB connection;
it does not need the API token in its environment. Keep any generated token in
the normal private credential store, never in git.

The dedicated key must be enabled, unrevoked and unexpired, with:

- namespaces: `personal`, `projects`, `shared` (the current watcher path union);
- permissions: exactly `read`, `write`, `delete`;
- maximum access level: `normal`;
- no `admin` or specialized worker permission.

Deletion is required because file unlink and stale-chunk reconciliation are
existing watcher behavior. Each transaction retains only its target namespace,
sets `isAdmin: false`, and checks the key row before any mutation. `FOR SHARE`
holds that authority against concurrent revocation/configuration changes until
commit. Missing/malformed configuration fails startup; invalid/revoked authority
fails the transaction closed. The existing application DB role needs SELECT and
UPDATE privileges on `api_keys` for PostgreSQL's SELECT FOR SHARE; neither the
patch nor deployment should change DB grants or policies.

Only normal-access file sources are reconciled. Existing higher-access rows,
tombstones and consolidated/superseded sources are not overwritten. The source
owner and agent attribution, embedding guards, resource limits and file queue
semantics are unchanged.

## Bounded deployment and rollback

Compile with `npm run build:server`. On the verified matching release, overlay
only `dist/watcher.js`, `dist/watcher/sync.js` and new
`dist/watcher/identity.js` (matching source maps are optional). No database
migration or shared module replacement is required. Back up the old files and
effective private runtime manifest first. Persist `FILE_SYNC_KEY_ID` in the
canonical watcher environment, retain all other service/runtime settings, and
recreate only the watcher using the maintenance owner's normal deployment path.

Verify startup and a bounded existing-file reconciliation, source owner
`file-sync`, correct agent attribution and normal access; verify no UUID errors,
scope/authority errors or resource-guard changes. Do not run a synthetic DELETE
against production data. Roll back by restoring the previous files and watcher
environment/manifest and recreating only that watcher. The old code will again
have the known UUID failure; rollback restores behavior, not functionality.

## Regression checks

`npm run test:watcher` covers the queue/parser/reconciliation behavior. To run
the real PostgreSQL UUID/RLS and authority regression tests too, supply
`WATCHER_TEST_DATABASE_URL` pointing at a **local test connection**. The tests
create only connection-local temporary tables and need a non-superuser role so
FORCE RLS is exercised. They never create roles or touch application tables.
