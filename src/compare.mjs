// Compare observed occurrences under the same trusted policy. A report that
// loses evidence must not turn a skipped check into a resolved finding.
import { createHash } from 'node:crypto';
import { join, normalize, sep } from 'node:path';

import { check, CONFIG_FILE, ConfigError, loadConfig, validateConfig } from './engine.mjs';
import { inTree } from './files.mjs';
import { readTrees } from './git.mjs';
import { selectable } from './selection.mjs';

const identity = (...parts) => JSON.stringify(parts);
const fingerprint = (line) => createHash('sha256').update(line.trim()).digest('hex');
const taskRule = 'consistency/commands-exist';
const optionRule = 'consistency/command-options';
const roleCheck = (rule) => /^(?:readme|agents|contributing|history)\//.test(rule);

function configuration(tree) {
  const entry = tree.entries.get(CONFIG_FILE);
  if (!entry) return { status: 'absent', config: validateConfig({}) };
  if (entry.mode === '120000' || entry.mode === '160000' || entry.size > 1024 * 1024) return { status: 'unreadable' };
  try {
    const raw = JSON.parse(tree.readFileSync(join(tree.root, CONFIG_FILE)));
    return { status: 'valid', config: validateConfig(raw) };
  } catch {
    // An object read failure says nothing about the validity of the policy.
    tree.verify();
    return { status: 'invalid' };
  }
}

function policyChanges(base, head, before, after) {
  const changed = (path) => base.entries.get(path)?.oid !== head.entries.get(path)?.oid
    || base.entries.get(path)?.mode !== head.entries.get(path)?.mode;
  const paths = new Set([...base.entries.keys(), ...head.entries.keys()]);
  const ignores = [...paths].filter((path) => /(^|\/)\.gitignore$/.test(path) && changed(path));
  const keys = !before.config || !after.config ? null
    : Object.keys(before.config).filter((key) => JSON.stringify(before.config[key]) !== JSON.stringify(after.config[key]));
  return { changed: changed(CONFIG_FILE), base: before.status, head: after.status, keys, ignores };
}

// An explicit path can be present in only one revision. Keep checking the
// rest of the tree and surface every selection that could not be applied.
function applicable(tree, policy) {
  const unavailable = new Set();
  function present(path, kind) {
    const name = normalize(path).split(sep).join('/').replace(/\/$/, '');
    const directory = name === '.' || tree.directories.has(name);
    const file = ['100644', '100755'].includes(tree.entries.get(name)?.mode)
      && (kind !== 'group' || selectable(name));
    if ((kind !== 'document' && directory) || (kind !== 'scope' && file)) return true;
    unavailable.add(path);
    return false;
  }
  const include = policy.include.filter((path) => present(path));
  const documents = policy.documents.filter(({ path }) => present(path, 'document'));
  const groups = [];
  for (const group of policy.groups) {
    const paths = group.paths.filter((path) => present(path, 'group'));
    // Keep an unavailable scope attached. Falling back to the root would
    // manufacture missing-task errors for a different component.
    if (group.scope) present(group.scope, 'scope');
    if (paths.length) groups.push({ ...group, paths });
  }
  const interfaces = policy.interfaces.filter(({ group }) => !group || groups.some(({ name }) => name === group));
  return { config: { ...policy, include, documents, groups, interfaces }, unavailable: [...unavailable] };
}

// These rules report one cause per document. Adding a companion file
// or correcting part of the text can change the advice for the same cause.
const singleCause = new Set([
  'structure/line-wrap', 'structure/callouts', 'agents/emphasis', 'agents/single-source',
  'history/current-version', 'readme/contributing', 'readme/agent-instructions', 'contributing/checks',
]);

