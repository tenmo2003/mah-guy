(() => {
  const ui = globalThis.__checkUi;
  let resting = new Map();
  let hasLeftPage = false;
  let focusedAtStart = null;
  let judged = new WeakSet();
  let listed = new WeakSet();
  let frame = null;
  let previous = null;

  /** While the focus is inside an embedded page, this page only sees the frame around it. */
  const isFrame = (element) => element.matches("iframe,frame,object,embed");

  /** The document only names the web component around the focus, not what has it inside. */
  function focusedElement() {
    let element = document.activeElement;
    while (element?.shadowRoot?.activeElement) element = element.shadowRoot.activeElement;
    return element;
  }

  const outerOf = (element) => element?.parentElement ?? element?.getRootNode().host;
  const isInside = (outer, element) => [...ui.selfAndAncestors(element)].includes(outer);

  function looks(element, focusedNow = null) {
    const nearby = [
      [element],
      [element, "::before"],
      [element, "::after"],
      [outerOf(element)],
      [outerOf(outerOf(element))],
      [element.nextElementSibling],
      [element.firstElementChild],
    ];
    return nearby.map(([item, pseudo]) => {
      if (item && item === focusedNow) return null;
      if (!item) return "";
      const style = getComputedStyle(item, pseudo);
      if (pseudo && style.content === "none") return "";
      const outline =
        style.outlineStyle === "none" ? "" : `${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`;
      return [
        outline,
        style.boxShadow,
        style.borderColor,
        style.backgroundColor,
        style.color,
        style.textDecorationLine,
        pseudo && style.opacity,
      ].join("|");
    });
  }

  /** A hidden checkbox or radio inside a styled label is fine: the label is what people see. */
  function visibleStandIn(element) {
    if (ui.isShown(element)) return element;
    const label = element.closest("label") ?? element.labels?.[0];
    return label && ui.isShown(label) ? label : null;
  }

  function startFocusWalk() {
    const still = document.createElement("style");
    still.textContent = "*,*::before,*::after{transition:none!important;scroll-behavior:auto!important}";
    document.head.append(still);
    const layer = ui.scope();
    const elements = [...ui.elementsIn(layer)];
    for (const { shadowRoot } of elements) shadowRoot?.append(still.cloneNode(true));
    hasLeftPage = false;
    judged = new WeakSet();
    frame = null;
    previous = null;
    if (!ui.openLayer()) {
      focusedElement()?.blur();
      scrollTo({ top: 0, behavior: "instant" });
    }
    const stops = elements.filter((element) => element.tabIndex >= 0 || isFrame(element));
    listed = new WeakSet(stops);
    resting = new Map(stops.map((element) => [element, looks(visibleStandIn(element) ?? element)]));
    const active = focusedElement();
    focusedAtStart = resting.has(active) && active.matches(":focus-visible") ? active : null;
  }

  function hiddenFocus(element) {
    const { left, top, width, height } = element.getBoundingClientRect();
    const hit = element.getRootNode().elementFromPoint(left + width / 2, top + height / 2);
    if (!hit || isInside(element, hit) || isInside(hit, element) || ui.isPassingMessage(hit)) return [];
    const bar = [...ui.selfAndAncestors(hit)].find((item) => /sticky|fixed/.test(getComputedStyle(item).position));
    if (!bar || isInside(bar, element)) return [];
    return [ui.finding("focus-hidden", element, `has the focus while ${ui.describe(bar)} covers it`)];
  }

  const lostFocus = (element) => ui.finding("focus-lost", element, "takes the focus but cannot be seen");

  function invisibleFocus(element, focused, atRest) {
    const showsCaret = element.matches(
      "input:not([type=checkbox],[type=radio],[type=button],[type=submit],[type=range]),textarea",
    );
    if (showsCaret || focused.some((look, index) => atRest[index] !== null && look !== atRest[index])) return [];
    return [
      {
        ...ui.finding("focus-invisible", element, "looks the same with and without keyboard focus"),
        kind: [element.tagName, element.dataset.slot, element.getAttribute("role")].join(),
      },
    ];
  }

  /** A dialog opens with the focus on something. How that looks at rest shows once the focus has moved on. */
  function judgeFocusedAtStart(current) {
    const element = focusedAtStart;
    if (!element || element === current) return [];
    const focused = resting.get(element);
    focusedAtStart = null;
    resting.delete(element);
    judged.add(element);
    return element.isConnected
      ? invisibleFocus(element, focused, looks(visibleStandIn(element) ?? element, current))
      : [];
  }

  function focusStop() {
    const element = focusedElement();
    const isStuck = element === (previous ?? focusedAtStart);
    previous = element;
    const earlier = judgeFocusedAtStart(element);
    if (!element || element === document.body) {
      // NOTE: behind a dialog at the end of the document comes the browser itself. Only the next Tab enters the page.
      const mayEnterPage = !hasLeftPage && ui.openDialog() && ui.isModal(ui.openDialog());
      hasLeftPage = true;
      return { done: !mayEnterPage, findings: earlier };
    }
    if (element === focusedAtStart) {
      return { done: resting.size === 1, isUnknown: true, lostAt: ui.describe(element), findings: earlier };
    }
    if (judged.has(element)) return { done: resting.size === 0, findings: earlier };
    if (isFrame(element) && (resting.has(element) || element === frame)) {
      frame = element;
      const isLost = resting.delete(element) && !ui.isShown(element);
      return { findings: isLost ? [...earlier, lostFocus(element)] : earlier };
    }
    const before = resting.get(element);
    resting.delete(element);
    if (!before) {
      const layer = ui.openLayer();
      const hasLeftLayer = Boolean(layer) && !isInside(layer, element);
      const isListed = listed.has(element);
      const lostAt = isListed && !isStuck ? null : ui.describe(element);
      return { done: isListed && resting.size === 0, isUnknown: true, lostAt, hasLeftLayer, findings: earlier };
    }
    const seen = visibleStandIn(element);
    if (!seen) return { findings: [...earlier, lostFocus(element)] };
    return { findings: [...earlier, ...invisibleFocus(element, looks(seen), before), ...hiddenFocus(element)] };
  }

  /** Going back up is what brings the focus under a sticky header. */
  function focusStopBackwards() {
    const element = focusedElement();
    const isOutside = !element || element === document.body || !isInside(ui.scope(), element);
    if (isOutside) return { done: true };
    return { findings: isFrame(element) ? [] : hiddenFocus(element) };
  }

  /** Leaves nothing focused, because a skip link only shows itself while it has the focus. */
  function endFocusWalk() {
    if (!ui.openLayer()) focusedElement()?.blur();
  }

  Object.assign(ui, { endFocusWalk, focusStop, focusStopBackwards, startFocusWalk });
})();
