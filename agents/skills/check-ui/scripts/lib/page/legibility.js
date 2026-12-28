(() => {
  const ui = globalThis.__checkUi;
  const { controls, finding, parentOf, selfAndAncestors, styleOf, wordsIn } = ui;
  const SMALL_TEXT = 12;
  const LINE_OF_TEXT = 16;
  const MAX_SECOND_LOOKS = 10;
  const canvas = document.createElement("canvas").getContext("2d", { willReadFrequently: true });
  const colours = new Map();

  /** Any CSS colour as [red, green, blue, alpha], channels 0-255 and alpha 0-1. */
  function rgba(colour) {
    if (!colours.has(colour)) {
      canvas.canvas.width = canvas.canvas.height = 1;
      canvas.clearRect(0, 0, 1, 1);
      canvas.fillStyle = "transparent";
      canvas.fillStyle = colour;
      canvas.fillRect(0, 0, 1, 1);
      const [red, green, blue, alpha] = canvas.getImageData(0, 0, 1, 1).data;
      colours.set(colour, [red, green, blue, alpha / 255]);
    }
    return colours.get(colour);
  }

  const over = ([r, g, b, a], [r2, g2, b2]) => [r * a + r2 * (1 - a), g * a + g2 * (1 - a), b * a + b2 * (1 - a), 1];

  function luminance([red, green, blue]) {
    const [r, g, b] = [red, green, blue].map((channel) => {
      const value = channel / 255;
      return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  }

  function contrast(a, b) {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
    return (light + 0.05) / (dark + 0.05);
  }

  const gradientColours = (image) =>
    image.match(/(?:rgba?|oklch|oklab|hsla?|lab|lch|color)\([^()]*\)|#[0-9a-f]{3,8}\b/gi) ?? [];

  function backdrops(element, x, y) {
    const inView = x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
    const stack = inView ? document.elementsFromPoint(x, y) : [];
    const from = stack.findIndex((item) => item === element || element.contains(item));
    const layers = from === -1 ? [...selfAndAncestors(element)] : [...new Set([element, ...stack.slice(from)])];
    const tints = [];
    const flatten = (base) => tints.reduceRight((below, tint) => over(tint, below), base);
    for (const layer of layers) {
      if (layer !== element && layer.matches("img,video,canvas,picture")) return null;
      const { backgroundImage, backgroundColor } = styleOf(layer);
      if (/url\(|image-set|paint\(/.test(backgroundImage)) return null;
      const stops = gradientColours(backgroundImage).map(rgba);
      const base = rgba(backgroundColor);
      if (stops.length > 0 && stops.some((stop) => stop[3] > 0.5))
        return stops.map((stop) => flatten(over(stop, over(base, [255, 255, 255, 1]))));
      if (base[3] >= 0.99) return [flatten(base)];
      if (base[3] > 0) tints.push(base);
    }
    const isDark =
      styleOf(document.documentElement).colorScheme.includes("dark") &&
      matchMedia("(prefers-color-scheme: dark)").matches;
    return [flatten(isDark ? [18, 18, 18, 1] : [255, 255, 255, 1])];
  }

  const middleOf = ({ left, top, width, height }) => [left + width / 2, top + height / 2];

  const isDisabled = (element) => Boolean(element.closest(":disabled,[aria-disabled=true],[data-disabled]"));

  function opacityOf(element) {
    return [...selfAndAncestors(element)].reduce((total, current) => total * Number(styleOf(current).opacity), 1);
  }

  function contrastAt(element, x, y, style, opacity) {
    const colour = rgba(style.webkitTextFillColor || style.color);
    const behind = colour[3] === 0 ? null : backdrops(element, x, y);
    if (!behind) return null;
    const alpha = colour[3] * opacity;
    return Math.min(...behind.map((base) => contrast(over([...colour.slice(0, 3), alpha], base), base)));
  }

  /** What lies behind a text shows only on the screen, so a poor result below the fold gets a second look. */
  function contrastInView(element, placeNow, needed, style = styleOf(element), opacity = opacityOf(element)) {
    const isInView = ([x, y]) => x >= 0 && y >= 0 && x < innerWidth && y < innerHeight;
    const ratio = contrastAt(element, ...placeNow(), style, opacity);
    if (ratio === null || ratio >= needed || isInView(placeNow())) return ratio;
    ui.bringToMiddle(element);
    return contrastAt(element, ...placeNow(), style, opacity);
  }

  function middleOfText(node) {
    const range = document.createRange();
    range.selectNodeContents(node);
    const lines = [...range.getClientRects()];
    return middleOf(lines.find(({ width, height }) => width > 1 && height > 1) ?? range.getBoundingClientRect());
  }

  function faintText(runs) {
    const isDecoration = (element) => element.closest("[aria-hidden=true]") || ui.isMoving(element);
    return runs.flatMap(({ element, node }) => {
      if (isDisabled(element) || isDecoration(element)) return [];
      const style = styleOf(element);
      const size = parseFloat(style.fontSize);
      const isLarge = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700);
      const needed = isLarge ? 3 : 4.5;
      const ratio = contrastInView(element, () => middleOfText(node), needed - 0.05);
      if (ratio === null || ratio >= needed - 0.05) return [];
      return [finding("low-contrast", element, `contrast ${ratio.toFixed(1)}:1, needs ${needed}:1`)];
    });
  }

  /** Tailwind 4 paints placeholders at half strength, which is too faint on white. */
  function faintPlaceholders() {
    return controls()
      .filter((field) => field.matches("input,textarea") && field.placeholder && !field.value && !isDisabled(field))
      .flatMap((field) => {
        const style = getComputedStyle(field, "::placeholder");
        const opacity = opacityOf(field) * Number(style.opacity);
        const ratio = contrastInView(field, () => middleOf(field.getBoundingClientRect()), 4.45, style, opacity);
        if (ratio === null || ratio >= 4.45) return [];
        return [finding("low-contrast", field, `its placeholder has contrast ${ratio.toFixed(1)}:1, needs 4.5:1`)];
      });
  }

  function smallText(runs) {
    return runs
      .filter(({ element, text }) => parseFloat(styleOf(element).fontSize) < SMALL_TEXT && /\p{L}{2}/u.test(text))
      .map(({ element }) =>
        finding("small-text", element, `${parseFloat(styleOf(element).fontSize).toFixed(1)}px text`),
      );
  }

  /** 12px is fine for a date here and there, not for most of a screen. */
  function mostlySmall(runs) {
    const wording = runs.filter(({ element }) => !element.closest("pre,code"));
    const letters = (list) => list.reduce((sum, run) => sum + run.text.length, 0);
    const small = wording.filter(({ element }) => parseFloat(styleOf(element).fontSize) < 13.5);
    const share = letters(small) / Math.max(1, letters(wording));
    if (ui.openLayer() || letters(wording) < 200 || share < 0.4) return [];
    const detail = `${Math.round(share * 100)}% of the text is smaller than 14px`;
    return [{ check: "mostly-small", where: "the page", kind: "page", detail }];
  }

  const isLinkInSentence = (element) =>
    styleOf(element).display === "inline" &&
    (parentOf(element) ? wordsIn(parentOf(element)) : "").length > wordsIn(element).length + 8;

  /** WCAG 2.5.8 lets a small target pass when a 24px circle on it meets no other target, nor another one's circle. */
  function hasRoomAround(element, others) {
    const [x, y] = middleOf(element.getBoundingClientRect());
    return others.every((other) => {
      if (other === element || other.contains(element) || element.contains(other)) return true;
      const box = other.getBoundingClientRect();
      const [dx, dy] = [Math.max(box.left - x, 0, x - box.right), Math.max(box.top - y, 0, y - box.bottom)];
      const [otherX, otherY] = middleOf(box);
      const isSmallToo = Math.min(box.width, box.height) < 24;
      return Math.hypot(dx, dy) >= 12 && (!isSmallToo || Math.hypot(otherX - x, otherY - y) >= 24);
    });
  }

  /** A click on any of these lands on the control. Kits draw a checkbox as a span next to a hidden, labelled input. */
  function labelsOf(element) {
    const namedBy = (element.getAttribute("aria-labelledby") ?? "")
      .split(/\s+/)
      .map((id) => document.getElementById(id));
    const twin = element.matches("[role=checkbox],[role=radio],[role=switch]")
      ? element.parentElement?.querySelector(":scope > input")
      : null;
    const labels = [element.closest("label"), ...(element.labels ?? []), ...(twin?.labels ?? []), ...namedBy];
    return labels.filter((label) => label?.matches("label"));
  }

  function canBeHitWithin(element, size) {
    const labels = labelsOf(element);
    const isLargeEnough = ({ width, height }) => width >= size && height >= size;
    if ([element, ...labels].some((target) => isLargeEnough(target.getBoundingClientRect()))) return true;
    const { left, top, width, height } = element.getBoundingClientRect();
    const [x, y, reach] = [left + width / 2, top + height / 2, size / 2 - 1];
    return [
      [0, -reach],
      [0, reach],
      [-reach, 0],
      [reach, 0],
    ].every(([dx, dy]) => {
      const hit = document.elementFromPoint(x + dx, y + dy);
      return hit && [element, ...labels].some((target) => target.contains(hit));
    });
  }

  function smallTargets() {
    const isPhone = innerWidth < 640;
    const all = controls();
    return all
      .filter(
        (element) =>
          !isDisabled(element) && !isLinkInSentence(element) && !element.matches("[role=option],[role=slider]"),
      )
      .flatMap((element) => {
        const box = element.getBoundingClientRect();
        const isInView = box.top >= 20 && box.bottom <= innerHeight - 20 && box.left >= 0 && box.right <= innerWidth;
        if (!isInView) ui.bringToMiddle(element);
        const size = `${Math.round(box.width)}x${Math.round(box.height)}px`;
        const isTiny = Math.min(box.width, box.height) < LINE_OF_TEXT;
        if (!canBeHitWithin(element, 24) && (isTiny || !hasRoomAround(element, all))) {
          return [finding("small-target", element, `${size}, needs 24px`)];
        }
        if (!isPhone || box.height >= 40 || canBeHitWithin(element, 40)) return [];
        return [
          {
            ...finding("small-touch-target", element, `${size} on a phone`),
            kind: `${element.tagName} ${Math.round(box.height)}`,
          },
        ];
      });
  }

  /** A reveal that hides again when it leaves the screen is fine, so each one gets a second look in the middle of it. */
  async function staysTransparent(element) {
    ui.bringToMiddle(element);
    for (let look = 0; look < 4; look++) {
      await new Promise((resolve) => setTimeout(resolve, 80));
      if (Number(getComputedStyle(element).opacity) > 0.1) return false;
    }
    return true;
  }

  async function neverShown() {
    const canHover = innerWidth >= 640;
    const transparent = [...ui.scope().querySelectorAll("*")].filter((element) => {
      const style = styleOf(element);
      if (Number(style.opacity) > 0.05 || style.visibility === "hidden") return false;
      if (element.closest("[aria-hidden=true],[inert]") || ui.isMoving(element)) return false;
      const { width, height } = element.getBoundingClientRect();
      return width > 8 && height > 8 && (element.innerText?.trim() || element.querySelector("svg,img"));
    });
    const found = [];
    for (const element of transparent) {
      const isControl = element.matches(ui.CONTROLS) || element.querySelector(ui.CONTROLS);
      if (isControl && canHover) continue;
      if (found.length >= MAX_SECOND_LOOKS || !(await staysTransparent(element))) continue;
      const detail = isControl
        ? "only appears on hover, which a phone does not have"
        : "is still transparent when it is in the middle of the screen";
      found.push(finding("never-shown", element, detail));
    }
    return found;
  }

  function brokenImages() {
    return [...ui.scope().querySelectorAll("img")].filter(ui.isShown).flatMap((image) => {
      const { naturalWidth, naturalHeight, complete } = image;
      if (complete && naturalWidth === 0) return [finding("broken-image", image, "does not load")];
      const { paddingLeft, paddingRight, paddingTop, paddingBottom } = styleOf(image);
      const width = image.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight);
      const height = image.clientHeight - parseFloat(paddingTop) - parseFloat(paddingBottom);
      const stretch = (width / height) * (naturalHeight / naturalWidth);
      const isStretched = styleOf(image).objectFit === "fill" && Math.abs(stretch - 1) > 0.06;
      return isStretched
        ? [finding("broken-image", image, `is stretched ${Math.round(Math.abs(stretch - 1) * 100)}% out of shape`)]
        : [];
    });
  }

  function namedByPlaceholderOnly() {
    return controls()
      .filter((field) => field.matches("input,textarea") && field.placeholder && !field.labels?.length)
      .filter((field) => !field.title && !field.ariaLabel && !field.getAttribute("aria-labelledby"))
      .map((field) => finding("placeholder-only", field, "the placeholder disappears once someone types"));
  }

  function unnamed(node) {
    const element = node instanceof Element ? node : node.parentElement;
    if (!element || !ui.scope().contains(element) || !ui.isShown(element)) return null;
    return finding("no-name", element, "screen readers and voice control cannot name it");
  }

  async function checkLegibility() {
    const runs = ui.textRuns();
    return [
      ...faintText(runs),
      ...faintPlaceholders(),
      ...smallText(runs),
      ...mostlySmall(runs),
      ...smallTargets(),
      ...namedByPlaceholderOnly(),
      ...brokenImages(),
      ...ui.fontsNotLoaded(runs),
      ...(await neverShown()),
    ];
  }

  Object.assign(ui, { checkLegibility, contrast, rgba, unnamed });
})();
