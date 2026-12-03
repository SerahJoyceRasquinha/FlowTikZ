import { openZip, readEntry, type ZipArchive, type ZipEntry } from '../../project/zip';
import { parseXml, childElements, localName, type XmlElement, type XmlNode } from '../../import/xml/parser';

/**
 * Reading a Word package (.docx): a zip of XML parts tied together by
 * relationship files. Everything here is data-only - no part of the document
 * is ever executed or rendered from its markup.
 */

export interface Rel {
  id: string;
  type: string;
  target: string;
  external: boolean;
}

export class DocxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'DocxError';
  }
}

export interface DocxPackage {
  archive: ZipArchive;
  entries: Map<string, ZipEntry>;
  read(path: string): Promise<Uint8Array | null>;
  readXml(path: string): Promise<XmlElement | null>;
  rels(partPath: string): Promise<Map<string, Rel>>;
}

export async function openDocx(file: Blob, name: string): Promise<DocxPackage> {
  let archive: ZipArchive;
  try {
    archive = await openZip(file);
  } catch {
    if (/\.doc$/i.test(name)) throw new DocxError('This is an old Word 97-2003 document (.doc). Open it in Word and use File > Save As > Word Document (.docx), then convert that.');
    throw new DocxError('This file is not a Word document (.docx).');
  }
  const entries = new Map<string, ZipEntry>();
  for (const e of archive.entries) if (!e.dir) entries.set(e.path.replace(/^\/+/, ''), e);
  if (!entries.has('word/document.xml')) {
    const main = [...entries.keys()].find((p) => /(^|\/)document\.xml$/.test(p));
    if (!main) throw new DocxError('This zip is not a Word document: it has no word/document.xml.');
  }
  const cache = new Map<string, Promise<XmlElement | null>>();
  const pkg: DocxPackage = {
    archive,
    entries,
    async read(path) {
      const e = entries.get(path.replace(/^\/+/, ''));
      if (!e) return null;
      return readEntry(archive, e, 256 * 1024 * 1024);
    },
    readXml(path) {
      const key = path.replace(/^\/+/, '');
      if (!cache.has(key)) {
        cache.set(
          key,
          (async () => {
            const bytes = await pkg.read(key);
            if (!bytes) return null;
            const text = new TextDecoder('utf-8').decode(bytes);
            return parseXml(text, { maxElements: 5_000_000, maxDepth: 512 });
          })(),
        );
      }
      return cache.get(key)!;
    },
    async rels(partPath) {
      const dir = partPath.includes('/') ? partPath.slice(0, partPath.lastIndexOf('/')) : '';
      const file = partPath.slice(partPath.lastIndexOf('/') + 1);
      const relPath = `${dir ? `${dir}/` : ''}_rels/${file}.rels`;
      const xml = await pkg.readXml(relPath);
      const out = new Map<string, Rel>();
      if (!xml) return out;
      for (const r of childElements(xml)) {
        if (localName(r.name) !== 'relationship') continue;
        const id = r.attrs.Id ?? r.attrs.id;
        const external = (r.attrs.TargetMode ?? '').toLowerCase() === 'external';
        let target = r.attrs.Target ?? '';
        if (!external) target = resolvePath(dir, target);
        if (id) out.set(id, { id, type: r.attrs.Type ?? '', target, external });
      }
      return out;
    },
  };
  return pkg;
}

/** "word" + "../media/a.png" -> "media/a.png"; "/word/x" stays absolute. */
export function resolvePath(dir: string, target: string): string {
  if (target.startsWith('/')) return target.slice(1);
  const parts = dir ? dir.split('/') : [];
  for (const seg of target.split('/')) {
    if (seg === '..') parts.pop();
    else if (seg && seg !== '.') parts.push(seg);
  }
  return parts.join('/');
}

/* ---------------------------------------------------------------- XML */

export const ln = (el: XmlNode | null | undefined): string => (el && el.type === 'element' ? localName(el.name) : '');
export const kids = (el: XmlElement | null | undefined): XmlElement[] => (el ? childElements(el) : []);
export const child = (el: XmlElement | null | undefined, name: string): XmlElement | null => kids(el).find((c) => ln(c) === name) ?? null;
export const childrenNamed = (el: XmlElement | null | undefined, name: string): XmlElement[] => kids(el).filter((c) => ln(c) === name);

/** w:val (or any attribute) ignoring the namespace prefix. */
export function at(el: XmlElement | null | undefined, name = 'val'): string | undefined {
  if (!el) return undefined;
  for (const k of Object.keys(el.attrs)) {
    const i = k.indexOf(':');
    if ((i >= 0 ? k.slice(i + 1) : k) === name) return el.attrs[k];
  }
  return undefined;
}

/** On/off properties: present means on, unless val is 0/false/off/none. */
export function onOff(el: XmlElement | null | undefined): boolean | undefined {
  if (!el) return undefined;
  const v = at(el);
  if (v === undefined) return true;
  return !/^(0|false|off|none)$/i.test(v);
}

export const twips = (v: string | undefined): number | undefined => (v === undefined || v === '' || isNaN(Number(v)) ? undefined : Number(v) / 20);
export const emu = (v: string | undefined): number => (Number(v) || 0) / 12700;

/** Depth-first descendants by local name. */
export function descendants(el: XmlElement, name: string, out: XmlElement[] = []): XmlElement[] {
  for (const c of el.children) {
    if (c.type !== 'element') continue;
    if (ln(c) === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}

export function firstDesc(el: XmlElement | null | undefined, name: string): XmlElement | null {
  if (!el) return null;
  for (const c of el.children) {
    if (c.type !== 'element') continue;
    if (ln(c) === name) return c;
    const d = firstDesc(c, name);
    if (d) return d;
  }
  return null;
}
