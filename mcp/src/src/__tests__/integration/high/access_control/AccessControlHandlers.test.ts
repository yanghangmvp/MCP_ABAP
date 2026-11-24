/**
 * Integration test for the NEW access control (DCL / DCLS) tools, live in $TMP.
 *
 * DCL had no MCP tool at all, so this exercises brand-new code end to end. It
 * deliberately does NOT trust the tools' own report: after each create/update
 * the object is read STRAIGHT FROM ADT and the source/version asserted, because
 * the bug class this guards against is "the tool said success and the object was
 * wrong, empty, or inactive".
 *
 * The DCL is created over a THROWAWAY CDS view the test makes and drops itself.
 * It must not target a shared fixture: a DCL attaches an authorization check to
 * the entity it grants on, which would silently change what every other test
 * reading that view is allowed to see.
 *
 * Covers:
 *   - create + write source + activate, verified against ADT
 *   - a description containing XML metacharacters (the dep's create.js does not
 *     escape — the reproduced root cause of the CreateFunctionGroup 400)
 *   - update of an existing DCL
 *   - a grant on a NONEXISTENT entity must NOT report a successful activation
 *   - delete, verified gone
 *
 * Run: npx jest --testPathPatterns=AccessControlHandlers --testPathIgnorePatterns='__tests__/admin/'
 */

import { handleCreateAccessControl } from '../../../../handlers/access_control/high/handleCreateAccessControl';
import { handleDeleteAccessControl } from '../../../../handlers/access_control/high/handleDeleteAccessControl';
import { handleUpdateAccessControl } from '../../../../handlers/access_control/high/handleUpdateAccessControl';
import { handleGetAccessControl } from '../../../../handlers/access_control/readonly/handleGetAccessControl';
import { handleCreateView } from '../../../../handlers/view/high/handleCreateView';
import { handleDeleteView } from '../../../../handlers/view/high/handleDeleteView';
import { handleUpdateView } from '../../../../handlers/view/high/handleUpdateView';
import {
  accessControlUri,
  CT_ACCESS_CONTROL,
} from '../../../../lib/accessControlXml';
import { makeAdtRequestWithTimeout } from '../../../../lib/utils';
import { getTimeout, loadTestEnv } from '../../helpers/configHelpers';
import { createTestLogger } from '../../helpers/loggerHelpers';
import { createTestConnectionAndSession } from '../../helpers/sessionHelpers';
import {
  createHandlerContext,
  parseHandlerResponse,
} from '../../helpers/testHelpers';

/** Disposable CDS view the DCL protects, and the DCL itself. */
const VIEW = 'ZMCP_DCL_ITEST_V';
const DCL = 'ZMCP_DCL_ITEST';
const DCL_BAD = 'ZMCP_DCL_ITEST_BAD';
const PKG = '$TMP';

const VIEW_DDL = `@AbapCatalog.viewEnhancementCategory: [#NONE]
@AccessControl.authorizationCheck: #CHECK
@EndUserText.label: 'MCP DCL integration test view'
define view entity ${VIEW}
  as select from scarr
{
  key carrid as Carrid,
      carrname as Carrname,
      currcode as Currcode
}`;

const dclSource = (label: string) => `@EndUserText.label: '${label}'
@MappingRole: true
define role ${DCL} {
  grant select on ${VIEW}
    where ( Carrid ) = aspect pfcg_auth( S_CARRID, CARRID, ACTVT = '03' );
}`;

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

