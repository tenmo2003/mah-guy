/**
 * Drives an installed Chromium-based browser over the DevTools protocol, so the
 * checker needs nothing but Node and a browser.
 */
const { spawn } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

const SYSTEM_BROWSERS = {
  linux: [
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/microsoft-edge",
    "/snap/bin/chromium",
  ],
  darwin: [
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/Applications/Chromium.app/Contents/MacOS/Chromium",
    "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
  ],
  win32: ["Google/Chrome/Application/chrome.exe", "Microsoft/Edge/Application/msedge.exe"],
};
const EXECUTABLE_NAMES = {
  linux: ["chrome"],
  darwin: ["Google Chrome for Testing", "Chromium"],
  win32: ["chrome.exe"],
};
const FLAGS = [
  "--headless=new",
  "--remote-debugging-pipe",
  "--no-first-run",
  "--no-default-browser-check",
  "--disable-extensions",
  "--disable-background-timer-throttling",
  "--disable-backgrounding-occluded-windows",
  "--disable-renderer-backgrounding",
  "--force-color-profile=srgb",
  "--mute-audio",
];
const PROFILE_SLOTS = 32;
const PATIENCE = 30_000;

class BrowserError extends Error {}

function isFile(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.isFile() ?? false;
}

function searchExecutable(folder, names, depth = 6) {
  let entries;
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return null;
  }
  const hit = entries.find((entry) => entry.isFile() && names.includes(entry.name));
  if (hit) return path.join(folder, hit.name);
  if (depth === 0) return null;
  const newestFirst = entries
    .filter((entry) => entry.isDirectory() && !entry.name.includes("headless_shell"))
    .sort((a, b) => b.name.localeCompare(a.name, "en", { numeric: true }));
  for (const entry of newestFirst) {
    const found = searchExecutable(path.join(folder, entry.name), names, depth - 1);
    if (found) return found;
  }
  return null;
}

function findBrowser({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  if (env.CHROME_PATH) {
    if (isFile(env.CHROME_PATH)) return env.CHROME_PATH;
    throw new BrowserError(`CHROME_PATH points to ${env.CHROME_PATH}, which does not exist.`);
  }
  const roots =
    platform === "win32" ? [env.PROGRAMFILES, env["PROGRAMFILES(X86)"], env.LOCALAPPDATA].filter(Boolean) : ["/"];
  for (const root of roots) {
    for (const candidate of SYSTEM_BROWSERS[platform] ?? []) {
      const file = path.join(root, candidate);
      if (isFile(file)) return file;
    }
  }
  const cache = { darwin: path.join(home, "Library/Caches"), win32: env.LOCALAPPDATA }[platform];
  const downloads = [
    env.PLAYWRIGHT_BROWSERS_PATH || path.join(cache || path.join(home, ".cache"), "ms-playwright"),
    path.join(home, ".cache/puppeteer/chrome"),
    path.join(home, ".agent-browser/browsers"),
  ];
  for (const folder of downloads) {
    const found = searchExecutable(folder, EXECUTABLE_NAMES[platform] ?? ["chrome"]);
    if (found) return found;
  }
  return null;
}

function processIsAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === "EPERM";
  }
}

/** Chrome's own lock, a link named "host-pid". It outlives a checker that was killed before its browser. */
function isOpenInBrowser(folder) {
  try {
    const pid = Number(fs.readlinkSync(path.join(folder, "SingletonLock")).split("-").at(-1));
    return pid > 0 && processIsAlive(pid);
  } catch {
    return false;
  }
}

const LOCK_SETTLES_WITHIN = 5000;
const ageOf = (file) => Date.now() - fs.statSync(file).mtimeMs;

function isHeld(lock) {
  const holder = Number(fs.readFileSync(lock, "utf8"));
  return holder ? processIsAlive(holder) : ageOf(lock) < LOCK_SETTLES_WITHIN;
}

