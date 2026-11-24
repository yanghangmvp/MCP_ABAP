/**
 * Text elements (adtcore type `PROG/PX`) — the ADT `textelements` resource.
 *
 * `@mcp-abap-adt/adt-clients` has no client for this resource, so requests are
 * driven directly against `/sap/bc/adt/textelements/programs/<prog>`, the same
 * way adtObjectOps drives MSAG / ENQU / XSLT.
 *
 * Behaviours that the wire protocol enforces and that are easy to get wrong:
 *
 *  - Text elements are an INDEPENDENTLY activatable object (`PROG/PX`). A PUT
 *    only writes the INACTIVE version; activating the parent program (`PROG/P`)
 *    does NOT activate them — SAP answers `activationExecuted="false"` with no
 *    messages. They must be activated on their own, with the textelements URI
 *    as the object reference.
 *  - Activation rejects `corrNr` (400), while LOCK and PUT both require it when
 *    the object sits in a transportable package.
 *  - PUT is conditional: `If-Match: <etag>` for an existing resource,
 *    `If-None-Match: *` to create one that does not exist yet (GET → 404).
 *  - The two sub-resources use different media types and different text
 *    layouts (see serialize/parse below).
 *  - HTTP 200 from activation is not proof of success — the authoritative check
 *    is that the ACTIVE version reads back non-empty.
 */
import type { IAbapConnection } from '@mcp-abap-adt/interfaces';
export type TextElementKind = 'symbols' | 'selections';
export interface TextElementEntry {
    /** Symbol number ('001') or selection key ('P_BUKRS'). */
    key: string;
    /** Display text in the logon language. */
    text: string;
}
export interface TextElementsPayload {
    symbols?: TextElementEntry[];
    selections?: TextElementEntry[];
}
export interface TextElementsReadResult {
    program: string;
    version: 'active' | 'inactive';
    symbols?: {
        entries: TextElementEntry[];
        raw: string;
    };
    selections?: {
        entries: TextElementEntry[];
        raw: string;
    };
}
export interface TextElementsWriteResult {
    program: string;
    written: TextElementKind[];
    /** TRUE only when SAP raised no error-level activation message. */
    success: boolean;
    /** Whether the activation RUN happened (not whether it succeeded). */
    activated: boolean;
    /** Per-kind read-back of the ACTIVE version: true when non-empty. */
    verified: Partial<Record<TextElementKind, boolean>>;
    messages: string[];
    warnings: string[];
}
export declare function textElementsUrl(program: string): string;
export declare function serializeSymbols(entries: TextElementEntry[]): string;
export declare function serializeSelections(entries: TextElementEntry[]): string;
export declare function serializeTextElements(kind: TextElementKind, entries: TextElementEntry[]): string;
export declare function parseSymbols(raw: string): TextElementEntry[];
export declare function parseSelections(raw: string): TextElementEntry[];
export declare function parseTextElements(kind: TextElementKind, raw: string): TextElementEntry[];
/** Read one or both sub-resources. Never locks. */
export declare function readTextElements(connection: IAbapConnection, program: string, kinds: TextElementKind[], version?: 'active' | 'inactive'): Promise<TextElementsReadResult>;
/**
 * Replace the given sub-resources and activate them.
 *
 * Writes only the kinds present in `payload` — a kind that is omitted is left
 * untouched, so callers do not have to read-modify-write the other one.
 *
 * `language` matters: text elements are stored per logon language, and the
 * language comes from the stateful session that the LOCK opens. Passing it here
 * is what stops a ZH write from landing in the master-language row.
 */
export declare function writeTextElements(connection: IAbapConnection, program: string, payload: TextElementsPayload, options?: {
    transport?: string;
    language?: string;
}): Promise<TextElementsWriteResult>;
//# sourceMappingURL=textElements.d.ts.map