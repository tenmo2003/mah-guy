(() => {
  const ui = globalThis.__checkUi;
  const { controls, describe, finding, isMoving, nameOf, paintedSides, selfAndAncestors, wordsIn } = ui;
  const FIELDS =
    "input:not([type=checkbox],[type=radio],[type=range],[type=button],[type=submit],[type=reset],[type=image])," +
    "select,textarea,[role=combobox]";
  const BUTTONS = "button,[role=button]";
  const ACTIONS = `${BUTTONS},a[href]`;
  const ROWS = "tr,li,article,[role=row],[role=listitem]";
  const MAX_LABEL_GAP = 96;
  const MAX_COLUMN_GAP = 160;
  const SLACK = 2;
  const round = Math.round;
  const boxOf = (element) => element.getBoundingClientRect();

  const isInView = (element) => ui.visibleParts(element, [boxOf(element)]).length > 0;

  function topOfLabelAbove(field, runs) {
    const namedBy = (field.getAttribute("aria-labelledby") ?? "").split(/\s+/).map((id) => document.getElementById(id));
    const labels = [...(field.labels ?? []), ...namedBy].filter(Boolean);
    const { top } = boxOf(field);
    const lines = runs
      .filter(({ element }) => !field.contains(element) && labels.some((label) => label.contains(element)))
      .flatMap((run) => run.lines);
    const first = Math.min(...lines.map((line) => line.top));
    const isBesideField = (line) => line.bottom > top + SLACK && line.top <= top;
    const isAbove = lines.length > 0 && !lines.some(isBesideField);
    return isAbove && first < top && top - first <= MAX_LABEL_GAP ? first : null;
  }

  function paintedFieldBox(field, label) {
    for (const current of selfAndAncestors(field)) {
      const box = boxOf(current);
      if (box.top <= label) break;
      const sides = paintedSides(current);
      if (sides.left && sides.right) return box;
    }
    return boxOf(field);
  }

  function unevenFields(runs) {
    const fields = controls()
      .filter((element) => element.matches(FIELDS) && !isMoving(element) && isInView(element))
      .map((element) => ({ element, label: topOfLabelAbove(element, runs) }))
      .filter(({ label }) => label !== null)
      .map(({ element, label }) => ({ element, label, box: paintedFieldBox(element, label) }))
      .sort((a, b) => a.box.left - b.box.left);
    return fields.flatMap((field, index) => {
      const next = fields
        .slice(index + 1)
        .find((other) => other.box.left >= field.box.right - SLACK && Math.abs(other.label - field.label) <= 3);
      if (!next || next.box.left - field.box.right > MAX_COLUMN_GAP) return [];
      return Math.abs(field.box.top - next.box.top) > 1.5 ? [[field, next]] : [];
    });
  }

  function checkFields(runs) {
    return unevenFields(runs).map((pair) => {
      const [upper, lower] = pair.sort((a, b) => a.box.top - b.box.top);
      const offset = round(lower.box.top - upper.box.top);
      const detail = `sits ${offset}px lower than ${describe(upper.element)} beside it, though their labels start on one line`;
      return finding("uneven-fields", lower.element, detail);
    });
  }

  function largestActionsOnlyBox(action, row) {
    const letters = (text) => text.replace(/\s+/g, "");
    let group = action;
    for (const current of selfAndAncestors(action)) {
      if (current === row) break;
      const actions = controls(current).filter((element) => element.matches(ACTIONS));
      if (letters(wordsIn(current)) !== letters(actions.map(wordsIn).join(""))) break;
      group = current;
    }
    return group;
  }

  function actionsOf(row) {
    const actions = controls(row).filter(
      (element) => element !== row && element.matches(ACTIONS) && element.closest(ROWS) === row && wordsIn(element),
    );
    const groups = new Map();
    for (const element of actions) {
      const group = largestActionsOnlyBox(element, row);
      groups.set(group, [...(groups.get(group) ?? []), { element, name: wordsIn(element), box: boxOf(element) }]);
    }
    return [...groups.values()].flatMap((members) => {
      const start = Math.min(...members.map(({ box }) => box.left));
      const end = Math.max(...members.map(({ box }) => box.right));
      return members.map((member) => ({ ...member, start, end }));
    });
  }

  function buttonsNamedOnce(row) {
    const actions = actionsOf(row);
    const isRepeated = ({ name }) => actions.filter((action) => action.name === name).length > 1;
    return actions.filter(
      (action) => action.element.matches(BUTTONS) && isInView(action.element) && !isRepeated(action),
    );
  }

  const near = (a, b) => Math.abs(a - b) <= SLACK;

  function mostCommon(places) {
    const alike = (place) => places.filter((other) => near(other.box.left, place.box.left)).length;
    return places.reduce((best, place) => (alike(place) > alike(best) ? place : best));
  }

  const sharesAnEdge = (group, other) => near(group.start, other.start) || near(group.end, other.end);

  function stackedRows() {
    const lists = new Map();
    for (const row of ui.shownElements().filter((element) => element.matches(ROWS))) {
      const { left, width } = boxOf(row);
      const key = `${round(left)} ${round(width)}`;
      const list = lists.get(row.parentElement) ?? new Map();
      lists.set(row.parentElement, list.set(key, [...(list.get(key) ?? []), row]));
    }
    return [...lists.values()].flatMap((list) => [...list.values()]).filter((rows) => rows.length >= 2);
  }

  function checkRowActions() {
    return stackedRows().flatMap((rows) => {
      const byName = new Map();
      for (const action of rows.filter((row) => !isMoving(row)).flatMap(buttonsNamedOnce)) {
        byName.set(action.name, [...(byName.get(action.name) ?? []), action]);
      }
      const strays = [...byName.values()].flatMap((places) => {
        const usual = mostCommon(places);
        return places
          .filter((place) => sharesAnEdge(place, usual))
          .filter((place) => !near(place.box.left, usual.box.left))
          .map((place) => ({ place, offset: round(Math.abs(place.box.left - usual.box.left)) }));
      });
      if (strays.length === 0) return [];
      const [{ place, offset }] = strays;
      const detail = `"${nameOf(place.element)}" sits ${offset}px to the side of where other rows have it`;
      return [finding("uneven-actions", place.element, detail)];
    });
  }

  const checkAlignment = (runs) => [...checkFields(runs), ...checkRowActions()];

  Object.assign(ui, { checkAlignment, unevenFields });
})();
