"""Workspace-only preparation and consumption. Networking belongs to the host.

Durable files bind every batch to source identity, bytes and physical page order.
No credentials, URLs, retries or provider calls belong in this module.
"""
import hashlib
import json
import os
from pathlib import Path
from project_layout import existing_project_path
from azure_ocr_layout import reconstruct, handwriting_quality, VERSION

API_VERSION = '2024-11-30'
MODEL = 'prebuilt-read'
SIGNATURE = hashlib.sha256(f'azure|{API_VERSION}|{MODEL}|layout-{VERSION}'.encode()).hexdigest()
MAX_BYTES = 32 * 1024 * 1024
BATCH_PAGES = 16
# Explicit source-language hints; automatic multilingual recognition is not
# restricted to these aliases. Keep aliases for the former signed catalog.
LANGUAGES = {'eng':'en','heb':'he','fra':'fr','ara':'ar','rus':'ru','spa':'es','deu':'de',
             'ita':'it','por':'pt','ukr':'uk','pol':'pl','nld':'nl','tur':'tr','ell':'el',
             'hin':'hi','jpn':'ja','kor':'ko','chi_sim':'zh-Hans','chi_tra':'zh-Hant'}


def language_selection(languages):
    codes=sorted(languages.split('+'))
    if codes==['auto']: return dict(selectedCodes=codes,locale=None,mode='automatic_multilingual')
    if not codes or any(code not in LANGUAGES for code in codes):
        raise ValueError('azure_ocr_language_unsupported')
    return dict(selectedCodes=codes,locale=LANGUAGES[codes[0]] if len(codes)==1 else None,
                mode='single_language' if len(codes)==1 else 'automatic_multilingual')


class AzureOcrPending(RuntimeError):
    code = 'azure_ocr_pending'


def write_json(path, data):
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix('.tmp')
    with temporary.open('w', encoding='utf-8') as stream:
        json.dump(data, stream, ensure_ascii=False)
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for chunk in iter(lambda: f.read(1024*1024), b''): h.update(chunk)
    return h.hexdigest()


def append_pdf_page(writer, reader, number, original, root):
    page=reader.pages[number-1]
    if not page.get('/Annots') and list(page.cropbox)==list(page.mediabox):
        output = writer.add_page(page)
        if output.rotation:
            # Normalize the PDF canvas itself. Rotated scans need no bitmap
            # round trip: their original image streams and resolution survive.
            output.transfer_rotation_to_content()
        return
    # The old OCR recognized the rendered page, including visible annotations.
    # Flatten that same canvas for Azure; otherwise annotations or the crop and
    # rotation coordinate basis can differ from the image used for review.
    from image_rendering import render_pdf_page
    from pypdf.generic import DecodedStreamObject, EncodedStreamObject, DictionaryObject, NameObject, NumberObject
    with render_pdf_page(original,number-1,300) as image:
        prepared = root/f'review-page-{number:04d}.png'
        image.save(prepared)
        width,height=image.size
        output=writer.add_blank_page(width=width*72/300,height=height*72/300)
        # PNG and PDF can share the same lossless deflate stream. Avoid
        # compressing the full 300-DPI RGB canvas a second time.
        pixels=EncodedStreamObject();pixels._data=png_rgb_data(prepared, width, height)
        pixels.update({NameObject('/Filter'):NameObject('/FlateDecode'),
            NameObject('/DecodeParms'):DictionaryObject({NameObject('/Predictor'):NumberObject(15),
                NameObject('/Colors'):NumberObject(3),NameObject('/BitsPerComponent'):NumberObject(8),
                NameObject('/Columns'):NumberObject(width)})})
        pixels.update({NameObject('/Type'):NameObject('/XObject'),NameObject('/Subtype'):NameObject('/Image'),
            NameObject('/Width'):NumberObject(width),NameObject('/Height'):NumberObject(height),
            NameObject('/ColorSpace'):NameObject('/DeviceRGB'),NameObject('/BitsPerComponent'):NumberObject(8)})
        output[NameObject('/Resources')]=DictionaryObject({NameObject('/XObject'):DictionaryObject({NameObject('/Scan'):writer._add_object(pixels)})})
        commands=DecodedStreamObject();commands.set_data(f'q {width*72/300} 0 0 {height*72/300} 0 0 cm /Scan Do Q'.encode())
        output[NameObject('/Contents')]=writer._add_object(commands)


