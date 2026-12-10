import { readFileSync } from "node:fs";
import { COMMANDS } from "./commands.mjs";
import { colorMode, drawMark } from "./mark.mjs";

export const VERSION = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;

const isHelp = (arg) => arg === "-h" || arg === "--help";
const isHome = (arg) => arg === undefined || arg === "help" || isHelp(arg);

export async function main(argv, io = { stdout: process.stdout, stderr: process.stderr, env: process.env }) {
  const { stdout, stderr, env } = io;
  const [name, ...args] = argv;

  if (name === "-v" || name === "--version") {
    stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (isHome(name) && (name !== "help" || isHome(args[0]))) {
    await drawMark(stdout, env);
    stdout.write(home(colorMode(stdout, env) !== "none"));
    return 0;
  }
  if (name === "help") return commandHelp(args[0], io);

  const command = Object.hasOwn(COMMANDS, name) && COMMANDS[name];
  if (!command) return unknown(name, stderr);
  if (args.some(isHelp)) return commandHelp(name, io);
  return command.run(args, io);
}

function home(styled) {
  const dim = (text) => (styled ? `\x1b[2m${text}\x1b[22m` : text);
  const bold = (text) => (styled ? `\x1b[1m${text}\x1b[22m` : text);
  const table = (rows) => rows.map(([left, right]) => `    ${left.padEnd(15)}${dim(right)}`).join("\n");
  return [
    "",
    `  ${bold("letter")} ${dim(VERSION)}`,
    "",
    `  ${dim("Usage:")} letter <command>`,
    "",
    table(Object.entries(COMMANDS).map(([name, { summary }]) => [name, summary])),
    "",
    table([
      ["-h, --help", "Show help"],
      ["-v, --version", "Show version"],
    ]),
    "",
    "",
  ].join("\n");
}

function commandHelp(name, { stdout, stderr }) {
  const command = Object.hasOwn(COMMANDS, name) && COMMANDS[name];
  if (!command) return unknown(name, stderr);
  stdout.write(`Usage: ${command.usage}\n\n${command.summary}\n`);
  return 0;
}

function unknown(name, stderr) {
  stderr.write(`Unknown command: ${JSON.stringify(name.slice(0, 40))}\nRun letter --help.\n`);
  return 1;
}
