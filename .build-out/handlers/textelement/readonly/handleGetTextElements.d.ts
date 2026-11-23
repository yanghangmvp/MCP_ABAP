import * as z from 'zod';
import type { HandlerContext } from '../../../lib/handlers/interfaces';
export declare const TOOL_DEFINITION: {
    readonly name: "GetTextElements";
    readonly available_in: readonly ["onprem", "cloud", "legacy"];
    readonly description: "[read-only] Read text symbols (TEXT-xxx) and/or selection texts (SELTEXT) of an ABAP program. Reads the ACTIVE version by default, because the inactive one may differ from what the program actually compiles against. Use this before changing text elements — no other tool exposes them.";
    readonly inputSchema: {
        readonly program_name: z.ZodString;
        readonly kind: z.ZodOptional<z.ZodEnum<{
            both: "both";
            symbols: "symbols";
            selections: "selections";
        }>>;
        readonly version: z.ZodOptional<z.ZodEnum<{
            active: "active";
            inactive: "inactive";
        }>>;
        readonly include_raw: z.ZodOptional<z.ZodBoolean>;
    };
};
export declare function handleGetTextElements(context: HandlerContext, args: any): Promise<{
    isError: boolean;
    content: {
        type: string;
        text: string;
    }[];
}>;
//# sourceMappingURL=handleGetTextElements.d.ts.map