# MCP Registry

A private service catalog for MCP clients on this Mac. The registry serves Streamable HTTP at `http://127.0.0.1:9999/mcp`. It provides `list_services` and `get_service` for discovery. The MCP client connects directly to the returned service using that service's own credentials. For example, an agent can ask which service has enrollment counts, discover RegGrep, and use its enrollment tool if the client has a RegGrep connection configured.

## Start and connect

```sh
npm ci
npm run install:agent
```

The installer starts the `com.fausto.mcp-registry` macOS LaunchAgent, which runs at login and restarts the server if it exits. Configure your client with the registry URL and an `Authorization: Bearer <token>` header. The installer creates the token at `~/Library/Application Support/MCP Registry/mcp-token` with user-only permissions. Reinstalling preserves the token. Give a local client access to the token through its secret configuration.

## Register a service

```sh
npm run registry -- add examples/reggrep.json
npm run registry -- list
npm run registry -- status
npm run registry -- doctor reggrep
```

Each manifest is stored under `~/.config/mcp-registry/services.d` as `<id>.json`. Use the RegGrep example for HTTP services. For a stdio server, provide `id`, `description`, `transport: "stdio"`, `command`, and optionally `args`. Keep credentials out of command arguments and descriptions. For bearer-authenticated HTTP services, the local manifest can reference a token file. The MCP discovery tools return the auth type and keep file paths and token values local.

Edit an installed manifest to update an entry, or remove its JSON file to unregister it. Discovery reads the catalog on every call. The registry accepts loopback HTTP URLs. The `doctor` command performs an authenticated MCP handshake and tool discovery against HTTP entries, and reports stdio entries as client-launched.

## Proxy endpoint for remote clients

`http://127.0.0.1:9999/proxy` publishes the tools of opted-in services as `<id>__<tool>` and forwards each call, attaching the service's own token on this Mac. Remote clients need only the proxy token at `~/Library/Application Support/MCP Registry/proxy-token`. It is separate from the discovery token, and each token is rejected on the other endpoint. Point a tunnel at `/proxy`, never at `/mcp`.

A service is exposed only when its manifest opts in, preferably with an allowlist:

```json
"proxy": { "enabled": true, "tools": ["count_enrollment_requests"] }
```

Leaving out `tools` exposes every tool the service offers, including tools it adds later. A proxied name may be at most 64 characters. Calls that fail are retried once only for tools marked `readOnlyHint`. Every call is logged to `mcp.log` with service, tool, outcome and duration, never its arguments.

```sh
npm run registry -- exposed       # what /proxy publishes, by manifest
npm run registry -- proxy-check   # end-to-end handshake and tool list through /proxy
```

Not supported through the proxy: resources, prompts, sampling, elicitation and progress notifications.

## Manage the registry process

- Check the process with `launchctl print "gui/$(id -u)/com.fausto.mcp-registry"`.
- Restart with `launchctl kickstart -k "gui/$(id -u)/com.fausto.mcp-registry"`.
- Logs are in `~/Library/Application Support/MCP Registry/`.
- Disable startup with `launchctl disable "gui/$(id -u)/com.fausto.mcp-registry"` and stop the process with `launchctl bootout "gui/$(id -u)/com.fausto.mcp-registry"`. Reinstall to enable it again.
