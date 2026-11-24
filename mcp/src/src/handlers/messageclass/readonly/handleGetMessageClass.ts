/**
 * GetMessageClass Handler - Read an ABAP message class (MSAG) and its messages.
 * ADT: GET /sap/bc/adt/messageclass/{name}. No adt-clients wrapper.
 */

import { getAdt } from '../../../lib/adtObjectOps';
import { createAdtClient } from '../../../lib/clients';
import type { HandlerContext } from '../../../lib/handlers/interfaces';
import {
  encodeSapObjectName,
  return_error,
  return_response,
} from '../../../lib/utils';

export const TOOL_DEFINITION = {
  name: 'GetMessageClass',
  available_in: ['onprem', 'cloud', 'legacy'] as const,
  description:
    'Operation: Read. Subject: MessageClass. Retrieve an ABAP message class (MSAG) with its message numbers and short texts.',
  inputSchema: {
    type: 'object',
    properties: {
      message_class_name: {
        type: 'string',
        description: 'Message class name (e.g., ZMY_MSG).',
      },
      version: {
        type: 'string',
        description: 'Version to read: "active" (default) or "inactive".',
        enum: ['active', 'inactive'],
      },
    },
    required: ['message_class_name'],
  },
} as const;

interface GetMessageClassArgs {
  message_class_name: string;
  version?: 'active' | 'inactive';
}

/** Parse <mc:messages .../> entries into a compact JSON array. */
function parseMessages(xml: string): Array<Record<string, string>> {
  const out: Array<Record<string, string>> = [];
  for (const m of xml.matchAll(/<mc:messages\s([^>]*?)\/?>/g)) {
    const attrs = m[1];
    const get = (a: string) =>
      attrs.match(new RegExp(`mc:${a}="([^"]*)"`))?.[1];
    const msgno = get('msgno');
    if (msgno == null) continue;
    out.push({
      msgno,
      text: (get('msgtext') || '')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"'),
      self_explanatory: get('selfexplainatory') || '',
    });
  }
  return out;
}

export async function handleGetMessageClass(
  context: HandlerContext,
  args: GetMessageClassArgs,
) {
  const { connection, logger } = context;
  try {
    if (!args?.message_class_name)
      return return_error(new Error('message_class_name is required'));
    createAdtClient(connection, logger); // wrap connection (sap-language pinning)
    const name = args.message_class_name.toUpperCase();
    const url = `/sap/bc/adt/messageclass/${encodeSapObjectName(name).toLowerCase()}`;
    const xml = await getAdt(
      connection,
      url,
      args.version ? { version: args.version } : undefined,
    );

    return return_response({
      data: JSON.stringify(
        {
          success: true,
          message_class_name: name,
          messages: parseMessages(xml),
          raw_xml: xml,
        },
        null,
        2,
      ),
      status: 200,
      statusText: 'OK',
      headers: {},
      config: {} as any,
    });
  } catch (error: any) {
    logger?.error(
      `Error reading message class ${args?.message_class_name}: ${error?.message || error}`,
    );
    return return_error(error);
  }
}
