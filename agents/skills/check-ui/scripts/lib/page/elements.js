/**
 * Runs inside the page. Shared by the checks: what is on screen, where its text
 * is, what cuts it off, and how to name it in the report.
 */
(() => {
  const CONTROLS =
    "a[href],button,input:not([type=hidden]),select,textarea,summary,[role=button],[role=link],[role=tab]," +
    "[role=menuitem],[role=menuitemradio],[role=menuitemcheckbox],[role=option],[role=checkbox],[role=radio]," +
    "[role=switch],[role=combobox],[role=slider]";
  const LAYERS =
    "dialog[open],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[aria-modal=true],[popover]," +
    "[data-radix-popper-content-wrapper]";
  const POPUP_TRIGGERS = "[aria-haspopup]:not([aria-haspopup=false]),[aria-expanded],[role=combobox],summary";
  const REPEATED = "tr,li,article,[role=row],[role=option],[role=listitem]";
  const styles = new WeakMap();

  function styleOf(element) {
    if (!styles.has(element)) styles.set(element, getComputedStyle(element));
    return styles.get(element);
  }

  const parentOf = (element) => element.assignedSlot ?? element.parentElement ?? element.getRootNode().host ?? null;

  function* selfAndAncestors(element) {
    for (let current = element; current; current = parentOf(current)) yield current;
  }

  function isForScreenReadersOnly(element) {
    for (const current of selfAndAncestors(element)) {
      const style = styleOf(current);
      if (style.clip === "rect(0px, 0px, 0px, 0px)" || style.clipPath === "inset(50%)") return true;
      if (style.overflow !== "visible" && current.offsetWidth <= 1 && current.offsetHeight <= 1) return true;
    }
    return false;
  }

  /** Skip links and the like wait above or left of the page, where nobody can scroll to. */
  function isParkedOutside(element) {
    const { right, bottom } = element.getBoundingClientRect();
    if (right + scrollX > 0 && bottom + scrollY > 0) return false;
    return !clippers(element).some(({ box }) => box.scrollTop > 0 || box.scrollLeft > 0);
  }

  function isShown(element) {
    return (
      element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) &&
      !element.closest("[inert]") &&
      !isForScreenReadersOnly(element) &&
      !isParkedOutside(element)
    );
  }

  /** Lifted off the page by itself or by a wrapper around it, such as the one a popup library positions. */
  function isFloating(layer) {
    if (layer.matches(":modal,:popover-open")) return true;
    return [...selfAndAncestors(layer)].some((element) => {
      if (!/fixed|absolute/.test(styleOf(element).position)) return false;
      const isAppShell = element !== layer && element.offsetWidth >= innerWidth && element.offsetHeight >= innerHeight;
      return !isAppShell || styleOf(element).position === "fixed";
    });
  }

  function shownLayers() {
    return [...document.querySelectorAll(LAYERS)].filter((layer) => {
      const { width, height } = layer.getBoundingClientRect();
      return width >= 8 && height >= 8 && isShown(layer) && isFloating(layer);
    });
  }

  /** The page behind it cannot be used. Radix and Base UI say so on the rest of the page, not on the dialog. */
  const isModal = (layer) =>
    layer.matches(":modal,[aria-modal=true]") ||
    Boolean(document.querySelector("[data-aria-hidden=true],[data-base-ui-inert]"));

  let lasting = null;

  /** Called before the first step. A cookie bar or a side menu that is there from the start is part of the page. */
  function noticeLastingLayers() {
    lasting ??= new Set(
      shownLayers()
        .filter((layer) => !isModal(layer))
        .map(kindOf),
    );
  }

  /** The dialog, menu or list on top of the page, if one is open. The rest of the page is then out of play. */
  function openLayer() {
    noticeLastingLayers();
    return (
      shownLayers()
        .filter((layer) => !lasting.has(kindOf(layer)))
        .at(-1) ?? null
    );
  }

  const DIALOGS = "dialog,[role=dialog],[role=alertdialog]";
  const openDialog = () => (openLayer()?.matches(DIALOGS) ? openLayer() : null);

  const scope = () => openLayer() ?? document.body;

  /** Scrolling the page closes many menus, but a dialog scrolls on its own. */
  function bringToMiddle(element) {
    if (openLayer() && !openDialog()) return;
    element.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  }

  function* elementsIn(root) {
    for (const element of root.querySelectorAll("*")) {
      yield element;
      if (element.shadowRoot) yield* elementsIn(element.shadowRoot);
    }
  }

  function shownElements(root = scope()) {
    return [root, ...elementsIn(root)].filter(isShown);
  }

  function controls(root = scope()) {
    return shownElements(root).filter(
      (element) => element.matches(CONTROLS) && element.getBoundingClientRect().width > 0,
    );
  }

  /** Closed controls that open a menu, list or dialog. One that repeats in every row counts once. */
  function popupTriggers() {
    const found = new Map();
    for (const element of controls().filter((control) => control.matches(POPUP_TRIGGERS))) {
      const isOpen =
        element.getAttribute("aria-expanded") === "true" || element.parentElement?.matches("details[open]");
      if (isOpen || element.matches("select,:disabled,[aria-disabled=true]")) continue;
      const key = element.closest(REPEATED) ? kindOf(element) : element;
      if (!found.has(key)) found.set(key, element);
    }
    return [...found.values()];
  }

  /** Every visible piece of text with one box per line. */
  function textRuns(root = scope()) {
    const runs = [];
    const range = document.createRange();
    for (const element of shownElements(root)) {
      if (element.matches("script,style,noscript,option,textarea") || element.closest("svg")) continue;
      for (const node of element.childNodes) {
        const text = node.nodeType === Node.TEXT_NODE ? node.data.replace(/\s+/g, " ").trim() : "";
        if (!text) continue;
        range.selectNodeContents(node);
        const lines = [...range.getClientRects()].filter((line) => line.width > 1 && line.height > 1);
        if (lines.length > 0) runs.push({ node, element, text, lines, box: range.getBoundingClientRect() });
      }
    }
    return runs;
  }

  /** Tailwind 4 moves boxes with translate, scale and rotate, which leave transform at "none". */
  const establishesBlock = (style) =>
    ["transform", "translate", "scale", "rotate", "perspective", "filter", "backdropFilter"].some(
      (property) => style[property] && style[property] !== "none",
    ) ||
    /transform|translate|scale|rotate|perspective|filter/.test(style.willChange) ||
    /paint|layout|strict|content/.test(style.contain);

  /** The body's overflow belongs to the page, unless html sets one of its own. Then the body clips like any box. */
  function pageScroller() {
    const { overflowX, overflowY } = styleOf(document.documentElement);
    return overflowX === "visible" && overflowY === "visible" ? document.body : document.documentElement;
  }

  /** Overflow and the client sizes mean nothing on these. Pictures, frames and drawings are inline too, but do clip. */
  const isInlineText = (element) =>
    element instanceof HTMLElement &&
    styleOf(element).display === "inline" &&
    !element.matches("img,video,canvas,iframe,object,embed");

  /** Boxes with overflow that apply to this element's content, nearest first. The page's own scrolling is left out. */
  function clippers(element) {
    const found = [];
    const page = pageScroller();
    let position = "static";
    for (const box of selfAndAncestors(element)) {
      if (box === page) break;
      const style = styleOf(box);
      const holds =
        position === "fixed"
          ? establishesBlock(style)
          : position !== "absolute" || style.position !== "static" || establishesBlock(style);
      if (!holds) continue;
      if (!isInlineText(box) && (style.overflowX !== "visible" || style.overflowY !== "visible"))
        found.push({ box, style });
      position = style.position;
    }
    return found;
  }

  /** What the clipping ancestors of an element leave of its boxes. Boxes that are scrolled or cut away are dropped. */
  function visibleParts(element, boxes) {
    const clips = clippers(element).map(({ box }) => box.getBoundingClientRect());
    return boxes.flatMap((box) => {
      const left = Math.max(box.left, ...clips.map((clip) => clip.left));
      const top = Math.max(box.top, ...clips.map((clip) => clip.top));
      const right = Math.min(box.right, ...clips.map((clip) => clip.right));
      const bottom = Math.min(box.bottom, ...clips.map((clip) => clip.bottom));
      const isGone = right - left <= 1 || bottom - top < box.height / 2;
      return isGone ? [] : [{ left, top, right, bottom, width: right - left, height: bottom - top }];
    });
  }

  /** Drawings and other elements that are not HTML have no innerText. */
  const wordsIn = (element) => (element.innerText ?? element.textContent ?? "").trim();

  const shorten = (text, length = 48) => (text.length > length ? `${text.slice(0, length - 1).trimEnd()}…` : text);

  const textOf = (id) => document.getElementById(id)?.textContent ?? "";

  function nameOf(element) {
    const label =
      element.getAttribute("aria-label") ||
      (element.getAttribute("aria-labelledby") ?? "").split(/\s+/).map(textOf).join(" ").trim() ||
      element.labels?.[0]?.textContent ||
      element.innerText ||
      element.getAttribute("placeholder") ||
      element.getAttribute("title") ||
      element.getAttribute("alt") ||
      element.closest("label")?.textContent ||
      "";
    return shorten(label.replace(/\s+/g, " ").trim());
  }

  const isGeneratedId = (id) => /[:«»]|\d{3,}|_r_|^(radix|base-ui|headlessui|react-aria|mui)-/.test(id);

  function describe(element) {
    const slot = element.dataset?.slot;
    const role = element.getAttribute("role");
    const id = element.id && !isGeneratedId(element.id) ? `#${element.id}` : "";
    const firstClass = typeof element.className === "string" ? element.className.split(/\s+/)[0] : "";
    const hint = id || (slot && `[${slot}]`) || (role && `[${role}]`) || (firstClass && `.${firstClass}`) || "";
    const name = nameOf(element);
    return `<${element.tagName.toLowerCase()}${hint}>${name && ` "${name}"`}`;
  }

  /** Same for elements that repeat, such as one cell in every row, so they are reported once. */
  function kindOf(element) {
    const parts = [];
    for (const current of selfAndAncestors(element)) {
      if (parts.length === 3 || current === document.body) break;
      const classes = typeof current.className === "string" ? current.className : "";
      parts.push(`${current.tagName}.${classes}`);
    }
    return parts.join("<");
  }

  function finding(check, element, detail) {
    return { check, where: describe(element), kind: kindOf(element), detail };
  }

  globalThis.__checkUi = {
    CONTROLS,
    REPEATED,
    bringToMiddle,
    clippers,
    controls,
    describe,
    elementsIn,
    establishesBlock,
    finding,
    isInlineText,
    isModal,
    isShown,
    limitsReached: [],
    nameOf,
    noticeLastingLayers,
    openDialog,
    openLayer,
    pageScroller,
    parentOf,
    popupTriggers,
    scope,
    selfAndAncestors,
    shorten,
    shownElements,
    styleOf,
    textRuns,
    visibleParts,
    wordsIn,
  };
})();
