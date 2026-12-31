// warapp_client_builds: the war.app client builds this server saved (src/protocol/bundle-archive.ts), and a way to
// download one, so a protocol bump's diff (docs/CLIENT-RELEASES.md) does not depend on war.app's CDN, which serves only
// the current build. Reads this server's own storage; never war.app.
import { McpToolError, toolAnnotations } from '@chrischall/mcp-utils';
import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import type { ArchivedBuild, BundleArchive } from '../protocol/bundle-archive.js';
import { respond } from './common.js';
import { mintMeta } from './hints.js';

/** How long a download link works. */
const LINK_TTL_MS = 60 * 60 * 1000;

const view = (b: ArchivedBuild) => ({ version: b.version, sha256: b.digest, compressedBytes: b.bytes, decodedALiveBoard: b.decoded });

export function registerClientBuildsTool(server: McpServer, archive: BundleArchive | undefined): void {
  server.registerTool(
    'warapp_client_builds',
    {
      title: 'Saved war.app client builds',
      _meta: mintMeta('lookup', ['download a saved war.app client', 'old ujs.js build', 'which client builds are saved']),
      description:
        "The war.app web client builds this server has saved, newest first: version, SHA-256, compressed size and whether a live board " +
        'decoded with it. war.app serves only its current build, so these are what an older one is compared with after a protocol change. ' +
        'With `version`, also how to download that build, gzipped: a signed link that works for an hour (hosted), or a file path (local). ' +
        'For maintaining this server, not for playing. Makes no war.app request. Read-only.',
      annotations: toolAnnotations({ title: 'Saved client builds', readOnly: true, destructive: false, idempotent: true, openWorld: false }),
      inputSchema: z.object({
        version: z.string().max(64).optional().describe('A `version` from the list: also return its download.'),
      }),
    },
    async ({ version }) => {
      if (!archive) {
        throw new McpToolError('This hosted server was given no blob store, so it saves no client builds.', {
          hint: 'The host sets MCP_BLOB_BASE_URL and MCP_BLOB_SIGNING_KEY; a local install saves builds in its data directory.',
        });
      }
      const builds = await archive.list();
      const wanted = version === undefined ? undefined : builds.find((b) => b.version === version);
      if (version !== undefined && !wanted) {
        throw new McpToolError(`No client build ${version.replace(/[^\w.-]/g, '')} is saved.`, { hint: 'Call this without `version` for the builds that are.' });
      }
      const download = wanted && (await archive.download(wanted.version, wanted.digest, LINK_TTL_MS));
      return respond(undefined, ['compact'], () => ({
        storage: archive.kind,
        builds: builds.map(view),
        ...(wanted && download
          ? { download: { version: wanted.version, ...download, note: `gzip; unpacked, its SHA-256 is ${wanted.digest}. Never commit a client build.` } }
          : {}),
      }));
    },
  );
}
