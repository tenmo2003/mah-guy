/**
 * Runs inside the page. Counts the habits that make a page look generated, and
 * lists the sizes and colours in use. These are facts to question, not faults.
 */
(() => {
  const ui = globalThis.__checkUi;
  const { controls, nameOf, paintedSides, rgba, shorten, shownElements, styleOf, wordsIn } = ui;
  const REFLEX_FONTS =
    /^(inter|geist|space grotesk|bricolage grotesque|instrument (serif|sans)|fraunces|playfair display|dm (sans|serif display)|plus jakarta sans|outfit|syne|manrope|sora|cormorant( garamond)?|newsreader|crimson pro|ibm plex (sans|mono|serif)|jetbrains mono)( variable)?$/i;
  const HEADINGS = "h1,h2,h3,h4,[role=heading],[data-slot$=title]";
  const THINNEST_CONTENT = 8;
  const HUES = [
    [15, "red"],
    [45, "orange"],
    [68, "yellow"],
    [165, "green"],
    [200, "teal"],
    [242, "blue"],
    [292, "violet"],
    [345, "pink"],
    [361, "red"],
  ];

  const boxOf = (element) => element.getBoundingClientRect();
  const quote = (elements) =>
    [...new Set(elements.map(nameOf).filter(Boolean))]
      .slice(0, 3)
      .map((name) => `"${shorten(name, 28)}"`)
      .join(", ");
  const ascending = (values) => [...new Set(values)].sort((a, b) => a - b);

  function hueOf([red, green, blue]) {
    const strength = Math.max(red, green, blue) - Math.min(red, green, blue);
    if (strength === 0) return { strength, name: "grey" };
    const top = Math.max(red, green, blue);
    const sector =
      top === red
        ? ((green - blue) / strength + 6) % 6
        : top === green
          ? (blue - red) / strength + 2
          : (red - green) / strength + 4;
    return { strength, name: HUES.find(([end]) => sector * 60 < end)[1] };
  }

  const hex = ([red, green, blue]) =>
    `#${[red, green, blue].map((channel) => channel.toString(16).padStart(2, "0")).join("")}`;

  function roundedBoxes(elements) {
    return elements.filter((element) => {
      const { width, height } = boxOf(element);
      const sides = paintedSides(element);
      const isBox = sides.left && sides.right && sides.top && sides.bottom;
      return (
        isBox &&
        width >= 140 &&
        height >= 56 &&
        parseFloat(styleOf(element).borderTopLeftRadius) >= 4 &&
        !element.matches(ui.CONTROLS)
      );
    });
  }

  function deepestNesting(boxes) {
    return Math.max(0, ...boxes.map((box) => boxes.filter((outer) => outer.contains(box)).length));
  }

  function isPill(element) {
    const { width, height } = boxOf(element);
    const sides = paintedSides(element);
    const isRound = parseFloat(styleOf(element).borderTopLeftRadius) >= height / 2 - 1;
    const hasText = [...element.childNodes].some(
      (node) => node.nodeType === Node.TEXT_NODE && node.data.trim().length > 1,
    );
    return (
      isRound &&
      hasText &&
      height >= 14 &&
      height <= 34 &&
      width > height &&
      sides.left &&
      !element.matches(ui.CONTROLS)
    );
  }

  function isIconTile(element) {
    const { width, height } = boxOf(element);
    const isSquare = width >= 24 && width <= 80 && Math.abs(width - height) < 3;
    const holdsOnlyIcon =
      element.childElementCount === 1 && element.firstElementChild.matches("svg") && !element.textContent.trim();
    return isSquare && holdsOnlyIcon && paintedSides(element).hasFill && !element.matches(ui.CONTROLS);
  }

  /** One thick coloured edge on a box. Rules in tables, between sections and under tabs are ordinary. */
  function hasAccentStripe(element) {
    if (element.matches(`td,th,tr,hr,${ui.CONTROLS}`)) return false;
    const style = styleOf(element);
    const [top, right, bottom, left] = ["Top", "Right", "Bottom", "Left"].map((side) =>
      parseFloat(style[`border${side}Width`]),
    );
    const { width, height } = boxOf(element);
    const isStripe = (edge, opposite, across) => edge >= 2 && opposite < 2 && edge > across;
    const sides = paintedSides(element);
    const isBox = sides.hasFill || parseFloat(style.borderTopLeftRadius) > 0 || Math.min(right, bottom) >= 1;
    return (
      isBox &&
      width > 120 &&
      height > 28 &&
      ((sides.left && isStripe(left, right, bottom)) || (sides.top && isStripe(top, bottom, left)))
    );
  }

  /** Lines with a figure in them usually tell something. Whole sentences without one usually explain the heading. */
  function subtitledHeadings(headings) {
    return headings.filter((heading) => {
      const next = heading.nextElementSibling;
      if (!next || next.matches(`${HEADINGS},${ui.CONTROLS}`) || !ui.isShown(next)) return false;
      const text = wordsIn(next);
      const isExplanation = text.split(/\s+/).length >= 5 && text.length < 220 && !/\d/.test(text);
      const isSmaller = parseFloat(styleOf(next).fontSize) < parseFloat(styleOf(heading).fontSize);
      return isExplanation && isSmaller && boxOf(next).height < 90 && !next.querySelector(ui.CONTROLS);
    });
  }

  function nextShown(element) {
    let next = element.nextElementSibling;
    while (next && (!ui.isShown(next) || boxOf(next).height < THINNEST_CONTENT)) next = next.nextElementSibling;
    return next;
  }

  const isNamedHeader = (box) => Boolean(box?.matches("header,[class*=header i],[data-slot*=header]"));

  function isCard(box) {
    if (!box || box.matches("body,main")) return false;
    const sides = paintedSides(box);
    return box.matches("section,article,form,fieldset") || (sides.left && sides.right);
  }

  function holdsNothingBut(heading, line, box) {
    if (!box || box.matches("body,main") || isCard(box)) return false;
    const lettersIn = (elements) =>
      elements
        .flatMap((element) => ui.textRuns(element))
        .map(({ text }) => text.replace(/\s+/g, "").length)
        .reduce((sum, length) => sum + length, 0);
    return lettersIn([box]) === lettersIn([heading, line, ...controls(box)]);
  }

  const levelOf = (heading) =>
    [heading.tagName, heading.dataset.slot, heading.getAttribute("aria-level")].filter(Boolean).join(" ");

  function startsWithPeerOf(heading, element) {
    const first = [element, ...element.querySelectorAll(HEADINGS)].find((item) => item.matches(HEADINGS));
    return first && levelOf(first) === levelOf(heading) && wordsIn(element).startsWith(wordsIn(first));
  }

  function checkExplanations() {
    const elements = shownElements();
    const onFirstScreen = elements.filter((element) => boxOf(element).top + scrollY < innerHeight);
    const fields = onFirstScreen.filter((element) => element.matches("input:not([type=hidden]),select,textarea"));
    const isWorkScreen = fields.length >= 2 || onFirstScreen.some((element) => element.matches("table,[role=grid]"));
    if (!isWorkScreen || ui.openLayer()) return [];
    const isTitleOfItem = (heading) =>
      heading.closest(ui.REPEATED) || heading.closest("a") || heading.querySelector("a");
    const headings = elements.filter(
      (element) => element.matches(HEADINGS) && wordsIn(element) && !isTitleOfItem(element),
    );
    const isLiveMessage = (line) => line.matches("[role=alert],[role=status],[aria-live],[aria-busy]");
    const holdsOnlyControls = (element) =>
      element.matches(ui.CONTROLS) ||
      (wordsIn(element) && wordsIn(element) === controls(element).map(wordsIn).join("\n"));
    const isWholeSection = (heading, line) => {
      if (heading.matches("h1")) return false;
      let isNamed = true;
      for (let block = line; block;) {
        const next = nextShown(block);
        if (next && !holdsOnlyControls(next)) {
          return startsWithPeerOf(heading, next) || !(isNamed || isCard(next.parentElement));
        }
        const box = block.parentElement;
        isNamed &&= isNamedHeader(box);
        block = isNamedHeader(box) || holdsNothingBut(heading, line, box) ? box : null;
      }
      return true;
    };
    return subtitledHeadings(headings).flatMap((heading) => {
      const line = heading.nextElementSibling;
      if (isLiveMessage(line) || isWholeSection(heading, line)) return [];
      return ui.finding("explained-heading", line, `stands under the heading "${nameOf(heading)}"`);
    });
  }

  function accentedWords(headings) {
    return headings.filter((heading) => {
      const part = heading.querySelector("span,em,strong,i,b,mark");
      const text = part?.textContent.trim();
      if (!text || text.length >= heading.textContent.trim().length) return false;
      const [own, around] = [styleOf(part), styleOf(heading)];
      return own.color !== around.color || own.fontStyle !== around.fontStyle || own.backgroundImage !== "none";
    });
  }

  function repeatedCards(boxes) {
    const siblings = new Map();
    for (const box of boxes) siblings.set(box.parentElement, [...(siblings.get(box.parentElement) ?? []), box]);
    const rows = [...siblings.values()].filter((row) => row.length >= 3);
    const isStat = (box) =>
      /\d/.test(wordsIn(box)) &&
      wordsIn(box).length < 90 &&
      [...box.querySelectorAll("*")].some((part) => parseFloat(styleOf(part).fontSize) >= 20);
    const isFeature = (box) => box.querySelector(HEADINGS) && box.querySelector("p");
    return {
      stats: rows.filter((row) => row.every(isStat)).length,
      features: rows.filter((row) => row.every(isFeature)).length,
    };
  }

  function colours(elements) {
    const page = [document.body, document.documentElement]
      .map((element) => rgba(styleOf(element).backgroundColor))
      .find((colour) => colour[3] > 0.9);
    const base = page ?? [255, 255, 255, 1];
    const accents = new Map();
    for (const element of elements) {
      const style = styleOf(element);
      for (const colour of [style.backgroundColor, element.matches("a,button") ? style.color : ""]
        .filter(Boolean)
        .map(rgba)) {
        if (colour[3] > 0.9 && hueOf(colour).strength > 90)
          accents.set(hex(colour), (accents.get(hex(colour)) ?? 0) + 1);
      }
    }
    const [accent] = [...accents].sort((a, b) => b[1] - a[1])[0] ?? [];
    return { base, tint: hueOf(base), accent, accents: accents.size };
  }

  function habits(elements, runs) {
    const headings = elements.filter((element) => element.matches(HEADINGS) && wordsIn(element));
    const boxes = roundedBoxes(elements);
    const pills = elements.filter(isPill);
    const tiles = elements.filter(isIconTile);
    const stripes = elements.filter(hasAccentStripe);
    const gradients = elements.filter(
      (element) => /gradient/.test(styleOf(element).backgroundImage) && boxOf(element).width > 40,
    );
    const glows = elements.filter((element) =>
      /blur\(/.test(styleOf(element).backdropFilter + styleOf(element).filter),
    );
    const subtitled = subtitledHeadings(headings);
    const accented = accentedWords(headings);
    const cards = repeatedCards(boxes);
    const capitals = runs.filter(({ element, text }) => {
      const style = styleOf(element);
      const isCapitals = style.textTransform === "uppercase" || (text === text.toUpperCase() && /\p{L}{5}/u.test(text));
      return isCapitals && parseFloat(style.fontSize) <= 14 && /\p{L}{3}/u.test(text);
    });
    const typewriter = runs.filter(
      ({ element, text }) =>
        /mono/i.test(styleOf(element).fontFamily.split(",")[0]) &&
        !element.closest("pre,code,kbd,samp") &&
        /\p{L}{3}/u.test(text),
    );
    const has = (pattern) => runs.filter(({ text }) => pattern.test(text));
    const dots = has(/\s[·•|]\s|^[·•|]$/);
    const dashes = has(/\s[—–]\s/);
    const arrows = controls().filter((element) => /[→↗➜»]/.test(element.innerText ?? ""));
    const numbers = has(/^0\d$|^0\d[./ ]/);
    const { base, tint, accent } = colours(elements);
    const fonts = [
      ...new Set(runs.map(({ element }) => styleOf(element).fontFamily.split(",")[0].replace(/["']/g, "").trim())),
    ];
    const reflex = fonts.filter((font) => REFLEX_FONTS.test(font));
    const nesting = deepestNesting(boxes);

    const say = (isNotable, text) => (isNotable ? [text] : []);
    const count = (number, noun) => `${number} ${noun}${number === 1 ? "" : "s"}`;
    return [
      ...say(
        boxes.length >= 6 || nesting >= 2,
        `${boxes.length} rounded boxes${nesting >= 2 ? `, nested ${nesting} deep` : ""}`,
      ),
      ...say(cards.stats > 0, `${count(cards.stats, "row")} of number tiles`),
      ...say(cards.features > 0, `${count(cards.features, "row")} of identical heading-and-text cards`),
      ...say(pills.length >= 4, `${pills.length} pills: ${quote(pills)}`),
      ...say(tiles.length >= 2, `${tiles.length} icons in tinted squares`),
      ...say(stripes.length >= 1, `${count(stripes.length, "thick stripe")} along one side of a box`),
      ...say(gradients.length >= 1, count(gradients.length, "gradient")),
      ...say(glows.length >= 1, count(glows.length, "blurred layer")),
      ...say(
        subtitled.length >= 2,
        `${subtitled.length} of ${headings.length} headings have a line of explanation under them: ${quote(subtitled.map((heading) => heading.nextElementSibling))}`,
      ),
      ...say(accented.length >= 1, `a differently coloured or slanted word inside the heading ${quote(accented)}`),
      ...say(
        capitals.length >= 3,
        `${capitals.length} small labels in capitals: ${quote(capitals.map((run) => run.element))}`,
      ),
      ...say(typewriter.length >= 3, `${typewriter.length} ordinary labels in a monospace font`),
      ...say(dots.length >= 3, `${dots.length} texts joined with dots or bars`),
      ...say(dashes.length >= 3, `${dashes.length} texts with a spaced dash`),
      ...say(arrows.length >= 2, `${arrows.length} buttons or links with an arrow`),
      ...say(
        numbers.length >= 2,
        `numbered markers (${numbers
          .slice(0, 3)
          .map((run) => run.text)
          .join(", ")})`,
      ),
      ...say(reflex.length >= 1, `fonts that generated pages reach for first: ${reflex.join(", ")}`),
      ...say(tint.strength >= 4, `a page background tinted ${tint.name} (${hex(base)}) instead of a plain neutral`),
      ...say(accent && hueOf(rgba(accent)).name === "violet", `a violet accent (${accent})`),
    ];
  }

  function scales(elements, runs) {
    const size = (value) => Math.round(value * 10) / 10;
    const text = ascending(runs.map(({ element }) => size(parseFloat(styleOf(element).fontSize))));
    const boxed = controls().filter(
      (element) =>
        paintedSides(element).left &&
        !element.matches("[type=checkbox],[type=radio],[role=checkbox],[role=radio],[role=switch]"),
    );
    const heights = ascending(
      boxed.map((element) => Math.round(boxOf(element).height)).filter((height) => height >= 20 && height <= 64),
    );
    const radii = ascending(
      elements
        .filter((element) => paintedSides(element).left)
        .map((element) => Math.round(parseFloat(styleOf(element).borderTopLeftRadius))),
    ).filter((radius) => radius > 0 && radius < 100);
    const lefts = runs.map((run) => Math.max(0, run.box.left));
    const rights = runs.map((run) => Math.min(innerWidth, run.box.right));
    const span = Math.round(Math.max(...rights) - Math.min(...lefts));
    const letters = (list) => list.reduce((sum, run) => sum + run.text.length, 0);
    const small = letters(runs.filter(({ element }) => parseFloat(styleOf(element).fontSize) < 13.5));
    return {
      "text sizes": text.join(" "),
      "button and field heights": heights.join(" "),
      "corner radii": radii.join(" "),
      "content width": `${span} of ${innerWidth}px`,
      "text under 14px": `${Math.round((100 * small) / Math.max(1, letters(runs)))}%`,
      "stops with the Tab key": String(elements.filter((element) => element.tabIndex >= 0).length),
    };
  }

  function checkLook() {
    const elements = shownElements(document.body);
    const runs = ui.textRuns(document.body);
    return { habits: habits(elements, runs), scales: scales(elements, runs) };
  }

  Object.assign(ui, { checkExplanations, checkLook });
})();
