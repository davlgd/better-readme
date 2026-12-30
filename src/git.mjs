import { execFileSync } from 'node:child_process';
import { isAbsolute, relative, resolve, sep } from 'node:path';

import { ConfigError } from './documents.mjs';

const SAFE_GIT = [
  '--no-replace-objects', '--no-pager', '-c', 'core.fsmonitor=false',
  '-c', 'core.hooksPath=/dev/null', '-c', 'core.untrackedCache=false',
];

export function git(root, args, { input, binary, limit = 256 * 1024 * 1024 } = {}) {
  const env = {
    ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_NO_LAZY_FETCH: '1',
    GIT_ALLOW_PROTOCOL: '',
  };
  // Ignore overrides of the subject's location. Keep the caller's trust
  // and exclude settings, including those supplied by a CI runner.
  for (const key of ['GIT_DIR', 'GIT_COMMON_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY',
    'GIT_ALTERNATE_OBJECT_DIRECTORIES']) delete env[key];
  try {
    return execFileSync('git', [...SAFE_GIT, '-C', root, ...args], {
      encoding: binary ? 'buffer' : 'utf8', input, env, maxBuffer: limit, timeout: 30000,
      stdio: [input ? 'pipe' : 'ignore', 'pipe', 'ignore'],
    });
  } catch (error) {
    if (error.code === 'ETIMEDOUT') throw new ConfigError(`Git timed out after 30 seconds during ${args[0]}`);
    if (error.code === 'ENOBUFS') throw new ConfigError(`Git output exceeded ${limit} bytes during ${args[0]}`);
    return null;
  }
}

const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const MiB = 1024 * 1024;

function commit(root, ref, pinned) {
  // Require a full id or an explicit namespace. A short name could
  // otherwise resolve to a tag instead of the branch the caller intended.
  const name = typeof ref === 'string' && ref.split(/[~^]/, 1)[0];
  if (!name || ref.length > 255 || !/^[a-zA-Z0-9_./-]+(?:[~^]\d*)*$/.test(ref) || ref.includes('..')
      || !(name === 'HEAD' || OID.test(name) || /^refs\/(?:heads|tags|remotes)\/[a-zA-Z0-9_]/.test(name))) {
    throw new ConfigError('Expected a full local commit id, explicit ref or HEAD with an optional parent walk');
  }
  function lookup(value) {
    const id = git(root, ['rev-parse', '--verify', '--end-of-options', `${value}^{commit}`])?.trim();
    if (!id || !OID.test(id)) throw new ConfigError(`Cannot compare revisions. Commit ${ref} is unavailable locally`);
    return id;
  }
  // Resolve a shared name only once, including HEAD in HEAD^ versus HEAD.
  if (!pinned.has(name)) {
    // Look up an explicit ref exactly. A missing branch must not resolve
    // through another namespace such as refs/tags/refs/heads/...
    let value = name;
    if (name.startsWith('refs/')) {
      value = git(root, ['show-ref', '--verify', '--hash', name])?.trim();
      if (!value || !OID.test(value)) throw new ConfigError(`Cannot compare revisions. Commit ${ref} is unavailable locally`);
    }
    pinned.set(name, lookup(value));
  }
  const id = pinned.get(name);
  return name === ref ? id : lookup(id + ref.slice(name.length));
}

function readIndex(root, id) {
  const bytes = git(root, ['ls-tree', '-r', '-l', '-z', '--full-tree', id], { binary: true, limit: 32 * MiB });
  if (!bytes) throw new ConfigError('Cannot list the local tree. Check for missing objects or incomplete history');
  let listing;
  try {
    listing = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ConfigError('Cannot compare non-UTF-8 paths');
  }
  const entries = new Map();
  const directories = new Map([['', new Set()]]);
  for (const row of listing.split('\0')) {
    if (!row) continue;
    const match = /^(\d+) (?:blob|commit) ([a-f0-9]+) +(\d+|-)\t([\s\S]+)$/.exec(row);
    if (!match && /^\d+ blob [a-f0-9]+ +BAD\t/.test(row)) throw new ConfigError('Cannot compare revisions. A local object is missing');
    if (!match || !OID.test(match[2])) throw new ConfigError('Unsupported local tree entry. Check for missing objects');
    const [, mode, oid, bytes, path] = match;
    if (entries.size >= 200000) throw new ConfigError('Cannot compare more than 200000 entries per revision');
    const parts = path.split('/');
    if (parts.length > 128 || /[\\\u0000-\u001f]/.test(path) || (sep === '\\' && path.includes(':'))
        || parts.some((name) => !name || ['.', '..', '.git'].includes(name.toLowerCase()))) {
      throw new ConfigError('Unsupported file name or tree depth in revision');
    }
    let dir = '';
    for (const [i, name] of parts.entries()) {
      directories.get(dir).add(name);
      dir = dir ? dir + '/' + name : name;
      if (i < parts.length - 1 && !directories.has(dir)) directories.set(dir, new Set());
    }
    entries.set(path, { oid, size: Number(bytes), mode });
  }
  return { entries, directories };
}

