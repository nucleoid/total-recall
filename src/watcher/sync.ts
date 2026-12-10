import crypto from 'node:crypto';
import type { ScopedClient } from '../db.js';
import { withFileSyncClient } from './identity.js';
import type { PathWork } from './queue.js';
import { ACTIVE_EMBEDDING_PROFILE, type EmbeddingResult } from '../embedding.js';
// ACTIVE_EMBEDDING_PROFILE is the runtime form of ACTIVE_EMBEDDING_DESCRIPTOR.

export const WATCHER_FINGERPRINT_VERSION = 'watcher:v2:';

export function fingerprintContent(content: string): string {
  return `${WATCHER_FINGERPRINT_VERSION}${crypto.createHash('sha256').update(content).digest('hex')}`;
}

export interface SyncChunk {
  content: string;
  sourceKey: string;
  tags: string[];
  metadata: Record<string, unknown>;
}

export interface PreparedSyncChunk extends SyncChunk {
  vectorStr: string;
  embeddingProvider?: string;
  embeddingModel?: string;
  embeddingDimensions?: number;
}

export interface FileSyncInput {
  relPath: string;
  hash: string;
  namespace: string;
  source: string;
  agentId: string | null;
  chunks: PreparedSyncChunk[];
}

const UPSERT_SQL = `
INSERT INTO memories (id, content, embedding, source, namespace, tags, metadata, client_id, source_key, agent_id, embedding_provider, embedding_model, embedding_dimensions, memory_kind, valid_from)
VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, 'file-sync', $7, $8, $9, $10, $11, 'synced', statement_timestamp())
ON CONFLICT (client_id, source_key) DO UPDATE SET
  content = EXCLUDED.content,
  embedding = EXCLUDED.embedding,
  embedding_provider = EXCLUDED.embedding_provider,
  embedding_model = EXCLUDED.embedding_model,
  embedding_dimensions = EXCLUDED.embedding_dimensions,
  source = EXCLUDED.source,
  namespace = EXCLUDED.namespace,
  tags = EXCLUDED.tags,
  metadata = EXCLUDED.metadata,
  agent_id = EXCLUDED.agent_id,
  memory_kind = EXCLUDED.memory_kind,
  updated_at = NOW()
WHERE memories.deleted_at IS NULL
  AND memories.superseded_at IS NULL
  AND memories.consolidated_into_id IS NULL
  AND COALESCE(memories.access_level, 'normal') = 'normal'
RETURNING id
`;

const DELETE_STALE_SQL = `
DELETE FROM memories
WHERE client_id = 'file-sync'
  AND deleted_at IS NULL
  AND consolidated_into_id IS NULL
  AND COALESCE(access_level, 'normal') = 'normal'
  AND metadata->>'file' = $1
  AND (source_key IS NULL OR NOT (source_key = ANY($2::text[])))
`;

const DELETE_FILE_SQL = `
DELETE FROM memories
WHERE client_id = 'file-sync'
  AND deleted_at IS NULL
  AND consolidated_into_id IS NULL
  AND COALESCE(access_level, 'normal') = 'normal'
  AND metadata->>'file' = $1
`;

const DELETE_STATE_SQL = `DELETE FROM sync_state WHERE file_path = $1`;

const UPDATE_HASH_SQL = `
INSERT INTO sync_state (file_path, content_hash, last_synced)
VALUES ($1, $2, NOW())
ON CONFLICT (file_path) DO UPDATE
SET content_hash = $2, last_synced = NOW()
`;

export async function prepareChunks(
  chunks: SyncChunk[],
  embedChunk: (content: string) => Promise<number[] | EmbeddingResult>
): Promise<PreparedSyncChunk[]> {
  const prepared: PreparedSyncChunk[] = [];
  for (const chunk of chunks) {
    const result = await embedChunk(chunk.content.slice(0, 8000));
    const embedding = Array.isArray(result)
      ? { vector: result, ...ACTIVE_EMBEDDING_PROFILE }
      : result;
    prepared.push({
      ...chunk,
      vectorStr: `[${embedding.vector.join(',')}]`,
      embeddingProvider: embedding.provider,
      embeddingModel: embedding.model,
      embeddingDimensions: embedding.dimensions,
    });
  }
  return prepared;
}

export interface CurrentCommit<T> {
  filePath: string;
  preparedFingerprint: string | null;
  readFingerprint: (filePath: string) => Promise<string | null>;
  work: PathWork;
  commit: () => Promise<T>;
}

/** Guard expensive preparation immediately before opening its mutation scope. */
export async function commitIfCurrent<T>(input: CurrentCommit<T>): Promise<T | undefined> {
  if (!input.work.isCurrent()) return undefined;
  const currentFingerprint = await input.readFingerprint(input.filePath);
  if (!input.work.isCurrent() || currentFingerprint !== input.preparedFingerprint) {
    input.work.retryIfCurrent();
    return undefined;
  }
  return input.commit();
}

export interface ObservedFileDelete {
  relPath: string;
  namespace: string;
}

export async function deleteObservedFile(input: ObservedFileDelete): Promise<void> {
  await withFileSyncClient(
    input.namespace,
    async (client) => {
      await client.query(DELETE_FILE_SQL, [input.relPath]);
      await client.query(DELETE_STATE_SQL, [input.relPath]);
    }
  );
}

export async function commitPreparedFile(input: FileSyncInput): Promise<void> {
  await withFileSyncClient(
    input.namespace,
    (client) => reconcilePreparedFile(client, input)
  );
}

export async function reconcilePreparedFile(
  client: ScopedClient,
  input: FileSyncInput
): Promise<void> {
  let protectedConflicts = 0;
  for (const chunk of input.chunks) {
    const result = await client.query(UPSERT_SQL, [
      chunk.content,
      chunk.vectorStr,
      input.source,
      input.namespace,
      chunk.tags,
      JSON.stringify(chunk.metadata),
      chunk.sourceKey,
      input.agentId,
      chunk.embeddingProvider ?? ACTIVE_EMBEDDING_PROFILE.provider,
      chunk.embeddingModel ?? ACTIVE_EMBEDDING_PROFILE.model,
      chunk.embeddingDimensions ?? ACTIVE_EMBEDDING_PROFILE.dimensions,
    ]);
    if (result.command === 'INSERT' && result.rowCount === 0) protectedConflicts++;
  }
  if (protectedConflicts > 0) {
    console.warn(`[watcher] Skipped ${protectedConflicts} protected (tombstoned, superseded, consolidated, or higher-access) source-key conflict(s)`);
  }

  await client.query(DELETE_STALE_SQL, [
    input.relPath,
    input.chunks.map(chunk => chunk.sourceKey),
  ]);
  await client.query(UPDATE_HASH_SQL, [input.relPath, input.hash]);
}
