// Route the existing discovery code to one read-only tree during a comparison.
// An absent entry in a revision must never fall back to the working directory.
import { AsyncLocalStorage } from 'node:async_hooks';
import * as fs from 'node:fs';

const trees = new AsyncLocalStorage();
export const currentTree = () => trees.getStore();
export const inTree = (tree, fn) => trees.run(tree, fn);
export const lstatSync = (path) => (currentTree() ?? fs).lstatSync(path);
export const readdirSync = (path) => (currentTree() ?? fs).readdirSync(path);
export const readFileSync = (path, encoding) => (currentTree() ?? fs).readFileSync(path, encoding);
export const readlinkSync = (path) => (currentTree() ?? fs).readlinkSync(path);
export function realpathSync(path) {
  const tree = currentTree();
  if (!tree) return fs.realpathSync(path);
  if (path !== tree.root) throw new Error('No physical path inside a revision');
  return tree.root;
}
