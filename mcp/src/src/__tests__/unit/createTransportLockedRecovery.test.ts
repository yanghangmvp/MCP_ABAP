/**
 * Unit test for the CreateTransport post-create "locked" quirk recovery.
 *
 * CreateTransport's post-create finalize/read can race a transient CTS enqueue
 * on the freshly-allocated request number, throwing "Internal error: Request
 * <NUMBER> is locked; action canceled" even though the request WAS created.
 * handleCreateTransport recovers by extracting the number and confirming via a
 * GET; if it exists, the create is reported as success. This branch is
 * nondeterministic to trigger live, so it is covered here with mocks.
 */

// Mock the ADT client so getRequest().create() throws the "locked" error.
const mockCreate = jest.fn();
jest.mock('../../lib/clients', () => ({
  createAdtClient: () => ({
    getRequest: () => ({ create: mockCreate }),
  }),
}));

// Partially mock utils: keep the real helpers (return_response/return_error/
// McpError/ErrorCode) but stub makeAdtRequestWithTimeout (the existence GET).
const mockMakeAdt = jest.fn();
jest.mock('../../lib/utils', () => ({
  ...jest.requireActual('../../lib/utils'),
  makeAdtRequestWithTimeout: (...args: any[]) => mockMakeAdt(...args),
}));

import { handleCreateTransport } from '../../handlers/transport/high/handleCreateTransport';

const lockedError = (num: string) => {
  const err: any = new Error(
    `Internal error: Request ${num} is locked; action canceled`,
  );
  err.response = {
    status: 500,
    data: `<?xml version="1.0"?><exc:exception><message lang="EN">Internal error: Request ${num} is locked; action canceled</message></exc:exception>`,
  };
  return err;
};

const ctx = () => ({ connection: {} as any, logger: undefined }) as any;

describe('handleCreateTransport — post-create "locked" quirk recovery', () => {
  beforeEach(() => {
    mockCreate.mockReset();
    mockMakeAdt.mockReset();
  });

  it('recovers to success when the "locked" request actually exists', async () => {
    mockCreate.mockRejectedValue(lockedError('DM2K900999'));
    mockMakeAdt.mockResolvedValue({ status: 200, data: '<ok/>' }); // GET confirms

    const res: any = await handleCreateTransport(ctx(), {
      description: 'test',
      transport_type: 'workbench',
    });

    expect(res.isError).toBe(false);
    const payload = JSON.parse(res.content[0].text);
    expect(payload.success).toBe(true);
    expect(payload.transport_request).toBe('DM2K900999');
    expect(String(payload.warning)).toMatch(/locked/i);
    // The existence GET was made against the number from the error message.
    expect(mockMakeAdt).toHaveBeenCalledTimes(1);
    expect(mockMakeAdt.mock.calls[0][1]).toContain('DM2K900999');
  });

  it('surfaces the original error when the "locked" request does NOT exist', async () => {
    mockCreate.mockRejectedValue(lockedError('DM2K900998'));
    mockMakeAdt.mockRejectedValue(new Error('404 not found')); // GET fails → no recovery

    await expect(
      handleCreateTransport(ctx(), {
        description: 'test',
        transport_type: 'workbench',
      }),
    ).rejects.toThrow(/Failed to create transport/i);
  });
});
