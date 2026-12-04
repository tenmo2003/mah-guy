const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO = path.resolve(__dirname, "..");

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "agent-setup-test-"));
}

function setup(dest, ...args) {
  const result = spawnSync("bash", [path.join(REPO, "setup.sh"), ...args, dest], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function exists(dest, file) {
  return fs.existsSync(path.join(dest, file));
}

function run(cwd, command, args, input, env = {}) {
  return spawnSync(command, args, {
    cwd,
    input: JSON.stringify(input),
    encoding: "utf8",
    env: { ...process.env, ...env },
  });
}

function git(cwd, ...args) {
  const result = spawnSync("git", args, { cwd, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
}

test("installs every target by default without duplicate hook files", () => {
  const dest = tempDir();
  const out = setup(dest);
  for (const file of [
    "AGENTS.md",
    "CLAUDE.md",
    ".agents/hooks/guard.cjs",
    ".agents/hooks/lib/hook-io.cjs",
    ".agents/hooks.json",
    ".agents/skills",
    ".claude/settings.json",
    ".codex/hooks.json",
  ]) {
    assert.ok(exists(dest, file), file);
  }
  assert.equal(fs.readlinkSync(path.join(dest, ".claude/skills")), "../.agents/skills");
  // Grok Build and Copilot read .claude/settings.json themselves.
  assert.ok(!exists(dest, ".cursor/hooks.json"));
  assert.ok(!exists(dest, ".github/hooks"));
  assert.match(out, /grok-build: uses the Claude Code hooks/);
  assert.equal(fs.readFileSync(path.join(dest, ".gitignore"), "utf8"), "AGENTS.local.md\n");
});

test("installs Grok Build and Copilot hooks when Claude Code is not a target", () => {
  const dest = tempDir();
  setup(dest, "--target", "grok-build,copilot");
  assert.ok(exists(dest, ".cursor/hooks.json"));
  assert.ok(exists(dest, ".github/hooks/agent-setup.json"));
  assert.ok(!exists(dest, ".claude"));
  assert.ok(!exists(dest, "CLAUDE.md"));
  assert.ok(exists(dest, "AGENTS.md"));
});

test("keeps a different existing AGENTS.md when not interactive", () => {
  const dest = tempDir();
  fs.writeFileSync(path.join(dest, "AGENTS.md"), "mine\n");
  const out = setup(dest, "--target=codex");
  assert.equal(fs.readFileSync(path.join(dest, "AGENTS.md"), "utf8"), "mine\n");
  assert.match(out, /Kept AGENTS.md/);
});

test("rejects unknown targets", () => {
  const result = spawnSync("bash", [path.join(REPO, "setup.sh"), "--target", "vim", tempDir()], {
    encoding: "utf8",
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Unknown target: vim/);
});

test("every hook command points at an installed script", () => {
  const dest = tempDir();
  setup(dest, "--target", "claude,codex,antigravity");
  setup(tempDir(), "--target", "grok-build,copilot");
  const configs = ["claude/settings.json", "codex/hooks.json", "antigravity/hooks.json", "grok-build/hooks.json", "copilot/hooks.json"];
  for (const config of configs) {
    const text = fs.readFileSync(path.join(REPO, "targets", config), "utf8");
    const scripts = [...text.matchAll(/\.agents\/hooks\/([\w./-]+)/g)].map((m) => m[1]);
    assert.ok(scripts.length > 0, config);
    for (const script of scripts) assert.ok(exists(dest, `.agents/hooks/${script}`), `${config}: ${script}`);
  }
});

test("installed guard denies in each harness dialect", () => {
  const dest = tempDir();
  setup(dest, "--target", "claude");
  const guard = path.join(dest, ".agents/hooks/guard.cjs");
  const cases = [
    ["claude", { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm -rf /" } }, "hookSpecificOutput"],
    ["codex", { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "git push -f" } }, "hookSpecificOutput"],
    ["antigravity", { hookEventName: "PreToolUse", toolCall: { name: "read_file", args: { Path: "/x/.env" } } }, "decision"],
    ["grok-build", { hook_event_name: "beforeReadFile", file_path: "/x/.env" }, "permission"],
    ["copilot", { toolName: "bash", toolArgs: '{"command":"rm -fr a"}' }, "permissionDecision"],
  ];
  for (const [harness, payload, key] of cases) {
    const result = run(dest, "node", [guard, harness, "PreToolUse"], payload);
    assert.equal(result.status, 0);
    assert.ok(key in JSON.parse(result.stdout), `${harness}: ${result.stdout}`);
  }
  const allowed = run(dest, "node", [guard, "claude"], { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "ls" } });
  assert.equal(allowed.stdout, "");
});

test("installed test hook sends the agent back once, in its dialect", () => {
  const dest = tempDir();
  setup(dest, "--target", "claude");
  git(dest, "init", "-q");
  fs.writeFileSync(path.join(dest, ".agents/test-command"), "echo boom; false\n");
  fs.writeFileSync(path.join(dest, "app.js"), "1\n");
  const hook = path.join(dest, ".agents/hooks/run-tests.sh");
  const env = { TMPDIR: tempDir() };

  const claude = run(dest, "bash", [hook, "claude"], { hook_event_name: "Stop", session_id: "a" }, env);
  assert.equal(claude.status, 0, claude.stderr);
  const output = JSON.parse(claude.stdout);
  assert.equal(output.decision, "block");
  assert.match(output.reason, /Tests failed[\s\S]*boom/);

  const agy = run(dest, "bash", [hook, "antigravity"], { hookEventName: "Stop", conversationId: "b" }, env);
  assert.equal(JSON.parse(agy.stdout).decision, "continue");

  const grok = run(dest, "bash", [hook, "grok-build"], { hook_event_name: "stop", conversation_id: "c", loop_count: 0 }, env);
  assert.match(JSON.parse(grok.stdout).followup_message, /Tests failed/);

  const again = run(dest, "bash", [hook, "claude"], { hook_event_name: "Stop", session_id: "a", stop_hook_active: true }, env);
  assert.equal(again.stdout, "");
});

test("installed test hook stays quiet when tests pass", () => {
  const dest = tempDir();
  setup(dest, "--target", "codex");
  git(dest, "init", "-q");
  fs.writeFileSync(path.join(dest, ".agents/test-command"), "true\n");
  fs.writeFileSync(path.join(dest, "app.js"), "1\n");
  const result = run(dest, "bash", [path.join(dest, ".agents/hooks/run-tests.sh"), "codex"], { hook_event_name: "Stop", session_id: "p" }, { TMPDIR: tempDir() });
  assert.equal(result.status, 0);
  assert.equal(result.stdout, "");
});

test("installed notifier fires for each harness's stop and prompt events", () => {
  const dest = tempDir();
  setup(dest, "--target", "claude");
  const notifier = path.join(dest, ".agents/hooks/task-notify.cjs");
  const log = path.join(tempDir(), "notify.log");
  const env = { CK_NOTIFY_DRY_RUN: log, CK_NOTIFY_MIN_TURN_SECONDS: "0", TMPDIR: tempDir() };

  run(dest, "node", [notifier, "copilot", "UserPromptSubmit"], { sessionId: "n1", cwd: dest }, env);
  run(dest, "node", [notifier, "copilot", "Stop"], { sessionId: "n1", cwd: dest }, env);
  run(dest, "node", [notifier, "antigravity"], { hookEventName: "Stop", conversationId: "n2", cwd: dest }, env);

  const entries = fs.readFileSync(log, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  const titles = entries.filter((entry) => entry.title).map((entry) => entry.title.split(" - ")[0]);
  assert.deepEqual(titles, ["Copilot", "Antigravity"]);
});
