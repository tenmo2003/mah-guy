(() => {
  const ui = globalThis.__checkUi;
  const { controls, describe, parentOf, selfAndAncestors, shownElements, styleOf } = ui;
  const LANDMARKS = "table,ul,ol,form,h1,h2,h3";
  const ERRORS = "[role=alert],[aria-invalid=true],[data-slot=field-error],[data-slot=form-message]";
  const MESSAGES = "[data-sonner-toast],[data-sonner-toaster],[data-slot=toast],[role=status],[role=alert],[role=log]";
  const JUMP = { least: 2, most: 80 };
  let before = null;

  /** Where an element is within its scrolled content, so that scrolling does not count as moving. */
  function placeOf(element) {
    let { left, top } = element.getBoundingClientRect();
    for (const current of selfAndAncestors(element)) {
      if (styleOf(current).position === "fixed") break;
      const box = parentOf(current);
      left += box?.scrollLeft ?? 0;
      top += box?.scrollTop ?? 0;
    }
    return { left, top };
  }

  function landmarks() {
    const all = [
      ...controls(document.body),
      ...shownElements(document.body).filter((element) => element.matches(LANDMARKS)),
    ];
    const isSticky = (element) => [...selfAndAncestors(element)].some((item) => styleOf(item).position === "sticky");
    return all.filter((element) => !element.closest(ui.REPEATED) && !isSticky(element));
  }

  /** Called right before a click. */
  function watchReaction(target) {
    before?.observer.disconnect();
    const seen = { changes: 0 };
    const observer = new MutationObserver((changes) => (seen.changes += changes.length));
    for (const root of new Set([document, target.getRootNode()])) {
      observer.observe(root, { subtree: true, childList: true, attributes: true, characterData: true });
    }
    document.addEventListener("toggle", () => seen.changes++, { capture: true, once: true });
    const places = new Map([target, ...landmarks()].map((element) => [element, placeOf(element)]));
    const scrolled = scrollY;
    before = {
      target,
      name: describe(target),
      isControl: target.matches(ui.CONTROLS),
      places,
      seen,
      observer,
      scrolled,
      url: location.href,
    };
  }

  /** A mail, phone or app link would start a program on the computer this runs on. */
  function keepInBrowser(event) {
    const link = event.composedPath().find((item) => item instanceof Element && item.matches("a[href]"));
    const address = event.type === "submit" ? event.submitter?.formAction || event.target.action : link?.href;
    if (!address || !URL.canParse(address)) return;
    if (/^(https?|file|blob|data|about|javascript):$/.test(new URL(address).protocol)) return;
    event.preventDefault();
    if (before) before.seen.changes++;
  }

  for (const type of ["click", "submit"]) addEventListener(type, keepInBrowser, { capture: true });

  function jumps() {
    const isMeantToExpand = before.target.matches("[aria-expanded],summary") && !ui.openLayer();
    if (isMeantToExpand) return [];
    const moved = [...before.places].flatMap(([element, old]) => {
      if (!element.isConnected || !ui.isShown(element)) return [];
      const now = placeOf(element);
      const [right, down] = [Math.round(now.left - old.left), Math.round(now.top - old.top)];
      const distance = Math.max(Math.abs(right), Math.abs(down));
      return distance >= JUMP.least && distance <= JUMP.most && isInSight(element) ? [{ element, right, down }] : [];
    });
    if (moved.length === 0) return [];
    const [{ element, right, down }] = moved;
    const way =
      Math.abs(down) >= Math.abs(right)
        ? `${Math.abs(down)}px ${down > 0 ? "down" : "up"}`
        : `${Math.abs(right)}px sideways`;
    const others = moved.length > 1 ? `, and ${moved.length - 1} more things with it` : "";
    return [
      {
        check: "jumps",
        where: describe(element),
        kind: before.name,
        detail: `moves ${way} when ${before.name} is clicked${others}`,
      },
    ];
  }

  function droppedFocus() {
    const { target, isControl, name } = before;
    const isGone = !target.isConnected || !ui.isShown(target) || target.matches(":disabled");
    if (!isControl || !isGone || document.activeElement !== document.body) return [];
    return [
      {
        check: "focus-dropped",
        where: name,
        kind: name,
        detail: "disappears or is disabled when used, and the focus goes nowhere",
      },
    ];
  }

  function noReaction() {
    const { target, isControl, name, seen, scrolled, url } = before;
    const isUnchanged = seen.changes === 0 && scrollY === scrolled && location.href === url;
    const expectsMore = isControl && !target.matches("input,select,textarea") && !ui.openLayer()?.contains(target);
    return isUnchanged && expectsMore
      ? [{ check: "dead-click", where: name, kind: name, detail: "clicking it changes nothing" }]
      : [];
  }

  function isInSight(element) {
    const parts = ui.visibleParts(element, [element.getBoundingClientRect()]);
    return parts.some(({ top, bottom }) => (top + bottom) / 2 > 0 && (top + bottom) / 2 < innerHeight);
  }

  /** A form that refuses to be sent has to show at least one of its reasons. */
  function unseenErrors() {
    const errors = [...ui.scope().querySelectorAll(ERRORS)].filter(ui.isShown);
    if (errors.length === 0 || errors.some(isInSight)) return [];
    const detail = `appears outside the visible part after ${before.name} is clicked`;
    return [{ check: "unseen-error", where: describe(errors[0]), kind: before.name, detail }];
  }

  /** A message that a click brought up goes away again, so nothing else counts it as a lasting cover. */
  const isPassingMessage = (element) => Boolean(before && element.closest(MESSAGES));

  function messagesOverControls() {
    const isFixed = (element) => [...selfAndAncestors(element)].some((item) => styleOf(item).position === "fixed");
    const covered = controls(document.body).flatMap((control) => {
      const { left, top, width, height } = control.getBoundingClientRect();
      const hit = document.elementFromPoint(left + width / 2, top + height / 2);
      const message = hit?.closest(MESSAGES);
      return message && isFixed(message) && !message.contains(control) ? [{ control, message }] : [];
    });
    if (covered.length === 0) return [];
    const [{ control, message }] = covered;
    const others = covered.length > 1 ? ` and ${covered.length - 1} more` : "";
    const detail = `lies on top of ${describe(control)}${others}`;
    return [{ check: "message-over-control", where: describe(message), kind: "message", detail }];
  }

  /** Called once everything has settled, before anything scrolls. */
  function checkReaction() {
    if (!before) return [];
    before.observer.disconnect();
    return [...jumps(), ...droppedFocus(), ...noReaction(), ...unseenErrors(), ...messagesOverControls()];
  }

  const lastClicked = () => before?.target ?? null;

  const BUSY = "[aria-busy=true],[role=progressbar],[class*=spin],[class*=skeleton],[class*=shimmer],.animate-pulse";

  function checkWaiting(mode) {
    const isBusy = [...document.querySelectorAll(BUSY)].some(ui.isShown);
    const isBlank = document.body.innerText.trim().length < 3;
    const say = (detail) => [{ check: "stuck", where: "the page", kind: mode, detail }];
    if (isBlank && !isBusy)
      return say(mode === "fail" ? "is blank when its requests fail" : "is blank while its requests run");
    return mode === "fail" && isBusy ? say("still shows that it is loading after its requests failed") : [];
  }

  Object.assign(ui, { MESSAGES, checkReaction, checkWaiting, isPassingMessage, lastClicked, watchReaction });
})();
