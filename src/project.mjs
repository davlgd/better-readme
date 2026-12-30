// Discovers what a repository contains: its documentation files, the commands its
// manifests declare, and the files it tracks. Rules read this model, never the disk.

import { currentTree, lstatSync, readFileSync, readdirSync, realpathSync } from './files.mjs';
import { dirname, join, normalize, relative, resolve, sep } from 'node:path';

import { ConfigError, entryAt, internalEntry, isNested } from './documents.mjs';
import { git } from './git.mjs';
import { readInterfaces } from './interfaces.mjs';
import { readHistory } from './history.mjs';
import { parseMarkdown } from './markdown.mjs';
import { covers, ruleText, selectGroups, SKIPPED_DIRS } from './selection.mjs';

// GitHub displays the first README it finds in this order.
const README_DIRS = ['.github', '', 'docs'];
const CONTRIBUTING_DIRS = ['.github', '', 'docs'];
// Instruction files at fixed paths, which coding agents load for the whole repository.
const ROOT_AGENT_FILES = [
  'AGENTS.md',
  'AGENTS.override.md',
  'CLAUDE.md',
  '.claude/CLAUDE.md',
  'GEMINI.md',
  '.github/copilot-instructions.md',
  '.cursorrules',
  '.windsurfrules',
];
// Folders of rule files, with the file names each tool reads there.
const AGENT_RULE_DIRS = [
  ['.cursor/rules', /\.mdc$/i],
  ['.claude/rules', /\.md$/i],
  ['.github/instructions', /\.instructions\.md$/i],
  ['.windsurf/rules', /\.md$/i],
  ['.devin/rules', /\.md$/i],
];
const NESTED_AGENT_FILE = /(^|\/)(AGENTS|AGENTS\.override|CLAUDE|GEMINI)\.md$/;
// Folders whose instruction files belong to other projects, or are test data.
const FOREIGN_DIR = /(^|\/)(node_modules|vendor|third_party|fixtures|__fixtures__|testdata|test-data|examples?|templates?)\//;
const LICENSE_FILE = /^(?:[a-z0-9.]+[-_])?(licen[cs]e|copying|unlicense)(?:[-_.][\w.-]*)?$/i;
const CODE_EXTENSION = /\.(c?[jt]sx?|mjs|py|rb|go|rs|sh|json|ya?ml|toml|lock)$/i;

// Recognizes a license from the first lines of its file, as an SPDX identifier.
const LICENSE_SIGNATURES = [
  ['MIT-0', /MIT No Attribution/i],
  ['MIT', /\bMIT License\b|Permission is hereby granted, free of charge/i],
  ['Apache-2.0', /Apache License\s+Version 2\.0/i],
  ['AGPL-3.0', /GNU AFFERO GENERAL PUBLIC LICENSE\s+Version 3/i],
  ['LGPL-3.0', /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 3/i],
  ['LGPL-2.1', /GNU LESSER GENERAL PUBLIC LICENSE\s+Version 2\.1/i],
  ['GPL-3.0', /GNU GENERAL PUBLIC LICENSE\s+Version 3/i],
  ['GPL-2.0', /GNU GENERAL PUBLIC LICENSE\s+Version 2/i],
  ['MPL-2.0', /Mozilla Public License,? Version 2\.0/i],
  ['BSD-3-Clause', /Redistribution and use in source and binary forms[\s\S]*Neither the name/i],
  ['BSD-2-Clause', /Redistribution and use in source and binary forms/i],
  ['ISC', /\bISC License\b|Permission to use, copy, modify, and\/or distribute this software/i],
  ['Unlicense', /This is free and unencumbered software released into the public domain/i],
  ['CC0-1.0', /CC0 1\.0 Universal/i],
  ['BSL-1.0', /Boost Software License - Version 1\.0/i],
  ['EUPL-1.2', /EUROPEAN UNION PUBLIC LICENCE v\. ?1\.2/i],
];

function listDir(path, onError) {
  try {
    return readdirSync(path);
  } catch {
    onError?.();
    return [];
  }
}

function findFile(root, dirs, pattern, onUnavailable) {
  for (const dir of dirs) {
    const folder = dir ? internalEntry(root, dir) : null;
    if (folder?.refused || folder?.missing) onUnavailable?.(dir, folder.missing);
    if (dir && !folder?.entry?.isDirectory()) continue;
    let names;
    try {
      names = readdirSync(join(root, folder?.name ?? ''));
    } catch {
      onUnavailable?.(dir || '.');
      continue;
    }
    for (const name of names) {
      if (!pattern.test(name)) continue;
      const path = dir ? dir + '/' + name : name;
      const source = internalEntry(root, path);
      if (source?.entry?.isFile()) return path;
      if (source?.refused || source?.missing) onUnavailable?.(path, source.missing);
    }
  }
  return null;
}

