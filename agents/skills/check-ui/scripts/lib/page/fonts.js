(() => {
  const ui = globalThis.__checkUi;
  const { finding, styleOf } = ui;
  const COMES_WITH_THE_SYSTEM =
    /^(serif|sans-serif|monospace|cursive|fantasy|math|emoji|inherit|system-ui|ui-.*|-apple-.*|apple .*|blinkmacsystemfont|segoe .*|sf .*|new york|helvetica.*|arial.*|roboto.*|noto .*|georgia|times.*|menlo|monaco|consolas|cascadia .*|courier.*|cambria|calibri|candara|tahoma|verdana|trebuchet ms|lucida .*|palatino.*|book antiqua|avenir.*|optima|futura|gill sans.*|baskerville|didot|garamond|iowan old style|charter|hoefler text|impact|ubuntu.*|cantarell|dejavu .*|liberation .*|hiragino .*|yu .*|meiryo|ms .*|microsoft .*|pingfang .*|songti .*|heiti .*|malgun .*|simsun|simhei)$/i;
  const canvas = document.createElement("canvas").getContext("2d");
  const bare = (family) => family.trim().replace(/^["']|["']$/g, "");

  /** document.fonts.check() cannot tell, because it also says yes to a name nobody has heard of. */
  function isInstalled(family) {
    const widthIn = (stack) => {
      canvas.font = `72px ${stack}`;
      return canvas.measureText("mmmmmmmmmmlli10WQ@&").width;
    };
    return ["monospace", "serif"].some((base) => widthIn(`"${family}", ${base}`) !== widthIn(base));
  }

  function fontsNotLoaded(runs) {
    const faces = Map.groupBy([...document.fonts], (font) => bare(font.family).toLowerCase());
    const wanted = new Map(runs.map(({ element }) => [bare(styleOf(element).fontFamily.split(",")[0]), element]));
    return [...wanted].flatMap(([family, element]) => {
      if (COMES_WITH_THE_SYSTEM.test(family)) return [];
      const declared = faces.get(family.toLowerCase());
      if (declared ? declared.some(({ status }) => status === "loaded") : isInstalled(family)) return [];
      const reason = declared ? "does not load" : "is never loaded by the page and not installed here";
      return [{ ...finding("font-missing", element, `"${family}" ${reason}, so another font is shown`), kind: family }];
    });
  }

  /** A Latin font never has these, so a second font beside it is how such text is meant to be set. */
  const HAS_OWN_FONT =
    /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Script=Thai}\p{Script=Arabic}\p{Script=Hebrew}\p{Script=Devanagari}]/u;

  function fontSamples() {
    const samples = new Map();
    for (const { element, text } of ui.textRuns(document.body)) {
      const hasAccents =
        /[^\P{L}A-Za-z]/u.test(text) && !/\p{Extended_Pictographic}/u.test(text) && !HAS_OWN_FONT.test(text);
      const { fontFamily, fontWeight, fontStyle } = styleOf(element);
      const key = [fontFamily, fontWeight, fontStyle].join();
      if (hasAccents && (samples.get(key)?.length ?? 0) < 4) samples.set(key, [...(samples.get(key) ?? []), element]);
    }
    return [...samples.values()].flat();
  }

  const lettersFinding = (element) => finding("letters-missing", element, "");

  Object.assign(ui, { fontSamples, fontsNotLoaded, lettersFinding });
})();
