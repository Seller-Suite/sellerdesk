import type { z } from 'zod';

import type { ENV_SCHEMA } from './constants';

export type Env = z.infer<typeof ENV_SCHEMA>;
