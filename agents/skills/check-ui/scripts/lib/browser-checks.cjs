const { clickAt, press } = require("./steps.cjs");

const NAMED_ROLES = new Set(
  "button link textbox searchbox combobox checkbox radio switch slider spinbutton tab menuitem".split(" "),
);
const MAX_FOCUS_STOPS = 300;

function collectErrors(page) {
  const errors = new Set();
  page.on("Runtime.exceptionThrown", ({ exceptionDetails }) => {
    errors.add((exceptionDetails.exception?.description ?? exceptionDetails.text).split("\n")[0]);
  });
  page.on("Runtime.consoleAPICalled", ({ type, args }) => {
    const isOwnDoing = Boolean(page.interception);
    if (type === "error" && !isOwnDoing) {
      errors.add(String(args[0]?.value ?? args[0]?.description ?? "console.error").split("\n")[0]);
    }
  });
  page.on("Log.entryAdded", ({ entry }) => {
    const isOwnDoing = Boolean(page.interception) && entry.source === "network";
    if (entry.level === "error" && !isOwnDoing && !entry.url?.endsWith("/favicon.ico")) {
      errors.add(`${entry.text} ${entry.url ?? ""}`.trim());
    }
  });
  return () =>
    [...errors].map((text) => ({
      check: "page-error",
      where: "script or network",
      kind: text,
      detail: text.slice(0, 240),
    }));
}

/** An open alert() or confirm() stops the whole page, so each one is answered at once. */
function answerDialogs(page) {
  const seen = new Set();
  page.on("Page.javascriptDialogOpening", ({ type, message }) => {
    if (type !== "beforeunload") seen.add(`${type}("${message}")`);
    page.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
  });
  return () =>
    [...seen].map((call) => ({ check: "native-dialog", where: "the page", kind: call, detail: `opens ${call}` }));
}

/** A page that updates itself may have removed an element since it was listed. */
function ignoreGone(error) {
  if (!/no node|(could not|cannot) find|does not belong to the document/i.test(error.message)) throw error;
  return null;
}

async function describeNode(page, backendNodeId, method) {
  const { object } = await page.send("DOM.resolveNode", { backendNodeId });
  const { result } = await page.send("Runtime.callFunctionOn", {
    objectId: object.objectId,
    functionDeclaration: `function () { return globalThis.__checkUi.${method}(this); }`,
    returnByValue: true,
  });
  return result.value;
}

async function unnamedControls(page) {
  const { nodes } = await page.send("Accessibility.getFullAXTree");
  const unnamed = nodes.filter(
    (node) => !node.ignored && NAMED_ROLES.has(node.role?.value) && !node.name?.value?.trim(),
  );
  const found = await Promise.all(
    unnamed
      .filter((node) => node.backendDOMNodeId)
      .map((node) => describeNode(page, node.backendDOMNodeId, "unnamed").catch(ignoreGone)),
  );
  return found.filter(Boolean);
}

async function missingLetters(page) {
  const { result } = await page.send("Runtime.evaluate", { expression: "globalThis.__checkUi.fontSamples()" });
  const { result: entries } = await page.send("Runtime.getProperties", {
    objectId: result.objectId,
    ownProperties: true,
  });
  const samples = entries.filter((entry) => /^\d+$/.test(entry.name));
  if (samples.length === 0) return [];
  await page.send("CSS.enable");
  await page.send("DOM.getDocument");
  const found = [];
  for (const { value } of samples) {
    const { nodeId } = await page.send("DOM.requestNode", { objectId: value.objectId });
    const { fonts } = await page.send("CSS.getPlatformFontsForNode", { nodeId });
    const families = new Map();
    for (const font of fonts) families.set(font.familyName, (families.get(font.familyName) ?? 0) + font.glyphCount);
    if (families.size < 2) continue;
    const [[main], ...others] = [...families].sort((a, b) => b[1] - a[1]);
    const { node } = await page.send("DOM.describeNode", { nodeId });
    const base = await describeNode(page, node.backendNodeId, "lettersFinding");
    const strangers = others.map(([name, count]) => `${count} drawn in ${name}`).join(", ");
    found.push({ ...base, detail: `${strangers} instead of ${main}` });
  }
  return found;
}

/** Walks through the page or the open dialog. In a menu or list, Tab closes it, so there is nothing to walk. */
async function walkWithTab(page) {
  const isWalkable = await page.evaluate(
    () => !globalThis.__checkUi.openLayer() || Boolean(globalThis.__checkUi.openDialog()),
  );
  if (!isWalkable) return [];
  await page.evaluate(() => globalThis.__checkUi.startFocusWalk());
  const found = [];
  let strangers = 0;
  let stops = 0;
  let isDone = false;
  let lastLostAt = null;
  // One Tab more than the limit, to see whether anything follows.
  for (; stops <= MAX_FOCUS_STOPS && strangers < 3; stops++) {
    await press(page, "Tab");
    const stop = await page.evaluate(() => globalThis.__checkUi.focusStop());
    const { done, isUnknown, lostAt, hasLeftLayer, findings } = stop;
    if (hasLeftLayer) {
      const detail = "Tab moves on to the page behind it";
      return [...found, { check: "focus-escapes", where: "the open dialog", kind: "layer", detail }];
    }
    found.push(...findings);
    isDone = done;
    if (isDone) break;
    if (isUnknown) strangers++;
    lastLostAt = lostAt;
  }
  const note = (text) => page.evaluate((line) => globalThis.__checkUi.limitsReached.push(line), text);
  if (stops > MAX_FOCUS_STOPS) await note(`only the first ${MAX_FOCUS_STOPS} stops of the Tab key were checked`);
  else if (!isDone && lastLostAt) await note(`the Tab key was not followed past ${lastLostAt}`);
  for (let back = 0; back < stops; back++) {
    await press(page, "Shift+Tab");
    const { done, findings } = await page.evaluate(() => globalThis.__checkUi.focusStopBackwards());
    if (done) break;
    found.push(...findings);
  }
  await page.evaluate(() => globalThis.__checkUi.endFocusWalk());
  return found;
}

async function closeWithEscape(page) {
  const ask = (method, ...values) =>
    page.evaluate((name, given) => globalThis.__checkUi[name](...given), method, values);
  let wasAsked = false;
  page.on("Page.javascriptDialogOpening", () => (wasAsked = true));
  const text = await ask("focusEmptyField");
  if (text) await page.send("Input.insertText", { text });
  await press(page, "Escape");
  await page.settle({ quiet: 120, limit: 2000 });
  const { findings, mayBeLost } = await ask("checkClosing", Boolean(text));
  if (!mayBeLost || wasAsked) return findings;
  await clickAt(page, await ask("pointAtTrigger"));
  await page.settle({ quiet: 120, limit: 2000 });
  return [...findings, ...(await ask("checkTypedText"))];
}

module.exports = { answerDialogs, closeWithEscape, collectErrors, missingLetters, unnamedControls, walkWithTab };
