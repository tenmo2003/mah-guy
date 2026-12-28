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
    ".agents/skills/check-ui/scripts/lib/page/elements.js",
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

test("links subagents into each harness's agents folder", () => {
  const dest = tempDir();
  setup(dest);
  for (const name of ["comment-sicko", "code-reviewer", "code-verifier"]) {
    for (const dir of [".claude/agents", ".grok/agents", ".github/agents"]) {
      const link = path.join(dest, dir, `${name}.md`);
      assert.equal(fs.readlinkSync(link), `../../.agents/agents/${name}.md`, dir);
      assert.match(fs.readFileSync(link, "utf8"), new RegExp(`^---\\nname: ${name}\\n`), dir);
    }
  }
  setup(dest);
});

test("leaves out the agents folders of harnesses that are not targets", () => {
  const dest = tempDir();
  setup(dest, "--target", "codex");
  assert.ok(exists(dest, ".agents/agents/comment-sicko.md"));
  assert.match(fs.readFileSync(path.join(dest, ".codex/agents/comment-sicko.toml"), "utf8"), /^name = "comment-sicko"\n/);
  assert.match(fs.readFileSync(path.join(dest, ".codex/agents/code-reviewer.toml"), "utf8"), /^name = "code-reviewer"\n/);
  assert.match(fs.readFileSync(path.join(dest, ".codex/agents/code-verifier.toml"), "utf8"), /^name = "code-verifier"\n/);
  for (const name of ["code-reviewer", "code-verifier"]) {
    assert.match(fs.readFileSync(path.join(dest, `.agents/agents/${name}.md`), "utf8"), /^effort: high$/m);
    assert.match(fs.readFileSync(path.join(dest, `.codex/agents/${name}.toml`), "utf8"), /^model_reasoning_effort = "high"$/m);
  }
  for (const dir of [".claude", ".grok", ".github"]) assert.ok(!exists(dest, dir), dir);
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

function setupGlobal(home, ...args) {
  const result = spawnSync("bash", [path.join(REPO, "setup.sh"), ...args], {
    cwd: tempDir(),
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, HOME: home, CODEX_HOME: "", GROK_HOME: "", COPILOT_HOME: "" },
  });
  assert.equal(result.status, 0, result.stderr);
  return result.stdout;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

test("installs into the home directory when no destination is given", () => {
  const home = tempDir();
  setupGlobal(home);
  const agentsMd = path.join(home, ".agents/AGENTS.md");
  assert.ok(fs.existsSync(agentsMd));
  for (const link of [".claude/CLAUDE.md", ".codex/AGENTS.md", ".gemini/AGENTS.md", ".grok/AGENTS.md", ".copilot/copilot-instructions.md"]) {
    assert.equal(fs.readlinkSync(path.join(home, link)), agentsMd, link);
  }
  assert.equal(fs.readlinkSync(path.join(home, ".claude/skills")), path.join(home, ".agents/skills"));
  assert.ok(!exists(home, "AGENTS.md"));
  assert.ok(!exists(home, ".gitignore"));

  const hooksDir = path.join(home, ".agents/hooks");
  const configs = [".claude/settings.json", ".codex/hooks.json", ".gemini/config/hooks.json", ".grok/hooks/agent-setup.json", ".copilot/hooks/agent-setup.json"];
  for (const config of configs) {
    const text = fs.readFileSync(path.join(home, config), "utf8");
    assert.doesNotMatch(text, /git rev-parse|CLAUDE_PROJECT_DIR/, config);
    const scripts = [...text.matchAll(/"(?:node|bash) \\"([^"\\]+)\\"/g)].map((m) => m[1]);
    assert.ok(scripts.length > 0, config);
    for (const script of scripts) {
      assert.ok(script.startsWith(`${hooksDir}/`), `${config}: ${script}`);
      assert.ok(fs.existsSync(script), `${config}: ${script}`);
    }
  }
  assert.deepEqual(Object.keys(readJson(path.join(home, ".grok/hooks/agent-setup.json"))), ["hooks"]);
  const agent = path.join(home, ".agents/agents/comment-sicko.md");
  for (const dir of [".claude/agents", ".grok/agents", ".copilot/agents", ".gemini/config/agents"]) {
    assert.equal(fs.readlinkSync(path.join(home, dir, "comment-sicko.md")), agent, dir);
  }
  assert.ok(exists(home, ".codex/agents/comment-sicko.toml"));
});

test("links each skill into a skills folder the user already has", () => {
  const home = tempDir();
  for (const dir of [".claude/skills/mine", ".claude/skills/why", ".gemini/antigravity-cli/skills"]) {
    fs.mkdirSync(path.join(home, dir), { recursive: true });
  }
  fs.mkdirSync(path.join(home, ".agents/skills/from-elsewhere"), { recursive: true });
  const out = setupGlobal(home);

  const shared = path.join(home, ".agents/skills");
  for (const dir of [".claude/skills", ".gemini/antigravity-cli/skills"]) {
    assert.ok(!fs.lstatSync(path.join(home, dir)).isSymbolicLink(), dir);
    for (const skill of ["mcp-builder", "from-elsewhere"]) {
      assert.equal(fs.readlinkSync(path.join(home, dir, skill)), path.join(shared, skill), `${dir}/${skill}`);
    }
  }
  assert.ok(exists(home, ".claude/skills/mine"));
  assert.ok(!fs.lstatSync(path.join(home, ".claude/skills/why")).isSymbolicLink());
  assert.match(out, /Kept your own \.claude\/skills\/why/);

  setupGlobal(home);
  assert.equal(fs.readlinkSync(path.join(home, ".claude/skills/mcp-builder")), path.join(shared, "mcp-builder"));
});

test("links each skill into a project's existing .claude/skills", () => {
  const dest = tempDir();
  fs.mkdirSync(path.join(dest, ".claude/skills/mine"), { recursive: true });
  setup(dest);
  assert.equal(fs.readlinkSync(path.join(dest, ".claude/skills/mcp-builder")), "../../.agents/skills/mcp-builder");
  assert.ok(exists(dest, ".claude/skills/mcp-builder/SKILL.md"));
  assert.ok(exists(dest, ".claude/skills/mine"));
});

test("carries on when the skills path is not a folder", () => {
  const dest = tempDir();
  fs.mkdirSync(path.join(dest, ".claude"));
  fs.writeFileSync(path.join(dest, ".claude/skills"), "");
  const out = setup(dest);
  assert.match(out, /Skipped \.claude\/skills/);
  assert.ok(exists(dest, ".claude/agents/comment-sicko.md"));
  assert.ok(exists(dest, ".codex/hooks.json"));
});

test("merges into existing global settings and keeps the user's own", () => {
  const home = tempDir();
  fs.mkdirSync(path.join(home, ".claude"));
  fs.writeFileSync(path.join(home, ".claude/CLAUDE.md"), "mine\n");
  fs.writeFileSync(
    path.join(home, ".claude/settings.json"),
    JSON.stringify({ model: "opus", permissions: { deny: ["Bash(curl *)"] } }),
  );
  setupGlobal(home, "--target", "claude");
  setupGlobal(home, "--target", "claude");

  const settings = readJson(path.join(home, ".claude/settings.json"));
  assert.equal(settings.model, "opus");
  assert.equal(settings.permissions.deny[0], "Bash(curl *)");
  assert.ok(settings.permissions.deny.includes("Bash(git push -f*)"));
  assert.equal(settings.hooks.Stop.length, 1);
  assert.equal(fs.readFileSync(path.join(home, ".claude/CLAUDE.md"), "utf8"), "mine\n");
});

test("reports a global config it cannot parse and leaves it alone", () => {
  const home = tempDir();
  fs.mkdirSync(path.join(home, ".codex"));
  fs.writeFileSync(path.join(home, ".codex/hooks.json"), "{ broken");
  const out = setupGlobal(home, "--target", "codex");
  assert.match(out, /Skipped .codex\/hooks.json/);
  assert.equal(fs.readFileSync(path.join(home, ".codex/hooks.json"), "utf8"), "{ broken");
});

test("global hooks serve projects without their own hooks and defer to the rest", () => {
  const home = tempDir();
  setupGlobal(home, "--target", "claude");
  const env = { HOME: home, TMPDIR: tempDir() };
  const guard = path.join(home, ".agents/hooks/guard.cjs");
  const payload = (cwd) => ({ hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command: "rm -rf /" }, cwd });

  const plain = tempDir();
  assert.match(run(plain, "node", [guard, "claude"], payload(plain), env).stdout, /deny/);

  const own = tempDir();
  setup(own, "--target", "claude");
  assert.equal(run(own, "node", [guard, "claude"], payload(own), env).stdout, "");
  const projectGuard = path.join(own, ".agents/hooks/guard.cjs");
  assert.match(run(own, "node", [projectGuard, "claude"], payload(own), env).stdout, /deny/);
});

test("global test hook runs the tests of the project it is in", () => {
  const home = tempDir();
  setupGlobal(home, "--target", "codex");
  const project = tempDir();
  git(project, "init", "-q");
  fs.mkdirSync(path.join(project, ".agents"));
  fs.writeFileSync(path.join(project, ".agents/test-command"), "echo boom; false\n");
  fs.writeFileSync(path.join(project, "app.js"), "1\n");
  const hook = path.join(home, ".agents/hooks/run-tests.sh");
  const result = run(project, "bash", [hook, "codex"], { hook_event_name: "Stop", session_id: "g", cwd: project }, { HOME: home, TMPDIR: tempDir() });
  assert.equal(result.status, 0, result.stderr);
  assert.match(JSON.parse(result.stdout).reason, /boom/);
});

test("installed guard allows deletes inside its project only", () => {
  const dest = tempDir();
  run(dest, "git", ["init", "-q"]);
  setup(dest, "--target", "claude");
  const sub = path.join(dest, "sub");
  fs.mkdirSync(sub);
  const guard = path.join(dest, ".agents/hooks/guard.cjs");
  const output = (command) =>
    run(sub, "node", [guard, "claude"], { hook_event_name: "PreToolUse", tool_name: "Bash", tool_input: { command }, cwd: sub }).stdout;
  assert.equal(output("rm -rf ../dist"), "");
  assert.match(output("rm -rf ../.."), /deny/);
});
