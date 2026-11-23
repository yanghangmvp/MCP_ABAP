import * as z from 'zod';
import { createAdtClient } from '../../../lib/clients';
import type { HandlerContext } from '../../../lib/handlers/interfaces';
import {
  ErrorCode,
  McpError,
  withExplicitStatelessHeader,
} from '../../../lib/utils';

export const TOOL_DEFINITION = {
  name: 'GetPackageContents',
  available_in: ['onprem', 'cloud', 'legacy'] as const,
  description:
    '[read-only] Retrieve objects inside an ABAP package as a flat list. Supports recursive traversal of subpackages.',
  inputSchema: {
    package_name: z
      .string()
      .describe('Name of the ABAP package (e.g., "ZMY_PACKAGE")'),
    include_subpackages: z
      .boolean()
      .optional()
      .describe('Include contents of subpackages recursively (default: false)'),
    max_depth: z
      .number()
      .optional()
      .describe('Maximum depth for recursive package traversal (default: 5)'),
    include_descriptions: z
      .boolean()
      .optional()
      .describe('Include object descriptions in response (default: true)'),
  },
} as const;

interface GetPackageContentsArgs {
  package_name: string;
  include_subpackages?: boolean;
  max_depth?: number;
  include_descriptions?: boolean;
}

export async function handleGetPackageContents(
  context: HandlerContext,
  args: GetPackageContentsArgs,
) {
  const { connection, logger } = context;
  try {
    if (!args?.package_name) {
      throw new McpError(ErrorCode.InvalidParams, 'Package name is required');
    }

    const client = createAdtClient(connection, logger);
    const utils = client.getUtils();

    // The /repository/nodestructure endpoint bleeds a node's DESCRIPTION from a
    // previously-fetched node when a STATEFUL server-side session is alive
    // (verified live: DTEL/TABL then show the DOMA sibling's text, worsening
    // across calls). Create/lock handlers leave such a session open on the
    // shared cached connection. `setSessionType('stateless')` only OMITS the
    // session header — it does NOT terminate the lingering session; an EXPLICIT
    // `x-sap-adt-sessiontype: stateless` header does (verified live). Force it
    // for the node fetch, then restore the connection's request function.
    const restore = withExplicitStatelessHeader(connection);
    let items: unknown;
    try {
      // Use the optimized list method from adt-clients 0.3.13
      items = await utils.getPackageContentsList(
        args.package_name.toUpperCase(),
        {
          includeSubpackages: args.include_subpackages,
          maxDepth: args.max_depth,
          includeDescriptions: args.include_descriptions,
        },
      );
    } finally {
      restore();
    }

    const finalResult = {
      isError: false,
      content: [
        {
          type: 'text',
          text: JSON.stringify(items, null, 2),
        },
      ],
    };

    return finalResult;
  } catch (error) {
    return {
      isError: true,
      content: [
        {
          type: 'text',
          text: error instanceof Error ? error.message : String(error),
        },
      ],
    };
  }
}
