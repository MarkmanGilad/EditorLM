"""Static HTML text and object inventory. Never executes code or loads resources."""
import re
import hashlib
from bs4 import BeautifulSoup, NavigableString, Comment, Declaration, Doctype, ProcessingInstruction, Tag

# These select grouping only, never which text is visited.
BLOCKS = set('html head body address article aside blockquote div dl dt dd fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hr li main nav ol p pre section table caption tr td th ul title text desc textarea option'.split())
ATTRIBUTES = ('alt', 'title', 'aria-label', 'placeholder')
OBJECTS = {'img', 'picture', 'svg', 'canvas', 'object', 'embed', 'video', 'audio', 'image', 'use'}


def normalize_html_text(value, preserve=False):
    """Input is DOM-decoded text. Preserve NBSP and pre/code whitespace."""
    value = str(value).replace('\r\n', '\n').replace('\r', '\n')
    return value if preserve else re.sub(r'[\t\n\f ]+', ' ', value)


def extract_html(path):
    return extract_html_content(path.read_bytes())


def extract_html_content(content):
    soup = BeautifulSoup(content, 'html.parser')
    paths = {id(soup): 'document'}
    counters = {}
    for node in soup.descendants:
        parent = paths[id(node.parent)]
        name = node.name if isinstance(node, Tag) else 'text()'
        key = (id(node.parent), name)
        counters[key] = counters.get(key, 0) + 1
        paths[id(node)] = f'{parent}/{name}[{counters[key]}]'
    inventory = dict(version=4, offsetUnit='Unicode code points', scanComplete=True, nodes=[], objects=[], summaries={}, references=[])
    all_nodes = list(soup.descendants)
    ends = {id(node): i for i, node in enumerate(all_nodes)}
    for node in reversed(all_nodes):
        ends[id(node.parent)] = max(ends.get(id(node.parent), -1), ends[id(node)])
    deferred = {}
    summary_groups = {}
    entries, chunks, pending = [], [], []
    offset, line, owner_key, current_cell = 0, 1, None, None

    def emit(location, kind, pieces, prefix=''):
        nonlocal offset, line
        content = prefix + ''.join(value for _, value in pieces)
        if not content.strip() and not any(item.get('preserveWhitespace') for item, _ in pieces):
            return
        separator = '\n\n' if chunks else ''
        chunks.append(separator)
        offset += len(separator)
        line += separator.count('\n')
        start = line
        cursor = offset + len(prefix)
        for item, value in pieces:
            item.update(canonicalStart=cursor, canonicalEnd=cursor + len(value))
            cursor += len(value)
        chunks.append(content)
        offset += len(content)
        line += content.count('\n')
        entries.append(dict(sourceLocation=location, kind=kind,
                            parsedTextLineStart=start, parsedTextLineEnd=line))

    def flush():
        nonlocal pending, owner_key, current_cell
        if pending:
            location, kind, conditional = owner_key
            prefix = ('[Inactive template] ' if conditional == 'template' else
                      '[Alternative noscript] ' if conditional == 'noscript' else '')
            if re.fullmatch('h[1-6]', kind): prefix += '#' * int(kind[1]) + ' '
            elif kind == 'li': prefix += '- '
            elif kind == 'blockquote': prefix += '> '
            emit(location, kind, pending, prefix)
        pending, owner_key, current_cell = [], None, None

    def gap(node, domain, reason, suffix='', **extra):
        # Only object occurrences become individual registry rows. Other domains
        # have compact summaries here, referenced by their single coverage row.
        location = paths[id(node)] + suffix
        raw = str(extra.pop('value', extra.get('resource', reason)))
        digest = extra.get('resourceSha256') or hashlib.sha256(raw.encode('utf-8')).hexdigest()
        key = (domain, digest)
        summary = inventory['summaries'].setdefault(domain, dict(count=0, uniqueCount=0, items=[]))
        summary['count'] += 1
        if key not in summary_groups:
            item = dict(id=f'html:{domain}:{digest}', note=reason, value=raw[:1000],
                        valueLength=extra.get('resourceLength', len(raw)), sha256=digest, count=0, examples=[], **extra)
            summary_groups[key] = item
            summary['items'].append(item)
            summary['uniqueCount'] += 1
        item = summary_groups[key]
        item['count'] += 1
        kind = node.name + suffix
        if kind not in item.setdefault('kinds', []): item['kinds'].append(kind)
        if len(item['examples']) < 3: item['examples'].append(location)
        return item['id']

    def block_owner(node):
        chain = [node] + list(node.parents) if isinstance(node, Tag) else list(node.parents)
        # A row remains a row; nested tables get their own closest tr.
        row = next((a for a in chain if a.name == 'tr'), None)
        if row is not None: return row
        return next((a for a in chain if a.name in BLOCKS), node.parent)

    def emit_deferred(index):
        items = deferred.pop(index, [])
        if not items: return
        flush()
        canonical = ''.join(chunks)
        for item, value, label, element_path in items:
            descendants = [n for n in inventory['nodes'] if n['kind'] == 'text'
                           and n['sourceLocation'].startswith(element_path + '/') and 'canonicalStart' in n]
            # Titles/labels repeating their own visible text refer to that range,
            # rather than duplicate it. Preserve the attribute occurrence itself.
            if descendants:
                start = min(n['canonicalStart'] for n in descendants)
                end = max(n['canonicalEnd'] for n in descendants)
                found = canonical.find(value, start, end)
                if found >= 0:
                    item.update(canonicalStart=found, canonicalEnd=found + len(value), aliasOf='descendant-text')
                    continue
            emit(item['sourceLocation'], 'html-attribute', [(item, value)], label)

    def lineage(node):
        return list(node.parents)

    for index, node in enumerate(all_nodes):
        emit_deferred(index - 1)
        location = paths[id(node)]
        ancestors = lineage(node)
        excluded = next((a.name for a in ancestors if a.name in ('script', 'style')), None)
        conditional = next((a.name for a in ancestors if a.name in ('template', 'noscript')), None)
        if isinstance(node, Tag):
            if excluded:
                continue
            if node.name in BLOCKS:
                group = block_owner(node)
                if owner_key is None or paths[id(group)] != owner_key[0]:
                    flush()
                elif group.name == 'tr' and node.name in ('p', 'div', 'li') and pending:
                    pending.append(({}, ' '))
            if node.name in ('td', 'th'):
                group = block_owner(node)
                if group.name == 'tr':
                    key = (paths[id(group)], 'tr', conditional)
                    if key != owner_key:
                        flush()
                        owner_key = key
                    if current_cell is not None: pending.append(({}, ' | '))
                    current_cell = location
            if node.name in ('script', 'style'):
                flush()
                gap(node, 'presentation', 'Script is not executed; generated content is unknown.' if node.name == 'script'
                    else 'CSS is not evaluated; generated content and layout need review.', value=node.get_text())
            if node.name in OBJECTS or (node.name == 'input' and str(node.get('type', '')).lower() == 'image'):
                obj = dict(id=f'html:objects:{location}', domain='objects', sourceLocation=location,
                           objectType=node.name, status='pending', presence='present', scanned=True,
                           capabilities=['detect'], note='Object occurrence detected; text labels do not verify visual or embedded content.')
                inventory['objects'].append(obj)
            else:
                obj = None
            if node.name == 'br':
                flush()
            # Record resource dependencies without resolving paths or fetching anything.
            resource_attrs = []
            if node.name in ('img', 'source', 'script', 'iframe', 'embed', 'audio', 'video', 'track', 'input'):
                resource_attrs += ['src', 'srcset']
            if node.name == 'object': resource_attrs += ['data']
            if node.name == 'video': resource_attrs += ['poster']
            if node.name in ('link', 'image', 'use', 'base'): resource_attrs += ['href', 'xlink:href']
            if node.name == 'iframe': resource_attrs += ['srcdoc']
            for attr in resource_attrs:
                if node.get(attr):
                    ref = str(node[attr])
                    ref_id = gap(node, 'external-content', 'Referenced or embedded resource not loaded or interpreted.',
                                 '@' + attr, resource=ref[:1000], resourceLength=len(ref),
                                 resourceSha256=hashlib.sha256(ref.encode('utf-8')).hexdigest())
                    if obj is not None: obj.setdefault('dependencyIds', []).append(ref_id)
            if node.name == 'iframe' and not any(node.get(a) for a in ('src', 'srcdoc')):
                gap(node, 'external-content', 'Frame content is not inspected.')
            for attr, value in node.attrs.items():
                if attr == 'style' or attr.lower().startswith('on'):
                    gap(node, 'presentation', 'Inline CSS or event code is not executed or evaluated.', '@' + attr, value=value)
            attributes = list(ATTRIBUTES)
            if node.name in ('input', 'button', 'option', 'meter', 'progress', 'param'):
                attributes.append('value')
            if node.name == 'a' and node.get('href'):
                inventory['references'].append(dict(sourceLocation=location + '@href', kind='hyperlink', target=str(node['href'])))
            for attr in attributes:
                if attr not in node.attrs: continue
                value = normalize_html_text(node[attr])
                if not value.strip(): continue
                item = dict(sourceLocation=location + '@' + attr, kind='attribute', attribute=attr)
                # Script/style attributes are configuration, not document prose.
                if node.name in ('script', 'style'):
                    item.update(omission='Code configuration, not document body text.')
                    inventory['nodes'].append(item)
                    continue
                inventory['nodes'].append(item)
                label = f'[{conditional or "HTML"} {node.name} @{attr}] '
                owner = block_owner(node)
                deferred.setdefault(ends[id(owner)], []).append((item, value, label, location))
            for attr in ('aria-labelledby', 'aria-describedby'):
                if node.get(attr):
                    targets = str(node[attr]).split()
                    resolved = [paths[id(t)] for target in targets for t in soup.find_all(id=target)]
                    inventory['references'].append(dict(sourceLocation=location + '@' + attr, targetIds=targets, targets=resolved))
                    if any(soup.find(id=target) is None for target in targets):
                        gap(node, 'text', 'ARIA text reference has a missing local target.', '@' + attr)
            continue
        if not isinstance(node, NavigableString) or (not str(node).strip() and not any(a.name in ('pre', 'code') for a in ancestors)):
            # Inline whitespace nodes still carry word separation.
            if isinstance(node, NavigableString) and not excluded and pending:
                pending.append(({}, normalize_html_text(node, any(a.name in ('pre', 'code') for a in ancestors))))
            continue
        item = dict(sourceLocation=location, kind='text', preserveWhitespace=any(a.name in ('pre', 'code') for a in ancestors))
        inventory['nodes'].append(item)
        if excluded or isinstance(node, (Comment, Declaration, Doctype, ProcessingInstruction)):
            item['omission'] = f'{excluded or type(node).__name__}: not document body text.'
            flush()
            continue
        parent = block_owner(node)
        kind = parent.name if parent is not soup else 'document'
        key = (paths[id(parent)], kind, conditional)
        if key != owner_key:
            flush()
            owner_key = key
        cell = next((paths[id(a)] for a in ancestors if a.name in ('td', 'th')), None)
        if parent.name == 'tr' and current_cell is not None and cell != current_cell:
            pending.append(({}, ' | '))
        current_cell = cell
        value = normalize_html_text(node, any(a.name in ('pre', 'code') for a in ancestors))
        pending.append((item, value))
    emit_deferred(len(all_nodes) - 1)
    flush()
    text = ''.join(chunks) + '\n'
    # A partial traversal must never be published as complete text.
    inventory['textComplete'] = all('omission' in n or 'canonicalStart' in n for n in inventory['nodes'])
    metadata = {'htmlInventory': inventory}
    if soup.contains_replacement_characters:
        metadata['extractionWarnings'] = ['HTML decoding inserted replacement characters; verify the original encoding and text.']
    return text, entries, metadata
