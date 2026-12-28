/**
 * Brings a page into the state to check, using real mouse and key events:
 * "click New job; fill Name = Nightly; press Tab".
 */
const { BrowserError, wait } = require("./browser.cjs");
const { interceptRequests, isRequestMode } = require("./requests.cjs");

/** The page has no such thing, or not at this width. */
class StepError extends BrowserError {}

const VERBS = new Set(["click", "hover", "fill", "press", "scroll", "wait", "requests"]);
const MODIFIERS = { Alt: 1, Control: 2, Meta: 4, Shift: 8 };
const KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Tab: { code: "Tab", keyCode: 9 },
  Escape: { code: "Escape", keyCode: 27 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
};

function parseStep(text) {
  const [, verb = "", rest = ""] = /^(\S+)\s*([\s\S]*)$/.exec(text) ?? [];
  if (!VERBS.has(verb)) {
    throw new BrowserError(`Unknown step "${text}". Steps start with ${[...VERBS].join(", ")}.`);
  }
  if (!rest) throw new BrowserError(`The step "${text}" does not say what to ${verb}.`);
  if (verb === "requests" && !isRequestMode(rest))
    throw new BrowserError(`Write "requests fail" or "requests hang", not "${text}".`);
  if (verb !== "fill") return { verb, target: rest };
  const [, target, value] = /^((?:\[[^\]]*\]|[^=[])+?)\s*=\s*([\s\S]*)$/.exec(rest) ?? [];
  if (!target) throw new BrowserError(`Write "${text}" as: fill <field> = <value>`);
  return { verb, target, value };
}

function parseSteps(text) {
  return text
    .split(";")
    .map((step) => step.trim())
    .filter(Boolean)
    .map(parseStep);
}

