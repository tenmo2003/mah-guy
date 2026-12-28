/** Takes screenshots in sizes a person or a model can read, not one endless strip. */
const fs = require("fs");
const { openPage } = require("./browser.cjs");

const SLICE_HEIGHT = { phone: 1260, wide: 1500 };
const MAX_SLICES = 5;
const MAX_HEIGHT = 7000;

function heightInsidePanels() {
  const panels = [...document.querySelectorAll("*")].filter((element) => {
    const isPanel = element.clientHeight > innerHeight * 0.4 && element.clientWidth > innerWidth * 0.4;
    return isPanel && /auto|scroll/.test(getComputedStyle(element).overflowY);
  });
  return Math.max(0, ...panels.map((panel) => panel.scrollHeight - panel.clientHeight));
}

async function joinSideBySide(browser, slices, file) {
  const width = slices.reduce((sum, slice) => sum + slice.width + 16, -16);
  const height = Math.max(...slices.map((slice) => slice.height));
  const page = await openPage(browser, { width: Math.max(width, 640), height });
  const images = slices.map(({ data }) => `<img src="data:image/png;base64,${data}">`).join("");
  await page.evaluate((markup) => {
    document.body.style.cssText = "margin:0;display:flex;gap:16px;align-items:flex-start;background:#888";
    document.body.innerHTML = markup;
    return Promise.all([...document.images].map((image) => image.decode()));
  }, images);
  await page.screenshot(file, { x: 0, y: 0, width, height });
  await page.close();
}

async function capture(browser, page, { fileBase, width, height, isLayerOpen }) {
  const phone = width < 640;
  const setHeight = (value) =>
    page.send("Emulation.setDeviceMetricsOverride", { width, height: value, deviceScaleFactor: 1, mobile: phone });
  const extra = isLayerOpen ? 0 : Math.min(await page.evaluate(heightInsidePanels), MAX_HEIGHT - height);
  if (extra > 0) {
    await setHeight(height + extra);
    await page.settle({ quiet: 100, limit: 1000 });
  }
  const { cssContentSize } = await page.send("Page.getLayoutMetrics");
  const total = isLayerOpen ? height : Math.min(Math.ceil(Math.max(cssContentSize.height, height)), MAX_HEIGHT);
  const step = isLayerOpen ? height : phone ? SLICE_HEIGHT.phone : SLICE_HEIGHT.wide;
  const count = Math.min(Math.ceil(total / step), MAX_SLICES);
  const files = [];
  const slices = [];
  for (let index = 0; index < count; index++) {
    const clip = { x: 0, y: index * step, width, height: Math.min(step, total - index * step) };
    const top = isLayerOpen ? await page.evaluate(() => scrollY) : 0;
    const file = `${fileBase}${count > 1 ? `-${index + 1}` : ""}.png`;
    await page.screenshot(file, { ...clip, y: clip.y + top });
    files.push(file);
    slices.push({ ...clip, data: phone && count > 1 ? fs.readFileSync(file, "base64") : "" });
  }
  if (extra > 0) await setHeight(height);
  const isCutShort = !isLayerOpen && cssContentSize.height > count * step;
  if (!phone || count === 1) return { shots: files, isCutShort };
  await joinSideBySide(browser, slices, `${fileBase}.png`);
  for (const file of files) fs.rmSync(file);
  return { shots: [`${fileBase}.png`], isCutShort };
}

module.exports = { capture };
