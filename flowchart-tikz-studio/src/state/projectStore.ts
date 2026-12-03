import { create } from 'zustand';
import { useEditor } from './store';
import { emptyDiagram } from '../model/defaults';
import type { Diagram } from '../model/types';
import type { LatexProject, LoadProgress } from '../project/project';
import type { Block, ProjectDocument } from '../project/document';
import type { Placement, Target } from '../project/figure';
import { downloadBlob } from '../export/file';
import type { ConversionReport, ConvertProgress } from '../convert/project';

/** A PDF or Word document waiting for the user to start its conversion. */
export interface ConvertRequest {
  kind: 'pdf' | 'docx';
  file: Blob;
  name: string;
}

export interface ConvertingState {
  kind: 'pdf' | 'docx';
  name: string;
  progress: ConvertProgress | null;
  error: string | null;
}

/**
 * What to tell the user when a file cannot be converted at all. The
 * converters fall back to plain text or page images for anything inside a
 * readable file, so this is only reached for files that cannot be opened;
 * a programming error is never shown raw.
 */
export function friendlyConvertError(err: unknown, kind: 'pdf' | 'docx'): string {
  const e = err as { name?: string; message?: string } | null;
  const name = e?.name ?? '';
  const msg = e?.message ?? '';
  if (name === 'PasswordException' || /password/i.test(msg)) return 'This PDF is protected with a password. Open it, save a copy without the password (Print → Save as PDF works), and convert that copy.';
  if (name === 'InvalidPDFException' || /Invalid PDF|not a PDF/i.test(msg)) return 'This file is damaged or is not really a PDF. Try opening it and saving it again as PDF, then convert the new copy.';
  if (name === 'MissingPDFException') return 'The file could not be read. It may have been moved or deleted while it was being opened.';
  if (name === 'DocxError' && msg) return msg;
  if (/out of memory|allocation failed|Array buffer allocation/i.test(msg)) return `This ${kind === 'pdf' ? 'PDF' : 'document'} is too large to convert in the browser. Try a lower figure resolution, or split it into smaller parts.`;
  return `This ${kind === 'pdf' ? 'PDF' : 'Word document'} could not be opened for conversion. If it opens normally elsewhere, save a fresh copy (${kind === 'pdf' ? 'Print → Save as PDF' : 'File → Save As → .docx'}) and convert that. (Details: ${msg || name || 'unknown'})`;
}

/** What a dropped or picked file is, by its first bytes and then its name. */
export async function documentKind(file: Blob, name: string): Promise<'pdf' | 'docx' | 'doc' | null> {
  const part = file.slice(0, 8);
  const head = new Uint8Array(
    typeof part.arrayBuffer === 'function'
      ? await part.arrayBuffer()
      : await new Promise<ArrayBuffer>((resolve, reject) => {
          const r = new FileReader();
          r.onload = () => resolve(r.result as ArrayBuffer);
          r.onerror = () => reject(r.error);
          r.readAsArrayBuffer(part);
        }),
  );
  if (head[0] === 0x25 && head[1] === 0x50 && head[2] === 0x44 && head[3] === 0x46) return 'pdf';
  if (head[0] === 0xd0 && head[1] === 0xcf && head[2] === 0x11 && head[3] === 0xe0) return 'doc';
  if (/\.pdf$/i.test(name)) return 'pdf';
  if (/\.(docx|docm|dotx)$/i.test(name)) return 'docx';
  if (/\.doc$/i.test(name)) return 'doc';
  if (head[0] === 0x50 && head[1] === 0x4b && /\.(docx|docm|dotx)$/i.test(name)) return 'docx';
  return null;
}

/* The project code is loaded the first time a project is opened. */
type Lib = typeof import('../project/lib');
let lib: Lib | null = null;
async function loadLib(): Promise<Lib> {
  if (!lib) lib = await import('../project/lib');
  return lib;
}
/** Only called once a project exists, by which time the code is loaded. */
const L = (): Lib => {
  if (!lib) throw new Error('Project code is not loaded yet.');
  return lib;
};

/**
 * State of the LaTeX-project mode: the imported project, its parsed
 * document, where the user wants to draw, the drawing in progress, and the
 * history of document edits (so Ctrl+Z works on the document too).
 */

export interface Caret extends Target {
  blockKey: string;
}

export interface Frame {
  mode: 'new' | 'edit';
  target: Caret;
  /** For 'edit': the figure being changed. */
  blockKey?: string;
  figureId: string;
  caption: string;
  label: string;
  placement: Placement;
  height: number;
}

type Snapshot = Record<string, string>;

