const test = require("node:test");
const assert = require("node:assert/strict");
const { globalize, merge } = require("../lib/install-config.cjs");

test("points project hook paths at the global hooks directory", () => {
  const config = {
    hooks: [
      { command: 'node "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}/.agents/hooks/guard.cjs" claude' },
      { bash: 'bash "$(git rev-parse --show-toplevel)/.agents/hooks/run-tests.sh" copilot Stop', timeoutSec: 300 },
    ],
  };
  assert.deepEqual(globalize(config, "/home/u/.agents/hooks"), {
    hooks: [
      { command: 'node "/home/u/.agents/hooks/guard.cjs" claude' },
      { bash: 'bash "/home/u/.agents/hooks/run-tests.sh" copilot Stop', timeoutSec: 300 },
    ],
  });
});

test("merge adds missing entries, keeps existing values and is idempotent", () => {
  const base = { model: "opus", list: ["a"], nested: { keep: 1 } };
  const extra = { model: "haiku", list: ["a", "b"], nested: { add: 2 }, fresh: [{ x: 1 }] };
  const once = merge(base, extra);
  assert.deepEqual(once, { model: "opus", list: ["a", "b"], nested: { keep: 1, add: 2 }, fresh: [{ x: 1 }] });
  assert.deepEqual(merge(once, extra), once);
});
