import { buildZip, fileEntry, type WriteEntry } from '../project/zipWriter';

/**
 * What a converter produces: the files of a LaTeX project and a plain report
 * of what was recognised and what was approximated. The project is packed as
 * an ordinary zip and opened by the same code as an Overleaf download, so
 * preview, drawing in the document, the source editor and Download .zip work
 * on a converted document exactly as on any other project.
 */

export interface ConvertedFile {
  path: string;
  data: Uint8Array | string;
}

export interface ConversionReport {
  source: 'pdf' | 'docx';
  pages?: number;
  headings: number;
  paragraphs: number;
  lists: number;
  tables: number;
  equations: number;
  inlineMath: number;
  figures: number;
  images: number;
  links: number;
  /** Fonts found in the source and what the LaTeX uses instead. */
  fonts: string[];
  /** Things that could not be carried over exactly, in plain words. */
  notes: string[];
  /** Blocks that could not be rebuilt and were written as plain text. */
  fallbacks?: number;
}

export function emptyReport(source: 'pdf' | 'docx'): ConversionReport {
  return { source, headings: 0, paragraphs: 0, lists: 0, tables: 0, equations: 0, inlineMath: 0, figures: 0, images: 0, links: 0, fonts: [], notes: [] };
}

export interface ConversionResult {
  /** Project name (file stem). */
  name: string;
  files: ConvertedFile[];
  mainPath: string;
  report: ConversionReport;
}

export interface ConvertProgress {
  stage: string;
  done: number;
  total: number;
}

export type ProgressFn = (p: ConvertProgress) => void;

/** Pack converted files into a zip, main file first, inside one folder named after the project. */
export async function packProject(result: ConversionResult): Promise<Blob> {
  const enc = new TextEncoder();
  const sorted = [...result.files].sort((a, b) => (a.path === result.mainPath ? -1 : b.path === result.mainPath ? 1 : a.path.localeCompare(b.path)));
  const entries: WriteEntry[] = [];
  for (const f of sorted) {
    const bytes = typeof f.data === 'string' ? enc.encode(f.data) : f.data;
    entries.push(await fileEntry(f.path, bytes));
  }
  return buildZip(entries);
}

/** Let the browser paint between heavy steps. */
export function yieldToUi(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}
