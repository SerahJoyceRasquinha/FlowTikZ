// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, Root } from 'react-dom/client';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Blob as NodeBlob } from 'node:buffer';
import App from '../App';
import { useEditor } from '../state/store';
import { documentKind, useProject } from '../state/projectStore';
import { emptyDiagram } from '../model/defaults';
import { resetIdCounters } from '../model/ids';
import { TOUR_STEPS } from '../components/tour/steps';

/**
 * Word -> LaTeX project through the real UI: the File menu entries, the
 * options dialog, the report, the opened project, editing its source on the
 * LaTeX tab (one undo step), and the plain messages for files that cannot
 * be converted.
 */

declare global {
  // eslint-disable-next-line no-var
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

const FIX = join(__dirname, 'fixtures', 'convert');
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  localStorage.clear();
  vi.spyOn(window, 'confirm').mockImplementation(() => true);
  resetIdCounters();
  useEditor.setState({ doc: emptyDiagram(), selection: [], past: [], future: [], snapshot: null, dirty: false });
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  act(() => root.render(<App />));
});

afterEach(async () => {
  await act(async () => useProject.getState().close());
  useProject.setState({ convertRequest: null, converting: null, conversionReport: null });
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

const $ = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel);
async function waitFor<T>(fn: () => T | null | undefined | false, ms = 20000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out');
    await act(async () => {
      await new Promise((r) => setTimeout(r, 20));
    });
  }
}

describe('converting documents', () => {
  it('offers PDF and Word conversion in the File menu', () => {
    act(() => ($('[data-tour="file"] > button') as HTMLButtonElement).click());
    expect($('[data-action="convert-pdf"]')?.textContent).toMatch(/PDF → LaTeX project/);
    expect($('[data-action="convert-docx"]')?.textContent).toMatch(/Word → LaTeX project/);
  });

  it('recognises files by their bytes, not only their names', async () => {
    expect(await documentKind(new Blob(['%PDF-1.7\n']), 'x.bin')).toBe('pdf');
    expect(await documentKind(new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0])]), 'old.doc')).toBe('doc');
    expect(await documentKind(new Blob([readFileSync(join(FIX, 'report.docx'))]), 'report.docx')).toBe('docx');
    expect(await documentKind(new Blob(['hello']), 'notes.txt')).toBe(null);
  });

  it('converts a Word document into an open, editable LaTeX project', async () => {
    await act(async () => useProject.getState().requestConvert(new NodeBlob([readFileSync(join(FIX, 'report.docx'))]) as unknown as Blob, 'report.docx'));
    const dlg = await waitFor(() => $('[data-testid="convert-dialog"]'));
    expect(dlg.textContent).toMatch(/Word → LaTeX project/);
    act(() => ($('[data-action="run-convert"]') as HTMLButtonElement).click());
    const report = await waitFor(() => $('[data-testid="conversion-report"]'));
    expect(report.textContent).toMatch(/Display formulas/);
    const p = useProject.getState();
    expect(p.project?.mainPath).toBe('main.tex');
    expect(p.project?.order.some((f) => f.startsWith('figures/'))).toBe(true);
    expect(p.hasUnsaved()).toBe(true);
    act(() => (report.querySelector('.btn.primary') as HTMLButtonElement).click());
    expect($('[data-testid="conversion-report"]')).toBeNull();

    // Edit the source on the LaTeX tab: one undoable step, the preview follows.
    await waitFor(() => $('[data-pj-tab="source"]'));
    act(() => ($('[data-pj-tab="source"]') as HTMLButtonElement).click());
    act(() => ($('[data-action="edit-source"]') as HTMLButtonElement).click());
    const ed = await waitFor(() => $<HTMLTextAreaElement>('[data-testid="source-editor"]'));
    const before = useProject.getState().mainText();
    const next = before.replace('\\end{document}', 'A sentence typed in the editor.\n\n\\end{document}');
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    act(() => {
      setter.call(ed, next);
      ed.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() => ($('[data-action="done-source"]') as HTMLButtonElement).click());
    expect(useProject.getState().mainText()).toContain('A sentence typed in the editor.');
    expect($('[data-testid="source-editor"]')).toBeNull();
    act(() => useProject.getState().undo());
    expect(useProject.getState().mainText()).toBe(before);
  }, 60_000);

  it('explains an old .doc file plainly', async () => {
    await act(async () => useProject.getState().requestConvert(new Blob([new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 1, 2])]), 'old.doc'));
    const err = await waitFor(() => $('[data-testid="convert-error"]'));
    expect(err.textContent).toMatch(/Word 97-2003/);
  });

  it('is part of the guided tour, with freehand drawing', () => {
    const ids = TOUR_STEPS.map((s) => s.id);
    expect(ids).toContain('convert');
    expect(ids).toContain('ink');
    expect(ids.indexOf('ink')).toBe(ids.indexOf('tools') + 1);
  });
});
