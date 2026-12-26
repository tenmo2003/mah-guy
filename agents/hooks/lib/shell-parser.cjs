/**
 * Minimal shell parser for the guard: finds every simple command in a script,
 * including those inside substitutions and subshells. It expands nothing, and
 * reads syntax it does not know as commands rather than hiding it.
 */

const KEYWORDS = new Set(["!", "{", "if", "then", "elif", "else", "while", "until", "do", "time"]);
const ARRAY_ASSIGNMENT = /^[A-Za-z_]\w*\+?=$/;
const ANSI_C_ESCAPES = { n: "\n", r: "\r", t: "\t" };

class Parser {
  constructor(text, budget) {
    this.text = text;
    this.budget = budget;
    this.spend(text.length);
    this.pos = 0;
    this.commands = [];
    this.pendingHeredocs = [];
    this.unclosedHeredocs = new Set();
    this.isBalanced = true;
    this.open = [];
    this.owner = null;
    this.line = 0;
    this.startCommand();
  }

  spend(characters) {
    this.budget.characters -= characters;
    if (this.budget.characters < 0) throw new RangeError("shell script is too complex");
  }

  startCommand() {
    this.command = { words: [], stdin: [], substituted: new Set(), isArray: false, isFollowedByParen: false, isCaptured: false, owner: this.owner, line: this.line };
    this.isAtStart = true;
    this.startWord();
  }

  startWord() {
    this.word = null;
    this.isQuoted = false;
    this.isSubstituted = false;
    this.redirect = null;
  }

  append(chars) {
    this.word = (this.word ?? "") + chars;
  }

  appendQuoted(chars) {
    this.append(chars);
    this.isQuoted = true;
  }

  endWord() {
    if (this.word === null) return;
    const { command, word, isQuoted, redirect } = this;
    if (redirect?.includes(">") && !/^(\d+|-|\/dev\/null)$/.test(word)) command.isCaptured = true;
    if (redirect === null) {
      this.trackCase(word);
      command.words.push(word);
      if (this.isSubstituted) command.substituted.add(word);
    } else if (redirect === "<<<") {
      command.stdin.push(word);
    } else if (redirect === "<<" || redirect === "<<-") {
      this.pendingHeredocs.push({ command, delimiter: word, isQuoted, stripTabs: redirect === "<<-" });
    }
    this.startWord();
  }

  /** A `case` pattern ends in a `)` that closes nothing. */
  trackCase(word) {
    if (!this.isAtStart) return;
    this.isAtStart = KEYWORDS.has(word);
    if (word === "case") this.open.push("case");
    if (word === "esac" && this.open.at(-1) === "case") this.open.pop();
  }

  endCommand() {
    this.endWord();
    this.command.isArray = this.open.at(-1) === "(=";
    if (this.open.length > 0) this.command.isCaptured = true;
    this.commands.push(this.command);
    this.startCommand();
  }

  parse({ isSubstitution = false } = {}) {
    const outerOpen = this.open;
    this.open = [];
    while (this.pos < this.text.length) {
      if (this.readExpansion()) continue;
      const char = this.text[this.pos++];
      if (char === ")") {
        this.endWord();
        if (isSubstitution && this.open.length === 0) break;
        this.endCommand();
        if (this.open.at(-1)?.startsWith("(")) this.open.pop();
        else if (this.open.length === 0) this.isBalanced = false;
      } else this.readChar(char);
    }
    this.endCommand();
    this.open = outerOpen;
    return this.commands;
  }

  readChar(char) {
    const next = this.text[this.pos];
    if (char === "\\") this.readEscape();
    else if (char === "'") this.readSingleQuotes();
    else if (char === '"') this.readDoubleQuotes();
    else if (char === "#" && this.word === null) this.match(/.*/y);
    else if (char === "<" || char === ">") this.readRedirect();
    else if (char === "&" && next === ">") this.endWord();
    else if (char === "(") {
      const isArray = ARRAY_ASSIGNMENT.test(this.word ?? "");
      this.command.isFollowedByParen = true;
      this.endCommand();
      const isDouble = next === "(" || this.text[this.pos - 2] === "(";
      this.open.push(isArray ? "(=" : isDouble ? "((" : "(");
    } else if (char === "\n") {
      this.endCommand();
      this.line++;
      this.command.line = this.line;
      this.readHeredocs();
    } else if (char === "|" && next !== "|") {
      this.command.isCaptured = true;
      this.endCommand();
    } else if (";&|".includes(char)) this.endCommand();
    else if (" \t\r".includes(char)) this.endWord();
    else this.append(char);
  }

