const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { evaluate } = require("../agents/hooks/lib/guard-policy.cjs");

function workspace(t) {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "delete-policy-")));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const home = path.join(base, "home");
  const root = path.join(home, "repo");
  const tempDir = path.join(base, "temp");
  for (const dir of [".git", "src", "dist", "vendor/lib/.git"]) {
    fs.mkdirSync(path.join(root, dir), { recursive: true });
  }
  fs.mkdirSync(path.join(home, "other"));
  fs.mkdirSync(path.join(tempDir, "session"), { recursive: true });
  const check = (command, { cwd = root, ...options } = {}) =>
    evaluate({ toolKind: "Shell", command, commandCwd: cwd }, { home, root, tempDir, ...options });
  const allows = (commands, overrides) => {
    for (const command of commands) assert.equal(check(command, overrides), null, command);
  };
  const denies = (commands, overrides, reason = /rm -rf/) => {
    for (const command of commands) assert.match(check(command, overrides) ?? "allowed", reason, command);
  };
  return { base, home, root, tempDir, allows, denies };
}

test("allows recursive deletes inside the project", (t) => {
  const { root, allows } = workspace(t);
  allows([
    "rm -rf dist",
    "rm -r dist",
    "rm -rf ./dist/ node_modules 'my dir'",
    "rm -rf -- -odd",
    `rm -rf ${root}/dist`,
    "npm ci && rm -rf dist && npm run build",
    "if [ -d dist ]; then rm -rf dist; fi",
    "/bin/rm -rf dist 2>/dev/null",
    "rm -rf .github",
    "rm -rf dist && echo done",
    "a=(rm -rf x); rm -rf dist",
    `cd src && rm -rf ${root}/dist`,
  ]);
  allows(["rm -rf ../dist"], { cwd: path.join(root, "src") });
});

test("denies recursive deletes outside the project, with or without force", (t) => {
  const { home, denies } = workspace(t);
  denies([
    "rm -r /",
    "rm -rf /etc",
    "rm -r ../other",
    `rm -rf ${home}`,
    `rm -rf dist ${home}/other`,
    "rm -rf ../repo-2",
  ]);
});

test("denies deleting the project or a git repository in it", (t) => {
  const { root, denies } = workspace(t);
  denies(["rm -rf .", "rm -rf ./", "rm -rf ..", "rm -rf src/..", `rm -rf ${root}`], {}, /whole project/);
  denies(["rm -rf .git", "rm -rf .GIT", "rm -rf .git/hooks", "rm -rf vendor/lib", "rm -rf vendor"], {}, /git repository/);
});

test("denies targets that are not spelled out", (t) => {
  const { denies } = workspace(t);
  denies(
    [
      "rm -rf",
      'rm -rf ""',
      "rm -rf $DIR",
      'rm -rf "$DIR/dist"',
      "rm -rf dist/*",
      "rm -rf dis?",
      "rm -rf ^dist",
      "rm -rf =ls",
      "rm -rf dist -v$X",
      "popd; rm -rf dist",
      "chdir /; rm -rf dist",
      "rm -rf {dist,src}",
      "rm -rf ~/repo/dist",
      "rm -rf dist/$(echo x)",
      "rm -rf `echo dist`",
      "rm -rf !(dist)",
      "rm -rf dist(/)",
      "rm -rf $'\\x2e\\x2e'",
      "ls | xargs rm -rf",
      "ls | xargs rm -rf dist",
      "find . -name dist -exec rm -r {} +",
      "sudo rm -rf dist",
      "bash -c 'rm -rf dist'",
      "ssh host rm -rf dist",
      "docker exec c rm -rf dist",
      "rm -rf dist; bash -c 'rm -rf src'",
      "cd src && rm -rf dist",
      "(pushd /; rm -rf dist)",
      'rm -rf dist; echo "',
    ],
    {},
    /literal path/,
  );
});

test("denies relative targets when the working directory is unknown", (t) => {
  const { root, allows, denies } = workspace(t);
  denies(["rm -rf dist"], { cwd: "" }, /literal path/);
  allows([`rm -rf ${root}/dist`], { cwd: "" });
});

test("follows links on the way to the target but not the target itself", (t) => {
  const { home, root, allows, denies } = workspace(t);
  fs.symlinkSync(home, path.join(root, "link"));
  allows(["rm -rf link"]);
  denies(["rm -rf link/", "rm -rf link/.", "rm -rf link/other", "rm -rf link/../temp"]);
});

test("accepts a project root that is reached through a link", (t) => {
  const { base, root, allows, denies } = workspace(t);
  const alias = path.join(base, "alias");
  fs.symlinkSync(root, alias);
  allows(["rm -rf dist", `rm -rf ${root}/dist`], { root: alias, cwd: alias });
  denies([`rm -rf ${root}`], { root: alias, cwd: alias }, /whole project/);
});

