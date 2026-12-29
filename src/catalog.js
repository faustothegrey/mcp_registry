import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';

export const PORT = 9999;
export const HOST = '127.0.0.1';
export const ENDPOINT = `http://${HOST}:${PORT}/mcp`;
export const DATA_DIR = join(homedir(), 'Library', 'Application Support', 'MCP Registry');
export const TOKEN_FILE = join(DATA_DIR, 'mcp-token');
export const PROXY_TOKEN_FILE = join(DATA_DIR, 'proxy-token');
export const PROXY_ENDPOINT = `http://${HOST}:${PORT}/proxy`;
export const SEPARATOR = '__';
export const MAX_TOOL_NAME = 64;
export const AGENT_LABEL = 'com.fausto.mcp-registry';

const manifestDir = join(homedir(), '.config', 'mcp-registry', 'services.d');
const nonempty = z.string().trim().min(1);
export const serviceId = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/);
// Opt-in exposure through /proxy. Tools are published as <id>__<tool>, at most 64 characters.
const proxy = z.strictObject({
  enabled: z.boolean(),
  tools: z.array(z.string().regex(/^[A-Za-z0-9_.-]+$/)).min(1).optional(),
}).optional();
const shared = { id: serviceId, description: nonempty, proxy };
const manifestSchema = z.discriminatedUnion('transport', [
  z.strictObject({
    ...shared,
    transport: z.literal('streamable-http'),
    url: z.string().url().refine(value => {
      const url = new URL(value);
      return ['http:', 'https:'].includes(url.protocol)
        && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
        && !url.username && !url.password && !url.search && !url.hash;
    }, 'Expected a loopback HTTP(S) URL without credentials, query parameters, or a fragment'),
    launchAgent: nonempty.regex(/^[a-zA-Z0-9_.-]+$/).optional(),
    auth: z.strictObject({
      type: z.literal('bearer'),
      tokenFile: nonempty.refine(path => isAbsolute(path) || path.startsWith('~/'),
        'Expected an absolute or ~/ token file path'),
    }).optional(),
  }),
  z.strictObject({
    ...shared,
    transport: z.literal('stdio'),
    command: nonempty,
    args: z.array(z.string()).default([]),
  }),
]).refine(({ id, proxy }) => !proxy?.tools?.some(tool => id.length + SEPARATOR.length + tool.length > MAX_TOOL_NAME),
  `Proxied tool names (<id>${SEPARATOR}<tool>) must be at most ${MAX_TOOL_NAME} characters`);

export async function registerManifest(path) {
  const manifest = await readManifest(path);
  await mkdir(manifestDir, { recursive: true, mode: 0o700 });
  const destination = join(manifestDir, `${manifest.id}.json`);
  await writeFile(destination, JSON.stringify(manifest, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return destination;
}

async function readManifest(path) {
  try {
    return manifestSchema.parse(JSON.parse(await readFile(path, 'utf8')));
  } catch (error) {
    throw new Error(`Invalid or unreadable service manifest: ${path}`, { cause: error });
  }
}

export async function readService(id) {
  serviceId.parse(id);
  try {
    const service = await readManifest(join(manifestDir, `${id}.json`));
    if (service.id !== id) throw new Error(`Manifest ID must match its filename: ${id}.json`);
    return service;
  } catch (error) {
    if (error.cause?.code === 'ENOENT') return null;
    throw error;
  }
}

export async function listServices() {
  let names;
  try {
    names = await readdir(manifestDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw error;
  }
  const ids = names.filter(entry => entry.isFile() && entry.name.endsWith('.json'))
    .map(entry => entry.name.slice(0, -5)).sort();
  const services = await Promise.all(ids.map(readService));
  return services.filter(Boolean);
}

export function describeService({ auth, ...service }) {
  return auth ? { ...service, auth: { type: auth.type } } : service;
}

export async function readToken(file) {
  const path = file.startsWith('~/') ? join(homedir(), file.slice(2)) : file;
  const token = (await readFile(path, 'utf8')).trim();
  if (!/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw new Error('Invalid bearer token');
  return token;
}
