import * as z from 'zod';
import type { HandlerContext } from '../../../lib/handlers/interfaces';
export declare const TOOL_DEFINITION: {
    readonly name: "UpdateTextElements";
    readonly available_in: readonly ["onprem", "cloud", "legacy"];
    readonly description: "[write] Replace text symbols and/or selection texts of an ABAP program, then activate them. Text elements are an independently activatable object (PROG/PX): activating the program does NOT activate them, so this tool performs its own activation and verifies the ACTIVE version reads back non-empty. Only the arrays you pass are written; an omitted array is left untouched. Pass transport when the program sits in a transportable package — the LOCK is rejected without it.";
    readonly inputSchema: {
        readonly program_name: z.ZodString;
        readonly symbols: z.ZodOptional<z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            text: z.ZodString;
        }, z.core.$strip>>>;
        readonly selections: z.ZodOptional<z.ZodArray<z.ZodObject<{
            key: z.ZodString;
            text: z.ZodString;
        }, z.core.$strip>>>;
        readonly transport: z.ZodOptional<z.ZodString>;
        readonly language: z.ZodOptional<z.ZodString>;
    };
};
export declare function handleUpdateTextElements(context: HandlerContext, args: any): Promise<{
    isError: boolean;
    content: {
        type: string;
        text: string;
    }[];
}>;
//# sourceMappingURL=handleUpdateTextElements.d.ts.map