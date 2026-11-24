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
exports.handleGetTextElements = handleGetTextElements;
const z = __importStar(require("zod"));
const utils_1 = require("../../../lib/utils");
const textElements_1 = require("../../../lib/textElements");
exports.TOOL_DEFINITION = {
    name: 'GetTextElements',
    available_in: ['onprem', 'cloud', 'legacy'],
    description: '[read-only] Read text symbols (TEXT-xxx) and/or selection texts (SELTEXT) of an ABAP program. Reads the ACTIVE version by default, because the inactive one may differ from what the program actually compiles against. Use this before changing text elements — no other tool exposes them.',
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
            .describe('Also return the raw ADT text (with @MaxLength headers). Off by default: for a program with many symbols the raw text is several KB of wire format that adds nothing to the parsed entries.'),
    },
};
async function handleGetTextElements(context, args) {
    const { connection, logger } = context;
    try {
        if (!args?.program_name) {
            throw new utils_1.McpError(utils_1.ErrorCode.InvalidParams, 'program_name is required');
        }
        const kind = args.kind || 'both';
        const kinds = kind === 'both' ? ['symbols', 'selections'] : [kind];
        const version = args.version === 'inactive' ? 'inactive' : 'active';
        logger?.info(`Reading text elements: ${args.program_name} [${kinds.join(',')}] ${version}`);
        const result = await (0, textElements_1.readTextElements)(connection, args.program_name, kinds, version);
        const payload = {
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
    }
    catch (error) {
        logger?.error(`Error reading text elements ${args?.program_name ?? ''}: ${error instanceof Error ? error.message : String(error)}`);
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
//# sourceMappingURL=handleGetTextElements.js.map