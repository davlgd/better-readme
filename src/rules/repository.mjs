// Rules that compare the documentation with the repository: the commands and paths it
// names, the files a project provides, and how instruction files share their content.

import { isNested } from '../documents.mjs';
import { checkInvocation, exampleContext } from '../interfaces.mjs';
import { logicalLines, segments } from '../shell.mjs';
import { dirname } from 'node:path';

import { blankInlineCode, inlineCodeSpans, wordCount } from '../markdown.mjs';

const RUNNABLE = new Set(['bash', 'sh', 'shell', 'zsh', 'console', 'shell-session']);

const MANIFESTS = {
  npm: 'package.json', make: 'the Makefile', just: 'the justfile', mise: 'mise.toml',
  task: 'the Taskfile', composer: 'composer.json', deno: 'deno.json',
};

function taskInvocation(words) {
  const [tool, verb, arg] = words;
  if (!verb) return;
  if (WORD_RUNNERS.has(tool)) return { runner: tool, name: verb, size: 2 };
  if (tool === 'npm' && verb === 'test') return { runner: tool, name: verb, size: 2 };
  if (!arg) return;
  if ((tool === 'deno' && verb === 'task') || (tool === 'mise' && verb === 'run')) return { runner: tool, name: arg, size: 3 };
  if (!['run', 'run-script'].includes(verb)) return;
  if (tool === 'composer') return { runner: tool, name: arg, size: 3 };
  if (['npm', 'pnpm', 'yarn', 'bun'].includes(tool)) return { runner: 'npm', name: arg, size: 3 };
}

// A command that targets another package or folder, or tolerates a missing task, can't be checked.
const ELSEWHERE = /\s(-w|--workspace|--workspaces|--filter|--prefix|--cwd|-C|--dir|--directory|-f|--file|--if-present|-r|--recursive)\b/;
const WORD_RUNNERS = new Set(['make', 'just', 'task']);
const INTRODUCES_COMMAND = /\b(run|runs|running|ran|use|uses|using|execute|executes|with|via|call|calls|invoke|invokes|type|try|launch|start)\s*:?\s*$/i;
// Words telling that a path is still to be created, or is produced by a command.
const NOT_YET_THERE = /\b(creat(e|es|ed|ing)|generat(e|es|ed|ing)|writes?|written|will be|produc(e|es|ed)|outputs?|saved?|saves|stored?|stores|export(s|ed)?|download(s|ed)?|cop(y|ies|ied)|renamed?|touch|mkdir)\b/i;

// Names under which licenses are written in manifests and in prose, most specific first.
const LICENSE_NAMES = [
  ['MIT-0', /\bMIT[- ]0\b|MIT No Attribution/i],
  ['Apache-2.0', /\bApache(?:[- ]Licen[cs]e)?,?(?:[- ]Version)?[- ]?2(?:\.0)?\b/i],
  ['AGPL-3.0', /\bAGPL[- ]?v?3|Affero General Public Licen[cs]e,? (?:version |v)?3/i],
  ['LGPL-3.0', /\bLGPL[- ]?v?3|Lesser General Public Licen[cs]e,? (?:version |v)?3/i],
  ['LGPL-2.1', /\bLGPL[- ]?v?2\.1|Lesser General Public Licen[cs]e,? (?:version |v)?2\.1/i],
  ['GPL-3.0', /\bGPL[- ]?v?3|GNU General Public Licen[cs]e,? (?:version |v)?3/i],
  ['GPL-2.0', /\bGPL[- ]?v?2|GNU General Public Licen[cs]e,? (?:version |v)?2/i],
  ['MPL-2.0', /\bMPL[- ]?2|Mozilla Public Licen[cs]e/i],
  ['BSD-3-Clause', /\bBSD[- ]3|3-clause BSD/i],
  ['BSD-2-Clause', /\bBSD[- ]2|2-clause BSD/i],
  ['ISC', /\bISC\b/],
  ['Unlicense', /\bUnlicense\b/i],
  ['CC0-1.0', /\bCC0\b/i],
  ['BSL-1.0', /\bBSL-1\.0\b|Boost Software Licen[cs]e/i],
  ['EUPL-1.2', /\bEUPL\b/i],
  ['MIT', /\bMIT\b/],
];

