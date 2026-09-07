"""Restore the shared assistant surface in the named, independent EditorLM profile only."""
import argparse
import json
import pathlib
import re
import uuid

TOKEN = re.compile(r'\s+|//[^\r\n]*|/\*[\s\S]*?\*/|"(?:[^"\\]|\\.)*"|true|false|null|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|[{}\[\]:,]')
KEY = 'chat.disableAIFeatures'


def parse(text):
    tokens = []
    cursor = 0
    for match in TOKEN.finditer(text):
        if match.start() != cursor:
            raise ValueError('Unsupported settings syntax')
        cursor = match.end()
        value = match.group()
        if value.isspace() or value.startswith(('//', '/*')):
            continue
        tokens.append((value, match.start(), match.end()))
    if cursor != len(text):
        raise ValueError('Incomplete settings syntax')
    cleaned = ''.join(t[0] for i, t in enumerate(tokens)
                      if not (t[0] == ',' and i + 1 < len(tokens) and tokens[i + 1][0] in ('}', ']')))
    def unique(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError('Duplicate settings key')
            result[key] = value
        return result
    result = json.loads(cleaned, object_pairs_hook=unique)
    if not isinstance(result, dict):
        raise ValueError('Settings must be an object')
    return result, tokens


def configure(user_root):
    user_root = pathlib.Path(user_root).resolve()
    registry = json.loads((user_root / 'globalStorage/storage.json').read_text(encoding='utf-8-sig'))
    profiles = [p for p in registry.get('userDataProfiles', []) if p.get('name') == 'EditorLM']
    if len(profiles) != 1:
        return False
    profile = profiles[0]
    if not re.fullmatch(r'[a-zA-Z0-9_-]+', profile.get('location', '')) or profile.get('useDefaultFlags', {}).get('settings'):
        return False
    folder = user_root / 'profiles' / profile['location']
    if folder.is_symlink() or folder.resolve().parent != (user_root / 'profiles').resolve():
        return False
    path = folder / 'settings.json'
    if path.is_symlink():
        return False
    original = path.read_bytes() if path.exists() else None
    text = original.decode('utf-8-sig') if original is not None else '{}'
    settings, tokens = parse(text)
    defaults = user_root / 'settings.json'
    global_settings = parse(defaults.read_text(encoding='utf-8-sig'))[0] if defaults.exists() else {}
    for data in (settings, global_settings):
        shared = data.get('workbench.settings.applyToAllProfiles', [])
        if not isinstance(shared, list) or KEY in shared:
            return False
    if settings.get(KEY) is False:
        return False
    if KEY in settings:
        depth = 0
        for i, token in enumerate(tokens):
            value, start, end = token
            if depth == 1 and value == json.dumps(KEY) and tokens[i + 1][0] == ':':
                old, begin, finish = tokens[i + 2]
                if old not in ('true', 'false'):
                    raise ValueError('Copilot setting is not boolean')
                text = text[:begin] + 'false' + text[finish:]
                break
            if value in ('{', '['): depth += 1
            if value in ('}', ']'): depth -= 1
    else:
        start = tokens[0][2]
        text = text[:start] + '\n  "' + KEY + '": false' + (',' if settings else '') + text[start:]
    assert parse(text)[0][KEY] is False
    folder.mkdir(parents=True, exist_ok=True)
    if original is not None:
        backup = folder / ('settings.before-copilot-' + uuid.uuid4().hex + '.json')
        with backup.open('xb') as file:
            file.write(original)
        if path.read_bytes() != original:
            raise RuntimeError('Settings changed concurrently; no update written')
    mode = 'wb' if original is not None else 'xb'
    with path.open(mode) as file:
        file.write(text.encode('utf-8-sig' if original and original.startswith(b'\xef\xbb\xbf') else 'utf-8'))
    return True


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--user-root', required=True)
    args = parser.parse_args()
    changed = configure(args.user_root)
    print('EditorLM Copilot setting updated (backup retained).' if changed else 'Profile settings already configured or shared/ambiguous; preserved.')