def png_rgb_data(path, width, height):
    """Extract IDAT only from our non-interlaced, 8-bit RGB Pillow PNG."""
    import struct
    parts=[]
    with path.open('rb') as stream:
        if stream.read(8) != b'\x89PNG\r\n\x1a\n': raise ValueError('invalid_prepared_png')
        while True:
            header=stream.read(8)
            if len(header)!=8: raise ValueError('invalid_prepared_png')
            length,kind=struct.unpack('>I4s',header)
            data=stream.read(length)
            if len(data)!=length or len(stream.read(4))!=4: raise ValueError('invalid_prepared_png')
            if kind==b'IHDR' and data!=struct.pack('>IIBBBBB',width,height,8,2,0,0,0):
                raise ValueError('unsupported_prepared_png')
            if kind==b'IDAT': parts.append(data)
            if kind==b'IEND': break
    if not parts: raise ValueError('invalid_prepared_png')
    return b''.join(parts)


def job_root(project):
    request = os.environ.get('EDITORLM_OCR_REQUEST_ID', '')
    import re
    if not re.fullmatch(r'[a-f0-9-]{36}', request):
        raise AzureOcrPending('Azure OCR requires the registered processing queue.')
    relative = f'.editorlm/ocr-jobs/{request}'
    target = (project / relative).resolve()
    target.relative_to(project.resolve())
    target.mkdir(parents=True, exist_ok=True)
    return existing_project_path(project, relative)


def acknowledged_batches(project, folder, previous):
    """A user restart may supersede completed OCR, never an uncertain charge."""
    batches = previous.get('batches')
    if not isinstance(batches, list) or not batches:
        return False
    for index in range(len(batches)):
        try:
            name = f'batch-{index:04d}.job.json'
            journal = existing_project_path(project, (folder/name).relative_to(project).as_posix())
            if journal.stat().st_size > 1024 * 1024:
                return False
            job = json.loads(journal.read_text(encoding='utf-8'))
            if not isinstance(job, dict) or job.get('phase') != 'acknowledged' or not job.get('resultSha256'):
                return False
        except (FileNotFoundError, ValueError, UnicodeError):
            return False
    return True


