> **הועבר לארכיב ב־19.09.2026.** מסמך היסטורי בלבד; ספר הפרויקט (`Docs/Project_Book/`, ובעברית `Docs/Project_Book_Hebrew/`) מחליף אותו. אין לממש, לתכנן או לצטט ממנו התנהגות נוכחית.
> **Archived 2026-09-19.** Historical record only; superseded by the Project Book (`Docs/Project_Book/`, Hebrew edition in `Docs/Project_Book_Hebrew/`). Do not implement, plan or cite current behaviour from this document.

# תכנון: קריאת מחברות Colab על ידי סוכנים (colab2md)

מסמך תכנון. לא מומש עדיין בפרויקט; הסקריפט עצמו קיים ונבדק (ראו פרק 6), אך השילוב בסוכנים ובהוראות הפרויקט טרם בוצע.

## 1. הבעיה

סוכני קוד (Claude Code, Codex) מתבקשים לעבוד עם מחברות Colab רבות. שתי בעיות נפרדות:

**הגעה למחברת.** מחברת Colab היא קובץ `.ipynb` (JSON) שיושב ב-Google Drive. הכתובת `colab.research.google.com/drive/<ID>` פותחת אפליקציית JS ולא מחזירה תוכן ל-fetch רגיל. ההורדה הישירה (`drive.google.com/uc?export=download&id=<ID>`) עובדת למחברות ציבוריות ממכונה עם רשת פתוחה, אך נחסמת ב-sandbox ענני (חסימת רשת ל-`drive.google.com`) וב-WebFetch (robots.txt של Drive).

**עלות הקריאה.** קובץ ipynb מכיל תמונות כ-base64 בתוך ה-JSON. מדידה על המחברת `4.1_Gradient_Descent_2D`: 1.26MB של JSON, מתוכם פחות מ-10KB טקסט וקוד אמיתיים. סוכן שקורא את ה-ipynb הגולמי שורף עשרות אלפי טוקנים על base64, ובמחברות רבות מגיע לקצה ההקשר ומתחיל לקצר. זו הבעיה המשמעותית יותר, והיא קיימת גם כשהקובץ כבר מקומי.

## 2. הפתרון

לא לתת לסוכן לקרוא ipynb בכלל. כל מחברת מומרת פעם אחת לתיקייה בפורמט ידידותי לסוכן:

```
_agent_md/<שם המחברת>/
    notebook.md      טקסט Markdown + תאי קוד + פלטים טקסטואליים, עם קישורים לתמונות
    code.py          כל תאי הקוד ברצף, מסומנים לפי מספר תא
    images/          כל התמונות כקבצים: מוטמעות ב-Markdown, attachments, ופלטי תאים
    manifest.json    שם, מקור, מספר תאים, רשימת תמונות
```

הסוכן קורא את `notebook.md`, ופותח תמונה מ-`images/` רק כשצריך. הפלטים הטקסטואליים נחתכים ב-4,000 תווים לכל פלט כדי שלולאות אימון ארוכות לא ינפחו את הקובץ.

מדידה על תיקיית הקורס `למידת מכונה - עותק`: 26 מחברות, 8.5MB ipynb, הפכו ל-330KB טקסט ו-82 קבצי תמונה בנפרד.

## 3. מקורות למחברות, לפי סדר עדיפות

1. **Drive for Desktop** (המצב הקיים אצלנו). תיקיית `Colab Notebooks` מסונכרנת למחשב כקבצי ipynb רגילים תחת `G:\My Drive\Colab Notebooks\...`. אין צורך ברשת; הסקריפט רץ על התיקייה. זו ברירת המחדל.
2. **מחברות ציבוריות של אחרים.** הסקריפט מוריד לפי קישור Colab או מזהה Drive. דורש רשת פתוחה: Claude Code על המחשב כן; Codex צריך אישור רשת ב-sandbox; Claude בענן לא. `pip install gdown` מומלץ, כי הוא עובר את דף אישור הווירוסים של Drive לקבצים גדולים.
3. **מחברות מ-GitHub** (`colab.research.google.com/github/...`). הסקריפט ממיר את הקישור ל-`raw.githubusercontent.com` ומוריד ישירות.
4. **גיבוי כשהכול חסום: נתיב הדפדפן.** עמוד Colab פתוח חושף ב-JS את `colab.global.notebookModel.getIpynbJson()` שמחזיר את ה-ipynb המלא. סוכן עם דפדפן (הדפדפן המובנה של Claude, Claude in Chrome, Playwright) יכול למשוך אותו בחלקים של ~200K תווים. נבדק ועבד, אבל מסורבל לכמות גדולה; לא לבנות עליו כברירת מחדל.

