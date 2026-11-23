/**
 * Generic ADT object operations via direct makeAdtRequest.
 *
 * Used by object types that the @mcp-abap-adt/adt-clients package does NOT
 * support (message class / MSAG, lock object / ENQU, transformation / XSLT).
 * These endpoints exist in ADT (confirmed via /sap/bc/adt/discovery on S/4
 * 7.56) but have no client wrapper, so we drive lock / unlock / activate /
 * delete / source read+write directly — the same approach handleCreateView and
 * the P6 CreatePackage direct-POST path already use.
 *
 * Stateful continuity: lock + mutate + unlock MUST share one server session, or
 * SAP registers the lock in one session and rejects the mutate from another
 * ("… is currently editing …"). Per-request `x-sap-adt-sessiontype: stateful`
 * headers are NOT enough — the connection must be switched to stateful mode
 * (`setSessionType`) so it replays the session cookie across calls. runLocked
 * handles that (and always restores stateless afterwards).
 *
 * All requests inherit the P1 sap-language pinning because callers first run
 * createAdtClient(connection) (idempotent connection wrapper) before using
 * these helpers.
 */
import type { IAbapConnection } from '@mcp-abap-adt/interfaces';
import { type ActivationOutcome } from './adtMessages';
import { makeAdtRequestWithTimeout, parseActivationResponse } from './utils';
/** Switch the connection's session mode (no-op if unsupported). */
export declare function setSessionMode(connection: IAbapConnection, mode: 'stateful' | 'stateless'): void;
export declare function runExclusive<T>(_connection: IAbapConnection, fn: () => Promise<T>): Promise<T>;
/** Escape a string for use in an XML attribute or text node. */
export declare function escXml(str: string): string;
/** GET an object (or its source) by URL. Returns the raw body string. */
export declare function getAdt(connection: IAbapConnection, url: string, params?: Record<string, string>): Promise<string>;
/**
 * Lock an object. Requires the connection to already be in stateful mode.
 *
 * `language` is the session language for the stateful session this LOCK opens —
 * the language a DDIC text is written in comes from the session, not from the
 * payload.
 *
 * `transport` must be passed for objects that live in a transportable package:
 * SAP rejects the LOCK with "Parameter corrNr could not be found" otherwise, and
 * the same corrNr then has to be repeated on the PUT.
 */
export declare function lockAdt(connection: IAbapConnection, objectUrl: string, language?: string, transport?: string): Promise<string>;
/** Unlock an object (best-effort; never throws). */
export declare function unlockAdt(connection: IAbapConnection, objectUrl: string, lockHandle: string): Promise<void>;
/**
 * Run `work` while holding a MODIFY lock inside a single stateful session.
 * Switches the connection to stateful for the duration, then always unlocks
 * and restores stateless mode.
 */
export declare function runLocked<T>(connection: IAbapConnection, objectUrl: string, work: (lockHandle: string) => Promise<T>, language?: string, logger?: {
    warn?: (message: string) => void;
}, transport?: string): Promise<T>;
/** PUT full object XML content (structured objects: MSAG, ENQU). */
export declare function putAdtContent(connection: IAbapConnection, objectUrl: string, xml: string, lockHandle: string, transport?: string, 
/**
 * Overrides the `sap-language` the connection wrapper would otherwise inject.
 * Pass the SAME value the lock was taken with — the lock decides the row, this
 * only keeps the request consistent with it.
 */
language?: string): Promise<void>;
/** PUT plain-text source (source-based objects: XSLT). */
export declare function putAdtSource(connection: IAbapConnection, sourceUrl: string, source: string, lockHandle: string, transport?: string): Promise<void>;
/** DELETE an object (lock must be held in the current stateful session). */
export declare function deleteAdt(connection: IAbapConnection, objectUrl: string, lockHandle: string, transport?: string): Promise<void>;
/**
 * Run an abapCheckRun for an existing object directly (bypassing adt-clients'
 * per-type `check()` wrappers).
 *
 * Why: for DDIC objects whose check produces NO messages (a clean domain / data
 * element), adt-clients' own parseCheckRunResponse misreads the message-less
 * `<chkrun:checkReport status="processed"/>` as `has_errors: true` and its
 * `check()` THROWS "<Type> check failed:" (empty) — so CheckDomain /
 * CheckDataElement error on EVERY existing object. The ADT endpoint itself is
 * fine (verified: HTTP 200, status=processed, no messages). Posting the checkrun
 * ourselves and parsing with our own `parseCheckRunResponse` (which correctly
 * treats "processed + no messages" as success) fixes it. Returns the raw
 * response for the caller to parse.
 */
