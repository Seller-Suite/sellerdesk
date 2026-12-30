import type { CustomerPickerBody, CustomerPickerResponse, Permission } from '@repo/contracts';

export type CustomerPickerRequest = {
  workspaceId: string;
  memberId: string;
  userId: string;
  permissions: readonly Permission[];
  body: CustomerPickerBody;
};

export type CustomerPickerReader = (
  request: CustomerPickerRequest
) => Promise<CustomerPickerResponse>;