function targetOf(rule, message, evidence, signature) {
  if (rule === taskRule) return [evidence.runner, evidence.name];
  if (rule === optionRule) return [evidence.path, evidence.command, evidence.version, evidence.option, evidence.reason, evidence.words && fingerprint(identity(evidence.words))];
  if (rule === 'history/unique-release') return [evidence.series ?? ['file', evidence.first], evidence.id];
  if (rule === 'links/relative-exists' || rule === 'links/anchor-exists') return [evidence.path, evidence.fragment];
  if (rule.startsWith('security/')) return [message, signature, evidence];
  // Location and threshold measurements can change while a cause persists.
  if (rule === 'structure/heading-unique') return message.replace(/repeats the heading of line \d+:/, 'repeats a heading:');
  if (rule === 'consistency/no-duplication') return fingerprint(evidence.paragraph);
  if (singleCause.has(rule)) return rule;
  if (rule === 'style/paragraph-length' || rule === 'style/sentence-length') return message.replace(/ has \d+ words, over the limit of \d+:.*$/, '');
  if (rule === 'readme/size' || rule === 'agents/size') return message.replace(/^\d+ (KiB|lines)/, '$1');
  return message;
}

function scan(tree, policy) {
  const { config, unavailable } = applicable(tree, policy);
  const items = [];
  const probes = [];
  let probe;
  const gaps = new Map();
  const audit = {
    fingerprint,
    unread(file, line, end, kind = 'markup') {
      const source = file.target ?? file.path;
      const index = identity(source, kind, line);
      if (gaps.has(index)) return;
      const text = file.doc.lines.slice(line - 1, end).join('\n');
      const key = identity(source, kind, fingerprint(text));
      gaps.set(index, { key, kind, source, file: file.path, line, end });
    },
    licenses: new Set(),
    observe(row, value, document) {
      const { file, line, status, reason } = row;
      const rule = row.runner ? taskRule : optionRule;
      const scope = identity(rule, row.runner ?? row.command, row.scope, document.group?.name);
      const context = identity(scope, document.target ?? file);
      const digest = fingerprint(identity(value));
      const key = identity(context, digest);
      const move = identity(scope, digest, fingerprint(document.doc.lines[line - 1] ?? ''));
      probe = key;
      probes.push({ rule, file, line, context, key, move, status, reason });
    },
    record(finding, document, suppressed, evidence) {
      const { rule, level, file, line, message } = finding;
      const group = document?.group;
      const signature = fingerprint(document?.doc.lines[line - 1] ?? '');
      const target = targetOf(rule, message, evidence, signature);
      const scope = group?.scope ?? '.';
      // The same broken link can stay in a document when it stops being the main README.
      const role = roleCheck(rule) ? document?.role : undefined;
      const key = identity(rule, level, target, scope, group?.name, role);
      // Reporting can switch to a stricter role for the same source.
      // The single-source rule evaluates the link itself.
      const source = rule === 'agents/single-source' ? file : document?.target ?? file;
      items.push({ key, source, file, line, probe: rule === taskRule || rule === optionRule ? probe : undefined, scope, signature, finding, evidence, suppressed, selected: !!document });
    },
  };
  const report = inTree(tree, () => check(tree.root, config, audit));
  tree.verify();
  const documents = new Map(report.documents.map((doc) => [doc.path, doc]));
  const histories = new Map(report.histories.map((history) => [history.file, history]));
  const contexts = new Map(audit.project.documents.map((doc) => [doc.path, doc]));
  const sources = new Set();
  for (const file of contexts.values()) {
    sources.add(file.target ?? file.path);
    if (file.alias) continue;
    const { skipped, unclosedPre, unclosedComment, codeBlocks, lines } = file.doc;
    if (unclosedPre) audit.unread(file, unclosedPre, lines.length);
    if (unclosedComment) audit.unread(file, unclosedComment, lines.length);
    for (const line of skipped) audit.unread(file, line, line);
    for (const block of codeBlocks) {
      if (!block.closed) audit.unread(file, block.line, lines.length);
    }
  }
  const missing = [...new Set([...unavailable, ...report.unavailable])];
  return { tree, report, items, probes, gaps: [...gaps.values()], unavailable: missing, documents, histories, contexts, sources, licenses: audit.licenses, project: audit.project };
}

