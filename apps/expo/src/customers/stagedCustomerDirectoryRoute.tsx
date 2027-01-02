import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

import { CustomerDirectoryRoute } from './customerDirectoryRoute';
import { CustomerFeatureWriteAdmission } from './customerFeatureWriteAdmission';

/** Staged only: the production route never supplies this admission. No fallback to an ordinary
 * writer when the caller's proof is absent or retired. Reads remain available. */
export function StagedCustomerDirectoryRoute({
  admission = null,
}: {
  admission?: CapabilityConnectionProof | null;
}) {
  return (
    <CustomerFeatureWriteAdmission.Provider value={admission}>
      <CustomerDirectoryRoute />
    </CustomerFeatureWriteAdmission.Provider>
  );
}
