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
    let state;
    while (text.length <= 20000) {
      starts.length = 0;
      state = {};
      parsed = segments(text, starts, state);
      // A runner can print "> " banners. Only join a secondary prompt
      // within a compound command or after an operator or backslash.
      const following = block.content[i + 1];
      const continued = prompts && state.open && following && /^\s*>(?:\s|$)/.test(following);
      if (parsed !== undefined && !(parsed && continued)) break;
      const backslash = parsed === undefined;
      parsed = undefined;
      if (++i === block.content.length || i - start > 100) break;
      const next = prompts ? following.replace(/^\s*>(?:\s|$)/, '') : following;
      const prefix = backslash ? text.slice(0, -1) : text + '\n';
      joins.push(prefix.length);
      text = prefix + next;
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
      yield { words, line: line + extra, offset: start + position, comment: state.comments?.get(position) };
    }
  }
}

// Keep quoted separators in their argument. A substitution stays opaque, even
// inside double quotes. Return undefined for a continuation, null to stop.
export function segments(text, starts = [], state = {}) {
  const commands = [];
  const nested = [];
  const closers = [];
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
    if (started && !words.length && !quoted) {
      if (word === 'if') closers.push('fi');
      if (/^(?:for|select|while|until)$/.test(word)) closers.push('done');
      if (word === closers.at(-1)) closers.pop();
    }
    if (started) state.open = prefix && (word === 'do' || word === 'then');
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
    else if (ch === '#' && !started) {
      const newline = text.indexOf('\n', i);
      const position = commands.length;
      finishCommand();
      if (commands.length > position) {
        state.comments ??= new Map();
        state.comments.set(position, text.slice(i, newline === -1 ? text.length : newline));
      }
      if (newline === -1) break;
      i = newline;
    }
    else if (ch === '\n') finishCommand();
    else if (/\s/.test(ch)) finishWord();
    else if (';|&'.includes(ch)) {
      finishCommand();
      state.open = ch === '|' || (ch === '&' && text[i - 1] === '&');
    }
    else {
      word += ch;
      started = true;
    }
  }
  if (quote || nested.length) return null;
  finishCommand();
  if (closers.length) state.open = true;
  return unsupported ? null : commands;
}
