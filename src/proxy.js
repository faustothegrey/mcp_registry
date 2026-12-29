import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { listServices, MAX_TOOL_NAME, readService, SEPARATOR, serviceId } from './catalog.js';
import { evict, pooledClient } from './upstream.js';

const LIST_TIMEOUT_MS = 5000;
const CALL_TIMEOUT_MS = 30_000;
const CACHE_TTL_MS = 30_000;
const toolName = /^[A-Za-z0-9_.-]+$/;
const cache = new Map(); // id -> { at, tools }

async function upstreamTools(service) {
  const hit = cache.get(service.id);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.tools;
  const { tools } = await withRetry(service, client => client.listTools({}, { timeout: LIST_TIMEOUT_MS }));
  const allow = service.proxy.tools;
  const picked = tools.filter(tool => (!allow || allow.includes(tool.name))
    && toolName.test(tool.name)
    && service.id.length + SEPARATOR.length + tool.name.length <= MAX_TOOL_NAME);
  cache.set(service.id, { at: Date.now(), tools: picked });
  return picked;
}

// A pooled connection can go stale when the service restarts: drop it and try once more.
// Only retry calls that are safe to repeat: a failed call may still have run upstream.
async function withRetry(service, run, retry = true) {
  try {
    return await run(await pooledClient(service));
  } catch (error) {
    evict(service.id);
    if (!retry || error.message === 'unable to read bearer token') throw error;
    return run(await pooledClient(service));
  }
}

async function exposedService(id) {
  if (!serviceId.safeParse(id).success) return null;
  const service = await readService(id);
  return service?.proxy?.enabled ? service : null;
}

function audit(id, tool, outcome, started) {
  console.log(JSON.stringify({ at: new Date().toISOString(), proxy: { id, tool, outcome, ms: Date.now() - started } }));
}

export function createProxy() {
  const server = new Server({ name: 'mcp-registry-proxy', version: '0.2.0' }, {
    capabilities: { tools: {} },
    instructions: 'Tools from MCP services on this Mac. Each tool name starts with its service ID, '
      + `then "${SEPARATOR}", then the tool's own name.`,
  });

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const services = (await listServices()).filter(service => service.proxy?.enabled);
    const lists = await Promise.allSettled(services.map(async service =>
      (await upstreamTools(service)).map(tool => ({
        ...tool,
        name: `${service.id}${SEPARATOR}${tool.name}`,
        description: `[${service.id}] ${tool.description ?? ''}`.trim(),
      }))));
    lists.forEach((result, i) => {
      if (result.status === 'rejected') console.error(`Proxy: ${services[i].id} unavailable: ${result.reason?.message}`);
    });
    return { tools: lists.flatMap(result => result.status === 'fulfilled' ? result.value : []) };
  });

  server.setRequestHandler(CallToolRequestSchema, async ({ params }) => {
    const cut = params.name.indexOf(SEPARATOR);
    const id = cut > 0 ? params.name.slice(0, cut) : '';
    const tool = cut > 0 ? params.name.slice(cut + SEPARATOR.length) : params.name;
    const started = Date.now();
    const fail = text => ({ isError: true, content: [{ type: 'text', text }] });

    let service, definition;
    try {
      service = await exposedService(id);
      definition = service && (await upstreamTools(service)).find(t => t.name === tool);
      if (!definition) {
        audit(id, tool, 'not-exposed', started);
        return fail(`No exposed tool named "${params.name}".`);
      }
    } catch (error) {
      audit(id, tool, `failed: ${error.message}`, started);
      return fail(`Service "${id}" is unavailable.`);
    }

    try {
      const result = await withRetry(service, client =>
        client.callTool({ name: tool, arguments: params.arguments ?? {} }, undefined, { timeout: CALL_TIMEOUT_MS }),
        definition.annotations?.readOnlyHint === true);
      audit(id, tool, result.isError ? 'tool-error' : 'ok', started);
      return result;
    } catch (error) {
      audit(id, tool, `failed: ${error.message}`, started);
      return fail(`Service "${id}" is unavailable or the call to "${tool}" failed.`);
    }
  });

  return server;
}
