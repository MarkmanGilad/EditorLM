"""Explicit current-account OCR agreement; no document upload or credit grant."""
from copy import deepcopy
import html
import json
import os
import re
from uuid import uuid4

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from legal_documents import credit_document_ready
from legal_routes import LEGAL_FILES
from ocr_billing import identifier
from site_layout import account_shell


class OcrConsent:
    def __init__(self, billing, origin, legal):
        self.gateway = billing.gateway
        self.deployment = billing.services.deployment_id
        self.origin, self.legal = origin, deepcopy(legal)
        services = {item[1] for item in billing.services.credentials}
        if (len(services) != 1 or self.gateway is None or self.gateway.ledger_unit != 'microcredits'
                or self.deployment != f'credits-new-azure:{self.gateway.deployment.project_ref}:{origin}'
                or self.gateway.deployment.name != 'credits-new-azure'):
            raise ValueError('ocr_consent_configuration_invalid')
        self.service = next(iter(services))
        for kind in ('terms', 'privacy'):
            item = self.legal.get(kind, {})
            if (not credit_document_ready(item) or item['version'] not in LEGAL_FILES
                    or item['url'] != origin + '/legal/' + item['version']):
                raise ValueError('ocr_consent_configuration_invalid')

    def call(self, token, fields=None):
        body = dict(p_service=self.service, p_deployment=self.deployment)
        name = 'get_editorlm_ocr_consent'
        if fields is not None:
            identifier(fields['action_id'])
            if not re.fullmatch(r'[1-9][0-9]{0,8}', fields['revision']):
                raise BrowserFault('request_not_allowed')
            body.update(p_action=fields['action_id'], p_revision=int(fields['revision']),
                        p_terms=fields['terms'], p_privacy=fields['privacy'])
            name = 'accept_editorlm_ocr_consent'
        value = self.gateway._rpc(name, token, body)
        expected = {'schema_version', 'service_id', 'deployment_id', 'policy_revision', 'region', 'terms_version', 'privacy_version', 'accepted'}
        if (not isinstance(value, dict) or set(value) != expected or type(value['schema_version']) is not int
                or value['schema_version'] != 1 or value['service_id'] != self.service or value['deployment_id'] != self.deployment
                or type(value['policy_revision']) is not int or not 1 <= value['policy_revision'] <= 999999999
                or type(value['accepted']) is not bool or not isinstance(value['region'], str)
                or not re.fullmatch(r'[a-z][a-z0-9-]{0,63}', value['region'])
                or value['terms_version'] != self.legal['terms']['version'] or value['privacy_version'] != self.legal['privacy']['version']):
            raise AccountFault('ocr_consent_unavailable')
        return value

    @staticmethod
    def matches_review(policy, fields):
        return (str(policy['policy_revision']), policy['terms_version'], policy['privacy_version']) == (
            fields['revision'], fields['terms'], fields['privacy'])


def ocr_review_form(service, value, csrf, he, *, action=None, connection=None):
    def text(en, hebrew): return hebrew if he else en
    def esc(value): return html.escape(str(value), quote=True)
    content = '<p>' + text('To recognize text in scanned pages, EditorLM sends the selected page images to Microsoft Azure Document Intelligence for OCR.',
        'כדי לזהות טקסט בעמודים סרוקים, EditorLM שולח את תמונות העמודים שנבחרו לעיבוד OCR ב־Microsoft Azure Document Intelligence.') + '</p>'
    content += '<p>' + text('Processing region: ', 'אזור העיבוד: ') + esc(value['region']) + '</p>'
    content += '<p>' + text('Original files remain in your workspace. OCR usage is charged at your account’s OCR rate. This approval does not itself upload a document or create a charge.',
        'הקבצים המקוריים נשארים בסביבת העבודה שלך. השימוש ב־OCR מחויב לפי תעריף ה־OCR בחשבון. האישור עצמו אינו מעלה מסמך ואינו יוצר חיוב.') + '</p>'
    content += '<p><a href="' + esc(service.legal['terms']['url']) + '">' + text('Terms', 'תנאי השימוש') + '</a> · <a href="' + esc(service.legal['privacy']['url']) + '">' + text('Privacy', 'מדיניות הפרטיות') + '</a></p>'
    fields = dict(csrf=csrf, action_id=action or str(uuid4()), revision=value['policy_revision'],
                  terms=value['terms_version'], privacy=value['privacy_version'])
    if connection is not None:
        fields['connect'] = connection
    path = '/auth/connect/confirm' if connection is not None else '/account/ocr-consent'
    content += f'<form method="post" action="{path}">'
    content += ''.join(f'<input type="hidden" name="{key}" value="{esc(val)}">' for key, val in fields.items())
    if connection is not None:
        content += '<button name="consent" value="yes">' + text('Approve OCR and connect', 'אישור עיבוד OCR וחיבור החשבון') + '</button>'
    else:
        content += '<label><input type="checkbox" name="consent" value="yes" required> ' + text(
            'I have read the terms and privacy policy and approve sending pages for OCR as described above.',
            'קראתי את תנאי השימוש ואת מדיניות הפרטיות, ואני מאשר/ת לשלוח עמודים לעיבוד OCR כמתואר לעיל.') + '</label>'
        content += '<button>' + text('Approve OCR', 'אישור עיבוד OCR') + '</button>'
    return content + '</form>'


