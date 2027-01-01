// Explicit local Redis + Postgres acceptance; ordinary unit/DB suites do not require Redis.
const dbConfig = require('./jest.db.config.cjs');

module.exports = {
  ...dbConfig,
  testMatch: ['<rootDir>/__tests__/db/admissionBudget.redis.ts'],
};
