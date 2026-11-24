import * as z from 'zod';
import type { HandlerContext } from '../../../lib/handlers/interfaces';
import {
  ErrorCode,
  McpError,
} from '../../../lib/utils';
import {
  readTextElements,
  type TextElementKind,
} from '../../../lib/textElements';

export const TOOL_DEFINITION = {
  name: 'GetTextElements',
  available_in: ['onprem', 'cloud', 'legacy'] as const,
  description:
    '[read-only] Read text symbols (TEXT-xxx) and/or selection texts (SELTEXT) of an ABAP program. Reads the ACTIVE version by default, because the inactive one may differ from what the program actually compiles against. Use this before changing text elements — no other tool exposes them.',
  inputSchema: {
    program_name: z
      .string()
      .describe('ABAP program name, e.g. ZFIR_0241 (PROG/P)'),
    kind: z
      .enum(['symbols', 'selections', 'both'])
      .optional()
      .describe('Which sub-resource to read. Default: both'),
    version: z
      .enum(['active', 'inactive'])
      .optional()
      .describe('Version to read. Default: active'),
    include_raw: z
      .boolean()
      .optional()
      .describe(
        'Also return the raw ADT text (with @MaxLength headers). Off by default: for a program with many symbols the raw text is several KB of wire format that adds nothing to the parsed entries.',
      ),
  },
} as const;

export async function handleGetTextElements(
  context: HandlerContext,
  args: any,
) {
  const { connection, logger } = context;
  try {
    if (!args?.program_name) {
      throw new McpError(ErrorCode.InvalidParams, 'program_name is required');
    }
    const kind: string = args.kind || 'both';
    const kinds: TextElementKind[] =
      kind === 'both' ? ['symbols', 'selections'] : [kind as TextElementKind];
    const version = args.version === 'inactive' ? 'inactive' : 'active';

    logger?.info(
      `Reading text elements: ${args.program_name} [${kinds.join(',')}] ${version}`,
    );
    const result = await readTextElements(
      connection,
      args.program_name,
      kinds,
      version,
    );

    const payload: Record<string, unknown> = {
      program: result.program,
      version: result.version,
    };
    for (const k of kinds) {
      const part = result[k];
      payload[k] = {
        count: part?.entries.length ?? 0,
        entries: part?.entries ?? [],
        ...(args.include_raw ? { raw: part?.raw ?? '' } : {}),
      };
    }

    logger?.info(`✅ GetTextElements completed: ${args.program_name}`);
    return {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
    };
  } catch (error) {
    logger?.error(
      `Error reading text elements ${args?.program_name ?? ''}: ${error instanceof Error ? error.message : String(error)}`,
    );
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