export declare function runObjectCheckRun(connection: IAbapConnection, objectUri: string, version?: 'active' | 'inactive', sourceCode?: string, artifactContentType?: string): Promise<Awaited<ReturnType<typeof makeAdtRequestWithTimeout>>>;
/**
 * Build the ADT URI for an object from its name + type code, for use in an
 * activation objectReference. Mirrors adt-clients' internal buildObjectUri
 * (which the package does NOT export) and accepts both short codes (BDEF, CLAS)
 * and full codes (BDEF/BDO, CLAS/OC).
 */
export declare function buildActivationUri(name: string, type: string): string;
/**
 * Activate one or more objects via the SYNCHRONOUS ADT activation endpoint
 * (`/sap/bc/adt/activation`), which returns the activation result inline.
 *
 * This deliberately avoids adt-clients' `activateObjectsGroup`, which uses the
 * ASYNC `/activation/runs` endpoint and REQUIRES a `Location` header pointing to
 * `/activation/runs/{runId}`. Fast/synchronous activations (e.g. a single BDEF)
 * return the result inline with NO such header, so that path throws "Failed to
 * extract activation run ID from response headers". The synchronous endpoint —
 * the same one activate-in-session and every Update* handler already use — has
 * no run-ID step and works for both single objects and mixed-type groups.
 */
export declare function activateAdtObjects(connection: IAbapConnection, objects: Array<{
    name: string;
    type: string;
    uri?: string;
}>, preaudit?: boolean): Promise<ReturnType<typeof parseActivationResponse>>;
/**
 * Activate a single object via the synchronous ADT activation endpoint, using
 * the explicit object URI (adt-clients' auto-URI map does not know these types).
 * Activation is stateless.
 */
export declare function activateAdt(connection: IAbapConnection, name: string, objectUri: string, preaudit?: boolean): Promise<ReturnType<typeof parseActivationResponse>>;
/**
 * Activate objects and report SAP's REAL outcome.
 *
 * This is the common finishing step for every Create/Update handler that
 * activates. It exists because the two obvious ways of reporting activation are
 * both wrong:
 *
 *   - echoing the caller's own `activate: true` flag (what most handlers did:
 *     `activated: shouldActivate`) reports success for an activation SAP
 *     refused — measured live, `UpdateStructure(activate:true)` claimed success
 *     for 9 of 9 DDL variants while only 2 actually activated;
 *   - trusting the dep's `activate()` wrappers, which POST and never parse the
 *     response body at all.
 *
 * Here the synchronous `/sap/bc/adt/activation` result is parsed and any
 * error-level message makes `success` false, so the handler can fail loudly.
 */
export declare function activateAndEvaluate(connection: IAbapConnection, objects: Array<{
    name: string;
    type: string;
    uri?: string;
}>, preaudit?: boolean): Promise<ActivationOutcome>;
/**
 * Activate one object by name+type and THROW a descriptive error when SAP
 * rejected it. For handlers whose contract is "activate or fail".
 */
export declare function activateOrThrow(connection: IAbapConnection, name: string, type: string, subject?: string, preaudit?: boolean): Promise<ActivationOutcome>;
/**
 * Evaluate the RAW response that an adt-clients `activate()` wrapper returns.
 *
 * The dep's `activateObjectInSession` POSTs to /sap/bc/adt/activation and hands
 * back the axios response WITHOUT ever parsing it, so every handler that called
 * `client.getX().activate(...)` discarded SAP's verdict and then reported
 * `activated: <the caller's own activate flag>`. Feeding that same response
 * through here recovers the real outcome without changing the request flow (the
 * activation still happens in the dep's session, right after unlock).
 *
 * Accepts an axios response, a `{ activateResult }` wrapper, or a bare body.
 */
export declare function evaluateActivationResponse(response: any): ActivationOutcome;
//# sourceMappingURL=adtObjectOps.d.ts.map