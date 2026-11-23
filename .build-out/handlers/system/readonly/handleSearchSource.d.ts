import * as z from 'zod';
import type { HandlerContext } from '../../../lib/handlers/interfaces';
import { type OrchestratorInput } from '../../../lib/search-source/orchestrator';
export declare const TOOL_DEFINITION: {
    readonly name: "SearchSource";
    readonly available_in: readonly ["onprem", "legacy"];
    readonly description: "[read-only] Search ABAP source text inside one or more packages (programs, function groups, classes). Onprem-only (cloud lacks an indexed source-search endpoint). `packages` accepts `*` masks (Z*, ZFI_*, /NS/Z*) alongside exact names; mask resolution is best-effort and scoped to the ADT repository-search result window — there is no guarantee that every matching package is scanned. If you need certainty, pass concrete package names. When using masks, narrow the mask itself and use `object_types`, `object_filter`, and `max_objects` as scan-target controls that apply after package resolution. Comments are searched by default; set exclude_comments=true to drop col-1 `*` and full-line `\"` comments. The `version` parameter affects PROG and CLAS main include reads only — FUGR subinclude reads always go against the active version (the include endpoint exposes no version selector). `truncated.by_object_cap` means at least one object had MORE hits than `max_hits_per_object`, so that object's hits were capped — it is NOT a limit on the number of objects scanned. The object-count limit is `max_objects` (which sets `truncated.by_max_objects`). To avoid `by_object_cap`, raise `max_hits_per_object`. `concurrency` is capped at 16 per call. Run only ONE SearchSource per destination at a time — multiple parallel SearchSource calls against the same SAP system saturate the scan backend and can make all of them time out. Prefer combining terms into a single call over parallel calls. ⚠️ WHEN TO USE — SearchSource is a SCANNER, not a retriever. If you already know the target object name (program, class, function module, include, structure, table), STOP and use the direct readers instead: GetProgram / GetClass / GetInclude / GetFunctionModule / GetFunctionGroup / GetStructure / GetTable. Those skip the package-enumeration scan and are orders of magnitude faster. Use SearchSource only when the target is genuinely unknown and you are fishing across a package or namespace. `packages` here is package names (DEVC), NOT object names — passing `*` enumerates the whole repository and can take minutes; passing a single concrete package is far faster than a mask. `object_filter` is applied AFTER enumeration, so it does NOT reduce the scan cost — narrowing `packages` is what makes searches fast.";
    readonly inputSchema: {
        readonly query: z.ZodString;
        readonly query2: z.ZodOptional<z.ZodString>;
        readonly exclude: z.ZodOptional<z.ZodArray<z.ZodString>>;
        readonly packages: z.ZodArray<z.ZodString>;
        readonly include_subpackages: z.ZodOptional<z.ZodBoolean>;
        readonly object_filter: z.ZodOptional<z.ZodString>;
        readonly object_types: z.ZodOptional<z.ZodArray<z.ZodEnum<{
            CLAS: "CLAS";
            PROG: "PROG";
            FUGR: "FUGR";
        }>>>;
        readonly exclude_comments: z.ZodOptional<z.ZodBoolean>;
        readonly max_hits_per_object: z.ZodOptional<z.ZodNumber>;
        readonly emit_no_hits: z.ZodOptional<z.ZodBoolean>;
        readonly max_objects: z.ZodOptional<z.ZodNumber>;
        readonly concurrency: z.ZodOptional<z.ZodNumber>;
        readonly version: z.ZodOptional<z.ZodEnum<{
            active: "active";
            inactive: "inactive";
        }>>;
        readonly time_budget_ms: z.ZodOptional<z.ZodNumber>;
    };
};
type SearchSourceArgs = OrchestratorInput;
export declare function handleSearchSource(context: HandlerContext, args: SearchSourceArgs): Promise<{
    isError: boolean;
    content: {
        type: string;
        text: string;
    }[];
}>;
export {};
//# sourceMappingURL=handleSearchSource.d.ts.map