// NOTE: only one start at a time may remove a dead lock. Otherwise a second one
// removes the lock the first has just written, and both open the same profile.
function removeDeadLock(lock) {
  const turn = `${lock}-takeover`;
  if (fs.existsSync(turn) && ageOf(turn) > LOCK_SETTLES_WITHIN) fs.rmSync(turn, { recursive: true, force: true });
  fs.mkdirSync(turn);
  try {
    if (fs.existsSync(lock) && !isHeld(lock)) fs.rmSync(lock);
  } finally {
    fs.rmdirSync(turn);
  }
}

function claimFolder(folder) {
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const owner = fs.lstatSync(folder);
  if (!owner.isDirectory() || (process.getuid && owner.uid !== process.getuid())) return null;
  const lock = path.join(folder, "in-use");
  if (fs.existsSync(lock)) removeDeadLock(lock);
  fs.writeFileSync(lock, String(process.pid), { flag: "wx" });
  if (!isOpenInBrowser(folder)) return { folder, release: () => fs.rmSync(lock, { force: true }) };
  fs.rmSync(lock);
  return null;
}

// NOTE: profiles are reused instead of created per run. On Windows each start
// with a new profile is a failed sign-in, and ten of those lock the account.
function claimProfile(root = os.tmpdir()) {
  const user = os.userInfo().username.replace(/[^\w.-]/g, "_");
  for (let slot = 0; slot < PROFILE_SLOTS; slot++) {
    try {
      const claimed = claimFolder(path.join(root, `check-ui-${user}-${slot}`));
      if (claimed) return claimed;
    } catch (error) {
      if (!["EEXIST", "EACCES", "EPERM", "ENOENT"].includes(error.code)) throw error;
    }
  }
  throw new BrowserError(`All ${PROFILE_SLOTS} browser profiles in ${root} are in use.`);
}

class Connection {
  #nextId = 0;
  #pending = new Map();
  #listeners = new Set();
  #closedBecause = null;

  constructor(write, patience = PATIENCE) {
    this.write = write;
    this.patience = patience;
  }

