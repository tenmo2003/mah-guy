/**
 * Tool-call guard rules shared by every harness: the portable counterpart of
 * Claude Code's `permissions.deny` list, so harnesses without one get the same
 * protection through a pre-tool hook.
 *
 * evaluate() is pure: it takes a normalized tool call (see hook-io.cjs) and
 * returns the first rule it breaks, or null.
 */
const os = require("os");
const path = require("path");
const { programCalls, gitSubcommand } = require("./shell-commands.cjs");

/** GNU tools accept any unambiguous prefix of a long option. */
function abbreviates(word, option) {
  return word.length > 2 && option.startsWith(word);
}

function isRecursiveForceDelete([program, ...args]) {
  if (program !== "rm") return false;
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  const has = (short, long) =>
    options.some((word) => short.test(word) || abbreviates(word, long));
  return has(/^-[a-zA-Z]*[rR]/, "--recursive") && has(/^-[a-zA-Z]*f/, "--force");
}

function isForcePush([program, ...args]) {
  if (program !== "git") return false;
  const { subcommand, options } = gitSubcommand(args);
  if (subcommand !== "push") return false;
  const isForceOption = /^(--force|-[a-np-zA-Z0-9]*f)/; // in -ofoo, foo is the value of -o
  const isForceRefspec = /^\+./;
  const isValue = (index) => /^(-o|--push-option)$/.test(options[index - 1]);
  return options.some(
    (word, index) => isForceOption.test(word) || (isForceRefspec.test(word) && !isValue(index)),
  );
}

const SHELL_RULES = [
  {
    matches: isRecursiveForceDelete,
    reason: "Recursive force delete (rm -rf) is not allowed.",
  },
  {
    matches: isForcePush,
    reason: "Force push is not allowed.",
  },
];

const SECRET_FILE = /^\.env(\..+)?$/;
const PRIVATE_HOME_DIRS = [".ssh", ".aws"];

const POWERSHELL_TEXT =
  /@(['"])[\s\S]*?\n\1@|'[^']*'|"(?:`[\s\S]|[^"`])*"|(?<![^\s;])#[^\n]*|<#[\s\S]*?#>/g;

/** Rewrites PowerShell comments, paths and backtick escapes for the shell parser. */
function fromPowerShell(command) {
  const code = command.replace(POWERSHELL_TEXT, (text) => (text.startsWith("<#") ? " " : text));
  return code.replaceAll("\\", "/").replace(/`[\s\S]/g, " ");
}

function shellViolation(script) {
  let calls;
  try {
    calls = programCalls(script);
  } catch (error) {
    if (error instanceof RangeError) return "Shell command is too complex to check.";
    throw error;
  }
  for (const call of calls) {
    const rule = SHELL_RULES.find(({ matches }) => matches(call));
    if (rule) return rule.reason;
  }
  return null;
}

function isInside(file, dir) {
  const relative = path.relative(dir, file);
  const outside = relative === ".." || relative.startsWith(`..${path.sep}`);
  return relative !== "" && !outside && !path.isAbsolute(relative);
}

function fileViolation(file, home) {
  if (SECRET_FILE.test(path.basename(file))) {
    return `Access to secret file ${path.basename(file)} is not allowed.`;
  }
  const absolute = path.resolve(file.replace(/^~(?=$|\/)/, home));
  const dir = PRIVATE_HOME_DIRS.find((name) =>
    isInside(absolute, path.join(home, name)),
  );
  return dir ? `Access to ~/${dir} is not allowed.` : null;
}

/**
 * @param {{ toolKind: string, toolName?: string, command: string, filePaths: string[] }} call
 * @param {{ home?: string }} [options]
 * @returns {string|null} reason the call is denied, or null to allow it
 */
function evaluate(call, options = {}) {
  const home = options.home ?? os.homedir();
  if (call.toolKind === "Shell") {
    const command = call.command || "";
    const isPowerShell = call.toolName === "powershell";
    return shellViolation(isPowerShell ? fromPowerShell(command) : command);
  }
  if (call.toolKind === "Read" || call.toolKind === "Edit") {
    for (const file of call.filePaths || []) {
      const reason = fileViolation(file, home);
      if (reason) return reason;
    }
  }
  return null;
}

module.exports = { evaluate };
