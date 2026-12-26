const test = require("node:test");
const assert = require("node:assert/strict");
const { parseAgent, toToml } = require("../lib/agent-toml.cjs");

const AGENT = `---
name: helper
description: "Says \\"hi\\""
---

# Helper

Use \`code\` and C:\\path.
`;

test("parses frontmatter fields and trims the body", () => {
  assert.deepEqual(parseAgent(AGENT), {
    name: "helper",
    description: 'Says \\"hi\\"',
    body: "# Helper\n\nUse `code` and C:\\path.",
  });
});

test("renders the body as a literal multi-line string", () => {
  assert.equal(
    toToml(AGENT),
    'name = "helper"\ndescription = "Says \\\\\\"hi\\\\\\""\ndeveloper_instructions = \'\'\'\n# Helper\n\nUse `code` and C:\\path.\n\'\'\'\n',
  );
});

test("maps any effort to the Codex reasoning effort", () => {
  for (const effort of ["low", "high", 'a"b']) {
    assert.equal(
      toToml(`---\nname: a\ndescription: b\neffort: ${effort}\n---\nbody`),
      `name = "a"\ndescription = "b"\nmodel_reasoning_effort = ${JSON.stringify(effort)}\ndeveloper_instructions = '''\nbody\n'''\n`,
    );
  }
});

test("escapes a body that contains triple single quotes", () => {
  const toml = toToml("---\nname: a\ndescription: b\n---\nsay ''' and \\ and \"\"\"\n");
  assert.match(toml, /developer_instructions = """\nsay ''' and \\\\ and ""\\"\n"""\n$/);
});

test("rejects an agent without frontmatter or required fields", () => {
  assert.throws(() => toToml("# no frontmatter"), /no frontmatter/);
  assert.throws(() => toToml("---\nname: a\n---\nbody"), /name and a description/);
});
