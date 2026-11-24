/**
 * Object deletion via ADT's deletion API, with SAP's real result relayed —
 * plus a post-delete existence verification.
 *
 * WHY THIS EXISTS — deletion is the worst of the "silent false success" cases:
 *
 * 1. `@mcp-abap-adt/adt-clients` **fabricates** a success payload. Its
 *    `deleteStructure()` (core/structure/delete.js) spreads the real response
 *    and then OVERWRITES `data` with a hardcoded
 *    `{ success: true, message: "<X> deleted successfully" }`, so SAP's own
 *    `del:deletionResult` — including `del:isDeleted="false"` and the
 *    `del:message` list explaining WHY — never reaches the caller.
 * 2. `AdtStructure.delete()` calls `checkDeletion()` first (good) but never
 *    inspects its response, logging "Deletion check passed" regardless.
 * 3. The handlers then tested only `if (!deleteResult) throw`, i.e. that a
 *    response object exists, and reported `success: true`.
 *
 * Observed live: three `$TMP` structures reported "deleted successfully" twice
 * each while remaining in DD02L with AS4LOCAL='A'. (Common trait: a QUAN field
 * referencing the object's own unit field, so the dependency check considered
 * the object still referenced.) Batch cleanups therefore silently left objects
 * behind, and the next run failed with a misleading "already exists".
 *
 * `/sap/bc/adt/deletion/delete` is object-type agnostic — it takes the object
 * URI — so one implementation serves every DDIC type. Same in-repo-bypass
 * pattern as activateAdtObjects / runObjectCheckRun / the synchronous
 * unit-test run.
 */

import type { IAbapConnection } from '@mcp-abap-adt/interfaces';
import { XMLParser } from 'fast-xml-parser';
import {
  type AdtResponseMessage,
  classifyAdtMessages,
  formatAdtMessages,
} from './adtMessages';
import { type AxiosResponse, makeAdtRequestWithTimeout } from './utils';

const CT_DELETION_REQUEST = 'application/vnd.sap.adt.deletion.request.v1+xml';
const ACCEPT_DELETION_RESPONSE =
  'application/vnd.sap.adt.deletion.response.v1+xml';
const CT_DELETION_CHECK =
  'application/vnd.sap.adt.deletion.check.request.v1+xml';
const ACCEPT_DELETION_CHECK =
  'application/vnd.sap.adt.deletion.check.response.v1+xml';

export interface DeletionResult {
  /** SAP's own `del:isDeleted` verdict — NOT the HTTP status. */
  isDeleted: boolean;
  messages: AdtResponseMessage[];
  errors: AdtResponseMessage[];
  status: number;
}

function arr<T>(x: T | T[] | undefined | null): T[] {
  if (x == null) return [];
  return Array.isArray(x) ? x : [x];
}

