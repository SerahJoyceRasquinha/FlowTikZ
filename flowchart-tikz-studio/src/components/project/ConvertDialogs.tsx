import { useEffect, useRef, useState } from 'react';
import { useProject } from '../../state/projectStore';
import { Icon } from '../Icon';

/**
 * Before a PDF or Word document is converted: what will happen and the few
 * choices that matter. After: what was recognised, and anything that could
 * not be carried over exactly.
 */

const DPI_CHOICES = [
  { dpi: 150, label: '150 dpi', hint: 'Screen' },
  { dpi: 300, label: '300 dpi', hint: 'Print (recommended)' },
  { dpi: 600, label: '600 dpi', hint: 'Fine detail' },
];

export function ConvertDialog() {
  const req = useProject((s) => s.convertRequest);
  const cancel = useProject((s) => s.cancelConvert);
  const run = useProject((s) => s.convertDocument);
  const [dpi, setDpi] = useState(300);
  const [vector, setVector] = useState(true);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (req) (ref.current?.querySelector('[data-autofocus]') as HTMLElement | null)?.focus();
  }, [req]);
  if (!req) return null;
  const pdf = req.kind === 'pdf';
  return (
    <div className="modal-backdrop">
      <div
        className="modal pj-modal cv-modal"
        role="dialog"
        aria-modal="true"
        aria-label={pdf ? 'Convert a PDF to a LaTeX project' : 'Convert a Word document to a LaTeX project'}
        ref={ref}
        onKeyDown={(e) => {
          if (e.key === 'Escape') cancel();
          if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) void run({ dpi, vectorFigures: vector });
        }}
        data-testid="convert-dialog"
      >
        <header>
          <span className="eyebrow">{pdf ? 'PDF → LaTeX project' : 'Word → LaTeX project'}</span>
          <h2>
            <Icon name={pdf ? 'pdf' : 'word'} size={18} /> Convert {req.name}
          </h2>
        </header>
        <ul className="cv-list">
          <li>
            <b>Text and styles</b> — headings, paragraphs, bold, italic, underline, colours, sizes, lists and links become ordinary LaTeX.
          </li>
          <li>
            <b>Formulas</b> — {pdf ? 'rebuilt from the page as real LaTeX maths (fractions, roots, sums, scripts…).' : 'Word equations are translated into amsmath, structure for structure.'}
          </li>
          <li>
            <b>Tables</b> — {pdf ? 'rows and columns between ruled lines become tabular.' : 'with merged cells, shading and column widths.'}
          </li>
          <li>
            <b>Figures</b> — {pdf ? 'diagrams, charts, shapes and photos are saved as high-resolution images in figures/ and placed where they were.' : 'pictures are copied into figures/ at their original resolution.'}
          </li>
        </ul>
        {pdf ? (
          <fieldset className="cv-opts">
            <legend>Figure resolution</legend>
            <div className="segmented" role="radiogroup" aria-label="Figure resolution">
              {DPI_CHOICES.map((c) => (
                <button key={c.dpi} role="radio" aria-checked={dpi === c.dpi} className={dpi === c.dpi ? 'on' : ''} onClick={() => setDpi(c.dpi)} title={c.hint} data-dpi={c.dpi}>
                  {c.label}
                </button>
              ))}
            </div>
            <p className="note">{DPI_CHOICES.find((c) => c.dpi === dpi)?.hint}. Photos are never saved below their own resolution.</p>
          </fieldset>
        ) : (
          <fieldset className="cv-opts">
            <legend>Charts and drawn shapes</legend>
            <label className={`pj-candidate${vector ? ' on' : ''}`}>
              <input type="radio" name="cv-fig" checked={vector} onChange={() => setVector(true)} data-option="vector" />
              <span>
                <b>Editable vector figures (recommended)</b>
                <span className="note">Exact TikZ / PGFPlots with the chart's data. Open them again in FlowTikZ and edit them on the canvas.</span>
              </span>
            </label>
            <label className={`pj-candidate${!vector ? ' on' : ''}`}>
              <input type="radio" name="cv-fig" checked={!vector} onChange={() => setVector(false)} data-option="image" />
              <span>
                <b>High-resolution images</b>
                <span className="note">Saved as PNG files in figures/, about 300 dpi.</span>
              </span>
            </label>
          </fieldset>
        )}
        <p className="note">Nothing is uploaded: the document is converted here in your browser. The result opens as a LaTeX project you can preview, edit, draw in, and download as a .zip for Overleaf.</p>
        <footer className="pj-foot">
          <button className="btn" onClick={cancel}>
            Cancel
          </button>
          <button className="btn primary" onClick={() => void run({ dpi, vectorFigures: vector })} data-autofocus data-action="run-convert">
            <Icon name="check" size={16} /> Convert
          </button>
        </footer>
      </div>
    </div>
  );
}

