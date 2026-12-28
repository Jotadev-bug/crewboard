import { defineConfig } from 'vitest/config';

// e2e/ belongs to Playwright.
export default defineConfig({
  test: { include: ['{app,features,lib}/**/*.test.{ts,tsx}'] },
});
