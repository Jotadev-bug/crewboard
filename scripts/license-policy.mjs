// Dependency license policy: the first two rows of the table in docs/adr/ADR-007-mit-license.md.
const ALLOWED = new Set([
  // Allowed
  'MIT',
  'ISC',
  'BSD-2-Clause',
  'BSD-3-Clause',
  'Apache-2.0',
  'Unlicense',
  '0BSD',
  'BlueOak-1.0.0',
  // Allowed unmodified; notices are reviewed when distributing
  'MPL-2.0',
  'LGPL-2.0-only',
  'LGPL-2.0-or-later',
  'LGPL-2.1-only',
  'LGPL-2.1-or-later',
  'LGPL-3.0-only',
  'LGPL-3.0-or-later',
  'CC-BY-4.0',
]);

// Packages approved despite their license, as 'name@version'. Each entry needs a written
// decision (an ADR) referenced next to it.
export const EXCEPTIONS = new Set([]);

/**
 * Evaluates an SPDX expression: every side of AND must be allowed, one side of OR is enough.
 * Anything not understood (unknown names, WITH, "+", free text) is rejected.
 */
export function isAllowed(expression) {
  if (typeof expression !== 'string') return false;
  const tokens = expression.match(/[()]|[^\s()]+/g) ?? [];
  let position = 0;
  let valid = true;

  const operand = () => {
    const token = tokens[position++];
    if (token === '(') {
      const value = either();
      if (tokens[position++] !== ')') valid = false;
      return value;
    }
    if (token === undefined || token === ')') valid = false;
    return ALLOWED.has(token);
  };
  const both = () => {
    let value = operand();
    while (tokens[position] === 'AND') {
      position++;
      value = operand() && value;
    }
    return value;
  };
  const either = () => {
    let value = both();
    while (tokens[position] === 'OR') {
      position++;
      value = both() || value;
    }
    return value;
  };

  const allowed = either();
  return valid && position === tokens.length && allowed;
}

/** Takes the output of `pnpm licenses list --json`: { license: [{ name, versions }] }. */
export function findViolations(report, exceptions = EXCEPTIONS) {
  return Object.entries(report).flatMap(([license, packages]) =>
    isAllowed(license)
      ? []
      : packages.flatMap(({ name, versions }) =>
          versions
            .map((version) => `${name}@${version}`)
            .filter((id) => !exceptions.has(id))
            .map((id) => ({ id, license })),
        ),
  );
}
