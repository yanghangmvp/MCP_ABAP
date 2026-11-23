"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.textElementsUrl = textElementsUrl;
exports.serializeSymbols = serializeSymbols;
exports.serializeSelections = serializeSelections;
exports.serializeTextElements = serializeTextElements;
exports.parseSymbols = parseSymbols;
exports.parseSelections = parseSelections;
exports.parseTextElements = parseTextElements;
exports.readTextElements = readTextElements;
exports.writeTextElements = writeTextElements;
const adtObjectOps_1 = require("./adtObjectOps");
const adtMessages_1 = require("./adtMessages");
const utils_1 = require("./utils");
const MEDIA = {
    symbols: 'application/vnd.sap.adt.textelements.symbols.v1',
    selections: 'application/vnd.sap.adt.textelements.selections.v1',
};
const LOCK_ACCEPT = 'application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result;q=0.8, ' +
    'application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result2;q=0.9';
function textElementsUrl(program) {
    return `/sap/bc/adt/textelements/programs/${(0, utils_1.encodeSapObjectName)(program).toLowerCase()}`;
}
/**
 * MaxLength is a display hint, not a validated field: character count with
 * double-byte characters counted twice, plus a fixed margin.
 */
function maxLengthOf(text) {
    return [...text].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0) + 10;
}
function serializeSymbols(entries) {
    return entries
        .map((e) => `@MaxLength:${maxLengthOf(e.text)}\n${e.key}=${e.text}\n`)
        .join('\n');
}
function serializeSelections(entries) {
    return entries.map((e) => `${e.key.padEnd(8)}=${e.text}`).join('\n') + '\n';
}
function serializeTextElements(kind, entries) {
    return kind === 'symbols'
        ? serializeSymbols(entries)
        : serializeSelections(entries);
}
function parseSymbols(raw) {
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
        const t = line.trim();
        if (!t || t.startsWith('@MaxLength:'))
            continue;
        const i = t.indexOf('=');
        if (i < 0)
            continue;
        out.push({ key: t.slice(0, i).trim(), text: t.slice(i + 1) });
    }
    return out;
}
function parseSelections(raw) {
    const out = [];
    for (const line of raw.split(/\r?\n/)) {
        if (!line.trim())
            continue;
        const i = line.indexOf('=');
        if (i < 0)
            continue;
        out.push({ key: line.slice(0, i).trim(), text: line.slice(i + 1) });
    }
    return out;
}
function parseTextElements(kind, raw) {
    return kind === 'symbols' ? parseSymbols(raw) : parseSelections(raw);
}
/** Read one or both sub-resources. Never locks. */
async function readTextElements(connection, program, kinds, version = 'active') {
    const base = textElementsUrl(program);
    const result = { program, version };
    for (const kind of kinds) {
        const accept = MEDIA[kind];
        let raw = '';
        try {
            const res = await (0, utils_1.makeAdtRequestWithTimeout)(connection, `${base}/source/${kind}`, 'GET', 'default', undefined, version === 'active' ? { version: 'active' } : undefined, { Accept: accept });
            raw = String(res?.data ?? '');
        }
        catch (error) {
            // A program without text elements of this kind has no resource at all.
            if (error?.response?.status === 404) {
                raw = '';
            }
            else {
                throw error;
            }
        }
        result[kind] = { entries: parseTextElements(kind, raw), raw };
    }
    return result;
}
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
async function writeTextElements(connection, program, payload, options = {}) {
    const base = textElementsUrl(program);
    const kinds = ['symbols', 'selections'].filter((k) => Array.isArray(payload[k]));
    if (!kinds.length) {
        throw new Error('Nothing to write: provide symbols and/or selections');
    }
    // Phase 1 — LOCK, PUT each kind conditionally, UNLOCK.
    // Not runLocked(): that helper guards DDIC text languages and takes the
    // transport as part of its language handling, which does not fit here.
    await (0, adtObjectOps_1.runExclusive)(connection, async () => {
        (0, adtObjectOps_1.setSessionMode)(connection, 'stateful');
        try {
            // Prime CSRF + the session cookie before the first POST.
            // SAP answers a CSRF-less POST with an HTTP 401 logon page, and the
            // connection only treats that as a stale token (and retries) when it
            // ALREADY holds one — so a write that opens the session itself gets a
            // bare 401. This GET must stay inside the stateful section: the cookie
            // it returns is what the LOCK handle is bound to.
            await (0, utils_1.makeAdtRequestWithTimeout)(connection, base, 'GET', 'csrf', undefined, undefined, { Accept: '*/*', 'x-csrf-token': 'Fetch' });
            const lockHandle = await (0, adtObjectOps_1.lockAdt)(connection, base, options.language, options.transport);
            try {
                for (const kind of kinds) {
                    const accept = MEDIA[kind];
                    const body = serializeTextElements(kind, payload[kind]);
                    // The ETag decides between "update existing" and "create new".
                    let etag = '';
                    try {
                        const probe = await (0, utils_1.makeAdtRequestWithTimeout)(connection, `${base}/source/${kind}`, 'GET', 'default', undefined, undefined, {
                            Accept: accept,
                            ...(options.language
                                ? { 'sap-language': options.language }
                                : {}),
                        });
                        etag = String(probe?.headers?.etag ?? '');
                    }
                    catch (error) {
                        if (error?.response?.status !== 404)
                            throw error;
                    }
                    await (0, utils_1.makeAdtRequestWithTimeout)(connection, `${base}/source/${kind}`, 'PUT', 'default', body, {
                        lockHandle,
                        ...(options.transport ? { corrNr: options.transport } : {}),
                    }, {
                        Accept: accept,
                        'Content-Type': `${accept}; charset=utf-8`,
                        ...(options.language
                            ? { 'sap-language': options.language }
                            : {}),
                        ...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' }),
                    });
                }
            }
            finally {
                await (0, adtObjectOps_1.unlockAdt)(connection, base, lockHandle);
            }
        }
        finally {
            (0, adtObjectOps_1.setSessionMode)(connection, 'stateless');
        }
    });
    // Phase 2 — activate as its own object. `corrNr` here is a 400; ownership is
    // already fixed by the LOCK above.
    const activation = (0, adtMessages_1.evaluateActivation)(await (0, adtObjectOps_1.activateAdtObjects)(connection, [{ name: program.toUpperCase(), type: 'PROG/PX', uri: base }], true));
    // Phase 3 — verify the ACTIVE version, which is the only real success signal.
    const verified = {};
    for (const kind of kinds) {
        const back = await readTextElements(connection, program, [kind], 'active');
        verified[kind] = (back[kind]?.entries.length ?? 0) > 0;
    }
    return {
        program: program.toUpperCase(),
        written: kinds,
        success: activation.success,
        activated: activation.activated,
        verified,
        messages: (activation.messages ?? []).map((m) => m.text),
        warnings: (activation.warnings ?? []).map((m) => m.text),
    };
}
//# sourceMappingURL=textElements.js.map