const eachDocument = (project) => project.documents.filter((file) => !file.alias);
// A shared guide and instruction file can have different security rules.
// Aliases can share a working directory without sharing a group's
// command inventory or its language and platform labels.
function* eachSource(project, by = 'group') {
  const seen = new Set();
  for (const file of eachDocument(project)) {
    const scope = file.group?.scope ?? (isNested(file) ? null : '.');
    const context = by === 'scope' ? [scope, file.group?.version] : [isNested(file), file.group?.name];
    const key = JSON.stringify([file.target ?? file.path, ...context]);
    if (seen.has(key)) continue;
    seen.add(key);
    yield file;
  }
}

const rootAgents = (project) => project.agents.filter((agent) => !agent.alias);

/** Tells whether a file is one that agents load whole, as opposed to a rule file of a tool's folder. */
function isMainAgentFile(file) {
  return /(^|\/)(AGENTS|AGENTS\.override|CLAUDE|GEMINI)\.md$/.test(file.path) || file.path === '.github/copilot-instructions.md';
}

/** Returns the licenses a text names, removing each match so "LGPL" isn't also read as "GPL". */
function licensesNamed(text) {
  const names = new Set();
  let rest = text;
  for (const [name, pattern] of LICENSE_NAMES) {
    if (pattern.test(rest)) {
      names.add(name);
      rest = rest.replace(new RegExp(pattern.source, `${pattern.flags.replace('g', '')}g`), ' ');
    }
  }
  return names;
}

// Keep prose and shell blocks in reading order. Both inherit the section's
// working directory. A heading starts a fresh sequence of instructions.
function* instructions(file) {
  const headings = new Set(file.doc.headings.map(({ line }) => line));
  const blocks = new Map(file.doc.codeBlocks.map((block) => [block.line, block]));
  let blank = true;
  let indented = false;
  const listIndents = [0];
  for (const [index, raw] of file.doc.lines.entries()) {
    const line = index + 1;
    if (headings.has(line)) {
      listIndents.length = 1;
      yield { reset: true };
    }
    const block = blocks.get(line);
    if (block && RUNNABLE.has(block.lang)) {
      for (const item of logicalLines(block)) yield { ...item, block };
    }
    if (!raw.trim() || file.doc.kinds[index] !== 'prose') {
      blank = true;
      indented = false;
      continue;
    }
    // A code block needs a break before it and four spaces beyond the
    // current list's content column. An indented paragraph can be prose.
    const indent = /^[ \t]*/.exec(raw)[0].replaceAll('\t', '    ').length;
    while (indent < listIndents.at(-1)) listIndents.pop();
    indented = (blank || indented) && indent >= listIndents.at(-1) + 4;
    blank = false;
    if (indented) continue;
    const marker = /^(?:[-*+]|\d{1,9}[.)])[ \t]+/.exec(raw.trimStart());
    if (marker) listIndents.push(indent + marker[0].length);
    if (/^ {0,3}\[[^\]^][^\]]*\]:/.test(raw)) continue;
    const spans = inlineCodeSpans(raw);
    if (!spans.length) continue;
    const hidden = [...blankInlineCode(raw).matchAll(/<!--.*?(?:-->|$)/g)];
    for (const span of spans) {
      if (hidden.some(({ index: start, 0: text }) => span.column > start && span.column <= start + text.length)) continue;
      const intro = raw.slice(0, span.column - 1);
      const parsed = segments(span.text.replace(/^\s*\$\s+/, ''));
      if (!parsed) {
        // An apostrophe or a parenthesis in a term is not a failed command.
        if (/\b(?:run|execute|invoke|type|try|use|call|launch|start|lancez|exécutez|utilisez)\s*:?\s*$/i.test(intro)) {
          yield { line, unread: true };
        }
        continue;
      }
      for (const [position, words] of parsed.entries()) {
        yield { line, words, intro, before: position ? undefined : intro, offset: position + 1 };
      }
    }
  }
}

