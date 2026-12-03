# PDF and Word to LaTeX, and freehand drawing

## Converting a document

**File → PDF → LaTeX project** or **File → Word → LaTeX project**, or drop a
`.pdf` / `.docx` file anywhere on the app. Everything runs in the browser
(pdf.js for PDFs, a built-in OOXML reader for Word); nothing is uploaded and no
internet connection is needed.

| What | PDF | Word (.docx) |
| --- | --- | --- |
| Page | Paper size, margins, one or two columns, page numbers | Paper size, margins, line and paragraph spacing |
| Text | Headings (levels from size and weight), paragraphs, bold, italic, underline, strike-through, colours, sizes, small caps, monospace, highlights, links | The same, from Word's styles and direct formatting |
| Lists | Bulleted and numbered, nested by indentation | From Word's numbering definitions |
| Tables | Ruled and booktabs tables, column alignment, shading | Grid, column widths, merged cells, shading, captions |
| Formulas | Rebuilt from the glyph layout: fractions (display and inline), roots, sums/integrals with limits, scripts, sized delimiters, matrices and column vectors | Office Math translated structure for structure |
| Figures | Diagrams, charts (with tick labels, legend and axis titles), shapes and photos rendered at 150/300/600 dpi into `figures/` | Pictures copied byte for byte; charts as editable FlowTikZ figures or 300 dpi images |

After conversion a report lists the counts, the fonts used and anything worth
checking (for example a formula rebuilt with low confidence; a picture of the
original is then saved in `figures/equations/` for comparison).

The project then behaves like any opened Overleaf zip: preview, **Draw here**
to add figures, **Edit** on the LaTeX tab to change the source (`Ctrl+Enter`
applies, `Ctrl+Z` outside the editor undoes), and **Download .zip**.

Characters that pdfLaTeX cannot print are declared with
`\DeclareUnicodeCharacter` (with their maths spelling where one exists), so a
converted document always compiles.

### Limits

- Scanned PDFs have no text layer; each page is placed as an image. Run OCR
  first to get editable text.
- Formula reconstruction reads positions, not the original source: unusual
  layouts (commutative diagrams, multi-line `align` with complex alignment)
  may need touching up. Low-confidence formulas are flagged in the report.
- Old `.doc` files must be saved as `.docx` first.

## Freehand drawing

Pen (`P`), highlighter (`M`) and eraser (`E`) sit next to the tools; they also
work inside a document's drawing frame. The bar at the bottom of the canvas
sets colour, width, opacity and smoothing (Exact, Smooth, Smoother); `Shift`
draws a straight line.

Every pointer sample is kept (coalesced events included). The stroke is lightly
smoothed, split at real corners, and each piece is fitted with as few cubic
Bézier curves as stay within a fraction of a screen pixel of the hand
(Schneider's algorithm, with Newton reparameterisation). Nearly straight pieces
become straight lines. The canvas draws the curves with SVG `C`; TikZ draws the
same control points with `.. controls .. and ..`, `line cap=round`,
`line join=round` and no fill. Coordinates are written to 1 µm, so the
compiled drawing is the same vector as on screen.

Strokes are ordinary objects: select, move, resize (the pen width stays),
rotate, flip, recolour, change width, opacity or dash style, lock, undo.
