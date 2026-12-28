/**
 * Runs inside the page. Makes every text longer, the way real names and
 * translations are, so the layout checks can see what gives way.
 */
(() => {
  const ui = globalThis.__checkUi;

  /** Short labels grow most in translation, long sentences least. */
  function lengthen(text) {
    const words = text.split(" ");
    const target = text.length * (text.length <= 12 ? 2 : text.length <= 30 ? 1.6 : 1.35);
    let longer = text;
    for (let index = 0; longer.length < target; index++) longer += ` ${words[index % words.length]}`;
    return longer;
  }

  const isWording = (text) => /\p{L}{3}/u.test(text) && !/^https?:/.test(text);

  function stretchText() {
    for (const { node, element, text } of ui.textRuns()) {
      if (!isWording(text) || element.closest("pre,code,kbd,time,[aria-hidden=true]")) continue;
      node.data = lengthen(text);
    }
  }

  Object.assign(ui, { lengthen, stretchText });
})();
