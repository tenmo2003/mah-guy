const fs = require("fs");
const path = require("path");
const {
  answerDialogs,
  closeWithEscape,
  collectErrors,
  missingLetters,
  unnamedControls,
  walkWithTab,
} = require("./browser-checks.cjs");
const { openPage } = require("./browser.cjs");
const { capture } = require("./capture.cjs");
const { interceptRequests } = require("./requests.cjs");
const { StepError, runSteps } = require("./steps.cjs");

const PAGE_SCRIPTS = [
  "elements",
  "layout",
  "alignment",
  "collisions",
  "fonts",
  "legibility",
  "leftovers",
  "reaction",
  "closing",
  "stretch",
  "look",
  "focus",
]
  .map((name) => fs.readFileSync(path.join(__dirname, "page", `${name}.js`), "utf8"))
  .join("\n");
const GIVES_WAY_TO_LONGER_TEXT = new Set([
  "page-too-wide",
  "outside-screen",
  "popup-cut",
  "out-of-reach",
  "overlap",
  "text-cut-off",
  "text-spills-out",
  "text-truncated",
  "uneven-row",
  "uneven-fields",
]);
const MAX_SHIFT = 0.1;

const screenHeight = (width) => (width < 640 ? 844 : width < 900 ? 1024 : width < 1200 ? 640 : 900);

/**
 * Runs in every new document, before its own scripts. Counts the worst burst of shifts, as Core Web Vitals does: a
 * burst ends after a second of rest or five seconds in all.
 */
function watchLayoutShift() {
  const worst = { score: 0, moved: [] };
  let burst = { score: 0, largest: 0, moved: [], start: 0, end: -Infinity };
  globalThis.__checkUiShifts = worst;
  new PerformanceObserver((list) => {
    for (const { value, sources, startTime } of list.getEntries().filter((entry) => !entry.hadRecentInput)) {
      const isOver = startTime - burst.end > 1000 || startTime - burst.start > 5000;
      if (isOver) burst = { score: 0, largest: 0, moved: [], start: startTime, end: startTime };
      burst.score += value;
      burst.end = startTime;
      if (value > burst.largest) Object.assign(burst, { largest: value, moved: sources.map(({ node }) => node) });
      if (burst.score > worst.score) Object.assign(worst, { score: burst.score, moved: burst.moved });
    }
  }).observe({ type: "layout-shift", buffered: true });
}

function readLayoutShift(limit) {
  const { score, moved } = globalThis.__checkUiShifts;
  if (score <= limit) return [];
  const elements = moved.map((node) => (node instanceof Element ? node : node?.parentElement)).filter(Boolean);
  const where = [...new Set(elements.map(globalThis.__checkUi.describe))].slice(0, 3).join(", ");
  const detail = `moves while the page loads (layout shift ${score.toFixed(2)}, should stay under ${limit})`;
  return [{ check: "layout-shift", where, kind: "shift", detail }];
}

/** Runs in the page. Passes everything through the screen once, which triggers lazy images and scroll reveals. */
async function scrollThrough() {
  const pause = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
  const panels = [...document.querySelectorAll("*")].filter(
    (element) => element.clientHeight > innerHeight * 0.4 && /auto|scroll/.test(getComputedStyle(element).overflowY),
  );
  for (const panel of [document.scrollingElement, ...panels]) {
    const step = Math.max(200, panel.clientHeight * 0.7);
    for (let top = 0, stops = 0; top < panel.scrollHeight && stops < 30; top += step, stops++) {
      panel.scrollTo({ top, behavior: "instant" });
      await pause(50);
    }
    panel.scrollTo({ top: 0, behavior: "instant" });
  }
}

async function checkLongerText(page, known) {
  await page.evaluate(() => globalThis.__checkUi.stretchText());
  await page.settle({ quiet: 50, limit: 500 });
  const seen = new Set(known.map((finding) => `${finding.check} ${finding.kind}`));
  const found = await page.evaluate(() => globalThis.__checkUi.checkLayout({ skipHitTests: true }));
  return found
    .filter(({ check, kind }) => GIVES_WAY_TO_LONGER_TEXT.has(check) && !seen.has(`${check} ${kind}`))
    .map((finding) => ({ ...finding, isStretched: true }));
}

/** Data requests at the start of the steps have to fail or hang while the page loads, not after. */
async function openInState(page, url, steps) {
  const remaining = [...steps];
  while (remaining[0]?.verb === "requests") await interceptRequests(page, remaining.shift().target);
  await page.goto(url);
  if (steps.length === 0) await page.evaluate(scrollThrough);
  await runSteps(page, remaining);
  await page.settle();
}

async function checkView(browser, { url, state, width, isDark, isWidest, isNarrowest, fileBase }) {
  const height = screenHeight(width);
  const page = await openPage(browser, { width, height, dark: isDark });
  const isFirstState = state.steps.length === 0;
  const ask = (method, ...values) =>
    page.evaluate((name, given) => globalThis.__checkUi[name](...given), method, values);
  try {
    const errors = collectErrors(page);
    const dialogs = answerDialogs(page);
    let hasOpenedWindow = false;
    page.on("Page.windowOpen", () => (hasOpenedWindow = true));
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: `(${watchLayoutShift})();` });
    await page.send("Page.addScriptToEvaluateOnNewDocument", { source: PAGE_SCRIPTS });
    await openInState(page, url, state.steps);

    const findings = [...errors(), ...(isFirstState ? await page.evaluate(readLayoutShift, MAX_SHIFT) : [])];
    if (page.interception?.count > 0) findings.push(...(await ask("checkWaiting", page.interception.mode)));
    const reactions = await ask("checkReaction");
    findings.push(...reactions.filter(({ check }) => !(check === "dead-click" && hasOpenedWindow)));
    const isLayerOpen = await page.evaluate(() => Boolean(globalThis.__checkUi.openLayer()));
    const popups = await page.evaluate(() => globalThis.__checkUi.popupTriggers().map(globalThis.__checkUi.nameOf));
    const { shots, isCutShort } = await capture(browser, page, { fileBase, width, height, isLayerOpen });

    findings.push(...(await ask("checkLayout")), ...(await ask("checkLegibility")), ...(await ask("checkLeftovers")));
    findings.push(...(await ask("checkExplanations")));
    findings.push(...(await unnamedControls(page)), ...(await missingLetters(page)));
    const look = isFirstState && isWidest && !isDark ? await ask("checkLook") : null;
    if (isWidest || isNarrowest) findings.push(...(await walkWithTab(page)));
    const mayClose = isWidest && !isDark && (await ask("watchClosing"));
    if (!isDark) findings.push(...(await checkLongerText(page, findings)));
    if (mayClose) findings.push(...(await closeWithEscape(page)));
    findings.push(...dialogs());
    const limitsReached = await page.evaluate(() => globalThis.__checkUi.limitsReached);
    const place = { state: state.label, width, isDark };
    const hadNoRequests = page.interception?.count === 0;
    return {
      findings: findings.map((finding) => ({ ...finding, ...place })),
      look,
      shots,
      popups,
      hadNoRequests,
      isCutShort,
      limitsReached,
    };
  } catch (error) {
    if (!(error instanceof StepError)) throw error;
    return {
      findings: [],
      look: null,
      shots: [],
      popups: [],
      limitsReached: [],
      failure: { state: state.label, width, reason: error.message },
    };
  } finally {
    await page.close().catch(() => {});
  }
}

module.exports = { checkView };
