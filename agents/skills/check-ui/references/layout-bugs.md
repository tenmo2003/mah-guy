# Layout bugs: what you see, why, and the repair

Repair the cause. `overflow: hidden` on the page, a larger `z-index` or a fixed height only move the fault somewhere else.

## Too wide, cut off, squeezed

| You see | Cause | Repair |
| --- | --- | --- |
| Text pushes its row or column past the edge; an ellipsis has no effect | A flex or grid child does not shrink below its content | `min-width: 0` on every flex child from the row down to the text; `minmax(0, 1fr)` instead of `1fr` |
| A path, address or id runs out of its box | It has no place to break | `overflow-wrap: anywhere` on that element |
| Icon or avatar is squashed | It may shrink | `flex-shrink: 0` |
| The page scrolls sideways | `100vw` counts the scrollbar; or one element is wider than the page | `width: 100%`; find the element and repair it, do not hide it |
| The page scrolls sideways although the table has its own scroll box | A label for screen readers in the table has `position: absolute`, so the scroll box does not hold it | `position: relative` on the scroll box |
| Columns of a table are out of sight | Too many columns, or `nowrap` on all of them | Merge or drop columns, let one text column wrap, stack the rows on a phone |
| An input will not get narrower | Inputs have a width of their own | `width: 100%; min-width: 0` |
| Text is cut at the bottom | A fixed `height` | `min-height`, and let the box grow |
| A button changes its width between "Save" and "Saving" | The width follows the text | Put both labels in one grid cell and hide one with `visibility: hidden` |

## Things that should line up

| You see | Cause | Repair |
| --- | --- | --- |
| Two fields side by side, one lower than the other | A label wraps, or only one field has a hint above it | Short label, hint below the field, and rows shared by all columns (below) |
| The same button starts at another place in every row | Each row lays out its own buttons, and "Withdraw" is not as wide as "Deactivate" | One column per action (below) |
| A button is higher or lower than the field beside it | Different heights, or centred on field and label together | Same height, and put the button in the row of the field |

`align-items: end` alone is no repair for fields: the next hint or error message below one of them moves it again.

```css
.form         { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); column-gap: 1rem; }
.field        { display: grid; grid-row: span 3; grid-template-rows: subgrid; row-gap: .25rem; margin-bottom: 1rem; }
.field label  { align-self: end; }

.row-actions  { display: grid; grid-template-columns: 8rem 7.5rem; gap: .5rem; justify-content: end; }
.row-actions > .second { grid-column: 2; }
```

The three rows of a field are label, control, and hint or error. The columns of `.row-actions` are as wide as the longest label that can appear in them, so measure the translations too. An action that is missing in a row leaves its column empty.

## A page that fills the window

One element has a real height, and every box between it and the part that scrolls can shrink:

```css
.app      { height: 100dvh; display: grid; grid-template-columns: 15rem minmax(0, 1fr); }
.main     { display: flex; flex-direction: column; min-height: 0; }
.toolbar  { flex: none; }
.scroller { flex: 1; min-height: 0; overflow: auto; scroll-padding-top: 2.5rem; }
```

- If something scrolls that should not, or does not reach the bottom, one box on that path has no `min-height: 0`.
- `100dvh` and not `100vh`, or the last button is behind the browser's bar on a phone.
- A height in percent needs a parent with a height. Otherwise it is 0, and the chart is gone.
- One scroller inside another traps the wheel. Let only one of them scroll.
- `overflow-x: auto` also cuts or scrolls vertically, so a menu, ring or shadow inside it is cut. Draw rings inside the box, and open menus outside it.

## A dialog that fits every window

```css
.dialog        { display: flex; flex-direction: column; width: min(34rem, 100% - 2rem); max-height: calc(100dvh - 2rem); padding: 0; }
.dialog-head,
.dialog-foot   { flex: none; padding: 1rem; }
.dialog-body   { flex: 1; min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: 0 1rem 1rem; }
```

With a `<form>` around body and footer, the form also gets `display: flex; flex-direction: column; flex: 1; min-height: 0`. If a `<dialog>` element gets a `display` of its own, limit it to `.dialog[open]`, or it is visible while closed.

## Things on top of each other

| You see | Cause | Repair |
| --- | --- | --- |
| A menu is cut off in a table, card or dialog | A parent with `overflow` cuts it | Render it outside: the `popover` attribute, a `<dialog>`, or a portal |
| A menu is behind something in spite of a large `z-index` | A parent with `transform`, `opacity`, `filter` or a `z-index` of its own makes a separate stack | Render it outside; do not raise the number |
| The focused field or a heading from a link is under the sticky bar | The browser scrolls to the very edge | `scroll-padding` on the scroller, as large as the bar |
| The last row or button is under a bar at the bottom | The bar takes no space | `position: sticky` inside the layout, or padding as large as the bar |
| A sticky header does not stick | A parent has `overflow` | The parent that scrolls has to be the one you mean |
| Rows show through a sticky header or column | It has no background, or a lower `z-index` than cells with `position` | Opaque background, and a `z-index` inside an `isolation: isolate` table |
| A closed menu still takes clicks or the focus | It is only transparent | `display: none`, `visibility: hidden` or `inert` |
| A button in a corner lies on the title | `position: absolute` in a row with other things | Put it in the row: `display: flex; align-items: center` |

## Things that move

| You see | Cause | Repair |
| --- | --- | --- |
| A toolbar gets a second line just after loading and pushes the page down | It only just fits, and the web font is a little wider than the fallback | Decide by width where it wraps, with room to spare; preload the font |
| The page jumps when pictures arrive | Their size is not known | `width` and `height`, or `aspect-ratio` |
| Rows grow when data replaces the placeholder | The placeholder has other heights | Same line height, same padding, likely number of rows |
| Everything moves sideways when a dialog opens or a list gets short | The scrollbar comes and goes | `scrollbar-gutter: stable` on the scroller |
| Neighbours move on hover or selection | A border appears or the text gets bold | A transparent border from the start, or `outline`, or a background |
| Numbers jitter while they count | Digits of different width | `font-variant-numeric: tabular-nums` |
| The phone layout shows for a moment on a desktop, or the other way round | JavaScript decides after the first paint | Media or container queries |
| A hover style stays after a tap | Touch imitates hover | `@media (hover: hover)` around it |

## Styles that do nothing

- A class without a rule: a misspelt name, a colour the project never defined, a file nobody imports. The checker lists them under "Classes that do nothing".
- A rule that loses: the kit's `sm:max-w-lg` beats your `max-w-3xl` from 640px on. Override at the same breakpoint.
- `gap` and `align-items` on something that is neither flex nor grid. `z-index` on something without a `position` whose parent is not flex or grid.
- A selector that is weaker than the one you meant to override. Raise neither with `!important`; remove one of the two.
