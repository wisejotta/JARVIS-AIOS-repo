import { GET as activityGet } from '../app/api/activity/route';
import { GET as adminGet, POST as adminPost } from '../app/api/admin/action/route';
import { GET as agentsGet } from '../app/api/agents/route';
import { GET as approvalsGet } from '../app/api/approvals/route';
import { POST as resolveApproval } from '../app/api/approvals/[id]/resolve/route';
import { GET as collaborationGet } from '../app/api/collaboration/route';
import { GET as escalationsGet } from '../app/api/escalations/route';
import { POST as resolveEscalation } from '../app/api/escalations/[id]/resolve/route';
import { GET as objectivesGet, POST as objectivesPost } from '../app/api/objectives/route';

const unauthenticated = () => new Request('http://localhost/api/test', { method: 'POST' });

describe('API route authentication boundary', () => {
  test('every exported API method rejects a request without a bearer token', async () => {
    const responses = await Promise.all([
      activityGet(unauthenticated()),
      adminGet(unauthenticated()),
      adminPost(unauthenticated()),
      agentsGet(unauthenticated()),
      approvalsGet(unauthenticated()),
      resolveApproval(unauthenticated(), { params: { id: 'approval-1' } }),
      collaborationGet(unauthenticated()),
      escalationsGet(unauthenticated()),
      resolveEscalation(unauthenticated(), { params: { id: 'escalation-1' } }),
      objectivesGet(unauthenticated()),
      objectivesPost(unauthenticated()),
    ]);

    expect(responses.map((response) => response.status)).toEqual(responses.map(() => 401));
  });
});