def prepare(project, original, binding, pages, frames=None, languages='eng+heb', *, restart=None):
    """Return all validated page results, or leave an immutable request and yield."""
    root = job_root(project)
    contract = dict(binding=binding, pages=sorted(pages), signature=SIGNATURE, languageSelection=language_selection(languages))
    descriptor = root/'request.json'
    if not descriptor.exists():
        # An explicit retry creates a new queue request, but not a new provider
        # job for the same bytes and scope. Preserve ambiguous submissions too.
        # This is recovery of current jobs, never conversion of legacy records.
        for candidate in sorted(root.parent.glob('*/request.json'), key=lambda p:p.stat().st_mtime, reverse=True):
            candidate=existing_project_path(project,candidate.relative_to(project).as_posix())
            if candidate.stat().st_size>1024*1024: continue
            try: prior=json.loads(candidate.read_text(encoding='utf-8'))
            except (ValueError,UnicodeError): continue
            if any(prior.get(k)!=v for k,v in contract.items()): continue
            # One new OCR generation per confirmed publication. A retry of
            # that same generation still reuses provider IDs and receipts.
            if (restart and prior.get('documentRestart') != restart
                    and acknowledged_batches(project, candidate.parent, prior)):
                break
            for index,batch in enumerate(prior.get('batches',[])):
                stem=f'batch-{index:04d}'
                if batch.get('index')!=index or batch.get('payload')!=stem+'.payload' or batch.get('result')!=stem+'.result.json':
                    raise ValueError('azure_ocr_request_invalid')
                for name in (stem+'.payload',stem+'.result.json',stem+'.job.json'):
                    try: source=existing_project_path(project,(candidate.parent/name).relative_to(project).as_posix())
                    except FileNotFoundError: continue
                    if source.stat().st_size>128*1024*1024: raise ValueError('azure_ocr_result_invalid')
                    with source.open('rb') as incoming, (root/(name+'.tmp')).open('wb') as outgoing:
                        import shutil
                        shutil.copyfileobj(incoming,outgoing);outgoing.flush();os.fsync(outgoing.fileno())
                    os.replace(root/(name+'.tmp'),root/name)
            write_json(descriptor,prior)
            # Even a complete-looking copy may still have an outstanding ACK.
            # Return to the queue for receipt verification before publishing.
            raise AzureOcrPending('Azure OCR is verifying the retained result.')
    if descriptor.exists():
        request = json.loads(descriptor.read_text(encoding='utf-8'))
        if any(request.get(k) != v for k,v in contract.items()):
            raise ValueError('azure_ocr_request_mismatch')
    else:
        request = dict(contract, batches=[])
        if restart:
            request['documentRestart'] = restart
        reader = None
        if original.suffix.lower() == '.pdf':
            from pdf_reader import read_pdf
            reader, _ = read_pdf(original)
        selected = sorted(pages)
        for start in range(0, len(selected), BATCH_PAGES):
            group = selected[start:start+BATCH_PAGES]
            # Recursive byte splitting avoids provider limits without uploading
            # unrelated pages. A single oversized page stops before networking.
            pending = [group]
            while pending:
                group = pending.pop(0)
                index = len(request['batches'])
                payload = root/f'batch-{index:04d}.payload'
                tmp = payload.with_suffix('.tmp')
                if reader is not None:
                    from pypdf import PdfWriter
                    writer = PdfWriter()
                    for n in group: append_pdf_page(writer,reader,n,original,root)
                    with tmp.open('wb') as f: writer.write(f)
                    writer.close()
                    media = 'application/pdf'
                else:
                    if any(not (50<=frames[n-1].width<=10000 and 50<=frames[n-1].height<=10000) for n in group):
                        raise ValueError('azure_ocr_image_dimensions_unsupported')
                    images = [frames[n-1].convert('RGB') for n in group]
                    images[0].save(tmp, format='TIFF', save_all=True, append_images=images[1:], compression='tiff_deflate')
                    media = 'image/tiff'
                if tmp.stat().st_size > MAX_BYTES:
                    tmp.unlink()
                    if len(group) == 1: raise ValueError('azure_ocr_page_too_large')
                    half = len(group)//2
                    pending[:0] = [group[:half], group[half:]]
                    continue
                os.replace(tmp, payload)
                sha = digest(payload)
                request['batches'].append(dict(index=index, pages=group, payload=payload.name,
                    sha256=sha, contentType=media, bytes=payload.stat().st_size,
                    result=f'batch-{index:04d}.result.json'))
        if digest(original) != binding['sourceSha256']: raise ValueError('source_changed_during_ocr')
        write_json(descriptor, request)
    results = {}
    for index,batch in enumerate(request['batches']):
        stem=f'batch-{index:04d}'
        if batch.get('index')!=index or batch.get('result')!=stem+'.result.json':
            raise ValueError('azure_ocr_request_invalid')
        try: target = existing_project_path(project, (root/batch['result']).relative_to(project).as_posix())
        except FileNotFoundError: raise AzureOcrPending('Azure OCR is queued or waiting for the service.') from None
        if not target.is_file(): raise AzureOcrPending('Azure OCR is queued or waiting for the service.')
        if target.stat().st_size > 128*1024*1024: raise ValueError('azure_ocr_result_invalid')
        # The filesystem can change between the queue check and this process.
        # Decode exactly the bytes checked here, never a second read.
        try:
            journal=existing_project_path(project,(root/(stem+'.job.json')).relative_to(project).as_posix())
            if journal.stat().st_size>4096: raise ValueError('azure_ocr_request_invalid')
            receipt=json.loads(journal.read_bytes())
            raw=target.read_bytes()
        except FileNotFoundError:
            raise AzureOcrPending('Azure OCR is waiting for its retained receipt.') from None
        if receipt.get('phase')!='acknowledged' or hashlib.sha256(raw).hexdigest()!=receipt.get('resultSha256'):
            raise AzureOcrPending('Azure OCR is verifying the local result.')
        result = json.loads(raw.decode('utf-8'))
        data = result.get('analyzeResult', {})
        found = data.get('pages', [])
        if (result.get('status') != 'succeeded' or data.get('modelId') != MODEL
                or data.get('apiVersion') != API_VERSION or len(found) != len(batch['pages'])
                or [p.get('pageNumber') for p in found] != list(range(1,len(found)+1))):
            raise ValueError('azure_ocr_result_invalid')
        for n,page in zip(batch['pages'], found):
            if n in results: raise ValueError('azure_ocr_result_invalid')
            layout=reconstruct(page)
            layout['handwritingQuality'] = handwriting_quality(page, data.get('styles', []))
            prepared=root/f'review-page-{n:04d}.png'
            if prepared.is_file(): layout['preparedImagePath']=prepared.relative_to(project).as_posix()
            results[n] = (page, layout)
    if set(results) != set(pages): raise ValueError('azure_ocr_result_invalid')
    return results


