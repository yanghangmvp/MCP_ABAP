export declare const CT_TABLE_SETTINGS = "application/vnd.sap.adt.table.settings.v2+xml";
export declare const TABLE_SETTINGS_TYPE = "TABL/DTT";
/** ADT URI of a table's technical settings. */
export declare function tableSettingsUri(tableName: string): string;
/** The buffering states a caller can ask for, in SE13's own terms. */
export type BufferingMode = 'not_allowed' | 'allowed_but_switched_off' | 'fully_buffered' | 'single_record' | 'generic';
export interface TableSettings {
    table_name: string;
    description: string;
    version: string;
    data_class: string;
    size_category: string;
    /** The caller-facing mode, derived from the allowed/type pair. */
    buffering: BufferingMode | 'unknown';
    buffering_allowed: string;
    buffering_type: string;
    /** Number of generic key fields; only meaningful for `generic`. */
    generic_key_fields: string;
    storage_type: string;
    logging_enabled: boolean;
    /** DD09L-PUFFERUNG this state corresponds to, for an independent check. */
    expected_dd09l_pufferung: string;
}
/** Classify the allowed/type pair back into a caller-facing mode. */
export declare function classifyBuffering(allowed: string, type: string): BufferingMode | 'unknown';
/** Parse a `ts:tableSettings` document. */
export declare function parseTableSettings(xml: string): TableSettings;
export interface TableSettingsPatch {
    buffering?: BufferingMode;
    generic_key_fields?: number;
    size_category?: number | string;
    data_class?: string;
    log_changes?: boolean;
}
/**
 * Apply a patch to an existing `ts:tableSettings` document.
 *
 * Read-modify-write on the REAL document rather than building one from scratch:
 * the payload carries elements this module does not model (sharingType,
 * loadUnit, translation, supportsLoggingAssessment) and rebuilding it would
 * silently reset them.
 */
export declare function patchTableSettings(xml: string, patch: TableSettingsPatch): string;
/** Human-readable summary, so a response says what was actually configured. */
export declare function describeBuffering(settings: TableSettings): string;
//# sourceMappingURL=tableSettingsXml.d.ts.map