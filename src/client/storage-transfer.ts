import type { Dispatcher } from 'undici';
import { validateNodeName, validateStorageName } from '../validators/index.js';

interface Target { node: string; storage: string }
interface RestoreTarget extends Target { volume: string; filepath: string }

function storagePath({ node, storage }: Target): string {
  if (storage === '.' || storage === '..') throw new Error('Invalid storage identifier');
  return `/api2/json/nodes/${validateNodeName(node)}/storage/${validateStorageName(storage)}`;
}

function restorePath(target: RestoreTarget, operation: 'list' | 'download'): string {
  return `${storagePath(target)}/file-restore/${operation}?${new URLSearchParams({ volume: target.volume, filepath: target.filepath })}`;
}

function discardBody(body: Dispatcher.ResponseData['body']): void {
  if (body.destroyed) return;
  // Destroying an unread undici response emits UND_ERR_ABORTED even without an error argument.
  body.once('error', () => undefined);
  body.destroy();
}

function checkHeaders(response: Dispatcher.ResponseData, mime: string): void {
  const { statusCode, headers, body } = response;
  const contentType = String(headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  if (statusCode !== 200 || contentType !== mime || (headers['content-encoding'] ?? 'identity') !== 'identity') {
    // Never expose an arbitrary binary/error body or forward credentials to a redirect.
    discardBody(body);
    throw new Error(`Unexpected storage API response (HTTP ${statusCode}; expected ${mime}, identity encoding)`);
  }
}

async function readEnvelope(response: Dispatcher.ResponseData, limit: number): Promise<unknown> {
  checkHeaders(response, 'application/json');
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of response.body) {
      size += chunk.length;
      if (size > limit) throw new Error('Storage API JSON response exceeds size limit');
      chunks.push(chunk);
    }
  } finally { discardBody(response.body); }
  let parsed: unknown;
  try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Invalid storage API JSON response'); }
  if (!parsed || typeof parsed !== 'object' || !('data' in parsed)) throw new Error('Missing storage API data');
  return parsed.data;
}

/** Reads PBS backup contents (file-restore) with byte limits. Nothing is written to local disk. */
export class StorageTransferClient {
  constructor(private readonly origin: string, private readonly dispatcher: Dispatcher, private readonly authorization: string) {}

  private send(path: string, signal: AbortSignal): Promise<Dispatcher.ResponseData> {
    // The shared undici Agent issues exactly one request (no redirect/retry interceptor).
    return this.dispatcher.request({ origin: this.origin, path, method: 'GET', signal, idempotent: false,
      headersTimeout: 60_000, bodyTimeout: 60_000,
      headers: { authorization: this.authorization, 'accept-encoding': 'identity' },
    });
  }

  async list(target: RestoreTarget): Promise<unknown> {
    return readEnvelope(await this.send(restorePath(target, 'list'), AbortSignal.timeout(30_000)), 1024 * 1024);
  }

  /** Reads one file from a backup into memory. Throws when it is larger than maxBytes. */
  async readFile(target: RestoreTarget, maxBytes: number, signal: AbortSignal): Promise<Buffer> {
    if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid download limit');
    const response = await this.send(`${restorePath(target, 'download')}&tar=0`, signal);
    checkHeaders(response, 'application/octet-stream');
    const raw = response.headers['content-length'];
    const expected = raw === undefined ? undefined : Number(raw);
    const chunks: Buffer[] = [];
    let count = 0;
    try {
      if (expected !== undefined && (!Number.isSafeInteger(expected) || expected < 0)) throw new Error('Invalid download length');
      if (expected !== undefined && expected > maxBytes) throw new Error(`File is larger than the ${maxBytes}-byte limit`);
      for await (const chunk of response.body) {
        count += chunk.length;
        if (count > maxBytes) throw new Error(`File is larger than the ${maxBytes}-byte limit`);
        chunks.push(chunk);
      }
      if (expected !== undefined && count !== expected) throw new Error('Download length mismatch');
    } finally { discardBody(response.body); }
    return Buffer.concat(chunks);
  }
}
