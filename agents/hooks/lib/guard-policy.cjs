/**
 * Tool-call guard rules shared by every harness: the portable counterpart of
 * Claude Code's `permissions.deny` list, so harnesses without one get the same
 * protection through a pre-tool hook.
 *
 * evaluate() takes a normalized tool call (see hook-io.cjs) and returns the
 * first rule it breaks, or null.
 */
const os = require("os");
const path = require("path");
const { programCalls, gitSubcommand } = require("./shell-commands.cjs");
const { deleteViolation } = require("./delete-policy.cjs");

/** GNU tools accept any unambiguous prefix of a long option. */
function abbreviates(word, option) {
  return word.length > 2 && option.startsWith(word);
}

function hasOption(args, short, long) {
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  return options.some((word) => short.test(word) || abbreviates(word, long));
}

function isRecursiveDelete([program, ...args]) {
  return program === "rm" && hasOption(args, /^-[a-zA-Z]*[rR]/, "--recursive");
}

function isRecursiveForceDelete(call) {
  return isRecursiveDelete(call) && hasOption(call.slice(1), /^-[a-zA-Z]*f/, "--force");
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

const DELETE_DENIED = "Recursive force delete (rm -rf) is not allowed.";
const DELETE_UNCHECKED = "Recursive delete (rm -rf) could not be checked, so it is not allowed.";
const PUSH_DENIED = "Force push is not allowed.";

const SECRET_FILE = /^\.env(\..+)?$/;
const PRIVATE_HOME_DIRS = [".ssh", ".aws"];

const POWERSHELL_TEXT =
  /@(['"])[\s\S]*?\n\1@|'[^']*'|"(?:`[\s\S]|[^"`])*"|(?<![^\s;])#[^\n]*|<#[\s\S]*?#>/g;

/** Rewrites PowerShell comments, paths and backtick escapes for the shell parser. */
function fromPowerShell(command) {
  const code = command.replace(POWERSHELL_TEXT, (text) => (text.startsWith("<#") ? " " : text));
  return code.replaceAll("\\", "/").replace(/`[\s\S]/g, " ");
}

function shellViolation(script, findViolation) {
  try {
    const calls = programCalls(script);
    return calls.some(isForcePush) ? PUSH_DENIED : findViolation(calls);
  } catch (error) {
    if (error instanceof RangeError) return "Shell command is too complex to check.";
    // NOTE: the guard lets a call through when it crashes, but a delete is final.
    if (/\brm\b/.test(script)) return DELETE_UNCHECKED;
    throw error;
  }
}

function posixViolation(script, context) {
  return shellViolation(script, (calls) => {
    const deletes = calls.filter(isRecursiveDelete);
    if (deletes.length === 0) return null;
    try {
      return deleteViolation(script, deletes.length, isRecursiveDelete, context);
    } catch {
      return DELETE_UNCHECKED;
    }
  });
}

/** PowerShell paths and options differ too much to judge a delete's target. */
function powerShellViolation(command) {
  return shellViolation(fromPowerShell(command), (calls) =>
    calls.some(isRecursiveForceDelete) ? DELETE_DENIED : null,
  );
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
 * @param {{ toolKind: string, toolName?: string, command: string, commandCwd?: string, filePaths: string[] }} call
 * @param {{ home?: string, root?: string, tempDir?: string }} [options]  without a
 *   project root, recursive deletes are only allowed in the temp directory
 * @returns {string|null} reason the call is denied, or null to allow it
 */
function evaluate(call, options = {}) {
  const home = options.home ?? os.homedir();
  if (call.toolKind === "Shell") {
    const command = call.command || "";
    const isPowerShell = call.toolName === "powershell";
    if (isPowerShell) return powerShellViolation(command);
    const { root, tempDir } = options;
    return posixViolation(command, { cwd: call.commandCwd, root, home, tempDir });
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
