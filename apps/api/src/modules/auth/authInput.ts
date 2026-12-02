import {
  authEmailSchema,
  createUserSchema,
  newPasswordSchema,
  signupSchema,
  socialProviders,
  usernameSchema,
} from '@repo/contracts';
import { z } from 'zod';

import { authErrorCode } from './constants';

const loginPassword = z.string().min(1).max(128);
const socialInput = z.object({
  provider: z.enum(socialProviders),
  callbackURL: z.string().max(2048).optional(),
  errorCallbackURL: z.string().max(2048).optional(),
});

const inputs: Record<string, z.ZodType<object>> = {
  '/sign-up/email': signupSchema,
  '/sign-in/email': authEmailSchema.extend({
    password: loginPassword,
    rememberMe: z.boolean().optional(),
  }),
  '/sign-in/username': z.object({
    username: usernameSchema,
    password: loginPassword,
    rememberMe: z.boolean().optional(),
  }),
  '/sign-in/social': socialInput,
  '/link-social': socialInput,
  '/send-verification-email': authEmailSchema,
  '/request-password-reset': authEmailSchema,
  '/reset-password': z.object({
    token: z.string().min(1).max(256),
    newPassword: newPasswordSchema,
  }),
  '/change-password': z.object({
    currentPassword: loginPassword,
    newPassword: newPasswordSchema,
    revokeOtherSessions: z.boolean().optional(),
  }),
  '/update-user': createUserSchema.pick({ name: true }),
};

export function createAuthInputHandler(
  handler: (request: Request) => Promise<Response>,
  { webOrigin, mailEnabled }: { webOrigin: string; mailEnabled: boolean }
) {
  return async (request: Request) => {
    const path = new URL(request.url).pathname.slice('/api/auth'.length).replace(/\/+$/, '');
    const schema = Object.hasOwn(inputs, path) ? inputs[path] : undefined;
    if (request.method !== 'POST' || !schema) {
      return handler(request);
    }

    if (
      !mailEnabled &&
      ['/sign-up/email', '/send-verification-email', '/request-password-reset'].includes(path)
    ) {
      return Response.json(
        {
          code: authErrorCode.EMAIL_UNAVAILABLE,
          message: 'Account email is unavailable right now.',
        },
        { status: 503 }
      );
    }

    const body = await request.json().catch(() => null);
    const validated = schema.safeParse(body);
    if (!validated.success) {
      return Response.json(
        {
          code: authErrorCode.VALIDATION_ERROR,
          message: validated.error.issues[0]?.message ?? 'Invalid input.',
        },
        { status: 400 }
      );
    }

    const data = {
      ...validated.data,
      ...(path === '/request-password-reset' && {
        redirectTo: new URL('/reset-password', webOrigin).href,
      }),
      ...((path === '/sign-up/email' || path === '/send-verification-email') && {
        callbackURL: new URL('/auth?verified=1', webOrigin).href,
      }),
    };

    const headers = new Headers(request.headers);
    headers.set('Content-Type', 'application/json');
    headers.delete('Content-Length');
    return handler(
      new Request(request.url, { method: request.method, body: JSON.stringify(data), headers })
    );
  };
}
