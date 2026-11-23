"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.TOOL_DEFINITION = void 0;
exports.handleUpdateTextElements = handleUpdateTextElements;
const z = __importStar(require("zod"));
const utils_1 = require("../../../lib/utils");
const textElements_1 = require("../../../lib/textElements");
const Entry = z.object({
    key: z
        .string()
        .describe("Symbol number ('001') or selection key ('P_BUKRS')"),
    text: z.string().describe('Display text in the logon language'),
});
exports.TOOL_DEFINITION = {
    name: 'UpdateTextElements',
    available_in: ['onprem', 'cloud', 'legacy'],
    description: '[write] Replace text symbols and/or selection texts of an ABAP program, then activate them. Text elements are an independently activatable object (PROG/PX): activating the program does NOT activate them, so this tool performs its own activation and verifies the ACTIVE version reads back non-empty. Only the arrays you pass are written; an omitted array is left untouched. Pass transport when the program sits in a transportable package — the LOCK is rejected without it.',
    inputSchema: {
        program_name: z.string().describe('ABAP program name, e.g. ZFIR_0241'),
        symbols: z
            .array(Entry)
            .optional()
            .describe('Full replacement list of text symbols. Omit to leave symbols untouched.'),
        selections: z
            .array(Entry)
            .optional()
            .describe('Full replacement list of selection texts. Omit to leave selections untouched.'),
        transport: z
            .string()
            .optional()
            .describe('Transport request (corrNr). Required when the program is in a transportable package; must NOT be passed to activation.'),
        language: z
            .string()
            .optional()
            .describe('Logon language the texts belong to, e.g. ZH or EN. Text elements are stored per language; the language is taken from the stateful session opened by the LOCK. Defaults to the configured SAP_LANGUAGE.'),
    },
};
async function handleUpdateTextElements(context, args) {
    const { connection, logger } = context;
    try {
        if (!args?.program_name) {
            throw new utils_1.McpError(utils_1.ErrorCode.InvalidParams, 'program_name is required');
        }
        if (!Array.isArray(args.symbols) && !Array.isArray(args.selections)) {
            throw new utils_1.McpError(utils_1.ErrorCode.InvalidParams, 'Provide symbols and/or selections');
        }
        logger?.info(`Updating text elements: ${args.program_name}`);
        const outcome = await (0, textElements_1.writeTextElements)(connection, args.program_name, { symbols: args.symbols, selections: args.selections }, { transport: args.transport, language: args.language });
        const allVerified = Object.values(outcome.verified).every(Boolean);
        const failed = !outcome.success || !allVerified;
        const text = JSON.stringify({
            ...outcome,
            status: failed
                ? 'FAILED — text elements did not reach the active version'
                : 'OK — written and active',
        }, null, 2);
        if (failed) {
            logger?.error(`UpdateTextElements failed for ${args.program_name}: ${JSON.stringify(outcome.verified)}`);
        }
        else {
            logger?.info(`✅ UpdateTextElements completed: ${args.program_name}`);
        }
        return { isError: failed, content: [{ type: 'text', text }] };
    }
    catch (error) {
        // Keep the HTTP status and body: a bare "status code 401" is unactionable,
        // and ADT puts the real reason (cookie / CSRF / logon) in the body.
        const status = error?.response?.status;
        const raw = error?.response?.data;
        const detail = status
            ? `HTTP ${status}${raw ? `: ${String(raw).replace(/\s+/g, ' ').slice(0, 400)}` : ''}`
            : error instanceof Error
                ? error.message
                : String(error);
        logger?.error(`Error updating text elements ${args?.program_name ?? ''}: ${detail}`);
        return {
            isError: true,
            content: [{ type: 'text', text: detail }],
        };
    }
}
//# sourceMappingURL=handleUpdateTextElements.js.map