"""Builds the Word fixture for the converter tests (python-docx + raw OOXML).

Run from the repository root:
    python3 scripts/convert-fixtures/make_docx.py
It writes src/tests/fixtures/convert/report.docx and, through LibreOffice,
src/tests/fixtures/convert/report-word.pdf (a Word-style PDF for the PDF tests).
"""
import os
import subprocess
import copy
from docx import Document
from docx.shared import Pt, RGBColor, Cm, Emu
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_COLOR_INDEX
from docx.oxml.ns import qn, nsdecls
from docx.oxml import parse_xml
from docx.opc.constants import RELATIONSHIP_TYPE as RT
from docx.opc.part import Part
from docx.opc.packuri import PackURI

OUT = 'src/tests/fixtures/convert'
M = 'xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"'


def omml(inner, display):
    body = f'<m:oMath {M}>{inner}</m:oMath>'
    if display:
        return parse_xml(f'<m:oMathPara {M}>{body}</m:oMathPara>')
    return parse_xml(body)


def r(t, italic=True):
    sty = '' if italic else '<m:rPr><m:sty m:val="p"/></m:rPr>'
    return f'<m:r>{sty}<m:t xml:space="preserve">{t}</m:t></m:r>'


def frac(n, d):
    return f'<m:f><m:num>{n}</m:num><m:den>{d}</m:den></m:f>'


def sup(b, s):
    return f'<m:sSup><m:e>{b}</m:e><m:sup>{s}</m:sup></m:sSup>'


def sub(b, s):
    return f'<m:sSub><m:e>{b}</m:e><m:sub>{s}</m:sub></m:sSub>'


def subsup(b, lo, hi):
    return f'<m:sSubSup><m:e>{b}</m:e><m:sub>{lo}</m:sub><m:sup>{hi}</m:sup></m:sSubSup>'


def rad(e, deg=None):
    if deg is None:
        return f'<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/><m:e>{e}</m:e></m:rad>'
    return f'<m:rad><m:deg>{deg}</m:deg><m:e>{e}</m:e></m:rad>'


def nary(ch, lo, hi, e, under=True):
    loc = '<m:limLoc m:val="undOvr"/>' if under else '<m:limLoc m:val="subSup"/>'
    return f'<m:nary><m:naryPr><m:chr m:val="{ch}"/>{loc}</m:naryPr><m:sub>{lo}</m:sub><m:sup>{hi}</m:sup><m:e>{e}</m:e></m:nary>'


def delim(e, beg='(', end=')'):
    return f'<m:d><m:dPr><m:begChr m:val="{beg}"/><m:endChr m:val="{end}"/></m:dPr><m:e>{e}</m:e></m:d>'


def func(name, arg):
    return f'<m:func><m:fName>{r(name, False)}</m:fName><m:e>{arg}</m:e></m:func>'


def matrix(rows):
    mr = ''.join('<m:mr>' + ''.join(f'<m:e>{c}</m:e>' for c in row) + '</m:mr>' for row in rows)
    return f'<m:m>{mr}</m:m>'


def add_hyperlink(par, url, text):
    part = par.part
    rid = part.relate_to(url, RT.HYPERLINK, is_external=True)
    h = parse_xml(
        f'<w:hyperlink {nsdecls("w", "r")} r:id="{rid}"><w:r><w:rPr><w:rStyle w:val="Hyperlink"/><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr><w:t>{text}</w:t></w:r></w:hyperlink>'
    )
    par._p.append(h)


