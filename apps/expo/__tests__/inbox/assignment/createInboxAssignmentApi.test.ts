import { createInboxAssignmentApi } from '@/inbox/assignment/createInboxAssignmentApi';

const mockGet = jest.fn();
const mockChange = jest.fn();
const mockList = jest.fn();
jest.mock('@repo/api-client', () => ({
  ...jest.requireActual('@repo/api-client'),
  getConversationAssignment: (...args: unknown[]) => mockGet(...args),
  changeConversationAssignment: (...args: unknown[]) => mockChange(...args),
  listAssignableMembers: (...args: unknown[]) => mockList(...args),
}));

describe('createInboxAssignmentApi', () => {
  it('routes each call to the right typed client', async () => {
    const apiClient = { name: 'main' } as never;
    const assignmentClient = { name: 'assignment' } as never;
    const api = createInboxAssignmentApi(apiClient, assignmentClient);
    const scope = { workspaceId: 'w1', conversationId: 'c1' };
    const input = { assigneeMemberId: null, expectedAssignmentRevision: 0 };
    const options = { signal: new AbortController().signal };
    mockGet.mockResolvedValue('assignment');
    mockChange.mockResolvedValue('result');
    mockList.mockResolvedValue('members');

    await expect(api.getAssignment(scope, options)).resolves.toBe('assignment');
    await expect(api.changeAssignment(scope, input)).resolves.toBe('result');
    await expect(api.listAssignableMembers('w1', options)).resolves.toBe('members');

    expect(mockGet).toHaveBeenCalledWith(assignmentClient, scope, options);
    expect(mockChange).toHaveBeenCalledWith(assignmentClient, scope, input);
    expect(mockList).toHaveBeenCalledWith(apiClient, 'w1', options);
  });
});
