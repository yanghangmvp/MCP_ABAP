/**
 * Regression test for the post-delete existence verification added to the
 * XSLT / lock object / message class delete handlers.
 *
 * These three object types were added in a later round than the sweep that gave
 * every other high `Delete*` handler a "is it really gone?" check, so they were
 * missed. Adding the check carries one specific risk: if a GET on the object URI
 * answers anything other than 404 after a successful delete, the verification
 * would turn a working delete into a reported FAILURE. There is no automated
 * coverage for these types (they were validated by hand), so this test pins the
 * SUCCESS path — that a normal create/delete round trip still reports success.
 *
 * Everything is created in $TMP and removed again. Mutations are strictly
 * sequential: two mutating ADT calls in parallel can self-lock (see CLAUDE.md).
 *
 * Run: npx jest --testPathPatterns=DeleteVerification --testPathIgnorePatterns='__tests__/admin/'
 */

import { handleCreateLockObject } from '../../../../handlers/lockobject/high/handleCreateLockObject';
import { handleDeleteLockObject } from '../../../../handlers/lockobject/high/handleDeleteLockObject';
import { handleCreateMessageClass } from '../../../../handlers/messageclass/high/handleCreateMessageClass';
import { handleDeleteMessageClass } from '../../../../handlers/messageclass/high/handleDeleteMessageClass';
import { handleCreateXslt } from '../../../../handlers/xslt/high/handleCreateXslt';
import { handleDeleteXslt } from '../../../../handlers/xslt/high/handleDeleteXslt';
import { getTimeout, loadTestEnv } from '../../helpers/configHelpers';
import { createTestLogger } from '../../helpers/loggerHelpers';
import { createTestConnectionAndSession } from '../../helpers/sessionHelpers';
import {
  createHandlerContext,
  parseHandlerResponse,
} from '../../helpers/testHelpers';

const XSLT = 'ZMCP_DELVER_XSLT';
const MSAG = 'ZMCP_DELVER_MS2';
const ENQU = 'EZMCP_DELVER';
const PKG = '$TMP';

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

describe('Post-delete verification does not break working deletes', () => {
  const logger = createTestLogger('delete-verify');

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
        `No live connection — skipping delete-verification test: ${error?.message || error}`,
      );
    }
  }, getTimeout('long'));

  afterAll(async () => {
    if (!enabled) return;
    await call(handleDeleteXslt, ctx, { xslt_name: XSLT });
    await call(handleDeleteMessageClass, ctx, { message_class_name: MSAG });
    await call(handleDeleteLockObject, ctx, { lock_object_name: ENQU });
  }, getTimeout('long'));

  it(
    'still reports success for a transformation (XSLT) delete',
    async () => {
      if (!enabled) return void logger?.warn('skipped — no connection');
      await call(handleDeleteXslt, ctx, { xslt_name: XSLT });

      const created = await call(handleCreateXslt, ctx, {
        xslt_name: XSLT,
        package_name: PKG,
        description: 'MCP delete-verification probe',
      });
      logger?.info(`xslt create: ${JSON.stringify(created).slice(0, 300)}`);
      expect(created.ok).toBe(true);

      const deleted = await call(handleDeleteXslt, ctx, { xslt_name: XSLT });
      logger?.info(`xslt delete: ${JSON.stringify(deleted).slice(0, 400)}`);
      expect(deleted.ok).toBe(true);
      expect(deleted.data.success).toBe(true);
    },
    getTimeout('long'),
  );

  it(
    'still reports success for a message class (MSAG) delete',
    async () => {
      if (!enabled) return void logger?.warn('skipped — no connection');
      await call(handleDeleteMessageClass, ctx, { message_class_name: MSAG });

      const created = await call(handleCreateMessageClass, ctx, {
        message_class_name: MSAG,
        package_name: PKG,
        description: 'MCP delete-verification probe',
      });
      logger?.info(`msag create: ${JSON.stringify(created).slice(0, 300)}`);
      expect(created.ok).toBe(true);

      const deleted = await call(handleDeleteMessageClass, ctx, {
        message_class_name: MSAG,
      });
      logger?.info(`msag delete: ${JSON.stringify(deleted).slice(0, 400)}`);
      expect(deleted.ok).toBe(true);
      expect(deleted.data.success).toBe(true);
    },
    getTimeout('long'),
  );

  it(
    'still reports success for a lock object (ENQU) delete',
    async () => {
      if (!enabled) return void logger?.warn('skipped — no connection');
      await call(handleDeleteLockObject, ctx, { lock_object_name: ENQU });

      const created = await call(handleCreateLockObject, ctx, {
        lock_object_name: ENQU,
        primary_table: 'USR02',
        package_name: PKG,
        description: 'MCP delete-verification probe',
      });
      logger?.info(`enqu create: ${JSON.stringify(created).slice(0, 300)}`);
      expect(created.ok).toBe(true);

      const deleted = await call(handleDeleteLockObject, ctx, {
        lock_object_name: ENQU,
      });
      logger?.info(`enqu delete: ${JSON.stringify(deleted).slice(0, 400)}`);
      expect(deleted.ok).toBe(true);
      expect(deleted.data.success).toBe(true);
    },
    getTimeout('long'),
  );
});
