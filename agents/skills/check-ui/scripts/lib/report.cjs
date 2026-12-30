const path = require("path");

const FIX = "fix";
const JUDGE = "judge";

const CHECKS = {
  "page-error": [FIX, "The page reports an error", "Fix the script or the missing file."],
  "no-viewport": [
    FIX,
    "The viewport tag is missing or blocks zooming",
    'Use <meta name="viewport" content="width=device-width, initial-scale=1">.',
  ],
  "page-too-wide": [
    FIX,
    "The page scrolls sideways",
    "Let the element shrink: min-width:0 on flex and grid children, minmax(0,1fr) columns, wrapping text.",
  ],
  "outside-screen": [
    FIX,
    "Part of a floating box is off the screen",
    "Cap it at the screen size and let its body scroll.",
  ],
  "popup-cut": [
    FIX,
    "A popup is cut off by a box around it",
    "Render it in a portal or as a popover, or let that box keep overflow visible.",
  ],
  "out-of-reach": [FIX, "Content nobody can scroll to", "Give the box overflow:auto, or let the page scroll."],
  stuck: [
    FIX,
    "A slow or failed request leaves people in the dark",
    "Show what is loading. When it fails, say what went wrong and offer to try again.",
  ],
  "unseen-error": [FIX, "An error message appears out of sight", "Scroll to the first wrong field and focus it."],
  "action-out-of-sight": [
    FIX,
    "The main button is below the fold of its dialog",
    "Keep header and footer still and scroll only the body.",
  ],
  covered: [FIX, "Something lies on top", "Remove the overlap, or fix the stacking order."],
  overlap: [
    FIX,
    "Content runs into other content",
    "Reserve the space: put both in one flex or grid row instead of positioning one of them.",
  ],
  "text-cut-off": [FIX, "Text is cut off", "Let it wrap or let the box grow."],
  "text-spills-out": [FIX, "Text sticks out of its box", "Let the box grow with its text, or let the text wrap."],
  "uneven-row": [
    FIX,
    "Controls in one row do not line up",
    "Same size for all of them, in one flex row with align-items:center.",
  ],
  "uneven-fields": [
    FIX,
    "Fields next to each other start at different heights",
    "Keep labels to one line with the hint below the field, and share the rows between columns with subgrid.",
  ],
  "uneven-actions": [
    FIX,
    "The same button moves from row to row",
    "Give each action a column of its own, as wide as its longest label, and leave it empty where it does not apply.",
  ],
  "broken-value": [
    FIX,
    "A broken value on the screen",
    "Handle the missing case, and format every value before showing it.",
  ],
  "placeholder-text": [FIX, "Placeholder text is still there", "Write the real text, or remove the element."],
  "low-contrast": [FIX, "Text is too faint", "Change the text or background colour."],
  "never-shown": [
    FIX,
    "Content that never becomes visible",
    "Show it by default; animate only on top of a visible state.",
  ],
  "broken-image": [FIX, "A picture is missing or distorted", "Fix the source, or set object-fit:cover."],
  "font-missing": [FIX, "A font never arrives", "Load it with the page, or take it out of the CSS."],
  "letters-missing": [FIX, "The font lacks some of these letters", "Pick a font that covers the languages in use."],
  "no-name": [FIX, "A control has no name", "Add visible text, a label or an aria-label."],
  "placeholder-only": [FIX, "Only a placeholder names this field", "Add a label that stays when someone types."],
  "small-target": [FIX, "Too small to click", "At least 24px in both directions, padding included."],
  "focus-invisible": [
    FIX,
    "No visible keyboard focus",
    "Give :focus-visible an outline that contrasts with the background.",
  ],
  "focus-hidden": [
    FIX,
    "The focused control is covered",
    "Give the scrolling box scroll-padding as large as its sticky header, footer or column.",
  ],
  "focus-lost": [FIX, "Keyboard focus goes somewhere invisible", "Take hidden controls out of the tab order."],
  "focus-dropped": [
    FIX,
    "Using a control loses the keyboard focus",
    "Keep the control mounted, or move the focus to what took its place.",
  ],
  "escape-ignored": [FIX, "Escape does not close it", "Close the layer and return the focus to what opened it."],
  "dead-click": [FIX, "A control does nothing", "Make it work and show that it did, or remove it."],
  "focus-escapes": [FIX, "Tab leaves the open dialog", "Keep the focus inside until it closes."],
  "layout-shift": [FIX, "The page jumps while it loads", "Reserve the space of what loads later."],
  "input-lost": [
    JUDGE,
    "Closing by accident loses what was typed",
    "Ask before throwing it away, or keep it as a draft. Escape, a click outside and Back all count.",
  ],
  "message-over-control": [JUDGE, "A message covers controls", "Put it where nothing is clicked, or keep room for it."],
  "native-dialog": [
    JUDGE,
    "The browser's own message box",
    "Use the project's dialog, with buttons that name what they do.",
  ],
  jumps: [
    JUDGE,
    "Things move when something is clicked",
    "Reserve the space, so what people reach for next stays where it is.",
  ],
  "popup-over-trigger": [
    JUDGE,
    "A list covers the control that opened it",
    'Open it below: alignItemWithTrigger={false} in Base UI, position="popper" in Radix.',
  ],
  "text-truncated": [
    JUDGE,
    "Shortened text with no way to read the rest",
    "Let it wrap, or show the full text in a title or tooltip.",
  ],
  "text-at-edge": [JUDGE, "Text touches the edge of its box", "Add padding."],
  "hidden-sideways": [
    JUDGE,
    "Table columns are out of sight",
    "Merge or drop columns until the ones people need fit. On a phone, stack each row.",
  ],
  "long-lines": [JUDGE, "Lines too long to read", "Give text people read its own column of about 70 characters."],
  "explained-heading": [
    JUDGE,
    "A line that explains the heading",
    "Delete it. If people would be lost without it, move it into a ? button beside the heading.",
  ],
  "raw-data": [
    JUDGE,
    "Machine data on the screen",
    "Show a name, a local date, a rounded number. Leave it only if people know it in this form.",
  ],
  "dead-class": [JUDGE, "Classes that do nothing", "Use a class or token that exists in this project."],
  "small-text": [JUDGE, "Text under 12px", "Use at least 12px, and 14px for anything people read."],
  "mostly-small": [
    JUDGE,
    "Most of the text is small",
    "Set content and controls at 14px or more. Keep 12px for side notes.",
  ],
  "small-touch-target": [JUDGE, "Small for a finger", "Make it 44px high on phones."],
};
const ORDER = Object.keys(CHECKS);