function locate(target, isField = false) {
  const FIELDS =
    "input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=reset],[type=image],[type=file])," +
    "select,textarea,[contenteditable]:not([contenteditable=false])";
  const CONTROLS =
    "a[href],button,input,select,textarea,summary,label,[role=button],[role=link],[role=tab],[role=menuitem]," +
    "[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=checkbox],[role=radio],[role=switch]," +
    '[role=combobox],[role=row][tabindex],[tabindex]:not([tabindex="-1"])';
  const tidy = (text) => (text ?? "").replace(/\s+/g, " ").trim();
  const wanted = tidy(target).toLowerCase();
  const isVisible = (element) => {
    const box = element.getBoundingClientRect();
    return box.width > 0 && box.height > 0 && getComputedStyle(element).visibility !== "hidden";
  };
  const namesOf = (element) => {
    const labelled = (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
    return [
      element.getAttribute("aria-label"),
      labelled.map((id) => document.getElementById(id)?.textContent).join(" "),
      [...(element.labels ?? [])].map((label) => label.textContent).join(" "),
      element.innerText,
      element.getAttribute("placeholder"),
      element.getAttribute("title"),
      element.querySelector("img[alt]")?.alt,
    ]
      .map(tidy)
      .filter(Boolean);
  };
  const isOnTop = (element) => {
    element.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const box = element.getBoundingClientRect();
    const top = document.elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
    return Boolean(top) && (element.contains(top) || top.contains(element));
  };
  const pick = (elements) => {
    const visible = elements.filter(isVisible);
    return visible.slice(0, 25).find(isOnTop) ?? visible[0];
  };
  const bySelector = () => {
    if (!/^[#.[]|^[a-z][\w-]*\s*[#.[:>+~]/i.test(target)) return undefined;
    try {
      return pick([...document.querySelectorAll(target)]);
    } catch {
      return undefined;
    }
  };
  const controls = [...document.querySelectorAll(isField ? FIELDS : CONTROLS)];
  const named = (isMatch) =>
    pick(controls.filter((element) => namesOf(element).some((name) => isMatch(name.toLowerCase()))));
  const hasWantedText = (element) => !isField && tidy(element.innerText).toLowerCase() === wanted;
  const found =
    bySelector() ??
    named((name) => name === wanted) ??
    named((name) => name.startsWith(wanted)) ??
    named((name) => name.includes(wanted)) ??
    pick([...document.body.querySelectorAll("*")].filter(hasWantedText).reverse());
  if (!found) {
    const names = controls.filter(isVisible).map((element) => namesOf(element)[0]);
    return { missing: [...new Set(names.filter(Boolean))].slice(0, 40) };
  }
  found.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  // A link that wraps has a box per line, and the middle of them all may lie between two lines.
  const box =
    [...found.getClientRects()].find(({ width, height }) => width > 1 && height > 1) ?? found.getBoundingClientRect();
  globalThis.__checkUiTarget = found;
  const isTyped = found.isContentEditable || /^(textarea|text|search|email|url|tel|password|number)$/.test(found.type);
  return { x: box.left + box.width / 2, y: box.top + box.height / 2, isTyped };
}

function selectContent() {
  const field = globalThis.__checkUiTarget;
  if (field.select) field.select();
  else getSelection().selectAllChildren(field);
}

function assign(value) {
  const element = globalThis.__checkUiTarget;
  const option = [...(element.options ?? [])].find((item) => item.text.trim() === value || item.value === value);
  const prototype = Object.getPrototypeOf(element);
  Object.getOwnPropertyDescriptor(prototype, "value").set.call(element, option ? option.value : value);
  element.dispatchEvent(new Event("input", { bubbles: true }));
  element.dispatchEvent(new Event("change", { bubbles: true }));
}

async function point(page, target, isField) {
  const place = await page.evaluate(locate, target, isField);
  if (place.missing) {
    const [wanted, known] = isField ? ["No field", "fields"] : ["Nothing", "controls"];
    throw new StepError(`${wanted} on the page matches "${target}". Visible ${known}: ${place.missing.join(" | ")}`);
  }
  await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: place.x, y: place.y });
  return place;
}

async function clickAt(page, { x, y }) {
  await page.evaluate(() => globalThis.__checkUi.watchReaction(globalThis.__checkUiTarget));
  const button = { x, y, button: "left", clickCount: 1 };
  await page.send("Input.dispatchMouseEvent", { type: "mousePressed", buttons: 1, ...button });
  await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", buttons: 0, ...button });
}

async function click(page, target, isField) {
  const place = await point(page, target, isField);
  await clickAt(page, place);
  return place;
}

function locatePopup(index) {
  const trigger = globalThis.__checkUi.popupTriggers()[index];
  if (!trigger) return null;
  trigger.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
  const { left, top, width, height } = trigger.getBoundingClientRect();
  globalThis.__checkUiTarget = trigger;
  return { x: left + width / 2, y: top + height / 2 };
}

async function press(page, combination) {
  const parts = combination === "+" ? ["+"] : combination.split("+");
  const name = parts.pop();
  const isCharacter = [...name].length === 1;
  if (parts.some((part) => !Object.hasOwn(MODIFIERS, part)) || (!Object.hasOwn(KEYS, name) && !isCharacter)) {
    const known = [...Object.keys(KEYS), ...Object.keys(MODIFIERS).map((part) => `${part}+...`)].join(", ");
    throw new BrowserError(`Unknown key "${combination}". Use one character or ${known}.`);
  }
  const modifiers = parts.reduce((sum, part) => sum | MODIFIERS[part], 0);
  const known = KEYS[name] ?? { keyCode: name.toUpperCase().charCodeAt(0), text: name };
  const isShortcut = Boolean(modifiers & ~MODIFIERS.Shift);
  const text = isShortcut ? undefined : known.text;
  const event = { key: known.key ?? name, code: known.code, windowsVirtualKeyCode: known.keyCode, modifiers };
  await page.send("Input.dispatchKeyEvent", { type: text ? "keyDown" : "rawKeyDown", text, ...event });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", ...event });
}

const ACTIONS = {
  click: (page, { target }) => click(page, target),
  requests: (page, { target }) => interceptRequests(page, target),
  async open(page, { index }) {
    const place = await page.evaluate(locatePopup, index);
    if (!place) return;
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...place });
    await clickAt(page, place);
  },
  hover: (page, { target }) => point(page, target),
  press: (page, { target }) => press(page, target),
  async fill(page, { target, value }) {
    const { isTyped } = await click(page, target, true);
    if (!isTyped) return page.evaluate(assign, value);
    await page.evaluate(selectContent);
    await page.send("Input.insertText", { text: value });
  },
  async scroll(page, { target }) {
    if (target === "bottom")
      return page.evaluate(() => scrollTo({ top: document.body.scrollHeight, behavior: "instant" }));
    return point(page, target);
  },
  async wait(page, { target }) {
    if (/^\d+$/.test(target)) return wait(Number(target));
    const deadline = Date.now() + 5000;
    while ((await page.evaluate(locate, target)).missing) {
      if (Date.now() > deadline) throw new StepError(`"${target}" did not appear within 5 seconds.`);
      await wait(100);
    }
  },
};

async function runSteps(page, steps) {
  for (const step of steps) {
    await page.evaluate(() => globalThis.__checkUi.noticeLastingLayers());
    await ACTIONS[step.verb](page, step);
    await page.settle({ quiet: 120, limit: 3000 });
  }
}

module.exports = { StepError, clickAt, parseSteps, press, runSteps };
