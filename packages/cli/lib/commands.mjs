// Every command `letter` has, as the home screen and `letter <command> --help` show it. Each runs in
// lib/cli.mjs, loaded only when a command runs so `letter` alone stays instant.

const inCli = (name) => async (args, io) => {
  const { runCli } = await import("./cli.mjs");
  return runCli([name, ...args], io.cwd);
};

const command = (name, summary, usage) => ({ summary, usage: `letter ${usage}`, run: inCli(name) });

export const COMMANDS = {
  init: command("init", "Create an Agent Site", "init [url] [--url <url>] [--name <name>] [--force]"),
  build: command("build", "Build the Agent Site", "build"),
  dev: command("dev", "Preview locally", "dev [--port 4321] [--host 127.0.0.1]"),
  deploy: command(
    "deploy",
    "Deploy to Letter",
    "deploy [--target letter|cloudflare|vercel|docker] [--url <url>]",
  ),
  connect: command("connect", "Connect a domain", "connect <domain>"),
  test: command("test", "Ask it a question", 'test "<question>"'),
  check: command("check", "Find stale content", "check"),
  login: command("login", "Sign in", "login --key <key> [--url <url>]"),
};
