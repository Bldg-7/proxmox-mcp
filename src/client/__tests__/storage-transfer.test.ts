import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type RequestListener } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { Agent } from 'undici';
import { StorageTransferClient } from '../storage-transfer.js';

const target = { node: 'lab', storage: 'pbs', volume: 'pbs:backup/vm/100/t', filepath: '/+8=' };
const cleanup: (() => Promise<void>)[] = [];
async function serve(handler: RequestListener): Promise<StorageTransferClient> {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const agent = new Agent();
  cleanup.push(async () => { await agent.destroy(); server.closeAllConnections(); await new Promise<void>(r => server.close(() => r())); });
  return new StorageTransferClient(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, agent, 'PVEAPIToken=test');
}
afterEach(async () => { for (const fn of cleanup.splice(0)) await fn(); });

describe('storage wire contract (loopback only)', () => {
  it('preserves an opaque ID through URL encoding and uses token auth', async () => {
    let url = '', auth = '';
    const client = await serve((req, res) => {
      url = req.url!; auth = req.headers.authorization!;
      res.writeHead(200, {'content-type':'application/json; charset=UTF-8'}); res.end('{"data":[]}');
    });
    expect(await client.list(target)).toEqual([]);
    expect(url).toBe('/api2/json/nodes/lab/storage/pbs/file-restore/list?volume=pbs%3Abackup%2Fvm%2F100%2Ft&filepath=%2F%2B8%3D');
    expect(auth).toBe('PVEAPIToken=test');
  });

  it('reads a file without Content-Length, checking the running byte limit', async () => {
    const payload = Buffer.from([123,255,0,33]);
    let url = '';
    const client = await serve((req, res) => {
      url = req.url!;
      res.writeHead(200, {'content-type':'application/octet-stream',connection:'close'});
      res.write(payload.subarray(0,2)); res.end(payload.subarray(2));
    });
    expect(await client.readFile(target,4,AbortSignal.timeout(5000))).toEqual(payload);
    expect(url).toBe('/api2/json/nodes/lab/storage/pbs/file-restore/download?volume=pbs%3Abackup%2Fvm%2F100%2Ft&filepath=%2F%2B8%3D&tar=0');
    await expect(client.readFile(target,3,AbortSignal.timeout(5000))).rejects.toThrow('larger than the 3-byte limit');
  });

  it('refuses a file whose Content-Length is over the limit before reading the body', async () => {
    const client = await serve((_req, res) => {
      res.writeHead(200, {'content-type':'application/octet-stream','content-length':10}); res.end('0123456789');
    });
    await expect(client.readFile(target,5,AbortSignal.timeout(5000))).rejects.toThrow('larger than the 5-byte limit');
  });

  it.each([['application/json','identity'],['application/octet-stream','gzip']])('rejects unexpected binary headers %s/%s', async (mime,encoding) => {
    const client = await serve((_req, res) => { res.writeHead(200, {'content-type':mime,'content-encoding':encoding}); res.end('{}'); });
    await expect(client.readFile(target,10,AbortSignal.timeout(5000))).rejects.toThrow('Unexpected storage API response');
  });

  it('aborts an in-flight download', async () => {
    const client = await serve((_req,res) => { res.writeHead(200,{'content-type':'application/octet-stream'}); res.write('x'); });
    const controller = new AbortController();
    const reading = client.readFile(target,10,controller.signal);
    setTimeout(() => controller.abort(), 50);
    await expect(reading).rejects.toThrow();
  });

  it('rejects truncated fixed-length binary', async () => {
    const client = await serve((_req,res) => {
      res.writeHead(200,{'content-type':'application/octet-stream','content-length':20,connection:'close'}); res.end('short');
    });
    await expect(client.readFile(target,100,AbortSignal.timeout(5000))).rejects.toThrow();
  });

  it('never follows redirects', async () => {
    const paths: string[] = [];
    const client = await serve((req,res) => { paths.push(req.url!); res.writeHead(302,{location:'/elsewhere'}); res.end(); });
    await expect(client.list(target)).rejects.toThrow('HTTP 302'); expect(paths).toHaveLength(1);
  });

  it('rejects oversized listing data while consuming the stream', async () => {
    const client = await serve((_req,res) => { res.writeHead(200,{'content-type':'application/json'}); res.end('x'.repeat(1024*1024+1)); });
    await expect(client.list(target)).rejects.toThrow('exceeds size limit');
  });
});