// Pin both revisions before spending any time listing their trees.
export function readTrees(directory, refs) {
  const root = resolve(directory);
  const location = git(root, ['rev-parse', '--is-inside-work-tree', '--show-prefix']);
  if (location === null) {
    throw new ConfigError('Git cannot open this directory. Check the Git installation, repository and ownership settings');
  }
  if (location !== 'true\n\n') {
    throw new ConfigError('Comparison needs a local repository at its root');
  }
  const pinned = new Map();
  const ids = refs.map((ref) => commit(root, ref, pinned));
  const cache = new Map();
  return ids.map((id) => readTree(root, id, cache));
}

// Read raw blobs lazily, without filters, diffs, checkout, index changes
// or calls to programs from either revision.
function readTree(root, id, cache) {
  const { entries, directories } = readIndex(root, id);
  // Both revisions may share immutable contents, never read budgets.
  const seen = new Set();
  let total = 0;
  let failure;
  const key = (path) => relative(root, path).split(sep).join('/');
  function blob(entry) {
    if (failure) throw failure;
    if (!entry || entry.mode === '160000') throw new Error('No local blob');
    if (!seen.has(entry.oid)) {
      if (entry.size > 4 * MiB || (total += entry.size) > 64 * MiB || seen.size >= 8192) {
        failure = new ConfigError('Revision read limit exceeded. Select fewer files');
        throw failure;
      }
      seen.add(entry.oid);
    }
    if (cache.has(entry.oid)) return cache.get(entry.oid);
    let data;
    try {
      data = git(root, ['cat-file', 'blob', entry.oid], { binary: true, limit: 4 * MiB });
    } catch (error) {
      failure = error;
      throw error;
    }
    if (!data || data.length !== entry.size) {
      failure = new ConfigError('Cannot compare revisions. A required local blob is unavailable');
      throw failure;
    }
    const text = data.toString('utf8');
    cache.set(entry.oid, text);
    return text;
  }
  function lstatSync(path) {
    const name = key(path);
    const entry = entries.get(name);
    const directory = directories.has(name);
    if (!directory && !entry) throw new Error('No tree entry');
    return {
      // A gitlink is a directory, but its children belong to another tree.
      isDirectory: () => directory || entry?.mode === '160000',
      isFile: () => entry?.mode === '100644' || entry?.mode === '100755',
      isSymbolicLink: () => entry?.mode === '120000', size: entry?.size ?? 0,
    };
  }
  function readlinkSync(path) {
    if (!lstatSync(path).isSymbolicLink()) throw new Error('Expected a symbolic link');
    const target = blob(entries.get(key(path)));
    if (isAbsolute(target) || /[\\\u0000-\u001f]/.test(target)) throw new Error('Unsupported link target');
    return target.split('/').join(sep);
  }
  return {
    id, root, entries, directories, lstatSync, readlinkSync,
    readFileSync(path) {
      if (!lstatSync(path).isFile()) throw new Error('Expected a regular file');
      return blob(entries.get(key(path)));
    },
    readdirSync(path) {
      const name = key(path);
      const children = directories.get(name);
      if (!children) {
        const entry = entries.get(name);
        if (entry?.mode === '160000') throw new Error('Cannot inspect submodule contents');
        throw Object.assign(new Error('Expected a directory'), { code: entry ? 'ENOTDIR' : 'ENOENT' });
      }
      return [...children].sort();
    },
    verify() {
      // The discovery layer tolerates unreadable files in a working copy.
      // An incomplete object database must instead stop the comparison.
      if (failure) throw failure;
    },
  };
}
