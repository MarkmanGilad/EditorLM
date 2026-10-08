"""Browser-only account switching; never modifies assistant accounts or workspace files."""
import html
from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse, Response
from browser_routes import SESSION_COOKIE, form_fields
from browser_sessions import BrowserFault


def register_cloud_signout(app, sessions, origin, page):
    @app.get('/cloud/sign-out')
    def start(request: Request):
        if request.headers.get('sec-fetch-site') == 'cross-site':
            return Response(status_code=403)
        try:
            context = sessions.read(request.cookies.get(SESSION_COOKIE, ''))
        except BrowserFault as error:
            if error.code != 'browser_sign_in_required':
                raise
            return RedirectResponse('/sign-in', 303)
        he = getattr(context, 'locale', 'en') == 'he'
        form = ('<form id="cloud-sign-out" method="post" action="/cloud/sign-out">'
                '<input type="hidden" name="csrf" value="' + html.escape(context.csrf, quote=True) + '">'
                '<button type="submit">' + ('יציאה והחלפת משתמש' if he else 'Sign out and switch account') + '</button></form>'
                '<script src="/assets/cloud-sign-out.js" defer></script>')
        return page('יציאה מ־EditorLM' if he else 'Signing out of EditorLM',
                    'מסיימים את החיבור לחשבון…' if he else 'Ending your account session…',
                    locale='he' if he else 'en', form=form)

    @app.get('/assets/cloud-sign-out.js')
    def script():
        return Response("document.getElementById('cloud-sign-out')?.requestSubmit();", media_type='application/javascript')

    @app.post('/cloud/sign-out')
    async def finish(request: Request):
        fields = await form_fields(request, origin, {'csrf'})
        cookie = request.cookies.get(SESSION_COOKIE, '')
        context = sessions.read(cookie)
        await run_in_threadpool(sessions.sign_out, cookie, fields['csrf'])
        response = RedirectResponse('/sign-in?locale=' + ('he' if getattr(context, 'locale', 'en') == 'he' else 'en'), 303)
        response.delete_cookie(SESSION_COOKIE, path='/', secure=True, httponly=True, samesite='lax')
        return response
