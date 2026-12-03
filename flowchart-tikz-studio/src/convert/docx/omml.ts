import type { XmlElement } from '../../import/xml/parser';
import { at, child, childrenNamed, kids, ln, onOff } from './ooxml';
import { MATH_FUNCTIONS, escapeText, joinMath, mathChar, safeMath } from '../tex';

/**
 * Office Math (OMML, the equations Word writes) to LaTeX.
 *
 * OMML is a structure, not a picture: a fraction is <m:f> with a numerator
 * and a denominator, a sum is <m:nary> with its limits, a matrix <m:m> with
 * rows. Each construct maps onto its amsmath counterpart, so the LaTeX is the
 * same formula, not an approximation of how it looked.
 */

const NARY: Record<string, string> = {
  '∑': '\\sum', '∏': '\\prod', '∐': '\\coprod', '∫': '\\int', '∬': '\\iint', '∭': '\\iiint', '∮': '\\oint', '∯': '\\oiint',
  '⋃': '\\bigcup', '⋂': '\\bigcap', '⋁': '\\bigvee', '⋀': '\\bigwedge', '⨁': '\\bigoplus', '⨂': '\\bigotimes', '⨀': '\\bigodot', '⨄': '\\biguplus', '⨆': '\\bigsqcup',
};

const ACCENT: Record<string, string> = {
  '̂': '\\hat', '̃': '\\tilde', '̄': '\\bar', '̅': '\\bar', '⃗': '\\vec', '⃖': '\\overleftarrow', '̇': '\\dot', '̈': '\\ddot',
  '⃛': '\\dddot', '́': '\\acute', '̀': '\\grave', '̆': '\\breve', '̌': '\\check', '⃡': '\\overleftrightarrow',
  '^': '\\hat', '~': '\\tilde', '¯': '\\bar', '→': '\\vec',
};
const WIDE: Record<string, string> = { '\\hat': '\\widehat', '\\tilde': '\\widetilde', '\\bar': '\\overline', '\\vec': '\\overrightarrow' };

const DELIM: Record<string, string> = {
  '(': '(', ')': ')', '[': '[', ']': ']', '{': '\\{', '}': '\\}', '|': '|', '‖': '\\|', '⟨': '\\langle', '⟩': '\\rangle', '〈': '\\langle', '〉': '\\rangle',
  '⌊': '\\lfloor', '⌋': '\\rfloor', '⌈': '\\lceil', '⌉': '\\rceil', '': '.', '/': '/',
};

export interface OmmlCounters {
  unknown: number;
}

export function ommlToLatex(el: XmlElement, counters: OmmlCounters = { unknown: 0 }): string {
  try {
    return safeMath(tidy(conv(el, counters)));
  } catch {
    counters.unknown++;
    return '';
  }
}

function seq(el: XmlElement | null, c: OmmlCounters): string {
  if (!el) return '';
  return joinMath(kids(el).map((k) => conv(k, c)));
}

/** Content of a part (m:e, m:num, m:sub...), braced. */
const arg = (el: XmlElement | null, c: OmmlCounters) => seq(el, c);

