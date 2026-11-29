"""Record an explicit per-provider choice in the authenticated account portal."""
from html import escape
from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault
from site_layout import account_shell


def register_transcription_consent(app, sessions, gateway, origin, page):
    if getattr(getattr(gateway, 'deployment', None), 'name', None) != 'credits-new-azure':
        return False

    async def context_for(request):
        if request.query_params: raise BrowserFault('request_not_allowed')
        return await run_in_threadpool(sessions.read, request.cookies.get(SESSION_COOKIE, ''))

    @app.get('/account/transcription-consent')
    async def agreement(request: Request):
        context = await context_for(request)
        def text(en, he): return he if context.locale=='he' else en
        title = text('Recording transcription', 'תמלול הקלטות')
        status = 200
        try:
            data = await run_in_threadpool(gateway._rpc,'get_editorlm_transcription_status',context.access_token,{})
            if data.get('balanceUnit') != 'microcredits': raise ValueError()
            content = '<p>'+text(
                'For each transcription you request, EditorLM sends the audio to the provider you select. The price is one credit per minute of audio, calculated by cumulative duration. EditorLM encrypts the result until the app confirms it was saved, for up to 72 hours.',
                'בכל בקשת תמלול, EditorLM שולחת את רצועת השמע לספק שבחרת. המחיר הוא קרדיט אחד לדקת שמע לפי המשך המצטבר. התוצאה נשמרת מוצפנת עד שהאפליקציה מאשרת את שמירתה, ולכל היותר 72 שעות.')+'</p>'
            for provider, label in [('openai','OpenAI'),('azure','Microsoft Azure Speech')]:
                offer = data['providers'][provider]
                content += '<h2>'+label+'</h2>'
                if offer.get('enabled') is not True or offer.get('microcreditsPerMinute')!='1000000':
                    content += '<p>'+text('Currently unavailable.', 'אינו זמין כרגע.')+'</p>'
                elif offer.get('consented') is True:
                    content += '<p>'+text('You have approved this provider.', 'אישרת שימוש בספק זה.')+'</p>'
                else:
                    content += '<form method="post" action="/account/transcription-consent">'
                    for key,value in dict(provider=provider, policy=offer['policy'], csrf=context.csrf).items():
                        content += f'<input type="hidden" name="{key}" value="{escape(value,quote=True)}">'
                    content += '<label><input type="checkbox" name="consent" value="yes" required> '+text(
                        f'I approve sending audio to {label} on the terms above.',f'אני מאשר/ת לשלוח שמע ל־{label} בתנאים המפורטים לעיל.')+'</label>'
                    content += '<button>'+text('Save approval','שמירת האישור')+'</button></form>'
        except (AccountFault, KeyError, ValueError, TypeError):
            content = '<p>'+text('Approval is temporarily unavailable.', 'לא ניתן לשמור אישור כרגע.')+'</p>'
            status = 503
        return page(title,'',locale=context.locale,form=content,status=status,nav=account_shell(context,None))

    @app.post('/account/transcription-consent')
    async def accept(request: Request):
        fields = await form_fields(request,origin,{'csrf','provider','policy','consent'})
        context = await context_for(request)
        if not sessions.csrf_matches(context,fields['csrf']) or fields['consent']!='yes' or fields['provider'] not in ('openai','azure'):
            raise BrowserFault('request_not_allowed')
        try:
            result = await run_in_threadpool(gateway._rpc,'accept_editorlm_transcription_consent',context.access_token,
                                             dict(p_provider=fields['provider'],p_policy=fields['policy']))
        except AccountFault:
            return page('Transcription' if context.locale!='he' else 'תמלול','',locale=context.locale,status=409,
                        form='<p><a href="/account/transcription-consent">'+(
                            'נא לבדוק מחדש את מצב האישור' if context.locale=='he' else 'Review your current approval')+'</a></p>',
                        nav=account_shell(context,None))
        if result.get('accepted') is not True or result.get('policy')!=fields['policy'] or result.get('provider')!=fields['provider']:
            raise BrowserFault('request_not_allowed')
        return RedirectResponse('/account/transcription-consent',303)
    return True
