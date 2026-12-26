import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

// Each area appears in exactly one block: a later block would replace the rule, not extend it.
const restrict = (files, ...patterns) => ({
  files,
  rules: { 'no-restricted-imports': ['error', { patterns }] },
});

const persistence = ['@crewboard/database', 'drizzle-orm', 'drizzle-orm/*', 'pg', 'postgres'];

const noBackendOrUi = {
  group: [
    ...persistence,
    'fastify',
    'fastify/*',
    '@fastify/*',
    'react',
    'react/*',
    'react-dom',
    'next',
    'next/*',
  ],
  message: 'protocol and adapter-core must not depend on the backend, React or the database.',
};

const noPersistence = {
  group: persistence,
  message: 'The web consumes protocol DTOs, never persistence entities.',
};

// ADR-001: only adapter-orca knows about Orca.
const noOrca = {
  group: ['@crewboard/adapter-orca', '**/adapter-orca', '**/adapter-orca/**'],
  message: 'ADR-001: protocol, api and web must not depend on the Orca adapter.',
};

// no-restricted-imports does not look at dynamic import().
const noDynamicOrca = {
  files: ['packages/protocol/**', 'apps/api/**', 'apps/web/**'],
  rules: {
    'no-restricted-syntax': [
      'error',
      { selector: 'ImportExpression[source.value=/adapter-orca/]', message: noOrca.message },
    ],
  },
};

export default defineConfig(
  globalIgnores([
    '**/dist/**',
    '**/.next/**',
    '**/.turbo/**',
    '**/coverage/**',
    '**/next-env.d.ts',
    '.claude/**',
    'docs/**',
    'packages/adapter-orca/fixtures/**',
  ]),
  js.configs.recommended,
  tseslint.configs.recommended,
  { languageOptions: { globals: globals.node } },
  restrict(['packages/protocol/**'], noBackendOrUi, noOrca),
  restrict(['packages/adapter-core/**'], noBackendOrUi),
  restrict(['apps/api/**'], noOrca),
  restrict(['apps/web/**'], noPersistence, noOrca),
  restrict(['packages/ui/**'], noPersistence),
  noDynamicOrca,
  prettier,
);
