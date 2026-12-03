import { z } from 'zod';

export const ERROR_CODES = {
  UNAUTHORIZED: 'unauthorized',
  FORBIDDEN: 'forbidden',
  INVALID_PAGE: 'invalid_page',
} as const;

export const USERS_PAGE_SIZE = 50;

const MAX_PAGE = 1_000_000;

export const USERS_PAGE_QUERY = z.object({
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
});