test("allows deletes inside a subfolder of the temp directory only", (t) => {
  const { tempDir, root, allows, denies } = workspace(t);
  allows([`rm -rf ${tempDir}/session/a`]);
  allows([`rm -rf ${tempDir}/session/a`], { root: undefined });
  denies([`rm -rf ${tempDir}`, `rm -rf ${tempDir}/session`, `rm -rf ${tempDir}/session/..`]);
  denies([`rm -rf ${root}/dist`], { root: undefined });
});

test("ignores a temp directory that holds home", (t) => {
  const { base, home, denies } = workspace(t);
  denies([`rm -rf ${home}/other`], { tempDir: base });
});

test("keeps a project in the temp directory whole", (t) => {
  const { tempDir, allows, denies } = workspace(t);
  const root = path.join(tempDir, "session", "group", "repo");
  fs.mkdirSync(path.join(root, ".git"), { recursive: true });
  denies(["rm -rf .", "rm -rf ..", "rm -rf .git"], { root, cwd: root });
  allows(["rm -rf dist"], { root, cwd: root });
});

test("does not take home, its parents or a plain folder for a project", (t) => {
  const { base, home, denies } = workspace(t);
  fs.mkdirSync(path.join(home, ".agents/hooks"), { recursive: true });
  fs.mkdirSync(path.join(base, ".git"));
  for (const root of [home, base, path.join(home, "other")]) {
    denies(["rm -rf docs"], { root, cwd: root });
  }
});

test("denies a delete when its target cannot be checked", (t) => {
  const { denies } = workspace(t);
  t.mock.method(fs, "realpathSync", () => {
    throw Object.assign(new Error("no access"), { code: "EACCES" });
  });
  denies(["rm -rf dist", "r\\m -rf dist", 'r""m -rf dist'], {}, /could not be checked/);
});

test("denies deletes in a script that moves or links files", (t) => {
  const { denies } = workspace(t);
  denies(["ln -s .. up; rm -rf up/other", "mv .git old && rm -rf old"], {}, /separate command/);
});

test("denies deleting the agent setup but not what is generated in it", (t) => {
  const { root, allows, denies } = workspace(t);
  fs.mkdirSync(path.join(root, ".agents/hooks/lib"), { recursive: true });
  denies(["rm -rf .agents", "rm -rf .agents/hooks", "rm -rf .agents/hooks/lib", "rm -rf .claude/"], {}, /agent setup/);
  allows(["rm -rf .agents/skills/old", "rm -rf .claude/cache"]);
});

test("finds worktrees deep in a target but skips packages and links", (t) => {
  const { root, allows, denies } = workspace(t);
  fs.mkdirSync(path.join(root, ".claude/worktrees/a"), { recursive: true });
  fs.writeFileSync(path.join(root, ".claude/worktrees/a/.git"), "gitdir: x");
  fs.mkdirSync(path.join(root, "node_modules/pkg/.git"), { recursive: true });
  fs.symlinkSync(path.join(root, "vendor"), path.join(root, "dist/link"));
  fs.symlinkSync(path.join(root, "vendor"), path.join(root, "linked"));
  denies(["rm -rf .claude/worktrees"], {}, /git repository/);
  allows(["rm -rf node_modules", "rm -rf dist", "rm -rf linked"]);
});

test("denies a target with too many entries to check", (t) => {
  const { denies } = workspace(t);
  t.mock.method(fs, "readdirSync", () => ({ length: 1_000_000 }));
  denies(["rm -rf dist"], {}, /could not be checked/);
});

test("accepts paths below a regular file or a missing folder", (t) => {
  const { root, allows } = workspace(t);
  fs.writeFileSync(path.join(root, "file"), "");
  allows(["rm -rf file/x/y", "rm -rf missing/x/y", "rm -rf file"]);
});

test("takes a folder with its own guard for a project", (t) => {
  const { home, allows } = workspace(t);
  const root = path.join(home, "other");
  fs.mkdirSync(path.join(root, ".agents/hooks"), { recursive: true });
  allows(["rm -rf dist"], { root, cwd: root });
});

test("compares home and the temp directory by their real paths", (t) => {
  const { base, home, tempDir, allows, denies } = workspace(t);
  fs.mkdirSync(path.join(home, ".git"));
  fs.symlinkSync(home, path.join(base, "home-link"));
  fs.symlinkSync(tempDir, path.join(base, "temp-link"));
  denies(["rm -rf docs"], { root: home, cwd: home, home: path.join(base, "home-link") });
  allows([`rm -rf ${base}/temp-link/session/a`], { tempDir: path.join(base, "temp-link") });
  denies([`rm -rf ${home}/a/b`], { root: undefined, tempDir: home });
});
