module.exports = {
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/*.test.ts'],
  testPathIgnorePatterns: ['/node_modules/', '<rootDir>/TatkalPro/', '<rootDir>/Ocean-1.0.4/', '<rootDir>/RANGER_BETAA/'],
  modulePathIgnorePatterns: ['<rootDir>/TatkalPro/', '<rootDir>/Ocean-1.0.4/', '<rootDir>/RANGER_BETAA/'],
};
