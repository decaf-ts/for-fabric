const conf = require("./jest.config.cjs");

const config = {
  ...conf,
  testPathIgnorePatterns: [
    ...((conf.testPathIgnorePatterns || [])),
    "/deployment/",
  ],
  collectCoverage: true,
  coverageDirectory: "./workdocs/reports/coverage-e2e",
  coverageReporters: ["text", "lcov", "json-summary"],
  collectCoverageFrom: [
    "src/**/*.{js,jsx,ts,tsx}",
    // CLI entrypoints and build tooling are outside the deployed runtime surface
    "!src/bin/**/*",
    "!src/cli-module.ts",
    "!src/cli-utils.ts",
    // Deployed contract code runs inside Fabric peer/chaincode containers, not
    // in the Jest process against the booted network.
    "!src/contract/**/*",
    "!src/contracts/**/*",
  ],
  coverageThreshold: {
    global: {
      branches: 65,
      functions: 80,
      lines: 80,
      statements: 80,
    },
  },
};

module.exports = config;