export interface ImportState {
  name: string;
  progress: LoadProgress | null;
  error: { message: string; details: string[] } | null;
}

interface ProjectState {
  project: LatexProject | null;
  doc: ProjectDocument | null;
  /** Bumped on every document change. */
  version: number;
  importing: ImportState | null;
  /** A project waiting for the user to confirm its main file. */
  pending: LatexProject | null;
  leftTab: 'files' | 'source' | 'figure';
  activeFile: string | null;
  caret: Caret | null;
  frame: Frame | null;
  past: Snapshot[];
  future: Snapshot[];
  zoom: number;
  exporting: boolean;
  /** Document version at the last download, to tell whether there is anything new. */
  savedVersion: number;
  /** The flowchart (and code view) that were there before the project opened. */
  stash: { doc: Diagram; past: Diagram[]; future: Diagram[]; outputMode: 'standalone' | 'snippet' } | null;
  /** Files changed and not yet downloaded. */
  dirtyCount: () => number;
  /** A converted project that has not been downloaded yet. */
  unsavedConversion: boolean;
  /** Anything that would be lost by closing the project. */
  hasUnsaved: () => boolean;

  /* PDF / Word -> LaTeX project */
  convertRequest: ConvertRequest | null;
  converting: ConvertingState | null;
  conversionReport: ConversionReport | null;
  /** Ask to convert a PDF or Word file; opens the options dialog. */
  requestConvert: (file: Blob, name?: string) => Promise<void>;
  cancelConvert: () => void;
  convertDocument: (opts: { dpi: number; vectorFigures: boolean }) => Promise<void>;
  dismissConvertError: () => void;
  dismissReport: () => void;
  /** Replace the text of one project file (source editing), as one undo step. */
  editFile: (path: string, text: string) => boolean;

  importZip: (file: File | Blob, name?: string) => Promise<void>;
  dismissImport: () => void;
  confirmMain: (path: string) => void;
  setMain: (path: string) => void;
  close: () => void;
  setLeftTab: (t: ProjectState['leftTab']) => void;
  setActiveFile: (p: string | null) => void;
  setZoom: (z: number) => void;
  setCaret: (c: Caret | null) => void;
  openFrame: (target: Caret) => void;
  /** In project mode, make sure a drawing is open (at the caret, or at the end) before a tool inserts into it. */
  ensureFrame: () => boolean;
  editFigure: (block: Block) => Promise<void>;
  updateFrame: (patch: Partial<Frame>) => void;
  cancelFrame: () => void;
  commitFrame: () => Promise<boolean>;
  removeFigure: (block: Block) => void;
  undo: () => void;
  redo: () => void;
  canUndo: () => boolean;
  canRedo: () => boolean;
  download: () => Promise<void>;
  mainText: () => string;
}

const HISTORY = 100;

let convertAbort = false;
class ConvertCancelled extends Error {
  constructor() {
    super('cancelled');
  }
}

function reparse(project: LatexProject): ProjectDocument {
  return L().parseDocument(project.mainPath, L().access(project));
}

function enterProjectMode(get: () => ProjectState, set: (p: Partial<ProjectState>) => void, project: LatexProject) {
  const ed = useEditor.getState();
  const stash = get().stash ?? { doc: ed.doc, past: ed.past, future: ed.future, outputMode: ed.outputMode };
  ed.loadDocument(emptyDiagram('Figure'), { markSaved: true });
  // A figure goes into an existing document: show its code as a snippet.
  ed.setOutputMode('snippet');
  set({
    project,
    doc: reparse(project),
    version: get().version + 1,
    pending: null,
    importing: null,
    savedVersion: get().version + 1,
    leftTab: 'files',
    activeFile: project.mainPath,
    caret: null,
    frame: null,
    past: [],
    future: [],
    stash,
  });
  ed.setStatus(`Opened ${project.name}. Click anywhere in the document to add a drawing there.`);
}

function nextFigureId(doc: ProjectDocument | null): string {
  const used = new Set(doc?.blocks.filter((b) => b.figureId).map((b) => b.figureId!) ?? []);
  let n = used.size + 1;
  while (used.has(`fig${n}`)) n++;
  return `fig${n}`;
}

