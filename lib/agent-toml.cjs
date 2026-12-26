/**
 * Converts a markdown subagent (YAML frontmatter + instructions body) into a
 * Codex custom agent TOML file.
 *
 * CLI (used by setup.sh):
 *   node agent-toml.cjs <agent.md>   prints the TOML to stdout
 */
const fs = require("fs");

/** Splits a markdown agent into its frontmatter fields and body. */
function parseAgent(markdown) {
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(markdown);
  if (!match) throw new Error("agent file has no frontmatter");
  const fields = {};
  for (const line of match[1].split(/\r?\n/)) {
    const field = /^([\w-]+):\s*(.*)$/.exec(line);
    if (field) fields[field[1]] = field[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  if (!fields.name || !fields.description) throw new Error("agent needs a name and a description");
  return {
    name: fields.name,
    description: fields.description,
    ...(fields.effort && { effort: fields.effort }),
    body: match[2].trim(),
  };
}

function multiline(text) {
  if (!text.includes("'''")) return `'''\n${text}\n'''`;
  const escaped = text.replace(/\\/g, "\\\\").replace(/"""/g, '""\\"');
  return `"""\n${escaped}\n"""`;
}

/** Renders the Codex TOML for a markdown agent. */
function toToml(markdown) {
  const { name, description, effort, body } = parseAgent(markdown);
  return [
    `name = ${JSON.stringify(name)}`,
    `description = ${JSON.stringify(description)}`,
    ...(effort ? [`model_reasoning_effort = ${JSON.stringify(effort)}`] : []),
    `developer_instructions = ${multiline(body)}`,
    "",
  ].join("\n");
}

module.exports = { parseAgent, toToml };

if (require.main === module) {
  try {
    process.stdout.write(toToml(fs.readFileSync(process.argv[2], "utf8")));
  } catch (error) {
    console.error(`${process.argv[2]}: ${error.message}`);
    process.exit(1);
  }
}
