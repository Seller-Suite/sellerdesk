const fs = require('node:fs');
const path = require('node:path');

const baseConfig = require('./jest.config.cjs');

// Loads apps/api/.env so TEST_DATABASE_URL is picked up; variables already in the shell win.
const envFilePath = path.join(__dirname, '.env');
if (fs.existsSync(envFilePath)) {
  process.loadEnvFile(envFilePath);
}

// Runs only the real-Postgres tests. It needs TEST_DATABASE_URL (a local Postgres) and enforces no coverage threshold.
module.exports = {
  ...baseConfig,
  testMatch: ['<rootDir>/__tests__/db/**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/'],
  coverageThreshold: undefined,
  testTimeout: 60000,
};
