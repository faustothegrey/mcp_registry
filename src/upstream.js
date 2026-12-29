import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { readToken } from './catalog.js';

const CONNECT_TIMEOUT_MS = 5000;
const IDLE_MS = 5 * 60_000;

// Opens an MCP client to a registered service, attaching its bearer token locally.
export async function openClient(service, name = 'mcp-registry') {
  let transport;
  if (service.transport === 'stdio') {
    transport = new StdioClientTransport({ command: service.command, args: service.args, stderr: 'ignore' });
  } else {
    let headers;
    if (service.auth) {
      try {
        headers = { authorization: `Bearer ${await readToken(service.auth.tokenFile)}` };
      } catch (error) {
        throw new Error('unable to read bearer token', { cause: error });
      }
    }
    transport = new StreamableHTTPClientTransport(new URL(service.url), {
      requestInit: { headers, redirect: 'error' },
    });
  }
  const client = new Client({ name, version: '0.2.0' });
  try {
    await client.connect(transport, { timeout: CONNECT_TIMEOUT_MS });
  } catch (error) {
    await client.close().catch(() => {});
    throw error;
  }
  return client;
}

// Long-lived clients for the proxy: one per service, closed after IDLE_MS without use.
const pool = new Map(); // id -> { promise, timer }

export function pooledClient(service) {
  let entry = pool.get(service.id);
  if (!entry) {
    entry = { promise: openClient(service, 'mcp-registry-proxy') };
    pool.set(service.id, entry);
    entry.promise.then(client => {
      client.onclose = () => { if (pool.get(service.id) === entry) pool.delete(service.id); };
    }, () => { if (pool.get(service.id) === entry) pool.delete(service.id); });
  }
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => evict(service.id), IDLE_MS).unref();
  return entry.promise;
}

export function evict(id) {
  const entry = pool.get(id);
  if (!entry) return;
  pool.delete(id);
  clearTimeout(entry.timer);
  entry.promise.then(client => client.close()).catch(() => {});
}