function conv(el: XmlElement, c: OmmlCounters): string {
  const name = ln(el);
  switch (name) {
    case 'omathpara': {
      const maths = childrenNamed(el, 'omath');
      if (maths.length <= 1) return maths[0] ? conv(maths[0], c) : '';
      return maths.map((m) => conv(m, c)).join(' \\\\ ');
    }
    case 'omath':
    case 'e':
    case 'num':
    case 'den':
    case 'sub':
    case 'sup':
    case 'deg':
    case 'lim':
    case 'fname':
      return seq(el, c);
    case 'r':
      return run(el, c);
    case 'f': {
      const type = at(child(child(el, 'fpr'), 'type'));
      const num = arg(child(el, 'num'), c);
      const den = arg(child(el, 'den'), c);
      if (type === 'noBar') return `\\genfrac{}{}{0pt}{}{${num}}{${den}}`;
      if (type === 'lin') return `${num}/${den}`;
      if (type === 'skw') return `{}^{${num}}\\!/\\!{}_{${den}}`;
      return `\\frac{${num}}{${den}}`;
    }
    case 'ssup':
      return script(arg(child(el, 'e'), c), '', arg(child(el, 'sup'), c));
    case 'ssub':
      return script(arg(child(el, 'e'), c), arg(child(el, 'sub'), c), '');
    case 'ssubsup':
      return script(arg(child(el, 'e'), c), arg(child(el, 'sub'), c), arg(child(el, 'sup'), c));
    case 'spre':
      return `{}_{${arg(child(el, 'sub'), c)}}^{${arg(child(el, 'sup'), c)}}${arg(child(el, 'e'), c)}`;
    case 'rad': {
      const pr = child(el, 'radpr');
      const hide = onOff(child(pr, 'deghide'));
      const deg = arg(child(el, 'deg'), c);
      const body = arg(child(el, 'e'), c);
      return !hide && deg ? `\\sqrt[${deg}]{${body}}` : `\\sqrt{${body}}`;
    }
    case 'nary': {
      const pr = child(el, 'narypr');
      const ch = at(child(pr, 'chr')) ?? '∫';
      const op = NARY[ch] ?? mathChar(ch);
      const loc = at(child(pr, 'limloc'));
      const subHide = onOff(child(pr, 'subhide'));
      const supHide = onOff(child(pr, 'suphide'));
      const sub = subHide ? '' : arg(child(el, 'sub'), c);
      const sup = supHide ? '' : arg(child(el, 'sup'), c);
      const isInt = /int$/.test(op);
      // Integrals take limits beside them unless told otherwise; sums above and below.
      const limits = loc === 'undOvr' && isInt ? '\\limits' : loc === 'subSup' && !isInt ? '\\nolimits' : '';
      let s = op + limits;
      if (sub) s += `_{${sub}}`;
      if (sup) s += `^{${sup}}`;
      const body = arg(child(el, 'e'), c);
      return joinMath([s, ' ', body]);
    }
    case 'd': {
      const pr = child(el, 'dpr');
      const beg = at(child(pr, 'begchr'));
      const end = at(child(pr, 'endchr'));
      const sep = at(child(pr, 'sepchr')) ?? '|';
      const L = DELIM[beg ?? '('] ?? mathChar(beg ?? '(');
      const R = DELIM[end ?? ')'] ?? mathChar(end ?? ')');
      const parts = childrenNamed(el, 'e').map((e) => arg(e, c));
      const inner = parts.join(` \\middle${DELIM[sep] ?? sep} `);
      // A matrix inside brackets reads best as the matching amsmath environment.
      const only = childrenNamed(el, 'e');
      if (only.length === 1 && kids(only[0]).length === 1 && ln(kids(only[0])[0]) === 'm') {
        const b0 = beg ?? '(';
        const e0 = end ?? ')';
        const env = b0 === '(' && e0 === ')' ? 'pmatrix' : b0 === '[' && e0 === ']' ? 'bmatrix' : b0 === '{' && e0 === '}' ? 'Bmatrix' : b0 === '|' && e0 === '|' ? 'vmatrix' : b0 === '‖' && e0 === '‖' ? 'Vmatrix' : '';
        if (env) return matrixBody(kids(only[0])[0], c, env);
      }
      return `\\left${L} ${inner} \\right${R}`;
    }
    case 'm':
      return matrixBody(el, c, 'matrix');
    case 'func': {
      const fn = child(el, 'fname');
      const fname = fn ? plainText(fn) : '';
      const body = arg(child(el, 'e'), c);
      // "lim" with something under it: \lim_{x\to 0}.
      if (fn && kids(fn).length === 1 && ln(kids(fn)[0]) === 'limlow') {
        const ll = kids(fn)[0];
        const base = plainText(child(ll, 'e')!).trim();
        const under = arg(child(ll, 'lim'), c);
        const op = MATH_FUNCTIONS.has(base) ? `\\${base}` : `\\operatorname*{${escapeText(base)}}`;
        return joinMath([`${op}_{${under}}`, ' ', body]);
      }
      const nm = fname.trim();
      const op = MATH_FUNCTIONS.has(nm) ? `\\${nm}` : nm ? `\\operatorname{${escapeText(nm)}}` : seq(fn, c);
      return joinMath([op, ' ', body]);
    }
    case 'acc': {
      const ch = at(child(child(el, 'accpr'), 'chr')) ?? '̂';
      const body = arg(child(el, 'e'), c);
      let cmd = ACCENT[ch] ?? '\\hat';
      if (plainLen(child(el, 'e')) > 1 && WIDE[cmd]) cmd = WIDE[cmd];
      return `${cmd}{${body}}`;
    }
    case 'bar': {
      const pos = at(child(child(el, 'barpr'), 'pos'));
      const body = arg(child(el, 'e'), c);
      return pos === 'bot' ? `\\underline{${body}}` : `\\overline{${body}}`;
    }
    case 'groupchr': {
      const pr = child(el, 'groupchrpr');
      const ch = at(child(pr, 'chr')) ?? '⏟';
      const pos = at(child(pr, 'pos'));
      const body = arg(child(el, 'e'), c);
      if (ch === '⏞' || pos === 'top') return `\\overbrace{${body}}`;
      if (ch === '⏟' || ch === '⏟') return `\\underbrace{${body}}`;
      return `\\underset{${mathChar(ch)}}{${body}}`;
    }
    case 'limlow': {
      const base = arg(child(el, 'e'), c);
      const lim = arg(child(el, 'lim'), c);
      if (/^\\underbrace\{/.test(base)) return `${base}_{${lim}}`;
      if (/^\\(lim|max|min|sup|inf|liminf|limsup)$/.test(base.trim())) return `${base.trim()}_{${lim}}`;
      return `\\underset{${lim}}{${base}}`;
    }
    case 'limupp': {
      const base = arg(child(el, 'e'), c);
      const lim = arg(child(el, 'lim'), c);
      if (/^\\overbrace\{/.test(base)) return `${base}^{${lim}}`;
      return `\\overset{${lim}}{${base}}`;
    }
    case 'box':
      return arg(child(el, 'e'), c);
    case 'borderbox':
      return `\\boxed{${arg(child(el, 'e'), c)}}`;
    case 'phant':
      return `\\phantom{${arg(child(el, 'e'), c)}}`;
    case 'eqarr': {
      const rows = childrenNamed(el, 'e').map((e) => arg(e, c));
      const aligned = rows.map((r) => (r.includes('&') ? r : r.replace(/(=|\\leq|\\geq|<|>|\\approx|\\equiv)/, '&$1')));
      return `\\begin{aligned}${aligned.join(' \\\\ ')}\\end{aligned}`;
    }
    case 'ctrlpr':
    case 'rpr':
    case 'fpr':
    case 'radpr':
    case 'narypr':
    case 'dpr':
    case 'funcpr':
    case 'accpr':
    case 'barpr':
    case 'groupchrpr':
    case 'mpr':
    case 'ssuppr':
    case 'ssubpr':
    case 'ssubsuppr':
    case 'limlowpr':
    case 'limupppr':
    case 'boxpr':
    case 'eqarrpr':
    case 'omathparapr':
    case 'bookmarkstart':
    case 'bookmarkend':
    case 'proofErr':
    case 'prooferr':
      return '';
    default:
      // w:r inside maths (rare) and unknown constructs: keep their text.
      if (kids(el).length) return seq(el, c);
      c.unknown++;
      return '';
  }
}

function matrixBody(m: XmlElement, c: OmmlCounters, env: string): string {
  const rows = childrenNamed(m, 'mr').map((r) => childrenNamed(r, 'e').map((e) => arg(e, c)).join(' & '));
  return `\\begin{${env}}${rows.join(' \\\\ ')}\\end{${env}}`;
}

function script(base: string, sub: string, sup: string): string {
  // A base that is itself a script or several symbols needs braces.
  const b = /^[A-Za-z0-9]$|^\\[A-Za-z]+$|^\\[A-Za-z]+\{[^{}]*\}$|^\\left.*\\right.$|^\{.*\}$/.test(base) ? base : `{${base}}`;
  let s = b;
  if (sub) s += `_{${sub}}`;
  if (sup) s += `^{${sup}}`;
  return s;
}

function plainText(el: XmlElement): string {
  let s = '';
  for (const k of kids(el)) {
    if (ln(k) === 't') s += k.children.map((n) => (n.type === 'text' ? n.value : '')).join('');
    else s += plainText(k);
  }
  return s;
}

function plainLen(el: XmlElement | null): number {
  return el ? Array.from(plainText(el).replace(/\s/g, '')).length : 0;
}

/** A run of maths text: letters, digits, operators, with its style (plain, bold, script...). */
function run(el: XmlElement, c: OmmlCounters): string {
  const rpr = child(el, 'rpr');
  const sty = at(child(rpr, 'sty'));
  const scr = at(child(rpr, 'scr'));
  const nor = onOff(child(rpr, 'nor'));
  let text = '';
  for (const k of kids(el)) {
    const n = ln(k);
    if (n === 't') text += k.children.map((x) => (x.type === 'text' ? x.value : '')).join('');
    else if (n === 'tab') text += ' ';
    else if (n === 'br') text += '\n';
  }
  if (!text) return '';
  if (nor) return `\\text{${escapeText(text)}}`;
  const trimmed = text.trim();
  // Words in plain style: operator names or upright text.
  if (sty === 'p' && /^[A-Za-z]{2,}$/.test(trimmed)) {
    return MATH_FUNCTIONS.has(trimmed) ? `\\${trimmed}` : `\\mathrm{${trimmed}}`;
  }
  if (/^[A-Za-z]{2,}$/.test(trimmed) && MATH_FUNCTIONS.has(trimmed) && sty !== 'i') return `\\${trimmed}`;
  const parts: string[] = [];
  for (const ch of Array.from(text)) {
    if (ch === '\n') {
      parts.push(' \\\\ ');
      continue;
    }
    let t = mathChar(ch);
    if (t.startsWith('\\text{')) c.unknown += 0;
    if (/^[A-Za-z]$/.test(ch)) {
      if (scr === 'double-struck') t = `\\mathbb{${ch}}`;
      else if (scr === 'script') t = `\\mathcal{${ch}}`;
      else if (scr === 'fraktur') t = `\\mathfrak{${ch}}`;
      else if (scr === 'sans-serif') t = `\\mathsf{${ch}}`;
      else if (scr === 'monospace') t = `\\mathtt{${ch}}`;
      else if (sty === 'p') t = `\\mathrm{${ch}}`;
      else if (sty === 'b') t = `\\mathbf{${ch}}`;
      else if (sty === 'bi') t = `\\boldsymbol{${ch}}`;
    } else if (/^[0-9]$/.test(ch) && sty === 'b') t = `\\mathbf{${ch}}`;
    parts.push(t);
  }
  return joinMath(parts);
}

function tidy(s: string): string {
  return s
    .replace(/\\mathrm\{([A-Za-z])\}\\mathrm\{([A-Za-z])\}/g, '\\mathrm{$1$2}')
    .replace(/_\{([A-Za-z0-9])\}/g, '_$1')
    .replace(/\^\{([A-Za-z0-9*'])\}/g, '^$1')
    .replace(/([_^])([A-Za-z0-9*])(?=[A-Za-z0-9])/g, '$1$2 ')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([}\]])/g, '$1')
    .trim();
}
