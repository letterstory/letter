#!/usr/bin/env node
import { runCli } from "../lib/cli.mjs";

runCli(process.argv.slice(2)).then(
  (code) => {
    if (typeof code === "number" && code !== 0) process.exit(code);
  },
  (err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
