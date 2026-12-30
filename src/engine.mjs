// Runs the rules against a repository, and applies the configuration and the inline directives.

import { lstatSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

import { ConfigError, validateDocuments } from './documents.mjs';
import { EDITION } from './edition.mjs';
import { validateInterfaces } from './interfaces.mjs';
import { validateGroups } from './selection.mjs';
import { loadProject } from './project.mjs';
import content from './rules/content.mjs';
import readme from './rules/readme.mjs';
import repository from './rules/repository.mjs';

// Reported by the engine itself, when a directive can't do what its author expects.
const DIRECTIVE_RULE = {
  id: 'meta/directive',
  level: 'error',
  summary: 'A `betterreadme` directive is one of the four that exist, and names rules that exist, never a `security/` rule, which only the configuration turns off',
  check() {},
};

export const RULES = [...readme, ...content, ...repository, DIRECTIVE_RULE];
export const LEVELS = ['error', 'warning', 'info'];
export const CONFIG_FILE = '.betterreadme.json';
export const VERSION = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version;

export const DEFAULT_OPTIONS = {
  // Minimum number of words of the description under the README title
  minDescriptionWords: 5,
  // Beyond this length, a README holds reference material that belongs elsewhere
  maxReadmeLines: 500,
  // Agents load instruction files whole, in every session
  maxAgentLines: 200,
  maxHeadingLength: 60,
  // Words in capitals an agent instruction file can hold before they stop meaning anything
  maxEmphasis: 3,
  maxCallouts: 2,
  maxParagraphWords: 80,
  maxSentenceWords: 25,
  // 'none': a paragraph stays on one line. 'any': the rule is off
  wrap: 'none',
};

export { ConfigError };

/** Reads `.betterreadme.json`, or the file passed with `--config`. */
export function loadConfig(root, explicitPath) {
  const path = explicitPath ?? join(root, CONFIG_FILE);
  let entry;
  try {
    entry = explicitPath !== undefined ? statSync(path) : lstatSync(path);
  } catch (error) {
    if (explicitPath === undefined && error.code === 'ENOENT') return validateConfig({});
    throw new ConfigError(`Cannot read configuration: ${path}`);
  }
  if (!entry.isFile() || entry.size > 1024 * 1024) throw new ConfigError(`Expected a regular configuration file of at most 1 MiB: ${path}`);
  let text;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    throw new ConfigError(`Cannot read configuration: ${path}`);
  }
  let config;
  try {
    config = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`Invalid JSON in ${path}: ${error.message.replace(/\s+/g, ' ')}`);
  }
  return validateConfig(config, path);
}

/** Checks a configuration object, and returns it with every key present. */
export function validateConfig(config, path = 'the configuration') {
  const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!isObject(config)) throw new ConfigError(`${path} must hold a JSON object`);
  for (const key of Object.keys(config)) {
    if (key === '$schema') continue; // editors add it
    if (!['rules', 'options', 'include', 'documents', 'groups', 'interfaces'].includes(key)) throw new ConfigError(`Unknown key "${key}" in ${path}: use rules, options, include, documents, groups or interfaces`);
  }
  const { rules = {}, options = {}, include = [], documents = [], groups = [], interfaces = [] } = config;
  if (!isObject(rules)) throw new ConfigError(`"rules" must be an object in ${path}`);
  if (!isObject(options)) throw new ConfigError(`"options" must be an object in ${path}`);
  if (!Array.isArray(include) || include.some((entry) => typeof entry !== 'string')) {
    throw new ConfigError(`"include" must be a list of paths in ${path}`);
  }
  const known = new Set(RULES.map((rule) => rule.id));
  for (const [id, level] of Object.entries(rules)) {
    if (!known.has(id)) throw new ConfigError(`Unknown rule "${id}" in ${path}`);
    if (level !== 'off' && !LEVELS.includes(level)) {
      throw new ConfigError(`Invalid level "${level}" for ${id} in ${path}: use error, warning, info, or off`);
    }
  }
  for (const [key, value] of Object.entries(options)) {
    if (!(key in DEFAULT_OPTIONS)) throw new ConfigError(`Unknown option "${key}" in ${path}`);
    if (key === 'wrap') {
      if (value !== 'none' && value !== 'any') throw new ConfigError(`Option "wrap" must be "none" or "any" in ${path}`);
    } else if (!Number.isInteger(value) || value < 0) {
      throw new ConfigError(`Option "${key}" must be a positive integer in ${path}`);
    }
  }
  return { rules, options, include, documents: validateDocuments(documents, path), groups: validateGroups(groups, path), interfaces: validateInterfaces(interfaces, groups, path) };
}