function pair(left, right, primary, alternatives) {
  // A block of repeated lines can move by less than its own length.
  // Match equal-sized groups in order. Prefer exact positions when the
  // count changes, so an inserted copy gets its own location.
  const balance = new Map();
  for (const [list, delta] of [[left, -1], [right, 1]]) {
    for (const item of list) {
      const key = primary(item);
      balance.set(key, (balance.get(key) ?? 0) + delta);
    }
  }
  const aligned = (item) => {
    const key = primary(item);
    return balance.get(key) === 0 ? key : identity(key, item.line);
  };
  for (const key of [aligned, primary, ...alternatives]) {
    const pending = new Map();
    // Consume repeated occurrences in document order without shifting
    // an array for every match in a large group.
    for (let i = left.length - 1; i >= 0; i--) {
      const item = left[i];
      if (item.matched) continue;
      const id = key(item);
      if (!pending.has(id)) pending.set(id, []);
      pending.get(id).push(item);
    }
    for (const item of right) {
      if (item.previous) continue;
      const previous = pending.get(key(item))?.pop();
      if (previous) {
        item.previous = previous;
        previous.matched = true;
      }
    }
  }
}

// An unread part of a document can hide a former finding or a previously
// successful check. An unchanged gap alone cannot explain a new loss.
function newGaps(before, after) {
  pair(before.gaps, after.gaps, (gap) => gap.key, []);
  const markup = new Map();
  const shell = new Map();
  const gaps = [];
  for (const { file, source, line, end, kind, previous } of after.gaps) {
    if (previous) continue;
    const index = kind === 'shell' ? shell : markup;
    if (!index.has(source)) index.set(source, new Set());
    index.get(source).add(line);
    gaps.push({ file, line, end, kind });
  }
  after.unreadAt = (file, rule, line) => {
    if (['code/unread', 'code/fence-closed', 'security/hidden-characters', 'security/secret'].includes(rule)) return;
    const source = after.contexts.get(file)?.target ?? file;
    const commands = rule === taskRule || rule === optionRule;
    const starts = (commands && shell.get(source)) || markup.get(source);
    return starts?.has(line) ? line : starts?.values().next().value;
  };
  return gaps;
}

function coverage(before, after) {
  const unread = newGaps(before, after);
  pair(before.probes, after.probes, (item) => item.key, [
    (item) => item.move,
    (item) => identity(item.context, item.line),
  ]);
  // One unmatched use and its single replacement in the same file can
  // move and lose a literal argument together. Avoid guessing among several.
  const unpaired = (probes, field) => {
    const candidates = new Map();
    for (const probe of probes) {
      if (probe[field]) continue;
      const key = probe.context;
      candidates.set(key, candidates.has(key) ? null : probe);
    }
    return candidates;
  };
  const earlier = unpaired(before.probes, 'matched');
  for (const [context, probe] of unpaired(after.probes, 'previous')) {
    if (probe?.status === 'skipped' && earlier.get(context)) {
      probe.previous = earlier.get(context);
      probe.previous.matched = true;
    }
  }
  const lost = [];
  const reasons = new Map();
  for (const item of after.probes) {
    const { rule, file, line, previous, status, reason } = item;
    if (!previous || previous.status === 'skipped' || status !== 'skipped') continue;
    lost.push({ rule, file, line, ...(file !== previous.file && { previousFile: previous.file }), previousLine: previous.line, reason });
    reasons.set(identity(rule, previous.file, previous.line, previous.key), reason);
  }
  for (const item of before.probes) {
    if (item.matched || item.status === 'skipped') continue;
    const { file, line: previousLine, rule } = item;
    const line = after.unreadAt(file, rule, previousLine);
    if (line) lost.push({ rule, file, line, previousLine, reason: 'content-unread' });
  }
  before.reasons = reasons;
  const counts = ({ probes }) => {
    const skipped = probes.filter(({ status }) => status === 'skipped').length;
    return { assessed: probes.length - skipped, skipped };
  };
  return { base: counts(before), head: counts(after), lost, unread };
}

