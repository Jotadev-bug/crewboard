#!/usr/bin/env node
import { createAdapters } from './adapters.js';
import { runCli } from './run-cli.js';

await runCli(createAdapters);
