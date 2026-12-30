#!/usr/bin/env node
// Command line of Better README. Exit codes: 0 clean, 1 findings at a failing level,
// 2 bad invocation, bad configuration, or internal error.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { localPath } from '../src/documents.mjs';
import { EDITION, checklist } from '../src/edition.mjs';
import { check, ConfigError, DEFAULT_OPTIONS, LEVELS, loadConfig, RULES, VERSION } from '../src/engine.mjs';

const HELP = `Usage: betterreadme [options] [directory]

Checks the README, CONTRIBUTING, and agent instruction files of a repository
against the Better README rules. The directory defaults to the current one.

Options:
  --format <human|json>   Output format (default: human). JSON goes to stdout only
  --fail-on <level>       Lowest level that fails the run: error, warning, or info (default: error)
  --config <file>         Configuration file (default: .betterreadme.json in the directory)
  --draft <file>          Add a Markdown submission relative to the checked directory (repeatable)
  --list-rules            Print every checked rule with its default level, then exit;
                          with --format json, include reviews, options and the checklist
  --edition <version>     Select the README checklist (default: ${EDITION})
                          View it with --list-rules --format json
  --version               Print the version, then exit
  -h, --help              Print this help

Exit codes: 0 clean, 1 findings at a failing level, 2 bad invocation, configuration, or internal error.`;

// Sets the exit code and lets the process end by itself, so piped output is never cut.
class Exit extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.code = code;
  }
}

// Keep untrusted paths and diagnostics on one line in terminals and CI logs.
function printable(value) {
  return String(value).replace(/[\p{Cc}\u2028\u2029]/gu, encodeURIComponent)
    .replace(/^(\s*)::/, '$1%3A:').replace(/##(?=[\w.-]*\[)/g, '%23#');
}

function fail(message, usage = false) {
  process.stderr.write(`betterreadme: ${printable(message)}${usage ? '\n\n' + HELP : ''}\n`);
  throw new Exit(2);
}

function main() {

let args;
try {
  args = parseArgs({
    allowPositionals: true,
    options: {
      format: { type: 'string', default: 'human' },
      'fail-on': { type: 'string', default: 'error' },
      config: { type: 'string' },
      draft: { type: 'string', multiple: true, default: [] },
      'list-rules': { type: 'boolean', default: false },
      edition: { type: 'string', default: EDITION },
      version: { type: 'boolean', default: false },
      help: { type: 'boolean', short: 'h', default: false },
    },
  });
} catch (error) {
  fail(error.message.replace(/\s*\n\s*/g, ' '), true);
}

const { values, positionals } = args;
if (values.help) {
  process.stdout.write(`${HELP}\n`);
  throw new Exit(0);
}
if (values.edition !== EDITION) fail(`unknown edition "${values.edition}": use ${EDITION}`);
if (values.version) {
  process.stdout.write(`${VERSION}\n`);
  throw new Exit(0);
}
if (!['human', 'json'].includes(values.format)) fail(`unknown format "${values.format}": use human or json`);
if (!LEVELS.includes(values['fail-on'])) fail(`unknown level "${values['fail-on']}": use error, warning, or info`);

if (values['list-rules']) {
  if (values.format === 'json') {
    const rules = RULES.map(({ id, level, summary }) => ({ id, level, summary }));
    // The reviewed rules live in RULES.md, as rows of three cells: identifier, question, evidence.
    const catalog = readFileSync(new URL('../RULES.md', import.meta.url), 'utf8');
    const reviewed = [...catalog.matchAll(/^\| `(review\/[\w-]+)` \| (.+?) \| (.+?) \|$/gm)].map(([, id, question, evidence]) => ({ id, question, evidence }));
    process.stdout.write(`${JSON.stringify({ rules, reviewed, options: DEFAULT_OPTIONS, checklist: checklist() }, null, 2)}\n`);
  } else {
    for (const rule of RULES) process.stdout.write(`${rule.id.padEnd(30)} ${rule.level.padEnd(8)} ${rule.summary}\n`);
  }
  throw new Exit(0);
}

if (positionals.length > 1) fail('pass one directory at most');
const root = positionals[0] ?? '.';
if (!existsSync(root) || !statSync(root).isDirectory()) fail(`"${root}" isn't a directory`);

let result;
try {
  const config = loadConfig(root, values.config);
  for (const value of values.draft) {
    const path = value.replace(/^\.\//, '');
    if (!localPath(path) || !/\.(md|markdown)$/i.test(path)) {
      fail(`--draft ${JSON.stringify(value)} needs a relative Markdown path with forward slashes, without dot or parent segments, .git folders, colons or control characters`);
    }
    config.documents.push({ kind: 'draft', path });
  }
  result = check(root, config);
} catch (error) {
  if (error instanceof ConfigError) fail(error.message);
  throw error;
}

const failing = LEVELS.slice(0, LEVELS.indexOf(values['fail-on']) + 1);
const failed = result.findings.some((finding) => failing.includes(finding.level));

if (values.format === 'json') {
  process.stdout.write(`${JSON.stringify({ ...result, failed }, null, 2)}\n`);
} else {
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  const paint = (code, text) => (color ? `\u001B[${code}m${text}\u001B[0m` : text);
  const colors = { error: 31, warning: 33, info: 36 };
  let current = null;
  for (const finding of result.findings) {
    if (finding.file !== current) {
      current = finding.file;
      process.stdout.write(`\n${paint(1, printable(current))}\n`);
    }
    const position = String(finding.line).padStart(5);
    process.stdout.write(`${position}  ${paint(colors[finding.level], finding.level.padEnd(7))}  ${printable(finding.message)}  ${paint(2, finding.rule)}\n`);
  }
  for (const path of result.unavailable) process.stdout.write(`Unavailable local source: ${printable(path)}\n`);
  if (result.histories.length) process.stdout.write('Release dates and tags are unverified. Check them against the publication record.\n');
  for (const { file, current, unrecognized } of result.histories) {
    if (unrecognized.length) process.stdout.write(`\n${printable(file)}  Unrecognized release headings at lines ${unrecognized.join(', ')}\n`);
    if (['source-unavailable', 'unknown-first-release'].includes(current.status)) {
      process.stdout.write(`\n${printable(file)}  Version comparison unavailable (${current.status})\n`);
    }
  }
  const { error, warning, info } = result.counts;
  const checked = result.files.length > 0 ? result.files.map(printable).join(', ') : 'no documentation file';
  process.stdout.write(`\nChecked ${checked}: ${error} error(s), ${warning} warning(s), ${info} info(s)\n`);
}

throw new Exit(failed ? 1 : 0);
}

try {
  main();
} catch (error) {
  if (error instanceof Exit) {
    process.exitCode = error.code;
  } else {
    process.stderr.write(`betterreadme: internal error, please report it\n${error.stack}\n`);
    process.exitCode = 2;
  }
}
