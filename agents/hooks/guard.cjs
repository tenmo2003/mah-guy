#!/usr/bin/env node
/**
 * Pre-tool hook: denies dangerous shell commands and secret file access.
 * Usage: guard.cjs <harness> [event]. Rules live in lib/guard-policy.cjs.
 */
const { normalize, readPayload, denyOutput } = require("./lib/hook-io.cjs");
const { evaluate } = require("./lib/guard-policy.cjs");
const { projectRoot } = require("./lib/project-scope.cjs");

const [harness, event] = process.argv.slice(2);

try {
  const call = normalize(readPayload(), event ? { event } : {});
  const root = projectRoot(__dirname, call.cwd);
  const reason = root === null ? "" : evaluate(call, { root });
  // NOTE: allowing prints nothing; Grok Build treats invalid JSON from a
  // permission hook as a deny, but empty output as fail-open.
  if (reason) process.stdout.write(JSON.stringify(denyOutput(harness, reason)));
} catch {
  // a broken guard must not block every tool call
}
process.exit(0);