מגבלה בכל הנתיבים: הסוכן לא יכול להריץ את המחברת (ה-runtime של Colab דורש התחברות לחשבון Google). פלטים ותמונות קיימים רק אם המחברת נשמרה עם פלטים.

## 4. שילוב בסוכנים (טרם מומש)

### 4.1 הוראה בהוראות הפרויקט

להוסיף ל-`CLAUDE.md` ול-`AGENTS.md` סעיף בסגנון:

> מחברות Colab/Jupyter נמצאות בתיקיית `_agent_md/<שם המחברת>/`. קרא את `notebook.md` (ואת `code.py` כשצריך רק קוד). אל תקרא קבצי `.ipynb` ישירות: הם מכילים תמונות כ-base64 ומבזבזים הקשר. אם למחברת אין תיקייה ב-`_agent_md`, או שה-ipynb חדש יותר מה-`notebook.md`, הרץ: `python _agent_md/colab2md.py <קובץ או תיקייה> -o _agent_md`. תמונות נמצאות ב-`images/`; פתח אותן רק כשהטקסט מפנה אליהן ואתה צריך את התוכן הוויזואלי.

### 4.2 עטיפה כ-skill (אופציונלי)

Skill בשם `colab` ב-Claude Code שמקבל קישור/נתיב, מריץ את הסקריפט, ומחזיר את נתיב ה-`notebook.md`. ב-Codex, אותה הוראה ב-`AGENTS.md` מספיקה.

### 4.3 שמירה על עדכניות

ההמרה חד-פעמית. אם מחברות משתנות ב-Colab, Drive for Desktop מעדכן את ה-ipynb אך לא את `_agent_md`. אפשרויות: הרצה ידנית אחרי שינוי; או שיפור עתידי לסקריפט, דילוג על מחברות שה-`notebook.md` שלהן חדש מה-ipynb (השוואת mtime), כך שהרצה חוזרת על התיקייה תהיה זולה.

## 5. שימוש

```
# תיקייה שלמה (ברירת המחדל אצלנו)
python colab2md.py "G:\My Drive\Colab Notebooks\למידת מכונה - עותק" -o _agent_md

# מתוך התיקייה עצמה
python _agent_md\colab2md.py . -o _agent_md

# קישור Colab ציבורי, מזהה Drive, או קובץ בודד
python colab2md.py https://colab.research.google.com/drive/1wTS7NIob52DLTdhGiEcqtDKmjJufPKj3 -o notebooks
python colab2md.py 1wTS7NIob52DLTdhGiEcqtDKmjJufPKj3 -o notebooks
python colab2md.py path/to/nb.ipynb -o notebooks

# רשימה מקובץ (שורה לכל קלט, # להערה)
python colab2md.py -f urls.txt -o notebooks
```

תלות: Python 3 בלבד. `gdown` אופציונלי להורדות מ-Drive.

## 6. הקוד: colab2md.py

נבדק על 27 מחברות (26 מהקורס + אחת שהורדה בנפרד), כולן הומרו ללא שגיאות. מטפל ב: תמונות מוטמעות ב-Markdown כ-data URI, attachments של תאים, פלטי image/png, image/jpeg ו-image/svg+xml, פלטי שגיאה, תאי raw, ושמות קבצים ללא סיומת ipynb (למשל `X.ipynb - פתרון`).

