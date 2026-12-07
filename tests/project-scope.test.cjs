const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const { projectRoot } = require("../agents/hooks/lib/project-scope.cjs");

function tempDir() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "project-scope-test-")));
}

function hooksIn(root) {
  const dir = path.join(root, ".agents", "hooks");
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

test("project hooks serve their own project wherever the agent works", () => {
  const project = tempDir();
  assert.equal(projectRoot(hooksIn(project), tempDir(), tempDir()), project);
});

function git(cwd, ...args) {
  const { GIT_DIR, GIT_WORK_TREE, GIT_COMMON_DIR, GIT_INDEX_FILE, ...env } = process.env;
  const identity = ["-c", "user.name=test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false"];
  execFileSync("git", [...identity, ...args], { cwd, env, stdio: "ignore" });
}

function repoWithWorktree() {
  const repo = tempDir();
  git(repo, "init", "-q");
  git(repo, "commit", "-q", "--allow-empty", "-m", "init");
  const worktree = path.join(tempDir(), "linked");
  git(repo, "worktree", "add", "-q", worktree);
  return { repo, worktree };
}

test("project hooks follow the agent into a linked worktree of their project", () => {
  const { repo, worktree } = repoWithWorktree();
  fs.mkdirSync(path.join(worktree, "src"));
  assert.equal(projectRoot(hooksIn(repo), path.join(worktree, "src"), tempDir()), worktree);
});

test("project hooks in a linked worktree follow the agent back to the main checkout", () => {
  const { repo, worktree } = repoWithWorktree();
  assert.equal(projectRoot(hooksIn(worktree), repo, tempDir()), repo);
});

test("project hooks keep their project when git is pointed at it from elsewhere", (t) => {
  const { repo } = repoWithWorktree();
  const before = process.env.GIT_DIR;
  process.env.GIT_DIR = path.join(repo, ".git");
  t.after(() => (before === undefined ? delete process.env.GIT_DIR : (process.env.GIT_DIR = before)));
  assert.equal(projectRoot(hooksIn(repo), tempDir(), tempDir()), repo);
});

test("project hooks ignore a repository that is not their project", () => {
  const { repo } = repoWithWorktree();
  const other = repoWithWorktree();
  assert.equal(projectRoot(hooksIn(repo), other.worktree, tempDir()), repo);
});

test("project hooks installed below the repository root keep their place", () => {
  const { repo, worktree } = repoWithWorktree();
  const hooks = hooksIn(path.join(repo, "packages", "app"));
  assert.equal(projectRoot(hooks, repo, tempDir()), path.join(repo, "packages", "app"));
  assert.equal(projectRoot(hooks, worktree, tempDir()), path.join(worktree, "packages", "app"));
});

test("global hooks serve the project the agent works in", () => {
  const home = tempDir();
  const project = tempDir();
  fs.mkdirSync(path.join(project, "src"));
  assert.equal(projectRoot(hooksIn(home), path.join(project, "src"), home), path.join(project, "src"));
});

test("global hooks step aside for a project with its own hooks", () => {
  const home = tempDir();
  const project = tempDir();
  hooksIn(project);
  assert.equal(projectRoot(hooksIn(home), project, home), null);
});

test("global hooks still run in the home directory itself", () => {
  const home = tempDir();
  assert.equal(projectRoot(hooksIn(home), home, home), home);
});
