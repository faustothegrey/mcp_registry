import { execFileSync } from 'node:child_process';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { describeService, listServices, PROXY_ENDPOINT, PROXY_TOKEN_FILE, readService, readToken,
  registerManifest } from './catalog.js';
import { openClient } from './upstream.js';

function launchStatus(service) {
  if (service.transport === 'stdio') return 'client-launched';
  if (!service.launchAgent || process.platform !== 'darwin') return 'unmanaged';
  try {
    const output = execFileSync('/bin/launchctl', ['print', `gui/${process.getuid()}/${service.launchAgent}`],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 });
    return output.match(/^\s*state = (.*)$/m)?.[1] ?? 'loaded';
  } catch {
    return 'unavailable';
  }
}

async function checkMcp(service) {
  if (service.transport === 'stdio') return { mcp: 'skipped (client-launched)' };
  let client;
  try {
    client = await openClient(service, 'mcp-registry-doctor');
    const { tools } = await client.listTools({}, { timeout: 5000 });
    return { mcp: 'reachable', tools: tools.map(tool => tool.name) };
  } catch (error) {
    return { mcp: error.message === 'unable to read bearer token'
      ? 'failed (unable to read bearer token)' : 'failed (MCP connection or tool discovery)' };
  } finally {
    await client?.close();
  }
}

// End-to-end check of /proxy as a remote client would see it.
async function checkProxy() {
  const client = new Client({ name: 'mcp-registry-proxy-check', version: '0.2.0' });
  try {
    const headers = { authorization: `Bearer ${await readToken(PROXY_TOKEN_FILE)}` };
    await client.connect(new StreamableHTTPClientTransport(new URL(PROXY_ENDPOINT),
      { requestInit: { headers, redirect: 'error' } }), { timeout: 5000 });
    const { tools } = await client.listTools({}, { timeout: 15000 });
    return { endpoint: PROXY_ENDPOINT, proxy: 'reachable', tools: tools.map(tool => tool.name) };
  } catch (error) {
    process.exitCode = 1;
    return { endpoint: PROXY_ENDPOINT, proxy: `failed (${error.code === 'ENOENT' ? 'no proxy token' : error.message})` };
  } finally {
    await client.close();
  }
}

const [command = 'list', argument, ...extra] = process.argv.slice(2);

try {
  if (extra.length) throw new Error('Expected at most one argument after the command.');
  switch (command) {
    case 'add':
      if (!argument) throw new Error('Usage: npm run registry -- add <manifest.json>');
      console.log(await registerManifest(argument));
      break;

    case 'list':
      if (argument) throw new Error('Usage: npm run registry -- list');
      console.log(JSON.stringify((await listServices()).map(describeService), null, 2));
      break;

    case 'status':
    case 'doctor': {
      const services = argument ? [await readService(argument)] : await listServices();
      if (services.includes(null)) throw new Error(`Unknown service: ${argument}`);
      const results = await Promise.all(services.map(async service => ({
        id: service.id,
        process: launchStatus(service),
        ...(command === 'doctor' ? await checkMcp(service) : {}),
      })));
      console.log(JSON.stringify(results, null, 2));
      if (results.some(result => result.mcp?.startsWith('failed'))) process.exitCode = 1;
      break;
    }

    case 'exposed':
      if (argument) throw new Error('Usage: npm run registry -- exposed');
      console.log(JSON.stringify((await listServices()).filter(service => service.proxy?.enabled)
        .map(({ id, proxy }) => ({ id, tools: proxy.tools ?? 'all' })), null, 2));
      break;

    case 'proxy-check':
      if (argument) throw new Error('Usage: npm run registry -- proxy-check');
      console.log(JSON.stringify(await checkProxy(), null, 2));
      break;

    default:
      throw new Error('Usage: npm run registry -- '
        + '<list | status [id] | doctor [id] | add <manifest.json> | exposed | proxy-check>');
  }
} catch (error) {
  console.error(error.code === 'EEXIST' ? 'A manifest with that ID is already registered.' : error.message);
  process.exitCode = 1;
}
