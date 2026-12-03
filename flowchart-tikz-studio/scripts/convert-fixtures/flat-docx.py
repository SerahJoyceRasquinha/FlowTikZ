"""Builds flat.docx: a small Word document laid out the way PDF-to-Word converters write
them (no styles, a line break at the end of every line, an empty paragraph opening every
page, equations as floating pictures with their number typed beside them, tables with no
cell margins and rows of fixed height). Run: python3 flat-docx.py out.docx"""
import sys, zipfile, struct, zlib

W = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"'
FONT = '<w:rFonts w:ascii="LM Roman 10" w:hAnsi="LM Roman 10"/>'

def run(t, sz=20, b=False, font=FONT):
    return f'<w:r><w:rPr>{font}{"<w:b/>" if b else ""}<w:sz w:val="{sz}"/></w:rPr><w:t xml:space="preserve">{t}</w:t></w:r>'

BR = '<w:r><w:br/></w:r>'

def para(content, before=0, line=250, ind='<w:ind w:left="0" w:right="-240" w:firstLine="397"/>', pbb=False, jc=''):
    return f'<w:p><w:pPr>{"<w:pageBreakBefore/>" if pbb else ""}<w:spacing w:before="{before}" w:after="0" w:line="{line}" w:lineRule="exact"/>{ind}{jc}</w:pPr>{content}</w:p>'

def lines(*ls, **kw):
    return para(BR.join(run(l) for l in ls), **kw)

def png(w, h):
    raw = b''.join(b'\x00' + b'\x00\x00\x00' * w for _ in range(h))
    def chunk(t, d):
        return struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(raw)) + chunk(b'IEND', b'')

def anchored(rid, x_emu, cx, cy):
    return (f'<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="0" distR="0" simplePos="0" relativeHeight="1" behindDoc="0" locked="1" layoutInCell="1" allowOverlap="1">'
            f'<wp:simplePos x="0" y="0"/><wp:positionH relativeFrom="page"><wp:posOffset>{x_emu}</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>3000000</wp:posOffset></wp:positionV>'
            f'<wp:extent cx="{cx}" cy="{cy}"/><wp:wrapNone/><wp:docPr id="1" name="eq01"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="1" name="eq01"/><pic:cNvPicPr/></pic:nvPicPr>'
            f'<pic:blipFill><a:blip r:embed="{rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="{cx}" cy="{cy}"/></a:xfrm><a:prstGeom prst="rect"/></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r>')

body = []
# Page 1: a tall empty line holds space above the text.
body.append(para('', line=785, pbb=True, ind=''))
body.append(para(run('1. Introduction', 26, True, '<w:rFonts w:ascii="LM Sans 10" w:hAnsi="LM Sans 10"/>'), before=200, line=324, ind='<w:ind w:left="0" w:right="-240" w:firstLine="0"/>'))
body.append(lines('Video systems record a lot of footage and the level of detail in it matters to the',
                  'operators who watch it. The appear-', 'ance of a person changes with the light, and the identity-',
                  'level counts are taken after the whole track is known. The level of noise is low.',
                  'The detector runs at a low rate and every result is checked against the level that',
                  'the operator set for the zone, so the same level applies to all of the cameras in', 'the system.', before=100))
body.append(lines('A second paragraph keeps going for several lines so that the document reads like',
                  'body text: the cameras are registered once, the recorder writes short segments, and',
                  'an index of the segments is kept in the database so that the operator can find the',
                  'moment an incident began, which is the main use of the archive in practice for the', before=40))
# Page 2: the paragraph above goes on.
body.append(para('', line=152, pbb=True, ind=''))
body.append(lines('team that runs the site and for the people who review the clips afterwards when a',
                  'complaint arrives and a decision has to be made about what happened that night.', before=0, ind='<w:ind w:left="0" w:right="-240" w:firstLine="0"/>'))
body.append(lines('The capacity of a node follows from the service time of the detector, and the number',
                  'of cameras it can serve at a given rate is given by the formula below, which is',
                  'checked against measurements later in the paper with the same cameras and load:', before=120))
body.append(para(anchored('rIdImg1', 1496721, 2924411, 359604) + run('(1)'), before=123, line=355, ind='<w:ind w:left="7088" w:right="-240"/>'))
body.append(lines('Measured service times are short and the queue stays short until the load passes the',
                  'point the formula predicts, after which the latency grows without bound for an',
                  'unbounded queue and stays fixed for a bounded one, as the results section shows.', before=110, ind='<w:ind w:left="0" w:right="-240" w:firstLine="0"/>'))
# Table caption over two paragraphs, then a table with no cell margins and a fixed-height row.
body.append(para(run('Table 1', 18, True), before=200, line=224, ind='<w:ind w:left="3365" w:right="-240" w:firstLine="0"/>'))
body.append(para(run('Restricted-Area Incidents at 5 fps (Brackets: 95%', 18), line=224, ind='<w:ind w:left="1499" w:right="-240" w:firstLine="0"/>'))
body.append(para(run('Wilson Intervals)', 18), line=224, ind='<w:ind w:left="2800" w:right="-240" w:firstLine="0"/>'))
def cell(t, w):
    return f'<w:tc><w:tcPr><w:tcW w:w="{w}" w:type="dxa"/><w:tcBorders><w:top w:val="single" w:sz="4"/><w:bottom w:val="single" w:sz="4"/></w:tcBorders></w:tcPr>{para(run(t, 18), line=185, ind="<w:ind w:left=\"40\" w:right=\"0\" w:firstLine=\"0\"/>")}</w:tc>'
rows = ''.join(f'<w:tr><w:trPr><w:trHeight w:val="{h}" w:hRule="exact"/></w:trPr>{cell(a, 2000)}{cell(b, 3500)}</w:tr>' for a, b, h in [('Data', 'Task', 300), ('MOT17 (3 seq.)', 'Zone entries (per pedestrian)', 900)])
body.append(f'<w:tbl><w:tblPr><w:tblW w:w="5500" w:type="dxa"/><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="0" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="3500"/></w:tblGrid>{rows}</w:tbl>')
body.append(lines('After the table the text goes on with a few more lines that are set like the rest of',
                  'the body text, so that the converter sees enough of it to know the body size.', before=150))
# Small print at an exact, tight line height.
body.append(para(run('MCA Student, R.V. College of Engineering, Bengaluru, India', 14), line=160, ind='<w:ind w:left="200" w:right="0" w:firstLine="0"/>'))
body.append(para(run('E-mail: student@example.edu', 14), line=160, ind='<w:ind w:left="200" w:right="0" w:firstLine="0"/>'))

doc = f'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document {W}><w:body>{"".join(body)}<w:sectPr><w:pgSz w:w="9319" w:h="13555"/><w:pgMar w:top="1200" w:right="988" w:bottom="600" w:left="988" w:header="600" w:footer="300"/></w:sectPr></w:body></w:document>'
with zipfile.ZipFile(sys.argv[1], 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('[Content_Types].xml', '<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>')
    z.writestr('_rels/.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>')
    z.writestr('word/_rels/document.xml.rels', '<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdImg1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/eq01.png"/></Relationships>')
    z.writestr('word/document.xml', doc)
    z.writestr('word/media/eq01.png', png(230, 28))
