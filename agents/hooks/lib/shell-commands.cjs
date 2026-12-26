/**
 * Lists the programs a shell script runs, so guard rules can match on words
 * instead of raw text. Nothing is expanded, so `$cmd -x` stays opaque.
 *
 * Quoted text is only a command when something runs it:
 * - arguments of a shell, `ssh` and the like are read as scripts;
 * - if a shell in the script may read text from elsewhere in it, through a
 *   pipe, a file, a variable or a substitution, all text in it is checked
 *   except what is only printed or committed;
 * - text for an unknown program counts only when it holds several commands,
 *   so that merely mentioning a command is fine.
 */
const path = require("path");
const { KEYWORDS, parseCommands } = require("./shell-parser.cjs");

const SHELLS = new Set([
  "sh",
  "bash",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "ash",
  "mksh",
  "csh",
  "tcsh",
  "pwsh",
  "powershell",
  "$SHELL",
  "${SHELL}",
]);
const SCRIPT_ARGUMENT_PROGRAMS = new Set(["trap", "env", "watch", "foreach"]);
const SCRIPT_RUNNERS = new Set(["ssh", "su", "source", "parallel", "at", "batch", "crontab"]);
const LOOKUP_PROGRAMS = new Set(["man", "which", "whereis", "whatis", "type", "info", "tldr", "apropos"]);
const PROGRAMS_WITH_RM = new Set(["docker", "podman", "npm", "pnpm", "yarn", "bun", "aws", "gsutil", "gcloud", "svn", "hg"]);
const FILE_RUN_WRAPPERS = new Set(["sudo", "nohup", "exec", "env", "nice", "command", "setsid"]);
const COMPOUND_KEYWORDS = new Set(["{", "if", "while", "until", "for", "case", "select", "function", "exec", "coproc"]);
const SUDO_OPTION_WITH_VALUE = /^-[a-zA-Z]*[ugpCDhRrTt]$/;
const SSH_OPTION_WITH_VALUE = /^-[a-zA-Z0-9]*[BbcDEeFIiJLlmOoPpQRSWw]$/;
const SHELL_OPTION_WITH_VALUE = /^([-+][a-zA-Z]*[oO]|--rcfile|--init-file)$/;
const UNREADABLE_PATH = /^$|^-$|^\/(dev|proc)\/|[*?[]|(?<!\$)\{/;
const TEXT_PROGRAMS = new Set(["echo", "printf", "cat", "tee", "grep", "egrep", "fgrep", "rg", "jq", "gh"]);
const GIT_TEXT_SUBCOMMANDS = new Set(["commit", "tag", "log", "show", "grep", "notes", "merge", "stash"]);
const GIT_OPTIONS_WITH_VALUE = new Set([
  "-C",
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--config-env",
  "--attr-source",
]);
const ASSIGNMENT = /^[A-Za-z_]\w*(\[[^\]]*\])?\+?=/;
const PROGRAM_PATH = /^(\S*\/bin\/)?[^/\s]+$/;
const MAX_DEPTH = 50;
const MAX_CHARACTERS = 20_000_000;

function spend(budget, amount) {
  budget.characters -= amount;
  if (budget.characters < 0) throw new RangeError("shell script is too complex");
}

const hasSpace = (word) => /\s/.test(word);
const programName = (word) => (PROGRAM_PATH.test(word) ? path.posix.basename(word) : "");

function gitSubcommand(args) {
  let index = 0;
  while (index < args.length && args[index].startsWith("-")) {
    index += GIT_OPTIONS_WITH_VALUE.has(args[index]) ? 2 : 1;
  }
  return { subcommand: args[index], options: args.slice(index + 1) };
}

/** Whether the `rm` after these words is a subcommand, as in `docker rm`. */
function isOwnSubcommand(words) {
  return PROGRAMS_WITH_RM.has(words[0]) && !words.some((word) => /^(exec|run|x|dlx|ssh)$/.test(word));
}

function isTextCall([program, ...args]) {
  if (program === "gh") return !args.includes("ssh");
  if (program === "git") return GIT_TEXT_SUBCOMMANDS.has(gitSubcommand(args).subcommand);
  return program === "rm" || TEXT_PROGRAMS.has(program);
}

/**
 * Finds the known programs among the words, looking past wrappers such as
 * `sudo -u root`. A name right after an option may be that option's value, so
 * the search goes on behind it.
 */
function callsIn(words, budget) {
  const calls = [];
  let start = 0;
  if (LOOKUP_PROGRAMS.has(words[0]) || (words[0] === "command" && words[1] === "-v")) return calls;
  while (start < words.length && (KEYWORDS.has(words[start]) || ASSIGNMENT.test(words[start]))) start++;
  for (let index = start; index < words.length; index++) {
    const name = programName(words[index]);
    const isKnown =
      name === "rm" || name === "git" || isShellCall([name]) || SCRIPT_RUNNERS.has(name) || TEXT_PROGRAMS.has(name);
    if (!isKnown || (name === "rm" && isOwnSubcommand(words.slice(start, index)))) continue;
    spend(budget, words.length - index);
    calls.push([name, ...words.slice(index + 1)]);
    if (SCRIPT_RUNNERS.has(name)) continue;
    const previous = index > start ? words[index - 1] : "";
    if (!/^-./.test(previous) || /^(-exec|-execdir|--)$/.test(previous)) break;
  }
  return calls;
}

function leadingCall(words) {
  const start = words.findIndex(
    (word) => !KEYWORDS.has(word) && !ASSIGNMENT.test(word) && !word.startsWith("-") && word !== "sudo",
  );
  const name = start === -1 ? "" : programName(words[start]);
  return name ? [[name, ...words.slice(start + 1)]] : [];
}

const isShellCall = ([program]) => program === "eval" || SHELLS.has(program);

function operandsOf(args, optionWithValue) {
  let index = 0;
  while (index < args.length && /^[-+]./.test(args[index])) {
    index += optionWithValue.test(args[index]) ? 2 : 1;
  }
  return args.slice(index);
}

/** Whether output may leave through a redirect around several commands. */
const isCompound = ({ words }) => words.includes("{") || COMPOUND_KEYWORDS.has(words.find((word) => word !== "!" && word !== "time"));

/** The file that a command such as `./build.sh` or `. env.sh` runs, or null. */
function runFile(words) {
  const isPrefix = (word) =>
    KEYWORDS.has(word) || ASSIGNMENT.test(word) || FILE_RUN_WRAPPERS.has(word) || word.startsWith("-");
  const start = words.findIndex((word) => !isPrefix(word));
  if (words[start] === ".") return words[start + 1] ?? null;
  return words[start]?.includes("/") ? words[start] : null;
}

/** Whether `sudo -s` or `sudo -i` starts a shell that reads its input. */
function isSudoShell(words) {
  const args = words.slice(words.indexOf("sudo") + 1);
  if (args.length === words.length || operandsOf(args, SUDO_OPTION_WITH_VALUE).length > 0) return false;
  return args.some((arg) => /^(-[a-zA-Z]*[si]|--shell|--login)$/.test(arg));
}

function scriptArgument([program, ...args]) {
  if (program === "eval") return args.join(" ");
  if (program === "ssh") return operandsOf(args, SSH_OPTION_WITH_VALUE).slice(1).join(" ") || null;
  if (program !== "su" && !SHELLS.has(program)) return null;
  const flag = args.findIndex((arg) => /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
  // NOTE: some harnesses send argv arrays that arrive here joined without
  // quotes, so the script may be spread over all the remaining words.
  return flag === -1 ? null : args.slice(flag + 1).join(" ");
}

/**
 * The file and variable names in a script, except where a file is only run or
 * made executable: any other mention may be what fills it.
 */
function mentionedNames(script) {
  const names = new Set();
  let isRun = false;
  let isStart = true;
  for (const token of script.replace(/['"\\]/g, "").match(/[^\s;&|()<>`=,:[\]]+|[\n;&|<>]/g) ?? []) {
    const name = path.posix.basename(token);
    const isWrapper = isStart && FILE_RUN_WRAPPERS.has(token);
    if (SHELLS.has(name) || name === "source" || name === "chmod" || (isStart && token === ".")) isRun = true;
    else if (isStart && token.includes("/")) isRun = false;
    else if (!isRun || !/^([-+].*|\d+|pipefail)$/.test(token)) {
      if (!isRun) names.add(name);
      isRun = false;
    }
    isStart = isWrapper || /^[\n;&|]$/.test(token);
  }
  return names;
}

class CallFinder {
  constructor(script) {
    this.calls = [];
    this.budget = { characters: MAX_CHARACTERS };
    this.script = script;
  }

  get names() {
    return (this.cachedNames ??= mentionedNames(this.script));
  }

  parse(script, depth) {
    if (depth > MAX_DEPTH) throw new RangeError("shell script is nested too deeply");
    return parseCommands(script, this.budget);
  }

  /**
   * Reads text that is certainly run as a script.
   * @returns {boolean} whether it may also run text from outside itself
   */
  addScript(script, depth = 0) {
    const { commands, isBalanced } = this.parse(script, depth);
    let runsOtherText = !isBalanced;
    const isRedirectable = !isBalanced || commands.some(isCompound);
    for (const { words, stdin, substituted, isArray } of commands) {
      if (isArray) continue;
      const calls = callsIn(words, this.budget);
      const readsText = this.addCalls(calls, depth, substituted);
      const file = runFile(words);
      const runsText = isSudoShell(words) || (file !== null && this.isWritten(file, substituted));
      const isOpaque = depth > 0 && words.length > 0 && (substituted.has(words[0]) || (words[0].startsWith("$") && this.isFilledIn(words[0])));
      runsOtherText ||= readsText || runsText || isOpaque;

      if (calls.some(isShellCall)) {
        if (readsText) for (const text of stdin) this.addScript(text, depth + 1);
      } else if (words.some((word) => SCRIPT_ARGUMENT_PROGRAMS.has(programName(word)))) {
        for (const word of words.filter(hasSpace)) {
          if (this.addScript(word, depth + 1)) runsOtherText = true;
        }
      } else if (!calls.some(isTextCall)) {
        for (const text of [...words.filter(hasSpace), ...stdin]) this.addText(text, depth + 1, 2);
      }
    }
    if (runsOtherText) {
      for (const command of commands) {
        const isCaptured = command.isCaptured || isRedirectable;
        this.addPossibleInput({ ...command, isCaptured }, depth + 1);
      }
    }
    return runsOtherText;
  }

  addPossibleInput(command, depth) {
    if (this.isPrinted(command)) return;
    const { words, stdin, isCaptured } = command;
    const calls = callsIn(words, this.budget);
    if (isCaptured) {
      for (const script of calls.map(scriptArgument)) {
        if (script === null) continue;
        for (const inner of this.parse(script, depth).commands) {
          this.addPossibleInput({ ...inner, isCaptured }, depth + 1);
        }
      }
    }
    const values = words.filter((word) => ASSIGNMENT.test(word)).map((word) => word.replace(ASSIGNMENT, ""));
    const args = calls.some(isShellCall) ? [] : [...words.filter(hasSpace), words.slice(1).join(" ")];
    for (const text of [...values, ...args, ...stdin]) this.addText(text.replaceAll("\\n", "\n"), depth, 1);
  }

  /** Whether the text in a command only ends up on the terminal or in git. */
  isPrinted(command) {
    for (let current = command; current; current = current.owner) {
      const calls = callsIn(current.words, this.budget);
      if (current.isCaptured || !calls.some((call) => isTextCall(call) && call[0] !== "tee")) return false;
    }
    return true;
  }

  /** Reads text that may only mention commands: just the leading words count. */
  addText(text, depth, minCommands) {
    const commands = this.parse(text, depth).commands.filter(({ words, isArray }) => words.length > 0 && !isArray);
    const startsShell = commands.some(({ words }) =>
      leadingCall(words).some((call) => isShellCall(call) || SCRIPT_RUNNERS.has(call[0])),
    );
    const perLine = new Map();
    for (const { line } of commands) perLine.set(line, (perLine.get(line) ?? 0) + 1);
    for (const { words, substituted, line } of commands) {
      // NOTE: a line with a single command in it may as well be prose.
      if (perLine.get(line) < minCommands && !(startsShell && perLine.size === 1)) continue;
      const calls = leadingCall(words);
      this.addCalls(calls, depth, substituted);
      if (!startsShell && calls.some(isTextCall)) continue;
      for (const word of words.filter(hasSpace)) this.addText(word, depth + 1, startsShell || minCommands === 1 ? 1 : 2);
    }
  }

  /** @returns {boolean} whether a call may run text from elsewhere in the script */
  addCalls(calls, depth, substituted) {
    let readsText = false;
    for (const call of calls) {
      this.calls.push(call);
      if (call[0] === "git") this.addGitConfig(call, depth);
      const script = scriptArgument(call);
      if (script === null) readsText ||= this.readsInput(call, substituted);
      else {
        const runsOtherText = this.addScript(script, depth + 1);
        readsText ||= runsOtherText || this.isFilledIn(script) || call.some((word) => substituted.has(word));
      }
    }
    return readsText;
  }

  addGitConfig(words, depth) {
    words.forEach((word, index) => {
      if (words[index - 1] !== "-c" || !/^[\w.-]+=/.test(word) || !hasSpace(word)) return;
      this.addScript(word.replace(/^[^=]*=!?/, ""), depth + 1);
    });
  }

  readsInput([program, ...args], substituted) {
    if (program !== "source" && !SHELLS.has(program)) return SCRIPT_RUNNERS.has(program);
    if (args.includes("--version") || args.includes("--help")) return false;
    const [file = ""] = operandsOf(args, SHELL_OPTION_WITH_VALUE);
    const readsStdin = args.some((arg) => /^-[a-zA-Z]*s[a-zA-Z]*$/.test(arg));
    return readsStdin || this.isWritten(file, substituted);
  }

  /** Whether this script may have written the file, or its name is unclear. */
  isWritten(file, substituted) {
    const name = path.posix.basename(file).replace(/\$(\w+|\{\w+\})/g, "");
    return UNREADABLE_PATH.test(file) || substituted.has(file) || this.isFilledIn(file) || this.names.has(name);
  }

  /** Whether a script is empty or has placeholders that this script may fill. */
  isFilledIn(script) {
    if (/^\s*$|\{\}|\$\{?[@*\d]/.test(script)) return true;
    return [...script.matchAll(/\$\{?[!#]?([A-Za-z_]\w*)/g)].some(([, name]) => this.names.has(name));
  }
}

/**
 * @param {string} script
 * @returns {string[][]} the programs it may run, each with its arguments;
 *   the program name comes first, without its directory
 * @throws {RangeError} when the script is too complex to check
 */
function programCalls(script) {
  const finder = new CallFinder(script);
  finder.addScript(script);
  return finder.calls;
}

/**
 * Lists the commands written out in a script itself, leaving out those behind
 * a wrapper such as `sudo` or inside text for another shell.
 *
 * @param {string} script
 * @returns {{ commands: { call: string[], isLiteral: boolean }[], isBalanced: boolean }}
 *   isLiteral is false when a substitution or glob adds to the words
 */
function plainCommands(script) {
  const { commands, isBalanced } = parseCommands(script, { characters: MAX_CHARACTERS });
  const plain = commands
    .filter(({ isArray }) => !isArray)
    .map(({ words, substituted, isFollowedByParen }) => {
      const start = words.findIndex((word) => !KEYWORDS.has(word));
      const call = start === -1 ? [] : [programName(words[start]), ...words.slice(start + 1)];
      return { call, isLiteral: substituted.size === 0 && !isFollowedByParen };
    });
  return { commands: plain, isBalanced };
}

module.exports = { programCalls, plainCommands, gitSubcommand };
