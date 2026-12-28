(() => {
  const ui = globalThis.__checkUi;
  const { finding, shorten, styleOf } = ui;
  const BROKEN_VALUE = /\bundefined\b|\bNaN\b|^null$|\[object \w+\]|Invalid Date|\$\{\w|\{\{\s*\w/;
  const RAW_DATA = [
    [/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i, "an internal id"],
    [/\d{4}-\d\d-\d\dT\d\d:\d\d/, "a date as computers store it"],
    [/\{"|\[\{|":\s*["\d[{]/, "JSON"],
    [/(^|\s)[a-z]+(_[a-z]+)+(\s|$)/, "a name from the code"],
    [/\b0\.\d{3,}|\d\.\d{4,}/, "a number with too many decimals"],
  ];
  const PLACEHOLDER = /\blorem ipsum\b|\bcoming soon\b|\bplaceholder\b/i;
  const NOTE_TO_SELF = /\b(TODO|FIXME)\b\s*[:(-]/;
  const SCAFFOLD_TITLE = /^(vite(\s*\+.*)?|react app|web|app|frontend|document|untitled|create next app|)$/i;
  const VERBATIM = "pre,code,kbd,samp,textarea,[contenteditable=true]";
  const UTILITY =
    /^(?:[\w-]+(?:\[[^\]]*\])?:)*-?(?:bg|text|border|ring|shadow|p[xytrbl]?|m[xytrbl]?|w|h|min-w|max-w|min-h|max-h|size|gap|rounded|font|leading|tracking|z|inset|top|right|bottom|left|grid-cols|col-span|space-[xy]|divide|opacity|fill|stroke|outline)-[\w./[\]()%#,-]+$/;

  function unformattedValues(runs) {
    const wording = runs.filter(
      ({ element }) => !element.closest(VERBATIM) && !/mono/i.test(styleOf(element).fontFamily.split(",")[0]),
    );
    const quote = (text) => `"${shorten(text, 60)}"`;
    const report = (check, pattern, what) =>
      wording
        .filter(({ text }) => pattern.test(text))
        .map(({ element, text }) => ({ ...finding(check, element, `${what}: ${quote(text)}`), kind: what }));
    return [
      ...report("broken-value", BROKEN_VALUE, "a value that is missing or not converted"),
      ...report("placeholder-text", PLACEHOLDER, "text that was meant to be replaced"),
      ...report("placeholder-text", NOTE_TO_SELF, "a note from the code"),
      ...RAW_DATA.flatMap(([pattern, what]) => report("raw-data", pattern, what)),
    ];
  }

  function scaffoldTitle() {
    const title = document.title.trim();
    if (!SCAFFOLD_TITLE.test(title)) return [];
    return [
      {
        check: "placeholder-text",
        where: "<title>",
        kind: "title",
        detail: `the tab says "${title}" instead of the page's name`,
      },
    ];
  }

  function* rulesIn(rules) {
    for (const rule of rules) {
      if (rule.selectorText) yield rule.selectorText;
      if (rule.cssRules) yield* rulesIn(rule.cssRules);
    }
  }

  /** Tailwind drops a class it does not know without a word, so the element just stays unstyled. */
  function classesWithoutRule() {
    let selectors;
    try {
      selectors = [...document.styleSheets].flatMap((sheet) => [...rulesIn(sheet.cssRules)]).join("\n");
    } catch {
      return [];
    }
    const hasRule = (token) => selectors.includes(`.${CSS.escape(token)}`);
    const owners = new Map();
    for (const element of ui.shownElements()) {
      for (const token of element.classList) if (UTILITY.test(token) && !owners.has(token)) owners.set(token, element);
    }
    const tokens = [...owners.keys()];
    const dead = tokens.filter((token) => !hasRule(token));
    const usesUtilities = tokens.length >= 10 && dead.length < tokens.length / 2;
    if (!usesUtilities) return [];
    return dead.map((token) => ({
      ...finding("dead-class", owners.get(token), `"${token}" has no rule in the page's CSS`),
      kind: token,
    }));
  }

  const checkLeftovers = () => [...unformattedValues(ui.textRuns()), ...scaffoldTitle(), ...classesWithoutRule()];

  Object.assign(ui, { checkLeftovers });
})();
