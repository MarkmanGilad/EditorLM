"""Shared EditorLM brand markup for public and account pages (inline SVG; the CSP allows no external images)."""

LOGO_MARK = """<svg class="logo-mark" viewBox="0 0 64 64" aria-hidden="true" focusable="false">
<defs><linearGradient id="lm-sheet" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#4f8df7"/><stop offset="1" stop-color="#1e3a8a"/></linearGradient>
<linearGradient id="lm-pen" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#b8771c"/><stop offset="1" stop-color="#eab04a"/></linearGradient></defs>
<rect x="7" y="9" width="34" height="44" rx="6" fill="url(#lm-sheet)" transform="rotate(-9 24 31)"/>
<path d="M18 8h22l12 12v32a5 5 0 0 1-5 5H18a5 5 0 0 1-5-5V13a5 5 0 0 1 5-5z" fill="#fff" stroke="#c9d8f6" stroke-width="1.5"/>
<path d="M40 8v8a4 4 0 0 0 4 4h8z" fill="#2a5bd7"/>
<g stroke="#9db8ee" stroke-width="2.6" stroke-linecap="round"><path d="M20 22h14"/><path d="M20 29h22"/><path d="M20 36h18"/><path d="M20 43h11"/></g>
<path d="M33 50l18-21 4 3.5-18 21-5.6 1.6z" fill="url(#lm-pen)"/>
<path d="M14 55c8-2 14-7 19-6s9 3 19 1" fill="none" stroke="#38bdf8" stroke-width="2" stroke-linecap="round"/>
</svg>"""

WORDMARK = '<span class="wordmark" dir="ltr"><span class="wm-editor">Editor</span><span class="wm-lm">LM</span></span>'


def logo(href: str = "/", label: str = "EditorLM") -> str:
    return f'<a class="logo" href="{href}" aria-label="{label}">{LOGO_MARK}{WORDMARK}</a>'
