#!/usr/bin/env node
import { main } from "../lib/main.mjs";

// `letter | head` closes stdout early; that is not an error. Any other write error is one line, not a trace.
process.stdout.on("error", (error) => {
  if (error.code !== "EPIPE") process.stderr.write(`${error.message}\n`);
  process.exit(error.code === "EPIPE" ? 0 : 1);
});

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
}
