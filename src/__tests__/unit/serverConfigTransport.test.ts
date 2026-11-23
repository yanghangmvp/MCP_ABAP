/**
 * Unit tests for ServerConfigManager transport-aware host/port selection.
 *
 * Regression guard: for transport=sse the config must pick the SSE-specific
 * defaults / flags (--sse-port / MCP_SSE_PORT, default 3001), NOT the HTTP
 * ones (default 3000). Previously parseCommandLine() always used
 * parsed.httpHost/httpPort, so --sse-port was parsed but silently dropped and
 * the SSE server came up on the HTTP port. The universal --host/--port must
 * still override for either transport.
 */

import { ServerConfigManager } from '../../lib/config/ServerConfigManager';
import { applyYamlConfigToArgs } from '../../lib/config/yamlConfig';

// Snapshot/restore process.argv + the env vars these tests touch.
const ORIGINAL_ARGV = process.argv;
const TOUCHED_ENV = [
  'MCP_TRANSPORT',
  'MCP_HTTP_PORT',
  'MCP_HTTP_HOST',
  'MCP_SSE_PORT',
  'MCP_SSE_HOST',
] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of TOUCHED_ENV) {
    savedEnv[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  process.argv = ORIGINAL_ARGV;
  for (const k of TOUCHED_ENV) {
    if (savedEnv[k] === undefined) delete process.env[k];
    else process.env[k] = savedEnv[k];
  }
});

/** Build argv as `node script ...args` and read the parsed config. */
function configFor(...args: string[]) {
  process.argv = ['node', 'launcher.js', ...args];
  return new ServerConfigManager().getConfigSync();
}

describe('ServerConfigManager transport-aware host/port', () => {
  it('uses the SSE default port (3001) for --transport=sse', () => {
    const cfg = configFor('--transport=sse');
    expect(cfg.transport).toBe('sse');
    expect(cfg.port).toBe(3001);
  });

  it('uses the HTTP default port (3000) for --transport=http', () => {
    const cfg = configFor('--transport=http');
    expect(cfg.transport).toBe('http');
    expect(cfg.port).toBe(3000);
  });

  it('honors --sse-port for SSE transport', () => {
    const cfg = configFor('--transport=sse', '--sse-port=9099');
    expect(cfg.port).toBe(9099);
  });

  it('honors MCP_SSE_PORT / MCP_SSE_HOST for SSE transport', () => {
    process.env.MCP_SSE_PORT = '9100';
    process.env.MCP_SSE_HOST = '0.0.0.0';
    const cfg = configFor('--transport=sse');
    expect(cfg.port).toBe(9100);
    expect(cfg.host).toBe('0.0.0.0');
  });

  it('lets the universal --port/--host override the SSE defaults', () => {
    const cfg = configFor('--transport=sse', '--port=7000', '--host=1.2.3.4');
    expect(cfg.port).toBe(7000);
    expect(cfg.host).toBe('1.2.3.4');
  });

  it('wires the --browser type into config', () => {
    const cfg = configFor('--transport=stdio', '--browser=firefox');
    expect(cfg.browser).toBe('firefox');
  });

  it('accepts a valid --port', () => {
    const cfg = configFor('--transport=http', '--port=8080');
    expect(cfg.port).toBe(8080);
  });

  it.each([
    'abc',
    '3000abc',
    '0',
    '70000',
    '-1',
  ])('rejects invalid --port=%s', (bad) => {
    expect(() => configFor('--transport=http', `--port=${bad}`)).toThrow(
      /Invalid --port/,
    );
  });

  it('accepts x-sap-* direct headers by default', () => {
    const cfg = configFor('--transport=http');
    expect(cfg.allowDirectSapHeaders).toBe(true);
  });

  it('disables direct headers via --no-direct-sap-headers', () => {
    const cfg = configFor('--transport=http', '--no-direct-sap-headers');
    expect(cfg.allowDirectSapHeaders).toBe(false);
  });

  it('disables direct headers via --allow-direct-sap-headers=false', () => {
    const cfg = configFor(
      '--transport=http',
      '--allow-direct-sap-headers=false',
    );
    expect(cfg.allowDirectSapHeaders).toBe(false);
  });

  it('YAML allow-direct-sap-headers:false disables direct headers', () => {
    process.argv = ['node', 'launcher.js', '--transport=http'];
    applyYamlConfigToArgs({ 'allow-direct-sap-headers': false } as any);
    const cfg = new ServerConfigManager().getConfigSync();
    expect(cfg.allowDirectSapHeaders).toBe(false);
  });

  it('YAML allow-direct-sap-headers:true keeps direct headers on', () => {
    process.argv = ['node', 'launcher.js', '--transport=http'];
    applyYamlConfigToArgs({ 'allow-direct-sap-headers': true } as any);
    const cfg = new ServerConfigManager().getConfigSync();
    expect(cfg.allowDirectSapHeaders).toBe(true);
  });

  it('CLI --no-direct-sap-headers wins over YAML true', () => {
    process.argv = [
      'node',
      'launcher.js',
      '--transport=http',
      '--no-direct-sap-headers',
    ];
    applyYamlConfigToArgs({ 'allow-direct-sap-headers': true } as any);
    const cfg = new ServerConfigManager().getConfigSync();
    expect(cfg.allowDirectSapHeaders).toBe(false);
  });
});
