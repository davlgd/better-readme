// Named groups keep default documents and their instruction roles. The
// scope, version and labels can leave task, path and copy checks open.
import { lstatSync, readdirSync, realpathSync } from './files.mjs';
import { join } from 'node:path';

import { ConfigError, entryAt, localPath } from './documents.mjs';

export const SKIPPED_DIRS = new Set(['node_modules', 'vendor', 'third_party', 'target', 'dist', 'build', 'out', '.git']);
const MAX_DEPTH = 8;
const MAX_ENTRIES = 100000;
const MAX_EXAMPLES = 250;
const KEYS = ['name', 'paths', 'exclude', 'scope', 'language', 'platform', 'version'];
const label = (value) => typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,95}$/.test(value);
const paths = (list) => Array.isArray(list) && list.every((path) => path === '.' || localPath(path));
export const ruleText = (path) => /(?:^|\/)\.(?:cursorrules|windsurfrules)$|(?:^|\/)\.cursor\/rules\/.+\.mdc$/i.test(path);
export const selectable = (path) => /\.(md|markdown)$/i.test(path) || ruleText(path);
const under = (file, folder) => folder === '.' || file === folder || file.startsWith(folder + '/');

// A default document can also be a link to a selected entry in the same
// directory. Never assign its target's group across an exclusion.
export function covers(group, path) {
  return group.paths.some((folder) => under(path, folder))
    && !group.exclude?.some((folder) => under(path, folder));
}

export function validateGroups(groups, source) {
  if (!Array.isArray(groups)) throw new ConfigError(`"groups" must be a list in ${source}`);
  const names = new Set();
  for (const group of groups) {
    if (!group || typeof group !== 'object' || Object.keys(group).some((key) => !KEYS.includes(key))
        || !label(group.name) || !paths(group.paths) || !group.paths.length
        || (group.exclude !== undefined && !paths(group.exclude))
        || (group.scope !== undefined && group.scope !== '.' && !localPath(group.scope))
        || ['language', 'platform', 'version'].some((key) => group[key] !== undefined && !label(group[key]))) {
      throw new ConfigError(`Invalid document group in ${source}. Check its name, paths, exclusions, scope and labels`);
    }
    if (names.has(group.name)) throw new ConfigError(`Duplicate document group: ${group.name}`);
    names.add(group.name);
  }
  return groups;
}

export function selectGroups(root, groups, { files, fromGit, ignored, tree }, unavailable) {
  const named = new Map(groups.map(({ name, paths }) => [name, new Set(paths)]));
  const skippedPaths = [];
  const unmatchedExclusions = [];
  const members = new Map();
  const excluded = [];
  const counts = {};
  const omitted = new Set();
  const visible = new Set(files);
  const directories = new Set();
  if (fromGit && groups.length) {
    for (const file of files) {
      for (let i = file.indexOf('/'); i >= 0; i = file.indexOf('/', i + 1)) directories.add(file.slice(0, i));
    }
  }
  const omit = (path, reason, group) => {
    if (named.get(group)?.has(path)) skippedPaths.push({ group, path, reason });
    omitted.add(path);
    counts[reason] = (counts[reason] ?? 0) + 1;
    if (excluded.length < MAX_EXAMPLES) excluded.push({ path, reason, ...(group && { group }) });
  };

  let remaining = MAX_ENTRIES;
  for (const group of groups) {
    const { name, scope, exclude = [] } = group;
    if (!tree && scope && scope !== '.' && !entryAt(root, scope)?.isDirectory()) {
      throw new ConfigError(`Group ${name} needs a local directory as its scope: ${scope}`);
    }
    const unmatched = new Set(exclude);
    const visited = new Set();
    function visit(path, entry, depth) {
      if (visited.has(path)) return;
      visited.add(path);
      if (--remaining < 0) throw new ConfigError(`Group scan exceeds ${MAX_ENTRIES} entries. Select smaller folders`);
      const excludedBy = exclude.find((folder) => under(path, folder));
      if (excludedBy) {
        unmatched.delete(excludedBy);
        return omit(path, 'excluded-by-group', name);
      }
      if (!entry) unavailable.add(path);
      if (!entry || entry.isSymbolicLink()) return omit(path, 'link-or-unreadable', name);
      // A deliberately named path overrides the default folder filter.
      if (depth && entry.isDirectory() && SKIPPED_DIRS.has(path.split('/').pop())) return omit(path, 'skipped-folder', name);
      if (path !== '.' && !localPath(path)) return omit(path, 'unsupported-path', name);
      if (path !== '.' && (fromGit ? !visible.has(path) && !directories.has(path) : ignored(path, entry.isDirectory()))) {
        return omit(path, 'ignored-or-unlisted', name);
      }
      if (entry.isDirectory()) {
        if (depth > MAX_DEPTH) return omit(path, 'depth-limit', name);
        let children;
        try {
          children = readdirSync(join(root, path)).sort();
        } catch {
          unavailable.add(path);
          return omit(path, 'link-or-unreadable', name);
        }
        for (const child of children) {
          const key = path === '.' ? child : path + '/' + child;
          let info;
          try {
            info = lstatSync(join(root, key));
          } catch {
            // The entry may have disappeared since the listing.
          }
          visit(key, info, depth + 1);
        }
        return;
      }
      if (!entry.isFile() || !selectable(path)) return;
      if (members.has(path)) throw new ConfigError(`Ambiguous document ${path} in groups ${members.get(path).name} and ${name}`);
      members.set(path, group);
    }
    for (const path of [...group.paths].sort((a, b) => b.length - a.length)) {
      const entry = path === '.' ? lstatSync(realpathSync(root)) : entryAt(root, path);
      if (!entry || (!entry.isDirectory() && !(entry.isFile() && selectable(path)))) {
        throw new ConfigError(`Group ${name} needs a local Markdown document, instruction file or directory: ${path}`);
      }
      visit(path, entry, 0);
    }
    for (const path of unmatched) unmatchedExclusions.push({ group: name, path });
  }
  return {
    members, omit,
    describe(documents) {
      for (const path of [...visible].sort()) {
        if (!selectable(path) || visitedByGroup(path)) continue;
        if (documents.get(path)?.role === 'linked') omit(path, 'anchor-only');
        else if (!documents.has(path)) omit(path, 'not-selected');
      }
      const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
      return {
        source: fromGit ? 'git' : 'directory', excluded, counts, skippedPaths, unmatchedExclusions, truncated: total > excluded.length,
        limitations: [
          'Exclusions describe observed paths. An ignored or skipped directory may stand for its whole subtree.',
          'A group exclusion leaves independent selections in place.',
          'Group walks descend eight levels. An include walk descends four.',
          ...(!fromGit ? ['Discovery without Git descends four levels and handles simple root ignore entries only.'] : []),
        ],
      };
    },
  };

  function visitedByGroup(path) {
    if (omitted.has('.')) return true;
    const parts = path.split('/');
    return parts.some((_, i) => omitted.has(parts.slice(0, i + 1).join('/')));
  }
}
