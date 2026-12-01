import { zValidator } from '@hono/zod-validator';
import { createUserSchema } from '@repo/contracts';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';

import { MAX_BODY_BYTES } from './constants';
import { DuplicateEmailError, type AuthService } from './authService';

export function createAuthRoutes(service: AuthService) {
  return new Hono()
    .post(
      '/',
      bodyLimit({
        maxSize: MAX_BODY_BYTES,
        onError: (c) =>
          c.json(
            { error: { code: 'payload_too_large', message: 'Request body is too large' } },
            413
          ),
      }),
      zValidator('json', createUserSchema, (result, c) => {
        if (result.success) {
          return undefined;
        }

        return c.json(
          {
            error: {
              code: 'validation_failed',
              message: 'The request body is invalid',
              fields: z.flattenError(result.error).fieldErrors,
            },
          },
          400
        );
      }),
      async (c) => {
        try {
          const user = await service.createUser(c.req.valid('json'));

          return c.json(user, 201);
        } catch (error) {
          if (error instanceof DuplicateEmailError) {
            return c.json({ error: { code: 'email_taken', message: error.message } }, 409);
          }

          throw error;
        }
      }
    )
    .get('/', async (c) => c.json({ users: await service.listUsers() }));
}
