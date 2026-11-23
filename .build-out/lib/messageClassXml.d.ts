export interface MessageEntry {
    msgno: string;
    text: string;
    self_explanatory: boolean;
}
/**
 * Extract the master (original) language from a message class document.
 *
 * ADT carries it as `adtcore:masterLanguage` on the `<mc:messageClass>` root; it
 * maps to `T100A-MASTERLANG` and is the translation BASELINE — every text is
 * authored in it and SE63 keys off it. It is DISTINCT from `adtcore:language`,
 * which is only the response/session language (e.g. a read under a ZH session
 * returns `adtcore:language="ZH"` for a class whose master language is EN), so a
 * caller must never read the baseline off `adtcore:language`.
 */
export declare function parseMasterLanguage(xml: string): string | undefined;
/**
 * ADT/ISO language code -> the one-character SAP key stored in T100-SPRSL.
 *
 * Only the codes that differ need listing; for the rest the SAP key is the first
 * letter (EN -> E, DE -> D). ZH -> '1' and JA -> 'J' are the ones that bite: a
 * naive first-letter mapping would look for 'Z' and conclude the master row had
 * vanished. Returns the input's first letter when unknown, which is right far
 * more often than it is wrong and is only ever used to LOCATE a row, never to
 * write one.
 */
export declare const SAP_LANGUAGE_KEY: Record<string, string>;
export declare function sapLanguageKey(code: string): string;
/** ADT URI of a message class. */
export declare function messageClassUri(name: string): string;
/** SAP message numbers are 3 digits, zero-padded ('7' -> '007'). */
export declare function normaliseMsgno(msgno: string | number): string;
/** Parse the `<mc:messages/>` entries of a message class document. */
export declare function parseMessageEntries(xml: string): MessageEntry[];
/** Render one `<mc:messages/>` element. */
export declare function buildMessageElement(entry: MessageEntry): string;
/**
 * Rebuild a message class document with a new message list, keeping the original
 * root element and packageRef.
 *
 * Throws when the document cannot be parsed rather than writing a body built
 * from assumptions — a malformed write here would replace the whole class.
 */
export declare function buildMessageClassDocument(currentXml: string, messages: MessageEntry[]): string;
export type MessageEditMode = 'add' | 'update';
/**
 * Apply a single-message change to a list.
 *
 * The modes deliberately do NOT overlap: `add` refuses an existing number and
 * `update` refuses a missing one. An upsert would let a typo in a message number
 * silently overwrite a different message's text, which is the failure this whole
 * module exists to avoid.
 */
export declare function applyMessageEdit(messages: MessageEntry[], mode: MessageEditMode, msgno: string, text?: string, selfExplanatory?: boolean): MessageEntry[];
//# sourceMappingURL=messageClassXml.d.ts.map