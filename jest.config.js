module.exports = {
  // Separate projects for unit and e2e tests
  projects: (() => {
    const projects = [
    {
      displayName: 'unit',
      testMatch: [
        '<rootDir>/src/**/*.spec.ts',
        '<rootDir>/test/unit/**/*.spec.ts',
        '<rootDir>/test/security/**/*.spec.ts',
        '<rootDir>/test/auth/**/*.spec.ts',
        '<rootDir>/test/envelope-encryption.service.spec.ts',
        '<rootDir>/test/kek-rotation.service.spec.ts',
        '<rootDir>/test/rate-limiting.spec.ts',
      ],
      moduleFileExtensions: ['ts', 'js', 'json'],
      rootDir: '.',
      transform: {
        '^.+\\.(t|j)s$': 'ts-jest',
      },
      collectCoverageFrom: [
        'src/**/*.(t|j)s',
        '!src/**/*.module.ts',
        '!src/**/*.entity.ts',
        '!src/**/*.dto.ts',
        '!src/**/*.interface.ts',
        '!src/**/*.enum.ts',
        '!src/**/*.constant.ts',
        '!src/main.ts',
        '!src/migrations/**',
        '!src/**/index.ts',
      ],
      coverageDirectory: './coverage/unit',
      coveragePathIgnorePatterns: [
        '/node_modules/',
        '/dist/',
        '/test/',
        '.e2e-spec.ts$',
      ],
      testEnvironment: 'node',
      moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^@test/(.*)$': '<rootDir>/test/$1',
        '^uuid$': 'uuid',
        '^@nestjs/bullmq$': '<rootDir>/test/__mocks__/@nestjs/bullmq.js',
        '^ipfs-http-client$': '<rootDir>/test/__mocks__/ipfs-http-client.js',
        '^bull$': '<rootDir>/test/__mocks__/bull.js',
        '^@nestjs-modules/mailer$': '<rootDir>/test/__mocks__/@nestjs-modules/mailer.js',
      },
      setupFilesAfterEnv: ['<rootDir>/test/setup-unit.ts'],
      globals: {
        'ts-jest': {
          isolatedModules: true,
        },
      },
    },
    {
      displayName: 'integration',
      testMatch: [
        '<rootDir>/test/integration/**/*.spec.ts',
        '<rootDir>/test/stellar.integration.spec.ts',
      ],
      moduleFileExtensions: ['ts', 'js', 'json'],
      rootDir: '.',
      transform: {
        '^.+\\.(t|j)s$': 'ts-jest',
      },
      testEnvironment: 'node',
      moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^@test/(.*)$': '<rootDir>/test/$1',
        '^uuid$': 'uuid',
        '^@nestjs/bullmq$': '<rootDir>/test/__mocks__/@nestjs/bullmq.js',
        '^ipfs-http-client$': '<rootDir>/test/__mocks__/ipfs-http-client.js',
        '^bull$': '<rootDir>/test/__mocks__/bull.js',
        '^@nestjs-modules/mailer$': '<rootDir>/test/__mocks__/@nestjs-modules/mailer.js',
      },
      setupFilesAfterEnv: ['<rootDir>/test/setup-unit.ts'],
      globals: {
        'ts-jest': {
          isolatedModules: true,
        },
      },
    },
    {
      displayName: 'database',
      testMatch: [
        '<rootDir>/test/migrations/**/*.spec.ts',
        '<rootDir>/test/performance/**/*.spec.ts',
      ],
      moduleFileExtensions: ['ts', 'js', 'json'],
      rootDir: '.',
      transform: {
        '^.+\\.(t|j)s$': 'ts-jest',
      },
      testEnvironment: 'node',
      moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^@test/(.*)$': '<rootDir>/test/$1',
      },
      globals: {
        'ts-jest': {
          isolatedModules: true,
        },
      },
      testTimeout: 60000,
    },
    {
      displayName: 'compliance',
      testMatch: ['<rootDir>/test/compliance/**/*.spec.ts'],
      moduleFileExtensions: ['ts', 'js', 'json'],
      rootDir: '.',
      transform: {
        '^.+\\.(t|j)s$': 'ts-jest',
      },
      testEnvironment: 'node',
      moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^@test/(.*)$': '<rootDir>/test/$1',
      },
      setupFilesAfterEnv: ['<rootDir>/test/setup-unit.ts'],
      globals: {
        'ts-jest': {
          isolatedModules: true,
        },
      },
    },
    {
      displayName: 'e2e',
      testMatch: ['<rootDir>/test/**/*.e2e-spec.ts'],
      moduleFileExtensions: ['ts', 'js', 'json'],
      rootDir: '.',
      transform: {
        '^.+\\.(t|j)s$': 'ts-jest',
      },
      testEnvironment: 'node',
      moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^@test/(.*)$': '<rootDir>/test/$1',
      },
      setupFilesAfterEnv: ['<rootDir>/test/setup-e2e.ts'],
      globalSetup: '<rootDir>/test/global-setup.ts',
      globalTeardown: '<rootDir>/test/global-teardown.ts',
      testTimeout: 60000,
      // Disable ts-jest type diagnostics for e2e — type correctness is validated
      // by `tsc --noEmit` in CI. Without this, pre-existing TS errors in src/
      // prevent all e2e suites from compiling.
      globals: {
        'ts-jest': {
          diagnostics: false,
        },
      },
    },
    {
      // Orphan specs that previously matched no project (issue #1283).
      // Covers test/unit, test/security, test/auth and the top-level service
      // specs (envelope-encryption, kek-rotation, rate-limiting).
      displayName: 'hs-unit',
      testMatch: [
        '<rootDir>/test/unit/**/*.spec.ts',
        '<rootDir>/test/security/**/*.spec.ts',
        '<rootDir>/test/auth/**/*.spec.ts',
        '<rootDir>/test/envelope-encryption.service.spec.ts',
        '<rootDir>/test/kek-rotation.service.spec.ts',
        '<rootDir>/test/rate-limiting.spec.ts',
      ],
      moduleFileExtensions: ['js', 'json', 'ts'],
      rootDir: '.',
      transform: {
        '^.+\\.(t|j)s$': 'ts-jest',
      },
      testEnvironment: 'node',
      moduleNameMapper: {
        '^@/(.*)$': '<rootDir>/src/$1',
        '^@test/(.*)$': '<rootDir>/test/$1',
        '^uuid$': 'uuid',
        '^@nestjs/bullmq$': '<rootDir>/test/__mocks__/@nestjs/bullmq.js',
        '^ipfs-http-client$': '<rootDir>/test/__mocks__/ipfs-http-client.js',
        '^bull$': '<rootDir>/test/__mocks__/bull.js',
        '^@nestjs-modules/mailer$': '<rootDir>/test/__mocks__/@nestjs-modules/mailer.js',
      },
      setupFilesAfterEnv: ['<rootDir>/test/setup-unit.ts'],
      globals: {
        'ts-jest': {
          isolatedModules: true,
        },
      },
    },
    ];

    // Infrastructure-dependent specs (Postgres / live Redis / Stellar RPC).
    // Disabled by default; opt in with RUN_INTEGRATION=1 so they don't break
    // unit CI (issue #1283). They require external services that are not
    // available in the standard test runner.
    if (process.env.RUN_INTEGRATION === '1') {
      projects.push({
        displayName: 'integration',
        testMatch: [
          '<rootDir>/test/integration/**/*.spec.ts',
          '<rootDir>/test/migrations/**/*.spec.ts',
          '<rootDir>/test/stellar.integration.spec.ts',
        ],
        moduleFileExtensions: ['js', 'json', 'ts'],
        rootDir: '.',
        transform: {
          '^.+\\.(t|j)s$': 'ts-jest',
        },
        testEnvironment: 'node',
        moduleNameMapper: {
          '^@/(.*)$': '<rootDir>/src/$1',
          '^@test/(.*)$': '<rootDir>/test/$1',
          '^uuid$': 'uuid',
          '^@nestjs/bullmq$': '<rootDir>/test/__mocks__/@nestjs/bullmq.js',
          '^ipfs-http-client$': '<rootDir>/test/__mocks__/ipfs-http-client.js',
          '^bull$': '<rootDir>/test/__mocks__/bull.js',
          '^@nestjs-modules/mailer$': '<rootDir>/test/__mocks__/@nestjs-modules/mailer.js',
        },
        setupFilesAfterEnv: ['<rootDir>/test/setup-unit.ts'],
        testTimeout: 60000,
        globals: {
          'ts-jest': {
            isolatedModules: true,
          },
        },
      });
    }

    return projects;
  })(),
  // Global coverage thresholds
  coverageThreshold: {
    global: {
      statements: 80,
      branches: 75,
      functions: 80,
      lines: 80,
    },
    // Higher thresholds for critical medical modules
    './src/patients/**/*.ts': {
      statements: 85,
      branches: 80,
      functions: 85,
      lines: 85,
    },
    './src/medical-records/**/*.ts': {
      statements: 85,
      branches: 80,
      functions: 85,
      lines: 85,
    },
    './src/records/**/*.ts': {
      statements: 85,
      branches: 80,
      functions: 85,
      lines: 85,
    },
    './src/audit/**/*.ts': {
      statements: 90,
      branches: 85,
      functions: 90,
      lines: 90,
    },
  },
};
