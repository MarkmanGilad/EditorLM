"""Controlled XLSX source fixture; no calculation, link loading or rendering."""
from io import BytesIO
from pathlib import Path
import zipfile
from lxml import etree as XML
from openpyxl import Workbook
from openpyxl.chart import BarChart, Reference
from openpyxl.comments import Comment
from openpyxl.drawing.image import Image
from PIL import Image as Raster, ImageDraw

MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
REL = 'http://schemas.openxmlformats.org/package/2006/relationships'


def build_fixture(directory):
    directory = Path(directory); directory.mkdir(parents=True, exist_ok=True)
    book = Workbook(); sheet = book.active; sheet.title = 'Evidence'
    sheet.append(['Category', 'Value'])
    sheet.append(['Alpha', 12]); sheet.append(['Beta', 7])
    sheet['D2'] = 0.25; sheet['D2'].number_format = '0%'
    sheet['E2'] = '=D2*2'
    sheet['D2'].comment = Comment('A stored fraction; display units matter.', 'Fixture')
    sheet['F2'] = 'PASSIVE LINK'
    sheet['F2'].hyperlink = 'https://invalid.example/never-fetch'
    hidden = book.create_sheet('Hidden evidence'); hidden.sheet_state = 'hidden'
    hidden['A1'] = 'HIDDEN EVIDENCE'; hidden['B1'] = 99
    raster = Raster.new('RGB', (200, 60), '#abd8ff')
    ImageDraw.Draw(raster).text((10, 20), 'SHARED EVIDENCE', fill='black')
    png = BytesIO(); raster.save(png, format='PNG'); media = png.getvalue()
    for owner, cell in ((sheet, 'A6'), (sheet, 'D6'), (hidden, 'C3')):
        owner.add_image(Image(BytesIO(media)), cell)
    chart = BarChart(); chart.title = 'Observed values'
    chart.add_data(Reference(sheet, min_col=2, min_row=1, max_row=3), titles_from_data=True)
    chart.set_categories(Reference(sheet, min_col=1, min_row=2, max_row=3))
    sheet.add_chart(chart, 'H2')
    target = directory / 'fixture.xlsx'; book.save(target); book.close()
    with zipfile.ZipFile(target) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    # The producer deliberately sets a cached result; the test never evaluates it.
    root = XML.fromstring(files['xl/worksheets/sheet1.xml'])
    formula = root.find('.//{' + MAIN + '}c[@r="E2"]')
    formula.find('{' + MAIN + '}v').text = '0.5'
    files['xl/worksheets/sheet1.xml'] = XML.tostring(root)
    # Share one physical media part across three separate drawing occurrences.
    media_parts = sorted(name for name in files if name.startswith('xl/media/'))
    shared = media_parts[0]
    for name in list(files):
        if not name.startswith('xl/drawings/_rels/') or not name.endswith('.rels'): continue
        root = XML.fromstring(files[name])
        for rel in root:
            if rel.get('Type', '').endswith('/image'): rel.set('Target', '/' + shared)
        files[name] = XML.tostring(root)
    for name in media_parts[1:]: del files[name]
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, data in files.items(): archive.writestr(name, data)
    return target


def build_uncertain_group_fixture(directory):
    target = build_fixture(directory)
    with zipfile.ZipFile(target) as archive:
        files = {name: archive.read(name) for name in archive.namelist()}
    drawing = 'http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing'
    root = XML.fromstring(files['xl/drawings/drawing1.xml'])
    frame = root.find('.//{' + drawing + '}graphicFrame')
    anchor = frame.getparent(); offset = anchor.index(frame); anchor.remove(frame)
    group = XML.Element('{' + drawing + '}grpSp'); group.append(frame)
    XML.SubElement(group, '{' + drawing + '}sp')
    anchor.insert(offset, group)
    image = root.find('.//{' + drawing + '}pic').getparent()
    image.tag = '{' + drawing + '}absoluteAnchor'
    image.remove(image.find('{' + drawing + '}from'))
    image.insert(0, XML.Element('{' + drawing + '}pos', x='0', y='0'))
    files['xl/drawings/drawing1.xml'] = XML.tostring(root)
    with zipfile.ZipFile(target, 'w', zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items(): archive.writestr(name, content)
    return target
