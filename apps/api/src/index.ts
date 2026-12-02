import { createDatabase } from '@repo/database';

import { createApp } from './app';
import { parseCorsOrigins, parseEnv } from './env';
import { createUserRepository } from './modules/auth/usersRepository';

const env = parseEnv(process.env);
const { db } = createDatabase(env.DATABASE_URL);

const app = createApp({
  corsOrigins: parseCorsOrigins(env.CORS_ORIGIN),
  users: createUserRepository(db),
});

export default {
  port: env.API_PORT,
  fetch: app.fetch,
};
