import { useEditor } from '../state/store';
import { INK_COLORS, type InkTool } from '../model/ink';
import { ColorField } from './ColorField';
import { Icon } from './Icon';

/**
 * Pen settings, floating over the board while a freehand tool is active:
 * colour, width, opacity and how much the stroke is smoothed.
 */
export function InkBar() {
  const tool = useEditor((s) => s.tool);
  const ink = useEditor((s) => s.ink);
  const setInk = useEditor((s) => s.setInkStyle);
  const setTool = useEditor((s) => s.setTool);
  if (tool !== 'pen' && tool !== 'highlighter' && tool !== 'eraser') return null;
  const t0 = tool;

  if (tool === 'eraser') {
    return (
      <div className="ink-bar" role="toolbar" aria-label="Eraser" data-testid="ink-bar">
        <span className="ink-title">
          <Icon name="inkEraser" size={16} /> Eraser
        </span>
        <span className="ink-hint">Drag over freehand strokes to remove them · Ctrl+Z brings them back</span>
        <button className="btn tiny" onClick={() => setTool('pen')} data-ink-switch="pen">
          <Icon name="pen" size={14} /> Pen
        </button>
        <button className="btn tiny" onClick={() => setTool('select')} title="Back to the Select tool (Esc)">
          Done
        </button>
      </div>
    );
  }

  const t: InkTool = t0 === 'highlighter' ? 'highlighter' : 'pen';
  const st = ink[t];
  const widths = t === 'pen' ? [1, 2.5, 4, 7] : [10, 16, 24];
  return (
    <div className="ink-bar" role="toolbar" aria-label={t === 'pen' ? 'Pen settings' : 'Highlighter settings'} data-testid="ink-bar" onPointerDown={(e) => e.stopPropagation()}>
      <span className="ink-title">
        <Icon name={t === 'pen' ? 'pen' : 'highlighter'} size={16} /> {t === 'pen' ? 'Pen' : 'Highlighter'}
      </span>
      <div className="ink-swatches" role="radiogroup" aria-label="Colour">
        {INK_COLORS.map((c) => (
          <button
            key={c}
            role="radio"
            aria-checked={st.color.toLowerCase() === c}
            aria-label={`Colour ${c}`}
            className={`ink-swatch${st.color.toLowerCase() === c ? ' on' : ''}`}
            style={{ background: c }}
            onClick={() => setInk(t, { color: c })}
            data-ink-color={c}
          />
        ))}
        <ColorField label="Custom colour" value={st.color} onChange={(c) => setInk(t, { color: c })} />
      </div>
      <span className="bar-sep" />
      <div className="ink-widths" role="radiogroup" aria-label="Width">
        {widths.map((w) => (
          <button key={w} role="radio" aria-checked={Math.abs(st.width - w) < 0.01} className={`ink-width${Math.abs(st.width - w) < 0.01 ? ' on' : ''}`} onClick={() => setInk(t, { width: w })} title={`${w} px`} data-ink-width={w}>
            <i style={{ width: Math.min(18, Math.max(3, w)), height: Math.min(18, Math.max(3, w)), background: st.color, opacity: st.opacity }} />
          </button>
        ))}
        <input
          type="range"
          min={t === 'pen' ? 0.5 : 4}
          max={t === 'pen' ? 16 : 40}
          step={0.5}
          value={st.width}
          onChange={(e) => setInk(t, { width: Number(e.target.value) })}
          aria-label="Stroke width"
          className="ink-range"
          data-ink-range="width"
        />
        <span className="ink-val">{st.width}px</span>
      </div>
      {t === 'highlighter' && (
        <label className="ink-opacity" title="How see-through the highlighter is">
          <span>Opacity</span>
          <input type="range" min={0.1} max={1} step={0.05} value={st.opacity} onChange={(e) => setInk(t, { opacity: Number(e.target.value) })} aria-label="Opacity" className="ink-range" />
        </label>
      )}
      <span className="bar-sep" />
      <div className="segmented ink-smooth" role="radiogroup" aria-label="Smoothing" title="How much the stroke is evened out before it becomes curves">
        {(['Exact', 'Smooth', 'Smoother'] as const).map((label, k) => (
          <button key={label} role="radio" aria-checked={st.smoothing === k} className={st.smoothing === k ? 'on' : ''} onClick={() => setInk(t, { smoothing: k as 0 | 1 | 2 })} data-ink-smooth={k}>
            {label}
          </button>
        ))}
      </div>
      <span className="ink-hint">Shift: straight line</span>
      <button className="btn tiny" onClick={() => setTool('select')} title="Back to the Select tool (Esc)">
        Done
      </button>
    </div>
  );
}
