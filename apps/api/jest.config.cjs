module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['<rootDir>/__tests__/**/*.test.{ts,tsx}'],
  // Real-Postgres tests run through jest.db.config.cjs (pnpm test:db) so this suite stays database-free and fast.
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/__tests__/db/'],
  // Better Auth ships only ESM, which Jest cannot load as CommonJS. JavaScript (including node_modules) is
  // compiled to CommonJS so the real auth instance can run in tests; TypeScript keeps the preset's ts-jest.
  transform: {
    '^.+\\.tsx?$': 'ts-jest',
    '^.+\\.m?jsx?$': [
      'ts-jest',
      {
        tsconfig: { allowJs: true, module: 'commonjs', esModuleInterop: true },
        diagnostics: false,
      },
    ],
  },
  transformIgnorePatterns: [],
  collectCoverageFrom: ['src/**/*.ts', '!src/**/*.test.ts', '!src/index.ts'],
  coverageDirectory: 'coverage',
  coverageThreshold: {
    global: {
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90,
    },
  },
};
