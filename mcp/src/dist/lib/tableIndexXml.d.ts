export declare const CT_TABLE_INDEX = "application/vnd.sap.adt.blues.v1+xml";
export declare const TABLE_INDEX_TYPE = "TABL/DTI";
/** The index source is JSON, not DDL — the atom:link advertises application/json. */
export declare const CT_TABLE_INDEX_SOURCE = "application/json";
export interface TableIndexField {
    fieldName: string;
}
export interface TableIndexSource {
    formatVersion: string;
    header: {
        description: string;
        originalLanguage: string;
        abapLanguageVersion?: string;
    };
    uniqueIndex: boolean;
    bufferIndexOnly: boolean;
    textIndex: boolean;
    indexFields: TableIndexField[];
}
/**
 * ADT object name of an index: `TABLE~ID`. SE11 index ids are at most 3
 * characters.
 */
export declare function tableIndexName(tableName: string, indexId: string): string;
/** ADT URI of an index. The tilde must be percent-encoded. */
export declare function tableIndexUri(tableName: string, indexId: string): string;
/** ADT URI of the index's owning table, needed for the joint activation. */
export declare function tableUri(tableName: string): string;
export interface TableIndexCreateParams {
    tableName: string;
    indexId: string;
    packageName: string;
    description?: string;
    masterLanguage?: string;
    masterSystem?: string;
    responsible?: string;
}
/**
 * Build the index create body. Every interpolated value is ESCAPED — an
 * unescaped description is what makes SAP answer a blanket
 * "Data is invalid and could not be converted".
 */
export declare function buildTableIndexCreateXml(params: TableIndexCreateParams): string;
/**
 * Build the JSON source that carries the field list.
 *
 * Field names are upper-cased and de-duplicated in order: a duplicate column in
 * an index is rejected by SAP, and silently sending one produces an activation
 * failure that reads like a schema problem.
 */
export declare function buildTableIndexSource(params: {
    description: string;
    fields: string[];
    unique?: boolean;
    bufferIndexOnly?: boolean;
    textIndex?: boolean;
    originalLanguage?: string;
}): string;
/** Parse an index's JSON source, tolerating a body that is already an object. */
export declare function parseTableIndexSource(raw: unknown): TableIndexSource | null;
export interface TableIndexListEntry {
    index_id: string;
    name: string;
    uri: string;
    description: string;
}
/**
 * Extract the index children of a table from a `/repository/nodestructure`
 * response.
 *
 * This is the only way found to enumerate a table's indexes: DD12L is refused by
 * the ADT Data Preview, and the index collection's `$values` resource answers
 * 405 for GET. The nodestructure lists them as TABL/DTI children of TABL/DT.
 */
export declare function parseTableIndexNodes(xml: string): TableIndexListEntry[];
//# sourceMappingURL=tableIndexXml.d.ts.map