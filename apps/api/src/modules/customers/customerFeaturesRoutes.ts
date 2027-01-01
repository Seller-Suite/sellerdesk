import type { Database } from '@repo/database';
import { Hono } from 'hono';

import type {
  SessionUserReader,
  WorkspaceContext,
  WorkspaceMembershipFinder,
} from '../../middleware/types';
import { createCustomerNotesRoutes } from '../customerNotes/routes';
import { readCustomerNotes, verifyCustomerNotesScope } from '../customerNotes/readCustomerNotes';
import { createCustomerTagsRoutes } from '../customerTags/routes';
import { readCustomerProfile, updateCustomerProfile } from './customerProfileEdit';
import { createCustomerProfileEditRoutes } from './customerProfileEditRoutes';

type Dependencies = {
  db: Database;
  getSessionUser: SessionUserReader;
  findMembership: WorkspaceMembershipFinder;
  writesEnabled?: boolean;
};

/** Actor-bound customer reads; profile and tag changes remain default-off. */
export function createCustomerFeaturesRoutes({
  db,
  getSessionUser,
  findMembership,
  writesEnabled = false,
}: Dependencies) {
  const scope = { getSessionUser, findMembership };
  return new Hono<WorkspaceContext>()
    .route(
      '/',
      createCustomerProfileEditRoutes({
        ...scope,
        writesEnabled,
        readProfile: (command) => readCustomerProfile(db, command),
        updateProfile: (command) => updateCustomerProfile(db, command),
      })
    )
    .route('/', createCustomerTagsRoutes({ ...scope, db, writesEnabled }))
    .route(
      '/',
      createCustomerNotesRoutes({
        ...scope,
        readNotes: (command) => readCustomerNotes(db, command),
        verifyScope: (command) => verifyCustomerNotesScope(db, command),
      })
    );
}
