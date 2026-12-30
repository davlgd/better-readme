#!/usr/bin/env node
// Command line of Better README. Exit codes: 0 passed, 1 threshold reached,
// 2 invalid request, unavailable comparison or checker failure.

import { existsSync, readFileSync, statSync } from 'node:fs';
import { parseArgs } from 'node:util';

import { localPath } from '../src/documents.mjs';
import { compare } from '../src/compare.mjs';
import { EDITION, checklist } from '../src/edition.mjs';
import { check, ConfigError, DEFAULT_OPTIONS, LEVELS, loadConfig, RULES, VERSION } from '../src/engine.mjs';

const HELP = `Usage: betterreadme [options] [directory]

Checks the README, CONTRIBUTING, and agent instruction files of a repository
against the Better README rules. The directory defaults to the current one.

Options:
  --format <human|json>   Output format (default: human). JSON goes to stdout only
  --fail-on <level>       Lowest level that fails the run: error, warning, or info (default: error)
  --config <file>         Configuration file (default: .betterreadme.json in the directory)
  --base <ref>            Compare two local commits using the base policy or --config
  --head <ref>            Use this head with --base (default: HEAD)
  --only-new              With --base, fail on new occurrences only
  --explain               Show selection, limitations, inventories and command checks
  --draft <file>          Add a Markdown submission relative to the checked directory (repeatable)
  --list-rules            Print every checked rule with its default level, then exit;
                          with --format json, include reviews, options and the checklist
  --edition <version>     Select the README checklist (default: ${EDITION})
                          View it with --list-rules --format json
  --version               Print the version, then exit
  -h, --help              Print this help

Exit codes: 0 passed, 1 threshold reached (new occurrences only with --only-new),
2 invalid invocation or configuration, unavailable comparison, Git timeout or internal error.`;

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

