// Single source of truth for the server version. release-please bumps the
// literal on the marked line (registered in release-please-config.json
// extra-files); every other module imports VERSION from here.
export const VERSION = '0.39.1'; // x-release-please-version

/** The MCP server name, reported beside VERSION by warapp_healthcheck and warapp_session_status. */
export const SERVER_NAME = 'warapp-mcp';

/** The running server's name and version, the block every fleet healthcheck reports (chrischall/mcp-utils#453). */
export const SERVER_INFO = { name: SERVER_NAME, version: VERSION } as const;
