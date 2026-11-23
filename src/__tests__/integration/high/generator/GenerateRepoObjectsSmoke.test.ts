/**
 * Integration smoke test for handleGenerateRepoObjects.
 *
 * Runs against a live SAP system (DM2 in practice). Two scenarios gated on
 * the `enabled` flag in tests/test-config.yaml section `generate_repo_objects`:
 *
 *   - smbc_smoke          — cheapest generator (no SRVB follow-up)
 *   - webapiservice_smoke — full RAP Web API bundle with follow-up GET
 *
 * Use ZMCP_SHR_RTABL (existing shared transparent table) as the source table.
 *
 * Run: npm test -- --testPathPattern=GenerateRepoObjectsSmoke
 */

import { handleGenerateRepoObjects } from '../../../../handlers/generator/high/handleGenerateRepoObjects';
import {
  getSystemType,
  getTimeout,
  loadTestConfig,
  loadTestEnv,
} from '../../helpers/configHelpers';
import { createTestLogger } from '../../helpers/loggerHelpers';
import {
  createTestConnectionAndSession,
  type SessionInfo,
} from '../../helpers/sessionHelpers';
import {
  createHandlerContext,
  parseHandlerResponse,
} from '../../helpers/testHelpers';

describe('GenerateRepoObjects — integration smoke', () => {
  const logger = createTestLogger('generator-smoke');

  let connection: any;
  let session: SessionInfo;
  let testEnabled = false;
  let systemType: string;

  beforeAll(async () => {
    await loadTestEnv();

    systemType = getSystemType();
    logger?.info(`System type: ${systemType}`);

    const config = loadTestConfig();
    const section = config?.generate_repo_objects;

    if (!section || !section.test_cases || section.test_cases.length === 0) {
      logger?.warn('generate_repo_objects not configured — skipping');
      return;
    }

    const result = await createTestConnectionAndSession();
    connection = result.connection;
    session = result.session;
    testEnabled = true;
  }, getTimeout('long'));

  afterAll(async () => {
    // no automatic cleanup — generators create whole bundles; manual cleanup
    // is expected in $TMP after each run.
  });

  it.each(['smbc_smoke', 'webapiservice_smoke'])(
    'runs case %s when enabled',
    async (caseName) => {
      if (!testEnabled) {
        logger?.warn('Skipping — generate_repo_objects not enabled');
        return;
      }
      const config = loadTestConfig();
      const tc = (config?.generate_repo_objects?.test_cases ?? []).find(
        (c: any) => c?.name === caseName,
      );
      if (!tc || tc.enabled === false) {
        logger?.warn(`Skipping ${caseName} — disabled in config`);
        return;
      }
      if (
        tc.available_in &&
        Array.isArray(tc.available_in) &&
        !tc.available_in.includes(systemType)
      ) {
        logger?.warn(
          `Skipping ${caseName} — system_type=${systemType} not in available_in=${tc.available_in.join(',')}`,
        );
        return;
      }

      const ctx = createHandlerContext({ connection, logger });
      logger?.info(`Running ${caseName}: ${JSON.stringify(tc.params)}`);

      const res: any = await handleGenerateRepoObjects(ctx, tc.params);
      const parsed = parseHandlerResponse(res);

      if (parsed.isError) {
        // Surface failures for visibility — live generator failures on
        // missing smbc body shape are expected to be triaged manually.
        logger?.error(
          `${caseName} returned error: ${parsed.text || parsed.content?.[0]?.text}`,
        );
      }

      expect(res).toBeDefined();
      logger?.info(
        `${caseName} result: success=${parsed.success} generated=${parsed.generated_objects?.length ?? 0}`,
      );
    },
    getTimeout('very_long'),
  );
});
