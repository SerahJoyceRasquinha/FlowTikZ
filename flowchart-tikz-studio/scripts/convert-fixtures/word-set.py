# Builds the varied Word documents in src/tests/fixtures/convert/word (python-docx). w5_textboxes.docx
# comes from LibreOffice: soffice --infilter=writer_pdf_import --convert-to docx resume.pdf
# w8_html.docx from LibreOffice converting an HTML page.
import docx, sys
from docx.shared import Pt, RGBColor, Inches, Cm
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.enum.section import WD_ORIENT
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

lorem = ("The committee reviewed the quarterly figures and agreed that the new process reduced waiting times "
         "for most requests, although the effect was smaller at the weekend when fewer staff were on duty. ")

# 1. Resume / CV laid out with a borderless table, Calibri, colours, tab stops, bullets.
d = docx.Document()
st = d.styles['Normal']; st.font.name = 'Calibri'; st.font.size = Pt(10.5)
for s in d.sections: s.left_margin = s.right_margin = Cm(1.8); s.top_margin = s.bottom_margin = Cm(1.5)
h = d.add_paragraph(); r = h.add_run('PRIYA NAIR'); r.bold = True; r.font.size = Pt(22); r.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)
h.alignment = WD_ALIGN_PARAGRAPH.CENTER
c = d.add_paragraph('priya.nair@example.com  |  +91 98450 00000  |  Bengaluru'); c.alignment = WD_ALIGN_PARAGRAPH.CENTER
for sec, items in [('EDUCATION', [('M.C.A., R.V. College of Engineering', '2025 - 2027'), ('B.Sc. Computer Science, Kristu Jayanti College', '2022 - 2025')]),
                   ('EXPERIENCE', [('Software Intern, Axlero Solutions', 'Jun 2026 - Aug 2026')])]:
    p = d.add_paragraph(); r = p.add_run(sec); r.bold = True; r.font.color.rgb = RGBColor(0x1F, 0x4E, 0x79)
    pPr = p._p.get_or_add_pPr(); bdr = OxmlElement('w:pBdr'); b = OxmlElement('w:bottom')
    for k, v in [('w:val', 'single'), ('w:sz', '6'), ('w:space', '1'), ('w:color', '1F4E79')]: b.set(qn(k), v)
    bdr.append(b); pPr.append(bdr)
    for name, date in items:
        p = d.add_paragraph(); p.paragraph_format.tab_stops.add_tab_stop(Cm(17.4) - Cm(0.2), alignment=2)
        r = p.add_run(name); r.bold = True; p.add_run('\t' + date).italic = True
        for b_ in ['Built a REST service in Java and PostgreSQL used by three internal teams.', 'Cut report generation time from 40 s to 6 s with caching.']:
            d.add_paragraph(b_, style='List Bullet')
t = d.add_table(rows=2, cols=3)
for i, row in enumerate([('Languages', 'Java, Python, SQL', 'Advanced'), ('Tools', 'Git, Docker, Linux', 'Intermediate')]):
    for j, v in enumerate(row): t.cell(i, j).text = v
d.save('w1_resume.docx')

# 2. Report: Heading styles, numbered and nested lists, a grid table with merged cells and shading, a footnote-like note, page break, header/footer, page numbers.
d = docx.Document()
sec = d.sections[0]; sec.header.paragraphs[0].text = 'Quarterly Operations Report'; sec.footer.paragraphs[0].text = 'Confidential'
d.add_heading('Quarterly Operations Report', 0)
d.add_heading('1 Summary', level=1)
for _ in range(3): d.add_paragraph(lorem * 3)
d.add_heading('1.1 Actions', level=2)
for x in ['Hire two staff for weekends', 'Review the triage form', 'Publish the dashboard monthly']: d.add_paragraph(x, style='List Number')
d.add_paragraph('Second-level detail one', style='List Bullet 2'); d.add_paragraph('Second-level detail two', style='List Bullet 2')
t = d.add_table(rows=4, cols=4); t.style = 'Table Grid'
hdr = ['Region', 'Q1', 'Q2', 'Change']
for j, v in enumerate(hdr):
    cell = t.cell(0, j); cell.text = v; cell.paragraphs[0].runs[0].bold = True
    shd = OxmlElement('w:shd'); shd.set(qn('w:fill'), 'D9E2F3'); shd.set(qn('w:val'), 'clear'); cell._tc.get_or_add_tcPr().append(shd)
for i, row in enumerate([('North', '120', '135', '+12%'), ('South', '98', '91', '-7%'), ('Total', '218', '226', '+4%')], 1):
    for j, v in enumerate(row): t.cell(i, j).text = v
t.cell(3, 0).merge(t.cell(3, 1)); t.cell(3, 0).text = 'Total (both regions)'
d.add_paragraph('Table 1: Requests handled per region.', style='Caption')
d.add_page_break()
d.add_heading('2 Details', level=1)
p = d.add_paragraph(); p.add_run('Bold, ').bold = True; p.add_run('italic, ').italic = True; r = p.add_run('red'); r.font.color.rgb = RGBColor(0xC0, 0, 0); p.add_run(' and H'); r = p.add_run('2'); r.font.subscript = True; p.add_run('O in one line.')
for _ in range(6): d.add_paragraph(lorem * 4)
d.save('w2_report.docx')

# 3. Two-column newsletter section with landscape page and a centred quote.
d = docx.Document()
d.add_heading('Campus Newsletter', 0)
s = d.sections[0]; cols = s._sectPr.find(qn('w:cols'))
if cols is None:
    cols = OxmlElement('w:cols'); s._sectPr.append(cols)
cols.set(qn('w:num'), '2'); cols.set(qn('w:space'), '720')
for i in range(8):
    d.add_heading(f'Story {i+1}', level=2); d.add_paragraph(lorem * 2)
q = d.add_paragraph('"Learning never exhausts the mind."'); q.alignment = WD_ALIGN_PARAGRAPH.CENTER; q.runs[0].italic = True
d.save('w3_twocol.docx')

# 4. Letter: right-aligned address and date, justified body, signature block, Times New Roman 12.
d = docx.Document(); st = d.styles['Normal']; st.font.name = 'Times New Roman'; st.font.size = Pt(12)
for line in ['R.V. College of Engineering', 'Mysuru Road', 'Bengaluru 560059', '29 November 2026']:
    p = d.add_paragraph(line); p.alignment = WD_ALIGN_PARAGRAPH.RIGHT; p.paragraph_format.space_after = Pt(0)
d.add_paragraph('Dear Admissions Committee,')
for _ in range(3):
    p = d.add_paragraph(lorem * 3); p.alignment = WD_ALIGN_PARAGRAPH.JUSTIFY; p.paragraph_format.first_line_indent = Cm(1)
d.add_paragraph('Yours sincerely,'); d.add_paragraph('\n\nSerah')
d.save('w4_letter.docx')