function readSource(root, path, unavailable, parse = (text) => text) {
  const source = internalEntry(root, path);
  if (!source) return null;
  const value = source.entry?.isFile() ? readText(join(root, source.name)) : null;
  if (value == null) unavailable.add(path);
  return value == null ? null : parse(value);
}

function readText(path) {
  try {
    if (!path) return null;
    const info = lstatSync(path);
    if (!info.isFile() || info.size > 4 * 1024 * 1024) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function parseObject(text) {
  try {
    const value = JSON.parse(text);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function miseFileTasks(root, folder, prefix, tasks, lenient, parents, unavailable, budget) {
  const location = internalEntry(root, folder);
  if (!location) return;
  if (!location.entry?.isDirectory() || parents.has(location.name) || --budget.folders < 0) {
    unavailable.add(folder);
    lenient.add('mise');
    return;
  }
  const ancestors = new Set(parents).add(location.name);
  let names;
  try {
    names = readdirSync(join(root, location.name));
  } catch {
    unavailable.add(folder);
    lenient.add('mise');
    return;
  }
  if (!location.name) {
    unavailable.add(folder);
    return lenient.add('mise');
  }
  for (const entry of names) {
    const file = location.name + '/' + entry;
    const source = internalEntry(root, file);
    const name = prefix + entry.replace(/\.[^.]+$/, '');
    if (source?.entry?.isDirectory()) miseFileTasks(root, file, `${name}:`, tasks, lenient, ancestors, unavailable, budget);
    else if (!source?.entry?.isFile()) {
      unavailable.add(file);
      lenient.add('mise');
    } else if (/^_default(\.[^.]+)?$/.test(entry) && prefix) tasks.add(prefix.slice(0, -1));
    else tasks.add(name);
  }
}

/** Collects the task names each task runner of the repository declares. */
function readCommands(root, unavailable, scope = '.') {
  // Resolve a component's own entries relative to the repository boundary.
  // A deliberate link can share a manifest without implicit parent lookup.
  const at = (name) => scope === '.' ? name : scope + '/' + name;
  /** @type {Record<string, Set<string>|null>} */
  const commands = { npm: null, make: null, just: null, mise: null, task: null, composer: null, deno: null };
  // Runners whose manifest can declare tasks this scan can't see.
  const lenient = new Set();
  // A component may be absent from one revision. Do not query each possible
  // manifest in a missing scope or borrow the parent project's declarations.
  const tree = currentTree();
  if (tree && scope !== '.' && !tree.directories.has(scope)) return { commands, lenient, pkg: null };

  const entries = new Set(listDir(join(root, scope), () => {
    unavailable.add(scope);
    for (const runner of Object.keys(commands)) lenient.add(runner);
  }));
  function manifest(name, runner, field) {
    const value = entries.has(name) ? readSource(root, at(name), unavailable, parseObject) : null;
    const tasks = value?.[field];
    if (!value || Array.isArray(value)) {
      if (entries.has(name)) lenient.add(runner);
      return null;
    }
    // Keep independent metadata when only the task list is unusable.
    if (tasks !== undefined && (!tasks || typeof tasks !== 'object' || Array.isArray(tasks))) {
      lenient.add(runner);
      return { ...value, [field]: undefined };
    }
    return value;
  }
  const pkg = manifest('package.json', 'npm', 'scripts');
  if (pkg) commands.npm = new Set(Object.keys(pkg.scripts ?? {}));

  function taskFile(runner, names) {
    const candidates = names.filter((name) => entries.has(name));
    if (!candidates.length) return null;
    const source = candidates.length === 1 ? readSource(root, at(candidates[0]), unavailable) : null;
    if (source == null) lenient.add(runner);
    return source;
  }
  const makefile = taskFile('make', ['GNUmakefile', 'makefile', 'Makefile']);
  if (makefile != null) {
    commands.make = new Set();
    for (const match of makefile.matchAll(/^([A-Za-z0-9_.%/-]+(?:[ \t]+[A-Za-z0-9_.%/-]+)*)[ \t]*:(?!=)/gm)) {
      match[1].split(/\s+/).forEach((target) => commands.make.add(target));
    }
    // Included makefiles, pattern rules, and targets built from variables.
    if (/^-?include\s/m.test(makefile) || /^[^\n#:=]*[%$][^\n:=]*:(?!=)/m.test(makefile)) lenient.add('make');
  }

  const justfile = taskFile('just', ['justfile', 'Justfile', '.justfile']);
  if (justfile != null) {
    commands.just = new Set();
    for (const match of justfile.matchAll(/^@?([A-Za-z_][A-Za-z0-9_-]*)(?:[ \t]+[^:\n]*)?:(?!=)/gm)) commands.just.add(match[1]);
    for (const match of justfile.matchAll(/^alias[ \t]+([A-Za-z_][A-Za-z0-9_-]*)[ \t]*:=/gm)) commands.just.add(match[1]);
    if (/^(import|mod)\b/m.test(justfile)) lenient.add('just');
  }

  const mise = taskFile('mise', ['mise.toml', '.mise.toml']);
  const miseTasks = new Set();
  for (const dir of ['mise-tasks', '.mise/tasks', '.mise-tasks', '.config/mise/tasks']) {
    miseFileTasks(root, at(dir), '', miseTasks, lenient, new Set([scope]), unavailable, { folders: 128 });
  }
  if (mise != null || miseTasks.size > 0) {
    commands.mise = miseTasks;
    for (const match of (mise ?? '').matchAll(/^\[tasks\.(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_:-]+))\]/gm)) {
      commands.mise.add(match[1] ?? match[2] ?? match[3]);
    }
    const table = /^\[tasks\]\s*\n((?:(?!\[).*\n?)*)/m.exec(mise ?? '');
    if (table) {
      for (const match of table[1].matchAll(/^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_:-]+))\s*=/gm)) {
        commands.mise.add(match[1] ?? match[2] ?? match[3]);
      }
    }
    for (const match of (mise ?? '').matchAll(/^alias\s*=\s*(.+)$/gm)) {
      for (const alias of match[1].matchAll(/["']([^"']+)["']/g)) commands.mise.add(alias[1]);
    }
    if (/^\[task_config\]|^includes\s*=/m.test(mise ?? '')) lenient.add('mise');
  }

  const taskfile = taskFile('task', ['Taskfile.yml', 'Taskfile.yaml']);
  if (taskfile != null) {
    commands.task = new Set();
    const tasks = /^tasks:\s*\n((?:(?:[ \t]+.*|\s*)\n?)*)/m.exec(taskfile);
    if (tasks) {
      const indent = /^([ \t]+)\S/m.exec(tasks[1])?.[1] ?? '  ';
      for (const match of tasks[1].matchAll(new RegExp(`^${indent}["']?([A-Za-z0-9_:.-]+)["']?:`, 'gm'))) commands.task.add(match[1]);
      for (const match of tasks[1].matchAll(/^\s+aliases:\s*\[([^\]]*)\]/gm)) {
        match[1].split(',').forEach((alias) => commands.task.add(alias.trim().replace(/^["']|["']$/g, '')));
      }
      if (/^\s+aliases:\s*$/m.test(tasks[1])) lenient.add('task');
    }
    if (/^includes:/m.test(taskfile)) lenient.add('task');
  }

  const composer = manifest('composer.json', 'composer', 'scripts');
  if (composer) commands.composer = new Set(Object.keys(composer.scripts ?? {}));

  const deno = manifest('deno.json', 'deno', 'tasks') ?? manifest('deno.jsonc', 'deno', 'tasks');
  if ((entries.has('deno.json') && entries.has('deno.jsonc')) || (deno && lenient.has('npm'))) lenient.add('deno');
  // `deno task` also runs the scripts of package.json.
  if (deno) commands.deno = new Set([...Object.keys(deno.tasks ?? {}), ...(commands.npm ?? [])]);

  return { commands, lenient, pkg };
}

function licenseOfFile(text) {
  if (!text) return null;
  const head = text.slice(0, 4000);
  return LICENSE_SIGNATURES.find(([, pattern]) => pattern.test(head))?.[0] ?? null;
}

/** Reads the license and the publication target the manifests declare. */
function readManifests(root, pkg, unavailable) {
  const declared = [];
  let registry = null;
  let isPrivate = false;
  if (pkg) {
    if (typeof pkg.license === 'string') declared.push({ manifest: 'package.json', license: pkg.license });
    // "private" only keeps a package off the npm registry: it says nothing about the license.
    if (pkg.private !== true && pkg.name) registry = 'npm';
  }
  const cargo = readSource(root, 'Cargo.toml', unavailable);
  if (cargo != null) {
    const license = /^license\s*=\s*"([^"]+)"/m.exec(cargo);
    if (license) declared.push({ manifest: 'Cargo.toml', license: license[1] });
    if (/^\[package\]/m.test(cargo) && !/^publish\s*=\s*false/m.test(cargo)) registry = 'crates.io';
  }
  const pyproject = readSource(root, 'pyproject.toml', unavailable);
  if (pyproject != null) {
    const license = /^license\s*=\s*"([^"]+)"/m.exec(pyproject) ?? /^license\s*=\s*\{\s*text\s*=\s*"([^"]+)"/m.exec(pyproject);
    if (license) declared.push({ manifest: 'pyproject.toml', license: license[1] });
    if (/^\[project\]/m.test(pyproject)) registry = 'PyPI';
  }
  const composer = readSource(root, 'composer.json', unavailable, parseObject);
  if (composer && typeof composer.license === 'string') declared.push({ manifest: 'composer.json', license: composer.license });
  if (declared.some(({ license }) => /^(UNLICENSED|proprietary)$/i.test(license.trim()))) isPrivate = true;
  return { declared, registry, isPrivate };
}

/** Returns the `owner/name` of the GitHub repository, from the Git remote or the manifest. */
function githubSlug(root, pkg) {
  const manifest = typeof pkg?.repository === 'string' ? pkg.repository : pkg?.repository?.url;
  const remote = currentTree() ? null : git(root, ['remote', 'get-url', 'origin'])?.trim();
  const url = remote || manifest;
  if (typeof url !== 'string') return null;
  // Only a manifest can use package shorthand. A remote with the same
  // spelling may just name a local directory.
  const full = /^(?:[a-z][\w+.-]*:\/\/)?(?:[^/\s@]+@)?github\.com[:/]([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;
  const short = /^(?:github:)?([\w-]+)\/([\w.-]+?)(?:\.git)?\/?$/i;
  const match = full.exec(url) ?? (remote ? null : short.exec(url));
  return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

/** Lists the files of the repository that Git doesn't ignore, or walks the tree without Git. */
function listFiles(root, unavailable) {
  const tree = currentTree();
  if (tree) return { files: [...tree.entries.keys()], fromGit: true, tree };
  const out = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard']);
  if (out != null) {
    // The index still lists paths deleted from the working directory.
    const deleted = new Set((git(root, ['ls-files', '-z', '--deleted']) ?? '').split('\0'));
    // Git may also list entries below an unreadable directory as deleted.
    // Keep those candidates so the document walk can report the gap.
    const files = out.split('\0').filter((path) => path && (!deleted.has(path) || internalEntry(root, path)));
    return { files, fromGit: true };
  }
  // Without Git, honor the folders the root .gitignore names, and stay shallow.
  const patterns = new Set(
    (readText(join(root, '.gitignore')) ?? '')
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith('#') && !/[*?![\]\\]/.test(line)),
  );
  const ignored = (path, directory) => {
    const parts = path.split('/');
    for (let i = 0; i < parts.length; i++) {
      const prefix = parts.slice(0, i + 1).join('/');
      const dir = directory || i < parts.length - 1;
      for (const candidate of [parts[i], prefix, '/' + prefix]) {
        if (patterns.has(candidate) || (dir && patterns.has(candidate + '/'))) return true;
      }
    }
    return false;
  };
  const files = [];
  const walk = (dir, depth) => {
    for (const entry of listDir(join(root, dir), () => unavailable.add(dir || '.'))) {
      const path = dir ? `${dir}/${entry}` : entry;
      let stat;
      try {
        stat = lstatSync(join(root, path));
      } catch {
        unavailable.add(path);
        continue;
      }
      if (ignored(path, stat.isDirectory())) continue;
      if (stat.isDirectory()) {
        if (depth < 4 && !SKIPPED_DIRS.has(entry)) walk(path, depth + 1);
      } else {
        files.push(path);
      }
    }
  };
  walk('', 0);
  return { files, fromGit: false, ignored };
}

// A file listing can omit unreadable directories and list a directory
// link as one file. Report those gaps without following a nested link.
function probeRules(root, folder, dir, unavailable, budget, depth = 0) {
  if (depth > 8 || --budget.folders < 0) {
    unavailable.add(dir);
    return;
  }
  for (const name of listDir(join(root, folder), () => unavailable.add(dir))) {
    const path = dir + '/' + name;
    if (name.toLowerCase() === '.git') continue;
    if (--budget.entries < 0) {
      unavailable.add(dir);
      return;
    }
    const real = folder + '/' + name;
    try {
      const entry = lstatSync(join(root, real));
      if (entry.isDirectory()) probeRules(root, real, path, unavailable, budget, depth + 1);
      else if (entry.isSymbolicLink() && !internalEntry(root, real)?.entry?.isFile()) unavailable.add(path);
    } catch {
      unavailable.add(path);
    }
  }
}

function documentSource(root, path) {
  path = path.split(sep).join('/');
  const result = internalEntry(root, path);
  if (!result?.entry?.isFile()) return null;
  return { target: result.name === path ? null : result.name, symlink: result.symlink };
}

function loadDocument(root, path, role) {
  const location = documentSource(root, path);
  if (!location) return null;
  const { target, symlink } = location;
  const source = readText(join(root, target ?? path));
  if (source == null) return null;
  const doc = parseMarkdown(source);
  // A final newline doesn't start a line.
  const lineCount = doc.lines.length - (doc.lines.at(-1) === '' ? 1 : 0);
  return { path, role, source, symlink, target, alias: false, bytes: Buffer.byteLength(source), lineCount, doc };
}

/**
 * Builds the model of a repository.
 * @param {string} root
 * @param {{include?: string[], documents?: object[], groups?: object[]}} [options]
 */
export function loadProject(root, options = {}) {
  root = resolve(root);
  const unavailable = new Set();
  const listing = listFiles(root, unavailable);
  const { files, fromGit } = listing;
  const selection = selectGroups(root, options.groups ?? [], listing, unavailable);

  const uncertain = new Set();
  const track = (role) => (path, missing = false) => {
    unavailable.add(path);
    if (!missing) uncertain.add(role);
  };
  const readmePath = findFile(root, README_DIRS, /^readme(\.(md|markdown|mdown))?$/i, track('readme'));
  const otherReadme = readmePath ? null : findFile(root, README_DIRS, /^readme\.(rst|txt|adoc|asciidoc|org)$/i, track('readme'));
  const contributingPath = findFile(root, CONTRIBUTING_DIRS, /^contributing(\.(md|markdown))?$/i, track('contributing'));
  const policyDirs = ['', '.github', 'docs'];
  const hasSecurityPolicy = Boolean(findFile(root, policyDirs, /^security(\.(md|txt))?$/i, track('security')));
  const hasAiPolicy = Boolean(findFile(root, policyDirs, /^ai[-_](policy|usage|contributions?)(\.md)?$/i, track('ai')));

  const agentPaths = ROOT_AGENT_FILES.filter((file) => {
    const location = internalEntry(root, file);
    if (location?.refused || location?.missing) track(file)(file, location.missing);
    return location?.entry?.isFile();
  });
  const ruleDirs = [...AGENT_RULE_DIRS];
  const isRuleFile = (path) => ruleDirs.some(([dir, pattern]) => path.startsWith(`${dir}/`) && pattern.test(path));
  const unlisted = [];
  // The listing includes files under the real folder, even when the
  // instruction directory or its parent is an alias.
  for (const [dir, pattern] of AGENT_RULE_DIRS) {
    const folder = internalEntry(root, dir);
    if (folder?.refused || folder?.missing) unavailable.add(dir);
    if (!folder?.entry?.isDirectory()) continue;
    if (!folder.name || dir.startsWith(folder.name + '/')) {
      // A recursive alias must not reclassify a whole tree as instructions.
      unavailable.add(dir);
      continue;
    }
    probeRules(root, folder.name, dir, unavailable, { folders: 256, entries: 10000 });
    if (folder.name !== dir) ruleDirs.push([folder.name, pattern]);
    const prefix = folder.name + '/';
    let found = false;
    for (const file of files) {
      if (!file.startsWith(prefix) || !pattern.test(file)) continue;
      agentPaths.push(dir + '/' + file.slice(prefix.length));
      found = true;
    }
    if (!found && dir !== folder.name) unlisted.push({ dir, prefix, pattern });
  }
  for (const file of files) {
    if (NESTED_AGENT_FILE.test(file) && file.includes('/') && !FOREIGN_DIR.test(file) && !agentPaths.includes(file)) agentPaths.push(file);
  }

  const guidePaths = [];
  const missingIncludes = [];
  for (const entry of options.include ?? []) {
    const path = normalize(entry).split(sep).join('/').replace(/\/$/, '');
    const info = path === '.' ? lstatSync(realpathSync(root)) : entryAt(root, path, true);
    if (!info || (!info.isDirectory() && !info.isFile())) {
      missingIncludes.push(entry);
    } else if (info.isDirectory()) {
      // A folder is read with its subfolders: skills live one level down, in `skills/<name>/SKILL.md`.
      const walk = (dir, depth) => {
        for (const name of listDir(join(root, dir), () => unavailable.add(dir))) {
          const entry = dir === '.' ? name : dir + '/' + name;
          let info;
          try {
            info = lstatSync(join(root, entry));
          } catch {
            unavailable.add(entry);
            continue;
          }
          if (info.isSymbolicLink()) {
            selection.omit(entry, 'link-or-unreadable');
            continue;
          }
          if (info.isDirectory()) {
            if (depth < 4 && !SKIPPED_DIRS.has(name)) walk(entry, depth + 1);
            else selection.omit(entry, depth >= 4 ? 'depth-limit' : 'skipped-folder');
          } else if (/\.(md|markdown)$/i.test(name) || isRuleFile(entry)) {
            guidePaths.push(entry);
          }
        }
      };
      walk(path, 0);
    } else {
      guidePaths.push(path);
    }
  }

  const reservedInstruction = (path) => {
    if (/(^|\/)(SKILL|AGENTS|AGENTS\.override|CLAUDE|GEMINI)\.md$/i.test(path) || ruleText(path) || isRuleFile(path)) return true;
    const scope = selection.members.get(path)?.scope;
    const local = scope && scope !== '.' && path.startsWith(scope + '/') ? path.slice(scope.length + 1) : path;
    // Explicitly selected files at the component root keep their instruction checks.
    const relative = local.toLowerCase();
    return ROOT_AGENT_FILES.some((file) => file.toLowerCase() === relative)
      || AGENT_RULE_DIRS.some(([dir, pattern]) => relative.startsWith(dir + '/') && pattern.test(relative));
  };

  const documents = new Map();
  let totalBytes = 0;
  const read = (path, role) => {
    const file = loadDocument(root, path, role);
    if (file) totalBytes += file.bytes;
    if (totalBytes > 32 * 1024 * 1024 || documents.size >= 4096) {
      throw new ConfigError('Documentation exceeds 32 MiB or 4096 files, including linked pages. Select fewer files');
    }
    return file;
  };
  const unread = new Set();
  const add = (path, role) => {
    if (!path || documents.has(path) || unread.has(path)) return;
    const document = read(path, role);
    if (document) {
      document.instruction = role === 'agent' || (role === 'guide' && reservedInstruction(path));
      document.rootRule = role === 'agent' && isRuleFile(path);
      documents.set(path, document);
    } else {
      unread.add(path);
      const location = internalEntry(root, path);
      if (location) track(role === 'agent' ? path : role)(path, location.missing);
      if (location) selection.omit(path, 'unreadable-or-large', selection.members.get(path)?.name);
    }
  };
  add(readmePath, 'readme');
  add(contributingPath, 'contributing');
  agentPaths.forEach((path) => add(path, 'agent'));
  const reservedPaths = new Set([...ROOT_AGENT_FILES, ...documents.keys()]);
  for (const { target } of documents.values()) if (target) reservedPaths.add(target);
  const histories = [];
  for (const selection of options.documents ?? []) {
    const { path, kind, versionSource } = selection;
    const reserved = reservedPaths.has(path) || reservedInstruction(path)
      || /^(?:(?:docs|\.github)\/)?(?:readme|contributing)\.(?:md|markdown)$/i.test(path);
    if (reserved) throw new ConfigError(`${path} already has a documentation role`);
    if (!entryAt(root, path)?.isFile()) throw new ConfigError(`Expected a local Markdown file for ${kind}: ${path}`);
    add(path, kind);
    if (!documents.has(path)) throw new ConfigError(`Cannot read ${kind}: ${path}`);
    const file = documents.get(path);
    file.historical = kind === 'history' || kind === 'archive';
    if (kind === 'history') {
      const version = versionSource && entryAt(root, versionSource)?.isFile()
        ? parseObject(readText(join(root, versionSource)))?.version : null;
      const history = readHistory(file, selection, version);
      histories.push(history);
      file.releaseLines = new Set(history.entries.map(({ line }) => line));
      file.unreleasedLines = new Set(history.unreleased);
      file.unrecognizedLines = history.unrecognized;
    }
  }
  // A skill is an instruction file too, and so is an agent file of a folder that is skipped by default: once named, both get the rules of agent files.
  for (const path of guidePaths) {
    // Keep the task context of lowercase guides selected by older include
    // configurations. They still get the stricter instruction safety rules.
    const agent = selection.members.has(path) ? reservedInstruction(path)
      : /(^|\/)(SKILL|AGENTS|AGENTS\.override|CLAUDE|GEMINI)\.md$/.test(path) || isRuleFile(path);
    add(path, agent ? 'agent' : 'guide');
  }
  for (const [path, group] of selection.members) {
    add(path, reservedInstruction(path) ? 'agent' : 'guide');
    const file = documents.get(path);
    if (file) file.group = group;
  }
  for (const { dir, prefix, pattern } of unlisted) {
    if (![...documents.keys()].some((path) => path.startsWith(prefix) && pattern.test(path))) unavailable.add(dir);
  }
  // A symbolic link to a file that is checked anyway is an alias: it's read once.
  for (const document of documents.values()) {
    // A guide must never replace the stricter checks of an instruction file.
    const target = document.target && documents.get(document.target);
    if (!target || target.role !== document.role) continue;
    // The automatic alias still needs root checks when its target is nested.
    if (!isNested(document) && isNested(target)) continue;
    if (target.group && dirname(document.path) === dirname(target.path) && covers(target.group, document.path)) {
      document.group ??= target.group;
    }
    document.alias = document.group === target.group;
  }

  const { commands, lenient, pkg } = readCommands(root, unavailable);
  const manifests = readManifests(root, pkg, unavailable);
  // A refused manifest may contain the project's only declaration that
  // its code is proprietary. A known missing target cannot contain it.
  for (const name of ['package.json', 'Cargo.toml', 'pyproject.toml', 'composer.json']) {
    if (unavailable.has(name) && !internalEntry(root, name)?.missing) {
      uncertain.add('manifest');
      if (name === 'pyproject.toml') uncertain.add('registry');
    }
  }
  const licenseFiles = [];
  const licenseFamilies = [];
  let incompleteLicenses = false;
  for (const name of listDir(root)) {
    if (!LICENSE_FILE.test(name) || CODE_EXTENSION.test(name)) continue;
    const source = internalEntry(root, name);
    if (source?.entry?.isFile()) {
      licenseFiles.push(name);
      const text = readText(join(root, source.name));
      if (text == null) {
        incompleteLicenses = true;
        unavailable.add(name);
      }
      const family = licenseOfFile(text);
      if (family) licenseFamilies.push(family);
    } else if (source?.refused || source?.missing) {
      if (source.refused) incompleteLicenses = true;
      unavailable.add(name);
    }
  }
  const licenses = internalEntry(root, 'LICENSES');
  if (licenses?.entry?.isDirectory()) licenseFiles.push('LICENSES');
  if (licenses?.refused || licenses?.missing) {
    if (licenses.refused) incompleteLicenses = true;
    unavailable.add('LICENSES');
  }

  // Names of each folder, as written on disk: macOS and Windows ignore the case, Linux and GitHub don't.
  const listings = new Map();
  const exists = (path) => {
    const absolute = resolve(root, path);
    if (absolute !== root && !absolute.startsWith(root + sep)) return null; // outside the repository
    const key = relative(root, absolute).split(sep).join('/');
    const unknown = () => {
      unavailable.add(key);
      return null;
    };
    let current = root;
    for (const segment of relative(root, absolute).split(sep).filter(Boolean)) {
      if (!listings.has(current)) {
        try {
          listings.set(current, new Set(readdirSync(current)));
        } catch (error) {
          return ['ENOENT', 'ENOTDIR'].includes(error.code) ? false : unknown();
        }
      }
      if (!listings.get(current).has(segment)) return false;
      current = join(current, segment);
      try {
        if (current !== absolute && listing.tree?.entries.get(relative(root, current).split(sep).join('/'))?.mode === '160000') return null;
        if (lstatSync(current).isSymbolicLink()) {
          const source = internalEntry(root, key);
          return source?.refused ? unknown() : Boolean(source?.entry);
        }
      } catch {
        return unknown();
      }
    }
    return true;
  };

  let ignored = null;
  const asked = new Map();
  const contexts = new Map([['.', { commands, lenient, pkg }]]);
  const slug = githubSlug(root, pkg);
  const byRole = (role) => [...documents.values()].filter((document) => document?.role === role);
  // The inventory and any version sources share a bounded read budget.
  let inventoryBytes = 0;
  const cache = new Map();
  const interfaces = readInterfaces(options.interfaces ?? [], (path) => {
    if (cache.has(path)) return cache.get(path);
    const entry = entryAt(root, path);
    if (!entry?.isFile() || entry.size > 1024 * 1024 || inventoryBytes + entry.size > 8 * 1024 * 1024) return null;
    inventoryBytes += entry.size;
    const value = parseObject(readText(join(root, path)));
    cache.set(path, value);
    return value;
  });
  const project = {
    interfaces,
    root,
    selection() {
      const counts = new Map();
      for (const file of project.documents) {
        const { group } = file;
        if (!group) continue;
        const stats = counts.get(group) ?? { files: 0, unscoped: 0 };
        stats.files++;
        if (!group.scope && isNested(file)) stats.unscoped++;
        counts.set(group, stats);
      }
      const groups = (options.groups ?? []).map((group) => {
        const { name, scope, version } = group;
        const { files, unscoped } = counts.get(group) ?? { files: 0, unscoped: 0 };
        const versionSource = version && files > unscoped
          ? (scope && scope !== '.' ? scope + '/package.json' : 'package.json') : null;
        const actual = versionSource ? project.context({ group }).pkg?.version : undefined;
        const status = !version ? 'not-requested' : typeof actual !== 'string' || !actual
          ? 'unavailable' : version === actual ? 'match' : 'mismatch';
        return { name, scope, version, versionSource, status, files, unscoped };
      });
      return { ...selection.describe(documents), groups };
    },
    readme: readmePath ? (documents.get(readmePath) ?? null) : null,
    otherReadme,
    contributing: contributingPath ? (documents.get(contributingPath) ?? null) : null,
    agents: byRole('agent'),
    get documents() {
      return [...documents.values()].filter((document) => document && document.role !== 'linked');
    },
    missingIncludes,
    get unavailable() {
      return [...unavailable];
    },
    histories,
    readmes: ['.github', ''].map((dir) => findFile(root, [dir], /^readme(\.(md|markdown|mdown|rst|txt|adoc))?$/i)).filter(Boolean),
    contributings: CONTRIBUTING_DIRS.map((dir) => findFile(root, [dir], /^contributing(\.(md|markdown))?$/i)).filter(Boolean),
    licenseFiles,
    incompleteLicenses,
    licenseFamilies: incompleteLicenses ? [] : licenseFamilies,
    declaredLicenses: manifests.declared,
    isPrivate: manifests.isPrivate,
    registry: manifests.registry,
    github: slug,
    // Names under which a reader may have cloned the repository.
    names: new Set([!listing.tree && root.split(sep).pop(), pkg?.name, slug?.split('/')[1]].filter((name) => typeof name === 'string' && name).map((name) => name.toLowerCase())),
    hasSecurityPolicy,
    hasAiPolicy,
    uncertain,
    context(file) {
      const scope = file.group?.scope ?? '.';
      if (scope === '.') return project;
      const at = (path) => `${scope}/${path}`;
      if (!contexts.has(scope)) contexts.set(scope, readCommands(root, unavailable, scope));
      const local = contexts.get(scope);
      return {
        scope, commands: local.commands, lenientRunners: local.lenient, pkg: local.pkg,
        names: new Set(), exists: (path) => exists(at(path)),
        isDirectory: (path) => project.isDirectory(at(path)), isIgnored: (path, dir) => project.isIgnored(at(path), dir),
      };
    },
    commands,
    lenientRunners: lenient,
    pkg,
    files: new Set(files),
    committed: listing.tree ? files : fromGit ? (git(root, ['ls-files', '-z'])?.split('\0').filter(Boolean) ?? null) : null,
    exists,
    isDirectory(path) {
      const present = exists(path);
      if (present !== true) return present === null;
      const location = internalEntry(root, relative(root, resolve(root, path)).split(sep).join('/'));
      return Boolean(location?.entry?.isDirectory());
    },
    /** Tells whether Git ignores a path, which then holds generated or local files. */
    isIgnored(path, directory = false) {
      // A revision has no worktree for ignore lookups. Skip speculative
      // inline paths in comparisons. Relative links still use the full tree.
      if (listing.tree) return true;
      if (!fromGit) return listing.ignored(path, directory);
      // One call lists what Git ignores, as files and as whole folders.
      ignored ??= (git(root, ['ls-files', '-z', '--others', '--ignored', '--exclude-standard', '--directory']) ?? '').split('\0').filter(Boolean);
      if (ignored.some((entry) => (entry.endsWith('/') ? `${path}/`.startsWith(entry) : entry === path))) return true;
      // A file that doesn't exist isn't listed: ask Git about it, a limited number of times.
      const query = directory ? path + '/' : path;
      if (!asked.has(query) && asked.size < 50) asked.set(query, git(root, ['check-ignore', '--', query]) != null);
      return asked.get(query) ?? false;
    },
    /** Loads another Markdown file of the repository, to check the anchors a link targets. */
    document(path) {
      const key = relative(root, resolve(root, path)).split(sep).join('/');
      if (unread.has(key)) return null;
      if (!documents.has(key)) {
        const target = read(key, 'linked');
        if (!target && exists(key) === true) unavailable.add(key);
        if (!target) selection.omit(key, 'anchor-unavailable');
        documents.set(key, target);
      }
      return documents.get(key);
    },
  };
  return project;
}
