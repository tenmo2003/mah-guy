#!/usr/bin/env node
const fs = require("fs");
const os = require("os");
const path = require("path");
const { parseArgs } = require("util");
const { BrowserError, attach, launch } = require("./lib/browser.cjs");
const { CHECKS, formatReport, groupBy, mergeFindings } = require("./lib/report.cjs");
const { serveFolder } = require("./lib/static-server.cjs");
const { parseSteps } = require("./lib/steps.cjs");
const { checkView } = require("./lib/view.cjs");

const USAGE = `Usage: node check-ui.cjs <address | file.html | folder> [options]

  --state STEPS    also check the page after these steps. Repeat it for every
                   dialog, tab, empty result, message and error the page has:
                   --state "click New job"
                   --state "click New job; fill Name = Nightly; press Enter"
                   Steps: click X, hover X, fill X = value, press Key, scroll X,
                   wait X. X is the visible name of a control, or a CSS selector.
                   A value cannot contain ";", which ends the step.
                   "requests fail" and "requests hang" make the page's data
                   requests fail or never finish. As the first step they apply
                   from the start:
                   --state "requests fail"
                   --state "click New job; requests hang; click Create"
                   The steps really happen, once for each width. On a page with
                   a real server, name only steps that change nothing.
  --widths LIST    screen widths to check (default 390,768,1024,1440)
  --dark           check with a dark colour scheme too
  --no-popups      do not open menus, lists and dialogs by itself
  --out FOLDER     where the screenshots go (default: a new temporary folder)
  --cdp ADDRESS    use a browser that is already open, with its sign-ins,
                   such as http://127.0.0.1:9222
  --json           print the findings as JSON

Exits with 0 when there is nothing to fix, 1 when there is, 2 when it could not run.`;
const VIEWS_AT_ONCE = 4;
const MAX_POPUPS = 16;

