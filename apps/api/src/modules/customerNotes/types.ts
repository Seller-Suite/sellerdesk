import type {
  CustomerNotesPage,
  CustomerNotesRequest,
  Permission,
  WorkspaceRole,
} from '@repo/contracts';

export type CustomerNotesScope = {
  workspaceId: string;
  customerId: string;
  memberId: string;
  userId: string;
  role: WorkspaceRole;
  permissions: readonly Permission[];
};
export type ReadCustomerNotesRequest = CustomerNotesScope & { body: CustomerNotesRequest };
export type CustomerNotesReader = (request: ReadCustomerNotesRequest) => Promise<CustomerNotesPage>;
export type CustomerNotesScopeVerifier = (scope: CustomerNotesScope) => Promise<void>;