// Read only the definition bundled with this checker, never the subject's CLI.
const definition = JSON.parse(readFileSync(new URL('../interfaces/betterreadme.json', import.meta.url), 'utf8'));
let args;
try {
  args = parseArgs(definition);
  args.values.edition ??= EDITION;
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

const comparing = values.base !== undefined;
if (!comparing && (values.head !== undefined || values['only-new'])) fail('--head and --only-new require --base');
if (comparing && (values.draft.length || values['list-rules'])) fail('--base cannot be used with --draft or --list-rules');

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
  if (comparing) {
    result = compare(root, values);
  } else {
    const config = loadConfig(root, values.config);
    for (const value of values.draft) {
      const path = value.replace(/^\.\//, '');
      if (!localPath(path) || !/\.(md|markdown)$/i.test(path)) {
        fail(`--draft ${JSON.stringify(value)} needs a relative Markdown path with forward slashes, without dot or parent segments, .git folders, colons or control characters`);
      }
      config.documents.push({ kind: 'draft', path });
    }
    result = check(root, config);
  }
} catch (error) {
  if (error instanceof ConfigError && comparing && values.format === 'json') {
    const comparison = { status: 'unavailable', reason: error.message };
    process.stdout.write(`${JSON.stringify({ version: VERSION, formatVersion: 1, comparison, failed: true }, null, 2)}\n`);
    throw new Exit(2);
  }
  if (error instanceof ConfigError) fail(error.message);
  throw error;
}

const failing = LEVELS.slice(0, LEVELS.indexOf(values['fail-on']) + 1);
const onlyNew = values['only-new'];
const failed = onlyNew
  ? result.comparison.changes.some((change) => change.status === 'new' && failing.includes(change.level))
  : result.findings.some((finding) => failing.includes(finding.level));
if (comparing) result.comparison.gate = { onlyNew, failOn: values['fail-on'], failed };

if (values.format === 'json') {
  process.stdout.write(`${JSON.stringify({ ...result, failed }, null, 2)}\n`);
} else {
  const color = process.stdout.isTTY && !process.env.NO_COLOR;
  const paint = (code, text) => (color ? `\u001B[${code}m${text}\u001B[0m` : text);
  const colors = { error: 31, warning: 33, info: 36 };
  let current = null;
  for (const finding of comparing ? [] : result.findings) {
    if (finding.file !== current) {
      current = finding.file;
      process.stdout.write(`\n${paint(1, printable(current))}\n`);
    }
    const position = String(finding.line).padStart(5);
    process.stdout.write(`${position}  ${paint(colors[finding.level], finding.level.padEnd(7))}  ${printable(finding.message)}  ${paint(2, finding.rule)}\n`);
  }
  for (const { group, path, reason } of result.selection.skippedPaths) {
    process.stdout.write(`Group ${group} skipped requested path ${printable(path)} (${reason})\n`);
  }
  for (const { group, path } of result.selection.unmatchedExclusions) {
    process.stdout.write(`Group ${group} did not use exclusion ${printable(path)}\n`);
  }
  if (!values.explain) {
    for (const { name, files, version, status } of result.selection.groups) {
      if (!files) process.stdout.write(`Group ${name} selected no files\n`);
      if (version && status !== 'match') process.stdout.write(`Group ${name} requested version ${version}: ${status}\n`);
    }
  }
  for (const path of comparing ? [] : result.unavailable) process.stdout.write(`Unavailable local source: ${printable(path)}\n`);
  if (comparing) {
    const { base, head, changes, counts, policy, configuration, selection, limitations } = result.comparison;
    process.stdout.write(`Compared ${base.slice(0, 12)} to ${head.slice(0, 12)} with ${policy} policy\n`);
    if (configuration.changed) {
      process.stdout.write(`Configuration changed (${configuration.base} to ${configuration.head}). Review the proposed policy separately.\n`);
    }
    for (const file of configuration.ignores) process.stdout.write(`Ignore file changed: ${printable(file)}\n`);
    for (const { path, from, to } of selection.reclassified) process.stdout.write(`Role changed: ${printable(path)} (${from} to ${to})\n`);
    for (const file of selection.removed) process.stdout.write(`Left selection: ${printable(file)}\n`);
    for (const [side, files] of Object.entries(selection.unavailable)) {
      for (const file of files) process.stdout.write(`Unavailable in ${side}: ${printable(file)}\n`);
    }
    for (const row of result.comparison.coverage.unread) {
      process.stdout.write(`New unread range: ${printable(row.file)}:${row.line}-${row.end} (${row.kind})\n`);
    }
    for (const row of result.comparison.coverage.lost) {
      process.stdout.write(`Lost evidence: ${printable(row.file)}:${row.line}  ${row.rule} (${row.reason})\n`);
    }
    for (const row of changes) {
      if (onlyNew && !values.explain && ['existing', 'resolved'].includes(row.status) && row.reason !== 'suppression-added') continue;
      const label = paint(colors[row.level], row.level);
      process.stdout.write(`\n${row.status} (${row.reason})  ${label}  ${row.rule}  ${printable(row.message)}\n`);
      for (const { file, line, suppressed, invocation } of row.locations) {
        const position = invocation ? ` (command ${invocation})` : '';
        process.stdout.write(`    ${printable(file)}:${line}${position}${suppressed ? ' (suppressed)' : ''}\n`);
      }
    }
    process.stdout.write(`\nOccurrences: ${counts.new} new, ${counts.existing} existing, ${counts.resolved} resolved, ${counts.indeterminate} indeterminate\n`);
    for (const limit of limitations) process.stdout.write(`${limit}\n`);
    process.stdout.write(`Gate (${onlyNew ? 'new occurrences' : 'active findings'}, ${values['fail-on']}): ${failed ? 'failed' : 'passed'}\n`);
  }
  for (const { command, path, version, status, group } of result.interfaces) {
    if (values.explain || status !== 'available') {
      process.stdout.write(`\nInterface ${printable(command)} (${printable(version)}, ${printable(path)}, ${group ? `group=${printable(group)}` : 'ungrouped'}): ${status}\n`);
    }
  }
  if (values.explain) {
    for (const row of result.interfaceChecks) {
      const position = row.invocation ? ` (command ${row.invocation})` : '';
      process.stdout.write(`${printable(row.file)}:${row.line}  ${printable(row.command)}${position}  ${row.status} (${row.reason})\n`);
    }
    for (const { name, files, version, versionSource, unscoped, status } of result.selection.groups) {
      const evidence = version ? `, requested version ${version}: ${status}` : '';
      const source = versionSource ? ` from ${printable(versionSource)}` : '';
      const skipped = unscoped ? `, ${unscoped} nested without scope` : '';
      process.stdout.write(`\nGroup ${name} (${files} files${evidence}${source}${skipped})\n`);
    }
    for (const { path, kind, group, scope, version } of result.documents) {
      const details = [kind, group, scope && `scope=${scope}`, version && `version=${version}`].filter(Boolean).join(', ');
      process.stdout.write(`Selected ${printable(path)} (${printable(details)})\n`);
    }
    for (const { path, reason, group } of result.selection.excluded) {
      process.stdout.write(`Excluded ${printable(path)} (${[reason, group].filter(Boolean).join(', ')})\n`);
    }
    if (result.selection.truncated) process.stdout.write('Exclusion list truncated. See JSON counts.\n');
    for (const limit of result.selection.limitations) process.stdout.write(`${limit}\n`);
  }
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
