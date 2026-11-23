/**
 * RunAtc Handler - Run ABAP Test Cockpit (ATC) checks on one or more objects / packages
 *
 * Uses the ADT ATC REST endpoints directly (no adt-clients support yet):
 *   1. GET  /sap/bc/adt/atc/customizing                  -> default check variant (if none given)
 *   2. POST /sap/bc/adt/atc/worklists?checkVariant=...   -> worklist id (plain text)
 *   3. POST /sap/bc/adt/atc/runs?worklistId=...          -> executes ATC run (blocking)
 *   4. GET  /sap/bc/adt/atc/worklists/{id}               -> findings
 *
 * Flow and field coverage aligned with abap-adt-api (atcCheckVariant/createAtcRun/
 * atcWorklists), plus multi-object object sets in a single run.
 *
 * Read-only from a development-object perspective: ATC creates a server-side
 * worklist but never modifies checked objects.
 *
 * Deliberately NOT implemented: exemption requests (atcRequestExemption etc.) —
 * suppressing findings must stay a human decision.
 */
import type { HandlerContext } from '../../../lib/handlers/interfaces';
export declare const TOOL_DEFINITION: {
    readonly name: "RunAtc";
    readonly available_in: readonly ["onprem", "cloud"];
    readonly description: "[analysis] Run ABAP Test Cockpit (ATC) checks on one or more objects/packages in a single run and return the findings (priority, check, message, location, quickfix info). Does not modify any checked object. Provide object_uri(s), or object_name + object_type, or an objects array. If check_variant is omitted, the system default ATC variant is used. Returns worklist_id — pass it to GetAtcWorklist to re-read findings later without re-running.";
    readonly inputSchema: {
        readonly type: "object";
        readonly properties: {
            readonly object_name: {
                readonly type: "string";
                readonly description: "Name of a single object or package to check (e.g. YMFGR001 or YI_MFGR001_001). Used together with object_type.";
            };
            readonly object_type: {
                readonly type: "string";
                readonly enum: readonly ["package", "view", "class", "interface", "program", "function_group", "behavior_definition", "metadata_extension", "service_definition", "table", "structure"];
                readonly description: "Type of the object referenced by object_name. \"view\" = CDS view (DDLS), \"package\" checks all objects in the package.";
            };
            readonly objects: {
                readonly type: "array";
                readonly description: "Multiple objects to check in ONE ATC run. Each item: {object_name, object_type}.";
                readonly items: {
                    readonly type: "object";
                    readonly properties: {
                        readonly object_name: {
                            readonly type: "string";
                        };
                        readonly object_type: {
                            readonly type: "string";
                        };
                    };
                    readonly required: readonly ["object_name", "object_type"];
                };
            };
            readonly object_uris: {
                readonly type: "array";
                readonly description: "Full ADT object URIs (e.g. /sap/bc/adt/ddic/ddl/sources/yi_mfgr001_001). Overrides name/type inputs when provided.";
                readonly items: {
                    readonly type: "string";
                };
            };
            readonly object_uri: {
                readonly type: "string";
                readonly description: "Single full ADT object URI (same as a 1-element object_uris).";
            };
            readonly check_variant: {
                readonly type: "string";
                readonly description: "ATC check variant name. Default: the system default variant from ATC customizing.";
            };
            readonly max_results: {
                readonly type: "number";
                readonly description: "Maximum number of findings to return. Default: 100.";
            };
            readonly include_exempted: {
                readonly type: "boolean";
                readonly description: "Include exempted findings. Default: false.";
            };
        };
        readonly required: readonly [];
    };
};
interface RunAtcArgs {
    object_name?: string;
    object_type?: string;
    objects?: Array<{
        object_name: string;
        object_type: string;
    }>;
    object_uris?: string[];
    object_uri?: string;
    check_variant?: string;
    max_results?: number;
    include_exempted?: boolean;
}
export declare function handleRunAtc(context: HandlerContext, args: RunAtcArgs): Promise<{
    isError: boolean;
    content: {
        type: string;
        text: any;
    }[];
}>;
export {};
//# sourceMappingURL=handleRunAtc.d.ts.map