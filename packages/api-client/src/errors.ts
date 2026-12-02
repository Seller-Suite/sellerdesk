import { apiErrorSchema } from '@repo/contracts';

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

type ErrorResponse = {
  status: number;
  json(): Promise<unknown>;
};

export async function toApiError(response: ErrorResponse): Promise<ApiError> {
  const body = await response.json().catch(() => null);
  const parsed = apiErrorSchema.safeParse(body);

  if (parsed.success) {
    return new ApiError(response.status, parsed.data.error.code, parsed.data.error.message);
  }

  return new ApiError(response.status, 'unknown_error', 'Request failed');
}
