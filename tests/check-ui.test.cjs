const test = require("node:test");
const { describe, it } = test;
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const SCRIPTS = path.resolve(__dirname, "../agents/skills/check-ui/scripts");
const FIXTURES = path.join(__dirname, "fixtures/check-ui");
const { claimProfile, findBrowser, launch, openPage } = require(path.join(SCRIPTS, "lib/browser.cjs"));
const { formatReport, mergeFindings } = require(path.join(SCRIPTS, "lib/report.cjs"));
const { serveFolder } = require(path.join(SCRIPTS, "lib/static-server.cjs"));
const { parseSteps } = require(path.join(SCRIPTS, "lib/steps.cjs"));

const browserTests = { concurrency: 3, skip: findBrowser() ? false : "no Chromium-based browser is installed" };

const temporary = fs.mkdtempSync(path.join(os.tmpdir(), "check-ui-test-"));
test.after(() => fs.rmSync(temporary, { recursive: true, force: true }));

function tempDir() {
  return fs.mkdtempSync(path.join(temporary, "case-"));
}

function checkUi(...args) {
  const out = args.length > 0 ? ["--out", tempDir()] : [];
  const child = spawn(process.execPath, [path.join(SCRIPTS, "check-ui.cjs"), ...args, ...out]);
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  return new Promise((resolve) => child.on("close", (code) => resolve({ code, stdout, stderr })));
}

async function reportOn(fixture, ...args) {
  const page = path.resolve(FIXTURES, fixture);
  const { code, stdout, stderr } = await checkUi(page, "--json", ...args);
  assert.ok(code < 2, stderr);
  return { code, ...JSON.parse(stdout) };
}

const ZOOMABLE = '<meta name="viewport" content="width=device-width, initial-scale=1">';

function pageWith(markup, viewport = ZOOMABLE) {
  const file = path.join(tempDir(), "page.html");
  const padding = "<style>body { margin: 0; padding: 16px; font-size: 16px }</style>";
  fs.writeFileSync(file, `<!doctype html><html lang="en"><title>Runs</title>${viewport}${padding}${markup}</html>`);
  return file;
}

const summaryOf = (findings) =>
  findings.filter((finding) => !finding.isStretched).map(({ check, where, detail }) => `${check} ${where}: ${detail}`);

function assertFaults(findings, expected) {
  const found = summaryOf(findings);
  const isExpected = (entry) => expected.some(([check, part]) => entry.startsWith(`${check} `) && entry.includes(part));
  const missing = expected.filter(
    ([check, part]) => !found.some((entry) => entry.startsWith(`${check} `) && entry.includes(part)),
  );
  assert.deepEqual(
    { missing, unexpected: found.filter((entry) => !isExpected(entry)) },
    { missing: [], unexpected: [] },
  );
}

test("reads steps in the order they are written", () => {
  assert.deepEqual(parseSteps("click New job; fill Name = A = B; press Shift+Tab;"), [
    { verb: "click", target: "New job" },
    { verb: "fill", target: "Name", value: "A = B" },
    { verb: "press", target: "Shift+Tab" },
  ]);
  assert.deepEqual(parseSteps("fill input[name=email] = a@b.c"), [
    { verb: "fill", target: "input[name=email]", value: "a@b.c" },
  ]);
});

test("explains a step it cannot read", () => {
  assert.throws(() => parseSteps("tap New job"), /Unknown step "tap New job"/);
  assert.throws(() => parseSteps("click"), /does not say what to click/);
  assert.throws(() => parseSteps("fill Name"), /fill <field> = <value>/);
  assert.throws(() => parseSteps("requests slow"), /"requests fail" or "requests hang"/);
});

test("prefers the browser named in CHROME_PATH and rejects a wrong one", () => {
  const browser = path.join(tempDir(), "my-chrome");
  assert.throws(() => findBrowser({ env: { CHROME_PATH: browser } }), /does not exist/);
  fs.writeFileSync(browser, "");
  assert.equal(findBrowser({ env: { CHROME_PATH: browser } }), browser);
});

test("finds the newest browser that Playwright downloaded", () => {
  const home = tempDir();
  for (const folder of [
    "chromium-999/chrome-linux",
    "chromium-1255/chrome-linux64",
    "chromium_headless_shell-1300/x",
  ]) {
    fs.mkdirSync(path.join(home, folder), { recursive: true });
    fs.writeFileSync(path.join(home, folder, "chrome"), "");
  }
  const found = findBrowser({ env: { PLAYWRIGHT_BROWSERS_PATH: home }, platform: "none", home: tempDir() });
  assert.equal(found, path.join(home, "chromium-1255/chrome-linux64/chrome"));
});

test("reuses browser profiles but never shares one that is in use", () => {
  const root = tempDir();
  const first = claimProfile(root);
  const second = claimProfile(root);
  assert.notEqual(first.folder, second.folder);
  first.release();
  assert.equal(claimProfile(root).folder, first.folder);
});

test("takes over a profile whose owner is gone", () => {
  const root = tempDir();
  const { folder } = claimProfile(root);
  fs.writeFileSync(path.join(folder, "in-use"), "999999999");
  assert.equal(claimProfile(root).folder, folder);
});

test("leaves a profile alone that a browser still has open or another start is claiming", () => {
  const root = tempDir();
  const { folder, release } = claimProfile(root);
  release();
  fs.symlinkSync(`host-${process.pid}`, path.join(folder, "SingletonLock"));
  assert.notEqual(claimProfile(root).folder, folder);
  fs.rmSync(path.join(folder, "SingletonLock"));
  fs.writeFileSync(path.join(folder, "in-use"), "");
  assert.notEqual(claimProfile(root).folder, folder);
});

test("gives a profile to one of many that start at the same moment", async () => {
  const root = tempDir();
  const dead = [claimProfile(root), claimProfile(root), claimProfile(root)];
  for (const { folder } of dead) fs.writeFileSync(path.join(folder, "in-use"), "999999999");
  const script = `
    const { claimProfile } = require(${JSON.stringify(path.join(SCRIPTS, "lib/browser.cjs"))});
    process.stdin.once("data", () => {
      console.log(claimProfile(${JSON.stringify(root)}).folder);
      setTimeout(() => process.exit(), 1500);
    });
    console.log("ready");`;
  const starts = Array.from({ length: 12 }, () => {
    const child = spawn(process.execPath, ["-e", script]);
    let output = "";
    const isReady = new Promise((resolve) => child.stdout.on("data", (chunk) => resolve((output += chunk))));
    return { child, isReady, done: new Promise((resolve) => child.on("close", () => resolve(output.split("\n")[1]))) };
  });
  await Promise.all(starts.map(({ isReady }) => isReady));
  for (const { child } of starts) child.stdin.write("go\n");
  const folders = await Promise.all(starts.map(({ done }) => done));
  assert.ok(folders.every(Boolean));
  assert.equal(new Set(folders).size, 12);
});

test("serves a built app: files, routes and nothing outside the folder", async () => {
  const root = tempDir();
  fs.mkdirSync(path.join(root, "app/assets"), { recursive: true });
  fs.writeFileSync(path.join(root, "secret.txt"), "secret");
  fs.writeFileSync(path.join(root, "app/index.html"), "<p>home</p>");
  fs.writeFileSync(path.join(root, "app/assets/main.js"), "1");
  const { origin, close } = await serveFolder(path.join(root, "app"), "index.html");
  const get = async (address) => {
    const response = await fetch(origin + address);
    return [response.status, response.headers.get("content-type"), await response.text()];
  };
  assert.deepEqual(await get("/assets/main.js"), [200, "text/javascript; charset=utf-8", "1"]);
  assert.deepEqual(await get("/runs/41"), [200, "text/html; charset=utf-8", "<p>home</p>"]);
  assert.equal((await get("/missing.png"))[0], 404);
  assert.equal((await get("/..%2fsecret.txt"))[0], 404);
  assert.equal((await get("/%"))[2], "<p>home</p>");
  fs.mkdirSync(path.join(root, "app/about"));
  fs.writeFileSync(path.join(root, "app/about/index.html"), "<p>about</p>");
  fs.writeFileSync(path.join(root, "app/price.html"), "<p>price</p>");
  assert.equal((await get("/about/"))[2], "<p>about</p>");
  assert.equal((await fetch(`${origin}/about?tab=2`)).url, `${origin}/about/?tab=2`);
  assert.equal((await get("/price"))[2], "<p>price</p>");
  await close();
});

test("reports a fault once, with every place it shows", () => {
  const cell = { check: "text-cut-off", kind: "TD", where: '<td> "A"', detail: "9px" };
  const places = [
    { state: "page", width: 390 },
    { state: "page", width: 390 },
    { state: "page", width: 1440 },
  ];
  const [group, ...others] = mergeFindings(places.map((place) => ({ ...cell, ...place })));
  assert.equal(others.length, 0);
  assert.equal(group.count, 2);
  assert.deepEqual(group.places, ["page at 390px", "page at 1440px"]);
  const report = formatReport({ findings: [{ ...cell, ...places[0] }], look: null, shots: ["a.png"], notes: [] });
  assert.match(formatReport({ findings: [{ ...cell, state: "a\nb", width: 390 }], shots: [], notes: [] }), /b: 390px/);
  assert.match(report, /^FIX \(1\)[\s\S]*<td> "A": 9px[\s\S]*page: 390px[\s\S]*a\.png/);
});

test("lists what breaks with longer text apart from the rest", () => {
  const finding = { check: "text-cut-off", where: "<p>", kind: "P", detail: "9px", state: "page", width: 390 };
  const report = formatReport({ findings: [{ ...finding, isStretched: true }], shots: [], notes: [] });
  assert.match(report, /^BREAKS WITH LONGER TEXT[^\n]*\(1\)[\s\S]*<p>: 9px[\s\S]*page: 390px/);
  assert.doesNotMatch(report, /^FIX/m);
});
test("answers odd addresses and unreadable files instead of stopping", async () => {
  const root = tempDir();
  fs.writeFileSync(path.join(root, "index.html"), "<p>home</p>");
  fs.writeFileSync(path.join(root, "locked.js"), "1");
  fs.chmodSync(path.join(root, "locked.js"), 0);
  const script = `
    const { serveFolder } = require(${JSON.stringify(path.join(SCRIPTS, "lib/static-server.cjs"))});
    const statusOf = (address) => fetch(address).then(({ status }) => status, () => "no answer");
    serveFolder(${JSON.stringify(root)}, "index.html").then(async ({ origin, close }) => {
      for (const address of ["//", "/%00", "/locked.js", "/"]) console.log(address, await statusOf(origin + address));
      await close();
    });`;
  const child = spawn(process.execPath, ["-e", script]);
  let output = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  const code = await new Promise((resolve) => child.on("close", resolve));
  assert.equal(code, 0);
  assert.doesNotMatch(output, /no answer/);
  assert.match(output, /^\/ 200$/m);
});

