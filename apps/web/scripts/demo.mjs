import { createRequire } from 'node:module';

// `next dev` with simulated data (app/providers.tsx). A script, because setting a variable before a
// command is written differently on each system.
process.env.NEXT_PUBLIC_SIMULATED_DATA = '1';
process.argv.splice(2, 0, 'dev');
createRequire(import.meta.url)('next/dist/bin/next');
