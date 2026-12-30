(() => {
  const ui = globalThis.__checkUi;
  const { controls, describe, finding, isMoving, isPainted, openLayer, paintedSides, selfAndAncestors, shared } = ui;
  const { shownElements, styleOf } = ui;
  const round = Math.round;
  const MAX_HIT_TESTS = 5000;

  // Glyphs fill only the middle of a line's box, so tight line heights are not an overlap.
  const inked = (line) => ({
    left: line.left,
    right: line.right,
    top: line.top + line.height * 0.24,
    bottom: line.bottom - line.height * 0.24,
  });

  function stackingRoot(element) {
    return [...selfAndAncestors(element)].find((current) => /fixed|sticky/.test(styleOf(current).position)) ?? null;
  }

  function hidesWhatIsBelow(element, other) {
    for (const current of selfAndAncestors(element)) {
      if (current.contains(other)) return false;
      const style = styleOf(current);
      if (style.backgroundImage !== "none" || isPainted(style.backgroundColor)) return true;
    }
    return false;
  }

  function overlappingContent(runs) {
    const graphics = shownElements()
      .filter((element) => element.matches("svg,img") && element.getBoundingClientRect().width <= 48)
      .map((element) => ({ element, lines: [element.getBoundingClientRect()], isGraphic: true }));
    const pieces = [...runs, ...graphics]
      .filter((piece) => !isMoving(piece.element))
      .flatMap((piece) => {
        const root = stackingRoot(piece.element);
        return ui
          .visibleParts(piece.element, piece.lines)
          .map((line) => ({ ...piece, root, area: piece.isGraphic ? line : inked(line) }));
      })
      .sort((a, b) => a.area.top - b.area.top);
    const found = [];
    for (const [index, piece] of pieces.entries()) {
      for (let next = index + 1; next < pieces.length && pieces[next].area.top < piece.area.bottom; next++) {
        const other = pieces[next];
        if (piece.element === other.element || piece.root !== other.root || (piece.isGraphic && other.isGraphic))
          continue;
        if (piece.element.contains(other.element) && other.isGraphic) continue;
        const { width, height } = shared(piece.area, other.area);
        if (width <= 3 || height <= 3) continue;
        if (hidesWhatIsBelow(piece.element, other.element) || hidesWhatIsBelow(other.element, piece.element)) continue;
        found.push(
          finding("overlap", piece.element, `${round(width)}x${round(height)}px on top of ${describe(other.element)}`),
        );
      }
    }
    return found;
  }

  /** Axis and data labels are SVG text, which the browser never wraps or moves apart. */
  function collidingChartLabels() {
    return shownElements()
      .filter((element) => element.matches("svg") && !element.ownerSVGElement)
      .flatMap((svg) => {
        const isUpright = (label) => Math.abs(label.getScreenCTM()?.b ?? 0) < 0.01;
        const labels = [...svg.querySelectorAll("text")]
          .filter((label) => ui.isShown(label) && isUpright(label))
          .map((label) => ({ label, text: label.textContent.trim(), area: inked(label.getBoundingClientRect()) }));
        const clash = labels.flatMap((one, index) =>
          labels.slice(index + 1).flatMap((other) => {
            const { width, height } = shared(one.area, other.area);
            return width > 2 && height > 2 && one.text !== other.text ? [[one, other]] : [];
          }),
        );
        if (clash.length === 0) return [];
        const [[one, other]] = clash;
        const detail = `chart label "${one.text}" runs into "${other.text}", and ${clash.length - 1} more pairs`;
        return [finding("overlap", svg, detail)];
      });
  }

  function iconsOnFieldText() {
    return shownElements()
      .filter((element) => element.matches("input:not([type=checkbox],[type=radio],[type=range],[type=file]),select"))
      .flatMap((field) => {
        const outer = field.getBoundingClientRect();
        const style = styleOf(field);
        const text = {
          left: outer.left + parseFloat(style.paddingLeft),
          right: outer.right - parseFloat(style.paddingRight),
          top: outer.top,
          bottom: outer.bottom,
        };
        const icons = [...(field.parentElement?.querySelectorAll("svg,button,kbd") ?? [])].filter(ui.isShown);
        const onText = icons.find((icon) => {
          const { width, height } = shared(text, icon.getBoundingClientRect());
          return width > 3 && height > 3 && !field.contains(icon);
        });
        return onText
          ? [finding("overlap", field, `${describe(onText)} covers the space where the field's text goes`)]
          : [];
      });
  }

  function elementsAbove(element, { left, top, width, height }) {
    const stack = document.elementsFromPoint(left + width / 2, top + height / 2);
    const own = stack.findIndex((item) => element.contains(item) || item.contains(element));
    return own === -1 ? [] : stack.slice(0, own);
  }

  /** What still lies on an element after scrolling it to the middle, away from sticky bars and columns. */
  function coverOf(element, measure, isCover) {
    const look = () => {
      const [box] = ui.visibleParts(element, [measure()].filter(Boolean));
      return box && elementsAbove(element, box).find(isCover);
    };
    const box = measure();
    const isInView = box && box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth;
    if (isInView && !look()) return undefined;
    ui.bringToMiddle(element);
    return look();
  }

  function isPartOf(element, other) {
    const label = other.closest("label");
    return Boolean(label && (label.contains(element) || label.control === element));
  }

  function firstOf(items, what) {
    if (items.length > MAX_HIT_TESTS) {
      ui.limitsReached.push(`only the first ${MAX_HIT_TESTS} ${what} were checked for something lying on top`);
    }
    return items.slice(0, MAX_HIT_TESTS);
  }

  function coveredContent(runs) {
    const found = [];
    const range = document.createRange();
    for (const { node, element } of firstOf(runs, "texts")) {
      const firstLine = () => {
        range.selectNodeContents(node);
        return range.getClientRects()[0];
      };
      const hides = (item) => hidesWhatIsBelow(item, element) || item.matches("img,video,canvas");
      const cover = coverOf(element, firstLine, hides);
      if (cover && !cover.matches(ui.CONTROLS.concat(",label")) && !ui.isPassingMessage(cover)) {
        found.push(finding("covered", element, `hidden behind ${describe(cover)}`));
      }
    }
    for (const control of firstOf(controls(), "controls")) {
      if (styleOf(control).pointerEvents === "none" || styleOf(control).opacity === "0") continue;
      const cover = coverOf(
        control,
        () => control.getBoundingClientRect(),
        () => true,
      );
      if (cover && !isPartOf(control, cover) && !ui.isPassingMessage(cover)) {
        found.push(finding("covered", control, `clicks on it land on ${describe(cover)}`));
      }
    }
    return found;
  }

  function levelsTo(ancestor, element) {
    return [...selfAndAncestors(element)].indexOf(ancestor);
  }

  function areNeighbours(a, b) {
    const ancestor = [...selfAndAncestors(a.element)].find((current) => current.contains(b.element));
    return ancestor && levelsTo(ancestor, a.element) <= 4 && levelsTo(ancestor, b.element) <= 4;
  }

  function unevenRows(runs) {
    const reported = ui.unevenFields(runs).map((pair) => pair.map(({ element }) => element));
    const isBoxed = (element) => {
      const sides = paintedSides(element);
      return sides.left && sides.right;
    };
    const isTextLink = ({ element, isBoxed }) =>
      !isBoxed && element.matches("a,summary") && parseFloat(styleOf(element).paddingTop) < 2;
    const items = controls()
      .filter(
        (element) =>
          !element.matches("textarea,[type=range],[role=slider],[role=option]") && !element.querySelector(ui.CONTROLS),
      )
      .map((element) => ({ element, box: element.getBoundingClientRect(), isBoxed: isBoxed(element) }))
      .filter((item) => item.box.height >= 12 && item.box.height <= 72 && !isTextLink(item))
      .filter(({ element, box }) => ui.visibleParts(element, [box]).length > 0)
      .sort((a, b) => a.box.left - b.box.left);
    const found = [];
    for (const [index, item] of items.entries()) {
      const next = items.slice(index + 1).find((other) => {
        const { height } = shared(item.box, other.box);
        return other.box.left >= item.box.right - 2 && height >= Math.min(item.box.height, other.box.height) * 0.5;
      });
      if (!next || next.box.left - item.box.right > 160 || !areNeighbours(item, next)) continue;
      if (stackingRoot(item.element) !== stackingRoot(next.element)) continue;
      if (reported.some((pair) => pair.includes(item.element) && pair.includes(next.element))) continue;
      const heights = Math.abs(item.box.height - next.box.height);
      const centres = Math.abs(item.box.top + item.box.height / 2 - (next.box.top + next.box.height / 2));
      const bothBoxed = item.isBoxed && next.isBoxed;
      if (bothBoxed && heights >= 1 && heights <= 8) {
        const detail = `${round(item.box.height)}px high next to ${describe(next.element)}, which is ${round(next.box.height)}px`;
        found.push(finding("uneven-row", item.element, detail));
      } else if (centres > (bothBoxed ? 1.5 : 3)) {
        found.push(
          finding("uneven-row", item.element, `sits ${round(centres)}px off the middle of ${describe(next.element)}`),
        );
      }
    }
    return found;
  }

  /** A list or menu that opens over the control it belongs to hides what was chosen. */
  function popupOverTrigger() {
    const layer = openLayer();
    if (!layer || ui.openDialog()) return [];
    const trigger = controls(document.body).find(
      (element) =>
        element.getAttribute("aria-expanded") === "true" && !layer.contains(element) && !element.contains(layer),
    );
    if (!trigger) return [];
    const own = trigger.getBoundingClientRect();
    const { width, height } = shared(own, layer.getBoundingClientRect());
    const isCovered = width > 0 && height > 0 && width * height > own.width * own.height * 0.3;
    return isCovered ? [finding("popup-over-trigger", trigger, `${describe(layer)} opens on top of it`)] : [];
  }

  function checkCollisions(runs, { skipHitTests }) {
    return [
      ...overlappingContent(runs),
      ...collidingChartLabels(),
      ...iconsOnFieldText(),
      ...unevenRows(runs),
      ...popupOverTrigger(),
      ...(skipHitTests ? [] : coveredContent(runs)),
    ];
  }

  Object.assign(ui, { checkCollisions });
})();
