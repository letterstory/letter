#!/usr/bin/env node
// Checked before anything is loaded, so an old Node gets one plain line instead of a syntax error.
const major = Number(process.versions.node.split(".")[0]);
if (major < 20) {
  console.error(`Letter needs Node 20 or later. This is Node ${process.versions.node}.`);
  console.error("  Next: install Node 20+ (https://nodejs.org), then run it again");
  process.exit(1);
}

// Corporate proxies: Node 24 (and 22.21+) can route fetch through HTTPS_PROXY / HTTP_PROXY / NO_PROXY itself.
const env = process.env;
if ((env.HTTPS_PROXY || env.https_proxy || env.HTTP_PROXY || env.http_proxy) && !env.NODE_USE_ENV_PROXY) {
  const http = await import("node:http");
  if (typeof http.setGlobalProxyFromEnv === "function") http.setGlobalProxyFromEnv();
}

const { runCli } = await import("../lib/cli.mjs");
runCli(process.argv.slice(2)).then(
  (code) => {
    if (typeof code === "number" && code !== 0) process.exit(code);
  },
  (err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  },
);
