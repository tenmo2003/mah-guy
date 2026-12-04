/**
 * Installs a harness config into a global (home directory) location.
 *
 * Global configs such as ~/.claude/settings.json usually hold the user's own
 * settings, so the template is merged in rather than copied over, and hook
 * commands are pointed at the global hooks directory.
 *
 * CLI (used by setup.sh):
 *   node install-config.cjs <source> <target> <hooks-dir> [key]
 *   key: install only that top-level key of the source (e.g. hooks)
 */
const fs = require("fs");
const path = require("path");

const PROJECT_HOOKS_DIR =
  /(?:\$\{CLAUDE_PROJECT_DIR:-\$\(git rev-parse --show-toplevel\)\}|\$\(git rev-parse --show-toplevel\))\/\.agents\/hooks\//g;

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Rewrites project-relative hook script paths to absolute ones under hooksDir. */
function globalize(config, hooksDir) {
  if (typeof config === "string") {
    return config.replace(PROJECT_HOOKS_DIR, () => `${hooksDir}/`);
  }
  if (Array.isArray(config)) return config.map((item) => globalize(item, hooksDir));
  if (isObject(config)) {
    return Object.fromEntries(
      Object.entries(config).map(([key, value]) => [key, globalize(value, hooksDir)]),
    );
  }
  return config;
}

/**
 * Deep-merges extra into base. Arrays gain the items they lack, so merging the
 * same template twice changes nothing; base keeps its own scalar values.
 */
function merge(base, extra) {
  if (Array.isArray(base) && Array.isArray(extra)) {
    const seen = new Set(base.map((item) => JSON.stringify(item)));
    return [...base, ...extra.filter((item) => !seen.has(JSON.stringify(item)))];
  }
  if (isObject(base) && isObject(extra)) {
    const result = { ...base };
    for (const [key, value] of Object.entries(extra)) {
      result[key] = key in base ? merge(base[key], value) : value;
    }
    return result;
  }
  return base === undefined ? extra : base;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function install(source, target, hooksDir, key) {
  let template = globalize(readJson(source), hooksDir);
  if (key) template = { [key]: template[key] };
  const current = fs.existsSync(target) ? readJson(target) : {};
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, `${JSON.stringify(merge(current, template), null, 2)}\n`);
}

if (require.main === module) {
  const [source, target, hooksDir, key] = process.argv.slice(2);
  try {
    install(source, target, hooksDir, key);
  } catch (error) {
    process.stderr.write(`Could not update ${target}: ${error.message}\n`);
    process.exit(1);
  }
}

module.exports = { globalize, merge, install };