export const useProject = create<ProjectState>((set, get) => ({
  project: null,
  doc: null,
  version: 0,
  importing: null,
  pending: null,
  leftTab: 'files',
  activeFile: null,
  caret: null,
  frame: null,
  past: [],
  future: [],
  zoom: 1,
  exporting: false,
  savedVersion: 0,
  stash: null,
  unsavedConversion: false,
  convertRequest: null,
  converting: null,
  conversionReport: null,

  importZip: async (file, name) => {
    const fileName = name ?? (file as File).name ?? 'project.zip';
    if (get().project && get().hasUnsaved() && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm('Open another project? Changes to the current one that you have not downloaded will be lost.')) return;
    }
    set({ importing: { name: fileName, progress: null, error: null } });
    try {
      const { loadProject } = await loadLib();
      const project = await loadProject(file, fileName, (progress) => {
        const cur = get().importing;
        if (cur) set({ importing: { ...cur, progress } });
      });
      if (project.detection.ambiguous) {
        set({ pending: project, importing: null });
        return;
      }
      enterProjectMode(get, set, project);
      set({ unsavedConversion: false });
      if (project.warnings.length) useEditor.getState().setStatus(`Opened ${project.name} with ${project.warnings.length} note${project.warnings.length > 1 ? 's' : ''}: ${project.warnings[0]}`);
    } catch (err) {
      const details = (err as { details?: string[] })?.details ?? [];
      const message = err instanceof Error ? err.message : 'The project could not be opened.';
      set({ importing: { name: fileName, progress: null, error: { message, details } } });
    }
  },

  dismissImport: () => set({ importing: null, pending: null }),

  confirmMain: (path) => {
    const p = get().pending;
    if (!p || !(path in p.files)) return;
    p.mainPath = path;
    enterProjectMode(get, set, p);
  },

  setMain: (path) => {
    const p = get().project;
    if (!p || !p.detection.candidates.some((c) => c.path === path)) return;
    p.mainPath = path;
    set({ doc: reparse(p), version: get().version + 1, caret: null, frame: null, activeFile: path });
    useEditor.getState().setStatus(`${path} is now the main file.`);
  },

  close: () => {
    const { project, stash } = get();
    if (project && get().hasUnsaved() && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm('Close the project? Changes you have not downloaded will be lost.')) return;
    }
    const ed = useEditor.getState();
    if (stash) {
      ed.loadDocument(stash.doc, { markSaved: !ed.dirty });
      useEditor.setState({ past: stash.past, future: stash.future });
      ed.setOutputMode(stash.outputMode);
    }
    set({ project: null, doc: null, caret: null, frame: null, past: [], future: [], stash: null, pending: null, activeFile: null, unsavedConversion: false });
  },

  setLeftTab: (t) => set({ leftTab: t }),
  setActiveFile: (p) => set({ activeFile: p, leftTab: p ? 'source' : get().leftTab }),
  setZoom: (z) => set({ zoom: Math.max(0.4, Math.min(2.5, Math.round(z * 100) / 100)) }),
  setCaret: (c) => set({ caret: c }),

  openFrame: (target) => {
    if (get().frame) return;
    const ed = useEditor.getState();
    ed.loadDocument(emptyDiagram('Figure'), { markSaved: true });
    set({
      caret: null,
      leftTab: 'figure',
      frame: { mode: 'new', target, figureId: nextFigureId(get().doc), caption: '', label: '', placement: 'here', height: 420 },
    });
  },

  ensureFrame: () => {
    const s = get();
    if (!s.project || !s.doc) return false;
    if (s.frame) return true;
    s.openFrame(s.caret ?? endTarget(s.doc));
    useEditor.getState().setStatus(s.caret ? 'Drawing opened at the spot you picked.' : 'Drawing opened at the end of the document. Click in the text first to put it somewhere else.');
    return true;
  },

  editFigure: async (block) => {
    if (get().frame || block.kind !== 'flowtikz') return;
    const diagram = await L().decodeDiagram(block.text);
    const ed = useEditor.getState();
    if (!diagram) {
      ed.setStatus('This figure\'s drawing data is missing or damaged, so it cannot be edited visually.');
      return;
    }
    ed.loadDocument(diagram, { markSaved: true });
    const caption = /\\caption(?:of\{figure\})?\{((?:[^{}]|\{[^{}]*\})*)\}/.exec(block.text)?.[1] ?? '';
    const label = /\\label\{([^}]*)\}/.exec(block.text)?.[1] ?? '';
    const placement: Placement = /\\begin\{figure\*?\}/.test(block.text) ? 'float' : 'here';
    set({
      caret: null,
      leftTab: 'figure',
      frame: {
        mode: 'edit',
        target: { file: block.file, offset: block.start, after: false, indent: block.indent, blockKey: block.key },
        blockKey: block.key,
        figureId: block.figureId!,
        caption: unescapeCaption(caption),
        label,
        placement,
        height: 420,
      },
    });
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        const r = document.querySelector('.canvas-shell')?.getBoundingClientRect();
        if (r && r.width > 0) useEditor.getState().fitToView({ width: r.width, height: r.height });
      });
    }
  },

  updateFrame: (patch) => {
    const f = get().frame;
    if (f) set({ frame: { ...f, ...patch } });
  },

  cancelFrame: () => {
    useEditor.getState().loadDocument(emptyDiagram('Figure'), { markSaved: true });
    set({ frame: null, leftTab: 'files' });
  },

  commitFrame: async () => {
    const { frame, project, doc } = get();
    const ed = useEditor.getState();
    if (!frame || !project || !doc) return false;
    const diagram = ed.doc;
    if (diagram.order.length === 0) {
      ed.setStatus('The drawing is empty. Add a shape (or a template) first, or press Cancel.');
      return false;
    }
    const { documentStyle, slugLabel, planInsert, planReplace, access } = L();
    const style = documentStyle(doc.bodyFiles.map((p) => project.files[p]?.text ?? ''));
    let label = frame.label.trim();
    if (frame.caption.trim() && !label) {
      const taken = new Set(doc.blocks.flatMap((b) => b.labels));
      const base = style.labelPrefix + slugLabel(frame.caption, `flowtikz-${frame.figureId}`);
      label = base;
      for (let n = 2; taken.has(label); n++) label = `${base}-${n}`;
    }
    const opts = { id: frame.figureId, caption: frame.caption, label, placement: frame.placement };
    try {
      const files = access(project);
      const edits =
        frame.mode === 'edit' && frame.blockKey
          ? await planReplace(doc, files, diagram, doc.blocks.find((b) => b.key === frame.blockKey)!, opts)
          : await planInsert(doc, files, diagram, frame.target, opts);
      applyEdits(get, set, edits);
      ed.loadDocument(emptyDiagram('Figure'), { markSaved: true });
      set({ frame: null, leftTab: 'source', activeFile: frame.target.file });
      ed.setStatus(frame.mode === 'edit' ? 'Figure updated in the document.' : `Drawing added to ${frame.target.file}. The text after it moved down; Ctrl+Z takes it out again.`);
      return true;
    } catch (err) {
      ed.setStatus(err instanceof Error ? err.message : 'The drawing could not be added.');
      return false;
    }
  },

  removeFigure: (block) => {
    const { project, doc } = get();
    if (!project || !doc) return;
    applyEdits(get, set, L().planRemove(doc, L().access(project), block));
    useEditor.getState().setStatus('Figure removed from the document. Ctrl+Z brings it back.');
  },

  undo: () => {
    const { past, project } = get();
    if (!project || !past.length) return;
    const snap = past[past.length - 1];
    const redo: Snapshot = {};
    for (const p of Object.keys(snap)) {
      redo[p] = project.files[p].text ?? '';
      project.files[p].text = snap[p];
    }
    set({ past: past.slice(0, -1), future: [redo, ...get().future].slice(0, HISTORY), doc: reparse(project), version: get().version + 1, caret: null });
    useEditor.getState().setStatus('Undid the last change to the document.');
  },

  redo: () => {
    const { future, project } = get();
    if (!project || !future.length) return;
    const snap = future[0];
    const undo: Snapshot = {};
    for (const p of Object.keys(snap)) {
      undo[p] = project.files[p].text ?? '';
      project.files[p].text = snap[p];
    }
    set({ future: future.slice(1), past: [...get().past, undo].slice(-HISTORY), doc: reparse(project), version: get().version + 1, caret: null });
  },

  canUndo: () => get().past.length > 0,
  canRedo: () => get().future.length > 0,

  download: async () => {
    const { project } = get();
    if (!project || get().exporting) return;
    set({ exporting: true });
    try {
      const blob = await L().exportProject(project);
      downloadBlob(blob, `${project.name}-flowtikz.zip`);
      set({ savedVersion: get().version, unsavedConversion: false });
      useEditor.getState().setStatus(`Saved ${project.name}-flowtikz.zip with ${get().dirtyCount()} changed file(s). Upload it to Overleaf as a new project.`);
    } catch (err) {
      useEditor.getState().setStatus(err instanceof Error ? `Export failed: ${err.message}` : 'Export failed.');
    } finally {
      set({ exporting: false });
    }
  },

  hasUnsaved: () => get().unsavedConversion || get().dirtyCount() > 0,

  requestConvert: async (file, name) => {
    const fileName = name ?? (file as File).name ?? 'document';
    const kind = await documentKind(file, fileName);
    if (kind === 'doc') {
      set({ converting: { kind: 'docx', name: fileName, progress: null, error: 'This is an old Word 97-2003 .doc file. Open it in Word (or LibreOffice) and save it as .docx, then convert the .docx.' } });
      return;
    }
    if (!kind) {
      set({ converting: { kind: 'pdf', name: fileName, progress: null, error: 'Only PDF (.pdf) and Word (.docx) documents can be converted to a LaTeX project.' } });
      return;
    }
    set({ convertRequest: { kind, file, name: fileName }, converting: null });
  },

  cancelConvert: () => {
    convertAbort = true;
    set({ convertRequest: null, converting: null });
  },

  convertDocument: async (opts) => {
    const req = get().convertRequest;
    if (!req || get().converting) return;
    if (get().project && get().hasUnsaved() && typeof window !== 'undefined' && typeof window.confirm === 'function') {
      if (!window.confirm('Convert this document? Changes to the open project that you have not downloaded will be lost.')) return;
    }
    convertAbort = false;
    set({ convertRequest: null, converting: { kind: req.kind, name: req.name, progress: null, error: null } });
    const onProgress = (p: ConvertProgress) => {
      if (convertAbort) throw new ConvertCancelled();
      const cur = get().converting;
      if (cur) set({ converting: { ...cur, progress: p } });
    };
    try {
      const conv = await import('../convert/browser');
      const { packProject } = await import('../convert/project');
      const result =
        req.kind === 'pdf'
          ? await conv.convertPdfFile(req.file, req.name, { dpi: opts.dpi, onProgress })
          : await conv.convertDocxFile(req.file, req.name, { vectorFigures: opts.vectorFigures, onProgress });
      if (convertAbort) return;
      onProgress({ stage: 'Opening the LaTeX project', done: 0, total: 1 });
      const zip = await packProject(result);
      const { loadProject } = await loadLib();
      const project = await loadProject(zip, `${result.name}.zip`);
      project.mainPath = result.mainPath;
      if (convertAbort) return;
      enterProjectMode(get, set, project);
      set({ converting: null, conversionReport: result.report, unsavedConversion: true });
      useEditor.getState().setStatus(`Converted ${req.name} to a LaTeX project. Click in the document to draw there, edit the source on the LaTeX tab, and Download .zip for Overleaf.`);
    } catch (err) {
      if (err instanceof ConvertCancelled || convertAbort) {
        set({ converting: null });
        useEditor.getState().setStatus('Conversion cancelled.');
        return;
      }
      set({ converting: { kind: req.kind, name: req.name, progress: null, error: friendlyConvertError(err, req.kind) } });
    }
  },

  dismissConvertError: () => set({ converting: null }),
  dismissReport: () => set({ conversionReport: null }),

  editFile: (path, text) => {
    const { project } = get();
    if (!project || !project.files[path] || project.files[path].text === undefined) return false;
    if (project.files[path].text === text) return false;
    applyEdits(get, set, new Map([[path, text]]));
    return true;
  },

  dirtyCount: () => {
    const p = get().project;
    return p && lib ? lib.modifiedPaths(p).length : 0;
  },

  mainText: () => {
    const p = get().project;
    return p ? p.files[p.mainPath]?.text ?? '' : '';
  },
}));

