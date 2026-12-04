import type { Config } from './config/index.js';
import { ProxmoxApiClient } from './client/proxmox.js';
import { createServer } from './server.js';
import { logger } from './utils/index.js';

interface ServerRuntime { server: ReturnType<typeof createServer>; close(): Promise<void> }

/** Owns the API client so that closing the server also closes its HTTP connections. */
export async function createServerRuntime(config: Config, client = new ProxmoxApiClient(config)): Promise<ServerRuntime> {
  let releasing: Promise<void> | undefined;
  const release = (): Promise<void> => releasing ??= client.close();
  try {
    const server = createServer(client, config);
    server.onclose = (): void => { void release().catch(error => logger.error({error}, 'Server cleanup failed')); };
    let closing: Promise<void> | undefined;
    return { server, close: () => closing ??= server.close().finally(release) };
  } catch (error) { await release(); throw error; }
}
