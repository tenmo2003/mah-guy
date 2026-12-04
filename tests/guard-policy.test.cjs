const test = require("node:test");
const assert = require("node:assert/strict");
const { evaluate, shellSegments } = require("../agents/hooks/lib/guard-policy.cjs");

const HOME = "/home/u";
const shell = (command) => evaluate({ toolKind: "Shell", command }, { home: HOME });
const files = (toolKind, ...filePaths) =>
  evaluate({ toolKind, filePaths }, { home: HOME });

test("denies recursive force deletes", () => {
  assert.match(shell("rm -rf build"), /rm -rf/);
  assert.match(shell("rm -fr build"), /rm -rf/);
  assert.match(shell("rm -v -rf build"), /rm -rf/);
  assert.match(shell("npm ci && rm -rf dist"), /rm -rf/);
});

test("allows ordinary deletes", () => {
  assert.equal(shell("rm file.txt"), null);
  assert.equal(shell("rm -r build"), null);
  assert.equal(shell("echo rm -rf"), null);
});

test("denies force pushes in any position", () => {
  assert.match(shell("git push --force"), /Force push/);
  assert.match(shell("git push origin main -f"), /Force push/);
  assert.match(shell("git push --force-with-lease"), /Force push/);
  assert.match(shell("git fetch; git push -f origin"), /Force push/);
});

test("allows ordinary pushes", () => {
  assert.equal(shell("git push origin feat/x"), null);
  assert.equal(shell("git push -u origin fix-foo"), null);
});

test("denies reading or editing env files", () => {
  assert.match(files("Read", "/repo/.env"), /\.env/);
  assert.match(files("Edit", "/repo/sub/.env.production"), /\.env\.production/);
  assert.equal(files("Read", "/repo/env.js"), null);
  assert.equal(files("Read", "/repo/.envrc"), null);
});

test("denies private home directories, with or without tilde", () => {
  assert.match(files("Read", "/home/u/.ssh/id_rsa"), /~\/\.ssh/);
  assert.match(files("Read", "~/.aws/credentials"), /~\/\.aws/);
  assert.equal(files("Read", "/home/u/.sshconfig"), null);
  assert.equal(files("Read", "/home/u/.ssh"), null);
});

test("checks every path of a multi-file edit", () => {
  assert.match(files("Edit", "/repo/a.js", "/repo/.env"), /\.env/);
});

test("ignores tools it has no rules for", () => {
  assert.equal(evaluate({ toolKind: "Other", command: "rm -rf /" }), null);
  assert.equal(evaluate({ toolKind: "Question" }), null);
});

test("splits shell lines on control operators", () => {
  assert.deepEqual(shellSegments("a && b || c; d | e"), ["a", "b", "c", "d", "e"]);
});
