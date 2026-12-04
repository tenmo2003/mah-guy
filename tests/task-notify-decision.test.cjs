const test = require("node:test");
const assert = require("node:assert/strict");
const {
  DEDUPE_WINDOW_MS,
  decideNotification,
  getMinTurnSeconds,
} = require("../agents/hooks/lib/task-notify-decision.cjs");

const NOW = 1_000_000;

test("records the turn start on prompt submit and clears", () => {
  const decision = decideNotification({ event: "UserPromptSubmit" }, {}, { now: NOW });
  assert.equal(decision.message, null);
  assert.equal(decision.clear, true);
  assert.equal(decision.state.turnStart, NOW);
});

test("notifies on stop only after a long enough turn", () => {
  const state = { turnStart: NOW - 10_000 };
  const short = decideNotification({ event: "Stop" }, state, { now: NOW, minTurnSeconds: 30 });
  assert.equal(short.message, null);
  const long = decideNotification({ event: "Stop" }, state, { now: NOW, minTurnSeconds: 5 });
  assert.match(long.message, /finished/);
});

test("stays silent on a stop that a hook already continued", () => {
  const decision = decideNotification(
    { event: "Stop", stopActive: true },
    { turnStart: 0 },
    { now: NOW, minTurnSeconds: 0 },
  );
  assert.equal(decision.message, null);
});

test("notifies every stop when the harness has no prompt event", () => {
  const decision = decideNotification({ event: "Stop" }, {}, { now: NOW, hasPromptEvent: false });
  assert.match(decision.message, /finished/);
});

test("needs a turn start when the harness has a prompt event", () => {
  const decision = decideNotification({ event: "Stop" }, {}, { now: NOW });
  assert.equal(decision.message, null);
});

test("notifies on questions, not other tools", () => {
  assert.match(
    decideNotification({ event: "PreToolUse", toolKind: "Question" }, {}, { now: NOW }).message,
    /question/,
  );
  assert.equal(
    decideNotification({ event: "PreToolUse", toolKind: "Shell" }, {}, { now: NOW }).message,
    null,
  );
});

test("uses the notification message when present", () => {
  const decision = decideNotification({ event: "Notification", message: "Approve?" }, {}, { now: NOW });
  assert.equal(decision.message, "Approve?");
});

test("dedupes notifications inside the window", () => {
  const state = { lastNotifiedAt: NOW - DEDUPE_WINDOW_MS + 1 };
  assert.equal(decideNotification({ event: "Notification" }, state, { now: NOW }).message, null);
});

test("treats agent-type payloads without an event as subagent stops", () => {
  const decision = decideNotification({ agentType: "task-verifier" }, {}, { now: NOW });
  assert.match(decision.message, /Verification finished/);
});

test("reads the minimum turn length from the environment", () => {
  assert.equal(getMinTurnSeconds({}), 30);
  assert.equal(getMinTurnSeconds({ CK_NOTIFY_MIN_TURN_SECONDS: "0" }), 0);
  assert.equal(getMinTurnSeconds({ CK_NOTIFY_MIN_TURN_SECONDS: "x" }), 30);
});
