import { createRequestAuthenticator, hasOrganizationRole } from '../lib/server/request-auth';

const membership = {
  organizationId: 'org-1',
  role: 'owner',
  isSuperAdmin: false,
};

function request(headers: Record<string, string> = {}) {
  return new Request('http://localhost/api/objectives', { headers });
}

describe('trusted API request identity', () => {
  test('limits organization writes to known operator roles', () => {
    expect(hasOrganizationRole({ role: 'owner' })).toBe(true);
    expect(hasOrganizationRole({ role: 'operator' })).toBe(true);
    expect(hasOrganizationRole({ role: 'analyst' })).toBe(false);
    expect(hasOrganizationRole({ role: 'viewer' })).toBe(false);
    expect(hasOrganizationRole({ role: 'future_role' })).toBe(false);
  });

  test('rejects absent and malformed bearer credentials before looking up identity', async () => {
    const verifyAccessToken = jest.fn(async () => ({ id: 'user-1' }));
    const auth = createRequestAuthenticator({
      verifyAccessToken,
      findMembership: async () => membership,
    });

    const absent = await auth(request());
    const malformed = await auth(request({ authorization: 'Basic abc' }));
    expect(absent.ok).toBe(false);
    expect(malformed.ok).toBe(false);
    expect(verifyAccessToken).not.toHaveBeenCalled();
  });

  test('uses the verified user and profile membership, not caller identity headers', async () => {
    const auth = createRequestAuthenticator({
      verifyAccessToken: async (token) => token === 'valid-token' ? { id: 'verified-user' } : null,
      findMembership: async (userId) => userId === 'verified-user' ? membership : null,
    });

    const result = await auth(request({
      authorization: 'Bearer valid-token',
      'x-user-id': 'attacker-chosen-user',
    }));

    expect(result).toEqual({ ok: true, context: { userId: 'verified-user', ...membership } });
  });

  test('allows a matching legacy org header but rejects a cross-organization override', async () => {
    const auth = createRequestAuthenticator({
      verifyAccessToken: async () => ({ id: 'user-1' }),
      findMembership: async () => membership,
    });

    const matchingOrganization = await auth(request({ authorization: 'Bearer valid', 'x-organization-id': 'org-1' }));
    expect(matchingOrganization.ok).toBe(true);
    expect(await auth(request({ authorization: 'Bearer valid', 'x-organization-id': 'org-2' }))).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  test('rejects invalid tokens and authenticated users without a profile membership', async () => {
    const invalidToken = createRequestAuthenticator({
      verifyAccessToken: async () => null,
      findMembership: async () => membership,
    });
    const noMembership = createRequestAuthenticator({
      verifyAccessToken: async () => ({ id: 'user-2' }),
      findMembership: async () => null,
    });

    expect(await invalidToken(request({ authorization: 'Bearer bad' }))).toMatchObject({ ok: false, status: 401 });
    expect(await noMembership(request({ authorization: 'Bearer valid' }))).toMatchObject({ ok: false, status: 403 });
  });

  test('fails closed with service unavailable when identity or membership services fail', async () => {
    const auth = createRequestAuthenticator({
      verifyAccessToken: async () => { throw new Error('network failure'); },
      findMembership: async () => membership,
    });

    expect(await auth(request({ authorization: 'Bearer valid' }))).toMatchObject({ ok: false, status: 503 });
  });
});
