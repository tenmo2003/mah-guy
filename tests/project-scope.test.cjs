const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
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
