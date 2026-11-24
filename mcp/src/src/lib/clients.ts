import { AdtClient, AdtClientLegacy } from '@mcp-abap-adt/adt-clients';
import type { AbapConnection } from '@mcp-abap-adt/connection';
import type { IAbapConnection, ILogger } from '@mcp-abap-adt/interfaces';
import { registerConnectionResetHook } from './connectionEvents';
import { getSystemContext } from './systemContext';
import {
  CSRF_WRITE_METHODS,
  ensureCsrfPrimed,
  getManagedConnection,
} from './utils';

let adtClient: AdtClient | undefined;
let adtClientConnection: AbapConnection | undefined;

// Connections already patched with the sap-language injector (idempotency guard).
const sapLanguageWrapped = new WeakSet<object>();

/**
 * Pin the ADT logon language to SAP_LANGUAGE on every request of this connection.
 *
 * The `@mcp-abap-adt/connection` layer never sends `sap-language`, so the logon
 * language defaults to the SAP account default (e.g. ZH). SAP uses the LOGON
 * language as the original language of newly created objects and IGNORES the
 * payload's `adtcore:masterLanguage`. When SAP_LANGUAGE (used to build the
 * payload's masterLanguage + description language) differs from that account
 * default, creates break in language-dependent ways:
 *   - CreateView → 400 `DDIC_ADT_DDLS/016` "Language EN … not equal to original ZH"
 *   - CreateDataElement → `ExceptionInvalidData` "缺少描述" (description filed under
 *     the wrong language)
 * Injecting `sap-language == SAP_LANGUAGE` makes the logon language and the
 * declared language agree by construction, for every object type. Idempotent,
 * never overrides a request that already set its own `sap-language`.
 *
 * CONSEQUENCE worth knowing: because SAP takes the ORIGINAL LANGUAGE of a new
 * object from the logon language, every object created through this server gets
 * SAP_LANGUAGE (default EN) as its original language — regardless of what the
 * operator's SAP account default is. Objects the same person creates by hand in
 * SE11/SE80 follow THEIR logon language instead, so a package can end up
 * holding objects with different original languages. That is deliberate (it is
 * what makes creates deterministic across accounts); align the two by setting
 * SAP_LANGUAGE to the language the team actually works in.
 */
function wrapConnectionSapLanguage(connection: IAbapConnection): void {
  const conn = connection as unknown as {
    makeAdtRequest?: (request: any) => Promise<any>;
  };
  if (typeof conn.makeAdtRequest !== 'function') return;
  if (sapLanguageWrapped.has(conn)) return;
  sapLanguageWrapped.add(conn);

  const lang = (
    getSystemContext().masterLanguage ||
    process.env.SAP_LANGUAGE ||
    'EN'
  ).toUpperCase();

  const base = conn.makeAdtRequest.bind(conn);
  conn.makeAdtRequest = async (request: any) => {
    const params = { ...(request?.params || {}) };
    if (params['sap-language'] == null) {
      params['sap-language'] = lang;
    }
    return base({ ...request, params });
  };
}

// Connections already patched with the CSRF primer (idempotency guard).
const csrfPrimeWrapped = new WeakSet<object>();

/**
 * Prime the CSRF token before the first write of this connection.
 *
 * Handlers that bypass `makeAdtRequest` and call `connection.makeAdtRequest`
 * directly (package / function group creation do) would otherwise skip the
 * priming done inside `makeAdtRequest`. Patching the connection itself covers
 * every request that leaves the server, whichever route it takes.
 *
 * `ensureCsrfPrimed` is a no-op once a connection is primed, so the per-request
 * cost is a `WeakSet.has` lookup on writes only.
 */
function wrapConnectionCsrfPrime(connection: IAbapConnection): void {
  const conn = connection as unknown as {
    makeAdtRequest?: (request: any) => Promise<any>;
  };
  if (typeof conn.makeAdtRequest !== 'function') return;
  if (csrfPrimeWrapped.has(conn)) return;
  csrfPrimeWrapped.add(conn);

  // Keep whatever was already patched underneath (e.g. the sap-language
  // injector), so the prime request is shaped like a real one.
  const base = conn.makeAdtRequest.bind(conn);
  conn.makeAdtRequest = async (request: any) => {
    const method = String(request?.method ?? 'GET').toUpperCase();
    if (CSRF_WRITE_METHODS.has(method)) {
      await ensureCsrfPrimed(conn as unknown as IAbapConnection);
    }
    return base(request);
  };
}

export function createAdtClient(
  connection: IAbapConnection,
  logger?: ILogger,
): AdtClient {
  wrapConnectionSapLanguage(connection);
  wrapConnectionCsrfPrime(connection);
  const ctx = getSystemContext();
  const options =
    ctx.masterSystem || ctx.responsible || ctx.masterLanguage
      ? {
          masterSystem: ctx.masterSystem,
          responsible: ctx.responsible,
          masterLanguage: ctx.masterLanguage,
        }
      : undefined;
  if (ctx.isLegacy) {
    return new AdtClientLegacy(connection, logger, options);
  }
  return new AdtClient(connection, logger, options);
}

export function getAdtClient(): AdtClient {
  const connection = getManagedConnection();

  if (!adtClient || adtClientConnection !== connection) {
    adtClient = createAdtClient(connection);
    adtClientConnection = connection;
  }

  return adtClient;
}

export function resetClientCache() {
  adtClient = undefined;
  adtClientConnection = undefined;
}

registerConnectionResetHook(resetClientCache);
