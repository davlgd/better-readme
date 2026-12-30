// Read release identifiers as written. Ordering, prefixes and version schemes
// belong to the author. A date or tag needs independent evidence.
const IDENTIFIER = /^(?!.*\.\.)[a-zA-Z0-9][a-zA-Z0-9.+_-]{0,95}$/;
const DATE = /(?:\s+[-–—]\s+(\d{4}-\d\d-\d\d)|\s+\((\d{4}-\d\d-\d\d)\))$/;

function releaseHeading(heading, prefix) {
  if (heading.setext || heading.html) return null;
  const { text, line } = heading;
  const suffix = DATE.exec(text);
  let title = suffix ? text.slice(0, suffix.index) : text;
  const prefixed = prefix && title.startsWith(prefix + ' ');
  if (prefixed) title = title.slice(prefix.length + 1).trimStart();
  const bracket = /^\[([^\]]+)\](?:\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\])?$/.exec(title);
  const id = bracket?.[1] ?? title;
  if (!IDENTIFIER.test(id)) return null;
  if (/^unreleased$/i.test(id)) return { line, unreleased: true };
  if (prefix && !prefixed) return null;
  if (!bracket && !/^v?\d/i.test(id)) return null;
  return { line, id, date: suffix?.[1] ?? suffix?.[2] ?? null };
}

// Version-like headings at another level may be releases, even when
// the generator uses a different level for a patch. Never rank them.
function possibleRelease(text, prefix) {
  // Markup can hide a version, but a numbered category such as "1. Fixes"
  // belongs to its release. This test only withholds a comparison.
  const bare = (value) => value.replace(/[*`\\]|(?<![a-z\d])_|_(?![a-z\d])/gi, '');
  text = bare(text);
  const start = prefix && bare(prefix) + ' ';
  // A link may wrap both the prefix and the identifier.
  const lead = start && [start, '[' + start].find((candidate) => text.startsWith(candidate));
  if (lead) text = text.slice(lead.length).trimStart();
  else if (prefix && text.startsWith('[' + bare(prefix) + ']')) {
    // A heading can link only the component name, then give its version.
    const tail = text.slice(bare(prefix).length + 2);
    text = tail.replace(/^(?:\((?:[^()]|\([^()]*\))*\)|\[[^\]]*\])?\s+/, '');
  }
  // A version marker distinguishes "v5 - Overview" from "1 - Features".
  return /^\[?(?:v\d+|\d+(?:[._+-](?=\S)|\]|\s*[-–—(]\s*\d{4}-|$))/i.test(text);
}

export function readHistory(file, selection, declared) {
  const entries = [];
  const unrecognized = [];
  const unreleased = [];
  const headings = new Map(file.doc.headings.map((h) => [h.line, h]));
  let raw = null;
  for (const [index, text] of file.doc.lines.entries()) {
    const line = index + 1;
    const kind = file.doc.kinds[index];
    if (!raw && kind === 'prose') raw = /^ {0,3}<(textarea|style|script)(?:\s|>)/i.exec(text)?.[1].toLowerCase();
    if (raw) {
      if (text.toLowerCase().includes(`</${raw}>`)) raw = null;
      continue;
    }
    const heading = headings.get(line);
    if (!heading) {
      // A long or ambiguous heading could precede the apparent first release.
      const marker = (kind === 'prose' || kind === 'frontmatter') && /^ {0,3}(#{1,6})(?:[ \t]+|$)/.exec(text);
      if (marker && (marker[1].length === 2 || possibleRelease(text.slice(marker[0].length), selection.headingPrefix))) {
        unrecognized.push(line);
      }
      continue;
    }
    if (heading.level !== 2) {
      if (possibleRelease(heading.text, selection.headingPrefix)) unrecognized.push(line);
      continue;
    }
    const entry = releaseHeading(heading, selection.headingPrefix);
    if (!entry) unrecognized.push(heading.line);
    else if (entry.unreleased) unreleased.push(heading.line);
    else entries.push(entry);
  }
  const first = entries[0];
  const source = selection.versionSource ?? null;
  const version = typeof declared === 'string' && IDENTIFIER.test(declared) ? declared : null;
  let status = 'not-requested';
  if (source) {
    if (!version) status = 'source-unavailable';
    else if (!first || unrecognized[0] < first.line) status = 'unknown-first-release';
    else status = first.id === version ? 'match' : 'mismatch';
  }
  return {
    file: file.path, series: selection.series ?? null, headingPrefix: selection.headingPrefix ?? null, entries, unreleased, unrecognized,
    current: { source, version, status }, dates: 'unverified', tags: 'unverified',
  };
}