function* commandLines(project, file, audit) {
  const folder = (value) => value?.replace(/^(?:\.\/)+(?=.)/, '').replace(/(?<!\/)\/+$/, '').toLowerCase();
  const directories = [];
  let moved = false;
  let previous;
  let cloned;
  let previousLine;
  let invocation = 0;
  for (const { words, line, offset, unread, mayMove, reset, block, before, intro, comment } of instructions(file)) {
    if (reset) {
      moved = false;
      directories.length = 0;
      cloned = null;
      continue;
    }
    if (previous !== block) cloned = null;
    previous = block;
    if (unread) {
      audit?.unread(file, line, block ? block.line + block.content.length : line, 'shell');
      if (mayMove) {
        moved = true;
        directories.length = 0;
      }
      continue;
    }
    invocation = line === previousLine ? invocation + 1 : 1;
    previousLine = line;
    const [tool, arg] = words;
    if (tool === 'git' && arg === 'clone' && words.length >= 3) {
      // Keep the destination whole. Ignore options and simple redirections
      // after it, which would otherwise look like a different directory.
      const address = words.findIndex((value, i) => i >= 2 && !value.startsWith('-') && /^(?:[a-z][\w+.-]*:\/\/|[^/\s:@]+@[^/\s:@]+:)/i.test(value));
      const source = address >= 0 ? address : 2;
      const destination = words[source + 1];
      const named = destination && !/^(?:-|[0-9]*[<>])/.test(destination);
      const name = folder(words[source]).split(/[/:]/).pop().replace(/\.git$/, '');
      cloned = { destination: named ? folder(destination) : name, name };
    }
    if (tool === 'cd' || tool === 'pushd') {
      // A bare name in a sentence usually mentions the command.
      if (words.length === 1 && before !== undefined) continue;
      if (tool === 'pushd') directories.push(moved);
      const target = folder(arg);
      if (target === '.') continue;
      // A nested package may share the project's name. After leaving
      // the root, require both a known source and its clone destination.
      // A new clone leads to the repository root, not to this component.
      // Even an unknown sibling name can be a move outside the scope.
      if (project.scope) moved = true;
      else if (target && target === cloned?.destination) moved = moved && !project.names.has(cloned.name);
      else if (moved || !target || project.isDirectory(arg)) moved = true;
      else if (!project.names.has(target) && (/^[.~/$-]/.test(arg) || target.includes('/') || offset > 0)) moved = true;
      cloned = null;
      continue;
    }
    if (tool === 'popd') {
      if (before !== undefined && !INTRODUCES_COMMAND.test(before)) continue;
      moved = directories.pop() ?? true;
      cloned = null;
    }
    yield { line, words, moved, before, block, intro, comment, invocation };
  }
}

function looksLikePath(text) {
  if (!/^\.?\/?[A-Za-z0-9_@.-]+(\/[A-Za-z0-9_@.-]+)+\/?$/.test(text)) return false;
  // Without an extension or a trailing slash, it may be a route, a method, or a package name.
  if (!/(\/|\.[A-Za-z0-9]{1,8})$/.test(text)) return false;
  if (/^(https?:|\/|~|@|-)/.test(text) || text.includes('..')) return false;
  return true;
}

function normalizedParagraphs(file) {
  return file.doc.paragraphs
    .filter((paragraph) => wordCount(paragraph.text) >= 25)
    .map((paragraph) => ({ line: paragraph.line, key: paragraph.text.toLowerCase().replace(/\s+/g, ' ') }));
}

/** Tells whether a line, or a heading, of a file matches a pattern, outside code blocks. */
function proseMatches(file, pattern) {
  return file.doc.lines.some((line, index) => file.doc.kinds[index] === 'prose' && pattern.test(file.doc.visible[index] || line));
}