function pairFindings(before, after) {
  // A cross-file move needs the same line content and context. Each match
  // consumes one occurrence, even when the report groups several together.
  const content = (item) => identity(item.key, item.source, item.signature, item.suppressed);
  pair(before.items, after.items, content, [
    (item) => identity(item.key, item.source, item.signature),
    (item) => identity(item.key, item.source),
    (item) => {
      const rule = item.finding.rule;
      if (rule === 'consistency/no-duplication') return item.key;
      // Matching text in two existing pages can refer to different local
      // headings. Only let these findings cross paths for a file move.
      const local = singleCause.has(rule) || rule.startsWith('structure/') || rule.startsWith('history/')
        || ['code/fence-closed', 'code/language', 'code/unread'].includes(rule)
        || (rule === 'links/anchor-exists' && !item.evidence.path);
      if (local && before.sources.has(item.source) && after.sources.has(item.source)) return item;
      return identity(item.key, item.signature);
    },
  ]);
}

function loss(item, before, after) {
  const { file, line, evidence, finding: { rule } } = item;
  const reason = before.reasons.get(identity(rule, file, line, item.probe));
  if (reason) return reason;
  const doc = after.documents.get(file);
  if (item.selected && (!doc || (doc.aliasOf && rule !== 'agents/single-source'))) return 'document-unavailable';
  if (item.selected && (doc.scope ?? '.') !== item.scope) return 'scope-changed';
  if (item.selected && after.unreadAt(file, rule, line)) return 'content-unread';
  if (item.selected && doc.kind !== before.documents.get(file).kind
      && (roleCheck(rule) || rule === 'security/unsafe-instruction' || rule === 'security/hidden-comment')) return 'role-changed';
  if (rule === 'consistency/no-duplication') {
    const first = after.documents.get(evidence.first);
    if (!first || first.aliasOf) return 'original-unavailable';
  }
  if (rule === taskRule) {
    const context = after.project.context(after.contexts.get(file));
    if (context.lenientRunners.has(evidence.runner) || !context.commands[evidence.runner]) return 'manifest-unavailable';
    if (doc.version && doc.version !== context.pkg?.version) return 'version-unverified';
  }
  if (rule === optionRule) {
    const source = after.report.interfaces.find((source) => source.path === evidence.path && source.group === evidence.group
      && source.command === evidence.command);
    if (!source || source.status !== 'available') return 'inventory-unavailable';
  }
  if (rule === 'history/current-version' && !['match', 'mismatch'].includes(after.histories.get(file)?.current.status)) return 'version-unverified';
  if (rule === 'history/unique-release') {
    for (const path of [file, evidence.first]) {
      const history = after.histories.get(path);
      if (!history) return 'history-unavailable';
      if (history.unrecognized.length) return 'unrecognized-heading';
    }
  }
  if (rule === 'links/relative-exists' && after.project.exists(evidence.path) === null) return 'path-unavailable';
  if (rule === 'links/anchor-exists' && evidence.path && !after.project.document(evidence.path)) return 'anchor-unavailable';
  const project = after.project;
  if (rule === 'readme/exists' && !project.readme && !project.otherReadme && project.uncertain.has('readme')) return 'readme-unavailable';
  if (['readme/contributing', 'contributing/exists'].includes(rule) && !project.contributing && project.uncertain.has('contributing')) return 'contributing-unavailable';
  if (rule === 'readme/agent-instructions' && (project.uncertain.has('contributing')
      || ['AGENTS.md', 'CLAUDE.md', 'GEMINI.md'].some((path) => project.uncertain.has(path)))) return 'instructions-unavailable';
  if (rule === 'links/relative-in-repository' && !project.github) return 'project-identity-unavailable';
  if (rule === 'links/relative-in-repository' && project.uncertain.has('registry')) return 'registry-unavailable';
  if (rule === 'agents/exists' && project.uncertain.has('AGENTS.md')) return 'instructions-unavailable';
  if (project.uncertain.has('manifest') && !project.isPrivate) {
    if (rule === 'project/security-policy' && !project.hasSecurityPolicy) return 'manifest-unavailable';
    if (rule === 'project/license' && !project.licenseFiles.length) return 'manifest-unavailable';
  }
  if (rule === 'project/security-policy' && !project.hasSecurityPolicy && !project.isPrivate && project.uncertain.has('security')) return 'policy-unavailable';
  if (rule === 'contributing/ai-policy' && !project.hasAiPolicy && project.uncertain.has('ai')) return 'policy-unavailable';
  if (rule === 'consistency/license-matches' && !after.licenses.has(file)) return 'license-unavailable';
  if (rule === 'project/license' && after.project.incompleteLicenses && !after.project.isPrivate
      && !after.project.licenseFiles.length) return 'license-unavailable';
  return null;
}

