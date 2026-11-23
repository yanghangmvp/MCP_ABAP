"use strict";
/**
 * GetMessageClass Handler - Read an ABAP message class (MSAG) and its messages.
 * ADT: GET /sap/bc/adt/messageclass/{name}. No adt-clients wrapper.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOOL_DEFINITION = void 0;
exports.handleGetMessageClass = handleGetMessageClass;
const adtObjectOps_1 = require("../../../lib/adtObjectOps");
const clients_1 = require("../../../lib/clients");
const utils_1 = require("../../../lib/utils");
exports.TOOL_DEFINITION = {
    name: 'GetMessageClass',
    available_in: ['onprem', 'cloud', 'legacy'],
    description: 'Operation: Read. Subject: MessageClass. Retrieve an ABAP message class (MSAG) with its message numbers and short texts.',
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
};
/** Parse <mc:messages .../> entries into a compact JSON array. */
function parseMessages(xml) {
    const out = [];
    for (const m of xml.matchAll(/<mc:messages\s([^>]*?)\/?>/g)) {
        const attrs = m[1];
        const get = (a) => attrs.match(new RegExp(`mc:${a}="([^"]*)"`))?.[1];
        const msgno = get('msgno');
        if (msgno == null)
            continue;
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
async function handleGetMessageClass(context, args) {
    const { connection, logger } = context;
    try {
        if (!args?.message_class_name)
            return (0, utils_1.return_error)(new Error('message_class_name is required'));
        (0, clients_1.createAdtClient)(connection, logger); // wrap connection (sap-language pinning)
        const name = args.message_class_name.toUpperCase();
        const url = `/sap/bc/adt/messageclass/${(0, utils_1.encodeSapObjectName)(name).toLowerCase()}`;
        const xml = await (0, adtObjectOps_1.getAdt)(connection, url, args.version ? { version: args.version } : undefined);
        return (0, utils_1.return_response)({
            data: JSON.stringify({
                success: true,
                message_class_name: name,
                messages: parseMessages(xml),
                raw_xml: xml,
            }, null, 2),
            status: 200,
            statusText: 'OK',
            headers: {},
            config: {},
        });
    }
    catch (error) {
        logger?.error(`Error reading message class ${args?.message_class_name}: ${error?.message || error}`);
        return (0, utils_1.return_error)(error);
    }
}
//# sourceMappingURL=handleGetMessageClass.js.map