export default [
  {
    id: 'project/license',
    level: 'error',
    summary: 'The repository has a license file at its root, such as `LICENSE`, `COPYING`, or a `LICENSES/` folder, unless a manifest declares it `UNLICENSED` or proprietary',
    check({ project, report }) {
      if (project.licenseFiles.length > 0 || project.incompleteLicenses || project.uncertain.has('manifest') || project.isPrivate) return;
      report({ file: 'LICENSE', line: 1, message: 'No license file: without one, nobody can legally use, copy, or change the project. For a proprietary project, declare the license `UNLICENSED` in the manifest' });
    },
  },
  {
    id: 'consistency/license-matches',
    level: 'error',
    summary: 'The license that a manifest declares, and the one the README names, is a license of the license files',
    check({ project, report, audit }) {
      const families = new Set(project.licenseFamilies);
      if (families.size === 0) return;
      const held = [...families].join(' and ');
      const matches = (names) => [...names].some((name) => families.has(name));
      for (const { manifest, license } of project.declaredLicenses) {
        if (/^SEE LICEN[CS]E IN/i.test(license.trim())) continue;
        const names = licensesNamed(license);
        // A name this list doesn't know can't be compared.
        if (names.size === 0) continue;
        audit?.licenses.add(manifest);
        if (!matches(names)) {
          report({ file: manifest, line: 1, message: `${manifest} declares "${license}", but the license file holds ${held}` });
        }
      }
      const readme = project.readme;
      if (!readme) return;
      const { headings, lines, kinds, visible } = readme.doc;
      const section = headings.find((heading) => /licen[cs]e/i.test(heading.plain));
      const sectionEnd = section ? (headings.find((heading) => heading.line > section.line && heading.level <= section.level)?.line ?? lines.length + 1) : 0;
      for (let index = 0; index < lines.length; index++) {
        if (kinds[index] !== 'prose') continue;
        const inSection = section && index + 1 > section.line && index + 1 < sectionEnd;
        const text = visible[index];
        // With a license section, only that section speaks for the project: other mentions are about its dependencies.
        if (section ? !inSection : !/\b(licensed|released|available|distributed) under\b/i.test(text)) continue;
        const names = licensesNamed(text);
        // The first line that names a license speaks for the project: the next ones may be about its dependencies.
        if (names.size === 0) continue;
        audit?.licenses.add(readme.path);
        if (!matches(names)) {
          report({ file: readme.path, line: index + 1, message: `The README names ${[...names].join(' and ')}, but the license file holds ${held}` });
        }
        return;
      }
    },
  },
  {
    id: 'project/security-policy',
    level: 'info',
    summary: 'The repository has a `SECURITY.md` telling how to report a vulnerability privately, unless a manifest declares it `UNLICENSED` or proprietary',
    check({ project, report }) {
      if (project.hasSecurityPolicy || project.uncertain.has('security') || project.uncertain.has('manifest') || project.isPrivate) return;
      report({ file: 'SECURITY.md', line: 1, message: 'No security policy: add a SECURITY.md telling how to report a vulnerability' });
    },
  },
  {
    id: 'history/unique-release',
    level: 'error',
    summary: 'A release identifier occurs once in a selected history or its explicitly shared series',
    check({ project, report }) {
      const series = new Map();
      for (const history of project.histories) {
        const scope = history.series ?? history;
        if (!series.has(scope)) series.set(scope, new Map());
        const seen = series.get(scope);
        for (const { line, id } of history.entries) {
          if (seen.has(id)) {
            const first = seen.get(id);
            report({ file: history.file, line, evidence: { id, series: history.series, first: first.file }, message: `Release "${id}" was already listed at ${first.file}:${first.line}. Combine the entries or separate their release series` });
          } else {
            seen.set(id, { file: history.file, line });
          }
        }
      }
    },
  },
  {
    id: 'history/current-version',
    level: 'error',
    summary: 'When a history opts into a version comparison, its first published entry matches the exact version in the selected \`package.json\`',
    check({ project, report }) {
      for (const { current, entries, file } of project.histories) {
        if (current.status !== 'mismatch') continue;
        const { id, line } = entries[0];
        report({ file, line, message: `First release "${id}" differs from "${current.version}" in ${current.source}. Check the entry, release order and selected manifest` });
      }
    },
  },
  {
    id: 'consistency/command-options',
    level: 'error',
    summary: 'Documented options match the applicable local command inventory, with a value where required and a warning for deprecated options',
    check({ project, report, interfaceChecks, audit }) {
      if (!project.interfaces.length) return;
      for (const file of eachSource(project)) {
        const context = exampleContext(file);
        for (const item of commandLines(project.context(file), file, audit)) {
          const row = checkInvocation(project.interfaces, file, item, context);
          if (!row) continue;
          interfaceChecks.push(row);
          audit?.observe(row, item.words, file);
          if (!['invalid', 'deprecated'].includes(row.status)) continue;
          const unknown = row.reason === 'unknown-subcommand' ? item.words : undefined;
          const key = JSON.stringify([row.line, row.command, row.option, row.reason, unknown]);
          const detail = {
            'unknown-subcommand': `Command ${row.invocation} on this line needs a listed subcommand`,
            'other-command': `${row.option} belongs to another command. Check the subcommand`,
            absent: `${row.option} is absent. Check the spelling and release`,
            removed: `${row.option} was removed. Replace it in current instructions`,
            deprecated: `${row.option} is deprecated. Check the current alternative`,
            'ambiguous-value': `Supply a value for ${row.option} before the next option. If the value itself starts with a dash, attach it to the long option with an equals sign`,
            'missing-value': `Supply a value for ${row.option}`,
          }[row.reason];
          report({ file: file.path, line: row.line, group: JSON.stringify([file.path, key]), evidence: row.reason === 'unknown-subcommand' ? { ...row, words: item.words } : row, level: row.status === 'deprecated' ? 'warning' : 'error',
            message: `${row.command} (${row.version}, ${row.path}): ${detail}` });
        }
      }
    },
  },
  {
    id: 'consistency/commands-exist',
    level: 'error',
    summary: 'Every task the documentation runs, such as `npm run lint` or `make test`, is declared in the manifest of its runner',
    check({ project, report, taskChecks, audit }) {
      for (const file of eachSource(project, 'scope')) {
        const context = project.context(file);
        const scope = file.group?.scope ?? (isNested(file) ? null : '.');
        for (const { line, words, before, moved } of commandLines(context, file, audit)) {
          const task = taskInvocation(words);
          if (!task) continue;
          const { runner, name, size } = task;
          if (before !== undefined && WORD_RUNNERS.has(runner) && !INTRODUCES_COMMAND.test(before)) continue;
          const record = (status, reason) => {
            const row = { file: file.path, line, runner, scope, status, reason };
            taskChecks.push(row);
            audit?.observe(row, name, file);
          };
          const declared = context.commands[runner];
          let skip;
          if (file.historical) skip = 'historical';
          else if (!scope) skip = 'nested-instructions';
          else if (file.group?.version && file.group.version !== context.pkg?.version) skip = 'version-unverified';
          else if (moved) skip = 'changed-directory';
          else if (ELSEWHERE.test(' ' + words.join(' '))) skip = 'selection-or-optional';
          else if (!/^[A-Za-z0-9_.:][A-Za-z0-9_.:-]*$/.test(name) || (runner === 'just' && !/^[A-Za-z_]/.test(name))) skip = 'unsupported-argument';
          else if (context.lenientRunners.has(runner)) skip = 'incomplete-manifest';
          else if (!declared) skip = 'no-manifest';
          else if (!declared.has(name) && ['bun', 'deno'].includes(words[0]) && (/\.[cm]?[jt]sx?$/.test(name) || context.exists(name) === null || (context.exists(name) && !context.isDirectory(name)))) skip = 'possible-file';
          else if (!declared.has(name) && runner === 'make' && context.exists(name) !== false) skip = 'possible-file';
          if (skip) {
            record('skipped', skip);
            continue;
          }
          if (declared.has(name)) {
            record('declared', 'manifest');
            continue;
          }
          record('missing', 'manifest');
          report({
            group: JSON.stringify([file.path, runner, name]),
            evidence: { runner, name, scope },
            file: file.path,
            line,
            message: `\`${words.slice(0, size).join(' ')}\` runs "${name}", which ${MANIFESTS[runner]}${scope === '.' ? '' : ' in ' + scope} doesn't declare`,
          });
        }
      }
    },
  },
  {
    id: 'consistency/paths-exist',
    level: 'info',
    summary: 'A path written as inline code, whose first folder exists in the repository, exists too, unless the text says to create it or Git ignores it',
    check({ project, report }) {
      for (const file of eachSource(project, 'scope')) {
        if (file.historical || (isNested(file) && !file.group?.scope)) continue;
        const context = project.context(file);
        if (file.group?.version && file.group.version !== context.pkg?.version) continue;
        file.doc.lines.forEach((line, index) => {
          if (file.doc.kinds[index] !== 'prose' || NOT_YET_THERE.test(line)) return;
          for (const span of inlineCodeSpans(line)) {
            if (!looksLikePath(span.text)) continue;
            const path = span.text.replace(/^\.\//, '');
            const first = path.split('/')[0];
            if (!context.isDirectory(first) || context.exists(path) !== false) continue;
            // A path relative to the folder of the file isn't a root path.
            if (!file.group?.scope && project.exists(`${file.path}/../${path}`) !== false) continue;
            // A path Git ignores holds generated or local files, which exist only after a build or a run.
            if (context.isIgnored(path.replace(/\/$/, ''), path.endsWith('/'))) continue;
            report({ group: JSON.stringify([file.path, path]), file: file.path, line: index + 1, message: `\`${span.text}\` doesn't exist, although \`${first}/\` does: fix the path, or remove it` });
          }
        });
      }
    },
  },
  {
    id: 'consistency/no-duplication',
    level: 'warning',
    summary: 'A paragraph of 25 words or more lives in one file: the others link to it instead of copying it',
    check({ project, report }) {
      const seen = new Map();
      for (const file of eachSource(project)) {
        // A submission is expected to copy fixed text from its template.
        if (file.role === 'draft') continue;
        const scope = file.group?.scope ?? '.';
        for (const { line, key: paragraph } of normalizedParagraphs(file)) {
          const key = JSON.stringify([scope, paragraph]);
          const copies = seen.get(key) ?? [];
          const first = copies.find((other) => {
            if ((other.target ?? other.file) === (file.target ?? file.path)) return false;
            if (isNested(file) && isNested(other) && dirname(other.file) !== dirname(file.path)
                && (!other.group?.scope || !file.group?.scope)) return false;
            return ['version', 'language', 'platform'].every((label) =>
              !file.group?.[label] || !other.group?.[label] || file.group[label] === other.group[label]);
          });
          // A later unlabelled copy may be comparable to several different editions.
          if (copies.at(-1)?.file !== file.path) {
            copies.push({ file: file.path, line, role: file.role, path: file.path, target: file.target, rootRule: file.rootRule, group: file.group });
            seen.set(key, copies);
          }
          if (first) {
            report({
              file: file.path,
              line,
              evidence: { paragraph: key, first: first.file },
              message: `This paragraph copies ${first.file}:${first.line}: keep it in one file and link to it, so the two never diverge`,
            });
          }
        }
      }
    },
  },
  {
    id: 'contributing/exists',
    level: 'warning',
    summary: 'The repository has a `CONTRIBUTING.md` at its root, in `.github/`, or in `docs/`',
    check({ project, report }) {
      if (!project.contributing && !project.uncertain.has('contributing')) {
        report({
          file: 'CONTRIBUTING.md',
          line: 1,
          message: 'No CONTRIBUTING.md: tell contributors, and their agents, how to check and submit a change',
        });
      }
    },
  },
  {
    id: 'contributing/shadowed',
    level: 'warning',
    summary: 'The repository has one CONTRIBUTING file among `.github/`, its root, and `docs/`: GitHub links to the first it finds, in this order',
    check({ project, report }) {
      const [shown, ...hidden] = project.contributings;
      for (const path of hidden) {
        report({ file: path, line: 1, message: `GitHub links to ${shown} instead of this file: keep one of them` });
      }
    },
  },
  {
    id: 'contributing/checks',
    level: 'warning',
    summary: 'CONTRIBUTING has a section about checking a change, with the commands to run in a shell code block',
    check({ project, report }) {
      const file = project.contributing;
      if (!file) return;
      const { headings, codeBlocks } = file.doc;
      if (!headings.some((heading) => /\b(check|test|lint|valid|verif|quality|build)/i.test(heading.plain))) {
        // One finding for one cause: a file without the section has no command either.
        report({ file: file.path, line: 1, message: 'No section tells how to check a change: add one, such as "Check your change", with the commands to run in a `bash` block' });
      } else if (!codeBlocks.some((block) => RUNNABLE.has(block.lang))) {
        report({ file: file.path, line: 1, message: 'No command in a shell code block: give the exact commands that check a change' });
      }
    },
  },
  {
    id: 'contributing/submit',
    level: 'warning',
    summary: 'CONTRIBUTING has a section about submitting a change: pull request, merge request, or patch',
    check({ project, report }) {
      const file = project.contributing;
      if (!file) return;
      const pattern = /\b(pull requests?|merge requests?|patch(es)?|submit\w*|propos\w*|review\w*|workflow|PRs?|MRs?)\b/i;
      if (!file.doc.headings.some((heading) => pattern.test(heading.plain))) {
        report({ file: file.path, line: 1, message: 'No section tells how to submit a change: add one, such as "Open a pull request"' });
      }
    },
  },
  {
    id: 'contributing/commits',
    level: 'info',
    summary: 'CONTRIBUTING states the commit message convention',
    check({ project, report }) {
      const file = project.contributing;
      if (!file) return;
      const heading = file.doc.headings.some((item) => /\bcommits?\b/i.test(item.plain));
      const sentence = /\bcommit (messages?|subjects?|conventions?|format|style|titles?)\b|\bconventional commits\b|\bcommits? (follow|use|must|should|are)\b|\bsign[- ]off\b|\bDCO\b/i;
      if (!heading && !proseMatches(file, sentence)) {
        report({ file: file.path, line: 1, message: 'Nothing about commit messages: state the convention and show examples' });
      }
    },
  },
  {
    id: 'contributing/ai-policy',
    level: 'info',
    summary: 'CONTRIBUTING, or an `AI_POLICY.md` file, has a sentence or a section on contributions made with AI tools: accepted or not, and on which conditions',
    check({ project, report }) {
      const file = project.contributing;
      if (!file || project.hasAiPolicy || project.uncertain.has('ai')) return;
      const tool = /\b(AI|LLMs?|generative|language models?|coding (agents?|assistants?)|Copilot|ChatGPT|Claude|Codex|Cursor)\b/;
      const stance = /\b(no|not|never|don't|without|disclos\w*|accept\w*|welcome|allow\w*|declin\w*|discourag\w*|reject\w*|refus\w*|forbid\w*|forbidden|ban(ned|s)?|prohibit\w*|polic(y|ies)|accountab\w*|responsib\w*|answers? for|generated|assisted|must (understand|review|verify)|not permitted)\b/i;
      const heading = file.doc.headings.some((item) => /\b(AI|LLMs?|generative|machine[- ]generated)\b/.test(item.plain));
      const sentence = file.doc.lines.some((line, index) => {
        if (file.doc.kinds[index] !== 'prose') return false;
        return file.doc.visible[index].split(/(?<=[.!?])\s+/).some((part) => tool.test(part) && stance.test(part));
      });
      if (!heading && !sentence) {
        report({
          file: file.path,
          line: 1,
          message: 'No policy on AI-assisted contributions: say whether they\'re accepted, what to disclose, and who answers for them',
        });
      }
    },
  },
  {
    id: 'agents/exists',
    level: 'info',
    summary: 'The repository has an `AGENTS.md` at its root, the instruction file most coding agents read',
    check({ project, report }) {
      if (!project.uncertain.has('AGENTS.md') && !project.agents.some((agent) => agent.path === 'AGENTS.md')) {
        report({ file: 'AGENTS.md', line: 1, message: 'No AGENTS.md: add one that points agents to the rules and the checks to run' });
      }
    },
  },
  {
    id: 'agents/single-source',
    level: 'warning',
    summary: 'A root `CLAUDE.md` or `GEMINI.md` is a symbolic link to `AGENTS.md`, or imports it with `@AGENTS.md`: a mention in a sentence loads nothing',
    check({ project, report }) {
      for (const file of project.agents) {
        if (!['CLAUDE.md', '.claude/CLAUDE.md', 'GEMINI.md'].includes(file.path)) continue;
        if (file.symlink) {
          if (!/(^|\/)AGENTS\.md$/.test(file.symlink)) {
            report({ file: file.path, line: 1, message: `This symbolic link targets ${file.symlink}, not AGENTS.md` });
          }
          continue;
        }
        // Claude Code and Gemini CLI load another file only through an import: a mention in prose loads nothing.
        // An import is relative to the file that holds it.
        const wanted = file.path === '.claude/CLAUDE.md' ? '@../AGENTS.md' : '@AGENTS.md';
        const pattern = file.path === '.claude/CLAUDE.md' ? /(^|\s)@\.\.\/AGENTS\.md\b/m : /(^|\s)@(\.\/)?AGENTS\.md\b/m;
        if (!pattern.test(file.source)) {
          const hasShared = project.uncertain.has('AGENTS.md') || project.agents.some((agent) => agent.path === 'AGENTS.md');
          report({
            file: file.path,
            line: 1,
            message: hasShared
              ? `This file doesn't import AGENTS.md: write \`${wanted}\` here, or replace this file with a symbolic link`
              : `Only one tool reads this file: move the instructions every agent needs to an AGENTS.md, and write \`${wanted}\` here`,
          });
        }
      }
    },
  },
  {
    id: 'agents/legacy-file',
    level: 'info',
    summary: 'The repository has no `.cursorrules` or `.windsurfrules`: both tools replaced these files with a rules folder, and read `AGENTS.md`',
    check({ project, report }) {
      for (const file of project.agents) {
        if (file.path === '.cursorrules' || file.path === '.windsurfrules') {
          report({ file: file.path, line: 1, message: 'This file name is a legacy one: move its content to AGENTS.md, or to the rules folder of the tool' });
        }
      }
    },
  },
  {
    id: 'agents/size',
    level: 'warning',
    summary: 'An `AGENTS.md`, `CLAUDE.md`, or `GEMINI.md` holds at most 200 lines, and an `AGENTS.md` weighs less than 32 KiB with those of its parent folders, the default budget of Codex',
    check({ project, options, report }) {
      const agentsFiles = rootAgents(project).filter((file) => /(^|\/)AGENTS\.md$/.test(file.path));
      const seen = new Set();
      for (const file of rootAgents(project)) {
        if (!isMainAgentFile(file)) continue;
        if (/(^|\/)AGENTS\.md$/.test(file.path)) {
          // Codex concatenates the files from the root to the folder it works in.
          const folder = dirname(file.path) === '.' ? '' : `${dirname(file.path)}/`;
          const chain = agentsFiles.filter((other) => folder.startsWith(dirname(other.path) === '.' ? '' : `${dirname(other.path)}/`));
          const bytes = chain.reduce((sum, other) => sum + other.bytes, 0);
          if (bytes > 32 * 1024) {
            report({ file: file.path, line: 1, message: `${Math.round(bytes / 1024)} KiB with the AGENTS.md of its parent folders: Codex stops loading instructions beyond 32 KiB by default` });
          }
        }
        // An alias adds to the loading budget above. Its content only needs one edit.
        const source = file.target ?? file.path;
        if (seen.has(source)) continue;
        seen.add(source);
        if (file.lineCount > options.maxAgentLines) {
          report({
            file: file.path,
            line: options.maxAgentLines + 1,
            message: `${file.lineCount} lines, over the limit of ${options.maxAgentLines}: move the details to the guides it links to`,
          });
        }
      }
    },
  },
  {
    id: 'agents/emphasis',
    level: 'info',
    summary: 'An agent instruction file states its rules plainly: at most three words in capitals such as `IMPORTANT`, `NEVER`, or `MUST`',
    check({ project, options, report }) {
      const seen = new Set();
      for (const file of rootAgents(project)) {
        const source = file.target ?? file.path;
        if (seen.has(source)) continue;
        seen.add(source);
        const hits = [];
        file.doc.lines.forEach((line, index) => {
          // The marker of a callout, such as `> [!WARNING]`, isn't emphasis.
          if (file.doc.kinds[index] !== 'prose' || /^\s*>\s*\[!/.test(line)) return;
          for (const match of line.matchAll(/\b(IMPORTANT|CRITICAL|MUST|NEVER|ALWAYS|MANDATORY|WARNING|DO NOT)\b/g)) hits.push({ line: index + 1, word: match[0] });
        });
        if (hits.length > options.maxEmphasis) {
          const extra = hits[options.maxEmphasis];
          report({
            file: file.path,
            line: extra.line,
            message: `${hits.length} words in capitals such as "${extra.word}": when everything is emphasized, nothing is. State each rule and its reason plainly`,
          });
        }
      }
    },
  },
  {
    id: 'agents/personal-files',
    level: 'warning',
    summary: 'Personal instruction files, such as `CLAUDE.local.md`, `AGENTS.local.md`, or `.claude/settings.local.json`, aren\'t committed',
    check({ project, report }) {
      if (!project.committed) return;
      for (const path of project.committed) {
        if (/(^|\/)(CLAUDE\.local\.md|AGENTS\.local\.md|\.claude\/settings\.local\.json)$/.test(path)) {
          report({ file: path, line: 1, message: 'This file holds personal preferences: remove it from Git and add it to .gitignore' });
        }
      }
    },
  },
  {
    id: 'agents/checks',
    level: 'warning',
    summary: '`AGENTS.md` gives the commands that check a change, or links to the CONTRIBUTING section that does',
    check({ project, report }) {
      const file = project.agents.find((agent) => agent.path === 'AGENTS.md' && !agent.alias);
      if (!file) return;
      const hasCommand =
        file.doc.codeBlocks.some((block) => RUNNABLE.has(block.lang)) ||
        file.doc.lines.some((line, index) => file.doc.kinds[index] === 'prose' && inlineCodeSpans(line).some((span) => /\s/.test(span.text) || /^(make|just|task|pytest|tox|nox|rake|mage|ninja|bazel|ctest)$/.test(span.text)));
      const linksToGuide = file.doc.links.some((link) => /contributing/i.test(link.url));
      if (!hasCommand && !linksToGuide) {
        report({
          file: file.path,
          line: 1,
          message: 'No command and no link to CONTRIBUTING: tell agents which checks prove that a change is done',
        });
      }
    },
  },
];