def register_ocr_consent_routes(app, sessions, gateway, origin, page, billing, legal):
    if billing is None:
        return None
    try:
        versions = os.environ.get('EDITORLM_OCR_LEGAL_VERSIONS')
        if versions is not None:
            pair = json.loads(versions)
            if not isinstance(pair, dict) or set(pair) != {'terms', 'privacy'}:
                raise ValueError('ocr_consent_configuration_invalid')
            legal = {kind: dict(version=version, url=origin + '/legal/' + version, balance_unit='microcredits')
                     for kind, version in pair.items()}
        service = OcrConsent(billing, origin, legal)
    except (ValueError, KeyError, AttributeError, TypeError):
        service = None  # A missing consent configuration must not break login.

    def render(context, value=None, *, action=None, issue=None, status=200):
        he = context.locale == 'he'
        def text(en, hebrew): return hebrew if he else en
        content = ''
        if issue:
            content += '<p role="alert">' + text('The agreement could not be confirmed. Review the current details before retrying.',
                'לא ניתן לאמת שהאישור נשמר. יש לבדוק את הפרטים העדכניים לפני ניסיון נוסף.') + '</p>'
        if value and value['accepted']:
            content += '<p role="status">' + text('OCR approval is recorded for your account.', 'האישור לעיבוד OCR רשום בחשבון שלך.') + '</p>'
        elif value:
            content += ocr_review_form(service, value, context.csrf, he, action=action)
        else:
            content += '<p>' + text('OCR approval is temporarily unavailable. No approval was recorded by this page.',
                'מסך אישור ה־OCR אינו זמין כרגע. דף זה לא רשם הסכמה.') + '</p>'
        content += '<p><a href="/account">' + text('Back to My Account', 'חזרה לחשבון שלי') + '</a></p>'
        return page(text('Approve OCR processing', 'אישור עיבוד OCR'), '', locale=context.locale,
                    form=content, status=status, nav=account_shell(context, None))

    @app.get('/account/ocr-consent')
    async def index(request: Request):
        if request.query_params: raise BrowserFault('request_not_allowed')
        context = await run_in_threadpool(sessions.read, request.cookies.get(SESSION_COOKIE, ''))
        if service is None: return render(context, status=503)
        try: return render(context, await run_in_threadpool(service.call, context.access_token))
        except AccountFault: return render(context, status=503)

    @app.post('/account/ocr-consent')
    async def accept(request: Request):
        if request.query_params: raise BrowserFault('request_not_allowed')
        fields = await form_fields(request, origin, {'csrf','action_id','revision','terms','privacy','consent'})
        context = await run_in_threadpool(sessions.read, request.cookies.get(SESSION_COOKIE, ''))
        if not sessions.csrf_matches(context, fields['csrf']) or fields['consent'] != 'yes':
            raise BrowserFault('request_not_allowed')
        try: identifier(fields['action_id'])
        except (ValueError, TypeError): raise BrowserFault('request_not_allowed') from None
        if service is None: return render(context, status=503)
        current = None
        try:
            current = await run_in_threadpool(service.call, context.access_token)
            if not service.matches_review(current, fields):
                return render(context, current, issue=True, status=409)
            result = await run_in_threadpool(service.call, context.access_token, fields)
            if not result['accepted']: return render(context, result, issue=True, status=409)
            return RedirectResponse('/account/ocr-consent', 303)
        except AccountFault:
            # Preserve the action ID and reviewed policy on uncertain submission.
            return render(context, current, action=fields['action_id'], issue=True, status=503)
    return service
