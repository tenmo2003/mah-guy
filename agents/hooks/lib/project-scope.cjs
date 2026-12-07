/**
 * Decides which project a hook run applies to.
 *
 * Hooks installed in a project (<project>/.agents/hooks) serve that project,
 * or the other git worktree of it the agent works in. Hooks installed globally
 * (~/.agents/hooks) serve the project the agent works in, unless that project
 * has its own copy: then the global run steps aside so each hook fires once.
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

function gitWorkTree(cwd) {
  // NOTE: an inherited GIT_DIR makes git report cwd itself as the top level.
  const { GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR, ...env } = process.env;
  const result = spawnSync("git", ["rev-parse", "--show-toplevel", "--git-common-dir"], {
    cwd,
    env,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "ignore"],
  });
  if (result.status !== 0) return null;
  const [topLevel, commonDir] = result.stdout.trim().split("\n");
  return { topLevel: realpath(topLevel), commonDir: realpath(path.resolve(cwd, commonDir)) };
}

function otherWorktreeRoot(installRoot, work) {
  if (!work || work.topLevel === installRoot) return null;
  const install = gitWorkTree(installRoot);
  if (!install || install.topLevel === work.topLevel || install.commonDir !== work.commonDir) {
    return null;
  }
  return path.join(work.topLevel, path.relative(install.topLevel, installRoot));
}

/**
 * @param {string} hooksDir  directory of the running hook script
 * @param {string} [cwd]     the agent's working directory
 * @param {string} [home]    home directory of a global install
 * @returns {string|null} project root, or null when the run should be skipped
 */
function projectRoot(hooksDir, cwd = process.cwd(), home = os.homedir()) {
  const installRoot = realpath(path.join(hooksDir, "..", ".."));
  const workDir = realpath(cwd || process.cwd());
  const work = gitWorkTree(workDir);
  if (installRoot !== realpath(home)) return otherWorktreeRoot(installRoot, work) || installRoot;

  const root = work ? work.topLevel : workDir;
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
