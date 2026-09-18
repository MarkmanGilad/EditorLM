"""Controlled diagram OOXML and cached drawing; no user documents or downloads."""
from pathlib import Path
import zipfile
from lxml import etree as X
from docx import Document
from docx.shared import Inches
from docx.oxml import parse_xml
from docx_source_probe import build_fixture

A = 'http://schemas.openxmlformats.org/drawingml/2006/main'
DGM = 'http://schemas.openxmlformats.org/drawingml/2006/diagram'
DSP = 'http://schemas.microsoft.com/office/drawing/2008/diagram'
R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
REL = 'http://schemas.openxmlformats.org/package/2006/relationships'
CT = 'http://schemas.openxmlformats.org/package/2006/content-types'


def build_smartart_fixture(directory: Path, with_fallback=False):
    directory.mkdir(parents=True, exist_ok=True)
    source = build_fixture(directory)
    document = Document(source)
    document.add_page_break()
    document.add_paragraph('CONTROLLED DIAGRAM: FIRST NODE followed by SECOND NODE')
    inline = document.add_paragraph().add_run().add_picture(str(directory/'A-SHARED.png'), width=Inches(5))._inline
    inline.extent.cy = Inches(2)
    graphic = inline.graphic.graphicData
    for child in list(graphic): graphic.remove(child)
    graphic.set('uri', DGM)
    graphic.append(parse_xml(f'<dgm:relIds xmlns:dgm="{DGM}" xmlns:r="{R}" r:dm="fixture-data" r:lo="fixture-layout" r:qs="fixture-style" r:cs="fixture-colors"/>'))
    document.save(source)
    with zipfile.ZipFile(source) as package: files = {n: package.read(n) for n in package.namelist()}
    relationships = X.fromstring(files['word/_rels/document.xml.rels'])
    types = X.fromstring(files['[Content_Types].xml'])
    for kind, relation_type, content_type in (
        ('data', 'diagramData', 'data'), ('layout', 'diagramLayout', 'layout'),
        ('style', 'diagramQuickStyle', 'style'), ('colors', 'diagramColors', 'colors')):
        X.SubElement(relationships, '{'+REL+'}Relationship', Id='fixture-'+kind,
                     Type=R+'/'+relation_type, Target='diagrams/'+kind+'.xml')
        X.SubElement(types, '{'+CT+'}Override', PartName='/word/diagrams/'+kind+'.xml',
                     ContentType='application/vnd.openxmlformats-officedocument.drawingml.diagram'+content_type.capitalize()+'+xml')
    X.SubElement(types, '{'+CT+'}Override', PartName='/word/diagrams/drawing.xml',
                 ContentType='application/vnd.ms-office.drawingml.diagramDrawing+xml')
    files['word/_rels/document.xml.rels'] = X.tostring(relationships)
    files['[Content_Types].xml'] = X.tostring(types)
    points = ''.join(f'<dgm:pt modelId="{n}"><dgm:prSet/><dgm:spPr/><dgm:t><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>{text}</a:t></a:r></a:p></dgm:t></dgm:pt>'
                     for n, text in ((1, 'FIRST NODE'), (2, 'SECOND NODE')))
    files['word/diagrams/data.xml'] = f'''<dgm:dataModel xmlns:dgm="{DGM}" xmlns:a="{A}" xmlns:dsp="{DSP}">
      <dgm:ptLst><dgm:pt modelId="0" type="doc"><dgm:prSet/></dgm:pt>{points}</dgm:ptLst>
      <dgm:cxnLst><dgm:cxn modelId="3" type="parOf" srcId="0" destId="1" srcOrd="0" destOrd="0"/>
      <dgm:cxn modelId="4" type="parOf" srcId="0" destId="2" srcOrd="1" destOrd="0"/></dgm:cxnLst>
      <dgm:bg/><dgm:whole/><dgm:extLst><a:ext uri="http://schemas.microsoft.com/office/drawing/2008/diagram">
      <dsp:dataModelExt relId="drawing" minVer="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>
      </a:ext></dgm:extLst></dgm:dataModel>'''.encode()
    files['word/diagrams/_rels/data.xml.rels'] = f'<Relationships xmlns="{REL}"><Relationship Id="drawing" Type="http://schemas.microsoft.com/office/2007/relationships/diagramDrawing" Target="drawing.xml"/></Relationships>'.encode()
    files['word/diagrams/layout.xml'] = f'''<dgm:layoutDef xmlns:dgm="{DGM}" uniqueId="urn:editorlm:controlled-layout" minVer="12.0">
      <dgm:title val="Controlled linear diagram"/><dgm:desc val="Two nodes"/><dgm:catLst/>
      <dgm:layoutNode name="root"><dgm:alg type="lin"/><dgm:forEach name="nodes" axis="ch" ptType="node">
      <dgm:layoutNode name="node"><dgm:alg type="tx"/><dgm:shape type="rect"/></dgm:layoutNode>
      </dgm:forEach></dgm:layoutNode></dgm:layoutDef>'''.encode()
    files['word/diagrams/style.xml'] = f'<dgm:styleDef xmlns:dgm="{DGM}" uniqueId="urn:editorlm:controlled-style" minVer="12.0"><dgm:title val="Controlled"/><dgm:desc val="Controlled"/><dgm:catLst/></dgm:styleDef>'.encode()
    files['word/diagrams/colors.xml'] = f'<dgm:colorsDef xmlns:dgm="{DGM}" uniqueId="urn:editorlm:controlled-colors" minVer="12.0"><dgm:title val="Controlled"/><dgm:desc val="Controlled"/><dgm:catLst/></dgm:colorsDef>'.encode()
    shapes = ''
    for ident, x, text in ((1, 0, 'FIRST NODE'), (2, 2400000, 'SECOND NODE')):
        shapes += f'''<dsp:sp modelId="{ident}"><dsp:nvSpPr><dsp:cNvPr id="{ident}" name="Node {ident}"/><dsp:cNvSpPr/></dsp:nvSpPr>
          <dsp:spPr><a:xfrm><a:off x="{x}" y="300000"/><a:ext cx="2000000" cy="900000"/></a:xfrm>
          <a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="AFD9FF"/></a:solidFill></dsp:spPr>
          <dsp:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:rPr sz="1800"/><a:t>{text}</a:t></a:r></a:p></dsp:txBody></dsp:sp>'''
    files['word/diagrams/drawing.xml'] = f'''<dsp:drawing xmlns:dsp="{DSP}" xmlns:a="{A}"><dsp:spTree>
      <dsp:nvGrpSpPr><dsp:cNvPr id="0" name="Diagram"/><dsp:cNvGrpSpPr/></dsp:nvGrpSpPr>
      <dsp:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="4572000" cy="1828800"/>
      <a:chOff x="0" y="0"/><a:chExt cx="4572000" cy="1828800"/></a:xfrm></dsp:grpSpPr>
      {shapes}</dsp:spTree></dsp:drawing>'''.encode()
    if with_fallback:
        w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main'
        mc = 'http://schemas.openxmlformats.org/markup-compatibility/2006'
        root = X.fromstring(files['word/document.xml'])
        drawing = next(e for e in root.iter('{'+w+'}drawing') if any(n.tag == '{'+DGM+'}relIds' for n in e.iter()))
        owner = drawing.getparent(); index = owner.index(drawing); owner.remove(drawing)
        alternate = X.Element('{'+mc+'}AlternateContent', nsmap={'mc': mc, 'dgm': DGM})
        X.SubElement(alternate, '{'+mc+'}Choice', Requires='dgm').append(drawing)
        fallback = X.SubElement(alternate, '{'+mc+'}Fallback')
        fallback.append(X.fromstring(f'''<w:pict xmlns:w="{w}" xmlns:v="urn:schemas-microsoft-com:vml">
          <v:group id="diagram-fallback" style="width:320pt;height:80pt" coordorigin="0,0" coordsize="320,80">
            <v:rect id="first-node" style="position:absolute;left:0;top:10;width:120;height:60" fillcolor="#afd9ff">
              <v:textbox><w:txbxContent><w:p><w:r><w:t>FIRST NODE</w:t></w:r></w:p></w:txbxContent></v:textbox>
            </v:rect>
            <v:line id="next-arrow" style="position:absolute" from="120,40" to="190,40"><v:stroke endarrow="block"/></v:line>
            <v:rect id="second-node" style="position:absolute;left:190;top:10;width:120;height:60" fillcolor="#afd9ff">
              <v:textbox><w:txbxContent><w:p><w:r><w:t>SECOND NODE</w:t></w:r></w:p></w:txbxContent></v:textbox>
            </v:rect>
          </v:group></w:pict>'''.encode()))
        owner.insert(index, alternate)
        files['word/document.xml'] = X.tostring(root)
    with zipfile.ZipFile(source, 'w') as package:
        for name, data in files.items(): package.writestr(name, data)
    return source
