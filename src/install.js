import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_LABEL, DATA_DIR, ENDPOINT, PROXY_ENDPOINT, PROXY_TOKEN_FILE, TOKEN_FILE } from './catalog.js';

if (process.platform !== 'darwin') {
  throw new Error('Automatic startup via this installer requires macOS.');
}

const label = AGENT_LABEL;
const root = fileURLToPath(new URL('..', import.meta.url));
const agentDir = join(homedir(), 'Library', 'LaunchAgents');
const plist = join(agentDir, `${label}.plist`);
const domain = `gui/${process.getuid()}`;
const service = `${domain}/${label}`;
const launchctl = (args, stdio = 'inherit') => execFileSync('/bin/launchctl', args, { stdio });

function xml(value) {
  return `<string>${value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}</string>`;
}

mkdirSync(DATA_DIR, { recursive: true, mode: 0o700 });
chmodSync(DATA_DIR, 0o700);
mkdirSync(agentDir, { recursive: true });

for (const file of [TOKEN_FILE, PROXY_TOKEN_FILE]) {
  try {
    writeFileSync(file, `${randomBytes(32).toString('hex')}\n`, { flag: 'wx', mode: 0o600 });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
  }
  chmodSync(file, 0o600);
}

writeFileSync(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>${xml(label)}
  <key>ProgramArguments</key>
  <array>${xml(process.execPath)}${xml(join(root, 'src', 'server.js'))}</array>
  <key>WorkingDirectory</key>${xml(root)}
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key>${xml(join(DATA_DIR, 'mcp.log'))}
  <key>StandardErrorPath</key>${xml(join(DATA_DIR, 'mcp-error.log'))}
</dict>
</plist>
`, { mode: 0o644 });

let loaded = true;
try {
  launchctl(['print', service], 'ignore');
} catch {
  loaded = false;
}
if (loaded) launchctl(['bootout', service]);
launchctl(['enable', service]);
launchctl(['bootstrap', domain, plist]);
console.log(`Installed ${label} for ${ENDPOINT}. Token file: ${TOKEN_FILE}`);
console.log(`Proxy endpoint: ${PROXY_ENDPOINT}. Token file: ${PROXY_TOKEN_FILE}`);
