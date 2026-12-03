# Changelog

## November 2026 (1.4.4): every kind of Word document

Checked on Word documents of different kinds made by different programs (Word-style
documents from python-docx, pandoc, LibreOffice; a CV, a report, a two-column
newsletter, a letter, an HTML page, two PDF-to-Word conversions of different
makers): all keep every word and compile; the comparison set is now part of the tests
(`src/tests/fixtures/convert/word`, built by `scripts/convert-fixtures/word-set.py`).

### Added
- **Pages built from text boxes** (LibreOffice's and other PDF-to-Word converters,
  posters, forms): each box, line and picture is put back where it was on the page, its
  text still text in its own fonts. Before, all of that text was lost. Word 2010+
  shapes are read once (their old-format copies are not written again).
- **Tab stops**: a right or centre tab stop pushes what follows to the margin (dates on a
  CV line); a left tab stop goes to its position (`tabto`).
- The body font is the one most of the text is set in, when the Normal style's font is
  not used (Latin Modern, Computer Modern recognised in more spellings).
- The preview draws `picture` environments.

### Fixed
- A paragraph starting with blank lines (Shift+Enter) stopped compilation ("There's no
  line here to end"); so did control characters in the text.
- Right-aligned and centred paragraphs (an address block) are paragraphs, not
  `flushright`/`center` blocks with extra space around them; Word's own space before and
  after a paragraph is kept where it differs from the rest.
- A paragraph's bottom border (a rule under a CV heading) is drawn under it, not after
  its text on the same line.
- A justified paragraph no longer makes the following ones justified.

## November 2026 (1.4.3): Word documents that look like the original

The Word converter has always read the document's own XML (`word/document.xml`,
`styles.xml`, numbering, headers and footers, relationships, media); this release
reads much more of what is in it, above all for documents made by PDF-to-Word
converters, where every line, page and spacing is set by hand.

### Fixed
- **Pages kept as in Word.** A new page wherever Word started one, and a page that
  ends inside a paragraph ends after the same line here. A 30-page paper converts to
  the same 30 pages, each holding the same text. Pages that run a line or two long
  (different line breaks) stay one page.
- **Line breaks at the end of every line** are joined into normal paragraphs; the
  hyphens that line ends added go ("appear-ance"), real ones stay ("identity-level").
- **Equations set as pictures** float back to where they were across the line, on the
  line, with their number; no extra space around them.
- **Spacing**: each paragraph keeps its own space above (no blanket gap between all
  paragraphs); the first paragraph after a heading keeps its indent; small print and
  address blocks keep their exact, tight line height; the tall empty line at the top
  of a title page is kept as space.
- **Tables**: Word's cell margins (often none) instead of LaTeX's wide default, so
  columns no longer wrap; rows of fixed height keep it (`\minrow`); a cell's inner
  indent and nested indents (algorithm lines) are kept, at the cell's exact line
  height; justified cells stay justified; table indents are kept.
- **Captions** written over several lines, and table captions placed above the table,
  are no longer lost.
- A list item cut by a page break stays in its list; a space after a formula at a line
  end is no longer dropped ("$D_p$ the").
- Fonts named by face ("LM Roman Caps 10", "LM Roman Slanted 9") give small capitals and
  slanted text; text set in a maths font or in Unicode maths letters becomes `$...$`;
  raised and lowered runs become scripts.
- The preview draws `adjustwidth`, fixed-height cells and page-end marks instead of
  printing their arguments, and no longer expands macros that program TeX.

## November 2026 (1.4.2): exact formulas in maths-heavy PDFs

### Added
- **Every formula is checked against the PDF.** Each rebuilt formula (display
  and in-line) is typeset, drawn and compared with the same formula cut from
  a rendering of the page, piece of ink by piece of ink: a lost script, a
  moved limit, swapped fraction parts or a different symbol fails. A formula
  that matches stays editable LaTeX; one that does not is placed as a tight
  600 dpi picture of the original on its baseline (`figures/equations/`),
  with its equation number and the rebuilt LaTeX beside it as a comment. The
  report says how many were checked and how many matched.
