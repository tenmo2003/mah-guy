/**
 * Decides which project a hook run applies to.
 *
 * Hooks installed in a project (<project>/.agents/hooks) always serve that
 * project. Hooks installed globally (~/.agents/hooks) serve the project the
 * agent works in, unless that project has its own copy: then the global run
 * steps aside so each hook fires once.
 *
 * CLI (used by the shell hooks):
 *   node project-scope.cjs <hooks-dir> [cwd]
 *   prints the project root, or exits 1 when the run should be skipped.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

function realpath(dir) {
  try {
    return fs.realpathSync(dir);
  } catch {
    return path.resolve(dir);
  }
}

function gitTopLevel(cwd) {
  const result = spawnSync("git", ["rev-parse", "--show-toplevel"], {
    cwd,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  return result.status === 0 ? result.stdout.trim() : "";
}

/**
 * @param {string} hooksDir  directory of the running hook script
 * @param {string} [cwd]     the agent's working directory
 * @param {string} [home]    home directory of a global install
 * @returns {string|null} project root, or null when the run should be skipped
 */
function projectRoot(hooksDir, cwd = process.cwd(), home = os.homedir()) {
  const installRoot = realpath(path.join(hooksDir, "..", ".."));
  if (installRoot !== realpath(home)) return installRoot;

  const workDir = realpath(cwd || process.cwd());
  const root = realpath(gitTopLevel(workDir) || workDir);
  if (root !== installRoot && fs.existsSync(path.join(root, ".agents", "hooks"))) {
    return null;
  }
  return root;
}

if (require.main === module) {
  const [hooksDir, cwd] = process.argv.slice(2);
  const root = hooksDir ? projectRoot(hooksDir, cwd || undefined) : null;
  if (root === null) process.exit(1);
  process.stdout.write(`${root}\n`);
}

module.exports = { projectRoot };