  receive(text) {
    const message = JSON.parse(text);
    if (!message.id) {
      for (const listener of this.#listeners) listener(message);
      return;
    }
    const call = this.#pending.get(message.id);
    this.#pending.delete(message.id);
    if (message.error) call?.reject(new BrowserError(`${call.method}: ${message.error.message}`));
    else call?.resolve(message.result);
  }

  send(method, params = {}, sessionId = undefined) {
    if (this.#closedBecause) return Promise.reject(this.#closedBecause);
    const id = ++this.#nextId;
    return new Promise((resolve, reject) => {
      const giveUp = () => {
        this.#pending.delete(id);
        reject(new BrowserError(`The page did not answer within ${this.patience / 1000} seconds. Is it in a loop?`));
      };
      const timer = setTimeout(giveUp, this.patience);
      const settled = (settle) => (value) => {
        clearTimeout(timer);
        settle(value);
      };
      this.#pending.set(id, { method, resolve: settled(resolve), reject: settled(reject) });
      this.write(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  listen(listener) {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  fail(error) {
    this.#closedBecause ??= error;
    for (const call of this.#pending.values()) call.reject(this.#closedBecause);
    this.#pending.clear();
  }
}

async function startProcess(executable, profile, { extraFlags = [], patience }) {
  const child = spawn(executable, [...FLAGS, ...extraFlags, `--user-data-dir=${profile}`, "about:blank"], {
    stdio: ["ignore", "ignore", "pipe", "pipe", "pipe"],
  });
  const [, , errors, input, output] = child.stdio;
  const connection = new Connection((text) => input.write(`${text}\0`), patience);
  let errorText = "";
  let buffered = "";
  errors.setEncoding("utf8").on("data", (chunk) => (errorText = (errorText + chunk).slice(-4000)));
  output.setEncoding("utf8").on("data", (chunk) => {
    const messages = (buffered + chunk).split("\0");
    buffered = messages.pop();
    for (const message of messages) connection.receive(message);
  });
  const exited = new Promise((resolve) => {
    child.once("error", (error) => {
      connection.fail(new BrowserError(`Could not start ${executable}: ${error.message}`));
      resolve();
    });
    child.once("close", () => {
      connection.fail(new BrowserError(`The browser closed.\n${errorText.trim()}`));
      resolve();
    });
  });
  for (const pipe of [input, output]) pipe.on("error", () => {});
  await connection.send("Browser.getVersion");
  return { child, connection, exited };
}

async function launch({ executable = findBrowser(), profileRoot, patience } = {}) {
  if (!executable) {
    throw new BrowserError(
      "No Chrome, Edge or Chromium found. Install one, or set CHROME_PATH to its executable, " +
        "or pass --cdp with the address of a browser that is already open.",
    );
  }
  const profile = claimProfile(profileRoot);
  let sandboxed = true;
  try {
    let running;
    try {
      running = await startProcess(executable, profile.folder, { patience });
    } catch (error) {
      if (!/sandbox/i.test(error.message)) throw error;
      sandboxed = false;
      running = await startProcess(executable, profile.folder, { extraFlags: ["--no-sandbox"], patience });
    }
    const { child, connection, exited } = running;
    const close = async () => {
      connection.send("Browser.close").catch(() => {});
      const killer = setTimeout(() => child.kill("SIGKILL"), 3000);
      await exited;
      clearTimeout(killer);
      profile.release();
    };
    return { connection, close, sandboxed, isolated: true };
  } catch (error) {
    profile.release();
    throw error;
  }
}

async function attach(address) {
  if (typeof WebSocket === "undefined") throw new BrowserError("--cdp needs Node 22 or newer.");
  let endpoint = address;
  if (!/^wss?:/.test(address)) {
    const base = /^https?:/.test(address) ? address : `http://${address}`;
    if (!URL.canParse(base))
      throw new BrowserError(`--cdp takes an address such as http://127.0.0.1:9222, not "${address}".`);
    const response = await fetch(new URL("/json/version", base)).catch((error) => {
      throw new BrowserError(`No browser answers at ${address}: ${error.cause?.message ?? error.message}`);
    });
    endpoint = (await response.json()).webSocketDebuggerUrl;
  }
  const socket = new WebSocket(endpoint);
  const connection = new Connection((text) => socket.send(text));
  await new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new BrowserError(`Could not connect to ${endpoint}`)), {
      once: true,
    });
  });
  socket.addEventListener("message", (event) => connection.receive(event.data));
  socket.addEventListener("close", () => connection.fail(new BrowserError("The browser closed the connection.")));
  return { connection, close: async () => socket.close(), sandboxed: true, isolated: false };
}

const wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const giveUpAfter = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds).unref());

class Page {
  #requests = new Set();
  #lastRequestAt = 0;
  #listeners = new Map();

  constructor(connection, sessionId, dispose) {
    this.connection = connection;
    this.sessionId = sessionId;
    this.dispose = dispose;
    this.stopListening = connection.listen((message) => {
      if (message.sessionId !== sessionId) return;
      for (const listener of this.#listeners.get(message.method) ?? []) listener(message.params);
    });
    this.on("Network.requestWillBeSent", ({ requestId, type }) => {
      if (type === "EventSource") return;
      this.#requests.add(requestId);
      this.#lastRequestAt = Date.now();
    });
    this.on("Network.loadingFinished", ({ requestId }) => this.stopWaitingFor(requestId));
    this.on("Network.loadingFailed", ({ requestId }) => this.stopWaitingFor(requestId));
  }

  stopWaitingFor(requestId) {
    this.#requests.delete(requestId);
    this.#lastRequestAt = Date.now();
  }

  send(method, params) {
    return this.connection.send(method, params, this.sessionId);
  }

  on(method, listener) {
    this.#listeners.set(method, [...(this.#listeners.get(method) ?? []), listener]);
  }

  async evaluate(work, ...values) {
    const source = typeof work === "function" ? `(${work})(${values.map((v) => JSON.stringify(v)).join(",")})` : work;
    const request = { expression: source, awaitPromise: true, returnByValue: true, userGesture: true };
    const { result, exceptionDetails } = await this.send("Runtime.evaluate", request).catch(async (error) => {
      if (!/navigated or closed|context was destroyed/.test(error.message)) throw error;
      await wait(500);
      return this.send("Runtime.evaluate", request);
    });
    if (exceptionDetails) {
      throw new BrowserError(exceptionDetails.exception?.description ?? exceptionDetails.text);
    }
    return result.value;
  }

  async goto(url, timeout = 20_000) {
    const loaded = new Promise((resolve) => this.on("Page.loadEventFired", resolve));
    const { errorText } = await this.send("Page.navigate", { url });
    if (errorText) throw new BrowserError(`Could not open ${url}: ${errorText}`);
    await Promise.race([loaded, giveUpAfter(timeout)]);
    await this.settle();
  }

  async settle({ quiet = 250, limit = 5000 } = {}) {
    const deadline = Date.now() + limit;
    const isBusy = () => this.#requests.size > 0 || Date.now() - this.#lastRequestAt < quiet;
    while (isBusy() && Date.now() < deadline) await wait(50);
    await this.evaluate(async (longest) => {
      const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const endless = (animation) => animation.effect?.getComputedTiming().endTime === Infinity;
      await Promise.race([document.fonts.ready, pause(longest)]);
      const moving = document.getAnimations().filter((animation) => !endless(animation));
      await Promise.race([Promise.allSettled(moving.map((animation) => animation.finished)), pause(longest)]);
      await Promise.race([new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))), pause(200)]);
    }, 2000);
  }

