const test = require("node:test");
const assert = require("node:assert/strict");
const {
  normalize,
  patchPaths,
  parseHarness,
  continueOutput,
  denyOutput,
} = require("../agents/hooks/lib/hook-io.cjs");

test("normalizes a Claude Code edit payload", () => {
  const call = normalize({
    hook_event_name: "PostToolUse",
    session_id: "s1",
    cwd: "/repo",
    tool_name: "Edit",
    tool_input: { file_path: "/repo/a.js" },
    tool_response: { filePath: "/repo/a.js" },
  });
  assert.equal(call.event, "PostToolUse");
  assert.equal(call.sessionId, "s1");
  assert.equal(call.toolKind, "Edit");
  assert.deepEqual(call.filePaths, ["/repo/a.js"]);
});

test("normalizes a Claude Code question and stop", () => {
  assert.equal(
    normalize({ hook_event_name: "PreToolUse", tool_name: "AskUserQuestion" })
      .toolKind,
    "Question",
  );
  const stop = normalize({ hook_event_name: "Stop", stop_hook_active: true });
  assert.equal(stop.event, "Stop");
  assert.equal(stop.stopActive, true);
});

test("reads every file of a Codex apply_patch, resolved against cwd", () => {
  const patch = [
    "*** Begin Patch",
    "*** Update File: src/a.js",
    "@@",
    "-x",
    "+y",
    "*** Add File: /abs/b.py",
    "+print()",
    "*** Update File: src/old.js",
    "*** Move to: src/new.js",
    "*** End Patch",
  ].join("\n");
  const call = normalize({
    hook_event_name: "PostToolUse",
    cwd: "/repo",
    tool_name: "apply_patch",
    tool_input: { command: patch },
  });
  assert.equal(call.toolKind, "Edit");
  assert.deepEqual(call.filePaths, [
    "/repo/src/a.js",
    "/abs/b.py",
    "/repo/src/old.js",
    "/repo/src/new.js",
  ]);
});

test("treats a Codex shell call as a command, not a file", () => {
  const call = normalize({
    hook_event_name: "PreToolUse",
    tool_name: "Bash",
    tool_input: { command: "git push -f" },
  });
  assert.equal(call.toolKind, "Shell");
  assert.equal(call.command, "git push -f");
  assert.deepEqual(call.filePaths, []);
});

test("normalizes Antigravity camelCase payloads", () => {
  const edit = normalize({
    hookEventName: "PostToolUse",
    conversationId: "c1",
    workspacePaths: ["/ws"],
    cwd: "",
    toolCall: { id: "1", name: "edit_file", args: { Path: "/ws/a.go" } },
  });
  assert.equal(edit.sessionId, "c1");
  assert.equal(edit.cwd, "/ws");
  assert.deepEqual(edit.filePaths, ["/ws/a.go"]);

  const shell = normalize({
    hookEventName: "PreToolUse",
    toolCall: { name: "run_command", args: { CommandLine: "rm -rf /" } },
  });
  assert.equal(shell.command, "rm -rf /");

  const stop = normalize({ hookEventName: "Stop", continuationActive: true });
  assert.equal(stop.stopActive, true);
});

test("normalizes Grok Build events that imply their tool", () => {
  const edit = normalize({
    hook_event_name: "afterFileEdit",
    conversation_id: "g1",
    workspace_roots: ["/w"],
    file_path: "/w/x.ts",
  });
  assert.equal(edit.event, "PostToolUse");
  assert.equal(edit.sessionId, "g1");
  assert.equal(edit.toolKind, "Edit");
  assert.deepEqual(edit.filePaths, ["/w/x.ts"]);

  const shell = normalize({
    hook_event_name: "beforeShellExecution",
    command: "rm -fr x",
  });
  assert.equal(shell.toolKind, "Shell");
  assert.equal(shell.command, "rm -fr x");

  assert.equal(normalize({ hook_event_name: "stop", loop_count: 1 }).stopActive, true);
  assert.equal(normalize({ hook_event_name: "stop", loop_count: 0 }).stopActive, false);
});

test("normalizes Copilot payloads using the event hint and string toolArgs", () => {
  const call = normalize(
    {
      sessionId: "p1",
      cwd: "/r",
      toolName: "edit",
      toolArgs: JSON.stringify({ path: "lib/x.rb" }),
    },
    { event: "PostToolUse" },
  );
  assert.equal(call.event, "PostToolUse");
  assert.equal(call.sessionId, "p1");
  assert.deepEqual(call.filePaths, ["/r/lib/x.rb"]);
  assert.equal(normalize({}, { event: "agentStop" }).event, "Stop");
});

test("does not join home-relative paths to cwd", () => {
  const pathsRead = (file_path) =>
    normalize({ tool_name: "Read", tool_input: { file_path }, cwd: "/r" }).filePaths;
  assert.deepEqual(pathsRead("~/.aws/credentials"), ["~/.aws/credentials"]);
  assert.deepEqual(pathsRead("~backup/a"), ["/r/~backup/a"]);
});

test("survives garbage input", () => {
  const call = normalize("not json");
  assert.equal(call.event, "");
  assert.deepEqual(call.filePaths, []);
  assert.deepEqual(patchPaths(undefined), []);
});

test("falls back to claude for unknown harness names", () => {
  assert.equal(parseHarness("codex"), "codex");
  assert.equal(parseHarness("nope"), "claude");
  assert.equal(parseHarness(undefined), "claude");
});

test("writes continue decisions in each harness dialect", () => {
  assert.deepEqual(continueOutput("claude", "r"), { decision: "block", reason: "r" });
  assert.deepEqual(continueOutput("codex", "r"), { decision: "block", reason: "r" });
  assert.deepEqual(continueOutput("copilot", "r"), { decision: "block", reason: "r" });
  assert.deepEqual(continueOutput("antigravity", "r"), { decision: "continue", reason: "r" });
  assert.deepEqual(continueOutput("grok-build", "r"), { followup_message: "r" });
});

test("writes deny decisions in each harness dialect", () => {
  const claudeShape = {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: "r",
    },
  };
  assert.deepEqual(denyOutput("claude", "r"), claudeShape);
  assert.deepEqual(denyOutput("codex", "r"), claudeShape);
  assert.deepEqual(denyOutput("antigravity", "r"), { decision: "deny", reason: "r" });
  assert.deepEqual(denyOutput("grok-build", "r"), {
    permission: "deny",
    user_message: "r",
    agent_message: "r",
  });
  assert.deepEqual(denyOutput("copilot", "r"), {
    permissionDecision: "deny",
    permissionDecisionReason: "r",
  });
});

test("resolves the directory a shell command runs in", () => {
  const cwdOf = (tool_input, cwd = "/repo") => normalize({ tool_name: "Bash", tool_input, cwd }).commandCwd;
  assert.equal(cwdOf({ command: "ls" }), "/repo");
  assert.equal(cwdOf({ command: "ls", workdir: "sub" }), "/repo/sub");
  assert.equal(cwdOf({ CommandLine: "ls", Cwd: "/other" }), "/other");
  assert.equal(cwdOf({ command: "ls", workdir: "sub" }, ""), "");
  assert.equal(cwdOf({ command: "ls", working_directory: "/w" }), "/w");
  assert.equal(cwdOf({ command: "ls", cwd: "/w" }), "/w");
  assert.equal(normalize({ tool_name: "Bash", tool_input: {}, workspace_roots: ["/repo"] }).commandCwd, "");
});
