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

const SHELL_RULES = [
  {
    pattern: /^rm\s+(-\S*\s+)*-(rf|fr)\b/,
    reason: "Recursive force delete (rm -rf) is not allowed.",
  },
  {
    pattern: /^git\s+push\b.*\s(--force\S*|-f)(\s|$)/,
    reason: "Force push is not allowed.",
  },
];

const SECRET_FILE = /^\.env(\..+)?$/;
const PRIVATE_HOME_DIRS = [".ssh", ".aws"];

/** Splits a shell line into simple commands on ;, &&, || and |. */
function shellSegments(command) {
  return command
    .split(/;|&&|\|\||\|/)
    .map((segment) => segment.trim())
    .filter(Boolean);
}

function shellViolation(command) {
  for (const segment of shellSegments(command)) {
    const rule = SHELL_RULES.find(({ pattern }) => pattern.test(segment));
    if (rule) return rule.reason;
  }
  return null;
}

function isInside(file, dir) {
  const relative = path.relative(dir, file);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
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
 * @param {{ toolKind: string, command: string, filePaths: string[] }} call
 * @param {{ home?: string }} [options]
 * @returns {string|null} reason the call is denied, or null to allow it
 */
function evaluate(call, options = {}) {
  const home = options.home ?? os.homedir();
  if (call.toolKind === "Shell") return shellViolation(call.command || "");
  if (call.toolKind === "Read" || call.toolKind === "Edit") {
    for (const file of call.filePaths || []) {
      const reason = fileViolation(file, home);
      if (reason) return reason;
    }
  }
  return null;
}

module.exports = { evaluate, shellSegments };