def saved_handwriting_pages(project, binding):
    """Read retained, identity-bound results without preparing or submitting OCR.

    Raw page equality is checked by the caller before using these global spans.
    Conflicting saved results are omitted rather than borrowing another batch's
    coordinates. No canonical text, geometry or saved provider output is changed.
    """
    if not binding: return {}
    found, ambiguous = {}, set()
    for descriptor in (project/'.editorlm/ocr-jobs').glob('*/request.json'):
        try:
            descriptor = existing_project_path(project, descriptor.relative_to(project).as_posix())
            request = json.loads(descriptor.read_text(encoding='utf-8'))
            if request.get('binding') != binding: continue
            for batch in request['batches']:
                target = existing_project_path(project, (descriptor.parent/batch['result']).relative_to(project).as_posix())
                if target.stat().st_size > 128*1024*1024: continue
                result = json.loads(target.read_text(encoding='utf-8'))
                data = result.get('analyzeResult', {})
                pages = data.get('pages', [])
                if (result.get('status') != 'succeeded' or data.get('modelId') != MODEL
                        or data.get('apiVersion') != API_VERSION or len(pages) != len(batch['pages'])
                        or [p.get('pageNumber') for p in pages] != list(range(1, len(pages)+1))): continue
                for number, page in zip(batch['pages'], pages):
                    value = (page, handwriting_quality(page, data.get('styles', [])))
                    if number in found and found[number] != value: ambiguous.add(number)
                    found[number] = value
        except (OSError, ValueError, KeyError, TypeError):
            continue
    return {n: value for n, value in found.items() if n not in ambiguous}


def publish_page(raw_base, result):
    raw, structure = result
    raw_base.parent.mkdir(parents=True, exist_ok=True)
    raw_path = raw_base.with_suffix('.azure.json')
    layout_path = raw_base.with_suffix('.layout.json')
    write_json(raw_path, raw)
    write_json(layout_path, structure)
    raw_base.with_suffix('.txt').write_text(structure['text']+'\n', encoding='utf-8')
    return raw_path, layout_path, structure


def publish_review_image(prepared, target, structure):
    """Reuse lossless prepared bytes; decode and encode only when rotated."""
    import shutil
    from PIL import Image
    target.parent.mkdir(parents=True, exist_ok=True)
    with Image.open(prepared) as image:
        oriented, rotation = orient_review_image(image, structure)
        if rotation:
            try: oriented.save(target, format='PNG')
            finally: oriented.close()
        else:
            shutil.copyfile(prepared, target)
    return rotation


def orient_review_image(image, structure):
    """Keep raw Azure coordinates; map review boxes to the oriented snapshot."""
    rotation=(-int(round(structure['angle']/90))*90)%360
    width,height=image.size
    aligned=abs((width/height)/(structure['width']/structure['height'])-1)<.02
    structure['reviewImageGeometry']=dict(originalWidth=width,originalHeight=height,
        rotationApplied=rotation,coordinateSpace='review_image_pixels',aligned=aligned)
    if not aligned:
        structure['reviewReasons']=sorted(set(structure['reviewReasons'])|{'layout-image-alignment-review'})
    for region in structure['lowConfidenceRegions']:
        polygon=region.get('polygon')
        if not aligned or not isinstance(polygon,list) or len(polygon)!=8: continue
        points=[]
        for k in range(0,8,2):
            x,y=polygon[k]*width/structure['width'],polygon[k+1]*height/structure['height']
            points.append((height-y,x) if rotation==90 else (width-x,height-y) if rotation==180 else (y,width-x) if rotation==270 else (x,y))
        xs,ys=zip(*points)
        region['bbox']=dict(left=min(xs),top=min(ys),width=max(xs)-min(xs),height=max(ys)-min(ys))
        region['coordinateSpace']='review_image_pixels'
    return (image.rotate(-rotation,expand=True) if rotation else image),rotation
