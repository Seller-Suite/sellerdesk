import { AUTH_ROUTES } from '@/auth/constants';

import { nodeFileSystem, nodePath } from '../utils/nodeCore';

// Jest provides __dirname at runtime; it is declared here because apps/expo has no Node typings.
declare const __dirname: string;

const AUTH_GROUP_DIRECTORY = nodePath.join(__dirname, '..', '..', 'src', 'app', '(auth)');
const LAYOUT_FILE = '_layout.tsx';

// Lists the screen file names in the (auth) route group, excluding its layout.
function readAuthScreenFiles(): string[] {
  return nodeFileSystem
    .readdirSync(AUTH_GROUP_DIRECTORY, { withFileTypes: true })
    .filter((entry) => !entry.isDirectory() && entry.name !== LAYOUT_FILE)
    .map((entry) => entry.name)
    .sort();
}

describe('auth route table', () => {
  const authRoutes = Object.entries(AUTH_ROUTES).filter(([name]) => name !== 'WORKSPACE_HOME');

  it.each(authRoutes)('maps %s to a screen file in the auth route group', (_name, routePath) => {
    expect(readAuthScreenFiles()).toContain(`${routePath.slice(1)}.tsx`);
  });

  it('keeps legacy auth links as redirects', () => {
    const routedFiles = authRoutes.map(([, routePath]) => `${routePath.slice(1)}.tsx`).sort();

    expect(readAuthScreenFiles()).toEqual(
      [
        ...routedFiles,
        'forgot-password.tsx',
        'password-updated.tsx',
        'reset-password.tsx',
        'sign-up.tsx',
        'verify-email.tsx',
        'verify-recovery-code.tsx',
      ].sort()
    );
  });
});
