/**
 * Translates hook payloads from every supported agent harness into one shape,
 * and writes hook decisions back in the dialect each harness expects.
 *
 * Harnesses: Claude Code, Codex CLI, Antigravity CLI, Grok Build (formerly
 * Cursor) and GitHub Copilot CLI. Input fields are sniffed, so a payload is
 * understood whichever harness sent it; output needs the harness name.
 *
 * CLI (used by the shell hooks):
 *   node hook-io.cjs get <harness> <event|-> <field>...   payload on stdin
 *   node hook-io.cjs continue <harness>                   reason on stdin
 */
const fs = require("fs");
const path = require("path");

const HARNESSES = ["claude", "codex", "antigravity", "grok-build", "copilot"];
const DEFAULT_HARNESS = "claude";

const EVENT_ALIASES = {
  SessionStart: "SessionStart",
  sessionStart: "SessionStart",
  UserPromptSubmit: "UserPromptSubmit",
  beforeSubmitPrompt: "UserPromptSubmit",
  userPromptSubmitted: "UserPromptSubmit",
  PreToolUse: "PreToolUse",
  preToolUse: "PreToolUse",
  beforeShellExecution: "PreToolUse",
  beforeReadFile: "PreToolUse",
  PostToolUse: "PostToolUse",
  postToolUse: "PostToolUse",
  afterFileEdit: "PostToolUse",
  Stop: "Stop",
  stop: "Stop",
  agentStop: "Stop",
  SubagentStop: "SubagentStop",
  subagentStop: "SubagentStop",
  Notification: "Notification",
  notification: "Notification",
  PermissionRequest: "Notification",
};

const TOOL_KINDS = {
  Shell: [
    "Bash",
    "Shell",
    "bash",
    "powershell",
    "exec_command",
    "shell",
    "local_shell",
    "run_command",
  ],
  Edit: [
    "Write",
    "Edit",
    "MultiEdit",
    "NotebookEdit",
    "apply_patch",
    "write_file",
    "edit_file",
    "edit",
    "create",
  ],
  Read: ["Read", "read_file", "view"],
  Question: ["AskUserQuestion", "ask_user"],
};

// Grok Build events that imply the tool without naming it in the payload.
const EVENT_TOOL_KINDS = {
  beforeShellExecution: "Shell",
  beforeReadFile: "Read",
  afterFileEdit: "Edit",
};

const PATH_KEYS =["file_path", "filePath", "path", "Path", "notebook_path"];
const COMMAND_KEYS = ["command", "CommandLine", "cmd"];
const COMMAND_CWD_KEYS = ["workdir", "Cwd", "cwd", "working_directory"];
const PATCH_FILE_LINE = /^\*\*\* (?:Add|Update|Delete) File: (.+)$|^\*\*\* Move to: (.+)$/;

function asObject(value) {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return {};
    }
  }
  return value && typeof value === "object" && !Array.isArray(value)
    ? value
    : {};
}

function firstString(...values) {
  for (const value of values) {
    if (typeof value === "string" && value !== "") return value;
    if (Array.isArray(value) && typeof value[0] === "string") return value[0];
  }
  return "";
}

function toolKind(name) {
  for (const [kind, names] of Object.entries(TOOL_KINDS)) {
    if (names.includes(name)) return kind;
  }
  return name ? "Other" : "";
}

/** File paths named by an apply_patch envelope (Codex). */
function patchPaths(patch) {
  if (typeof patch !== "string") return [];
  const paths = [];
  for (const line of patch.split(/\r?\n/)) {
    const match = PATCH_FILE_LINE.exec(line.trim());
    if (match) paths.push((match[1] || match[2]).trim());
  }
  return paths;
}

function commandOf(input) {
  const value = COMMAND_KEYS.map((key) => input[key]).find(
    (candidate) => candidate !== undefined,
  );
  if (Array.isArray(value)) return value.join(" ");
  return typeof value === "string" ? value : "";
}

function commandCwdOf(input, cwd) {
  const own = firstString(...COMMAND_CWD_KEYS.map((key) => input[key]));
  if (!own || path.isAbsolute(own)) return own || cwd;
  return cwd ? path.resolve(cwd, own) : "";
}

