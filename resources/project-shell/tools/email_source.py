"""Local RFC 5322/MIME extraction. No attachment writes, resource fetches or active rendering."""
from email import policy
from email.parser import BytesParser
import re


def extract_email(path, append_block):
    if not 0 < path.stat().st_size <= 64 * 1024 * 1024:
        raise ValueError("EML is empty or exceeds the local 64 MB parser limit.")
    message = BytesParser(policy=policy.default).parsebytes(path.read_bytes())
    if not message.keys():
        raise ValueError("EML message headers are missing or unreadable.")
    lines, entries = [], []
    warnings, attachments, objects, images = [], [], [], []
    inventory = dict(version=1, scanComplete=True, attachments=attachments, objects=objects,
                     images=images, warnings=warnings, bodyParts=[])
    parts = 0

    def warn(location, reason):
        warnings.append(dict(sourceLocation=location, reason=reason))

    def label(value):
        return re.sub(r'[\x00-\x1f\x7f]+', ' ', str(value)).strip()

    # Omit transport, routing and authentication headers.
    for field in ('From', 'To', 'Cc', 'Bcc', 'Reply-To', 'Subject', 'Date', 'Message-ID'):
        for number, header in enumerate(message.get_all(field, []), 1):
            where = f'header[{field}][{number}]'
            value = label(header)
            if '\ufffd' in value or getattr(header, 'defects', ()):
                warn(where, 'Header decoding needs review.')
            if value:
                append_block(lines, entries, where, 'email-header', field + ': ' + value)

    def image(location, name):
        if len(images) >= 700:
            raise ValueError("Too many EML image occurrences for a complete local inventory.")
        images.append(dict(id=f'email:image:{len(images) + 1}', domain='objects', sourceLocation=location,
                           visualKind='linked-image', status='pending', presence='present', scanned=True,
                           capabilities=['detect'], note='Inspect this email image separately. No image was loaded.',
                           objectType=name))

    def body(part, location, depth):
        nonlocal parts
        parts += 1
        if depth > 24 or parts > 256:
            raise ValueError("EML exceeds the supported MIME nesting or part limit.")
        mime = part.get_content_type()
        name = label(part.get_filename() or '')[:256]
        if part.defects:
            inventory['scanComplete'] = False
            warn(location, 'Malformed MIME structure.')
        if (part.get_content_disposition() == 'attachment' or name or mime.startswith('message/')
                or not part.is_multipart() and mime not in ('text/plain', 'text/html')):
            attachments.append(dict(sourceLocation=location, contentType=mime, name=name))
            if mime.startswith('image/'):
                objects.append(dict(sourceLocation=location, contentType=mime))
                image(location, mime)
            return []
        if part.is_multipart():
            branches = [body(child, f'{location}/{i}', depth + 1) for i, child in enumerate(part.iter_parts(), 1)]
            if mime == 'multipart/alternative':
                # Inventory all alternatives, but index one rendering only.
                choices = [branch for branch in branches if branch]
                return next((b for b in choices if b[0][0] == 'text/plain'), choices[0] if choices else [])
            return [item for branch in branches for item in branch]
        if (part.get('Content-Transfer-Encoding') or '').strip().lower() not in ('', '7bit', '8bit', 'binary', 'base64', 'quoted-printable'):
            warn(location, 'Unsupported content transfer encoding.')
            return []
        raw = part.get_payload(decode=True) or b''
        if part.defects:
            warn(location, 'Damaged MIME transfer encoding.')
        try:
            text = raw.decode(part.get_content_charset() or 'utf-8-sig', 'strict')
        except (LookupError, UnicodeError, ValueError):
            text = raw.decode('utf-8', 'replace')
            warn(location, 'Unknown or invalid character encoding. Verify against the original.')
        if mime == 'text/html':
            from html_source import extract_html_content
            text, _, meta = extract_html_content(text)
            html = meta['htmlInventory']
            objects.append(dict(sourceLocation=location, contentType=mime, objectCount=len(html['objects'])))
            if not html.get('textComplete') or html['summaries'].get('text'):
                warn(location, 'Static HTML did not cover all message text.')
            for i, obj in enumerate(html['objects'], 1):
                if obj['objectType'] in ('img', 'image', 'input'):
                    image(f'{location}/object[{i}]', obj['objectType'])
        return [(mime, location, text)] if text.strip() else []

    selection = body(message, 'mime[1]', 1)
    for mime, location, text in selection:
        inventory['bodyParts'].append(dict(sourceLocation=location, contentType=mime))
        append_block(lines, entries, location, 'email-body', text)
    if not selection:
        warn('mime[1]', 'No readable message body was found.')
    for item in attachments:
        description = (item['name'] or 'Unnamed attachment') + ' (' + item['contentType'] + ')'
        append_block(lines, entries, item['sourceLocation'], 'email-attachment-label', 'Attachment: ' + description)
    uncertain = {w['sourceLocation'] for w in warnings}
    for entry in entries:
        if entry['sourceLocation'] not in uncertain:
            entry['textOrigin'] = 'mime_decoded'
    if not lines:
        raise ValueError("EML has no usable headers, body or attachment inventory.")
    return '\n'.join(lines) + '\n', entries, {'emailInventory': inventory}
