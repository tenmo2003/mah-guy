(() => {
  const ui = globalThis.__checkUi;
  const { clippers, controls, describe, establishesBlock, finding, openLayer, parentOf, selfAndAncestors } = ui;
  const { shownElements, styleOf } = ui;
  const SLACK = 2;
  const LONGEST_LINE = 100;
  const MAX_WIDTH_TIME = 3000;
  const MAX_WIDTH_SUSPECTS = 20;
  const isScrollable = (overflow) => overflow === "auto" || overflow === "scroll";
  const round = Math.round;

  const edges = (box) => {
    const outer = box.getBoundingClientRect();
    if (ui.isInlineText(box)) return outer;
    return {
      left: outer.left + box.clientLeft,
      top: outer.top + box.clientTop,
      right: outer.left + box.clientLeft + box.clientWidth,
      bottom: outer.top + box.clientTop + box.clientHeight,
    };
  };

  const shared = (a, b) => ({
    width: Math.min(a.right, b.right) - Math.max(a.left, b.left),
    height: Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top),
  });

  function isMoving(element) {
    return [...selfAndAncestors(element)].some((current) =>
      current.getAnimations().some((a) => a.playState === "running"),
    );
  }

  function viewportTag() {
    const tag = document.querySelector("meta[name=viewport]");
    const blocksZoom = /user-scalable\s*=\s*(no|0)|maximum-scale\s*=\s*1(\.0+)?\s*(,|$)/.test(tag?.content ?? "");
    if (tag && !blocksZoom) return [];
    const detail = tag ? `"${tag.content}" stops people from zooming in` : "phones show a shrunken desktop page";
    return [{ check: "no-viewport", where: "<head>", kind: "viewport", detail }];
  }

  const isLocked = (axis) => /hidden|clip/.test(styleOf(ui.pageScroller())[`overflow${axis}`]);

  function hideForMeasuring(element) {
    const attribute = element.getAttribute("style");
    const declared = element.style.cssText;
    element.style.setProperty("transition", "none", "important");
    element.style.setProperty("display", "none", "important");
    return () => {
      if (attribute === null) element.removeAttribute("style");
      else element.setAttribute("style", attribute);
      // NOTE: a content security policy may ignore the attribute, but never what a script declares.
      if (element.style.cssText !== declared) element.style.cssText = declared;
    };
  }

  function rememberScrolling() {
    const scrolled = [document.scrollingElement, ...ui.elementsIn(document.body)]
      .map((element) => ({ element, left: element.scrollLeft, top: element.scrollTop }))
      .filter(({ left, top }) => left !== 0 || top !== 0);
    return () => scrolled.forEach(({ element, left, top }) => element.scrollTo({ left, top, behavior: "instant" }));
  }

  /** Content that was taken away and put back plays its animations again from the start. */
  function rememberAnimations() {
    const keyOf = ({ effect, animationName }) => [effect?.target, effect?.pseudoElement, animationName];
    const isSame = (a, b) => keyOf(a).every((part, index) => part === keyOf(b)[index]);
    const known = document
      .getAnimations()
      .map((animation) => ({ animation, time: animation.currentTime, isPaused: animation.playState === "paused" }));
    return () => {
      for (const animation of document.getAnimations()) {
        if (known.some((before) => before.animation === animation)) continue;
        const before = known.find((other) => isSame(other.animation, animation));
        if (before) {
          if (before.time !== null) animation.currentTime = before.time;
          if (before.isPaused) animation.pause();
        } else if (Number.isFinite(animation.effect?.getComputedTiming().endTime)) animation.finish();
      }
    };
  }

  function scrollBoxLeftBehind(element) {
    const clips = new Set(clippers(element).map(({ box }) => box));
    return [...selfAndAncestors(parentOf(element))].find(
      (box) => box !== document.body && box !== document.documentElement && !clips.has(box) && clipsSideways(box),
    );
  }

  const clipsSideways = (box) => !ui.isInlineText(box) && styleOf(box).overflowX !== "visible";
  const isFixed = (element) => [...selfAndAncestors(element)].some((item) => styleOf(item).position === "fixed");

  /** Text that does not wrap can reach further than the box it stands in. */
  function rightOf(element) {
    const { right } = element.getBoundingClientRect();
    const mayStickOut = element.scrollWidth > element.clientWidth + 1 && !clipsSideways(element);
    if (!mayStickOut || ui.isInlineText(element)) return right + scrollX;
    const range = document.createRange();
    const texts = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.data.trim());
    const ends = texts.map((node) => {
      range.selectNodeContents(node);
      return range.getBoundingClientRect().right;
    });
    return Math.max(right, ...ends) + scrollX;
  }

  const endsOutside = (element) => rightOf(element) > document.documentElement.clientWidth + 1;
  const widensPage = (element) =>
    endsOutside(element) && clippers(element).every(({ box }) => box === element || endsOutside(box));

  function ownerOfWidthWithoutContent(element, right) {
    let owner = element;
    for (const box of selfAndAncestors(parentOf(element))) {
      if (rightOf(box) < right - 1 || !widensPage(box)) break;
      owner = box;
    }
    return owner;
  }

  /** Hidden and transparent elements widen the page as well, so this does not ask whether they can be seen. */
  function outermostContent() {
    const wide = [...ui.elementsIn(document.body)].filter(
      (element) => !element.ownerSVGElement && element.checkVisibility() && widensPage(element),
    );
    const parents = new Set(wide.map(parentOf));
    const innermost = wide.filter((element) => !parents.has(element));
    const furthest = Math.max(...innermost.map(rightOf));
    return innermost.filter((element) => rightOf(element) >= furthest - 1);
  }

  function temporaryHiding() {
    const shows = new Map();
    const hide = (element) => {
      if (!shows.has(element)) shows.set(element, hideForMeasuring(element));
    };
    return {
      hide,
      widthWith(element) {
        shows.get(element)();
        shows.delete(element);
        const width = document.documentElement.scrollWidth;
        hide(element);
        return width;
      },
      showAll: () => [...shows.values()].reverse().forEach((show) => show()),
    };
  }

  /** Tabs or columns beside each other are one cause. Blocks below each other are not. */
  const isAlike = (a, b) =>
    parentOf(a) === parentOf(b) &&
    /flex|grid/.test(styleOf(parentOf(a)).display) &&
    a.tagName === b.tagName &&
    a.className === b.className &&
    !a.id &&
    !b.id;

  function causesAmong(suspects, { right, excess, hiding, causes }) {
    const widthWithout = document.documentElement.scrollWidth;
    for (const element of suspects.slice(0, MAX_WIDTH_SUSPECTS)) {
      if (causes.has(element.closest("table")) || hiding.widthWith(element) <= widthWithout + 1) continue;
      const owner = ownerOfWidthWithoutContent(element, right);
      const table = owner.closest("table");
      const isRepeated = [...causes.values()].some((cause) => isAlike(cause.element, owner));
      if (!isRepeated) causes.set(table ?? owner, { element: owner, excess });
      if (table) hiding.hide(table);
    }
  }

  function causesOfWidth() {
    const page = document.documentElement;
    const restoreScrolling = rememberScrolling();
    const finishRestarted = rememberAnimations();
    const isTooWide = () => page.scrollWidth > page.clientWidth + 1;
    const deadline = performance.now() + MAX_WIDTH_TIME;
    const hiding = temporaryHiding();
    const causes = new Map();
    try {
      while (isTooWide()) {
        if (performance.now() > deadline) {
          ui.limitsReached.push("the page is so large that not everything that makes it too wide was looked for");
          break;
        }
        const widthBefore = page.scrollWidth;
        const suspects = outermostContent();
        if (suspects.length === 0) break;
        const right = Math.max(...suspects.map(rightOf));
        suspects.forEach(hiding.hide);
        const excess = widthBefore - page.clientWidth;
        if (page.scrollWidth < widthBefore) causesAmong(suspects, { right, excess, hiding, causes });
      }
    } finally {
      hiding.showAll();
      finishRestarted();
      restoreScrolling();
    }
    return [...causes.values()];
  }

  function pageTooWide() {
    const page = document.documentElement;
    const excess = page.scrollWidth - page.clientWidth;
    if (excess <= 1 || isLocked("X")) return [];
    const causes = causesOfWidth().slice(0, 3);
    return (causes.length > 0 ? causes : [{ element: document.body, excess }]).map(({ element, excess }) => {
      const box = scrollBoxLeftBehind(element);
      const escape = box ? `. It is positioned past ${describe(box)}: give that box position:relative` : "";
      return finding(
        "page-too-wide",
        element,
        `the page is ${excess}px wider than the screen because of this${escape}`,
      );
    });
  }

  function canBeReadInFull({ element, text }) {
    const near = [...selfAndAncestors(element)].slice(0, 4);
    const start = text.slice(0, 20);
    return near.some(
      (current) =>
        current.title.includes(start) ||
        current.getAttribute("aria-label")?.includes(start) ||
        current.matches("[data-slot=tooltip-trigger],[data-tooltip],[aria-describedby]") ||
        current.parentElement?.querySelector(":scope > button[aria-expanded]"),
    );
  }

  function horizontalLoss(run, clip) {
    const right = Math.max(...run.lines.map((line) => line.right));
    const left = Math.min(...run.lines.map((line) => line.left));
    const isPartlyVisible = right > clip.left + 4 && left < clip.right - 4;
    return isPartlyVisible ? Math.max(right - clip.right, clip.left - left) : 0;
  }

  function verticalLoss(run, clip) {
    const losses = run.lines.map((line) => {
      const seen = Math.min(line.bottom, clip.bottom) - Math.max(line.top, clip.top);
      return seen > 1 && seen < line.height * 0.65 ? line.height - seen : 0;
    });
    return Math.max(...losses);
  }

  /**
   * With overflow-x hidden the page never scrolls sideways, which hides the fault and the content with it. What lies
   * left of the page is lost either way.
   */
  function cutAtScreenEdge(runs) {
    const screen = { left: -scrollX, right: isLocked("X") ? document.documentElement.clientWidth : Infinity };
    const boxes = controls().map((element) => ({ element, lines: [element.getBoundingClientRect()] }));
    return [...runs, ...boxes].flatMap((run) => {
      const { element } = run;
      const lost = horizontalLoss(run, screen);
      if (lost <= SLACK * 2 || isMoving(element) || isFixed(element)) return [];
      if (clippers(element).some(({ style }) => style.overflowX !== "visible")) return [];
      const detail = `${round(lost)}px of it lies outside the screen, and the page cannot scroll there`;
      return [finding("text-cut-off", element, detail)];
    });
  }

  function cutText(runs) {
    const found = [];
    for (const run of runs) {
      let canScrollX = false;
      let canScrollY = false;
      for (const { box, style } of clippers(run.element)) {
        const clip = edges(box);
        const lostX = canScrollX || isScrollable(style.overflowX) ? 0 : horizontalLoss(run, clip);
        const lostY = canScrollY || isScrollable(style.overflowY) ? 0 : verticalLoss(run, clip);
        canScrollX ||= isScrollable(style.overflowX);
        canScrollY ||= isScrollable(style.overflowY);
        const lost = Math.max(lostX, lostY);
        if (lost <= SLACK || isMoving(run.element)) continue;
        const isDeliberate =
          style.textOverflow === "ellipsis" || style.webkitLineClamp !== "none" || style.maskImage !== "none";
        if (!isDeliberate) {
          found.push(
            finding("text-cut-off", run.element, `${round(lost)}px of the text is hidden by ${describe(box)}`),
          );
        } else if (!canBeReadInFull(run)) {
          found.push(finding("text-truncated", run.element, "ends in an ellipsis and nothing shows the full text"));
        }
        break;
      }
    }
    return found;
  }

  function unreachable(runs) {
    const page = document.documentElement;
    const found = [];
    if (isLocked("Y") && !openLayer() && page.scrollHeight > innerHeight + 24) {
      const hidden = runs.filter((run) => run.box.top > innerHeight && clippers(run.element).length === 0);
      if (hidden.length > 0) {
        found.push(finding("out-of-reach", hidden[0].element, `below the screen, and the page has overflow hidden`));
      }
    }
    const lostIn = { below: new Map(), "to the right of": new Map() };
    const note = (side, box, run) => lostIn[side].set(box, [...(lostIn[side].get(box) ?? []), run]);
    for (const run of runs.filter(({ element }) => !isMoving(element))) {
      for (const { box, style } of clippers(run.element)) {
        const clip = edges(box);
        const isCollapsed = clip.bottom - clip.top < 120;
        if (!isScrollable(style.overflowY) && !isCollapsed && run.box.top >= clip.bottom - 1) note("below", box, run);
        else if (isScrollable(style.overflowX) || isSlide(run.element, box)) break;
        else if (style.overflowX !== "visible" && run.box.left >= clip.right - 1) note("to the right of", box, run);
        else if (!isScrollable(style.overflowY)) continue;
        break;
      }
    }
    for (const [side, boxes] of Object.entries(lostIn)) {
      for (const [box, lost] of boxes) {
        const detail = `${lost.length} pieces of text lie ${side} the edge of ${describe(box)}, which cannot scroll`;
        found.push(finding("out-of-reach", lost[0].element, detail));
      }
    }
    return found;
  }

  /** Carousels and sliding panels keep the next page beside the visible one on purpose. */
  function isSlide(element, box) {
    for (const current of selfAndAncestors(element)) {
      if (current === box) return false;
      if (establishesBlock(styleOf(current))) return true;
    }
    return false;
  }

  /** A menu inside a box with overflow loses whatever sticks out of that box. */
  function cutPopup() {
    const layer = openLayer();
    if (!layer || layer.matches(":modal,:popover-open")) return [];
    const own = layer.getBoundingClientRect();
    return clippers(layer)
      .filter(({ box }) => box !== layer && !layer.contains(box))
      .flatMap(({ box }) => {
        const clip = edges(box);
        const lost = Math.max(
          own.right - clip.right,
          clip.left - own.left,
          own.bottom - clip.bottom,
          clip.top - own.top,
        );
        if (lost <= SLACK || isMoving(layer)) return [];
        return [finding("popup-cut", layer, `${round(lost)}px of it is hidden by ${describe(box)}`)];
      })
      .slice(0, 1);
  }

  function outsideScreen() {
    const width = document.documentElement.clientWidth;
    const layer = openLayer();
    const floating = shownElements(layer ?? document.body).filter(
      (element) => element === layer || styleOf(element).position === "fixed",
    );
    const found = [];
    for (const element of floating) {
      const box = element.getBoundingClientRect();
      const content = [...controls(element), ...ui.textRuns(element).map((run) => run.element)];
      const isLost = (item) => {
        const part = item.getBoundingClientRect();
        const isOutside = part.bottom > innerHeight + 1 || part.top < -1 || part.right > width + 1 || part.left < -1;
        return (
          isOutside &&
          !clippers(item).some(({ style }) => isScrollable(style.overflowY) || isScrollable(style.overflowX))
        );
      };
      const lost = content.filter(isLost);
      if (lost.length === 0 || isMoving(element)) continue;
      const over = Math.max(box.bottom - innerHeight, box.right - width, -box.left, -box.top);
      found.push(finding("outside-screen", lost[0], `${round(over)}px of ${describe(element)} is outside the screen`));
    }
    return found;
  }

  const isPainted = (color) => !/^(transparent|rgba\(\d+, \d+, \d+, 0\)|.*\/ 0\))$/.test(color);

  function colourBehind(element) {
    for (const current of selfAndAncestors(parentOf(element))) {
      if (isPainted(styleOf(current).backgroundColor)) return styleOf(current).backgroundColor;
    }
    return "rgb(255, 255, 255)";
  }

  function paintedSides(element) {
    const style = styleOf(element);
    const hasFill =
      style.backgroundImage !== "none" ||
      (isPainted(style.backgroundColor) && colourBehind(element) !== style.backgroundColor);
    const side = (name) =>
      hasFill || (parseFloat(style[`border${name}Width`]) >= 1 && isPainted(style[`border${name}Color`]));
    return { left: side("Left"), right: side("Right"), top: side("Top"), bottom: side("Bottom"), hasFill };
  }

  function visibleBox(element) {
    for (const current of selfAndAncestors(element)) {
      if (current === document.body || current === document.documentElement) return null;
      const sides = paintedSides(current);
      if (sides.left && sides.right) return { box: current, sides };
      if (/absolute|fixed/.test(styleOf(current).position)) return null;
    }
    return null;
  }

  function textAgainstEdges(runs) {
    const found = [];
    const width = document.documentElement.clientWidth;
    for (const run of runs) {
      const left = Math.min(...run.lines.map((line) => line.left));
      const right = Math.max(...run.lines.map((line) => line.right));
      const container = visibleBox(run.element);
      if (!container) {
        const isScrolled = clippers(run.element).some(({ style }) => isScrollable(style.overflowX));
        const touches = left >= 0 && left < 8 && run.text.length > 3 && !openLayer();
        if (touches && !isScrolled)
          found.push(finding("text-at-edge", run.element, `${round(left)}px from the edge of the screen`));
        continue;
      }
      const { box } = container;
      const inside = edges(box);
      if (Math.max(right - inside.right, inside.left - left) > SLACK) {
        const isClipped = clippers(run.element).some((clip) => box.contains(clip.box));
        if (!isClipped && !isMoving(run.element)) {
          const over = round(Math.max(right - inside.right, inside.left - left));
          found.push(finding("text-spills-out", run.element, `sticks ${over}px out of ${describe(box)}`));
        }
        continue;
      }
      const gapLeft = left - inside.left;
      const gapRight = inside.right - right;
      const isInline = styleOf(box).display === "inline";
      const isCentredGlyph = [...run.text].length <= 3 && Math.abs(gapLeft - gapRight) < 3;
      const isTruncated = run.element.scrollWidth > run.element.clientWidth + 1;
      const isWholeScreen = inside.right - inside.left >= width - 1;
      const smallest = Math.min(gapLeft, gapRight);
      if (!isInline && !isCentredGlyph && !isTruncated && smallest < (isWholeScreen ? 8 : 4)) {
        found.push(
          finding("text-at-edge", run.element, `${Math.max(0, round(smallest))}px from the edge of ${describe(box)}`),
        );
      }
    }
    return found;
  }

  /** Columns people only find by scrolling a table sideways, which few notice. */
  function hiddenSideways() {
    return shownElements()
      .filter((element) => isScrollable(styleOf(element).overflowX) && element.scrollWidth > element.clientWidth + 8)
      .filter((element) => element.clientWidth > 280 && element.querySelector("table,[role=row]"))
      .flatMap((element) => {
        const heads = [...element.querySelectorAll("tr:first-child > *, [role=row]:first-child > *")];
        const edge = element.getBoundingClientRect().right;
        const hidden = heads.filter((head) => head.getBoundingClientRect().right > edge + head.offsetWidth / 2);
        if (hidden.length === 0) return [];
        const names = [...new Set(hidden.map(ui.nameOf).filter(Boolean))].slice(0, 3).join(", ");
        const spare = innerWidth - element.clientWidth;
        const waste = spare > innerWidth * 0.3 ? `, while ${spare}px of the window is used for something else` : "";
        const detail = `${hidden.length} of ${heads.length} columns are out of sight (${names})${waste}`;
        return [finding("hidden-sideways", element, detail)];
      });
  }

  function longLines(runs) {
    return runs
      .filter(({ text, lines }) => lines.length >= 3 && text.length / lines.length > LONGEST_LINE)
      .map(({ element, text, lines }) =>
        finding("long-lines", element, `about ${round(text.length / lines.length)} characters in a line`),
      );
  }

  function actionOutOfSight() {
    const dialog = ui.openDialog();
    if (!dialog) return [];
    const buttons = [...dialog.querySelectorAll("button")].filter((button) => ui.isShown(button) && !button.disabled);
    const action = buttons.find((button) => button.getAttribute("type") === "submit") ?? buttons.at(-1);
    const box = action?.getBoundingClientRect();
    const scroller = action && clippers(action).find(({ style }) => isScrollable(style.overflowY));
    if (!scroller || shared(box, edges(scroller.box)).height >= box.height / 2) return [];
    return [finding("action-out-of-sight", action, "the dialog's main button is hidden until you scroll")];
  }

  function checkLayout({ skipHitTests = false } = {}) {
    const runs = ui.textRuns();
    return [
      ...viewportTag(),
      ...pageTooWide(),
      ...cutText(runs),
      ...cutAtScreenEdge(runs),
      ...unreachable(runs),
      ...outsideScreen(),
      ...cutPopup(),
      ...textAgainstEdges(runs),
      ...hiddenSideways(),
      ...longLines(runs),
      ...actionOutOfSight(),
      ...ui.checkAlignment(runs),
      ...ui.checkCollisions(runs, { skipHitTests }),
    ];
  }

  Object.assign(ui, { checkLayout, isMoving, isPainted, paintedSides, shared });
})();
