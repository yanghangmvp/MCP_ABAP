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
import {
  activateAdtObjects,
  lockAdt,
  runExclusive,
  setSessionMode,
  unlockAdt,
} from './adtObjectOps';
import { evaluateActivation } from './adtMessages';
import { encodeSapObjectName, makeAdtRequestWithTimeout } from './utils';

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
  symbols?: { entries: TextElementEntry[]; raw: string };
  selections?: { entries: TextElementEntry[]; raw: string };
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

const MEDIA: Record<TextElementKind, string> = {
  symbols: 'application/vnd.sap.adt.textelements.symbols.v1',
  selections: 'application/vnd.sap.adt.textelements.selections.v1',
};

const LOCK_ACCEPT =
  'application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result;q=0.8, ' +
  'application/vnd.sap.as+xml;charset=UTF-8;dataname=com.sap.adt.lock.result2;q=0.9';

export function textElementsUrl(program: string): string {
  return `/sap/bc/adt/textelements/programs/${encodeSapObjectName(program).toLowerCase()}`;
}

/**
 * MaxLength is a display hint, not a validated field: character count with
 * double-byte characters counted twice, plus a fixed margin.
 */
function maxLengthOf(text: string): number {
  return [...text].reduce((n, c) => n + (c.charCodeAt(0) > 255 ? 2 : 1), 0) + 10;
}

export function serializeSymbols(entries: TextElementEntry[]): string {
  return entries
    .map((e) => `@MaxLength:${maxLengthOf(e.text)}\n${e.key}=${e.text}\n`)
    .join('\n');
}

export function serializeSelections(entries: TextElementEntry[]): string {
  return entries.map((e) => `${e.key.padEnd(8)}=${e.text}`).join('\n') + '\n';
}

export function serializeTextElements(
  kind: TextElementKind,
  entries: TextElementEntry[],
): string {
  return kind === 'symbols'
    ? serializeSymbols(entries)
    : serializeSelections(entries);
}

export function parseSymbols(raw: string): TextElementEntry[] {
  const out: TextElementEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const t = line.trim();
    if (!t || t.startsWith('@MaxLength:')) continue;
    const i = t.indexOf('=');
    if (i < 0) continue;
    out.push({ key: t.slice(0, i).trim(), text: t.slice(i + 1) });
  }
  return out;
}

export function parseSelections(raw: string): TextElementEntry[] {
  const out: TextElementEntry[] = [];
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const i = line.indexOf('=');
    if (i < 0) continue;
    out.push({ key: line.slice(0, i).trim(), text: line.slice(i + 1) });
  }
  return out;
}

export function parseTextElements(
  kind: TextElementKind,
  raw: string,
): TextElementEntry[] {
  return kind === 'symbols' ? parseSymbols(raw) : parseSelections(raw);
}

/** Read one or both sub-resources. Never locks. */
export async function readTextElements(
  connection: IAbapConnection,
  program: string,
  kinds: TextElementKind[],
  version: 'active' | 'inactive' = 'active',
): Promise<TextElementsReadResult> {
  const base = textElementsUrl(program);
  const result: TextElementsReadResult = { program, version };

  for (const kind of kinds) {
    const accept = MEDIA[kind];
    let raw = '';
    try {
      const res = await makeAdtRequestWithTimeout(
        connection,
        `${base}/source/${kind}`,
        'GET',
        'default',
        undefined,
        version === 'active' ? { version: 'active' } : undefined,
        { Accept: accept },
      );
      raw = String(res?.data ?? '');
    } catch (error: any) {
      // A program without text elements of this kind has no resource at all.
      if (error?.response?.status === 404) {
        raw = '';
      } else {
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
export async function writeTextElements(
  connection: IAbapConnection,
  program: string,
  payload: TextElementsPayload,
  options: { transport?: string; language?: string } = {},
): Promise<TextElementsWriteResult> {
  const base = textElementsUrl(program);
  const kinds = (['symbols', 'selections'] as TextElementKind[]).filter(
    (k) => Array.isArray(payload[k]),
  );
  if (!kinds.length) {
    throw new Error('Nothing to write: provide symbols and/or selections');
  }

  // Phase 1 — LOCK, PUT each kind conditionally, UNLOCK.
  // Not runLocked(): that helper guards DDIC text languages and takes the
  // transport as part of its language handling, which does not fit here.
  await runExclusive(connection, async () => {
    setSessionMode(connection, 'stateful');
    try {
      // Prime CSRF + the session cookie before the first POST.
      // SAP answers a CSRF-less POST with an HTTP 401 logon page, and the
      // connection only treats that as a stale token (and retries) when it
      // ALREADY holds one — so a write that opens the session itself gets a
      // bare 401. This GET must stay inside the stateful section: the cookie
      // it returns is what the LOCK handle is bound to.
      await makeAdtRequestWithTimeout(
        connection,
        base,
        'GET',
        'csrf',
        undefined,
        undefined,
        { Accept: '*/*', 'x-csrf-token': 'Fetch' },
      );

      const lockHandle = await lockAdt(
        connection,
        base,
        options.language,
        options.transport,
      );
      try {
        for (const kind of kinds) {
          const accept = MEDIA[kind];
          const body = serializeTextElements(
            kind,
            payload[kind] as TextElementEntry[],
          );

          // The ETag decides between "update existing" and "create new".
          let etag = '';
          try {
            const probe = await makeAdtRequestWithTimeout(
              connection,
              `${base}/source/${kind}`,
              'GET',
              'default',
              undefined,
              undefined,
              {
                Accept: accept,
                ...(options.language
                  ? { 'sap-language': options.language }
                  : {}),
              },
            );
            etag = String(probe?.headers?.etag ?? '');
          } catch (error: any) {
            if (error?.response?.status !== 404) throw error;
          }

          await makeAdtRequestWithTimeout(
            connection,
            `${base}/source/${kind}`,
            'PUT',
            'default',
            body,
            {
              lockHandle,
              ...(options.transport ? { corrNr: options.transport } : {}),
            },
            {
              Accept: accept,
              'Content-Type': `${accept}; charset=utf-8`,
              ...(options.language
                ? { 'sap-language': options.language }
                : {}),
              ...(etag ? { 'If-Match': etag } : { 'If-None-Match': '*' }),
            },
          );
        }
      } finally {
        await unlockAdt(connection, base, lockHandle);
      }
    } finally {
      setSessionMode(connection, 'stateless');
    }
  });

  // Phase 2 — activate as its own object. `corrNr` here is a 400; ownership is
  // already fixed by the LOCK above.
  const activation = evaluateActivation(
    await activateAdtObjects(
      connection,
      [{ name: program.toUpperCase(), type: 'PROG/PX', uri: base }],
      true,
    ),
  );

  // Phase 3 — verify the ACTIVE version, which is the only real success signal.
  const verified: Partial<Record<TextElementKind, boolean>> = {};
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