export function ConversionReportDialog() {
  const report = useProject((s) => s.conversionReport);
  const dismiss = useProject((s) => s.dismissReport);
  const name = useProject((s) => s.project?.name ?? '');
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (report) (ref.current?.querySelector('[data-autofocus]') as HTMLElement | null)?.focus();
  }, [report]);
  if (!report) return null;
  const rows: [string, number][] = [
    ['Headings', report.headings],
    ['Paragraphs', report.paragraphs],
    ['Lists', report.lists],
    ['Tables', report.tables],
    ['Display formulas', report.equations],
    ['Formulas in the text', report.inlineMath],
    ['Figures', report.figures],
    ['Pictures', report.images],
    ['Links', report.links],
  ];
  return (
    <div className="modal-backdrop">
      <div className="modal pj-modal cv-modal" role="dialog" aria-modal="true" aria-label="Conversion report" ref={ref} onKeyDown={(e) => e.key === 'Escape' && dismiss()} data-testid="conversion-report">
        <header>
          <span className="eyebrow">{report.source === 'pdf' ? 'Converted from PDF' : 'Converted from Word'}</span>
          <h2>
            <Icon name="check" size={18} /> {name} is ready
          </h2>
        </header>
        <div className="cv-counts">
          {report.pages ? (
            <div>
              <b>{report.pages}</b>
              <span>Pages</span>
            </div>
          ) : null}
          {rows
            .filter(([, n]) => n > 0)
            .map(([label, n]) => (
              <div key={label}>
                <b>{n}</b>
                <span>{label}</span>
              </div>
            ))}
        </div>
        {report.fonts.length > 0 && (
          <p className="note">
            <b>Fonts:</b> {report.fonts.join('; ')}.
          </p>
        )}
        {report.notes.length > 0 && (
          <details open>
            <summary>Worth a look</summary>
            <ul className="pj-details">
              {report.notes.map((n: string, i: number) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </details>
        )}
        <p className="note">
          Click anywhere in the document to draw a figure there, use the <b>LaTeX</b> tab to edit the source, and <b>Download .zip</b> to take it to Overleaf.
        </p>
        <footer className="pj-foot">
          <button className="btn primary" onClick={dismiss} data-autofocus>
            Start editing
          </button>
        </footer>
      </div>
    </div>
  );
}

/** Progress while a document converts, and a plain message if it cannot be. */
export function ConvertProgressDialog() {
  const st = useProject((s) => s.converting);
  const cancel = useProject((s) => s.cancelConvert);
  const dismiss = useProject((s) => s.dismissConvertError);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (st?.error) (ref.current?.querySelector('[data-autofocus]') as HTMLElement | null)?.focus();
  }, [st?.error]);
  if (!st) return null;
  const what = st.kind === 'pdf' ? 'PDF' : 'Word document';
  if (st.error) {
    return (
      <div className="modal-backdrop">
        <div className="modal pj-modal cv-modal" role="alertdialog" aria-modal="true" aria-label="The document could not be converted" ref={ref} onKeyDown={(e) => e.key === 'Escape' && dismiss()} data-testid="convert-error">
          <header>
            <span className="eyebrow">{st.kind === 'pdf' ? 'PDF → LaTeX project' : 'Word → LaTeX project'}</span>
            <h2>
              <Icon name="x" size={18} /> {st.name} could not be converted
            </h2>
          </header>
          <p className="pj-error">{st.error}</p>
          <footer className="pj-foot">
            <button className="btn primary" onClick={dismiss} data-autofocus>
              OK
            </button>
          </footer>
        </div>
      </div>
    );
  }
  const p = st.progress;
  const pct = p && p.total ? Math.min(100, Math.round((p.done / p.total) * 100)) : 4;
  return (
    <div className="modal-backdrop">
      <div className="modal pj-modal cv-modal" role="dialog" aria-modal="true" aria-label={`Converting the ${what}`} aria-busy="true" data-testid="convert-progress" onKeyDown={(e) => e.key === 'Escape' && cancel()}>
        <header>
          <span className="eyebrow">{st.kind === 'pdf' ? 'PDF → LaTeX project' : 'Word → LaTeX project'}</span>
          <h2>Converting {st.name}…</h2>
        </header>
        <div className="pj-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
          <i style={{ width: `${pct}%` }} />
        </div>
        <p className="note">
          <span className="cv-stage">{p?.stage ?? 'Opening the document'}</span>
          {p && p.total > 1 ? ` — ${Math.min(p.done + 1, p.total)} of ${p.total}` : ''}
        </p>
        <p className="note">Nothing is uploaded: the {what} is converted here in your browser.</p>
        <footer className="pj-foot">
          <button className="btn" onClick={cancel} data-action="cancel-convert">
            Cancel
          </button>
        </footer>
      </div>
    </div>
  );
}

/** Everything the conversion flow shows, in one place for the app to mount. */
export function ConvertDialogs() {
  return (
    <>
      <ConvertDialog />
      <ConvertProgressDialog />
      <ConversionReportDialog />
    </>
  );
}