function applyEdits(get: () => ProjectState, set: (p: Partial<ProjectState>) => void, edits: Map<string, string>) {
  const project = get().project!;
  const before: Snapshot = {};
  for (const [p, t] of edits) {
    if (!project.files[p]) continue;
    before[p] = project.files[p].text ?? '';
    project.files[p].text = t;
  }
  if (!Object.keys(before).length) return;
  set({ past: [...get().past, before].slice(-HISTORY), future: [], doc: reparse(project), version: get().version + 1, caret: null });
}

/** After the last visible block (or at the top of an empty body). */
export function endTarget(doc: ProjectDocument): Caret {
  const vis = doc.blocks.filter((b) => !b.hidden);
  const last = vis[vis.length - 1];
  if (last) return { file: last.file, offset: last.end, after: true, indent: last.indent, blockKey: last.key };
  return { file: doc.mainPath, offset: Math.max(0, doc.outline.bodyStart), after: true, indent: '', blockKey: '__empty__' };
}

function unescapeCaption(s: string): string {
  return s
    .replace(/\\textbackslash\{\}/g, '\\')
    .replace(/\\textasciitilde\{\}/g, '~')
    .replace(/\\textasciicircum\{\}/g, '^')
    .replace(/\\([#$%&_{}])/g, '$1');
}
