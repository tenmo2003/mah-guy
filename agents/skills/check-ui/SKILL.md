---
name: check-ui
description: Opens a web page in a real browser and finds UI bugs - cut-off or overlapping text, misaligned fields and buttons, sideways scrolling, unreachable or dead buttons, layout jumps, faint text, small tap targets, lost keyboard focus. Use after building or changing a page, dialog, form or component, before saying it is done, and when the user reports a layout, responsive, dark mode or keyboard bug. Works on any address, HTML file or build folder. It finds bugs only and says nothing about whether a design looks good.
---

# Check a page in a real browser

Most UI faults cannot be seen in the code or in a quick look at a screenshot. `scripts/check-ui.cjs`, next to this file, opens the page in Chromium and measures it:

```bash
node <folder of this skill>/scripts/check-ui.cjs <address, HTML file or build folder> \
  --state "click New job" --state "click New job; click Create" \
  --state "requests fail" --state "requests hang"
```

It checks four widths, opens menus and lists by itself and saves a screenshot of every view. Other states it only sees when you name them, so name every dialog, tab, empty result, refused form and success message that your change touches. `--help` lists the steps and options.

The steps really happen, once for each width. If the page talks to a real server, use test data or name only steps that change nothing. If the project has its own way to start a browser, use that and pass its address with `--cdp`.

## What to do with the findings

- **FIX** is a fault: repair it. `references/layout-bugs.md` has the cause and the repair for most of them.
- **JUDGE** may be intended: decide on each one.
- **LOOK** counts habits of generated pages, such as boxes inside boxes. It is only a hint. Do not redesign a page because of it.

Look at the screenshot before you change the code. The script raises false alarms: if a finding is wrong, say so instead of bending the page to it. Then run it again. Two or three rounds are enough.

## What the script cannot tell

Try these yourself:

- Do the main task from start to finish. Do all numbers, totals and sentences on the screen still agree?
- Leave a half-filled form with Escape, a click outside and Back. Is the input still there, or were you asked?
- Double click everything that starts something. Did it happen once, and did the second click hit nothing else?
- Do the main task with the keyboard alone.

If no browser starts, say which checks you could not do. In your report, name the states and widths you checked and what is still open.
