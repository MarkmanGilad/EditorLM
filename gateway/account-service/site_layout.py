"""Shared header navigation, signed-in identity and card helpers for account and administrator pages.

Every helper returns escaped HTML fragments only; no browser credential or secret enters the markup
beyond the CSRF token that the existing sign-out form already requires.
"""
from __future__ import annotations

import html

from fastapi.responses import HTMLResponse
from brand import logo

ADMIN_LINKS = (
    ("/admin", "Overview", "סקירה"),
    ("/admin/users", "Users", "משתמשים"),
    ("/admin/plans", "Plans and trials", "תוכניות וניסיון"),
    ("/admin/offers", "Invitations and groups", "הזמנות וקבוצות"),
    ("/admin/requests", "Access requests", "בקשות גישה"),
    ("/admin/transfers", "Project transfers", "העברות פרויקטים"),
)
ACCOUNT_LINKS = (
    ("/account", "My Account", "החשבון שלי"),
    ("/account/usage", "Embedding usage", "שימוש בהטמעה"),
    ("/account/transfers", "Project transfers", "העברות פרויקטים"),
)
ADMINISTRATION_LINK = ("/admin", "Administration", "ניהול")


def escaped(value) -> str:
    return html.escape(str(value), quote=True)


def text(context, en: str, he: str) -> str:
    return he if getattr(context, "locale", "en") == "he" else en


def identity_chip(context, *, role: str = "") -> str:
    """Signed-in email with a sign-out control; shown on every page that has a browser session."""
    email = getattr(context, "email", "") or ""
    initial = escaped(email[:1].upper() or "?")
    caption = f'<span class="account-caption">{escaped(role)}</span>' if role else ""
    return (f'<div class="site-account"><span class="account-avatar" aria-hidden="true">{initial}</span>'
            f'<div class="site-identity">{caption}<bdi>{escaped(email)}</bdi></div>'
            f'<form method="post" action="/account/sign-out"><input type="hidden" name="csrf" value="{escaped(context.csrf)}">'
            f'<button class="secondary small">{text(context, "Sign out", "יציאה")}</button></form></div>')


def site_nav(context, active: str | None, links=(), *, label: str = "") -> str:
    items = "".join(f'<a href="{href}"{" aria-current=\"page\"" if href == active else ""}>{text(context, en, he)}</a>'
                    for href, en, he in links)
    nav = f'<nav class="site-nav" aria-label="{escaped(label)}">{items}</nav>' if items else ""
    return nav


def admin_shell(context, active: str | None) -> str:
    return (site_nav(context, active, ADMIN_LINKS, label=text(context, "Administration", "ניהול"))
            + identity_chip(context, role=text(context, "Administrator", "מנהל")))


def account_shell(context, active: str | None, *, administrator: bool = False) -> str:
    links = ACCOUNT_LINKS + ((ADMINISTRATION_LINK,) if administrator else ())
    return site_nav(context, active, links, label=text(context, "Account", "חשבון")) + identity_chip(context)


def card(body: str, *, title: str = "", intro: str = "", actions: str = "", classes: str = "") -> str:
    head = ""
    if title or actions:
        head = ('<div class="card-head">' + (f'<h2>{title}</h2>' if title else "") + (f'<div class="card-actions">{actions}</div>' if actions else "") + '</div>')
    if intro:
        head += f'<p class="card-intro">{intro}</p>'
    return f'<section class="card{" " + classes if classes else ""}">{head}{body}</section>'


def pill(label: str, tone: str = "info") -> str:
    return f'<span class="pill {tone}">{label}</span>'


def stat_tiles(items, *, classes: str = "") -> str:
    """items: iterable of (label, value_html[, extra_class]) rendered as the shared balance tiles."""
    content = f'<dl class="balances{" " + classes if classes else ""}">'
    for item in items:
        label, value = item[0], item[1]
        extra = f' class="{item[2]}"' if len(item) > 2 and item[2] else ""
        content += f'<div{extra}><dt>{label}</dt><dd dir="ltr">{value}</dd></div>'
    return content + "</dl>"


def empty_state(message: str) -> str:
    return f'<p class="empty" role="status">{message}</p>'


def entity_header(email: str | None, identifier: str, *, pills: str = "", meta: str = "", actions: str = "") -> str:
    """Prominent account identity block: avatar, email, pills and the account identifier."""
    name = escaped(email) if email else escaped(identifier)
    initial = escaped((email or "?")[:1].upper())
    body = (f'<div class="entity"><span class="account-avatar large" aria-hidden="true">{initial}</span><div class="entity-body">'
            f'<div class="entity-title"><h2 dir="auto"><bdi>{name}</bdi></h2>{pills}</div>'
            f'<p class="small mono" dir="ltr">{escaped(identifier)}</p>{meta}</div>'
            + (f'<div class="entity-actions">{actions}</div>' if actions else "") + '</div>')
    return body


def page(title: str, message: str, *, locale="en", form: str = "", status=200, wide=False, nav: str = "", eyebrow: str = "") -> HTMLResponse:
    """Render one account page. `nav` is trusted header markup from site_layout; `wide` renders a
    dashboard canvas of cards instead of the single narrow card used by sign-in and status pages."""
    language, direction = ("he", "rtl") if locale == "he" else ("en", "ltr")
    head = (f'<p class="eyebrow">{html.escape(eyebrow)}</p>' if eyebrow else "") + f'<h1>{html.escape(title)}</h1>'
    if message:
        head += f'\n<p class="lead">{html.escape(message)}</p>'
    content = f"""<!doctype html><html lang="{language}" dir="{direction}"><head>
<meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(title)} · EditorLM</title><link rel="stylesheet" href="/assets/account.css"></head>
<body><header class="site-header">{logo("/")}{nav}</header>
<main{' class="wide"' if wide else ''}><div class="page-head">{head}</div>{form}</main></body></html>"""
    return HTMLResponse(content, status_code=status)
