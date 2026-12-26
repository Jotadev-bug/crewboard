import js from '@eslint/js';
import prettier from 'eslint-config-prettier';
import { defineConfig, globalIgnores } from 'eslint/config';
import globals from 'globals';
import tseslint from 'typescript-eslint';

const restrict = (files, group, message) => ({
  files,
  rules: { 'no-restricted-imports': ['error', { patterns: [{ group, message }] }] },
});

const persistence = ['@crewboard/database', 'drizzle-orm', 'drizzle-orm/*', 'pg', 'postgres'];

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
  restrict(
    ['packages/protocol/**', 'packages/adapter-core/**'],
    [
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
    'protocol and adapter-core must not depend on the backend, React or the database.',
  ),
  restrict(
    ['apps/web/**', 'packages/ui/**'],
    persistence,
    'The web consumes protocol DTOs, never persistence entities.',
  ),
  prettier,
);
