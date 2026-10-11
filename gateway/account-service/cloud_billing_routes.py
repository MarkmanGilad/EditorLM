"""Current environment status; refreshing never opens or stops the editor."""
from html import escape
from datetime import datetime,timedelta,timezone
from fastapi import Request
from fastapi.concurrency import run_in_threadpool

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from cloud_billing_status import read_status,request_stop
from browser_routes import form_fields
from credit_values import credit_units,format_credit_units

POWER={
    'running':('The environment is running.','הסביבה פועלת.'),
    'deallocated':('The environment is stopped and compute has been released.','הסביבה כבויה ומשאבי החישוב שוחררו.'),
    'absent':('No running machine was found for this environment. This does not mean your documents were deleted.',
              'לא נמצאה מכונה פועלת לסביבה זו. אין בכך קביעה שהמסמכים נמחקו.'),
    'not-created':('No environment has been created for this account.','טרם הוקמה סביבה לחשבון זה.'),
    'unknown':('The current machine state could not be verified. A stop is not confirmed.',
               'לא ניתן לאמת כרגע את מצב המכונה. אין אישור שהיא כבויה.')}
OPERATION={
    'starting':('The environment is being prepared.','הסביבה בתהליך הכנה.'),
    'stopping':('Safe shutdown is in progress; compute release is not yet confirmed.','כיבוי בטוח בתהליך; שחרור החישוב עדיין לא אושר.'),
    'archiving':('Machine archival is in progress.','ארכוב המכונה בתהליך.'),
    'restoring':('The environment is being restored.','הסביבה בהקמה מחדש.'),
    'changing':('A resource change is in progress.','שינוי משאבים בתהליך.'),
    'closing':('Account environment closure is in progress.','סגירת סביבת החשבון בתהליך.'),
    'unknown':('An environment operation needs verification.','פעולה בסביבה ממתינה לאימות.')}
BLOCKER={
    'operation':('Shutdown waits for the current environment operation.','הכיבוי ממתין לסיום הפעולה הנוכחית בסביבה.'),
    'editor':('Editor activity or the remaining inactivity warning period prevents automatic shutdown.',
              'פעילות בעורך או יתרת חלון ההתראה על חוסר פעילות מונעות כיבוי אוטומטי.'),
    'background':('Background work prevents shutdown. It must finish safely first.',
                  'עבודת רקע מונעת כיבוי. יש לאפשר לה להסתיים בבטחה.'),
    'none':('The last workload check found no blocker. Shutdown still requires fresh checks and saved edits.',
            'בבדיקת הפעילות האחרונה לא נמצא חסם. כיבוי עדיין מחייב בדיקה חוזרת ושמירת עריכות.'),
    'unknown':('Current editor and background activity has not been verified here; this page cannot confirm that shutdown is safe.',
               'פעילות העורך והרקע הנוכחית טרם אומתה כאן; עמוד זה אינו מאשר שכיבוי בטוח כעת.')}