- Formulas rebuilt that were garbled before: `cases` (one-sided braces over
  several rows), rows without delimiters (`aligned`, e.g. an optimisation
  problem with its constraints), `\neq`, `\notin` and other slashed
  relations, `\iff` and the long arrows, `\overline`, accents over letters
  (`\hat c`), norms `\|x\|`, calligraphic capitals (`\mathcal{C}`),
  primes in subscripts (`g_{t'}`), `\tfrac` in displays, text-size sums in
  displays, `\top`, `\lesssim`, author spacing (`\,`, `\;`, `\quad`).
- Pictures set side by side with "(a) ..., (b) ..." labels are kept as one
  figure, as laid out in the original.

### Fixed
- **Numbered section headings ("1. Introduction") were read as list items**,
  so sections were missing and the preview numbered subsections "0.23".
  The preview also honours `\setcounter` now.
- Numerators that sit close under the line above a display ("1" over `f_s`)
  were taken into that line; a short fraction bar (½) was taken for an
  underline; decimals in text ("0.8") were cut into `0$.$8`.
- The rule under a running header was left in the text on every page.
- Lists broken by a page break continue on the next page instead of turning
  into paragraphs with bullet characters.
- The first paragraph after a heading keeps its indent when the original
  has one (`indentfirst`).
- The preview shows formula pictures, and the numbers of equations written
  with `\tag`.

## November 2026 (1.4.1): conversion that never fails

### Fixed
- **PDF conversion stopped with "Cannot read properties of undefined
  (reading 'runs')"** on tables with several spanning cells in one row (the
  merge loop read past the end of the row). Rewritten; regression fixture
  `spans.pdf`.
- **Converted PDFs came back a different size**: the page was written in TeX
  points instead of PDF (big) points, e.g. 593 x 838 instead of A4. Now
  `paperwidth=595.28bp`.
- **Converted CVs and other list-heavy documents ran long**: the line distance
  was measured across list items instead of within paragraphs, which removed
  the space between items. A 2-page CV now converts to 2 pages, lines within
  3.5 pt of the original on average.
- Space after a list was added before section headings too (now only before
  the next entry); headings restyled with `\titleformat` keep the original's
  size, colour and rule; dates and places pushed to the right margin stay
  there; links have no boxes.
- Borderless tables with columns far apart were taken for two-column page
  layout; long tables whose rules are far apart were not found.
- A web page's white background turned the whole page into one picture.
- Charts lost their tick labels to the text; figures could be taller than
  the page; a scanned page was placed twice; pages with no text gave no
  room for pictures.
- Accents set as separate glyphs (\hat, \vec) and Greek capitals that look
  like Latin letters printed as boxed codes.

### Added
- **Safety nets, so a readable file always becomes a project**: a page that
  cannot be read or laid out goes in as a high-resolution image (the rest
  stays text); a block that cannot be rebuilt is kept as plain text; if the
  whole layout fails, every page is an image; a Word document whose
  formatting cannot be read keeps its words. The report says what happened.
- **Every formula is checked before it is written** (double scripts, unbalanced
  braces, unpaired `\left`/`\right`, empty scripts, stray `&`), so pdflatex
  never stops on a rebuilt formula.
- Plain messages for files that cannot be opened at all (password-protected,
  damaged, not really a PDF/Word file); a programming error is never shown raw.
- A page that the source ended early (a slide, a cover) starts a new page;
  a note when a PDF mixes page sizes.
- Preview: headings styled as the preamble says (titlesec), paragraph spacing
  and indentation as set; the symbol palette and property panel appear only
  while a drawing is open, so the document gets the width; the status bar
  says "Converted, not downloaded yet" until the zip is downloaded.
- Toolbar stays on one row in project mode at every width.
- Tests: `convert.robust` (spans, the CV, an unreadable page, formula checks,
  messages) and `convert.fallback` (forced total failure for PDF and Word),
  all compiled with `pdflatex -halt-on-error`. `src/tests/batch.dev.ts`
  converts a folder of files for stress runs.


## November 2026 (1.4.0): PDF and Word to LaTeX, freehand drawing