  async screenshot(file, clip) {
    const { data } = await this.send("Page.captureScreenshot", {
      format: "png",
      captureBeyondViewport: true,
      ...(clip && { clip: { ...clip, scale: 1 } }),
    });
    fs.writeFileSync(file, Buffer.from(data, "base64"));
  }

  async close() {
    this.stopListening();
    await this.dispose();
  }
}

async function openPage(browser, { width, height, dark = false, reducedMotion = false }) {
  const { connection, isolated } = browser;
  const context = isolated ? await connection.send("Target.createBrowserContext") : {};
  const { targetId } = await connection.send("Target.createTarget", { url: "about:blank", ...context });
  const { sessionId } = await connection.send("Target.attachToTarget", { targetId, flatten: true });
  const page = new Page(connection, sessionId, async () => {
    if (isolated) return connection.send("Target.disposeBrowserContext", context);
    const { targetInfos } = await connection.send("Target.getTargets");
    const opened = targetInfos.filter(({ openerId }) => openerId === targetId).map((target) => target.targetId);
    await Promise.all([targetId, ...opened].map((id) => connection.send("Target.closeTarget", { targetId: id })));
  });
  page.targetId = targetId;
  const isPhone = width < 640;
  await Promise.all(["Page", "Runtime", "Network", "Log", "DOM"].map((domain) => page.send(`${domain}.enable`)));
  await page.send("Emulation.setDeviceMetricsOverride", { width, height, deviceScaleFactor: 1, mobile: isPhone });
  await page.send("Emulation.setTouchEmulationEnabled", { enabled: isPhone });
  await page.send("Emulation.setEmulatedMedia", {
    features: [
      { name: "prefers-color-scheme", value: dark ? "dark" : "light" },
      { name: "prefers-reduced-motion", value: reducedMotion ? "reduce" : "no-preference" },
    ],
  });
  await page.send("Emulation.setFocusEmulationEnabled", { enabled: true });
  return page;
}

module.exports = { BrowserError, attach, claimProfile, findBrowser, launch, openPage, wait };
