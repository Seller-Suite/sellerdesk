import { WorkspaceRole } from '@repo/contracts';

import {
  catalogWritePolicy,
  denyCatalogWrites,
} from '../../../src/modules/productManagement/policy';

describe('catalog write policies', () => {
  it('denies every role by default', () => {
    for (const role of Object.values(WorkspaceRole)) {
      expect(denyCatalogWrites(role)).toBe(false);
    }
  });

  it('lets only the roles holding products.write write the catalog', () => {
    expect(catalogWritePolicy(WorkspaceRole.OWNER)).toBe(true);
    expect(catalogWritePolicy(WorkspaceRole.ADMIN)).toBe(true);
    expect(catalogWritePolicy(WorkspaceRole.MODERATOR)).toBe(false);
    expect(catalogWritePolicy(WorkspaceRole.AGENT)).toBe(false);
  });
});