  readExpansion({ inQuotes = false } = {}) {
    const char = this.text[this.pos];
    if (char === "`") {
      const [, body] = this.match(/`((?:\\[\s\S]|[^\\`])*)[`\\]?/y);
      this.addCommands(body.replace(inQuotes ? /\\([\\`$"])/g : /\\([\\`$])/g, "$1"));
      this.append("");
      this.isSubstituted = true;
      return true;
    }
    if (char !== "$") return false;
    if (this.match(/\$\(/y)) {
      this.readSubstitution();
      return true;
    }
    if (this.match(/\$\{(?=[\s|])/y)) {
      // NOTE: `${ cmd; }` runs a command. Its end is hard to find, so the rest
      // of the text is read as commands too.
      this.addCommands(this.text.slice(this.pos));
      this.readParameter(inQuotes);
      return true;
    }
    if (this.match(/\$\{/y)) {
      this.readParameter(inQuotes);
      return true;
    }
    if (inQuotes) return false;
    const ansiC = this.match(/\$'((?:\\[\s\S]|[^\\'])*)['\\]?/y);
    if (ansiC) {
      this.appendQuoted(ansiC[1].replace(/\\([\s\S])/g, (_, escaped) => ANSI_C_ESCAPES[escaped] ?? escaped));
      return true;
    }
    return this.match(/\$(?=")/y) !== null;
  }

  match(stickyPattern) {
    stickyPattern.lastIndex = this.pos;
    const found = stickyPattern.exec(this.text);
    if (found) this.pos = stickyPattern.lastIndex;
    return found;
  }

  addCommands(text) {
    const { commands, isBalanced } = parseCommands(text, this.budget);
    if (!isBalanced) this.isBalanced = false;
    for (const command of commands) this.commands.push({ ...command, isCaptured: true });
  }

  readSubstitution() {
    const { command, word, isQuoted, redirect, owner } = this;
    this.owner = command;
    this.startCommand();
    this.parse({ isSubstitution: true });
    this.owner = owner;
    Object.assign(this, { command, word: word ?? "", isQuoted, isSubstituted: true, redirect });
  }

  readParameter(inQuotes) {
    this.append("${");
    // Quotes stay special in the pattern of ${a#...}, ${a%...} and ${a/...},
    // even when the expansion itself is inside double quotes.
    const isPattern = this.match(/[!#]?(\w+|[@*?$!-])(\[[^\]$`"']*\])?(?=[#%/^,])/y) !== null;
    const hasSingleQuotes = isPattern || !inQuotes;
    while (this.pos < this.text.length) {
      if (this.readExpansion({ inQuotes })) continue;
      const char = this.text[this.pos++];
      if (char === "\\") this.readEscape();
      else if (char === '"') this.readDoubleQuotes();
      else if (char === "'" && hasSingleQuotes) this.readSingleQuotes();
      else this.append(char);
      if (char === "}") return;
    }
  }

  readEscape() {
    const next = this.text[this.pos++];
    if (next !== undefined && next !== "\n") this.appendQuoted(next);
  }

  readSingleQuotes() {
    const [, body, closing] = this.match(/([^']*)('?)/y);
    this.appendQuoted(body);
    if (!closing) this.isBalanced = false;
  }

  readDoubleQuotes() {
    this.appendQuoted("");
    this.readQuotedText('"');
  }

  readQuotedText(closing = null) {
    while (this.pos < this.text.length) {
      if (this.readExpansion({ inQuotes: true })) continue;
      const char = this.text[this.pos++];
      if (char === closing) return;
      if (char === "\\" && '$`"\\\n'.includes(this.text[this.pos])) this.readEscape();
      else this.append(char);
    }
    if (closing) this.isBalanced = false;
  }

  readRedirect() {
    if (/^(\d+|\{\w+\})$/.test(this.word ?? "")) this.startWord();
    this.pos--;
    if (this.match(/[<>]\(/y)) {
      this.readSubstitution();
      return;
    }
    this.endWord();
    const [operator] = this.match(/<<<|<<-|<<|<>|[<>]&|>>|>\||[<>]/y);
    const isShift = operator === "<<" && this.open.includes("((");
    this.redirect = isShift ? "<" : operator;
  }

  readHeredocs() {
    for (const { command, delimiter, isQuoted, stripTabs } of this.pendingHeredocs.splice(0)) {
      const body = this.readHeredocBody(delimiter, stripTabs);
      // NOTE: without a closing line this may not be a heredoc at all, so keep
      // reading the text as commands rather than hide it from the guard.
      if (body === null) return;
      command.stdin.push(body);
      if (!isQuoted) {
        const expansions = new Parser(body, this.budget);
        expansions.readQuotedText();
        for (const inner of expansions.commands) this.commands.push({ ...inner, isCaptured: true });
      }
    }
  }

  readHeredocBody(delimiter, stripTabs) {
    const key = `${stripTabs} ${delimiter}`;
    if (this.unclosedHeredocs.has(key)) return null;
    const lines = [];
    let cursor = this.pos;
    while (cursor < this.text.length) {
      const end = this.text.indexOf("\n", cursor);
      const stop = end === -1 ? this.text.length : end;
      const raw = this.text.slice(cursor, stop).replace(/\r$/, "");
      const line = stripTabs ? raw.replace(/^\t+/, "") : raw;
      cursor = stop + 1;
      if (line === delimiter) {
        this.pos = cursor;
        return lines.join("\n");
      }
      lines.push(line);
    }
    this.spend(this.text.length - this.pos);
    this.unclosedHeredocs.add(key);
    return null;
  }
}

/**
 * @typedef {object} Command
 * @property {string[]} words   unquoted words, without redirects
 * @property {string[]} stdin   heredoc and here-string contents
 * @property {Set<string>} substituted  the words that hold a command substitution
 * @property {boolean} isArray  an array literal, `a=(...)`, not a command
 * @property {boolean} isFollowedByParen  as in the glob `!(a)`
 * @property {boolean} isCaptured  its output goes to a pipe, file or group
 * @property {Command|null} owner  the command whose substitution it is in
 * @property {number} line  how many line breaks precede it
 */

/**
 * @param {string} text
 * @param {{ characters: number }} budget  how much text may still be read,
 *   shared by every script nested in the first one
 * @returns {{ commands: Command[], isBalanced: boolean }} isBalanced is false
 *   when a quote or a `)` has no partner, so the commands may be misread
 * @throws {RangeError} when the script is too deeply nested or over budget
 */
function parseCommands(text, budget) {
  const parser = new Parser(text, budget);
  return { commands: parser.parse(), isBalanced: parser.isBalanced };
}

module.exports = { KEYWORDS, parseCommands };