### Added
- **PDF → LaTeX project** and **Word → LaTeX project** in the File menu (or
  drop a `.pdf` / `.docx` on the app). Converted in the browser, nothing is
  uploaded. Options dialog (figure resolution 150 / 300 / 600 dpi for PDFs;
  editable vector figures or images for Word charts), live progress with
  Cancel, and a report of what was recognised and what is worth checking.
  - Text, headings, bold/italic/underline/strike, colours, sizes, lists, links,
    tables, page size and margins.
  - Formulas rebuilt as LaTeX: fractions (also inline, inside a sentence),
    square roots over whole expressions, sums and integrals with limits,
    scripts, sized delimiters, **matrices and column vectors** (`bmatrix`,
    `pmatrix`, `vmatrix`…). Word equations (OMML) are translated structure for
    structure.
  - Figures (diagrams, charts with their tick labels and axis titles, shapes,
    photos) saved as high-resolution PNG files in `figures/` and placed where
    they were, with their captions.
  - The result opens as a LaTeX project: preview, draw inside it, download.
- **Edit the source of a project** on the LaTeX tab (**Edit**, then **Apply**
  or `Ctrl+Enter`). Each apply is one undo step; the preview follows.
- **Freehand drawing**: pen (`P`), highlighter (`M`) and eraser (`E`), with a
  settings bar for colour, width, opacity and smoothing; `Shift` draws a
  straight line. Strokes are fitted with cubic Bézier curves and written to
  TikZ as exactly those curves (round caps and joins, no fill). They can be
  selected, moved, resized, rotated, recoloured and locked, and work inside a
  LaTeX document's drawing frame too. Settings are remembered.
- Guided tour: new **Draw by hand** and **PDF / Word → LaTeX** steps, File menu
  hops for the new entries. Help: two new sections and the new tool keys.

### Fixed
- Converted documents with characters pdfLaTeX cannot print (for example the
  Computer Modern Δ, U+2206) no longer fail to compile: they are declared in
  the preamble.
- Extension-font delimiters (`\Bigg[` and friends) were dropped from PDF
  formulas; radicals took only the first symbol under them.
- The project preview now shows `\fontsize`, `\color`, `\rule`, coloured
  text in `[HTML]` notation and struck-through text, and no longer hides a
  paragraph that starts with `\noindent{...}`.
- The toolbar stays on one row from 1280 px to 2560 px with the new tools.


## November 2026 (1.3.0): LaTeX projects

### Added
- **Open LaTeX project (.zip)** in the File menu. Imports Overleaf-style
  project zips: finds the main `.tex` file (asks when there is more than one
  candidate), follows `\input`/`\include`/`\subfile`/`\import`, and shows the
  folder tree, the LaTeX of any file and a preview of the document in place of
  the canvas.
- **Draw inside the document.** Click a spot, press **Draw here** (or `Enter`),
  draw in the frame that opens in the page, and **Insert** (`Ctrl+Enter`). The
  text below moves down. Exact or floating placement, captions with automatic
  labels, editing and removing figures later.
- **Packages added where they belong.** Only missing packages, next to the
  document's own (before `hyperref`), or in a separate preamble file;
  definitions just before `\begin{document}`. Figures are capped at the text
  width, so margins and layout never change.
- **Download .zip** (`Ctrl+S` in project mode) with the original folder layout,
  encodings and line endings; untouched files are copied byte for byte.
  **Copy LaTeX** and **.tex** for the open file.
- Clear errors when a zip has no main file, no `.tex` files, is empty, is not
  a zip or is damaged. Unsafe paths are dropped.
- Large projects: streaming reader and writer with Zip64. Tested with a 23 MB
  main file, 70,000 files and 4.5 GB archives; long documents are rendered in
  windows.
- Guided tour step and Help section for LaTeX projects. New
  [`docs/PROJECTS.md`](docs/PROJECTS.md).

### Fixed
- The guided tour's **Clear canvas** hop pointed at the wrong File-menu item
  once a new item was added; hops now use stable selectors.

## November 2026: templates, undo everywhere, standard shortcuts

