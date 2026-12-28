(() => {
  const ui = globalThis.__checkUi;
  const { describe, isShown } = ui;
  const TEXT_FIELDS =
    "input:not([type]),input[type=text],input[type=email],input[type=url],input[type=tel],input[type=password],textarea";
  const TYPED = "Not saved yet";
  let open = null;

  /** Text in a search box or picker is not worth keeping, so only fields of a form count. */
  function formFields(dialog) {
    if (!dialog || dialog.querySelectorAll("button,[type=submit]").length < 2) return [];
    return [...dialog.querySelectorAll(TEXT_FIELDS)].filter(
      (field) =>
        isShown(field) &&
        !field.matches(":disabled,[readonly],[role=combobox],[role=searchbox]") &&
        !/search|find|filter|tìm|lọc/i.test(ui.nameOf(field)),
    );
  }

  /** Remembers what a click has opened, before the text is stretched and the names with it. */
  function watchClosing() {
    const layer = ui.lastClicked() && ui.openLayer();
    const mayStay = !layer || layer.matches("[role=alertdialog]");
    const field = formFields(ui.openDialog()).findIndex(({ value }) => !value);
    open = mayStay
      ? null
      : { layer, name: describe(layer), trigger: ui.lastClicked(), field, kind: layer.getAttribute("role") };
    return Boolean(open);
  }

  function focusEmptyField() {
    const field = formFields(ui.openDialog())[open.field];
    field?.focus();
    return field ? TYPED : null;
  }

  const report = (check, detail) => ({ check, where: open.name, kind: `${check} ${open.kind}`, detail });

  function checkClosing(hasTyped) {
    const isStillOpen = open.layer.isConnected && isShown(open.layer);
    if (isStillOpen) {
      const asksFirst = hasTyped || ui.openLayer() !== open.layer;
      return { findings: asksFirst ? [] : [report("escape-ignored", "stays open when Escape is pressed")] };
    }
    const isFocusLost = !document.activeElement || document.activeElement === document.body;
    const offersUndo = [...document.querySelectorAll(ui.MESSAGES)].some((item) => item.querySelector("button"));
    return {
      findings: isFocusLost ? [report("focus-dropped", "closing it leaves the focus nowhere")] : [],
      mayBeLost: hasTyped && !offersUndo && Boolean(open.trigger?.isConnected),
    };
  }

  function pointAtTrigger() {
    open.trigger.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });
    const { left, top, width, height } = open.trigger.getBoundingClientRect();
    globalThis.__checkUiTarget = open.trigger;
    return { x: left + width / 2, y: top + height / 2 };
  }

  function checkTypedText() {
    const field = formFields(ui.openDialog())[open.field];
    const isGone = field && !field.value.includes(TYPED);
    return isGone ? [report("input-lost", "Escape closes it, and what was typed is gone without a question")] : [];
  }

  Object.assign(ui, { checkClosing, checkTypedText, pointAtTrigger, focusEmptyField, watchClosing });
})();
