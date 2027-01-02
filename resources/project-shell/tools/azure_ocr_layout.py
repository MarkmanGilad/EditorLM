"""Conservative geometry reconstruction for Azure Read. No medical inference.

All input lines survive exactly once. Spatial fragments remain explicit instead
of inventing a reading order for ambiguous parallel columns or merged cells.
"""
import math
import re
import statistics
import unicodedata

VERSION = 1


def is_content_token(text):
    """Count letters and decimal digits, excluding punctuation, detached marks and Arabic elongation."""
    return any(c.isdecimal() or (c.isalpha() and c != '\u0640') for c in text)


def _rtl_prose(rows):
    # Numbers, combining marks and punctuation must not vote on the order of columns.
    balance = 0
    for row in rows:
        for cell in row:
            for c in cell['text']:
                if c.isalpha() and c != '\u0640':
                    direction = unicodedata.bidirectional(c)
                    if direction in ('R', 'AL'):
                        balance += 1
                    elif direction == 'L':
                        balance -= 1
    return balance > 0


def handwriting_quality(page, styles):
    """Count each content word once, using Azure's shared span coordinate units.

    Style confidence classifies handwriting; word confidence measures recognition.
    Neither score is evidence that a visual review has already been performed.
    Missing optional style/span metadata adds no new review obligation.
    """
    def interval(span):
        if not isinstance(span, dict): return None
        offset, length = span.get('offset'), span.get('length')
        if type(offset) is int and type(length) is int and offset >= 0 and length > 0:
            return offset, offset + length

    spans = []
    for style in styles if isinstance(styles, list) else []:
        if not isinstance(style, dict) or style.get('isHandwritten') is not True: continue
        confidence = style.get('confidence')
        if type(confidence) not in (int, float) or not .9 <= confidence <= 1: continue
        values = style.get('spans', [])
        if not isinstance(values, list): continue
        spans.extend(value for span in values if (value := interval(span)) is not None)
    count = weak = 0
    for word in page.get('words', []):
        text = word.get('content', '')
        if not is_content_token(text):
            continue
        span = interval(word.get('span'))
        confidence = word.get('confidence')
        if span is None or type(confidence) not in (int, float) or not 0 <= confidence <= 1: continue
        if any(max(span[0], start) < min(span[1], end) for start, end in spans):
            count += 1
            weak += confidence < .7
    return dict(contentTokenCount=count, lowContentTokenCount=weak,
                lowContentRate=weak/count if count else None,
                reviewRequired=count >= 3 and weak >= 2 and weak * 5 > count)


def fragments(line, words, width):
    """Split a provider line only when spans prove complete text coverage.

    A large physical gap can separate merged cells. Never split numbers by
    punctuation or infer cells from linguistic/medical expectations.
    """
    spans = line.get('spans', [])
    if not isinstance(spans,list) or len(spans) != 1 or not isinstance(spans[0],dict): return [(line['content'],line['polygon'])], False
    start, length = spans[0].get('offset'), spans[0].get('length')
    if type(start) is not int or type(length) is not int or length != len(line['content']):
        return [(line['content'],line['polygon'])], True
    selected=[]
    for word in words:
        span=word.get('span',{})
        if not isinstance(span,dict): continue
        a,n=span.get('offset'),span.get('length')
        poly=word.get('polygon',[])
        if type(a) is int and type(n) is int and start<=a<a+n<=start+length and isinstance(poly,list) and len(poly)==8:
            if not all(isinstance(v,(int,float)) and not isinstance(v,bool) and math.isfinite(v) for v in poly): continue
            # A provider span may count text elements or UTF-16 units. Split only
            # when the offsets reproduce the original word including its marks.
            if line['content'][a-start:a+n-start] != word.get('content'):
                return [(line['content'],line['polygon'])], True
            selected.append((a-start,a+n-start,poly))
    selected.sort()
    if len(selected)<2: return [(line['content'],line['polygon'])], False
    cursor=0
    for a,b,_ in selected:
        if a<cursor or line['content'][cursor:a].strip(): return [(line['content'],line['polygon'])], True
        cursor=b
    if line['content'][cursor:].strip(): return [(line['content'],line['polygon'])], True
    groups=[[selected[0]]]
    for item in selected[1:]:
        prev=groups[-1][-1]; ax=prev[2][::2]; bx=item[2][::2]
        gap=max(min(ax)-max(bx),min(bx)-max(ax))
        if gap>width*.035: groups.append([item])
        else: groups[-1].append(item)
    if len(groups)==1: return [(line['content'],line['polygon'])], False
    output=[]
    for group in groups:
        xs=[v for _,_,p in group for v in p[::2]];ys=[v for _,_,p in group for v in p[1::2]]
        output.append((line['content'][group[0][0]:group[-1][1]],
                       [min(xs),min(ys),max(xs),min(ys),max(xs),max(ys),min(xs),max(ys)]))
    return output, True


