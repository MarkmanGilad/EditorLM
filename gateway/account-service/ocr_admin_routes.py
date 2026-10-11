"""OCR investigation in the existing account session and MFA UI."""
import time
from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from admin_routes import hidden
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from ocr_admin_views import overview, confirmation, identifier, digest
from ocr_operator_client import OcrOperatorFault
from site_layout import admin_shell, text


def register_ocr_admin_routes(app,sessions,gateway,origin,page,client):
    if getattr(gateway,'ledger_unit',None) != 'microcredits': return

    def identity(request):
        context = sessions.read(request.cookies.get(SESSION_COOKIE,''))
        return context,gateway.admin_context(context.access_token)

    def render(context,body,status=200):
        return page(text(context,'OCR investigation','בירור OCR'),'',locale=context.locale,
            form=body,status=status,wide=True,nav=admin_shell(context,None))

    def unavailable(context):
        return render(context,overview(context,issue='unavailable'),503)

    @app.get('/admin/ocr')
    async def index(request:Request):
        context,mfa = await run_in_threadpool(identity,request)
        if mfa: return RedirectResponse('/admin/mfa',303)
        if request.query_params: raise BrowserFault('request_not_allowed')
        return render(context,overview(context)) if client else unavailable(context)

    async def act(request,action,allowed):
        fields = await form_fields(request,origin,allowed | {'csrf'})
        context,mfa = await run_in_threadpool(identity,request)
        if not sessions.csrf_matches(context,fields['csrf']): raise BrowserFault('request_not_allowed')
        if mfa: return RedirectResponse('/admin/mfa',303)
        if client is None: return unavailable(context)
        payload = {key:fields[key] for key in allowed}
        try:
            for key in ('job_id','preview_id'):
                if key in payload: identifier(payload[key])
            if action == 'preview':
                if payload['evidence_verified'] != 'yes': raise ValueError()
                payload['evidence_verified'] = True
                payload['provider_id'] = payload['provider_id'] or None
            if action == 'apply':
                if payload.pop('confirmed') != 'yes': raise ValueError()
                digest(payload['confirmed_digest'])
        except ValueError: raise BrowserFault('request_not_allowed') from None
        saved = None
        try:
            if action == 'apply':
                saved = await run_in_threadpool(client.call,'receipt',context,{'preview_id':payload['preview_id']})
                if saved['digest'] != payload['confirmed_digest']: raise BrowserFault('request_not_allowed')
            result = await run_in_threadpool(client.call,action,context,payload)
            if action == 'lookup': return render(context,overview(context,result))
            if action == 'apply':
                result = await run_in_threadpool(client.call,'receipt',context,{'preview_id':payload['preview_id']})
            return render(context,confirmation(context,result,now=time.time()))
        except OcrOperatorFault:
            if action == 'apply' and saved is not None:
                return render(context,confirmation(context,saved,now=time.time(),uncertain=True),503)
            return unavailable(context)

    @app.post('/admin/ocr/lookup')
    async def lookup(request:Request): return await act(request,'lookup',{'job_id'})
    @app.post('/admin/ocr/preview')
    async def preview(request:Request): return await act(request,'preview',{'job_id','decision','provider_id','evidence_sha256','evidence_verified'})
    @app.post('/admin/ocr/apply')
    async def apply(request:Request): return await act(request,'apply',{'preview_id','confirmed_digest','confirmed'})
    @app.post('/admin/ocr/receipt')
    async def receipt(request:Request): return await act(request,'receipt',{'preview_id'})
