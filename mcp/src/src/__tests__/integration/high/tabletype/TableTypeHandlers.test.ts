/**
 * Integration test for the NEW table type (TTYP) tools, run against a live SAP
 * system in $TMP.
 *
 * Table types previously had no create/delete tool at all, so this exercises
 * brand-new code end to end. It deliberately does NOT trust the tools' own
 * report: after creating, the table type is read back through GetTypeInfo and
 * the ROW TYPE is asserted, because the whole class of bugs this round fixed was
 * "the tool said success and the object was wrong or absent".
 *
 * Also covers the two follow-on guards:
 *   - a row type that does not exist must NOT report a successful activation;
 *   - a create with no row type at all is rejected before any round trip.
 *
 * Run: npx jest --testPathPatterns=TableTypeHandlers
 */

import { handleCreateTableType } from '../../../../handlers/tabletype/high/handleCreateTableType';
import { handleDeleteTableType } from '../../../../handlers/tabletype/high/handleDeleteTableType';
import { ACCEPT_TABLE_TYPE, tableTypeUri } from '../../../../lib/tableTypeXml';
import { makeAdtRequestWithTimeout } from '../../../../lib/utils';
import { getTimeout, loadTestEnv } from '../../helpers/configHelpers';
import { createTestLogger } from '../../helpers/loggerHelpers';
import {
  createTestConnectionAndSession,
  type SessionInfo,
} from '../../helpers/sessionHelpers';
import {
  createHandlerContext,
  parseHandlerResponse,
} from '../../helpers/testHelpers';

const TT_NAME = 'ZMCP_TT_ITEST';
const ROW_TYPE = 'T100'; // exists on every ABAP system
const BAD_ROW_TYPE = 'ZMCP_NO_SUCH_ROWTYPE';
const TT_BAD_NAME = 'ZMCP_TT_ITEST_BAD';

/** Run a handler and normalise both outcomes into one shape. */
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

describe('Table type (TTYP) handlers — integration', () => {
  const logger = createTestLogger('tabletype-itest');

  let ctx: any;
  let session: SessionInfo | undefined;
  let enabled = false;

  beforeAll(async () => {
    try {
      await loadTestEnv();
      const result = await createTestConnectionAndSession();
      session = result.session;
      ctx = createHandlerContext({
        connection: result.connection,
        logger: logger as any,
      });
      enabled = true;
    } catch (error: any) {
      logger?.warn(
        `No live connection — skipping table type integration test: ${error?.message || error}`,
      );
    }
  }, getTimeout('long'));

  afterAll(async () => {
    if (!enabled) return;
    for (const name of [TT_NAME, TT_BAD_NAME]) {
      await call(handleDeleteTableType, ctx, { table_type_name: name });
    }
  }, getTimeout('long'));

  it(
    'creates, verifies the row type in DDIC, and deletes a table type',
    async () => {
      if (!enabled) {
        logger?.warn('skipped — no connection');
        return;
      }

      // A leftover from an earlier run must not mask the result.
      await call(handleDeleteTableType, ctx, { table_type_name: TT_NAME });

      const created = await call(handleCreateTableType, ctx, {
        table_type_name: TT_NAME,
        package_name: '$TMP',
        row_type_name: ROW_TYPE,
        access_type: 'standard',
        primary_key_definition: 'standard',
        primary_key_kind: 'nonUnique',
        description: 'MCP integration test table type',
      });
      logger?.info(`create: ${JSON.stringify(created).slice(0, 600)}`);
      expect(created.ok).toBe(true);
      // SAP's verdict, not an echo of the activate flag we passed.
      expect(created.data.activated).toBe(true);

      // GROUND TRUTH: read the object straight from ADT and assert the row type
      // actually landed. This is the assertion that catches the dep's silent
      // row-type drop (its regex patch cannot insert missing elements), and it
      // deliberately bypasses the handler layer so nothing can self-report.
      const readback = await makeAdtRequestWithTimeout(
        ctx.connection,
        tableTypeUri(TT_NAME),
        'GET',
        'default',
        undefined,
        undefined,
        { Accept: ACCEPT_TABLE_TYPE },
      );
      const xml = String(readback.data);
      logger?.info(
        `readback rowType: ${/<ttyp:rowType>[\s\S]*?<\/ttyp:rowType>/.exec(xml)?.[0] || 'NOT FOUND'}`,
      );
      expect(xml).toContain(`<ttyp:typeName>${ROW_TYPE}</ttyp:typeName>`);
      expect(xml).toContain('<ttyp:typeKind>dictionaryType</ttyp:typeKind>');
      // Active, not left inactive.
      expect(xml).toContain('adtcore:version="active"');

      const deleted = await call(handleDeleteTableType, ctx, {
        table_type_name: TT_NAME,
      });
      logger?.info(`delete: ${JSON.stringify(deleted).slice(0, 600)}`);
      expect(deleted.ok).toBe(true);
      expect(deleted.data.success).toBe(true);
    },
    getTimeout('long'),
  );

  it(
    'does NOT report success when the row type does not exist',
    async () => {
      if (!enabled) {
        logger?.warn('skipped — no connection');
        return;
      }
      await call(handleDeleteTableType, ctx, { table_type_name: TT_BAD_NAME });

      const result = await call(handleCreateTableType, ctx, {
        table_type_name: TT_BAD_NAME,
        package_name: '$TMP',
        row_type_name: BAD_ROW_TYPE,
        description: 'MCP itest - deliberately broken row type',
      });
      logger?.info(
        `create with bad row type: ${JSON.stringify(result).slice(0, 600)}`,
      );

      // The point of this whole round: a refused activation must surface as a
      // failure, never as activated:true.
      if (result.ok) {
        expect(result.data.activated).not.toBe(true);
      } else {
        expect(result.error).toMatch(
          /ACTIVATION FAILED|not activated|does not exist|not exist/i,
        );
      }
    },
    getTimeout('long'),
  );

  it(
    'rejects a create with neither row_type_name nor built_in_data_type',
    async () => {
      if (!enabled) {
        logger?.warn('skipped — no connection');
        return;
      }
      const result = await call(handleCreateTableType, ctx, {
        table_type_name: 'ZMCP_TT_NO_ROW',
        package_name: '$TMP',
      });
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/row_type_name|built_in_data_type/);
    },
    getTimeout('default'),
  );
});
