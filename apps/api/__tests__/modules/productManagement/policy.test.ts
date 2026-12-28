import { WorkspaceRole } from '@repo/contracts';

import {
  denyCatalogWrites,
  interimCatalogWritePolicy,
} from '../../../src/modules/productManagement/policy';

describe('catalog write policies', () => {
  it('denies every role by default', () => {
    for (const role of Object.values(WorkspaceRole)) {
      expect(denyCatalogWrites(role)).toBe(false);
    }
  });

  it('lets only the roles that may override prices write the catalog', () => {
    expect(interimCatalogWritePolicy(WorkspaceRole.OWNER)).toBe(true);
    expect(interimCatalogWritePolicy(WorkspaceRole.ADMIN)).toBe(true);
    expect(interimCatalogWritePolicy(WorkspaceRole.MODERATOR)).toBe(false);
    expect(interimCatalogWritePolicy(WorkspaceRole.AGENT)).toBe(false);
  });
});
