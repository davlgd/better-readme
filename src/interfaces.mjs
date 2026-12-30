// Read reviewed JSON as data. Each entry describes one command in one context.
import { ConfigError, isNested, localPath } from './documents.mjs';
import { instructionText } from './markdown.mjs';

const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const label = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.+-]{0,95}$/.test(value);
const command = (value) => typeof value === 'string' && value.length <= 200
  && value.split(' ').every((token) => /^(?:\.\/)?[A-Za-z0-9_][\w.+-]*(?:\/[\w.+-]+)*$/.test(token));
const flag = (value) => typeof value === 'string' && /^(-[a-zA-Z0-9]|--[a-zA-Z0-9][\w-]{0,95})$/.test(value);
const list = (value, test) => value === undefined || (Array.isArray(value) && value.every(test) && new Set(value).size === value.length);
const keys = ['format', 'path', 'command', 'aliases', 'version', 'versionSource', 'group', 'complete', 'features', 'removed'];

export function validateInterfaces(entries, groups, source) {
  if (!Array.isArray(entries) || entries.length > 64) throw new ConfigError(`Expected up to 64 interfaces in ${source}`);
  const names = new Set();
  for (const [index, entry] of entries.entries()) {
    const invalid = (field) => new ConfigError(`Invalid command interface ${index + 1} in ${source} (${field}). Allowed keys are ${keys.join(', ')}`);
    if (!object(entry)) throw invalid('expected an object');
    if (Object.keys(entry).some((key) => !keys.includes(key))) throw invalid('unsupported key');
    if (!['help', 'parseArgs'].includes(entry.format)) throw invalid('format');
    if (!localPath(entry.path) || !/\.json$/i.test(entry.path)) throw invalid('path');
    if (!command(entry.command)) throw invalid('command');
    if (!label(entry.version)) throw invalid('version');
    if (!list(entry.aliases, command)) throw invalid('aliases');
    if (!list(entry.features, label)) throw invalid('features');
    if (!list(entry.removed, flag)) throw invalid('removed');
    if (entry.complete !== undefined && typeof entry.complete !== 'boolean') throw invalid('complete');
    if (entry.versionSource !== undefined && (!localPath(entry.versionSource)
        || !/(^|\/)package\.json$/.test(entry.versionSource))) throw invalid('versionSource');
    if (entry.group !== undefined && !groups.some((group) => group.name === entry.group)) throw invalid('group');
    for (const name of [entry.command, ...entry.aliases ?? []]) {
      const key = `${entry.group ?? ''}:${name}`;
      if (names.has(key)) throw new ConfigError(`Ambiguous command interface ${index + 1} for ${name} in ${source}`);
      names.add(key);
    }
  }
  return entries;
}

// A help snapshot may describe availability by channel. An unknown
// lifecycle state could indicate an option that was retired or hidden.
const helpKeys = ['command', 'status', 'runnable', 'commands', 'options', 'description',
  'usage', 'examples', 'arguments', 'version', 'complete', 'features'];
const knownStatus = ({ status }) => status === undefined || status === 'stable' || status === 'beta';

function parseInventory(data, entry) {
  if (!object(data)) return;
  const flags = new Map();
  const children = new Set();
  function add(name, type, deprecated = false) {
    if (!flag(name) || flags.has(name) || !['boolean', 'string', 'number'].includes(type)) return false;
    flags.set(name, { takesValue: type !== 'boolean', numeric: type === 'number', deprecated });
    return true;
  }
  if (entry.format === 'help') {
    if (Object.keys(data).some((key) => !helpKeys.includes(key)) || !knownStatus(data)
        || data.command !== entry.command || typeof data.runnable !== 'boolean'
        || (data.version !== undefined && data.version !== entry.version)
        || (data.complete !== undefined && (typeof data.complete !== 'boolean' || (entry.complete && !data.complete)))
        || (data.features !== undefined && (!list(data.features, label)
          || data.features.length !== (entry.features ?? []).length || data.features.some((f) => !entry.features?.includes(f))))
        || !Array.isArray(data.commands) || !Array.isArray(data.options)) return;
    for (const child of data.commands) {
      if (!object(child) || !knownStatus(child) || !label(child.name) || children.has(child.name)
          || Object.keys(child).some((key) => !['name', 'description', 'status', 'hasCommands'].includes(key))) return;
      children.add(child.name);
    }
    for (const option of data.options) {
      if (!object(option) || !knownStatus(option) || !Array.isArray(option.flags) || !option.flags.length
          || Object.keys(option).some((key) => !['name', 'status', 'flags', 'placeholder', 'multiple', 'deprecated', 'description', 'type', 'required', 'default', 'values'].includes(key))
          || !(option.deprecated === null || (typeof option.deprecated === 'string' && option.deprecated.trim()))) return;
      for (const name of option.flags) if (!add(name, option.type, option.deprecated !== null)) return;
    }
  } else {
    if (!object(data.options) || Object.keys(data).some((key) => !['options', 'allowPositionals', 'strict'].includes(key))
        || (data.strict !== undefined && data.strict !== true)
        || (data.allowPositionals !== undefined && typeof data.allowPositionals !== 'boolean')) return;
    for (const [name, option] of Object.entries(data.options)) {
      if (!object(option) || Object.keys(option).some((key) => !['type', 'short', 'multiple', 'default'].includes(key))
          || !['boolean', 'string'].includes(option.type) || !add('--' + name, option.type)
          || (option.multiple !== undefined && typeof option.multiple !== 'boolean')
          || (option.short !== undefined && (typeof option.short !== 'string' || option.short.length !== 1 || !add('-' + option.short, option.type)))) return;
      if (option.default !== undefined && (option.multiple
        ? !Array.isArray(option.default) || !option.default.every((v) => typeof v === option.type)
        : typeof option.default !== option.type)) return;
    }
  }
  if (entry.removed?.some((name) => flags.has(name))) return;
  return { flags, children, runnable: entry.format !== 'help' || data.runnable,
    positionals: entry.format === 'help' || data.allowPositionals === true };
}

