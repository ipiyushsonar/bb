#!/usr/bin/env node
// bb entry point.

import { main } from "./app.ts";
import { CliError } from "./lib/cli.ts";

try {
  process.exit(await main());
} catch (err) {
  if (err instanceof CliError) {
    console.error(`bb: ${err.message}`);
    process.exit(err.code);
  }
  console.error(`bb: ${(err as Error).message}`);
  process.exit(1);
}