```python
#!/usr/bin/env python3
"""
colab2md.py — turn Colab / Jupyter notebooks into agent-friendly folders.

For each input (Colab URL, Drive file ID, or local .ipynb path) it produces:
    <out>/<name>/
        notebook.ipynb   original JSON (kept for reference)
        notebook.md      markdown text + code cells + text outputs, images linked
        code.py          all code cells, in order, as a runnable-ish script
        images/          every image: markdown-embedded, attachments, and cell outputs
        manifest.json    cell counts, image list, source URL

Why: a raw .ipynb with base64 images is often >1 MB of which a few KB is real
content. Agents that read the JSON directly burn context on base64. The .md is
what the agent should read.

Usage:
    python colab2md.py <url-or-id-or-path> [...] [-o OUT_DIR]
    python colab2md.py -f urls.txt -o notebooks/

Downloading requires the notebook to be shared "anyone with the link".
Uses `gdown` if installed (handles Drive's large-file confirmation page),
otherwise falls back to urllib.
"""
import argparse, base64, json, os, re, sys, urllib.request, urllib.parse

DRIVE_ID_RE = re.compile(r'(?:/drive/|/file/d/|id=)([A-Za-z0-9_-]{20,})')
GITHUB_RE = re.compile(r'colab\.research\.google\.com/github/([^/]+)/([^/]+)/blob/([^/]+)/(.+)')


def resolve_source(s):
    """Return ('file', path) | ('drive', id) | ('url', raw_url)."""
    if os.path.exists(s):
        return 'file', s
    m = GITHUB_RE.search(s)
    if m:
        user, repo, ref, path = m.groups()
        return 'url', f'https://raw.githubusercontent.com/{user}/{repo}/{ref}/{path}'
    m = DRIVE_ID_RE.search(s)
    if m:
        return 'drive', m.group(1)
    if re.fullmatch(r'[A-Za-z0-9_-]{20,}', s):
        return 'drive', s
    if s.startswith('http'):
        return 'url', s
    raise ValueError(f'cannot interpret input: {s}')


def download(kind, ref, dest):
    if kind == 'drive':
        try:
            import gdown  # pip install gdown
            gdown.download(id=ref, output=dest, quiet=True)
            return
        except ImportError:
            url = f'https://drive.google.com/uc?export=download&id={ref}'
    else:
        url = ref
    req = urllib.request.Request(url, headers={'User-Agent': 'Mozilla/5.0'})
    with urllib.request.urlopen(req) as r:
        data = r.read()
    if b'"cells"' not in data[:5000] and b'nbformat' not in data[:5000]:
        raise RuntimeError('download did not return a notebook (private file, or Drive '
                           'confirmation page — install gdown: pip install gdown)')
    open(dest, 'wb').write(data)


def convert(ipynb_path, out_dir, source=''):
    nb = json.load(open(ipynb_path, encoding='utf-8'))
    img_dir = os.path.join(out_dir, 'images')
    os.makedirs(img_dir, exist_ok=True)
    md, code, images = [], [], []

    def save_img(b64, name):
        p = os.path.join(img_dir, name)
        open(p, 'wb').write(base64.b64decode(re.sub(r'\s', '', b64)))
        images.append(name)
        return f'images/{name}'

    def joined(x):
        return ''.join(x) if isinstance(x, list) else (x or '')

    for i, c in enumerate(nb.get('cells', [])):
        src = joined(c.get('source'))
        if c.get('cell_type') == 'markdown':
            k = [0]
            def rep(m):
                k[0] += 1
                return f'({save_img(m.group(2), f"md_cell{i:02d}_{k[0]}.{m.group(1)}")})'
            src = re.sub(r'\(data:image/(png|jpeg|jpg|gif|svg\+xml);base64,([A-Za-z0-9+/=\s]+)\)', rep, src)
            for name, att in (c.get('attachments') or {}).items():
                for mime, b in att.items():
                    ext = mime.split('/')[-1].replace('+xml', '')
                    rel = save_img(b, f'md_cell{i:02d}_{re.sub(r"[^A-Za-z0-9._-]", "_", name)}.{ext}')
                    src = src.replace(f'attachment:{name}', rel)
            md.append(f'\n\n<!-- cell {i} · markdown -->\n{src}')
        elif c.get('cell_type') == 'code':
            code.append(f'\n# %% [cell {i}]\n{src}\n')
            md.append(f'\n\n<!-- cell {i} · code -->\n```python\n{src}\n```')
            for j, o in enumerate(c.get('outputs', [])):
                data = o.get('data', {})
                for mime in ('image/png', 'image/jpeg', 'image/svg+xml'):
                    if mime in data:
                        ext = mime.split('/')[-1].replace('+xml', '')
                        b = data[mime]
                        if mime == 'image/svg+xml':
                            b = base64.b64encode(joined(b).encode()).decode()
                        md.append(f'\n![output]({save_img(joined(b) if mime != "image/svg+xml" else b, f"out_cell{i:02d}_{j}.{ext}")})')
                txt = joined(o.get('text')) or joined(data.get('text/plain'))
                if o.get('output_type') == 'error':
                    txt = f"{o.get('ename')}: {o.get('evalue')}"
                if txt.strip():
                    txt = txt.rstrip()
                    if len(txt) > 4000:
                        txt = txt[:4000] + f'\n… [output truncated, {len(txt)} chars total]'
                    md.append(f'\n```\n{txt}\n```')
        else:  # raw
            md.append(f'\n\n<!-- cell {i} · raw -->\n```\n{src}\n```')

    name = nb.get('metadata', {}).get('colab', {}).get('name') or os.path.basename(out_dir)
    header = f'# {name}\n\nSource: {source or ipynb_path}\n'
    open(os.path.join(out_dir, 'notebook.md'), 'w', encoding='utf-8').write(header + ''.join(md))
    open(os.path.join(out_dir, 'code.py'), 'w', encoding='utf-8').write(''.join(code))
    manifest = {'name': name, 'source': source, 'cells': len(nb.get('cells', [])),
                'code_cells': len(code), 'images': images}
    json.dump(manifest, open(os.path.join(out_dir, 'manifest.json'), 'w', encoding='utf-8'),
              ensure_ascii=False, indent=1)
    return manifest


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('inputs', nargs='*', help='Colab URLs, Drive IDs, or .ipynb paths')
    ap.add_argument('-f', '--file', help='text file with one input per line')
    ap.add_argument('-o', '--out', default='notebooks', help='output directory')
    a = ap.parse_args()
    inputs = list(a.inputs)
    if a.file:
        inputs += [l.strip() for l in open(a.file, encoding='utf-8') if l.strip() and not l.startswith('#')]
    # a directory expands to every notebook inside it (non-recursive)
    expanded = []
    for s in inputs:
        if os.path.isdir(s):
            expanded += sorted(os.path.join(s, f) for f in os.listdir(s)
                               if f.lower().endswith('.ipynb') or '.ipynb' in f.lower())
        else:
            expanded.append(s)
    inputs = expanded
    if not inputs:
        ap.error('no inputs')
    ok = 0
    for s in inputs:
        try:
            kind, ref = resolve_source(s)
            slug = os.path.splitext(os.path.basename(ref))[0] if kind == 'file' else re.sub(r'[^A-Za-z0-9_-]', '_', ref)[-40:]
            out_dir = os.path.join(a.out, slug)
            os.makedirs(out_dir, exist_ok=True)
            dest = os.path.join(out_dir, 'notebook.ipynb')
            if kind == 'file':
                import shutil; shutil.copy(ref, dest)
            else:
                download(kind, ref, dest)
            m = convert(dest, out_dir, source=s)
            # rename folder to the notebook's real name when known
            nice = re.sub(r'[^\w.-]', '_', m['name']).strip('_')
            if kind != 'file' and nice and nice != slug and not os.path.exists(os.path.join(a.out, nice)):
                os.rename(out_dir, os.path.join(a.out, nice)); out_dir = os.path.join(a.out, nice)
            print(f'OK  {s}\n    -> {out_dir}  ({m["cells"]} cells, {len(m["images"])} images)')
            ok += 1
        except Exception as e:
            print(f'ERR {s}\n    {e}', file=sys.stderr)
    print(f'{ok}/{len(inputs)} converted')


if __name__ == '__main__':
    main()

```

## 7. שאלות פתוחות

- היכן `_agent_md` צריכה לשבת: בתוך תיקיית ה-Drive לצד המחברות (כפי שנעשה בניסוי) או בתוך ריפו הפרויקט. בתוך Drive נוח כי זה ליד המקור, אבל זה מסתנכרן חזרה ל-Drive ומופיע ב-Colab כתיקייה זרה.
- האם לשמור עותק של ה-ipynb המקורי בתוך תיקיית ההמרה (הסקריפט שומר `notebook.ipynb`; בניסוי הוסר כי המקור ממילא לצדו).
- האם להוסיף דילוג לפי mtime (סעיף 4.3) לפני השילוב או אחריו.