CHART_XML = '''<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<c:chart>
<c:title><c:tx><c:rich><a:bodyPr/><a:p><a:r><a:t>Energy per board</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title>
<c:autoTitleDeleted val="0"/>
<c:plotArea><c:layout/>
<c:barChart><c:barDir val="col"/><c:grouping val="clustered"/><c:varyColors val="0"/>
<c:ser><c:idx val="0"/><c:order val="0"/>
<c:tx><c:strRef><c:f>Sheet1!$B$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Energy (J)</c:v></c:pt></c:strCache></c:strRef></c:tx>
<c:spPr><a:solidFill><a:srgbClr val="4472C4"/></a:solidFill></c:spPr>
<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>Jetson Nano</c:v></c:pt><c:pt idx="1"><c:v>Raspberry Pi 4</c:v></c:pt><c:pt idx="2"><c:v>Coral Dev</c:v></c:pt></c:strCache></c:strRef></c:cat>
<c:val><c:numRef><c:f>Sheet1!$B$2:$B$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>12.4</c:v></c:pt><c:pt idx="1"><c:v>9.8</c:v></c:pt><c:pt idx="2"><c:v>6.1</c:v></c:pt></c:numCache></c:numRef></c:val>
</c:ser>
<c:ser><c:idx val="1"/><c:order val="1"/>
<c:tx><c:strRef><c:f>Sheet1!$C$1</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>Latency (ms)</c:v></c:pt></c:strCache></c:strRef></c:tx>
<c:spPr><a:solidFill><a:srgbClr val="ED7D31"/></a:solidFill></c:spPr>
<c:cat><c:strRef><c:f>Sheet1!$A$2:$A$4</c:f><c:strCache><c:ptCount val="3"/><c:pt idx="0"><c:v>Jetson Nano</c:v></c:pt><c:pt idx="1"><c:v>Raspberry Pi 4</c:v></c:pt><c:pt idx="2"><c:v>Coral Dev</c:v></c:pt></c:strCache></c:strRef></c:cat>
<c:val><c:numRef><c:f>Sheet1!$C$2:$C$4</c:f><c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="3"/><c:pt idx="0"><c:v>31</c:v></c:pt><c:pt idx="1"><c:v>47</c:v></c:pt><c:pt idx="2"><c:v>22</c:v></c:pt></c:numCache></c:numRef></c:val>
</c:ser>
<c:gapWidth val="150"/><c:axId val="111"/><c:axId val="222"/></c:barChart>
<c:catAx><c:axId val="111"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="b"/><c:crossAx val="222"/></c:catAx>
<c:valAx><c:axId val="222"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="l"/><c:majorGridlines/><c:crossAx val="111"/></c:valAx>
</c:plotArea>
<c:legend><c:legendPos val="b"/><c:overlay val="0"/></c:legend>
<c:plotVisOnly val="1"/>
</c:chart>
</c:chartSpace>'''