def register_billing_status_route(app,context_for,configuration,page,gateway,*,sessions,origin):
    deployment=configuration.deployment
    if deployment is None or deployment.name!='credits-new-azure':return

    @app.get('/cloud/status')
    def status(request:Request):
        context=context_for(request);he=context.locale=='he'
        def text(en,hebrew):return hebrew if he else en
        value=None
        try:value=read_status(context.access_token,context.user_id,deployment=deployment)
        except AccountFault as error:
            if error.code=='request_not_allowed':raise BrowserFault('request_not_allowed') from None
        message=POWER[value['power'] if value else 'unknown'][int(he)];body=''
        try:
            overview=gateway.billing(context.access_token)['overview']
            amount=format_credit_units(overview['available_credit_units'])
            body+='<p>'+text('Available credits: ','קרדיטים זמינים: ')+'<bdi>'+escape(amount)+'</bdi></p>'
        except (AccountFault,ValueError,KeyError,TypeError):
            body+='<p>'+text('The balance is currently unavailable. It is not shown as zero.','היתרה אינה זמינה כרגע. היא אינה מוצגת כאפס.')+'</p>'
        if value:
            observed=datetime(1970,1,1,tzinfo=timezone.utc)+timedelta(microseconds=credit_units(value['observedAtUs']))
            body+='<p>'+text('Last checked: ','נבדק לאחרונה: ')+'<bdi>'+observed.strftime('%Y-%m-%d %H:%M:%S UTC')+'</bdi></p>'
            if value['chargeMode']=='reserved':
                amount=format_credit_units(credit_units(value['hourlyCreditUnits']))
                body+='<p>'+text('Rate for the current reserved hour: ','תעריף השעה השמורה הנוכחית: ')+'<bdi>'+escape(amount)+'</bdi>'+text(' credits per hour.',' קרדיטים לשעה.')+'</p>'
                body+='<p>'+text('The next reserved hour uses the applicable price at that time.','השמירה הבאה תהיה לפי המחיר שיחול במועדה.')+'</p>'
            elif value['chargeMode']=='operator-covered':
                body+='<p>'+text('The last verified reservation has ended. Additional completion time is covered by EditorLM and does not create a debt.',
                    'השמירה המאומתת האחרונה הסתיימה. זמן ההשלמה הנוסף הוא על חשבון EditorLM ואינו יוצר חוב.')+'</p>'
            elif value['power']=='running':
                body+='<p>'+text('The current hourly rate is unavailable.','תעריף השעה הנוכחית אינו זמין.')+'</p>'
            if value['funding']=='grace' or value['fundingReason']=='account_service_unavailable':
                body+='<p>'+text('The account service cannot currently confirm continued funding. Existing work follows the safe completion policy.',
                    'שירות החשבונות אינו יכול לאמת כרגע את המשך המימון. עבודה קיימת ממשיכה לפי מדיניות ההשלמה הבטוחה.')+'</p>'
            elif value['fundingReason']=='funding_denied':
                body+='<p>'+text('Continued funding was not approved. The environment must finish existing work safely before shutdown.',
                    'המשך המימון לא אושר. הסביבה צריכה להשלים את העבודה הקיימת בבטחה לפני כיבוי.')+'</p>'
            if value['operation']!='none':body+='<p>'+OPERATION[value['operation']][int(he)]+'</p>'
            if value['power']=='running':
                body+='<p>'+BLOCKER[value['stopBlocker']][int(he)]+'</p>'
                if value['workloadObservedAtUs'] is not None:
                    checked=datetime(1970,1,1,tzinfo=timezone.utc)+timedelta(microseconds=credit_units(value['workloadObservedAtUs']))
                    body+='<p>'+text('Workload checked: ','הפעילות נבדקה: ')+'<bdi>'+checked.strftime('%Y-%m-%d %H:%M:%S UTC')+'</bdi></p>'
                if value['operation']=='none':
                    body+='<form method="post" action="/cloud/stop"><input type="hidden" name="csrf" value="'+escape(context.csrf,quote=True)+'">'
                    body+='<p>'+text('Save edits and disconnect the editor. Active or unverified background work will prevent shutdown.',
                        'שמירת עריכות וניתוק העורך. עבודת רקע פעילה או לא מאומתת תמנע כיבוי.')+'</p>'
                    body+='<button type="submit">'+text('Shut down environment','כבה את הסביבה')+'</button></form>'
        body+='<p><a href="/cloud/status">'+text('Refresh status','רענון מצב')+'</a></p>'
        body+='<p><a href="/account">'+text('My Account','החשבון שלי')+'</a></p>'
        response=page(text('Environment status','מצב הסביבה'),message,locale=context.locale,form=body)
        response.headers['Cache-Control']='no-store'
        if value and value['power']=='running':response.headers['Refresh']='15'
        return response

    @app.post('/cloud/stop')
    async def stop(request:Request):
        fields=await form_fields(request,origin,{'csrf'})
        context=await run_in_threadpool(context_for,request)
        if not sessions.csrf_matches(context,fields['csrf']):raise BrowserFault('request_not_allowed')
        he=context.locale=='he'
        try:action=await run_in_threadpool(request_stop,context.access_token,context.user_id,deployment=deployment)
        except AccountFault as error:
            if error.code=='request_not_allowed':raise BrowserFault('request_not_allowed') from None
            action='unknown'
        messages={
            'accepted':('Shutdown requested. Edits must be saved and all work checked before compute can stop. Check status for confirmation.',
                        'בקשת הכיבוי התקבלה. לפני הכיבוי תתבצע שמירה ובדיקה של כל העבודה. יש לבדוק את המצב לקבלת אישור כיבוי.'),
            'busy':('Another environment operation is in progress. No additional shutdown was queued. Check status before retrying.',
                    'פעולה אחרת בסביבה מתבצעת כעת. לא נוספה בקשת כיבוי להמתנה. יש לבדוק את המצב לפני ניסיון נוסף.'),
            'unavailable':('A shutdown attempt could not start. Check the current environment status.',
                           'לא ניתן להתחיל ניסיון כיבוי. יש לבדוק את מצב הסביבה הנוכחי.'),
            'unknown':('The shutdown request could not be confirmed. Check status before retrying.',
                       'לא ניתן לאמת את תוצאת בקשת הכיבוי. יש לבדוק את המצב לפני ניסיון נוסף.')}
        response=page('כיבוי הסביבה' if he else 'Environment shutdown',messages[action][int(he)],locale=context.locale,
                      form='<p><a href="/cloud/status">'+('בדיקת מצב הסביבה' if he else 'Check environment status')+'</a></p>')
        response.headers['Cache-Control']='no-store'
        response.headers['Refresh']='5;url=/cloud/status'
        return response
