// The edition identifies a frozen checklist, independent of the checker version.
import { readFileSync } from 'node:fs';

export const EDITION = '0.2.0';

export function checklist() {
  const path = new URL(`../editions/${EDITION}/README.md`, import.meta.url);
  const text = readFileSync(path, 'utf8');
  const requirements = [...text.matchAll(/^\| (R\d+) \| (.+?) \| (.+?) \|$/gm)]
    .map(([, id, requirement, evidence]) => ({ id, requirement, evidence }));
  return { edition: EDITION, scope: 'readme', requirements };
}