function differences(before, after) {
  pairFindings(before, after);
  const checks = coverage(before, after);
  const counts = { new: 0, existing: 0, resolved: 0, indeterminate: 0 };
  const changes = new Map();
  const location = ({ file, line, suppressed, evidence }) => ({
    file, line, suppressed, ...(evidence?.invocation && { invocation: evidence.invocation }),
  });
  function add(item, status, reason) {
    const { finding: { rule, level }, scope, previous, evidence } = item;
    // Match on the stable cause, then group only locations for which
    // the same message (including measurements) actually applies.
    const message = rule === optionRule && evidence.reason === 'unknown-subcommand'
      ? `${evidence.command} (${evidence.version}, ${evidence.path}): Choose a listed subcommand`
      : item.finding.message;
    const id = identity(status, reason, item.key, message);
    if (!changes.has(id)) {
      changes.set(id, { rule, level, scope, status, reason, message, locations: [] });
    }
    const row = location(item);
    if (previous) row.previous = location(previous);
    changes.get(id).locations.push(row);
    counts[status]++;
  }
  for (const item of after.items) {
    const previous = item.previous;
    if (!previous) add(item, 'new', item.suppressed ? 'suppressed-new' : 'introduced');
    else if (previous.suppressed && !item.suppressed) add(item, 'new', 'suppression-removed');
    else add(item, 'existing', !previous.suppressed && item.suppressed ? 'suppression-added' : 'matched');
  }
  inTree(after.tree, () => {
    for (const item of before.items) {
      if (item.matched) continue;
      const reason = loss(item, before, after);
      add(item, reason ? 'indeterminate' : 'resolved', reason ?? 'no-longer-reported');
    }
  });
  after.tree.verify();
  return { counts, changes: [...changes.values()], coverage: checks };
}

export function compare(root, { base, head = 'HEAD', config }) {
  const [left, right] = readTrees(root, [base, head]);
  const original = configuration(left);
  const proposed = configuration(right);
  const policy = config === undefined ? original.config : loadConfig(root, config);
  if (!policy) throw new ConfigError('Cannot compare with an invalid base configuration. Supply a trusted configuration');
  const before = scan(left, policy);
  const after = scan(right, policy);
  const changes = differences(before, after);
  return {
    ...after.report,
    comparison: {
      status: 'complete', base: left.id, head: right.id, policy: config === undefined ? 'base' : 'explicit',
      configuration: policyChanges(left, right, original, proposed),
      selection: {
        added: after.report.files.filter((file) => !before.documents.has(file)),
        removed: before.report.files.filter((file) => !after.documents.has(file)),
        reclassified: before.report.documents.flatMap(({ path, kind }) => {
          const next = after.documents.get(path)?.kind;
          return next && next !== kind ? [{ path, from: kind, to: next }] : [];
        }),
        unavailable: { base: before.unavailable, head: after.unavailable },
      },
      limitations: ['Compared tracked files only. Speculative inline path checks need working-tree ignore information.'],
      ...changes,
    },
  };
}