/** NOTE: Map.groupBy needs Node 21, and this should run on older ones. */
function groupBy(items, keyOf) {
  const groups = new Map();
  for (const item of items) groups.set(keyOf(item), [...(groups.get(keyOf(item)) ?? []), item]);
  return groups;
}

function mergeFindings(findings) {
  const groups = new Map();
  for (const finding of findings) {
    const key = [finding.check, finding.kind ?? finding.where, finding.isStretched ?? false].join("\n");
    const group = groups.get(key) ?? { ...finding, count: 0, places: new Map() };
    const place = `${finding.state} at ${finding.width}px${finding.isDark ? " in dark" : ""}`;
    group.places.set(place, (group.places.get(place) ?? 0) + 1);
    group.count = Math.max(group.count, group.places.get(place));
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(({ places, ...group }) => ({ ...group, level: CHECKS[group.check][0], places: [...places.keys()] }))
    .sort(
      (a, b) =>
        Number(a.isStretched ?? false) - Number(b.isStretched ?? false) ||
        ORDER.indexOf(a.check) - ORDER.indexOf(b.check),
    );
}

function placesText(places) {
  const byState = new Map();
  for (const place of places) {
    const [, state, width] = /^(.*) at (.*)$/s.exec(place);
    byState.set(state, [...(byState.get(state) ?? []), width]);
  }
  return [...byState].map(([state, widths]) => `${state}: ${widths.join(", ")}`).join("; ");
}

function section(title, groups) {
  if (groups.length === 0) return [];
  const lines = [`${title} (${groups.length})`];
  let previous = "";
  for (const group of groups) {
    const [, heading, advice] = CHECKS[group.check];
    if (group.check !== previous) lines.push("", `${heading}. ${advice}`);
    previous = group.check;
    const more = group.count > 1 ? ` (+${group.count - 1} like it)` : "";
    lines.push(`  - ${group.where}${more}: ${group.detail}`, `      ${placesText(group.places)}`);
  }
  return [...lines, ""];
}

function formatReport({ findings, look, shots, popups = [], notes }) {
  const groups = mergeFindings(findings);
  const real = groups.filter((group) => !group.isStretched);
  const lines = [
    ...section(
      "FIX",
      real.filter((group) => group.level === FIX),
    ),
    ...section(
      "BREAKS WITH LONGER TEXT, as in real names and translations",
      groups.filter((group) => group.isStretched),
    ),
    ...section(
      "JUDGE: fix unless it is deliberate",
      real.filter((group) => group.level === JUDGE),
    ),
  ];
  if (groups.length === 0) lines.push("No measurable faults found.", "");
  if (look) {
    lines.push("LOOK: habits of generated pages. Each one needs a reason in this design, or it goes.");
    lines.push(...(look.habits.length > 0 ? look.habits : ["none counted"]).map((habit) => `  - ${habit}`), "");
    lines.push("SCALE", ...Object.entries(look.scales).map(([name, value]) => `  ${name}: ${value}`), "");
  }
  const folder = shots.length > 0 ? path.dirname(shots[0]) : "";
  const names = (files) => files.map((file) => path.basename(file)).join(" ");
  const shotsByState = groupBy(shots, (shot) => path.basename(shot).split("-")[0]);
  lines.push("SCREENSHOTS: open them. The checks cannot see hierarchy, balance or whether the page makes sense.");
  lines.push(`  in ${folder}`, ...[...shotsByState.values()].map((files) => `  ${names(files)}`));
  if (popups.length > 0) {
    lines.push("", "OPENED BY ITSELF: every closed menu, list and dialog that says it opens something.");
    lines.push(...popups.map(({ name, shots: files }) => `  ${name}: ${names(files)}`));
  }
  lines.push(...notes.map((note) => `NOTE: ${note}`));
  return lines.join("\n");
}

module.exports = { CHECKS, formatReport, groupBy, mergeFindings };
