import { createContext } from 'react';

import type { CapabilityConnectionProof } from '@/workspaces/hooks/useWorkspaceWriteCapabilities';

/** Explicit staged admission, not API permissions or a production gate. Positive generations
 * must retire synchronously; the server independently enforces the write gate and CAS. */
export const CustomerFeatureWriteAdmission = createContext<CapabilityConnectionProof | null>(null);