### Added
- **Template library** (toolbar → **Templates**; also in the Physics and Chem
  menus and on the empty canvas). 190 ready-made, fully editable templates:
  - **Flowcharts (17):** simple process, IPO, if/else, switch, while, for and
    do-while loops, largest of two, even/odd, sum of n, factorial, binary
    search, login, try/catch, online order, waterfall life cycle, PDCA.
  - **Mathematics (72):** algebra, calculus, trigonometry, geometry,
    statistics & probability, linear algebra, series & numbers.
  - **Physics (57):** laws and equations (mechanics, electricity & magnetism,
    waves & optics, thermodynamics, modern physics) and diagrams — series,
    parallel, RC, voltage divider, LED and meter circuits; free-body, incline,
    spring–mass, pendulum, convex lens, two charges.
  - **Chemistry (44):** common, acid–base, industrial, redox, organic and
    nuclear reactions (mhchem), chemistry formulas (pH, Kc, Arrhenius, Nernst,
    Gibbs…) and molecules (chemfig).
  Live previews drawn by the canvas renderers, category tabs with counts, a
  search across every tab, keyboard navigation. Inserting is one undo step,
  lands in the middle of the view or right beside existing work (never on top
  of it), and stays selected.
- **Undo / redo everywhere.** `Ctrl/Cmd + Z`, `Ctrl/Cmd + Y` and
  `Ctrl/Cmd + Shift + Z` now work in the property panel (one step per visit to
  a field instead of one per keystroke), while typing inside a shape (typing
  first, then the canvas), and inside the formula editor (now also in LaTeX
  mode and for inserted symbols), the chemistry editor (new: formula text,
  element buttons, reaction terms, arrows, conditions), the molecule editor
  (keyboard support; a whole drag is one step) and the chart builder (new,
  with Undo/Redo buttons). Works on non-Latin keyboard layouts.
- **Everyday shortcuts:** `Ctrl/Cmd + O` opens a saved diagram,
  `Ctrl/Cmd + ]` / `[` (with Shift: to front / back) change layer order,
  `Space + drag` pans with any tool, `+` / `-`, `Shift + 0` and `Shift + 1`
  zoom the drawing while the board has focus.
- **Guided tour:** new steps for Templates, the science tools, the formula
  editor, the Physics and Chemistry menus and the Flow / Circuit / Physics
  symbol sets; the undo and zoom steps explain undo-everywhere and page zoom
  (22 steps).
- Help dialog lists shortcuts in groups (Editing, Tools, Canvas & view, Files,
  In the editors, Browser).

### Changed
- **`Ctrl/Cmd + +`, `-`, `0` zoom the web page again** (the browser's own page
  zoom), as users expect on every site; `Ctrl + 1` is left to the browser's
  tab switching. The drawing zoom moved to the keys listed above, the toolbar
  and `Ctrl + wheel`.
- `Ctrl + C`, `Ctrl + X` and `Ctrl + A` act on text you have highlighted in the
  LaTeX panel instead of on the shapes.
- The toolbar stays on one row from 1280 px to 2560 px wide: labels fold into
  icons (with tooltips and accessible names) in a fixed order as the window
  narrows.
- The typographic minus sign (−) in shape text is emitted as `$-$`.

### Tests
- 1626 tests (was 1364): new `undo.ui`, `templates` and `templates.ui` suites;
  zoom tests rewritten for page zoom; tour tests for the new steps; four new
  pdfLaTeX template fixtures. Exercised in real Chrome against the production
  build (see `docs/TESTING.md`).

## November 2026: mathematics, physics and chemistry

### Added
- **Formula editor**: nested visual construction, live preview, LaTeX mode,
  undo/redo, 55 structures and 230 searchable symbols with recent and frequent lists.
- **Circuits**: 39 components emitted through CircuiTikZ, drag and drop, wires
  bound to terminals, junctions, rotation and flipping, labels, values, voltage
  and current annotations.
- **Physics parts**: forces, springs, pulleys, inclines, fields, waves, optics.
- **Chemistry**: mhchem formula editor, reaction builder with balance check,
  molecule editor generating chemfig.
- Required LaTeX packages are detected and listed, with no duplicates.

### Changed
- Palette has Flow / Circuit / Physics tabs; Flow remains the default.
- Older save files load and generate unchanged.

## November 2026: friendly redesign and guided tour

### Added
- **Guided tour (demo)** under **Help**, in the top bar, on the empty canvas
  and in the Help dialog. 16 animated steps: a spotlight on each part of the
  screen, a bouncing arrow, a pretend pointer that clicks through the controls,
  and on-canvas demonstrations of placing a symbol, typing in a shape and
  connecting shapes. Next / Back / Exit, arrow keys and Esc. Offered once to
  first-time visitors. The diagram is never changed by the tour.