describe("in a browser", browserTests, () => {
  it("finds each planted fault and nothing else", async () => {
    const { code, findings } = await reportOn("broken.html", "--widths", "1440", "--state", "click New job");
    assert.equal(code, 1);
    assertFaults(findings, [
      ["page-error", "Could not load the runs"],
      ["page-error", "missing.png"],
      ["page-too-wide", "#wide"],
      ["out-of-reach", "Step five"],
      ["action-out-of-sight", "Create job"],
      ["covered", "Two builds are waiting"],
      ["overlap", "Started at 02:00"],
      ["overlap", 'chart label "Monday 16 March" runs into "Tuesday 17 March"'],
      ["text-cut-off", "#cut"],
      ["text-spills-out", "#spill"],
      ["uneven-row", "Run again"],
      ["broken-value", "Started by undefined"],
      ["placeholder-text", "coming soon"],
      ["placeholder-text", "Vite + React"],
      ["low-contrast", "#faint"],
      ["low-contrast", "its placeholder has contrast"],
      ["never-shown", "#hidden"],
      ["broken-image", "Bakery front"],
      ["font-missing", "Satoshi"],
      ["no-name", "#nameless"],
      ["placeholder-only", "#search"],
      ["small-target", "#tight"],
      ["focus-invisible", "#unfocusable"],
      ["text-truncated", "#ellipsis"],
      ["text-at-edge", "#flush"],
      ["hidden-sideways", "Status"],
      ["long-lines", "#long"],
      ["raw-data", "2026-03-18T02:51:09"],
      ["small-text", "#tiny"],
    ]);
  });

  it("stays silent on unusual patterns that are fine", async () => {
    const states = ["requests fail", "requests hang"].flatMap((state) => ["--state", state]);
    const reports = await Promise.all([
      reportOn("sound.html"),
      reportOn("sound.html", "--no-popups", "--widths", "390,1440", "--state", "click New job"),
      reportOn("sound.html", "--no-popups", "--widths", "1440", ...states),
    ]);
    for (const { code, findings } of reports) {
      assertFaults(findings, []);
      assert.equal(findings.length, 0, "with longer text");
      assert.equal(code, 0);
    }
  });

  it("notices what goes wrong when people use the page", async () => {
    const buttons = ["Save changes", "Clear filters", "Export", "Send the report", "Delete all runs", "Rename"];
    const states = buttons.flatMap((name) => ["--state", `click ${name}`]);
    const { findings } = await reportOn("clumsy.html", "--widths", "1440", ...states);
    assertFaults(findings, [
      ["focus-hidden", "again"],
      ["jumps", 'px down when <button#save> "Save changes" is clicked'],
      ["focus-dropped", "Clear filters"],
      ["focus-dropped", "closing it leaves the focus nowhere"],
      ["input-lost", "what was typed is gone"],
      ["focus-escapes", "Tab moves on to the page behind it"],
      ["escape-ignored", "Time zones"],
      ["message-over-control", 'lies on top of <button#save> "Save changes"'],
      ["dead-click", "Export"],
      ["unseen-error", "Pick a store first"],
      ["native-dialog", 'confirm("Are you sure?")'],
      ["dead-class", "bg-surface-2"],
      ["popup-over-trigger", "#zone"],
      ["text-cut-off", "Ho Chi Minh City"],
    ]);
  });

  it("does not call input lost when the page asks before closing", async () => {
    const dialogThat = (onCancel) => `
      <style>button, input { box-sizing: border-box; height: 44px; font-size: 16px; color: #222 }</style>
      <button onclick="dialog.showModal()">Rename</button>
      <dialog id="dialog" aria-label="Rename" oncancel="${onCancel}">
        <form method="dialog"><label>New name <input id="field"></label> <button>Cancel</button> <button>Save</button></form>
      </dialog>`;
    const report = (onCancel) =>
      reportOn(pageWith(dialogThat(onCancel)), "--widths", "1440", "--no-popups", "--state", "click Rename");
    const [forgets, asks, refuses] = await Promise.all([
      report("field.value = ''"),
      report("confirm('Discard it?'); field.value = ''"),
      report("event.preventDefault()"),
    ]);
    assertFaults(forgets.findings, [["input-lost", "Rename"]]);
    assertFaults(asks.findings, [["native-dialog", "Discard it?"]]);
    assertFaults(refuses.findings, []);
  });

  it("blames a toast once, and a bar that stays for good for everything it hides", async () => {
    const box = "position: fixed; left: 0; padding: 40px; background: #fff; border: 1px solid #767676";
    const bar = `<div role="status" style="top: 0; ${box}">You are offline, so nothing here can be saved</div>`;
    const button = (name, action = "") =>
      `<button style="height: 44px; font-size: 16px; color: #222" ${action}>${name}</button>`;
    const showBar =
      "onclick=\"document.querySelector('template').replaceWith(document.querySelector('template').content)\"";
    const buttons = `<div style="height: 120px">${button("Archive")}</div>`;
    const [passing, lasting] = await Promise.all([
      reportOn(
        pageWith(`${buttons}${button("Save", showBar)}<template>${bar}</template>`),
        "--widths",
        "1440",
        "--state",
        "click Save",
      ),
      reportOn(pageWith(`${buttons}${bar}`), "--widths", "1440"),
    ]);
    assertFaults(passing.findings, [["message-over-control", 'lies on top of <button> "Archive"']]);
    assertFaults(lasting.findings, [
      ["covered", 'hidden behind <div[status]> "You are offline'],
      ["focus-hidden", "Archive"],
    ]);
  });

  it("opens closed menus and lists by itself, unless told not to", async () => {
    const [explored, plain] = await Promise.all([
      reportOn("clumsy.html", "--widths", "390,768,1440"),
      reportOn("clumsy.html", "--widths", "1440", "--no-popups"),
    ]);
    assert.deepEqual(
      explored.popups.map(({ name }) => name),
      ['with "Time zone" open, 390px', 'with "Time zone" open, 1440px'],
    );
    assert.deepEqual(plain.popups, []);
    assert.equal(
      plain.findings.some(({ check }) => check === "popup-over-trigger"),
      false,
    );
  });

  it("shows what people see when data is slow or fails to load", async () => {
    const states = ["--state", "requests hang", "--state", "requests fail"];
    const [silent, without] = await Promise.all([
      reportOn("waiting.html", "--widths", "1440", ...states),
      reportOn("broken.html", "--widths", "1440", "--state", "requests fail"),
    ]);
    assertFaults(silent.findings, [
      ["stuck", "is blank while its requests run"],
      ["stuck", "still shows that it is loading after its requests failed"],
    ]);
    assert.match(without.notes.join("\n"), /sends no data requests/);
  });

  it("asks for a viewport tag that allows zooming", async () => {
    const reportWith = (tag) => reportOn(pageWith("<p>Two runs</p>", tag), "--widths", "1440");
    const [none, locked] = await Promise.all([
      reportWith(""),
      reportWith('<meta name="viewport" content="width=device-width, maximum-scale=1">'),
    ]);
    assertFaults(none.findings, [["no-viewport", "shrunken desktop page"]]);
    assertFaults(locked.findings, [["no-viewport", "stops people from zooming in"]]);
  });

  it("finds content that overflow:hidden takes away instead of letting people scroll to it", async () => {
    const wide = '<p style="width: 700px">Builds that wait for someone to look at them and to send them to a store</p>';
    const row = ["Name", "Store", "Status"].map((text) => `<div style="flex: 0 0 390px">${text}</div>`).join("");
    const open = `<button onclick="document.querySelector('[role=menu]').hidden = false">More</button>`;
    const menu =
      '<div hidden role="menu" style="position: absolute; top: 40px; width: 160px; height: 200px">Rename</div>';
    const [page, panel, popup] = await Promise.all([
      reportOn(pageWith(`<style>html, body { overflow-x: hidden }</style>${wide}`), "--widths", "390"),
      reportOn(
        pageWith(`<div style="overflow: hidden"><div style="display: flex">${row}</div></div>`),
        "--widths",
        "390",
      ),
      reportOn(
        pageWith(`<div style="overflow: hidden; position: relative; height: 90px">${open}${menu}</div>`),
        "--widths",
        "390",
        "--state",
        "click More",
      ),
    ]);
    assertFaults(page.findings, [["text-cut-off", "Builds that wait"]]);
    assertFaults(panel.findings, [["out-of-reach", "2 pieces of text lie to the right of the edge"]]);
    assertFaults(popup.findings, [
      ["popup-cut", "150px of it is hidden by"],
      ["escape-ignored", "Rename"],
      ["small-touch-target", "More"],
    ]);
  });

  it("uses a browser that is already open and leaves it as it was", async () => {
    const profile = claimProfile();
    const flags = ["--headless=new", "--no-sandbox", "--remote-debugging-port=0", `--user-data-dir=${profile.folder}`];
    const child = spawn(findBrowser(), [...flags, "about:blank"], { stdio: ["ignore", "ignore", "pipe"] });
    const closed = new Promise((resolve) => child.once("close", resolve));
    try {
      const host = await new Promise((resolve, reject) => {
        let output = "";
        child.stderr.on("data", (chunk) => {
          output += chunk;
          const address = /DevTools listening on ws:\/\/([^/]+)/.exec(output);
          if (address) resolve(address[1]);
        });
        child.once("close", () => reject(new Error(output)));
      });
      const openTabs = async () => (await (await fetch(`http://${host}/json/list`)).json()).map(({ url }) => url);
      const link =
        '<a href="about:blank#new" target="_blank" style="display: block; padding: 12px; color: #00c">Handbook</a>';
      const page = pageWith(`<p style="color: #aaa">Two runs</p>${link}`);
      const options = ["--widths", "390", "--json", "--state", "click Handbook"];
      const { code, stdout, stderr } = await checkUi(page, "--cdp", host, ...options);
      assert.equal(stderr, "");
      assert.equal(code, 1);
      assertFaults(JSON.parse(stdout).findings, [["low-contrast", "Two runs"]]);
      assert.deepEqual(await openTabs(), ["about:blank"]);
    } finally {
      child.kill();
      await closed;
      profile.release();
    }
  });

  it("gives up on a page that hangs", async () => {
    const browser = await launch({ patience: 1000 });
    try {
      const page = await openPage(browser, { width: 1440, height: 900 });
      const isInLoop = page.evaluate(() => {
        for (;;);
      });
      await assert.rejects(isInLoop, /did not answer within 1 second/);
    } finally {
      await browser.close();
    }
  });

  it("counts the habits of generated pages", async () => {
    const { look } = await reportOn("generated.html", "--widths", "1440");
    const habits = look.habits.join("\n");
    for (const expected of [
      /7 rounded boxes, nested 2 deep/,
      /1 row of number tiles/,
      /1 row of identical heading-and-text cards/,
      /4 pills: "Live", "Beta", "Stable"/,
      /2 icons in tinted squares/,
      /1 thick stripe/,
      /1 gradient/,
      /5 of 5 headings have a line of explanation/,
      /inside the heading "Ship your games faster"/,
      /3 small labels in capitals/,
      /2 buttons or links with an arrow/,
      /reach for first: Inter/,
      /tinted blue \(#f3f5f9\)/,
      /violet accent \(#5b3df5\)/,
    ]) {
      assert.match(habits, expected);
    }
  });

  it("saves a screenshot of every width and state", async () => {
    const { shots } = await reportOn("clumsy.html", "--widths", "390,1440", "--state", "click Export", "--dark");
    for (const view of ["1-page", "2-click-export"].flatMap((state) => [`${state}-390`, `${state}-1440`])) {
      for (const name of [view, `${view}-dark`]) {
        const files = shots.filter((shot) => new RegExp(`/${name}(-\\d)?\\.png$`).test(shot));
        assert.ok(files.length > 0, name);
        assert.ok(files.every((file) => fs.statSync(file).size > 1000));
      }
    }
  });

  it("stays silent on more things that are fine", async () => {
    const picture = "data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' width='200' height='100'/>";
    const page = pageWith(`
      <style>button { height: 44px; font-size: 16px; color: #222 } h3 { margin: 0 } main { height: 1600px }</style>
      <main>
        <div><h3>Total revenue</h3><svg width="40" height="40"><text y="20">up</text></svg></div>
        <svg width="80" height="80"><a href="#x" aria-label="Belgium"><rect width="80" height="80"/></a></svg>
        <div id="host"></div>
        <button popovertarget="menu" aria-haspopup="menu">More</button><div id="menu" popover style="padding: 12px">Rename the run</div>
        <h3>Todo</h3>
        <p>1.250.000 ₫, 12.500 €</p>
        <p style="font-family: Arial, 'Noto Sans CJK SC'">登录 GitHub 账号</p>
        <img alt="Bakery" src="${picture}" width="100" height="50" style="padding: 8px; border: 1px solid; box-sizing: content-box">
      </main>
      <section style="position: relative; height: 300px">
        <img alt="" src="${picture}" style="position: absolute; inset: 0; width: 100%; height: 100%; object-fit: cover">
        <h2 style="position: relative; color: #fff">On the photo</h2>
      </section>
      <script>host.attachShadow({ mode: "open" }).innerHTML = "<button style='height:44px' aria-expanded=false onclick='this.ariaExpanded = true'>Menu</button>"</script>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, []);
  });

  it("checks the page behind a menu or cookie bar that is always there", async () => {
    const bar = (role) => `
      <div role="${role}" aria-label="Cookies" style="position: fixed; left: 0; bottom: 0; padding: 20px">Cookies are used here</div>`;
    const page = (role) => pageWith(`<p style="color: #ccc">Started by undefined</p>${bar(role)}`);
    const reports = await Promise.all(["menu", "dialog"].map((role) => reportOn(page(role), "--widths", "1440")));
    for (const { findings } of reports) {
      assertFaults(findings, [
        ["low-contrast", "Started by"],
        ["broken-value", "Started by undefined"],
      ]);
    }
  });

  it("notices when Tab leaves a dialog at the end of the document", async () => {
    const page = pageWith(`
      <style>button { height: 44px; font-size: 16px; color: #222 }</style>
      <button onclick="box.hidden = false; cancel.focus()">Rename</button>
      <div id="box" hidden role="dialog" aria-modal="true" aria-label="Rename the run"
        style="position: fixed; top: 200px; left: 200px; padding: 40px; background: #fff"><button id="cancel">Cancel</button></div>
      <script>onkeydown = (event) => { if (event.key === "Escape") { box.hidden = true; document.querySelector("button").focus() } }</script>`);
    const { findings } = await reportOn(page, "--widths", "1440", "--state", "click Rename");
    assertFaults(findings, [["focus-escapes", "Tab moves on"]]);
  });

  it("knows how a button looks that has the focus from the start", async () => {
    const page = (style) =>
      pageWith(`
      <style>button { height: 44px; font-size: 16px; color: #222 } ${style}</style>
      <button onclick="box.showModal()">Discard</button>
      <dialog id="box" aria-label="Discard the job?"><form method="dialog"><button id="keep">Keep editing</button> <button>Discard it</button></form></dialog>`);
    const steps = ["--widths", "1440", "--state", "press Tab; press Enter"];
    const [visible, invisible] = await Promise.all([
      reportOn(page(""), ...steps),
      reportOn(page("#keep { outline: none }"), ...steps),
    ]);
    assertFaults(visible.findings, []);
    assertFaults(invisible.findings, [["focus-invisible", "Keep editing"]]);
  });

  it("keeps the report when a step works at some widths only", async () => {
    const page = pageWith(`
      <style>button { height: 44px; font-size: 16px; color: #222 } @media (min-width: 640px) { button { display: none } }</style>
      <p style="color: #aaa">Two runs</p><button onclick="this.after('Opened')">Menu</button>`);
    const { findings, notes } = await reportOn(page, "--widths", "390,1440", "--state", "click Menu");
    assert.ok(notes.every((note) => typeof note === "string"));
    assert.match(notes.join("\n"), /after "click Menu" was not checked at 1440px: Nothing on the page matches "Menu"/);
    assert.ok(findings.some(({ check }) => check === "low-contrast"));
  });

  it("gives every popup its own screenshot", async () => {
    const button = `<button aria-expanded="false" onclick="this.ariaExpanded = true; this.after('More')">Show more</button>`;
    const page = pageWith(`<style>button { height: 44px; font-size: 16px; color: #222 }</style>${button.repeat(3)}`);
    const { popups } = await reportOn(page, "--widths", "390,1440");
    const shots = popups.flatMap((popup) => popup.shots);
    assert.equal(shots.length, 6);
    assert.equal(new Set(shots).size, 6);
    assert.ok(shots.every((shot) => fs.existsSync(shot)));
  });

  it("changes from failing to hanging requests on the way", async () => {
    const page = pageWith(`
      <style>button { height: 44px; font-size: 16px; color: #222 }</style>
      <button onclick="seen.textContent = 'waiting'; fetch('/runs').then((r) => (seen.textContent = 'got ' + r.status))">Load</button>
      <p id="seen">nothing</p>`);
    const steps = "requests fail; click Load; wait got 500; requests hang; click Load; wait 300; wait waiting";
    const { code, stderr } = await checkUi(page, "--widths", "1440", "--state", steps);
    assert.equal(stderr, "");
    assert.ok(code < 2);
  });

  it("does not take a sticky bar for something that jumps", async () => {
    const page = pageWith(`
      <style>button { height: 44px; font-size: 16px; color: #222 } body { padding-top: 0 }</style>
      <div style="height: 40px">Two runs</div>
      <header style="position: sticky; top: 0; background: #fff"><button onclick="this.after('Saved')">Save</button></header>
      <div style="height: 3000px"></div>
      <button onclick="window.scrollBy({ top: -27, behavior: 'instant' })">Back up</button>`);
    const { findings } = await reportOn(page, "--widths", "1440", "--state", "click Back up");
    assertFaults(findings, []);
  });

  it("clicks a link that wraps, and accepts one that opens a tab", async () => {
    const page = pageWith(`
      <p style="width: 150px; line-height: 3">See the <a href="#long" style="color: #00c">very long name of a run</a> today</p>
      <p><a href="about:blank" target="_blank" style="display: inline-block; padding: 12px; color: #00c">Handbook</a></p>`);
    const states = ["--state", "click very long name of a run", "--state", "click Handbook"];
    const { findings } = await reportOn(page, "--widths", "1440", ...states);
    assertFaults(findings, []);
  });

  it("fills every kind of field by its label", async () => {
    const page = pageWith(`
      <form oninput="seen.textContent = [name.value, store.value, day.value, notes.value, reply.textContent].join('/')">
        <label for="name">Name</label> <input id="name" value="old">
        <label for="store">Store</label>
        <select id="store"><option value="apple">App Store</option><option value="google">Google Play</option></select>
        <label for="day">Day</label> <input id="day" type="date">
        <label>Notes <textarea id="notes">old</textarea></label>
        <div id="reply" contenteditable aria-label="Reply" role="textbox">old</div>
      </form>
      <p id="seen"></p>`);
    const fields =
      "fill Name = Ana; fill Store = Google Play; fill Day = 2026-12-28; fill Notes = a = b; fill Reply = Hi";
    const steps = `${fields}; wait Ana/google/2026-12-28/a = b/Hi`;
    const [filled, wrong] = await Promise.all([
      checkUi(page, "--widths", "1440", "--no-popups", "--state", steps),
      checkUi(page, "--widths", "1440", "--no-popups", "--state", "fill Price = 3"),
    ]);
    assert.equal(filled.stderr, "");
    assert.match(wrong.stderr, /No field on the page matches "Price". Visible fields: Name \| Store \| Day \| Notes/);
  });

  it("notices a page that jumps while it loads", async () => {
    const page = pageWith(`
      <main>${"<p>Nightly build of the puzzle game</p>".repeat(12)}</main>
      <script>setTimeout(() => document.querySelector("main").insertAdjacentHTML("afterbegin", '<div style="height: 400px"></div>'), 200)</script>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["layout-shift", "moves while the page loads"]]);
  });
  it("finds a floating box that is partly off the screen", async () => {
    const page = pageWith(`
      <p>Two runs</p>
      <div style="position: fixed; right: 40px; bottom: -60px; padding: 24px; background: #fff; border: 1px solid #767676">Three changes are not saved</div>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["outside-screen", "is outside the screen"]]);
  });
  it("finds controls that only appear on hover, and focus that goes to one nobody can see", async () => {
    const page = pageWith(`
      <style>button { height: 44px; font-size: 16px; color: #222; opacity: 0 } div:hover button, #copy:focus-visible { opacity: 1 }</style>
      <div>Nightly <button id="copy">Copy</button></div>
      <p>Hourly</p><button id="archive" style="opacity: 0">Archive</button>`);
    const [phone, desktop] = [
      await reportOn(page, "--widths", "390", "--no-popups"),
      await reportOn(page, "--widths", "1440", "--no-popups"),
    ];
    assertFaults(phone.findings, [
      ["never-shown", "only appears on hover"],
      ["focus-lost", "Archive"],
    ]);
    assertFaults(desktop.findings, [["focus-lost", "Archive"]]);
  });
  it("notices when most of the text is small", async () => {
    const text = "The nightly build waits for a machine that is free. ".repeat(5);
    const { findings } = await reportOn(
      pageWith(`<p style="font-size: 13px; width: 500px">${text}</p>`),
      "--widths",
      "1440",
    );
    assertFaults(findings, [["mostly-small", "100% of the text"]]);
  });
  it("finds letters that the font does not have", async () => {
    const page = pageWith(`
      <style>
        @font-face { font-family: Plain; src: local("Arial"), local("Liberation Sans"), local("DejaVu Sans"); unicode-range: U+20-7E }
        p { font-family: Plain, serif }
      </style>
      <p>Weekly report</p><p>Báo cáo hằng tuần</p>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["letters-missing", "Báo cáo hằng tuần"]]);
  });
  it("asks for 4.5:1 on ordinary text and 3:1 on large text", async () => {
    const page = pageWith(`
      <p style="color: #888">Two runs are waiting</p>
      <p style="color: #888; font-size: 24px">Nightly builds</p>
      <p style="color: #767676">One run is done</p>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["low-contrast", '"Two runs are waiting": contrast 3.5:1, needs 4.5:1']]);
  });
  it("checks the dark colours too when asked", async () => {
    const page = pageWith(`
      <style>@media (prefers-color-scheme: dark) { body { background: #111; color: #333 } }</style><p>Two runs</p>`);
    const { findings } = await reportOn(page, "--widths", "1440", "--dark");
    assertFaults(findings, [["low-contrast", "Two runs"]]);
    assert.deepEqual(findings[0].places, ["page at 1440px in dark"]);
  });
  it("finds what gives way to longer text", async () => {
    const page = pageWith(
      `<p style="width: 110px; height: 24px; padding: 4px 8px; overflow: hidden">Nightly build</p>`,
    );
    const { code, findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, []);
    assert.deepEqual(
      findings.map(({ check, isStretched }) => [check, isStretched]),
      [["text-cut-off", true]],
    );
    assert.equal(code, 1);
  });
  it("exits with 0 when there are only things to judge", async () => {
    const { code, findings } = await reportOn(pageWith(`<p style="font-size: 11px">Two runs</p>`), "--widths", "1440");
    assertFaults(findings, [["small-text", "11.0px"]]);
    assert.equal(code, 0);
  });
  it("finds text cut through its middle and a button that sits off its row", async () => {
    const button = (name, style = "") =>
      `<button style="height: 44px; font-size: 16px; color: #222; ${style}">${name}</button>`;
    const page = pageWith(`
      <p style="height: 10px; overflow: hidden">Two runs are waiting</p>
      <div>${button("Save")} ${button("Cancel", "position: relative; top: 6px")}</div>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [
      ["text-cut-off", "Two runs are waiting"],
      ["uneven-row", "off the middle"],
    ]);
  });
  it("finds fields that a longer label or a hint pushes out of line", async () => {
    const field = (id, label, hint = "") => `<div><label for="${id}">${label}</label>${hint}<input id="${id}"></div>`;
    const row = (...fields) => `<div class="row">${fields.join("")}</div>`;
    const form = (style, ...rows) =>
      pageWith(`<style>
        .row { display: grid; grid-template-columns: 200px 200px; gap: 0 16px; margin-bottom: 24px }
        label, small { display: block; font-size: 16px }
        input { box-sizing: border-box; width: 100%; height: 44px; font-size: 16px; color: #222 }
        ${style}</style>${rows.join("")}`);
    const long = "Password (leave empty to keep the current one)";
    const uneven = form(
      "",
      row(field("user", "Username"), field("password", long)),
      row(
        field("host", "Host", "<small>Name or address. The port is optional and is 22 without one</small>"),
        field("port", "Port"),
      ),
    );
    const even = form(
      ".row > div { display: grid; grid-row: span 2; grid-template-rows: subgrid }",
      row(field("user", "Username"), field("password", long)),
      row(field("host", "Host"), field("port", "Port")),
    );
    const [bad, good] = await Promise.all([uneven, even].map((page) => reportOn(page, "--widths", "1440")));
    assertFaults(bad.findings, [["uneven-fields", "<input#password>"]]);
    assert.equal(bad.findings.find(({ check }) => check === "uneven-fields").count, 2);
    assertFaults(good.findings, []);
    assert.equal(good.findings.length, 0, "with longer text");
  });
  it("compares the visible boxes of fields, not the inputs inside them", async () => {
    const page = pageWith(`<style>
      .row { display: flex; gap: 16px } label { display: block }
      input, .box { box-sizing: border-box; width: 200px; height: 44px; font-size: 16px; color: #222; border: 1px solid #767676 }
      .box { display: flex; align-items: center; padding: 0 12px } .box input { height: 24px; border: 0; min-width: 0 }
      </style><div class="row"><div><label for="name">Name</label><input id="name"></div>
      <div><label for="price">Price</label><div class="box">EUR&nbsp;<input id="price"></div></div></div>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assert.deepEqual(
      findings.filter(({ check }) => check === "uneven-fields"),
      [],
    );
  });
  it("leaves tags and buttons that repeat within a row alone", async () => {
    const tags = (...names) =>
      `<article><div>${names.map((name) => `<a href="#${name}">${name}</a> `).join("")}</div></article>`;
    const slots = `<li><div>${"<button>Book</button> ".repeat(3)}</div></li>`;
    const page = pageWith(`<style>button { height: 44px; font-size: 16px; color: #222 }</style>
      ${tags("styles", "markup")}${tags("scripts", "styles")}${tags("styles")}<ul>${slots}${slots}</ul>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assert.deepEqual(
      findings.filter(({ check }) => check === "uneven-actions"),
      [],
    );
  });
  it("tells the description in a card header from an empty state and a page that presents something", async () => {
    const table = "<table><tr><td>Opening hours</td></tr></table>";
    const card = `<div class="card-header"><h2>Drafts</h2><p>Articles that nobody can see yet.</p></div>${table}`;
    const empty = `${table}<section><h2>Drafts</h2><p>Write your first draft to see it.</p>
      <div><button style="height: 44px; font-size: 16px; color: #222">New draft</button></div></section>`;
    const alert = `<h1>Content</h1><p role="alert">Could not load any of the pages.</p>${table}`;
    const landing = `<h1>Harbor</h1><p>Pages and articles for every web shop.</p><div style="height: 1200px"></div>
      <label>Name <input></label><label>Shop <input></label>`;
    const [described, ...others] = await Promise.all(
      [card, empty, alert, landing].map((markup) => reportOn(pageWith(markup), "--widths", "1440")),
    );
    const explained = ({ findings }) => findings.filter(({ check }) => check === "explained-heading").length;
    assert.equal(explained(described), 1);
    assert.deepEqual(others.map(explained), [0, 0, 0]);
  });
  it("finds an action that moves from row to row", async () => {
    const list = (style, ...rows) => {
      const items = rows.map(
        ([name, ...actions]) =>
          `<tr><td>${name}</td><td><div class="actions">${actions.map((action) => (action ? `<button>${action}</button>` : "<span></span>")).join("")}</div></td></tr>`,
      );
      return pageWith(`<style>
        table { width: 700px }
        button { height: 44px; padding: 0 12px; font-size: 16px; color: #222 }
        .actions { ${style} }</style><table>${items.join("")}</table>`);
    };
    const rows = [
      ["An", "Change role", "Deactivate"],
      ["Binh", "Change role", "Withdraw"],
      ["Chi", "", "Reactivate"],
      ["Dung", "Change role", "Deactivate"],
    ];
    const loose = list("display: flex; gap: 8px; justify-content: end", ...rows);
    const columns = list("display: grid; grid-template-columns: 130px 120px; gap: 8px; justify-content: end", ...rows);
    const inline = pageWith(`<style>button { height: 44px; font-size: 16px; color: #222 }</style>
      <ul><li>Harbor <button>Retry</button></li><li>Harbor Match <button>Retry</button></li></ul>`);
    const [bad, ...good] = await Promise.all(
      [loose, columns, inline].map((page) => reportOn(page, "--widths", "1440")),
    );
    assertFaults(bad.findings, [["uneven-actions", '"Change role" sits']]);
    for (const { findings } of good) assertFaults(findings, []);
  });
  it("questions a line that explains the heading, but only on a screen people work with", async () => {
    const heading = "<h1>Content</h1><p>Pages and articles of the web shop.</p>";
    const table = "<table><tr><td>Opening hours</td></tr></table>";
    const section = (line, rest = "") => `${table}<section><h2>Drafts</h2><p>${line}</p>${rest}</section>`;
    const [list, introduction, count, explained, failed] = await Promise.all(
      [
        heading + table,
        heading,
        `<h1>Content</h1><p>There are 12 pages in the web shop.</p>${table}`,
        section("Articles that nobody can see yet.", table),
        section("Could not load the drafts. Try again later."),
      ].map((markup) => reportOn(pageWith(markup), "--widths", "1440")),
    );
    assertFaults(list.findings, [["explained-heading", 'under the heading "Content"']]);
    assert.equal(list.code, 0);
    assertFaults(introduction.findings, []);
    assertFaults(count.findings, []);
    assertFaults(explained.findings, [["explained-heading", 'under the heading "Drafts"']]);
    assertFaults(failed.findings, []);
  });
  it("measures how far a field sits below its neighbour, whatever kind of field it is", async () => {
    const page = pageWith(`<style>
      .row { display: grid; grid-template-columns: 200px 200px; gap: 16px; margin-bottom: 24px }
      label, .name { display: block }
      input, select, button { box-sizing: border-box; width: 100%; height: 44px; font-size: 16px; color: #222 }
      .low { margin-top: 10px }</style>
      <div class="row"><div><label for="name">Name</label><input id="name"></div>
        <div><label for="zone">Zone</label><select id="zone" class="low"><option>Hanoi</option></select></div></div>
      <div class="row"><div><label for="city">City</label><input id="city" class="low"></div>
        <div><span id="role-name" class="name">Role</span>
          <button id="role" role="combobox" aria-expanded="false" aria-labelledby="role-name">Editor</button></div></div>`);
    const { code, findings } = await reportOn(page, "--widths", "1440", "--no-popups");
    const uneven = findings.filter(({ check }) => check === "uneven-fields");
    assert.deepEqual(uneven.map(({ where, detail }) => `${where} ${detail.split(",")[0]}`).sort(), [
      '<input#city> "City" sits 10px lower than <button#role> "Role" beside it',
      '<select#zone> "Zone" sits 10px lower than <input#name> "Name" beside it',
    ]);
    assert.equal(code, 1);
  });
  it("compares only fields that stand next to each other under their labels", async () => {
    const field = (id, style = "") => `<div><label for="${id}">Name</label><input id="${id}" style="${style}"></div>`;
    const pages = [
      `<div class="row" style="gap: 600px">${field("first")}${field("second", "margin-top: 10px")}</div>`,
      `<div class="row">${field("first")}${field("second", "margin-top: 12px; width: 20px; height: 20px").replace("<input", '<input type="checkbox"')}</div>`,
      `<div class="row beside">${field("first")}${field("second", "height: 24px")}</div>`,
      `<style>@keyframes drop { from, to { transform: translateY(20px) } }</style>
        <div class="row">${field("first")}${field("second", "animation: drop 1s infinite")}</div>`,
    ].map((markup) =>
      pageWith(`<style>
        .row { display: flex; gap: 16px } label { display: block }
        input { box-sizing: border-box; width: 200px; height: 44px; font-size: 16px; color: #222 }
        .beside > div { display: flex; align-items: center } .beside label { width: 20px; overflow-wrap: anywhere }
        </style>${markup}`),
    );
    const reports = await Promise.all(pages.map((page) => reportOn(page, "--widths", "1440")));
    const uneven = ({ findings }) => findings.filter((finding) => finding.check === "uneven-fields");
    assert.deepEqual(reports.map(uneven), [[], [], [], []]);
  });
  it("still finds a button that sits off the row of fields that are uneven themselves", async () => {
    const page = pageWith(`<style>
      .row { display: flex; gap: 16px } label { display: block }
      input, button { box-sizing: border-box; height: 44px; font-size: 16px; color: #222 }</style>
      <div class="row"><div><label for="user">User</label><input id="user"></div>
      <div><label for="host">Host</label><input id="host" style="margin-top: 10px"></div><button style="margin-top: 36px">Connect</button></div>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [
      ["uneven-fields", "<input#host>"],
      ["uneven-row", 'off the middle of <button> "Connect"'],
    ]);
  });
  it("finds fields that only longer labels push out of line", async () => {
    const page = pageWith(`<style>
      .row { display: grid; grid-template-columns: 160px 160px; gap: 16px } label { display: block }
      input { box-sizing: border-box; width: 100%; height: 44px; font-size: 16px; color: #222 }</style>
      <div class="row"><div><label for="name">Name</label><input id="name"></div>
      <div><label for="contact">Contact address</label><input id="contact"></div></div>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, []);
    assert.deepEqual(
      findings.map(({ check, isStretched }) => [check, isStretched]),
      [["uneven-fields", true]],
    );
  });
  it("names the one row whose action is out of place, in any kind of list", async () => {
    const button = (row, name) => `<button id="${name.toLowerCase()}-${row}">${name}</button>`;
    const actions = (row, names) => `<div class="actions">${names.map((name) => button(row, name)).join("")}</div>`;
    const rows = [["Delete"], ["Edit", "Delete"], ["Edit", "Delete"]];
    const pageOf = (open, close) =>
      pageWith(`<style>.actions { display: flex; gap: 8px } button { height: 44px; font-size: 16px; color: #222 }</style>
        <div>${rows.map((names, row) => `${open}<p>Run ${row}</p>${actions(row, names)}${close}`).join("")}</div>`);
    const pages = [
      ["<li>", "</li>"],
      ["<article>", "</article>"],
      ['<div role="listitem">', "</div>"],
    ].map(([open, close]) => pageOf(open, close));
    const reports = await Promise.all(pages.map((page) => reportOn(page, "--widths", "1440")));
    for (const { code, findings } of reports) {
      assertFaults(findings, [["uneven-actions", '<button#delete-0> "Delete"']]);
      assert.equal(code, 1);
    }
  });
  it("compares an action only with the same action of rows on the same level", async () => {
    const styles = `<style>
      ul { margin: 0; padding: 0; width: 600px; list-style: none } .actions { display: flex; gap: 8px; justify-content: end }
      button { height: 44px; font-size: 16px; color: #222 }</style>`;
    const actions = (...names) =>
      `<div class="actions">${names.map((name) => `<button>${name}</button>`).join("")}</div>`;
    const pages = [
      `<ul>${["Harbor", "Harbor Match"].map((name) => `<li><p><button>Pin</button> ${name} <button>Retry</button></p></li>`).join("")}</ul>`,
      `<ul><li>Harbor ${actions("Edit")}</li>
        <li>Match ${actions("Archive")}<ul><li>Level one ${actions("Edit", "Withdraw")}</li></ul></li></ul>`,
    ].map((markup) => pageWith(styles + markup));
    const reports = await Promise.all(pages.map((page) => reportOn(page, "--widths", "1440")));
    const uneven = ({ findings }) => findings.filter((finding) => finding.check === "uneven-actions");
    assert.deepEqual(reports.map(uneven), [[], []]);
  });
  it("questions explanations on forms too, and leaves the titles of items and dialogs alone", async () => {
    const line = "<p>Pages and articles of the web shop.</p>";
    const table = "<table><tr><td>Opening hours</td></tr></table>";
    const fields = (count) => "<label>Name <input></label> ".repeat(count);
    const items = `${table}<ul><li><h2>Harbor</h2>${line}<p>Open</p></li></ul>
      <div><h2><a href="#harbor">Harbor</a></h2>${line}<p>Open</p></div>`;
    const dialog = `${table}<button onclick="dialog.showModal()">Invite</button>
      <dialog id="dialog" aria-label="Invite"><h2>Invite</h2>${line}${fields(2)}<button>Send</button></dialog>`;
    const explained = async (markup, ...args) => {
      const { findings } = await reportOn(pageWith(markup), "--widths", "1440", ...args);
      return findings.filter(({ check }) => check === "explained-heading").length;
    };
    const counts = await Promise.all([
      explained(`<h1>Content</h1>${line}${fields(2)}`),
      explained(`${table}<div><h1>Content</h1>${line}</div>`),
      explained(`<h1>Content</h1>${line}${fields(1)}`),
      explained(items),
      explained(dialog, "--state", "click Invite"),
    ]);
    assert.deepEqual(counts, [1, 1, 0, 0, 0]);
  });
  it("finds uneven underlined fields inside one bordered bar", async () => {
    const page = pageWith(`<style>
      .bar { display: flex; gap: 16px; width: 432px; border: 1px solid #767676 } label { display: block }
      input { box-sizing: border-box; width: 200px; height: 36px; border: 0; border-bottom: 1px solid #767676;
        font-size: 16px; color: #222; background: none }</style>
      <div class="bar"><div><label for="user">User</label><input id="user"></div>
      <div><label for="host">Host</label><input id="host" style="margin-top: 6px"></div></div>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assert.deepEqual(
      findings.filter(({ check }) => check === "uneven-fields").map(({ where }) => where),
      ['<input#host> "Host"'],
    );
  });
  it("questions a line above a chart, but not the one that tells what to type in a field", async () => {
    const table = "<table><tr><td>Opening hours</td></tr></table>";
    const section = (rest) =>
      `${table}<section><h2>Drafts</h2><p>Articles that nobody can see yet.</p>${rest}</section>`;
    const reports = await Promise.all(
      ['<canvas width="300" height="80"></canvas>', '<input aria-label="Draft name">'].map((rest) =>
        reportOn(pageWith(section(rest)), "--widths", "1440"),
      ),
    );
    const explained = ({ findings }) => findings.filter(({ check }) => check === "explained-heading").length;
    assert.deepEqual(reports.map(explained), [1, 0]);
  });
  it("questions a line that explains the heading inside a web component", async () => {
    const page = pageWith(`<table><tr><td>Opening hours</td></tr></table><div id="host"></div><script>
      host.attachShadow({ mode: "open" }).innerHTML =
        "<h1>Content</h1><p>Pages and articles of the web shop.</p>";</script>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["explained-heading", 'under the heading "Content"']]);
  });
  it("lines up a plain field with a tall box that has a toolbar", async () => {
    const page = pageWith(`<style>
      .row { display: grid; grid-template-columns: 300px 300px; gap: 16px } label { display: block }
      input { box-sizing: border-box; width: 100%; height: 44px; font-size: 16px; color: #222; border: 1px solid #767676 }
      .editor { border: 1px solid #767676 } .toolbar { height: 40px }
      textarea { box-sizing: border-box; width: 100%; height: 120px; border: 0; font-size: 16px }</style>
      <div class="row"><div><label for="title">Title</label><input id="title"></div>
      <div><label for="body">Body</label><div class="editor"><div class="toolbar"></div><textarea id="body"></textarea></div></div></div>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assert.deepEqual(
      findings.filter(({ check }) => check === "uneven-fields"),
      [],
    );
  });
  it("ignores uneven fields and actions in a closed panel", async () => {
    const row = (name) => `<li><div class="actions"><button>Edit</button><button>${name}</button></div></li>`;
    const page = pageWith(`<style>
      .closed { height: 0; overflow: hidden } .row, .actions { display: flex; gap: 16px; justify-content: end }
      label { display: block } input, button { height: 44px; font-size: 16px; color: #222 }</style><div class="closed">
      <div class="row"><div><label for="user">User</label><input id="user"></div>
      <div><label for="host">Host</label><input id="host" style="margin-top: 10px"></div></div>
      <ul>${row("Withdraw")}${row("Deactivate the account")}</ul></div>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assert.deepEqual(
      findings.filter(({ check }) => check.startsWith("uneven-")),
      [],
    );
  });
  it("names what makes the page too wide, each cause with its own width", async () => {
    const label =
      '<span style="position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0, 0, 0, 0)">Actions</span>';
    const table = (style) => `<div id="scroller" style="overflow-x: auto; ${style}"><table><tr>
      <th style="min-width: 600px">Store</th><th style="min-width: 80px">${label}</th></tr></table></div>`;
    const tabs = `<nav style="display: flex">${["Builds", "Products", "Review", "Access"].map((name) => `<b style="flex: 0 0 110px">${name}</b>`).join("")}</nav>`;
    const toasts =
      '<div id="toasts" style="position: fixed; left: 12px; right: 12px; bottom: 12px; height: 10px"></div>';
    const box = '<div id="box" style="width: 700px"><p>Builds that wait</p><p>Builds that run</p></div>';
    const [both, held, boxed] = await Promise.all(
      [table("") + tabs + toasts, table("position: relative") + toasts, box + toasts].map((markup) =>
        reportOn(pageWith(markup), "--widths", "390"),
      ),
    );
    const causes = ({ findings }) =>
      findings
        .filter(({ check, isStretched }) => check === "page-too-wide" && !isStretched)
        .map(({ where, detail }) => `${where} ${detail}`);
    assert.equal(causes(both).length, 2);
    assert.match(causes(both).join("\n"), /<span> "Actions" .*positioned past <div#scroller>.*position:relative/);
    assert.match(causes(both).join("\n"), /<b> "Access" the page is 66px wider/);
    assert.deepEqual(causes(held), []);
    assert.deepEqual(causes(boxed), [
      '<div#box> "Builds that wait Builds that run" the page is 326px wider than the screen because of this',
    ]);
  });
  it("leaves the page as it was after measuring its width", async () => {
    const style = "width: 900px; height: 60px; overflow: auto; color: #222; scroll-behavior: smooth";
    const page =
      pageWith(`<style>#plain { width: 800px } #faded { animation: fade 60s } #wheel { width: 700px; animation: fade 2s infinite }
      @keyframes fade { from { opacity: 0.9 } }</style>
      <div id="wide" style="${style}"><p id="inner" style="height: 400px; width: 1200px">Two runs</p></div>
      <p id="plain">Three runs</p><p id="faded">Four runs</p><p id="wheel">Five runs</p><script>
      wide.scrollTo({ top: 50, behavior: "instant" });
      Element.prototype.scrollIntoView = () => {};
      addEventListener("keydown", () => {
        if (wide.scrollTop !== 50) alert("scrolled away");
        if (wide.getAttribute("style") !== "${style}" || plain.getAttribute("style")) alert("style changed");
        if (getComputedStyle(inner).display !== "block") alert("still hidden");
        if (faded.getAnimations()[0]?.playState !== "running") alert("animation cut short");
      }, { once: true });</script>`);
    const { findings } = await reportOn(page, "--widths", "390");
    assert.ok(findings.some(({ check, where }) => check === "page-too-wide" && where.includes("#wide")));
    assert.deepEqual(
      findings.filter(({ check }) => check === "native-dialog").map(({ detail }) => detail),
      [],
    );
  });
  it("blames only the element that makes the page too wide, once for alike neighbours", async () => {
    const pages = [
      '<div id="outer" style="width: 600px"><div id="chart" style="width: 900px">Runs</div></div>',
      '<div id="scroller" style="width: 900px; overflow: auto"><div id="chart" style="width: 1200px">Runs</div></div>',
      `<div style="display: grid; grid-template-columns: max-content"><p id="follows">Runs</p>
        <div id="chart" style="width: 700px; height: 10px"></div><p id="follows-too">Runs</p></div>`,
      '<style>#chart { display: block !important; width: 900px }</style><div id="chart">Runs</div>',
      `<nav style="display: flex">${["Builds", "Products", "Review", "Access", "Drafts", "Hours"].map((name) => `<b style="flex: 0 0 110px">${name}</b>`).join("")}</nav>`,
    ];
    const reports = await Promise.all(pages.map((markup) => reportOn(pageWith(markup), "--widths", "390")));
    const wide = reports.map(({ findings }) =>
      findings.filter(({ check, isStretched }) => check === "page-too-wide" && !isStretched),
    );
    assert.deepEqual(
      wide.map((found) => found.map(({ where, count }) => `${where.replace(/ ".*/, "")} x${count}`)),
      [["<div#chart> x1"], ["<div#chart> x1"], ["<div#chart> x1"], ["<div#chart> x1"], ["<b> x1"]],
    );
    assert.doesNotMatch(wide[1][0].detail, /position:relative/);
  });
  it("says so when it runs out of time to look for what makes the page too wide", async () => {
    const { notes } = await reportOn(
      pageWith(
        `<div style="width: 900px">Runs</div><script>let now = 0; performance.now = () => (now += 4000);</script>`,
      ),
      "--widths",
      "390",
    );
    assert.ok(
      notes.some((note) => /not everything that makes it too wide was looked for/.test(note)),
      notes.join(" "),
    );
  });
  it("looks past the header for content, but not past a card or a heading of the same level", async () => {
    const table = "<table><tr><td>Opening hours</td></tr></table>";
    const line = "<p>Where and when builds are announced.</p>";
    const error = "<p>Could not load any of the drafts.</p>";
    const card = (content) => `<div style="border: 1px solid #767676; padding: 16px">${content}</div>`;
    const pages = [
      `<h2>Drafts</h2>${error}<h2>Runs</h2><p>Webhook</p>`,
      card(`<div><h2>Notifications</h2>${line}</div><div><p>Webhook</p><h2>Runs</h2></div>`),
      `<section><div><h2>Notifications</h2>${line}</div><p>Webhook</p></section>`,
      card(card(`<h2>Drafts</h2>${error}`) + "<p>Webhook</p>"),
      card(`<div><div role="heading" aria-level="2" style="font-size: 20px">Notifications</div>${line}</div>
        <div><div role="heading" aria-level="3">Runs</div><p>Webhook</p></div>`),
      `<style>body { border: 1px solid #767676 }</style><div><h2>Drafts</h2>${error}</div><p>Webhook</p>`,
      card(`<header>Beta<h2>Notifications</h2>${line}</header><p>Webhook</p>`),
    ];
    const reports = await Promise.all(pages.map((markup) => reportOn(pageWith(table + markup), "--widths", "1440")));
    const explained = ({ findings }) => findings.filter(({ check }) => check === "explained-heading").length;
    assert.deepEqual(reports.map(explained), [0, 1, 1, 0, 1, 0, 1]);
  });
  it("measures pages that forbid inline styles or animate display without breaking them", async () => {
    const faint = '<font color="#cccccc">Waiting for a free machine</font>';
    const pages = [
      `<meta http-equiv="Content-Security-Policy" content="style-src 'self'">
        <div id="wide">${faint}</div><script>wide.style.width = "900px"</script>`,
      `<style>#wide { width: 900px; transition: display 0.3s allow-discrete }</style><div id="wide">${faint}</div>`,
      `<style>#wide { width: 900px; animation: leave 0.3s 60s both } @keyframes leave { to { opacity: 0 } }</style>
        <div id="wide">${faint}</div>`,
      `<div style="transform: translateX(0)"><div id="wide" style="position: fixed; left: 0; width: 900px">${faint}</div></div>`,
    ];
    const reports = await Promise.all(pages.map((markup) => reportOn(pageWith(markup), "--widths", "390")));
    const seen = reports.map(({ findings, notes }) => {
      const own = findings.filter(({ isStretched }) => !isStretched);
      return {
        cause: own.find(({ check }) => check === "page-too-wide")?.where.replace(/ ".*/, ""),
        checks: own.map(({ check }) => check).sort(),
        isCutShort: notes.some((note) => /too wide was looked for/.test(note)),
      };
    });
    const both = ["low-contrast", "page-too-wide"];
    assert.deepEqual(
      seen,
      [both, both, ["page-too-wide"], both].map((checks) => ({ cause: "<div#wide>", checks, isCutShort: false })),
    );
  });
  it("puts a paused animation back where it was", async () => {
    const page = pageWith(`<style>@keyframes enter { from { opacity: 0.5 } }
      #wide { width: 900px; height: 20px; animation: enter 1s paused both }</style><div id="wide"></div><script>
      Element.prototype.scrollIntoView = () => {};
      addEventListener("keydown", () => {
        const [enter] = wide.getAnimations();
        if (enter?.playState !== "paused" || getComputedStyle(wide).opacity !== "0.5") alert("animation moved on");
      }, { once: true });</script>`);
    const { findings } = await reportOn(page, "--widths", "390");
    assert.ok(findings.some(({ check }) => check === "page-too-wide"));
    assert.ok(!findings.some(({ check }) => check === "native-dialog"));
  });
  it("names text that runs off the page, and the narrower block beside it", async () => {
    const page = pageWith(`<p id="text" style="white-space: nowrap">${"Builds that wait for a machine ".repeat(6)}</p>
      <div id="chart" style="width: 700px; height: 20px"></div>`);
    const { findings } = await reportOn(page, "--widths", "390");
    const wide = findings.filter(({ check, isStretched }) => check === "page-too-wide" && !isStretched);
    assert.deepEqual(wide.map(({ where }) => where.replace(/ ".*/, "")).sort(), ["<div#chart>", "<p#text>"]);
  });
  it("sees through dividers and hidden words around a card header", async () => {
    const table = "<table><tr><td>Opening hours</td></tr></table>";
    const hidden = '<span style="position: absolute; width: 1px; height: 1px; overflow: hidden">Section</span>';
    const divider = '<div style="height: 1px; background: #ccc"></div>';
    const card = (content) => `<div style="border: 1px solid #767676; padding: 16px">${content}</div>`;
    const pages = [
      card(`<div><h2>Drafts</h2><p>Could not load any of the drafts.</p></div>${divider}`),
      card(`<div><h2>Notifications</h2><p>Where and when builds are announced.</p>${hidden}</div><p>Webhook</p>`),
    ];
    const reports = await Promise.all(pages.map((markup) => reportOn(pageWith(table + markup), "--widths", "1440")));
    const explained = ({ findings }) => findings.filter(({ check }) => check === "explained-heading").length;
    assert.deepEqual(reports.map(explained), [0, 1]);
  });
  it("still checks what is inside the content it hid to measure the page", async () => {
    const faint = '<span style="color: #ccc">Waiting for a free machine</span>';
    const pages = [
      `<table style="display: block; width: 900px"><tr><td>${faint}</td></tr></table>`,
      `<style>@keyframes enter { from { opacity: 0 } } .enter { animation: enter 0.6s both; width: 900px }</style>
        <div class="enter">${faint}</div>`,
    ];
    const reports = await Promise.all(pages.map((markup) => reportOn(pageWith(markup), "--widths", "390")));
    for (const { findings } of reports) {
      const checks = findings.filter(({ isStretched }) => !isStretched).map(({ check }) => check);
      assert.ok(checks.includes("page-too-wide") && checks.includes("low-contrast"), checks.join(" "));
    }
  });
  it("names two unrelated blocks that are both too wide", async () => {
    const page = pageWith(`<div id="chart" style="width: 900px; height: 20px"></div><p>Two runs</p>
      <div id="map" style="width: 700px; height: 20px"></div>`);
    const { findings } = await reportOn(page, "--widths", "390");
    const wide = findings.find(({ check, isStretched }) => check === "page-too-wide" && !isStretched);
    assert.match(wide.where, /#chart/);
    assert.equal(wide.count, 2);
  });
  it("knows a card header by what it holds, whatever it is called", async () => {
    const table = "<table><tr><td>Opening hours</td></tr></table>";
    const line = "<p>Where and when builds are announced.</p>";
    const error = "<p>Could not load any of the drafts.</p>";
    const button = '<button style="height: 44px; font-size: 16px; color: #222">Add</button>';
    const card = (content) => `<div style="border: 1px solid #767676; padding: 16px">${content}</div>`;
    const pages = [
      card(`<div><h2>Notifications</h2>${line}</div><div><p>Webhook</p></div>`),
      card(`<div><div><h2>Notifications</h2>${line}</div>${button}</div><div><p>Webhook</p></div>`),
      card(`<h2>Drafts</h2>${error}`) + card("<p>Webhook</p>"),
      `<div><h2>Drafts</h2>${error}</div><div><h2>Runs</h2><p>Webhook</p></div>`,
      `<section><h2>Drafts</h2>${error}</section><p>Webhook</p>`,
      card(`<div><h2>Drafts</h2>${error}</div><div hidden>Webhook</div>`),
      `<div><h2>Drafts</h2>${error}</div><footer><p>Terms and privacy</p></footer>`,
      `<div><h2>Drafts</h2>${error}</div><div><h3>Runs</h3><p>Webhook</p></div>`,
      card(`<div data-slot="card-header"><div data-slot="card-title" style="font-size: 20px">Notifications</div>${line}</div>
        <div data-slot="card-content"><div data-slot="item-title">Webhook</div></div>`),
    ];
    const reports = await Promise.all(pages.map((markup) => reportOn(pageWith(table + markup), "--widths", "1440")));
    const explained = ({ findings }) => findings.filter(({ check }) => check === "explained-heading").length;
    assert.deepEqual(reports.map(explained), [1, 1, 0, 0, 0, 0, 0, 0, 1]);
  });
  it("photographs a tall page in readable pieces, side by side for a phone", async () => {
    const sizeOf = (file) => {
      const png = fs.readFileSync(file);
      return [png.readUInt32BE(16), png.readUInt32BE(20)];
    };
    const page = pageWith(`<div style="height: 3200px">Two runs</div>`);
    const { shots } = await reportOn(page, "--widths", "390,1440", "--no-popups");
    assert.deepEqual(shots.map(sizeOf), [
      [3 * 390 + 2 * 16, 1260],
      [1440, 1500],
      [1440, 1500],
      [1440, 232],
    ]);
  });
  it("says which menus it did not open", async () => {
    const buttons = Array.from(
      { length: 17 },
      (_, index) => `<p><button aria-expanded="false">Menu ${index + 1}</button></p>`,
    );
    const page = pageWith(`<style>button { height: 44px; font-size: 16px; color: #222 }</style>${buttons.join("")}`);
    const { popups, notes } = await reportOn(page, "--widths", "1440");
    assert.equal(popups.length, 16);
    assert.match(notes.join("\n"), /not opened, to save time: with "Menu 17" open/);
  });
  it("accepts a small button with room around it, but not two side by side", async () => {
    const button = (name, left) =>
      `<button style="position: absolute; left: ${left}px; width: 20px; height: 20px; padding: 0; font-size: 14px; color: #222">${name}</button>`;
    const page = pageWith(
      `<div style="position: relative; height: 60px">${button("A", 0)}${button("B", 22)}${button("C", 200)}</div>`,
    );
    const alone = pageWith(`<div style="position: relative; height: 60px">${button("A", 0)}${button("C", 200)}</div>`);
    const [crowded, roomy] = [await reportOn(page, "--widths", "1440"), await reportOn(alone, "--widths", "1440")];
    assertFaults(crowded.findings, [["small-target", "20x20px, needs 24px"]]);
    assert.equal(crowded.findings[0].count, 2);
    assertFaults(roomy.findings, []);
  });
  it("opens a build folder at its root, and pages that end in .htm", async () => {
    const root = tempDir();
    const markup = `<p id="route"></p><script>route.textContent = location.pathname === "/" ? "All runs" : "undefined route"</script>`;
    fs.copyFileSync(pageWith(markup), path.join(root, "index.html"));
    const old = path.join(tempDir(), "page.htm");
    fs.copyFileSync(pageWith("<p>Two runs</p>"), old);
    assertFaults((await reportOn(root, "--widths", "1440")).findings, []);
    assertFaults((await reportOn(old, "--widths", "1440")).findings, []);
  });
  it("cannot run a step that works at no width, even when a width is given twice", async () => {
    const { code, stderr } = await checkUi(
      pageWith("<p>Two runs</p>"),
      "--widths",
      "1440,1440",
      "--state",
      "click Delete",
    );
    assert.equal(code, 2);
    assert.match(stderr, /Nothing on the page matches "Delete"/);
  });
  it("finds a control by a selector with a combinator", async () => {
    const page = pageWith(`
      <style>button { height: 44px; font-size: 16px; color: #222 }</style>
      <button onclick="this.after('wrong')">Open</button>
      <nav><button onclick="seen.textContent = 'right'">Open</button></nav><p id="seen">nothing</p>`);
    const { stderr } = await checkUi(
      page,
      "--widths",
      "1440",
      "--no-popups",
      "--state",
      "click nav > button; wait right",
    );
    assert.equal(stderr, "");
  });

  it("does not start a mail or phone program", async () => {
    const page = pageWith(`
      <a href="x-check-ui-test:a@b.c" style="display: inline-block; padding: 12px; color: #00c">Mail us</a><p id="seen">nothing</p>
      <script>addEventListener("click", (event) => event.defaultPrevented && (seen.textContent = "kept in the browser"))</script>`);
    const { stderr, stdout } = await checkUi(
      page,
      "--widths",
      "1440",
      "--state",
      "click Mail us; wait kept in the browser",
    );
    assert.equal(stderr, "");
    assert.doesNotMatch(stdout, /does nothing/);
  });

  it("goes on when the page moves to another one during the check", async () => {
    const root = tempDir();
    const move = `<main style="height: 4000px">Old</main><script>addEventListener("scroll", () => location.replace("new.html"), { once: true })</script>`;
    fs.copyFileSync(pageWith(move), path.join(root, "index.html"));
    fs.copyFileSync(pageWith('<p style="color: #aaa">Two runs</p>'), path.join(root, "new.html"));
    const { findings } = await reportOn(root, "--widths", "1440");
    assertFaults(findings, [["low-contrast", "Two runs"]]);
  });

  const FOCUS_RING =
    "<style>button { font: inherit; min-height: 44px; display: block } :focus-visible { outline: 3px solid #00f }</style>";
  const buttons = (count) => Array.from({ length: count }, (_, index) => `<button>Run ${index}</button>`).join("");

  it("finds faults far down a long page", async () => {
    const cover = (text) =>
      `<div style="position: relative; width: 200px">${text}<div style="position: absolute; inset: 0; background: #fff"></div></div>`;
    const page = pageWith(
      `${FOCUS_RING}${buttons(450)}${"<p>Passed</p>".repeat(100)}${cover("<p>Two builds wait</p>")}${cover('<button aria-label="Stop"></button>')}`,
    );
    const { findings, notes } = await reportOn(page, "--widths", "1440");
    const covered = summaryOf(findings).filter((entry) => entry.startsWith("covered "));
    assert.ok(covered.some((entry) => entry.includes("Two builds wait")));
    assert.ok(covered.some((entry) => entry.includes("Stop") && entry.includes("clicks on it land on")));
    assert.ok(notes.some((note) => note.includes("only the first 300 stops of the Tab key")));
  });

  it("follows the Tab key past the first hundred controls", async () => {
    const page = pageWith(`${FOCUS_RING}${buttons(120)}<a href="#top" style="outline: none">Back to top</a>`);
    const { findings, notes } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["focus-invisible", "Back to top"]]);
    assert.ok(!notes.some((note) => note.includes("only the first")));
  });

  it("follows the Tab key through an embedded page and out again", async () => {
    const inside = buttons(5).replaceAll('"', "&quot;");
    const frame = `<iframe title="Preview" srcdoc="${inside}"></iframe>`;
    const page = pageWith(`${FOCUS_RING}${buttons(2)}${frame}<a href="#top" style="outline: none">Back to top</a>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["focus-invisible", "Back to top"]]);
  });

  const component = (mode, inside) => `<x-tools></x-tools><script>
    customElements.define("x-tools", class extends HTMLElement {
      connectedCallback() { this.attachShadow({ mode: "${mode}" }).innerHTML = ${JSON.stringify(inside)}; }
    });
  </script>`;
  const RING_INSIDE =
    "<style>button { font: inherit; min-height: 44px; transition: outline-color 1s } button:focus-visible { outline: 3px solid #00f }</style>";
  const PLAIN_LINK = '<a href="#top" style="outline: none">Back to top</a>';

  it("follows the Tab key into web components", async () => {
    const inside = `${RING_INSIDE}${buttons(5)}<button style="outline: none">Stop</button>`;
    const { findings } = await reportOn(pageWith(`${component("open", inside)}${PLAIN_LINK}`), "--widths", "1440");
    assertFaults(findings, [
      ["focus-invisible", "Stop"],
      ["focus-invisible", "Back to top"],
    ]);
  });

  it("says so when it loses the Tab key", async () => {
    const page = pageWith(`${component("closed", RING_INSIDE + buttons(5))}${PLAIN_LINK}`);
    const { notes } = await reportOn(page, "--widths", "1440");
    assert.ok(notes.some((note) => note.includes("the Tab key was not followed past <x-tools>")));
  });

  it("accepts text with a background in the middle of a sentence", async () => {
    const code = (text, overflow) =>
      `<code style="background: #eee; padding: 2px 4px; overflow: ${overflow}">${text}</code>`;
    const page = pageWith(`<p>Set ${code("retries", "visible")} and ${code("timeout", "hidden")} for each run.</p>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, []);
  });

  it("notices text cut off by a box around an inline wrapper", async () => {
    const label = '<span style="position: absolute; left: 150px; white-space: nowrap">Two builds are waiting</span>';
    const page = pageWith(
      `<div style="overflow: hidden; width: 200px; height: 40px">Runs <span style="position: relative">${label}</span></div>`,
    );
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["text-cut-off", "Two builds are waiting"]]);
  });

  it("says so when a page has more text than it checks", async () => {
    const { notes } = await reportOn(pageWith("<p>Passed</p>".repeat(5001)), "--widths", "1440");
    assert.ok(notes.some((note) => note.includes("only the first 5000 texts were checked")));
  });

  const stickyBar =
    '<header style="position: sticky; top: 0; height: 120px; padding: 0 16px; background: #eee">Runs</header>';
  const BLOCKS = "<style>button { display: block }</style>";

  it("finds focus that a sticky bar covers inside a web component", async () => {
    const page = pageWith(component("open", `${RING_INSIDE}${BLOCKS}${stickyBar}${buttons(40)}`));
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["focus-hidden", "covers it"]]);
  });

  it("goes back all the way to find focus that a sticky bar covers", async () => {
    const page = pageWith(`${FOCUS_RING}<section>${stickyBar}${buttons(30)}</section>${buttons(60)}`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["focus-hidden", "covers it"]]);
  });

  it("follows the Tab key into a web component inside another one", async () => {
    const page = pageWith(`<x-outer></x-outer><script>
      const define = (name, inside) => customElements.define(name, class extends HTMLElement {
        connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = inside; }
      });
      define("x-inner", ${JSON.stringify(`${RING_INSIDE}<button style="outline: none">Stop</button>`)});
      define("x-outer", "<x-inner></x-inner>");
    </script>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["focus-invisible", "Stop"]]);
  });

  it("accepts focus that a web component shows around itself or with a slow colour change", async () => {
    const plain = "<style>button { font: inherit; min-height: 44px; outline: none }</style><button>Stop</button>";
    const slow = `<style>button { font: inherit; min-height: 44px; outline: none; color: #222; background: #fff; transition: background 1s }
      button:focus-visible { background: #ffd }</style><button>Stop</button>`;
    const reports = await Promise.all([
      reportOn(
        pageWith(`<style>x-tools:focus-within { outline: 3px solid #00f }</style>${component("open", plain)}`),
        "--widths",
        "1440",
      ),
      reportOn(pageWith(component("open", slow)), "--widths", "1440"),
    ]);
    for (const { findings } of reports) assertFaults(findings, []);
  });

  it("notices when Tab leaves a dialog for an embedded page", async () => {
    const page = pageWith(`
      <style>button { height: 44px; font-size: 16px; color: #222 }</style>
      <button onclick="box.hidden = false; cancel.focus()">Rename</button>
      <div id="box" hidden role="dialog" aria-label="Rename the run"
        style="position: fixed; top: 200px; left: 200px; padding: 40px; background: #fff"><button id="cancel">Cancel</button></div>
      <iframe title="Preview" srcdoc="<button>Run 1</button>"></iframe>
      <script>onkeydown = (event) => { if (event.key === "Escape") { box.hidden = true; document.querySelector("button").focus() } }</script>`);
    const { findings } = await reportOn(page, "--widths", "1440", "--state", "click Rename");
    assert.ok(findings.some(({ check }) => check === "focus-escapes"));
  });

  it("accepts a dialog with a web component and radio buttons in it", async () => {
    const page = pageWith(`
      ${FOCUS_RING}<style>input { width: 24px; height: 24px }</style>
      <button onclick="box.showModal()">Filter</button>
      <dialog id="box" aria-label="Filter the runs"><form method="dialog">
        ${component("open", RING_INSIDE + buttons(3).replaceAll("<button", '<button type="button"'))}
        <p><label><input type="radio" name="kind"> Passed</label></p>
        <p><label><input type="radio" name="kind"> Failed</label></p>
        <button>Apply</button>
      </form></dialog>`);
    const { findings, notes } = await reportOn(page, "--widths", "1440", "--state", "press Tab; press Enter");
    assertFaults(findings, []);
    assert.ok(!notes.some((note) => note.includes("the Tab key was not followed")));
  });

  it("says once when it loses the Tab key in a dialog it opened by itself", async () => {
    const page = pageWith(`
      ${FOCUS_RING}<button aria-haspopup="dialog" onclick="box.showModal()">Filter</button>
      <dialog id="box" aria-label="Filter the runs">${component("closed", RING_INSIDE + buttons(5))}<form method="dialog"><button>Apply</button></form></dialog>`);
    const { notes } = await reportOn(page, "--widths", "390,1440");
    assert.equal(notes.filter((note) => note.includes("the Tab key was not followed past <x-tools>")).length, 1);
  });

  it("accepts a label placed outside an inline wrapper with overflow hidden", async () => {
    const label = '<span style="position: absolute; left: 20px; white-space: nowrap">Two builds are waiting</span>';
    const page = pageWith(`<p><span style="position: relative; overflow: hidden">Runs ${label}</span></p>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(
      findings.filter(({ check }) => check !== "overlap"),
      [],
    );
  });

  it("does not call focus hidden when a fixed box covers only the middle of an embedded page", async () => {
    const frame = `<iframe title="Preview" style="display: block; width: 400px; height: 400px" srcdoc="<button>Run 1</button>"></iframe>`;
    const box = '<div style="position: fixed; top: 180px; left: 180px; padding: 20px; background: #eee">Saved</div>';
    const page = pageWith(`${FOCUS_RING}${frame}<button>Stop</button>${box}`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, []);
  });

  it("does not blame a sticky bar for what covers a button inside the bar", async () => {
    const cover = '<span style="position: absolute; inset: 0; background: #eee"></span>';
    const page = pageWith(`${FOCUS_RING}
      <header style="position: sticky; top: 0; padding: 16px; background: #eee">
        <div style="position: relative; width: 120px"><button>Stop</button>${cover}</div>
      </header>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["covered", "Stop"]]);
  });

  it("does not mistake the sticky title of a focused list for a bar on top of it", async () => {
    const page = pageWith(`${FOCUS_RING}
      <div tabindex="0" role="region" aria-label="Log" style="height: 80px; overflow: auto">
        <div style="position: sticky; top: 0; height: 60px; padding: 0 16px; background: #eee">Log of the run</div>${"<p>Passed</p>".repeat(9)}
      </div>`);
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, []);
  });

  it("follows the Tab key through a page embedded as an object", async () => {
    const inside = `data:text/html,${encodeURIComponent(buttons(5))}`;
    const frame = `<object title="Preview" type="text/html" width="300" height="200" data="${inside}"></object>`;
    const { findings } = await reportOn(pageWith(`${FOCUS_RING}${frame}${PLAIN_LINK}`), "--widths", "1440");
    assertFaults(findings, [["focus-invisible", "Back to top"]]);
  });

  it("says so when a page has more controls than it checks", async () => {
    const { notes } = await reportOn(pageWith("<button>Run</button> ".repeat(5001)), "--widths", "1440");
    assert.ok(notes.some((note) => note.includes("only the first 5000 controls were checked")));
  });

  it("sees what an inline drawing cuts off", async () => {
    const wide = '<foreignObject width="3000" height="60"><div style="width: 2900px">chart</div></foreignObject>';
    const page = pageWith(
      `<div style="width: 2400px">wide banner</div><svg width="300" height="60" style="overflow: hidden">${wide}</svg>`,
    );
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["page-too-wide", "wide banner"]]);
  });

  it("notices focus that goes into an embedded page nobody can see", async () => {
    const frame = `<iframe title="Chat" style="opacity: 0" srcdoc="<button>Send</button><button>Close</button>"></iframe>`;
    const { findings } = await reportOn(pageWith(`${FOCUS_RING}${frame}${buttons(1)}`), "--widths", "1440");
    assertFaults(findings, [["focus-lost", "Chat"]]);
  });

  it("follows the Tab key through an embed element", async () => {
    const page = pageWith(
      `${FOCUS_RING}<embed type="text/html" src="inner.html" width="300" height="200">${PLAIN_LINK}`,
    );
    fs.writeFileSync(path.join(path.dirname(page), "inner.html"), buttons(5));
    const { findings } = await reportOn(page, "--widths", "1440");
    assertFaults(findings, [["focus-invisible", "Back to top"]]);
  });

  it("says so when it loses the Tab key at the end of the page", async () => {
    const page = pageWith(`${FOCUS_RING}${buttons(2)}${component("closed", RING_INSIDE + buttons(5))}`);
    const { notes } = await reportOn(page, "--widths", "1440");
    assert.ok(notes.some((note) => note.includes("the Tab key was not followed past <x-tools>")));
  });

  it("says so when an editor keeps the Tab key for itself", async () => {
    const editor = `<textarea aria-label="Script" onkeydown="if (event.key === 'Tab') event.preventDefault()"></textarea>`;
    const { notes } = await reportOn(pageWith(`${FOCUS_RING}${editor}${buttons(5)}`), "--widths", "1440");
    assert.ok(notes.some((note) => note.includes("the Tab key was not followed past <textarea>")));
  });

  it("does not claim to have missed anything when it saw every stop", async () => {
    const palette = `<div role="dialog" aria-modal="true" aria-label="Commands" style="position: fixed; inset: 200px; background: #fff">
      <input aria-label="Command" autofocus></div><script>
        addEventListener("keydown", (event) => { if (event.key === "Tab") event.preventDefault(); });
        document.querySelector("input").focus();
      </script>`;
    const reports = await Promise.all(
      [palette, FOCUS_RING + buttons(300)].map((markup) => reportOn(pageWith(markup), "--widths", "1440")),
    );
    for (const { notes } of reports) assert.ok(!notes.some((note) => /only the first|not followed/.test(note)));
  });

  it("lists what can be clicked when a step finds nothing", async () => {
    const page = path.join(FIXTURES, "sound.html");
    const { code, stderr } = await checkUi(page, "--widths", "1440", "--state", "click Delete");
    assert.equal(code, 2);
    assert.match(stderr, /Nothing on the page matches "Delete"[\s\S]*New job \| Refresh/);
  });
});

test("explains what went wrong when it cannot run", async () => {
  const page = path.join(FIXTURES, "sound.html");
  const runs = await Promise.all([
    checkUi(),
    checkUi("no-such-file.html"),
    checkUi(page, "--widths", "wide"),
    checkUi(page, "--colour", "red"),
    checkUi(page, "--cdp", "http://127.0.0.1:9"),
  ]);
  assert.deepEqual(
    runs.map((run) => run.code),
    [2, 2, 2, 2, 2],
  );
  const [none, missing, widths, option, closed] = runs.map((run) => run.stderr);
  assert.match(none, /Give one page to check[\s\S]*Usage:/);
  assert.match(missing, /no-such-file\.html does not exist/);
  assert.match(widths, /--widths takes whole numbers/);
  assert.match(option, /--colour/);
  assert.match(closed, /No browser answers/);
});