describe('Access control (DCL) handlers — integration', () => {
  const logger = createTestLogger('dcl-itest');

  let ctx: any;
  let enabled = false;

  /** Read the DCL straight from ADT — ground truth, no handler involved. */
  async function readDclRaw(name: string): Promise<{
    metadata: string;
    source: string;
  }> {
    const meta = await makeAdtRequestWithTimeout(
      ctx.connection,
      accessControlUri(name),
      'GET',
      'default',
      undefined,
      { version: 'active' },
      { Accept: CT_ACCESS_CONTROL },
    );
    const src = await makeAdtRequestWithTimeout(
      ctx.connection,
      `${accessControlUri(name)}/source/main`,
      'GET',
      'default',
      undefined,
      { version: 'active' },
    );
    return {
      metadata: String(meta.data ?? ''),
      source: String(src.data ?? ''),
    };
  }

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
        `No live connection — skipping DCL integration test: ${error?.message || error}`,
      );
      return;
    }

    // Leftovers from an earlier run must not mask the result. Order matters:
    // the DCL references the view, so it goes first.
    for (const name of [DCL, DCL_BAD]) {
      await call(handleDeleteAccessControl, ctx, {
        access_control_name: name,
      });
    }
    await call(handleDeleteView, ctx, { view_name: VIEW });

    // The entity a DCL grants on must be ACTIVE, so build it up front.
    const created = await call(handleCreateView, ctx, {
      view_name: VIEW,
      package_name: PKG,
      description: 'MCP DCL integration test view',
    });
    logger?.info(`view create: ${JSON.stringify(created).slice(0, 400)}`);
    const viewUpdated = await call(handleUpdateView, ctx, {
      view_name: VIEW,
      ddl_source: VIEW_DDL,
      activate: true,
    });
    if (!viewUpdated.ok || viewUpdated.data?.activated !== true) {
      // Without an ACTIVE view there is nothing for a DCL to grant on, so the
      // DCL assertions below would fail for a reason unrelated to DCL. Say so
      // loudly rather than letting it look like a DCL defect.
      logger?.warn(
        `PREREQUISITE FAILED — view ${VIEW} is not active: ${JSON.stringify(viewUpdated)}`,
      );
    }
    logger?.info(`view update: ${JSON.stringify(viewUpdated).slice(0, 400)}`);
  }, getTimeout('long'));

  afterAll(async () => {
    if (!enabled) return;
    for (const name of [DCL, DCL_BAD]) {
      await call(handleDeleteAccessControl, ctx, {
        access_control_name: name,
      });
    }
    await call(handleDeleteView, ctx, { view_name: VIEW });
  }, getTimeout('long'));

  it(
    'creates a DCL with source, activates it, and the ROLE is really in ADT',
    async () => {
      if (!enabled) {
        logger?.warn('skipped — no connection');
        return;
      }

      // An XML metacharacter in the description is deliberate: the dep builds
      // the create payload with "no escaping", which is the reproduced cause of
      // the blanket CreateFunctionGroup 400. This must NOT fail.
      const created = await call(handleCreateAccessControl, ctx, {
        access_control_name: DCL,
        package_name: PKG,
        description: 'Auth for A & B "quoted" <tag>',
        source_code: dclSource('MCP DCL integration test'),
      });
      logger?.info(`dcl create: ${JSON.stringify(created).slice(0, 800)}`);
      expect(created.ok).toBe(true);
      // SAP's verdict, not an echo of the activate flag we passed.
      expect(created.data.activated).toBe(true);
      expect(created.data.source_written).toBe(true);

      // GROUND TRUTH: straight from ADT, bypassing the handler layer entirely.
      const raw = await readDclRaw(DCL);
      logger?.info(`dcl readback source: ${raw.source.slice(0, 400)}`);
      expect(raw.metadata).toContain('adtcore:type="DCLS/DL"');
      expect(raw.metadata).toContain('adtcore:version="active"');
      expect(raw.source).toContain(`define role ${DCL}`);
      expect(raw.source).toContain(`grant select on ${VIEW}`);
      expect(raw.source).toContain('pfcg_auth');
    },
    getTimeout('long'),
  );

  it(
    'updates the DCL source and the change is visible in ADT',
    async () => {
      if (!enabled) {
        logger?.warn('skipped — no connection');
        return;
      }
      const marker = 'MCP DCL updated label';
      const updated = await call(handleUpdateAccessControl, ctx, {
        access_control_name: DCL,
        source_code: dclSource(marker),
      });
      logger?.info(`dcl update: ${JSON.stringify(updated).slice(0, 600)}`);
      expect(updated.ok).toBe(true);
      expect(updated.data.activated).toBe(true);

      const raw = await readDclRaw(DCL);
      expect(raw.source).toContain(marker);

      // The read tool must agree with the raw read.
      const read = await call(handleGetAccessControl, ctx, {
        access_control_name: DCL,
      });
      expect(read.ok).toBe(true);
      expect(read.data.source).toContain(marker);
    },
    getTimeout('long'),
  );

  it(
    'does NOT report success when the granted entity does not exist',
    async () => {
      if (!enabled) {
        logger?.warn('skipped — no connection');
        return;
      }
      await call(handleDeleteAccessControl, ctx, {
        access_control_name: DCL_BAD,
      });

      const badSource = `@EndUserText.label: 'MCP itest - deliberately broken'
@MappingRole: true
define role ${DCL_BAD} {
  grant select on ZMCP_NO_SUCH_ENTITY_AT_ALL
    where ( Carrid ) = aspect pfcg_auth( S_CARRID, CARRID, ACTVT = '03' );
}`;

      const result = await call(handleCreateAccessControl, ctx, {
        access_control_name: DCL_BAD,
        package_name: PKG,
        description: 'MCP itest - broken grant',
        source_code: badSource,
      });
      logger?.info(`dcl bad create: ${JSON.stringify(result).slice(0, 800)}`);

      // The whole point: a refused activation must surface as a failure, never
      // as activated:true.
      if (result.ok) {
        expect(result.data.activated).not.toBe(true);
      } else {
        expect(result.error).toMatch(
          /ACTIVATION FAILED|not activated|does not exist|not exist|unknown/i,
        );
      }
    },
    getTimeout('long'),
  );

  it(
    'deletes the DCL and it is really gone',
    async () => {
      if (!enabled) {
        logger?.warn('skipped — no connection');
        return;
      }
      const deleted = await call(handleDeleteAccessControl, ctx, {
        access_control_name: DCL,
      });
      logger?.info(`dcl delete: ${JSON.stringify(deleted).slice(0, 600)}`);
      expect(deleted.ok).toBe(true);
      expect(deleted.data.success).toBe(true);

      // Ground truth: the object URI must now 404.
      await expect(readDclRaw(DCL)).rejects.toBeDefined();
    },
    getTimeout('long'),
  );
});
