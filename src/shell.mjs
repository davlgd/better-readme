// Read a small subset of shell syntax as data. Never expand or execute a word.
export function* logicalLines(block) {
  const prompts = block.content.some((line) => /^\s*\$\s+/.test(line));
  for (let i = 0; i < block.content.length; i++) {
    const start = i;
    const raw = block.content[i];
    if (prompts && !/^\s*\$\s+/.test(raw)) continue;
    let text = raw.replace(/^\s*\$\s+/, '');
    if (/^\s*#/.test(text)) continue;
    const joins = [];
    const starts = [];
    let parsed;
    while (text.length <= 20000) {
      starts.length = 0;
      parsed = segments(text, starts);
      if (parsed !== undefined) break;
      if (++i === block.content.length || i - start > 100) break;
      joins.push(text.length - 1);
      const next = block.content[i];
      text = text.slice(0, -1) + (prompts ? next.replace(/^\s*>\s/, '') : next);
    }
    const line = block.line + 1 + start;
    if (!parsed) {
      // Unread input might change the directory for later blocks of this section.
      const mayMove = block.content.slice(start).some((value) => /(?:^|[\s;|&])(?:cd|pushd|popd)(?:$|[\s;|&])/.test(value));
      yield { line, unread: true, mayMove };
      return;
    }
    let extra = 0;
    for (const [position, words] of parsed.entries()) {
      while (extra < joins.length && starts[position] >= joins[extra]) extra++;
      yield { words, line: line + extra, offset: start + position };
    }
  }
}

// Keep quoted separators in their argument. A substitution stays opaque, even
// inside double quotes. Return undefined for a continuation, null to stop.
export function segments(text, starts = []) {
  const commands = [];
  const nested = [];
  let words = [];
  let offsets = [];
  let wordStart = 0;
  let unsupported = false;
  let quoted = false;
  let word = '';
  let started = false;
  let quote = '';
  function finishWord() {
    // A shell keyword introduces a command only in command position.
    const prefix = !words.length && !quoted && /^(if|then|elif|else|while|until|do|time|!|\{)$/.test(word);
    if (started && !prefix) {
      // A function body or case arm is not a sequence of root commands.
      if (!quoted && !words.length && /^(?:case|function|[^\s()=]+\(\))$/.test(word)) unsupported = true;
      if (!quoted && words.length === 1 && word === '()') unsupported = true;
      words.push(word);
      offsets.push(wordStart);
    }
    quoted = false;
    word = '';
    started = false;
  }
  function finishCommand() {
    finishWord();
    const command = words.findIndex((value) => !/^[a-zA-Z_]\w*=/.test(value));
    if (command >= 0) {
      commands.push(words.slice(command));
      starts.push(offsets[command]);
    }
    offsets = [];
    words = [];
  }
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (!started) wordStart = i;
    if (ch === '\\' && quote !== "'") {
      if (++i === text.length) return undefined;
      quoted = true;
      // In double quotes a backslash only escapes a few characters.
      if (quote === '"' && !'\\$`"'.includes(text[i])) word += '\\';
      word += text[i];
      started = true;
    } else if (!quote && ch === nested.at(-1)?.end) {
      quote = nested.pop().quote;
      word += ch;
    } else if (quote !== "'" && (ch === '`' || (ch === '(' && (!quote || text[i - 1] === '$')))) {
      nested.push({ quote, end: ch === '(' ? ')' : ch });
      quote = '';
      word += ch;
      started = true;
    } else if (quote) {
      if (ch === quote) quote = '';
      else word += ch;
    } else if (ch === '"' || ch === "'") {
      quoted = true;
      quote = ch;
      started = true;
    } else if (text.startsWith('<<<', i)) {
      word += '<<<';
      started = true;
      i += 2;
    } else if (text.startsWith('<<', i)) return null;
    else if (nested.length) word += ch;
    else if (ch === ')') return null; // A case pattern without its opener
    else if (ch === '#' && !started) break;
    else if (/\s/.test(ch)) finishWord();
    else if (';|&'.includes(ch)) finishCommand();
    else {
      word += ch;
      started = true;
    }
  }
  if (quote || nested.length) return null;
  finishCommand();
  return unsupported ? null : commands;
}