def finite(value):
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError('azure_ocr_result_invalid')
    return float(value)


def reconstruct(page):
    width, height = finite(page['width']), finite(page['height'])
    if width <= 0 or height <= 0 or page.get('unit') not in ('inch', 'pixel'):
        raise ValueError('azure_ocr_result_invalid')
    angle = finite(page.get('angle', 0))
    lines = page.get('lines', [])
    if not isinstance(lines, list) or len(lines) > 20000:
        raise ValueError('azure_ocr_result_invalid')
    words=page.get('words',[])
    if not isinstance(words,list) or len(words)>200000 or any(not isinstance(w,dict) for w in words):
        raise ValueError('azure_ocr_result_invalid')
    reasons=set()
    expanded=[]
    for i, line in enumerate(lines):
        if not isinstance(line,dict): raise ValueError('azure_ocr_result_invalid')
        text, polygon = line.get('content'), line.get('polygon')
        if not isinstance(text, str) or not isinstance(polygon, list) or len(polygon) != 8:
            raise ValueError('azure_ocr_result_invalid')
        p = [finite(v) for v in polygon]
        # Coordinates are allowed slightly outside the canvas, but not unbounded.
        if any(abs(v) > max(width, height) * 2 for v in p):
            raise ValueError('azure_ocr_result_invalid')
        pieces,uncertain=fragments(line,words,width) if abs(angle)<5 else ([(text,polygon)],False)
        if uncertain: reasons.add('layout-merged-cells-review')
        expanded.extend((i,j,t,poly) for j,(t,poly) in enumerate(pieces))
    cells, slopes = [], []
    for i,j,text,polygon in expanded:
        p = [finite(v) for v in polygon]
        theta = math.radians(-angle)
        points = [(p[k] * math.cos(theta) - p[k+1] * math.sin(theta),
                   p[k] * math.sin(theta) + p[k+1] * math.cos(theta)) for k in range(0, 8, 2)]
        xs, ys = zip(*points)
        h = max(abs(points[3][1]-points[0][1]), abs(points[2][1]-points[1][1]), height / 10000)
        cells.append(dict(lineIndex=i, fragmentIndex=j, text=text, polygon=polygon, x0=min(xs), x1=max(xs),
                          x=sum(xs)/4, y=sum(ys)/4, height=h))
        if points[1][0]-points[0][0] > width * .08:
            slopes.append((points[1][1]-points[0][1])/(points[1][0]-points[0][0]))
    slope = statistics.median(slopes) if slopes else 0
    for c in cells:
        c['y'] -= slope * c['x']
    tolerance = .55 * statistics.median(c['height'] for c in cells) if cells else 0
    rows = []
    for cell in sorted(cells, key=lambda c: c['y']):
        if rows and abs(cell['y'] - statistics.median(c['y'] for c in rows[-1])) <= tolerance:
            rows[-1].append(cell)
        else:
            rows.append([cell])
    rendered, date_columns = [], None
    for row in rows: row.sort(key=lambda c: c['x0'])
    # Repeated wide gutters between long text fragments indicate parallel prose.
    # Keep each column together instead of interleaving its sentences by height.
    prose_rows=set()
    for i in range(len(rows)):
        block=[]
        for row in rows[i:]:
            if len(row)!=2 or any(len(c['text'])<35 for c in row) or row[1]['x0']-row[0]['x1']<width*.035: break
            block.append(row)
        if len(block)>=3 and max(r[0]['x1'] for r in block)<min(r[1]['x0'] for r in block):
            if i in prose_rows: continue
            rtl = _rtl_prose(block)
            rendered.append('[Parallel prose columns; verify reading order]')
            for k in ([1,0] if rtl else [0,1]):
                rendered.append('[Spatial column '+str(k+1)+']\n'+'\n'.join(r[k]['text'] for r in block))
            prose_rows.update(range(i,i+len(block)))
            reasons.add('layout-column-order-review')
    # Column blocks must appear at their original vertical positions, not before
    # a page heading. Build them again while walking the physical rows.
    column_text=rendered; rendered=[]; column_index=0
    for row_index,row in enumerate(rows):
        if row_index in prose_rows:
            if row_index==0 or row_index-1 not in prose_rows:
                rendered.extend(column_text[column_index:column_index+3]);column_index+=3
            date_columns=None
            continue
        row.sort(key=lambda c: c['x0'])
        if len(row) > 1:
            reasons.add('layout-association-review')
        if any(a['x1'] > b['x0'] + width*.002 for a,b in zip(row,row[1:])):
            reasons.add('layout-overlap')
        dates = [c for c in row if re.fullmatch(r'\d{2}/\d{2}/\d{2,4}', c['text'])]
        if len(dates) >= 3:
            centers = [c['x'] for c in dates]
            step = statistics.median(b-a for a,b in zip(centers, centers[1:]))
            date_columns = dict(cells=dates, centers=centers, times=['']*len(dates),
                                bounds=[centers[0]-step/2]+[(a+b)/2 for a,b in zip(centers,centers[1:])]+[centers[-1]+step/2])
        elif date_columns:
            for c in row:
                if re.fullmatch(r'\d{2}:\d{2}(?::\d{2})?', c['text']):
                    k = min(range(len(date_columns['centers'])), key=lambda k: abs(c['x']-date_columns['centers'][k]))
                    date_columns['times'][k] = c['text']
            # Only associate short left-column measurement labels. Anything
            # broader stays spatial and explicitly requires visual review.
            labels = [c for c in row if c['x1'] < date_columns['bounds'][0] or c['x0'] > date_columns['bounds'][-1]]
            if labels and all(len(c['text']) < 35 for c in labels):
                for c in row:
                    if c in labels: continue
                    k = next((k for k in range(len(dates or date_columns['cells']))
                              if date_columns['bounds'][k] <= c['x'] < date_columns['bounds'][k+1]), None)
                    if k is not None:
                        c['candidateColumn'] = date_columns['cells'][k]['text'] + ' ' + date_columns['times'][k]
                missing=[k for k in range(len(date_columns['cells'])) if not any(
                    date_columns['bounds'][k]<=c['x']<date_columns['bounds'][k+1] for c in row)]
                for k in missing:
                    rendered.append('[Candidate date='+date_columns['cells'][k]['text']+'; empty cell; verify]')
            elif any(c['x0'] < date_columns['bounds'][0] and c['x1'] > date_columns['bounds'][1] for c in row):
                date_columns = None
        if len(row) == 1:
            rendered.append(row[0]['text'])
        else:
            # Explicitly label spatial order: a mixed RTL/LTR row is not a sentence.
            rendered.append('[Spatial row; left to right; verify associations] ' + ' | '.join(
                f"[x={c['x0']/max(width,height):.3f}..{c['x1']/max(width,height):.3f}"
                + (f"; candidate date={c['candidateColumn']}" if 'candidateColumn' in c else '')
                + '] ' + c['text'] for c in row))
    if not lines: reasons.add('empty-output')
    # Read has no reliable strike-through field. Never silently certify these tables.
    if any(re.search(r'תרופ|מרשמ|medicat|prescription', c['text'], re.I) for c in cells):
        reasons.add('medication-status-review')
    words = page.get('words', [])
    if not isinstance(words,list) or len(words) > 200000: raise ValueError('azure_ocr_result_invalid')
    low = []
    for word in words:
        if not isinstance(word,dict) or not isinstance(word.get('content'),str): raise ValueError('azure_ocr_result_invalid')
        confidence = finite(word.get('confidence', 0))
        if not 0 <= confidence <= 1: raise ValueError('azure_ocr_result_invalid')
        if confidence < .7: low.append(word)
    if len(low) * 5 > len(words): reasons.add('azure-low-confidence')
    return dict(schemaVersion=1, provider='azure-document-intelligence', reconstructionVersion=VERSION,
                width=width, height=height, unit=page['unit'], angle=angle, rows=rows,
                text='\n'.join(rendered), reviewReasons=sorted(reasons),
                quality=dict(provider='azure-document-intelligence', contentTokenCount=len(words),
                             lowContentTokenCount=len(low), lowContentRate=len(low)/len(words) if words else None),
                lowConfidenceRegions=[dict(text=w['content'], confidence=w['confidence'], polygon=w.get('polygon')) for w in low])
