// Fails when an installed dependency has a license outside the policy. Run: pnpm licenses:check
import { execFileSync } from 'node:child_process';
import { findViolations } from './license-policy.mjs';

// Set by pnpm when running a script. Calling it directly avoids a shell, also on Windows.
const pnpm = process.env.npm_execpath;
if (!pnpm) {
  console.error('Run this through pnpm: pnpm licenses:check');
  process.exit(2);
}
const isScript = /\.[cm]?js$/.test(pnpm);
const output = execFileSync(
  isScript ? process.execPath : pnpm,
  [...(isScript ? [pnpm] : []), 'licenses', 'list', '--json'],
  { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
);

// A failed or empty inventory must not pass as "nothing to report".
const report = JSON.parse(output);
const total = Object.values(report).reduce((sum, packages) => sum + packages.length, 0);
if (total === 0) {
  console.error('pnpm reported no packages. Run pnpm install first.');
  process.exit(2);
}

const violations = findViolations(report);
if (violations.length > 0) {
  console.error('Licenses not allowed by ADR-007:');
  for (const { id, license } of violations) console.error(`  ${id}: ${license}`);
  process.exit(1);
}
console.log(`${total} packages checked: all licenses allowed.`);