- **Selection bar** floating over the canvas while something is selected:
  Align (with even spacing), Arrange, Duplicate, Group/Ungroup, Lock, Delete.
- Quick, large tooltips on every button; colour-coded toast messages.

### Changed
- **Bright theme**: light panels, dark crisp text, larger fonts, clear hover
  states (tinted fill, outline and glow) on every button.
- **Colour coding**: green for Save / Copy LaTeX / Insert chart / success,
  red for Delete / Clear canvas / errors, amber for unsaved changes.
- **Decluttered toolbar**: about 15 controls instead of 37, on one row. File
  actions moved into a **File** menu, grid/snap into **View**, image/PDF into
  **Export**, and selection actions into the selection bar that appears only
  when needed. Every menu entry says what it does.
- Status bar shows "All changes saved" / "Unsaved changes" in words.

## October 2026: charts from data, fixes and usability pass

### Fixed
- **Zoom shortcuts.** `Ctrl/Cmd` + `+` / `-` / `0` / `1` now work everywhere:
  on the main keyboard and the numpad, with or without Shift, on layouts where
  `+` is not on the `=` key, and while a text field or the property panel has
  focus (previously the browser zoomed the whole page instead). Keyboard and
  toolbar zoom keep the middle of the board still instead of drifting toward
  the top-left corner.
- **Colour fields** no longer show a stale hex value after picking a swatch,
  using the colour picker, or selecting another shape.
- **Zoom and Fit** measure the board live, so they stay correct after the
  palette folds or the property panel changes width.

### Removed
- **Letter shortcuts for shapes** (`R`, `D`, `⇧M`, ...) and their palette
  badges. Shapes are placed from the palette only, so typing on the board can
  no longer arm a shape by accident. The tool keys `V`, `H`, `C` remain.

### Added: charts from Excel / CSV (Power BI-style)
- **Chart from data** in the toolbar and on the empty canvas: load `.xlsx`
  (any sheet), `.csv`/`.tsv`, paste cells from a spreadsheet, or use sample data;
  check column types in a preview table.
- Eight chart types: column, bar, line, area, scatter, pie, donut, histogram.
- Field wells **Axis**, **Values**, **Legend**, **Filters** with drag and drop,
  drop-downs and double-click; aggregations sum, average, count, distinct
  count, minimum, maximum, median; count of records; several value fields;
  filters by value or range; sort; top N; date grouping by month, quarter,
  year; stacking; histogram bins.
- Formatting: seven colour themes plus a colour per series or slice, titles
  (automatic from the field names, editable, hideable), legend position, data
  labels, pie labels, bar width, line width/style, markers, area opacity,
  axis range, gridlines, frame, label angle, decimals, thousands separator,
  short numbers, prefix/suffix, background.
- **PGFPlots output** with the data, field names and exact colours written
  into the code (no external data file), drawn from the same layout as the
  canvas so plot area, ranges, ticks, bars, colours and labels match.

### Usability
- The app is now titled **FlowTikZ**; the code panel is "LaTeX output"; the
  main action is a highlighted **Copy LaTeX** button; the code-panel buttons
  wrap instead of overlapping on narrow screens.
- The **Symbols** palette can fold away (« / ») to widen the canvas.
- A new chart is fully visible when inserted; **Load example**, **Open** and
  **Restore** fit the diagram to the screen; **Load example** asks before
  replacing unsaved work.
- Tooltips on every toolbar button; clearer labels (**Import diagram**,
  **Help**); the zoom level is shown in the toolbar and resets on click.
- The property panel's heading shows the shape's text rather than its id; the
  status bar counts shapes, charts and connectors separately with correct
  plurals; the "Ready to compile" line lists the packages the code needs.
- The help dialog starts with a three-step quick start for flowcharts and
  charts.

### Verification
- 497 automated tests (80 new for charts, plus new zoom tests); 9 pdflatex
  fixtures including every chart type and a chart pasted into an article;
  canvas-against-PDF overlay checks; a 400-chart random stress test.
