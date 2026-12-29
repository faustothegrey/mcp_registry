import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { describeService, listServices, readService, serviceId } from './catalog.js';

export function createRegistry() {
  const server = new McpServer({ name: 'mcp-registry', version: '0.1.0' }, {
    instructions: 'Discover MCP services installed on this Mac. '
      + 'Use list_services to find a relevant service and get_service for its connection details.',
  });

  function register(name, description, inputSchema, run) {
    server.registerTool(name, { description, inputSchema, annotations: { readOnlyHint: true } },
      async (args) => {
        try {
          const result = await run(args);
          return {
            content: [{ type: 'text', text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch (error) {
          console.error(error.message);
          return {
            isError: true,
            content: [{ type: 'text', text: 'Unable to read the service catalog. Check the registry logs.' }],
          };
        }
      });
  }

  register('list_services', 'List registered MCP services and their connection metadata.', z.strictObject({}),
    async () => ({ services: (await listServices()).map(describeService) }));

  register('get_service', 'Look up an MCP service by its exact registry ID.', z.strictObject({ id: serviceId }),
    async ({ id }) => {
      const service = await readService(id);
      return service ? { found: true, service: describeService(service) } : { found: false, id };
    });

  return server;
}