function pathsOf(payload, input, rawToolName, cwd) {
  const response = asObject(payload.tool_response);
  const found =
    rawToolName === "apply_patch"
      ? patchPaths(input.command ?? input.patch ?? input.input)
      : [
          ...PATH_KEYS.map((key) => input[key]),
          payload.file_path,
          response.filePath,
        ].filter((value) => typeof value === "string" && value !== "");
  const isRooted = (file) => path.isAbsolute(file) || /^~(\/|$)/.test(file);
  const resolved = found.map((file) =>
    isRooted(file) || !cwd ? file : path.resolve(cwd, file),
  );
  return [...new Set(resolved)];
}

/**
 * @param {object} payload        raw hook payload from stdin
 * @param {{ event?: string }} [hint]  event name for harnesses whose payload
 *   does not carry one (Copilot CLI)
 * @returns {{ event: string, sessionId: string, cwd: string, toolName: string,
 *   toolKind: string, command: string, commandCwd: string, filePaths: string[], stopActive: boolean,
 *   message: string, agentType: string }}
 */
function normalize(payload, hint = {}) {
  const data = asObject(payload);
  const toolCall = asObject(data.toolCall);
  const rawEvent = firstString(
    data.hook_event_name,
    data.hookEventName,
    hint.event,
  );
  const toolName = firstString(data.tool_name, data.toolName, toolCall.name);
  const input = asObject(data.tool_input ?? data.toolArgs ?? toolCall.args);
  const cwd = firstString(data.cwd, data.workspace_roots, data.workspacePaths);
  const kind = EVENT_TOOL_KINDS[rawEvent] || toolKind(toolName);
  const command =
    kind !== "Shell"
      ? ""
      : rawEvent === "beforeShellExecution"
        ? firstString(data.command)
        : commandOf(input);

  return {
    event: EVENT_ALIASES[rawEvent] || rawEvent,
    sessionId: firstString(
      data.session_id,
      data.sessionId,
      data.conversation_id,
      data.conversationId,
    ),
    cwd,
    toolName,
    toolKind: kind,
    command,
    commandCwd: kind === "Shell" ? commandCwdOf(input, firstString(data.cwd)) : "",
    filePaths:
      kind === "Shell" ? [] : pathsOf(data, input, toolName, cwd),
    stopActive: Boolean(
      data.stop_hook_active ||
        data.continuationActive ||
        Number(data.loop_count) > 0,
    ),
    message: firstString(data.message),
    agentType: firstString(data.agent_type, data.agentType),
  };
}

function parseHarness(value) {
  return HARNESSES.includes(value) ? value : DEFAULT_HARNESS;
}

/** JSON telling the harness to keep working, with reason as the next prompt. */
function continueOutput(harness, reason) {
  switch (parseHarness(harness)) {
    case "antigravity":
      return { decision: "continue", reason };
    case "grok-build":
      return { followup_message: reason };
    default:
      return { decision: "block", reason };
  }
}

/** JSON denying the pending tool call, with reason shown to the agent. */
function denyOutput(harness, reason) {
  switch (parseHarness(harness)) {
    case "antigravity":
      return { decision: "deny", reason };
    case "grok-build":
      return { permission: "deny", user_message: reason, agent_message: reason };
    case "copilot":
      return { permissionDecision: "deny", permissionDecisionReason: reason };
    default:
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: reason,
        },
      };
  }
}

function readStdin() {
  try {
    return fs.readFileSync(0, "utf8");
  } catch {
    return "";
  }
}

function readPayload(text = readStdin()) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function formatField(value) {
  if (Array.isArray(value)) return value.join("\n");
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value ?? "");
}

function main(argv) {
  const [command, harness, event, ...fields] = argv;
  if (command === "get") {
    const hint = event && event !== "-" ? { event } : {};
    const normalized = normalize(readPayload(), hint);
    const lines = fields.map((field) => formatField(normalized[field]));
    if (lines.length) process.stdout.write(`${lines.join("\n")}\n`);
    return 0;
  }
  if (command === "continue") {
    const reason = readStdin().trim();
    process.stdout.write(JSON.stringify(continueOutput(harness, reason)));
    return 0;
  }
  process.stderr.write("usage: hook-io.cjs get|continue <harness> ...\n");
  return 1;
}

if (require.main === module) process.exit(main(process.argv.slice(2)));

module.exports = {
  HARNESSES,
  DEFAULT_HARNESS,
  normalize,
  patchPaths,
  parseHarness,
  continueOutput,
  denyOutput,
  readPayload,
};