/**
 * Checks a repository and returns its findings, sorted by file and line.
 * @param {string} root
 * @param {{rules?: Record<string, string>, options?: object, include?: string[], documents?: object[], groups?: object[], interfaces?: object[]}} [config]
 */
export function check(root, config = {}, audit) {
  const { rules, options: custom, include, documents, groups, interfaces } = validateConfig(config);
  const project = loadProject(root, { include, documents, groups, interfaces });
  if (project.missingIncludes.length > 0) {
    throw new ConfigError(`"include" names a path that isn't a file or a folder of the repository, or that is a symbolic link: ${project.missingIncludes.join(', ')}`);
  }
  const options = { ...DEFAULT_OPTIONS, ...custom };
  const known = new Set(RULES.map((rule) => rule.id));
  const findings = [];
  const selected = new Map(project.documents.map((doc) => [doc.path, doc]));
  if (audit) audit.project = project;
  const taskChecks = [];
  const interfaceChecks = [];

  for (const rule of RULES) {
    const level = rules[rule.id] ?? rule.level;
    if (level === 'off') continue;
    const shown = new Set();
    rule.check({
      project,
      options,
      taskChecks,
      interfaceChecks,
      audit,
      report({ file, line, message, level: lower, evidence, group }) {
        const document = selected.get(file);
        // Keep each occurrence for comparison. An inline directive can
        // change its presentation but cannot turn it into a correction.
        const doc = document?.doc;
        const here = doc?.disabled.get(line);
        const suppressed = !!doc && !rule.id.startsWith('security/') && Boolean(
          doc.fileWide.has(rule.id) || doc.fileWide.has('*') || here?.has(rule.id) || here?.has('*')
        );
        const finding = { rule: rule.id, level: lower && LEVELS.indexOf(lower) > LEVELS.indexOf(level) ? lower : level, file, line, message };
        audit?.record(finding, document, suppressed, evidence);
        if (suppressed || (group && shown.has(group))) return;
        if (group) shown.add(group);
        findings.push(finding);
      },
    });
  }

  const directiveLevel = rules[DIRECTIVE_RULE.id] ?? DIRECTIVE_RULE.level;
  if (directiveLevel !== 'off') {
    for (const document of project.documents) {
      for (const directive of document.doc.directives) {
        if (directive.unknown) {
          const message = `Unknown directive "betterreadme-${directive.action}": use disable, enable, disable-next-line, or disable-file`;
          findings.push({ rule: DIRECTIVE_RULE.id, level: directiveLevel, file: document.path, line: directive.line, message });
          continue;
        }
        for (const id of directive.ids) {
          let message = null;
          if (id !== '*' && !known.has(id)) message = `Unknown rule "${id}" in a betterreadme directive: it silences nothing`;
          else if (id.startsWith('security/')) message = `A directive can't silence ${id}: turn it off in ${CONFIG_FILE}, where reviewers see it`;
          if (message) findings.push({ rule: DIRECTIVE_RULE.id, level: directiveLevel, file: document.path, line: directive.line, message });
        }
      }
    }
  }

  if (audit) {
    for (const finding of findings) {
      if (finding.rule === DIRECTIVE_RULE.id) audit.record(finding, selected.get(finding.file), false);
    }
  }
  findings.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule));
  const counts = Object.fromEntries(LEVELS.map((level) => [level, findings.filter((finding) => finding.level === level).length]));
  return {
    version: VERSION,
    formatVersion: 1,
    review: { edition: EDITION, scope: 'readme', file: project.readme?.path ?? null, status: 'unassessed' },
    root: project.root,
    files: project.documents.map((document) => document.path),
    documents: project.documents.map(({ path, role, group, alias, target }) => ({
      path, kind: role,
      ...(group && { group: group.name, scope: group.scope, language: group.language, version: group.version, platform: group.platform }),
      ...(alias && { aliasOf: target }),
    })),
    // Version lookups in the selection can add inaccessible manifests.
    selection: project.selection(),
    unavailable: project.unavailable,
    histories: project.histories,
    interfaces: project.interfaces.map(({ source }) => source),
    interfaceChecks,
    taskChecks,
    findings,
    counts,
  };
}
