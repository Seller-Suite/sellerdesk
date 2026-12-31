import { apiErrorSchema } from '@repo/contracts';

/** Optional details carried by the error envelope alongside the code and message. */
type ApiErrorDetails = {
  retryAfterSeconds?: number;
  fields?: Record<string, unknown>;
};

/** Error thrown for a non-success API response, carrying the server's stable code and any retry or field details. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryAfterSeconds?: number;
  readonly fields?: Record<string, unknown>;

  /** Creates the error from the HTTP status, the envelope code and message, and any optional details. */
  constructor(status: number, code: string, message: string, details: ApiErrorDetails = {}) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = details.retryAfterSeconds;
    this.fields = details.fields;
  }
}

type ErrorResponse = {
  status: number;
  json(): Promise<unknown>;
};

/** Reads the shared error envelope from a failed response; a body outside that envelope becomes an unknown_error ApiError. */
export async function toApiError(response: ErrorResponse): Promise<ApiError> {
  let body: unknown;
  try {
    body = await response.json();
  } catch (error) {
    // Even if an aborted body cannot be read, a concrete access-refusal status
    // remains authoritative to the caller's scope latch. Other aborted reads are cancellation.
    const refusal = response.status === 401 || response.status === 403 || response.status === 404;
    if (
      !refusal &&
      typeof error === 'object' &&
      error !== null &&
      'name' in error &&
      error.name === 'AbortError'
    ) {
      throw error;
    }
    body = null;
  }
  const parsed = apiErrorSchema.safeParse(body);

  if (parsed.success) {
    const { code, message, retryAfterSeconds, fields } = parsed.data.error;
    return new ApiError(response.status, code, message, { retryAfterSeconds, fields });
  }

  return new ApiError(response.status, 'unknown_error', 'Request failed');
}