function readOptions(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: {
      state: { type: "string", multiple: true, default: [] },
      widths: { type: "string", default: "390,768,1024,1440" },
      dark: { type: "boolean", default: false },
      "no-popups": { type: "boolean", default: false },
      out: { type: "string" },
      cdp: { type: "string" },
      json: { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) return { help: true };
  if (positionals.length !== 1) throw new BrowserError(`Give one page to check.\n\n${USAGE}`);
  const widths = [...new Set(values.widths.split(",").map(Number))];
  if (widths.some((width) => !Number.isInteger(width) || width < 200 || width > 6000)) {
    throw new BrowserError(`--widths takes whole numbers from 200 to 6000, not "${values.widths}".`);
  }
  const states = values.state.map((text) => ({
    label: `after "${text.replace(/\s+/g, " ").trim()}"`,
    steps: parseSteps(text),
  }));
  return { ...values, target: positionals[0], widths, states: [{ label: "page", steps: [] }, ...states] };
}

async function openTarget(target) {
  if (/^https?:\/\//.test(target)) return { url: target, close: async () => {} };
  const file = path.resolve(target);
  const stats = fs.statSync(file, { throwIfNoEntry: false });
  if (!stats) throw new BrowserError(`${file} does not exist.`);
  const page = stats.isDirectory() ? path.join(file, "index.html") : file;
  if (!fs.existsSync(page)) throw new BrowserError(`${file} has no index.html.`);
  if (!/\.html?$/i.test(page)) throw new BrowserError(`${file} is not an HTML file.`);
  const server = await serveFolder(path.dirname(page), path.basename(page));
  const route = stats.isDirectory() ? "" : encodeURIComponent(path.basename(page));
  return { url: `${server.origin}/${route}`, close: server.close };
}

async function inParallel(items, limit, work) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await work(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}

const fileName = (label) =>
  label
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);

function viewsOf({ states, widths, dark }, url, out) {
  const [widest, narrowest] = [Math.max(...widths), Math.min(...widths)];
  return states.flatMap((state, index) =>
    (dark ? [false, true] : [false]).flatMap((isDark) =>
      widths.map((width) => {
        const name = `${index + 1}-${fileName(state.label.replace(/^after /, ""))}-${width}${isDark ? "-dark" : ""}`;
        const place = { width, isWidest: width === widest, isNarrowest: width === narrowest };
        return { url, state, isDark, ...place, fileBase: path.join(out, name) };
      }),
    ),
  );
}

function popupViews(views, results, out) {
  const isExplored = ({ isDark, isWidest, isNarrowest }) => !isDark && (isWidest || isNarrowest);
  let count = 0;
  return views.flatMap((view, index) =>
    isExplored(view)
      ? results[index].popups.map((name, popup) => {
          const label = `${view.state.label === "page" ? "" : `${view.state.label}, `}with "${name || "a button without a name"}" open`;
          const state = { label, steps: [...view.state.steps, { verb: "open", index: popup }] };
          return { ...view, state, fileBase: path.join(out, `popup-${++count}-${fileName(name)}-${view.width}`) };
        })
      : [],
  );
}

function failedStates(results, widths) {
  const failures = results.map((result) => result.failure).filter(Boolean);
  return [...groupBy(failures, ({ state }) => state)].map(([state, failed]) => {
    const places = [...new Set(failed.map(({ width }) => width))];
    const text = `${state} was not checked at ${places.map((width) => `${width}px`).join(", ")}: ${failed[0].reason}`;
    return { text, isEverywhere: places.length === widths.length };
  });
}

function notesOn({ browser, results, openedResults, skipped, failed }) {
  const notes = failed.filter(({ isEverywhere }) => !isEverywhere).map(({ text }) => text);
  if (!browser.sandboxed)
    notes.push("this system blocks Chrome's sandbox, so it ran without. Check only pages you trust.");
  if (results.some((result) => result.isCutShort))
    notes.push('the page is longer than its screenshots show. Check the rest with a "scroll X" step.');
  notes.push(...new Set([...results, ...openedResults].flatMap((result) => result.limitsReached)));
  if (results.some((result) => result.hadNoRequests))
    notes.push("the page sends no data requests, so there was nothing to fail or delay.");
  if (skipped.length > 0)
    notes.push(`not opened, to save time: ${[...new Set(skipped.map((view) => view.state.label))].join("; ")}`);
  return notes;
}

async function main(argv) {
  const options = readOptions(argv);
  if (options.help) {
    console.log(USAGE);
    return 0;
  }
  const out = options.out ? path.resolve(options.out) : fs.mkdtempSync(path.join(os.tmpdir(), "check-ui-shots-"));
  if (fs.statSync(out, { throwIfNoEntry: false })?.isFile())
    throw new BrowserError(`--out ${out} is a file, not a folder.`);
  fs.mkdirSync(out, { recursive: true });
  const target = await openTarget(options.target);
  let browser;
  try {
    browser = options.cdp ? await attach(options.cdp) : await launch();
    const check = (view) => checkView(browser, view);
    const views = viewsOf(options, target.url, out);
    const results = await inParallel(views, VIEWS_AT_ONCE, check);
    const found = options["no-popups"] ? [] : popupViews(views, results, out);
    const [opened, skipped] = [found.slice(0, MAX_POPUPS), found.slice(MAX_POPUPS)];
    const openedResults = await inParallel(opened, VIEWS_AT_ONCE, check);

    const failed = failedStates(results, options.widths);
    const findings = [...results, ...openedResults].flatMap((result) => result.findings);
    const report = {
      findings,
      look: results.find((result) => result.look)?.look,
      shots: results.flatMap((result) => result.shots),
      popups: opened.map((view, index) => ({
        name: `${view.state.label}, ${view.width}px`,
        shots: openedResults[index].shots,
      })),
      notes: notesOn({ browser, results, openedResults, skipped, failed }),
    };
    console.log(
      options.json ? JSON.stringify({ ...report, findings: mergeFindings(findings) }, null, 2) : formatReport(report),
    );
    const impossible = failed.filter(({ isEverywhere }) => isEverywhere);
    if (impossible.length > 0) throw new BrowserError(impossible.map(({ text }) => text).join("\n"));
    return findings.some((finding) => CHECKS[finding.check][0] === "fix") ? 1 : 0;
  } finally {
    await browser?.close();
    await target.close();
  }
}

main(process.argv.slice(2)).then(
  (code) => (process.exitCode = code),
  (error) => {
    console.error(error instanceof BrowserError || error.code?.startsWith("ERR_PARSE_ARGS") ? error.message : error);
    process.exitCode = 2;
  },
);