/** Build the ADT `deletionRequest` body for an arbitrary object URI. */
export function buildDeletionXml(
  objectUri: string,
  transportRequest?: string,
): string {
  // SAP wants a transportNumber tag either way: the value when transportable,
  // otherwise an empty self-closing tag (omitting it entirely fails for some
  // DDIC types).
  const transportTag = transportRequest?.trim()
    ? `<del:transportNumber>${transportRequest.trim()}</del:transportNumber>`
    : '<del:transportNumber/>';
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<del:deletionRequest xmlns:del="http://www.sap.com/adt/deletion" xmlns:adtcore="http://www.sap.com/adt/core">` +
    `<del:object adtcore:uri="${objectUri}">${transportTag}</del:object>` +
    `</del:deletionRequest>`
  );
}

/**
 * Parse a `del:deletionResult` (or `del:checkResult`) response into
 * `{ isDeleted, messages }`. Namespace prefixes are stripped and `del:message`
 * is coerced to an array, so both a single message and a message list are
 * captured — the dep's single-message assumption is what collapsed real
 * multi-message failures into a generic "Deletion failed".
 */
export function parseDeletionResult(response: AxiosResponse): DeletionResult {
  const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '@_',
    removeNSPrefix: true,
  });
  const data =
    typeof response?.data === 'string'
      ? parser.parse(response.data)
      : response?.data;

  const obj = data?.deletionResult?.object ?? data?.checkResult?.object ?? {};
  const isDeleted =
    obj?.['@_isDeleted'] === 'true' || obj?.['@_isDeleted'] === true;
  const messages: AdtResponseMessage[] = arr<any>(obj?.message)
    .map((m) => {
      const text =
        typeof m?.text === 'string' ? m.text : (m?.text?.['#text'] ?? '');
      return { type: m?.['@_type'], text: String(text) };
    })
    .filter((m) => m.text);

  const { errors } = classifyAdtMessages(messages);
  return { isDeleted, messages, errors, status: response?.status ?? 0 };
}

/**
 * POST `/sap/bc/adt/deletion/delete` for one object and return SAP's verdict
 * plus every message. Transport/HTTP errors (a genuine 404, 423 lock, …) throw
 * and are handled by the caller.
 */
export async function deleteAdtObjectWithMessages(
  connection: IAbapConnection,
  objectUri: string,
  transportRequest?: string,
): Promise<DeletionResult> {
  const response = (await makeAdtRequestWithTimeout(
    connection,
    '/sap/bc/adt/deletion/delete',
    'POST',
    'default',
    buildDeletionXml(objectUri, transportRequest),
    undefined,
    {
      'Content-Type': CT_DELETION_REQUEST,
      Accept: ACCEPT_DELETION_RESPONSE,
    },
  )) as AxiosResponse;
  return parseDeletionResult(response);
}

/**
 * Ask ADT whether the object may be deleted (`/sap/bc/adt/deletion/check`).
 * Used to surface the ACTIONABLE reason when a delete turns out to have been
 * refused — e.g. "still used by <object>". Never throws: a failing check must
 * not mask the deletion outcome we are trying to explain.
 */
export async function checkAdtDeletionAllowed(
  connection: IAbapConnection,
  objectUri: string,
): Promise<AdtResponseMessage[]> {
  try {
    const body =
      `<?xml version="1.0" encoding="UTF-8"?>` +
      `<del:checkRequest xmlns:del="http://www.sap.com/adt/deletion" xmlns:adtcore="http://www.sap.com/adt/core">` +
      `<del:object adtcore:uri="${objectUri}"/>` +
      `</del:checkRequest>`;
    const response = (await makeAdtRequestWithTimeout(
      connection,
      '/sap/bc/adt/deletion/check',
      'POST',
      'default',
      body,
      undefined,
      {
        'Content-Type': CT_DELETION_CHECK,
        Accept: ACCEPT_DELETION_CHECK,
      },
    )) as AxiosResponse;
    return parseDeletionResult(response).messages;
  } catch {
    return [];
  }
}

/**
 * Does the object still exist? A GET on its URI answering 404 (or 403 "does
 * not exist") means really gone. Any transport-level failure returns
 * `undefined` = "could not determine", so an unrelated network problem is never
 * reported as a failed deletion.
 */
export async function adtObjectExists(
  connection: IAbapConnection,
  objectUri: string,
): Promise<boolean | undefined> {
  try {
    const res = (await makeAdtRequestWithTimeout(
      connection,
      objectUri,
      'GET',
      'default',
    )) as AxiosResponse;
    const status = res?.status ?? 0;
    if (status === 404) return false;
    if (status >= 200 && status < 300) return true;
    return undefined;
  } catch (error: any) {
    const status = error?.response?.status;
    if (status === 404) return false;
    // 403 on a nonexistent object happens on some releases for DDIC reads.
    const body =
      typeof error?.response?.data === 'string' ? error.response.data : '';
    if (status === 403 && /does not exist|not found/i.test(body)) return false;
    // Anything else (400 on a malformed name, 5xx, network) tells us nothing.
    return undefined;
  }
}

/**
 * Verify that a deletion actually took effect, and build the failure message if
 * it did not. Returns `null` when the object is confirmed gone (or when
 * existence could not be determined — we never invent a failure); otherwise a
 * ready-to-throw explanation including SAP's reasons.
 *
 * This is the ground-truth step: it asks the system rather than trusting the
 * delete call's own report.
 */
export async function describeFailedDeletion(
  connection: IAbapConnection,
  objectUri: string,
  subject: string,
  knownMessages: readonly AdtResponseMessage[] = [],
): Promise<string | null> {
  const stillExists = await adtObjectExists(connection, objectUri);
  if (stillExists !== true) return null;

  const messages = [...knownMessages];
  if (messages.length === 0) {
    messages.push(...(await checkAdtDeletionAllowed(connection, objectUri)));
  }
  const detail = messages.length
    ? ` SAP reported: ${formatAdtMessages(messages)}`
    : ' SAP returned no explanation; check the object in SE11/SE80 for remaining' +
      ' dependencies (a self-referencing unit/currency field is one known cause).';
  return `${subject} was NOT deleted — it still exists after the deletion request.${detail}`;
}
