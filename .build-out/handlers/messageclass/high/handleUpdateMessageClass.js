"use strict";
/**
 * UpdateMessageClass Handler - Set the messages of an ABAP message class (MSAG).
 *
 * REPLACE semantics: the provided `messages` array becomes the complete message
 * set. (GET first with GetMessageClass, modify, then send the full list.)
 * Workflow: GET current (preserve root attrs + package) -> lock -> PUT full XML
 * -> unlock. Message classes are active on save (no separate activation).
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOOL_DEFINITION = void 0;
exports.handleUpdateMessageClass = handleUpdateMessageClass;
const adtObjectOps_1 = require("../../../lib/adtObjectOps");
const clients_1 = require("../../../lib/clients");
const utils_1 = require("../../../lib/utils");
exports.TOOL_DEFINITION = {
    name: 'UpdateMessageClass',
    available_in: ['onprem', 'cloud', 'legacy'],
    description: 'Operation: Update. Subject: MessageClass. Replace the messages of an existing ABAP message class. The provided messages array becomes the complete set (read first, modify, resend).',
    inputSchema: {
        type: 'object',
        properties: {
            message_class_name: {
                type: 'string',
                description: 'Message class name (must exist).',
            },
            messages: {
                type: 'array',
                description: 'Complete list of messages for this class.',
                items: {
                    type: 'object',
                    properties: {
                        msgno: {
                            type: 'string',
                            description: 'Message number 000-999 (padded to 3 digits).',
                        },
                        text: {
                            type: 'string',
                            description: 'Short text (may contain &1..&9 placeholders).',
                        },
                        self_explanatory: {
                            type: 'boolean',
                            description: 'Message is self-explanatory (no long text). Default: true.',
                        },
                    },
                    required: ['msgno', 'text'],
                },
            },
            transport_request: {
                type: 'string',
                description: 'Transport request (if transportable).',
            },
        },
        required: ['message_class_name', 'messages'],
    },
};
async function handleUpdateMessageClass(context, args) {
    const { connection, logger } = context;
    try {
        if (!args?.message_class_name)
            return (0, utils_1.return_error)(new Error('message_class_name is required'));
        if (!Array.isArray(args?.messages))
            return (0, utils_1.return_error)(new Error('messages array is required'));
        (0, clients_1.createAdtClient)(connection, logger); // wrap connection (sap-language pinning)
        const name = args.message_class_name.toUpperCase();
        const url = `/sap/bc/adt/messageclass/${(0, utils_1.encodeSapObjectName)(name).toLowerCase()}`;
        // Preserve the existing root open tag (namespaces + adtcore attrs) and packageRef.
        const current = await (0, adtObjectOps_1.getAdt)(connection, url);
        const openTag = current.match(/<mc:messageClass[^>]*>/)?.[0];
        const pkgRef = current.match(/<adtcore:packageRef[^>]*\/>/)?.[0] || '';
        if (!openTag) {
            return (0, utils_1.return_error)(new Error(`Could not parse existing message class ${name}`));
        }
        const messagesXml = args.messages
            .map((m) => {
            const no = String(m.msgno).padStart(3, '0');
            const self = m.self_explanatory === false ? 'false' : 'true';
            return `<mc:messages mc:msgno="${(0, adtObjectOps_1.escXml)(no)}" mc:msgtext="${(0, adtObjectOps_1.escXml)(m.text ?? '')}" mc:selfexplainatory="${self}" adtcore:name=""/>`;
        })
            .join('');
        const body = `<?xml version="1.0" encoding="UTF-8"?>${openTag}${pkgRef}${messagesXml}</mc:messageClass>`;
        await (0, adtObjectOps_1.runLocked)(connection, url, async (lockHandle) => {
            await (0, adtObjectOps_1.putAdtContent)(connection, url, body, lockHandle, args.transport_request);
            logger?.info(`Message class updated: ${name} (${args.messages.length} message(s))`);
        });
        return (0, utils_1.return_response)({
            data: JSON.stringify({
                success: true,
                message_class_name: name,
                message_count: args.messages.length,
                message: `Message class ${name} updated with ${args.messages.length} message(s).`,
            }, null, 2),
            status: 200,
            statusText: 'OK',
            headers: {},
            config: {},
        });
    }
    catch (error) {
        const bodyText = error?.response?.data
            ? typeof error.response.data === 'string'
                ? error.response.data
                : JSON.stringify(error.response.data)
            : '';
        const msg = `Error updating message class ${args?.message_class_name}: ${error instanceof Error ? error.message : String(error)}${bodyText ? ` | ADT: ${bodyText.slice(0, 1000)}` : ''}`;
        logger?.error(msg);
        return (0, utils_1.return_error)(new Error(msg));
    }
}
//# sourceMappingURL=handleUpdateMessageClass.js.map