def add_chart(doc, par):
    part = Part(PackURI('/word/charts/chart1.xml'), 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml', CHART_XML.encode('utf-8'), doc.part.package)
    rid = doc.part.relate_to(part, 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/chart')
    cx, cy = Emu(Cm(14)), Emu(Cm(7.5))
    xml = f'''<w:r {nsdecls("w", "r")} xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="{cx}" cy="{cy}"/><wp:docPr id="77" name="Chart 1"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart"><c:chart r:id="{rid}"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>'''
    par._p.append(parse_xml(xml))


def main():
    doc = Document()
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Cm(21), Cm(29.7)
    sec.left_margin = sec.right_margin = Cm(2.54)
    sec.top_margin = sec.bottom_margin = Cm(2.54)

    doc.add_paragraph('Edge Scheduling Report', style='Title')
    p = doc.add_paragraph('Prepared by Serah Rasquinha')
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER

    doc.add_heading('Introduction', level=1)
    p = doc.add_paragraph('This report covers ')
    p.add_run('bold text').bold = True
    p.add_run(', ')
    p.add_run('italic text').italic = True
    p.add_run(', ')
    p.add_run('underlined text').underline = True
    p.add_run(', ')
    s = p.add_run('struck text')
    s.font.strike = True
    p.add_run(' and ')
    c = p.add_run('red text')
    c.font.color.rgb = RGBColor(0xC0, 0x00, 0x00)
    p.add_run('. Water is H')
    sb = p.add_run('2')
    sb.font.subscript = True
    p.add_run('O and the area is 4 m')
    sp = p.add_run('2')
    sp.font.superscript = True
    p.add_run('. A ')
    big = p.add_run('larger phrase')
    big.font.size = Pt(16)
    p.add_run(' and a ')
    hl = p.add_run('highlighted one')
    hl.font.highlight_color = WD_COLOR_INDEX.YELLOW
    p.add_run('. More at ')
    add_hyperlink(p, 'https://www.rvce.edu.in', 'the college site')
    p.add_run('.')

    p = doc.add_paragraph('The energy of a task is ')
    p._p.append(omml(r('E') + r('=') + r('P') + r('t'), False))
    p.add_run(' and it grows with ')
    p._p.append(omml(sup(r('f'), r('3', False)), False))
    p.add_run('.')

    doc.add_heading('Method', level=1)
    doc.add_heading('Scheduling steps', level=2)
    doc.add_paragraph('Collect requests for a short window', style='List Number')
    doc.add_paragraph('Sort them by deadline', style='List Number')
    doc.add_paragraph('Pick the lowest frequency', style='List Number')
    doc.add_paragraph('The policy has three goals:')
    doc.add_paragraph('Meet every deadline', style='List Bullet')
    doc.add_paragraph('Save energy', style='List Bullet')
    doc.add_paragraph('Especially on battery boards', style='List Bullet 2')
    doc.add_paragraph('Stay simple', style='List Bullet')

    doc.add_heading('Model', level=1)
    doc.add_paragraph('The total energy is')
    eq = doc.add_paragraph()
    eq._p.append(omml(sub(r('E'), r('total', False)) + r('=') + nary('∑', r('i') + r('=') + r('1', False), r('n'), frac(sub(r('C'), r('i')), sub(r('f'), r('i'))) + r('P') + delim(sub(r('f'), r('i')))), True))
    doc.add_paragraph('and the optimal frequency is')
    eq = doc.add_paragraph()
    eq._p.append(omml(sup(r('f'), r('*')) + r('=') + rad(frac(r('α'), r('2', False) + r('β'))) + r('+') + func('sin', r('θ')), True))
    doc.add_paragraph('The transition matrix is')
    eq = doc.add_paragraph()
    eq._p.append(omml(r('A') + r('=') + delim(matrix([[r('1', False), r('0', False)], [r('λ'), r('1', False)]]), '[', ']'), True))

    doc.add_heading('Results', level=1)
    t = doc.add_table(rows=4, cols=3)
    t.style = 'Table Grid'
    data = [('Board', 'Energy (J)', 'Latency (ms)'), ('Jetson Nano', '12.4', '31'), ('Raspberry Pi 4', '9.8', '47'), ('Coral Dev', '6.1', '22')]
    for i, row in enumerate(data):
        for j, val in enumerate(row):
            cell = t.cell(i, j)
            cell.text = val
            if i == 0:
                cell.paragraphs[0].runs[0].bold = True
                tcPr = cell._tc.get_or_add_tcPr()
                tcPr.append(parse_xml(f'<w:shd {nsdecls("w")} w:val="clear" w:color="auto" w:fill="D9E2F3"/>'))
            if j > 0:
                cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.RIGHT
    cap = doc.add_paragraph('Table 1: Measured energy and latency.', style='Caption')

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.add_run().add_picture(os.path.join(OUT, 'bars.png'), width=Cm(12))
    doc.add_paragraph('Figure 1: Energy per board.', style='Caption')

    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    add_chart(doc, p)
    doc.add_paragraph('Figure 2: Energy and latency per board.', style='Caption')

    doc.add_heading('Conclusion', level=1)
    doc.add_paragraph('Batching with frequency scaling saves about 38% of the energy.')

    path = os.path.join(OUT, 'report.docx')
    doc.save(path)
    subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', '/tmp/lo', path], check=True, capture_output=True)
    os.replace('/tmp/lo/report.pdf', os.path.join(OUT, 'report-word.pdf'))
    print('wrote', path)


if __name__ == '__main__':
    main()
