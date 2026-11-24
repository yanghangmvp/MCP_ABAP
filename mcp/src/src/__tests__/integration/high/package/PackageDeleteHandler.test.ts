/**
 * Integration test for the newly exposed high-level DeletePackage.
 *
 * A working package delete existed only in the LOW group, so a server started
 * with `--exposition=readonly,high` could create packages but never remove
 * them — which is how the orphaned ZMCP_BLD_PKG_* packages accumulated.
 *
 * Uses a DISPOSABLE LOCAL ($-prefixed, non-transportable) package so a failure
 * cannot leave a transportable artifact behind, and asserts the deletion
 * against the system rather than trusting the tool's own report.
 *
 * Also pins the refusal path: SAP declines to delete a package that still
 * contains an object, and that refusal must surface as an ERROR carrying SAP's
 * own reason — not as success.
 *
 * Run: npx jest --testPathPatterns=PackageDeleteHandler --testPathIgnorePatterns='__tests__/admin/'
 */

import { handleCreateDomain } from '../../../../handlers/domain/high/handleCreateDomain';
import { handleDeleteDomain } from '../../../../handlers/domain/high/handleDeleteDomain';
import { handleCreatePackage } from '../../../../handlers/package/high/handleCreatePackage';
import { handleDeletePackage } from '../../../../handlers/package/high/handleDeletePackage';
import { handleGetPackage } from '../../../../handlers/package/high/handleGetPackage';
import { getTimeout, loadTestEnv } from '../../helpers/configHelpers';
import { createTestLogger } from '../../helpers/loggerHelpers';
import { createTestConnectionAndSession } from '../../helpers/sessionHelpers';
import {
  createHandlerContext,
  parseHandlerResponse,
} from '../../helpers/testHelpers';

/** Local, non-transportable — a failed cleanup cannot pollute a transport. */
const PKG = '$MCP_DEL_ITEST';
const DOMAIN = 'ZMCP_DEL_ITEST_D';

async function call(
  fn: (ctx: any, args: any) => Promise<any>,
  ctx: any,
  args: any,
): Promise<{ ok: boolean; data?: any; error?: string }> {
  try {
    const raw = await fn(ctx, args);
    return { ok: true, data: parseHandlerResponse(raw) };
  } catch (error: any) {
    return { ok: false, error: error?.message || String(error) };
  }
}

describe('DeletePackage (high) — integration', () => {
  const logger = createTestLogger('pkg-delete-itest');

  let ctx: any;
  let enabled = false;

  beforeAll(async () => {
    try {
      await loadTestEnv();
      const result = await createTestConnectionAndSession();
      ctx = createHandlerContext({
        connection: result.connection,
        logger: logger as any,
      });
      enabled = true;
    } catch (error: any) {
      logger?.warn(
        `No live connection — skipping package delete test: ${error?.message || error}`,
      );
    }
  }, getTimeout('long'));

  afterAll(async () => {
    if (!enabled) return;
    // Best effort: the domain must go before the package can.
    await call(handleDeleteDomain, ctx, { domain_name: DOMAIN });
    await call(handleDeletePackage, ctx, { package_name: PKG });
  }, getTimeout('long'));

  it(
    'creates a local package, then deletes it and it is really gone',
    async () => {
      if (!enabled) {
        logger?.warn('skipped — no connection');
        return;
      }

      // A leftover from an earlier run must not mask the result.
      await call(handleDeletePackage, ctx, { package_name: PKG });

      const created = await call(handleCreatePackage, ctx, {
        package_name: PKG,
        description: 'MCP DeletePackage integration test',
        software_component: 'LOCAL',
      });
      logger?.info(`create: ${JSON.stringify(created).slice(0, 500)}`);
      expect(created.ok).toBe(true);

      const deleted = await call(handleDeletePackage, ctx, {
        package_name: PKG,
      });
      logger?.info(`delete: ${JSON.stringify(deleted).slice(0, 600)}`);
      expect(deleted.ok).toBe(true);
      expect(deleted.data.success).toBe(true);

      // GROUND TRUTH: reading the package must now fail. This is the assertion
      // that catches a refusal reported as success — the failure mode that let
      // orphaned packages pile up unnoticed.
      const readBack = await call(handleGetPackage, ctx, {
        package_name: PKG,
      });
      logger?.info(
        `read after delete: ${JSON.stringify(readBack).slice(0, 400)}`,
      );
      expect(readBack.ok).toBe(false);
    },
    getTimeout('long'),
  );

  it(
    'reports SAP’s refusal (with its reason) when the package is not empty',
    async () => {
      if (!enabled) {
        logger?.warn('skipped — no connection');
        return;
      }

      const created = await call(handleCreatePackage, ctx, {
        package_name: PKG,
        description: 'MCP DeletePackage integration test',
        software_component: 'LOCAL',
      });
      if (!created.ok) {
        logger?.warn(
          `PREREQUISITE FAILED — could not create ${PKG}: ${created.error}`,
        );
        return;
      }

      const dom = await call(handleCreateDomain, ctx, {
        domain_name: DOMAIN,
        package_name: PKG,
        description: 'MCP delete-refusal fixture',
        data_type: 'CHAR',
        length: 4,
      });
      logger?.info(`domain create: ${JSON.stringify(dom).slice(0, 400)}`);
      if (!dom.ok) {
        logger?.warn(
          `PREREQUISITE FAILED — could not create ${DOMAIN}: ${dom.error}`,
        );
        return;
      }

      const refused = await call(handleDeletePackage, ctx, {
        package_name: PKG,
      });
      logger?.info(
        `delete non-empty: ${JSON.stringify(refused).slice(0, 800)}`,
      );

      // Must NOT claim success. Whether SAP answers with a deletionResult
      // message or an HTTP error, the outcome has to be a failure — and the
      // message has to carry something actionable rather than a bare
      // "Deletion failed".
      expect(refused.ok).toBe(false);
      expect(refused.error).toBeTruthy();
      expect(String(refused.error).length).toBeGreaterThan(30);

      // The package must still be there: a refused delete must not have
      // half-removed it.
      const stillThere = await call(handleGetPackage, ctx, {
        package_name: PKG,
      });
      expect(stillThere.ok).toBe(true);
    },
    getTimeout('long'),
  );
});