export function readInterfaces(entries, read) {
  return entries.map((entry) => {
    const { command, path, format, version, versionSource, group, complete = false, features = [] } = entry;
    const data = read(path);
    const model = parseInventory(data, entry);
    const current = versionSource && read(versionSource)?.version;
    let status = 'available';
    if (!data) status = 'unreadable';
    else if (!model) status = 'invalid-inventory';
    else if (versionSource && (typeof current !== 'string' || !current)) status = 'version-unavailable';
    else if (versionSource && current !== version) status = 'version-mismatch';
    const source = { command, path, format, version, versionSource, group, complete, features, status };
    const prefixes = [command, ...entry.aliases ?? []].map((name) => name.split(' '));
    return { source, prefixes, model, removed: new Set(entry.removed) };
  });
}

// Inline code is often a flag reference or a counterexample. Only read an
// instruction with an explicit verb. An unprompted transcript could be output.
const NEGATIVE = /\b(?:never|(?:do|must|should|can|may|would|could|will|shall)\s+not|(?:do|must|should|would|could|wo|ca)n['’]t|cannot|avoid|wrong|incorrect|invalid|obsolete|deprecated|counterexamples?|expected failure|previously|instead of|formerly|bad example|old (?:command|example|usage))\b/i;
const NEGATIVE_FR = /(?:\b(?:ne\s+(?:(?:lancez|exécutez|utilisez|faites)\s+)?pas|n['’](?:utilisez|exécutez)\s+pas|jamais)|à éviter)\b/i;
// "If this does not work, run ..." introduces a recommendation.
const FAILURE = /\b(?:(?:does|will)\s+not|(?:does|wo)n['’]t|no\s+longer)\s+works?\b(?!\s*,)/i;
const RETIRED = /\b(?:(?:(?:is|are)\s+(?:not|no\s+longer)|(?:is|are)n['’]t)\s+(?:supported|available|valid|accepted)|(?:was|were|been)\s+removed|no\s+longer\s+need\s+to)\b(?!\s*,)/i;
const ACTION = /\b(?:run|execute|invoke|type|try|use|copy|call|paste|enter|do this|commands?|examples?|options?|syntax|flags?|usage)\b/i;
function rejected(text, heading = false) {
  // Judge the instruction, not the condition or purpose that introduces it.
  const clause = text.replace(/^\s*(?:#\s*|[-*+]\s+|\d+[.)]\s+)?/, '')
    .replace(/^(?:if|when|to)\s+[^,]+,\s*/i, '')
    .replace(/\b(?:do not|don['’]t)\s+(?:forget|hesitate)\s+to\s+/i, '');
  if (/^to avoid\s/i.test(clause)) return false;
  // The symptom in a troubleshooting heading does not make all of the
  // fixes in its section counterexamples.
  if (heading && /\b(?:cannot|(?:can|could|will)\s+not|(?:ca|could|wo)n['’]t)\b/i.test(clause)
      && !/\b(?:examples?|commands?|options?|syntax|flags?|usage)\b/i.test(clause)) return false;
  const comma = clause.lastIndexOf(',');
  if (comma >= 0 && /^(?:(?:then|instead|but|please|now)\s+)*(?:run|use|execute|invoke|type|try|lancez|exécutez|utilisez)\b/i.test(clause.slice(comma + 1).trimStart())
      && (RETIRED.test(clause.slice(0, comma)) || FAILURE.test(clause.slice(0, comma)))) return false;
  if (NEGATIVE_FR.test(clause) || FAILURE.test(clause)) return true;
  // A platform or service can be unavailable while the example still applies.
  const refersToExample = clause.endsWith(':') || ACTION.test(clause) || /^(?:this|that|these|those|it)\b|`/i.test(clause);
  if (RETIRED.test(clause) && refersToExample) return true;
  if (/^(?:old|bad)\s*:/i.test(clause)) return true;
  if (!NEGATIVE.test(clause)) return false;
  if (clause.endsWith(':') || /^(?:what|things)\s+to\s+avoid\b/i.test(clause)) return true;
  if (/^(?:avoid|never|do not|don['’]t)(?:\s+(?:do|doing))?\s+(?:this|these|that|the following)\s*[.!]?$/i.test(clause)) return true;
  if (/^(?:(?:this|that|the following)\s+is\s+)?(?:incorrect|invalid|wrong|obsolete|deprecated)(?:\s+way)?\s*[.!]?$/i.test(clause)) return true;
  if (ACTION.test(clause) || /\b(?:counterexamples?|expected failure|instead of)\b/i.test(clause)) return true;
  if (/^(?:avoid|never|do not|don['’]t)\s*[.!]?$/i.test(clause)) return true;
  // A reminder such as "Never commit your token" is unrelated to the next example.
  return false;
}

export function exampleContext(file) {
  const hints = new Set();
  const headings = new Map(file.doc.headings.map((heading) => [heading.line, heading]));
  const negative = [];
  const prefixes = new Map();
  // Retain a bounded sentence fragment across hard wraps. Keep a comma
  // inside a warning, but let a recommendation follow a rejected span.
  const phrase = (text) => text.split(/[.!?;]\s+|`\s*,\s+(?=(?:(?:then|instead|but|please|now)\s+)*(?:run|use|execute|invoke|type|try|lancez|exécutez|utilisez)\b)/i).at(-1);
  let prefix = '';
  let previous = false;
  for (const [index, raw] of file.doc.lines.entries()) {
    const line = index + 1;
    const heading = headings.get(line);
    if (heading) {
      negative.length = heading.level;
      negative[heading.level - 1] = rejected(heading.plain, true);
      prefix = '';
      previous = false;
    }
    const kind = file.doc.kinds[index];
    const prose = kind === 'prose';
    const text = prose ? instructionText(raw).trimEnd() : '';
    // A blank line in a quote or a hidden comment does not introduce
    // a new example. Keep the last visible introduction for the fence.
    if (kind === 'comment' || !raw.trim() || (prose && !text.trim())) {
      prefix = '';
      continue;
    }
    if (negative.some(Boolean) || (!prose && previous)) hints.add(line);
    if (!prose || heading) {
      prefix = '';
      previous = false;
      continue;
    }
    const tableRow = /^\s*\|/.test(text);
    if (tableRow || /^\s*(?:[-*+]|\d+[.)])\s+/.test(text)) prefix = '';
    if (prefix && raw.includes('`')) prefixes.set(line, prefix);
    const words = phrase(prefix + text);
    previous = !tableRow && rejected(words);
    prefix = tableRow || /[.!?;]$/.test(text) ? '' : words.slice(-512) + ' ';
  }
  const transcripts = new Set();
  const warnings = new Set();
  for (const block of file.doc.codeBlocks) {
    let note = '';
    let gap = false;
    for (const [index, raw] of block.content.entries()) {
      if (!raw.trim()) {
        gap = true;
        continue;
      }
      if (/^\s*\$\s+/.test(raw)) transcripts.add(block);
      const comment = /^\s*(?:\$\s+)?#+\s*/.exec(raw);
      if (comment) {
        const part = instructionText(raw.slice(comment[0].length)).trim();
        note = part ? phrase((gap ? '' : note) + ' ' + part).slice(-512) : '';
      } else {
        if (note && rejected(note)) warnings.add(block.line + index + 1);
        note = '';
      }
      gap = false;
    }
  }
  return ({ line, block, intro, comment }) => {
    if (block) {
      if (!transcripts.has(block) && ['console', 'shell-session'].includes(block.lang)) return 'unprompted-transcript';
      if (warnings.has(line)) return 'counterexample';
      if (comment && /^#\s*(?:wrong|incorrect|invalid|obsolete|deprecated)\b/i.test(comment)) return 'counterexample';
      return hints.has(block.line) ? 'counterexample' : undefined;
    }
    const instruction = phrase((prefixes.get(line) ?? '') + instructionText(intro));
    if (!/\b(?:run|execute|invoke|type|use|try|(?:lancez|exécutez|utilisez)(?:\s+pas)?)\s*:?\s*$/i.test(instruction)) return 'inline-mention';
    if (rejected(instruction)) return 'counterexample';
    return hints.has(line) ? 'counterexample' : undefined;
  };
}

function resolve(interfaces, group, words) {
  let best;
  for (const candidate of interfaces) {
    if (candidate.source.group !== group) continue;
    for (const prefix of candidate.prefixes) {
      if (best && best.size >= prefix.length) continue;
      if (prefix.every((token, index) => token === words[index])) best = { candidate, size: prefix.length };
    }
  }
  return best;
}

export function checkInvocation(interfaces, file, item, context) {
  const { words, line, moved } = item;
  const match = resolve(interfaces, file.group?.name, words);
  if (!match) return;
  const { source, model, removed } = match.candidate;
  const { command, path, version, group, status, complete } = source;
  const row = { file: file.path, line, command, path, version, group };
  const skip = (reason) => ({ ...row, status: 'skipped', reason });
  if (file.historical) return skip('historical');
  if (moved) return skip('changed-directory');
  if (isNested(file) && !file.group?.scope && words.slice(0, match.size)
    .some((part, index) => part.includes('/') || (index > 0 && part.includes('.')))) {
    return skip('nested-instructions');
  }
  const reason = context(item);
  if (reason) return skip(reason);
  if (status !== 'available') return skip(status);
  if (file.group?.version && file.group.version !== version) return skip('group-version-mismatch');
  const args = words.slice(match.size);
  const end = args.indexOf('--');
  const inputs = end === -1 ? args : args.slice(0, end);
  if (inputs.some((word) => /[$`*?{}()[\]<>]|\.\.\./.test(word))) return skip('dynamic-or-placeholder');
  // An option before a child name breaks a literal prefix. Do not assign
  // the remaining options to a runnable parent or to a different child.
  if (interfaces.some((other) => other.source.group === group && other.prefixes.some((prefix) =>
    prefix.length > match.size && prefix.slice(0, match.size).every((part, i) => words[i] === part)
      && inputs.includes(prefix[match.size])))) return skip('ambiguous-subcommand');
  if (model.children.has(inputs[0])) return skip('no-child-inventory');
  if (model.children.size || !model.runnable) {
    if (/^[A-Z][A-Z0-9_-]+$/.test(inputs[0])) return skip('dynamic-or-placeholder');
    if (!model.runnable) {
      if (complete && label(inputs[0])) {
        // A mistaken positional can be sensitive. Identify it by command
        // number on the line and keep its spelling out of the report.
        return { ...row, status: 'invalid', reason: 'unknown-subcommand', invocation: item.invocation };
      }
      return skip('ambiguous-subcommand');
    }
  }

  let options = 0;
  let deprecated;
  let operand = false;
  const warning = () => ({ ...row, status: 'deprecated', reason: 'deprecated', option: deprecated });
  const uncertain = (reason) => deprecated ? warning() : skip(reason);
  for (let i = 0; i < args.length; i++) {
    const word = args[i];
    if (word === '--') break;
    if (!word.startsWith('-') || word === '-') {
      if (model.children.size || !model.positionals || (source.format === 'parseArgs' && !complete)) {
        return uncertain('ambiguous-subcommand');
      }
      operand = true;
      continue;
    }
    if (source.format === 'help' && /^-\d+(?:\.\d+)?$/.test(word) && !model.flags.has(word)) return uncertain('ambiguous-value');
    const name = word.split('=', 1)[0];
    if (!flag(name)) return uncertain('unsupported-option');
    const spec = model.flags.get(name);
    if (!spec) {
      // A help snapshot cannot tell whether a wrapper forwards this
      // option to a program named by an earlier operand.
      if (operand && source.format === 'help') return uncertain('possible-forwarding');
      if (removed.has(name)) return { ...row, status: 'invalid', reason: 'removed', option: name };
      if (!complete) return uncertain('partial-inventory');
      const elsewhere = interfaces.some((other) => other.source.group === group && other.source.version === version
        && other.source.status === 'available' && other.model.flags.has(name));
      return { ...row, status: 'invalid', reason: elsewhere ? 'other-command' : 'absent', option: name };
    }
    options++;
    if (spec.deprecated) deprecated ??= name;
    if (word.includes('=')) {
      if (!spec.takesValue || !name.startsWith('--') || word === name + '=') return uncertain('unsupported-value');
    } else if (spec.takesValue) {
      if (++i === args.length) {
        if (!item.block) return uncertain('inline-mention');
        if (operand && source.format === 'help') return uncertain('possible-forwarding');
        return { ...row, status: 'invalid', reason: 'missing-value', option: name };
      }
      if (!args[i]) return uncertain('unsupported-value');
      if (/^-./.test(args[i])) {
        if (source.format === 'parseArgs') return { ...row, status: 'invalid', reason: 'ambiguous-value', option: name };
        if (!spec.numeric || !/^-\d+(?:\.\d+)?$/.test(args[i])) return uncertain('ambiguous-value');
      }
    }
  }
  if (deprecated) return warning();
  return { ...row, status: 'checked', reason: 'inventory', options };
}
