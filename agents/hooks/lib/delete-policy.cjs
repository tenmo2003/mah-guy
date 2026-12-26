/**
 * Judges recursive deletes by what they delete: only literal paths inside the
 * project, or inside a subfolder of the temp directory, may go.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { plainCommands } = require("./shell-commands.cjs");

const UNCLEAR_PATH = /^$|[$`*?[\]{}~^#]|^=/;
const CHANGES_DIRECTORY = /\b(cd|chdir|pushd|popd)\b/;
const MOVES_PATHS = /\b(ln|mv|symlink)\b/;
const AGENT_DIRS = [".agents", ".claude", ".codex", ".cursor"];
const GUARD_DIR = path.join(".agents", "hooks");
const MAX_ENTRIES = 200_000;
const UNCLEAR_TARGET =
  "Recursive delete (rm -rf) needs a literal path: call rm directly, without variables, globs, " +
  "substitutions or wrappers, and use an absolute path when the script changes directory.";
const MOVED_TARGET =
  "Recursive delete (rm -rf) cannot be checked in a script that also moves or links files: " +
  "run it as a separate command.";

function operandsOf(args) {
  const end = args.indexOf("--");
  const options = end === -1 ? args : args.slice(0, end);
  const isOperand = (word) => !/^-./.test(word);
  return [...options.filter(isOperand), ...(end === -1 ? [] : args.slice(end + 1))];
}

function isInside(file, dir) {
  const relative = path.relative(dir, file);
  const isOutside = relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  return relative !== "" && !isOutside;
}

const isSameOrInside = (file, dir) => file === dir || isInside(file, dir);

const isMissing = (error) => error.code === "ENOENT" || error.code === "ENOTDIR";

function realpath(file) {
  try {
    return fs.realpathSync(file);
  } catch (error) {
    if (isMissing(error)) return file;
    throw error;
  }
}

/**
 * The path rm removes: links on the way are followed, a link at the end
 * only when a slash comes after it. `..` is applied after following links, as
 * the kernel does.
 */
function physicalPath(file) {
  const segments = file.split("/").filter((segment) => segment !== "" && segment !== ".");
  const followsLast = /\/\.?$/.test(file);
  let current = path.parse(path.resolve("/")).root;
  segments.forEach((segment, index) => {
    if (segment === "..") {
      current = path.dirname(current);
      return;
    }
    current = path.join(current, segment);
    if (followsLast || index < segments.length - 1) current = realpath(current);
  });
  return current;
}

/** A folder that merely holds projects, such as home, is not one itself. */
function isProject(root, home) {
  if (!root || isSameOrInside(home, root)) return false;
  return [".git", GUARD_DIR].some((marker) => fs.existsSync(path.join(root, marker)));
}

function isRealDirectory(dir) {
  try {
    return fs.lstatSync(dir).isDirectory();
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

/**
 * Whether a git repository or worktree lies anywhere in dir. Installed
 * packages are skipped: they are large, and can be installed again.
 * @throws {Error} when there are too many entries to check
 */
function holdsRepository(dir, budget) {
  const pending = isRealDirectory(dir) ? [dir] : [];
  while (pending.length > 0) {
    const current = pending.pop();
    if (path.basename(current) === "node_modules") continue;
    const entries = fs.readdirSync(current, { withFileTypes: true });
    budget.entries -= entries.length;
    if (budget.entries < 0) throw new Error("too many entries to check");
    for (const entry of entries) {
      if (entry.name.toLowerCase() === ".git") return true;
      if (entry.isDirectory()) pending.push(path.join(current, entry.name));
    }
  }
  return false;
}

function targetViolation(target, { root, home, tempDir, budget }) {
  const denied = (why) => `Recursive delete (rm -rf) of ${target} is not allowed: ${why}.`;
  if (root && isSameOrInside(root, target)) return denied("it holds the whole project");
  if (isProject(root, home) && isInside(target, root)) {
    const relative = path.relative(root, target);
    if (AGENT_DIRS.includes(relative) || isSameOrInside(relative, GUARD_DIR)) {
      return denied("it holds the agent setup");
    }
    const isInGitDir = relative.toLowerCase().split(path.sep).includes(".git");
    return isInGitDir || holdsRepository(target, budget) ? denied("it holds a git repository") : null;
  }
  const isInTempSubfolder = isInside(target, tempDir) && path.dirname(target) !== tempDir;
  if (isInTempSubfolder && !isSameOrInside(home, tempDir)) return null;
  return denied("it is not inside the project or a subfolder of the temp directory");
}

/**
 * @param {string} script
 * @param {number} deleteCount  how many recursive deletes the script may run,
 *   hidden ones included
 * @param {(call: string[]) => boolean} isRecursiveDelete
 * @param {{ cwd?: string, root?: string, home: string, tempDir?: string }} context
 * @returns {string|null} reason the deletes are denied, or null to allow them
 */
function deleteViolation(script, deleteCount, isRecursiveDelete, context) {
  const { commands, isBalanced } = plainCommands(script);
  const deletes = commands.filter(({ call }) => isRecursiveDelete(call));
  // NOTE: ANSI-C quotes are only partly decoded, so their paths may be misread.
  if (!isBalanced || deletes.length !== deleteCount || script.includes("$'")) return UNCLEAR_TARGET;
  if (MOVES_PATHS.test(script)) return MOVED_TARGET;

  const places = {
    budget: { entries: MAX_ENTRIES },
    root: context.root && realpath(context.root),
    home: realpath(context.home),
    tempDir: realpath(context.tempDir ?? os.tmpdir()),
  };
  const canBeRelative = Boolean(context.cwd) && !CHANGES_DIRECTORY.test(script);
  for (const { call, isLiteral } of deletes) {
    const args = call.slice(1);
    const targets = operandsOf(args);
    if (!isLiteral || targets.length === 0 || args.some((arg) => UNCLEAR_PATH.test(arg))) return UNCLEAR_TARGET;
    for (const target of targets) {
      const isAbsolute = path.isAbsolute(target);
      if (!isAbsolute && !canBeRelative) return UNCLEAR_TARGET;
      const file = physicalPath(isAbsolute ? target : `${context.cwd}/${target}`);
      const reason = targetViolation(file, places);
      if (reason) return reason;
    }
  }
  return null;
}

module.exports = { deleteViolation };
