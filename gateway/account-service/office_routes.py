"""Opt-in OneDrive routes, independent of billing and trial provisioning."""
import html
import logging
from pathlib import Path

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import JSONResponse, RedirectResponse, Response
from pydantic import BaseModel, ConfigDict, Field

from browser_routes import SESSION_COOKIE, bearer, form_fields
from browser_sessions import BrowserFault
from office_provider import OfficeFault


class CopyRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    source: str = Field(pattern=r'^[a-f0-9]{64}$')
    operation: str = Field(pattern=r'^[a-f0-9]{64}$')
    extension: str = Field(pattern=r'^\.(docx|xlsx|pptx)$')
    size: int = Field(ge=1, le=20 * 1024 * 1024)
    revision: str = Field(pattern=r'^[a-f0-9]{64}$')
    connectionId: str = Field(pattern=r'^[a-f0-9]{32}$')


class OpenRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    copyId: str = Field(pattern=r'^[a-f0-9]{64}$')


class LookupRequest(BaseModel):
    model_config = ConfigDict(extra='forbid', strict=True)
    source: str = Field(pattern=r'^[a-f0-9]{64}$')


def register_office_routes(app, service, sessions, auth, origin, page, gateway):
    if service is None:
        return

    @app.exception_handler(OfficeFault)
    async def office_fault(request, error):
        if request.url.path.startswith('/api/'):
            return JSONResponse({'error': error.code}, error.status)
        return page('Office connection could not finish',
                    'Return to the editor and select Edit in Office to retry the Microsoft connection. Your files have not been removed.',
                    status=error.status, form='<p>' + error.code + '</p><a href="/account/office">Office connection</a>')

    def api_user(request):
        token = bearer(request)
        user = auth.verified_user(token)['id']
        service.require_user(user)
        active(token)
        return user

    def active(token):
        # Existing account lifecycle only: no billing-v2, plan or token balance dependency.
        if gateway is None or gateway.overview(token)['status'] != 'active':
            raise OfficeFault('office_account_inactive', 403)

    def browser(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        service.require_user(context.user_id)
        return context

    @app.get('/api/office/status')
    def status(request: Request):
        return service.status(api_user(request))

    @app.post('/api/office/lookup')
    def lookup(body: LookupRequest, request: Request):
        return service.lookup(api_user(request), body.source)

    @app.post('/api/office/copies')
    def prepare(body: CopyRequest, request: Request):
        return service.prepare(api_user(request), body.source, body.operation, body.extension, body.size, body.revision, body.connectionId)

    @app.post('/api/office/open')
    def open_copy(body: OpenRequest, request: Request):
        return service.open(api_user(request), body.copyId)

    @app.get('/account/office')
    def account(request: Request):
        context = browser(request)
        status = service.status(context.user_id)
        he = context.locale == 'he'
        content = '<p>' + html.escape(status['label']) + '</p>' if status['connected'] else ''
        buttons = [('connect', 'חיבור / החלפת חשבון Microsoft' if he else 'Connect / replace Microsoft account')]
        if status['connected']:
            buttons.append(('disconnect', 'ניתוק' if he else 'Disconnect'))
        for action, label in buttons:
            content += (f'<form method="post" action="/account/office/{action}"><input type="hidden" name="csrf" '
                        f'value="{html.escape(context.csrf, quote=True)}"><button>{label}</button></form>')
        content += '<p><a href="/account">' + ('החשבון שלי' if he else 'My Account') + '</a></p>'
        return page('עריכה ב־Office' if he else 'Edit in Office',
                    ('העריכה והשמירה הן בעותק ב־OneDrive שלך. אין סנכרון אוטומטי לפרויקט. '
                     'להחזרת שינויים: הורד מ־Office והעלה לתיקיית work בפרויקט. '
                     'החלפת חשבון או ניתוק אינם מוחקים את העותקים ב־OneDrive. רישוי ונפח אחסון באחריותך.' if he else
                     'Editing and autosave use a copy in your OneDrive. There is no automatic project sync. '
                     'To return changes, download from Office and upload to the project work folder. '
                     'Replacing or disconnecting your account keeps OneDrive copies. You provide the Microsoft license and storage.'),
                    locale=context.locale, form=content)

    async def confirmed(request):
        context = await run_in_threadpool(browser, request)
        fields = await form_fields(request, origin, {'csrf'})
        if not sessions.csrf_matches(context, fields['csrf']):
            raise BrowserFault('request_not_allowed')
        return context

    @app.get('/assets/office-connect.js')
    def connect_script():
        return Response(Path(__file__).with_name('office-connect.js').read_text(encoding='utf-8'),
                        media_type='text/javascript')

    @app.get('/account/office/connect')
    def connect_start(request: Request):
        context = browser(request)
        active(context.access_token)
        # The account-bound native browser handoff lands here, bypassing the dashboard.
        # The mutation remains a same-origin POST protected by the session CSRF token.
        return page('Connecting to Microsoft', 'Continue with your Microsoft account.',
                    form=('<form data-office-connect method="post" action="/account/office/connect">'
                          '<input type="hidden" name="csrf" value="' + html.escape(context.csrf, quote=True) + '">'
                          '<button>Continue to Microsoft</button></form>'
                          '<script src="/assets/office-connect.js" defer></script>'))

    @app.post('/account/office/connect')
    async def connect(request: Request):
        context = await confirmed(request)
        await run_in_threadpool(active, context.access_token)
        url = await run_in_threadpool(service.begin, context.user_id, request.cookies.get(SESSION_COOKIE, ''))
        # Chromium applies form-action to POST redirects too. Finish the protected
        # form on our origin, then navigate normally instead of relaxing site CSP.
        return page('Connecting to Microsoft', 'Choose your Microsoft account to connect Office.',
                    form=('<a data-office-authorize href="' + html.escape(url, quote=True) + '">Continue to Microsoft</a>'
                          '<script src="/assets/office-connect.js" defer></script>'))

    @app.get('/office/callback')
    def callback(request: Request):
        context = browser(request)
        active(context.access_token)
        params = request.query_params
        if (len(str(params)) > 8192 or set(params) - {'state', 'code', 'session_state', 'client_info', 'error', 'error_description', 'error_uri'}
                or any(len(params.getlist(key)) != 1 for key in params)):
            logging.getLogger(__name__).warning('office_callback_parameters_rejected')
            raise OfficeFault('office_connection_rejected', 400)
        service.complete(context.user_id, request.cookies.get(SESSION_COOKIE, ''), dict(params))
        return RedirectResponse('/account/office', 303)

    @app.post('/account/office/disconnect')
    async def disconnect(request: Request):
        context = await confirmed(request)
        await run_in_threadpool(service.disconnect, context.user_id)
        return RedirectResponse('/account/office', 303)

    def handoff_connect(cookie):
        # Only the one-use, same-account browser handoff invokes this shortcut.
        context = sessions.read(cookie)
        service.require_user(context.user_id)
        active(context.access_token)
        return service.begin(context.user_id, cookie)

    return handoff_connect
