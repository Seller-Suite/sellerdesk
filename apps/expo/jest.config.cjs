module.exports = {
  preset: 'jest-expo',
  testTimeout: 15000,
  watchman: false,
  testEnvironment: 'node',
  testMatch: ['<rootDir>/__tests__/**/*.test.{ts,tsx}'],
  moduleNameMapper: {
    // App stylesheet imports (@/ alias or relative) resolve to an empty module in Jest. Scoped to app paths so
    // package stylesheets such as tailwindcss/theme.css still resolve for tests that compile CSS. Must precede the @/ mapper.
    '^@/global\\.css$': '<rootDir>/__tests__/utils/cssStub.ts',
    '^@/.+\\.css$': '<rootDir>/__tests__/utils/cssStub.ts',
    '^\\.{1,2}/.+\\.css$': '<rootDir>/__tests__/utils/cssStub.ts',
    '^@/(.*)$': '<rootDir>/src/$1',
  },
  collectCoverageFrom: [
    'src/**/*.{ts,tsx}',
    '!src/**/*.test.{ts,tsx}',
    '!src/**/index.ts',
    '!src/app/**',
  ],
  coverageDirectory: 'coverage',
  coverageThreshold: {
    global: {
      branches: 90,
      functions: 90,
      lines: 90,
      statements: 90,
    },
  },
  transformIgnorePatterns: [
    'node_modules/(?!(.pnpm|(jest-)?react-native|@gluestack-ui/|@react-native(-community)?|expo(nent)?|@expo(nent)?/.*|react-navigation|@react-navigation/.*|standard-navigation|decode-uri-component|nativewind))',
  ],
};
