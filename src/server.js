import { timingSafeEqual } from 'node:crypto';
import { createServer } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { ENDPOINT, HOST, PORT, PROXY_ENDPOINT, PROXY_TOKEN_FILE, TOKEN_FILE, readToken } from './catalog.js';
import { createProxy } from './proxy.js';
import { createRegistry } from './tools.js';

const bearer = async file => Buffer.from(`Bearer ${await readToken(file)}`);
// /mcp is discovery for local clients; /proxy forwards opted-in tools and has its own token.
const routes = new Map([['/mcp', { authorization: await bearer(TOKEN_FILE), create: createRegistry }]]);
try {
  routes.set('/proxy', { authorization: await bearer(PROXY_TOKEN_FILE), create: createProxy });
} catch (error) {
  console.error(`Proxy disabled: ${error.code === 'ENOENT' ? 'no proxy token; rerun npm run install:agent' : error.message}`);
}
const allowedHosts = new Set([`${HOST}:${PORT}`, `localhost:${PORT}`]);

function reject(res, status, headers = {}) {
  res.writeHead(status, headers);
  res.end();
}

const server = createServer(async (req, res) => {
  if (!allowedHosts.has(req.headers.host) || req.headers.origin !== undefined) return reject(res, 403);
  const route = routes.get(req.url);
  if (!route) return reject(res, 404);

  const actual = Buffer.from(req.headers.authorization ?? '');
  if (actual.length !== route.authorization.length || !timingSafeEqual(route.authorization, actual)) {
    return reject(res, 401, { 'WWW-Authenticate': 'Bearer realm="MCP Registry"' });
  }
  if (req.method !== 'POST') return reject(res, 405, { Allow: 'POST' });

  const registry = route.create();
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.once('close', () => {
    registry.close().catch(error => console.error('MCP cleanup failed:', error.message));
  });

  try {
    await registry.connect(transport);
    await transport.handleRequest(req, res);
  } catch (error) {
    console.error('MCP request failed:', error.message);
    if (!res.headersSent) reject(res, 500);
    else res.end();
  }
});

server.listen(PORT, HOST, () => console.log(`MCP Registry listening on ${ENDPOINT}`
  + (routes.has('/proxy') ? ` and ${PROXY_ENDPOINT}` : '')));
