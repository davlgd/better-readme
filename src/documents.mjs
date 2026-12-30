// Paths in configuration and reports use slashes, independent of the host.
import { lstatSync, readdirSync, readlinkSync, realpathSync } from './files.mjs';
import { isAbsolute, join, sep } from 'node:path';

export class ConfigError extends Error {}

/** Tells whether an instruction file belongs to a subfolder, where commands run against another manifest. */
export function isNested(file) {
  if (file.role !== 'agent' || file.rootRule || !file.path.includes('/')) return false;
  if (/^(?:\.github\/(?:copilot-instructions\.md$|instructions\/)|\.claude\/(?:CLAUDE\.md$|rules\/)|\.(?:cursor|windsurf|devin)\/rules\/)/.test(file.path)) return false;
  // The original include option treats skills as repository procedures.
  return !(/(^|\/)SKILL\.md$/i.test(file.path) && !file.group);
}

export function localPath(value) {
  return typeof value === 'string' && !/[\\:\u0000-\u001f]/.test(value)
    && value.split('/').every((part) => part && !['.', '..', '.git'].includes(part.toLowerCase()));
}

// Check each component before opening the next one. An explicit selection must
// have the same spelling on disk and cannot pass through a symbolic link.
export function entryAt(root, path, native = false) {
  // Existing include entries use native names. A colon or backslash is an
  // ordinary character on POSIX. Portable document settings stay strict.
  if (!native || sep === '\\') {
    if (!localPath(path)) return null;
  } else if (path.includes('\0') || path.split('/').some((part) => !part || ['.', '..', '.git'].includes(part.toLowerCase()))) return null;
  let current = root;
  let entry;
  try {
    for (const part of path.split('/')) {
      if (!readdirSync(current).includes(part)) return null;
      current = join(current, part);
      entry = lstatSync(current);
      if (entry.isSymbolicLink()) return null;
    }
  } catch {
    return null;
  }
  return entry;
}

// Automatic discovery has to handle real file names and in-tree aliases.
// Process ".." after the preceding link has been resolved. Never inspect a
// component outside the repository, even if a later ".." could lead back.
export function internalEntry(root, path) {
  const pending = path.split('/').map((part) => ({ part, linked: false }));
  const parts = [];
  let links = 0;
  let symlink = null;
  let entry;
  let steps = 0;
  const refused = { refused: true };
  try {
    while (pending.length) {
      if (++steps > 512 || pending.length > 512) return refused;
      const { part, linked } = pending.shift();
      if (!part || part === '.') continue;
      if (part === '..') {
        if (!parts.length) return refused;
        parts.pop();
        entry = null;
        continue;
      }
      if (part.toLowerCase() === '.git' || (sep === '\\' && /[:\\]/.test(part))) return refused;
      const folder = join(root, ...parts);
      if (!readdirSync(folder).includes(part)) return linked ? { missing: true } : null;
      const file = join(folder, part);
      entry = lstatSync(file);
      if (!entry.isSymbolicLink()) {
        if (pending.length && !entry.isDirectory()) return linked ? { missing: true } : null;
        parts.push(part);
        continue;
      }
      if (++links > 16) return refused;
      let target = readlinkSync(file);
      if (!pending.length) symlink ??= target.split(sep).join('/');
      if (isAbsolute(target)) {
        // The user can reach the project itself through a symlink.
        // Resolve only the trusted root, never an untrusted target.
        const prefix = [root, realpathSync(root)].map((path) => path.endsWith(sep) ? path : path + sep)
          .find((path) => target.startsWith(path));
        if (!prefix) return refused;
        target = target.slice(prefix.length);
        parts.length = 0;
      }
      const components = target.split(sep).join('/').split('/');
      if (components.length > 512) return refused;
      pending.unshift(...components.map((part) => ({ part, linked: true })));
      entry = null;
    }
    const name = parts.join('/');
    return { entry: entry ?? lstatSync(join(root, name)), name, symlink };
  } catch {
    return refused;
  }
}

export function validateDocuments(documents, source) {
  if (!Array.isArray(documents)) throw new ConfigError(`"documents" must be a list in ${source}`);
  const seen = new Set();
  for (const item of documents) {
    if (!item || typeof item !== 'object' || Array.isArray(item)
        || Object.keys(item).some((key) => !['path', 'kind', 'series', 'versionSource', 'headingPrefix'].includes(key))
        || !['template', 'draft', 'history', 'archive'].includes(item.kind)
        || !localPath(item.path) || !/\.(md|markdown)$/i.test(item.path)) {
      throw new ConfigError(`Expected a relative Markdown path and a kind of template, draft, history or archive. Allowed keys in "documents" are path, kind, series, versionSource and headingPrefix in ${source}`);
    }
    for (const key of ['headingPrefix', 'series', 'versionSource']) {
      if (item[key] !== undefined && item.kind !== 'history') throw new ConfigError(`Only a history can set ${key} in ${source}`);
    }
    if (item.headingPrefix !== undefined && (typeof item.headingPrefix !== 'string'
        || !item.headingPrefix || item.headingPrefix.length > 60 || item.headingPrefix.trim() !== item.headingPrefix
        || /[\p{Cc}\u2028\u2029]/u.test(item.headingPrefix))) {
      throw new ConfigError(`Use a headingPrefix of 1 to 60 characters without surrounding spaces, line breaks or control characters in ${source}`);
    }
    if (item.series !== undefined && (typeof item.series !== 'string'
        || !/^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,95}$/.test(item.series))) {
      throw new ConfigError(`Use a series of 1 to 96 letters, digits, dots, underscores or hyphens, starting with a letter or digit in ${source}`);
    }
    if (item.versionSource !== undefined && (!localPath(item.versionSource)
        || !/(^|\/)package\.json$/.test(item.versionSource))) {
      throw new ConfigError(`Use the relative path of a package.json inside the project as versionSource in ${source}`);
    }
    if (seen.has(item.path)) throw new ConfigError(`Duplicate document: ${item.path}`);
    seen.add(item.path);
  }
  return documents;
}
