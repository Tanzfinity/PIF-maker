/**
 * The ONLY module that talks to Supabase Storage (enforced by ESLint: no other file may call
 * `.storage`). Rules (docs/reviews/milestone-1-technical-review.md §2):
 *   - keys come from server-generated ids (lib/storage/inspect.ts storageKeys);
 *   - nothing is ever written with upsert, so an existing object can never be overwritten
 *     (ESLint also bans `upsert: true`; the database guard rejects it for originals, D20);
 *   - originals are promoted by a server-side copy, then re-read and re-hashed;
 *   - downloads are 60-second signed URLs issued only after the bytes were re-hashed.
 */
import 'server-only';
import { fault } from '@/lib/jobs/faults';
import type { SupabaseClient } from '@supabase/supabase-js';
import { serviceClient } from '@/lib/database/service';
import { downloadFilename, sha256Hex, type AllowedMime } from './inspect';

export type Bucket = 'quarantine' | 'documents' | 'generated' | 'exports';
export const DOWNLOAD_URL_SECONDS = 60;

export class StorageError extends Error {
  constructor(
    public readonly code: 'NOT_FOUND' | 'ALREADY_EXISTS' | 'STORAGE_FAILED',
    message: string,
  ) {
    super(message);
  }
}

/** Stage 4 chaos tests only (lib/jobs/faults.ts): a storage write fails as in an outage. */
async function injectedOutage() {
  if (process.env.NODE_ENV !== 'test') return;
  await fault('storage:upload').catch(() => {
    throw new StorageError('STORAGE_FAILED', 'storage unavailable (injected)');
  });
}

function mapError(e: { message?: string; statusCode?: string | number } | null): StorageError {
  const msg = e?.message ?? 'storage error';
  if (/already exists|Duplicate/i.test(msg)) return new StorageError('ALREADY_EXISTS', msg);
  if (/not found|Object not found/i.test(msg)) return new StorageError('NOT_FOUND', msg);
  return new StorageError('STORAGE_FAILED', msg);
}

function db(client?: SupabaseClient) {
  return client ?? serviceClient();
}

/** A one-time upload URL into quarantine. A second upload to the same key fails. */
export async function createQuarantineUpload(path: string, client?: SupabaseClient) {
  const { data, error } = await db(client).storage.from('quarantine').createSignedUploadUrl(path, { upsert: false });
  if (error || !data) throw mapError(error);
  return { path: data.path, token: data.token, signedUrl: data.signedUrl };
}

export async function readObject(bucket: Bucket, path: string, client?: SupabaseClient): Promise<Uint8Array> {
  const { data, error } = await db(client).storage.from(bucket).download(path);
  if (error || !data) throw mapError(error);
  return new Uint8Array(await data.arrayBuffer());
}

export async function objectExists(bucket: Bucket, path: string, client?: SupabaseClient): Promise<boolean> {
  const { data, error } = await db(client).storage.from(bucket).exists(path);
  if (error) return false;
  return data === true;
}

/** The stored object's size in bytes as Storage reports it, or null if it cannot be read. */
export async function storedSize(bucket: Bucket, path: string, client?: SupabaseClient): Promise<number | null> {
  const { data, error } = await db(client).storage.from(bucket).info(path);
  if (error || !data || typeof data.size !== 'number') return null;
  return data.size;
}

/** Copies a quarantined original into `documents` (never overwrites; idempotent on retry). */
export async function copyToDocuments(fromPath: string, toPath: string, client?: SupabaseClient) {
  await injectedOutage();
  const { error } = await db(client)
    .storage.from('quarantine')
    .copy(fromPath, toPath, { destinationBucket: 'documents' });
  if (error) {
    const e = mapError(error);
    if (e.code !== 'ALREADY_EXISTS') throw e;
  }
}

/** Reads an object and returns its SHA-256, for integrity verification. */
export async function hashObject(bucket: Bucket, path: string, client?: SupabaseClient) {
  const bytes = await readObject(bucket, path, client);
  return { sha256: sha256Hex(bytes), size: bytes.length, bytes };
}

/** Removes the quarantine staging copy after promotion (the original lives on in `documents`). */
export async function removeQuarantineCopy(path: string, client?: SupabaseClient) {
  const { error } = await db(client).storage.from('quarantine').remove([path]);
  if (error) throw mapError(error);
}

/** Writes a new export archive; never overwrites. */
export async function writeExport(path: string, bytes: Uint8Array, client?: SupabaseClient) {
  const { error } = await db(client)
    .storage.from('exports')
    .upload(path, bytes, { contentType: 'application/zip', upsert: false });
  if (error) throw mapError(error);
}

/**
 * Writes a generated PIF PDF or PIF export package into `generated`; never overwrites (the storage
 * guard also refuses to replace or delete objects there). ALREADY_EXISTS means an earlier attempt
 * of the same job already stored it: the caller re-reads and re-hashes that object.
 */
export async function writeGenerated(
  path: string,
  bytes: Uint8Array,
  contentType: 'application/pdf' | 'application/zip',
  client?: SupabaseClient,
) {
  await injectedOutage();
  const { error } = await db(client).storage.from('generated').upload(path, bytes, { contentType, upsert: false });
  if (error) throw mapError(error);
}

/** Short-lived download URL served as an attachment (never rendered inline). */
export async function signedDownloadUrl(
  bucket: Bucket,
  path: string,
  filename: string,
  mime: AllowedMime | 'application/zip',
  client?: SupabaseClient,
) {
  const { data, error } = await db(client)
    .storage.from(bucket)
    .createSignedUrl(path, DOWNLOAD_URL_SECONDS, { download: downloadFilename(filename, mime) });
  if (error || !data) throw mapError(error);
  return data.signedUrl;
}
