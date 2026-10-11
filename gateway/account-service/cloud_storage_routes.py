"""Storage status never starts, stops or resizes an environment."""
from fastapi import Request

from account_gateway import AccountFault
from browser_sessions import BrowserFault
from cloud_storage_status import read_status

MESSAGES={
    'not-created':('Storage setup is not yet confirmed. Open the editor to continue setup.',
        'הקמת סביבת האחסון טרם אושרה. פתח את העורך כדי להמשיך בהקמה.'),
    'restart-required':('Your quota is larger than the current disk. The expansion will be applied at the next start after a safe shutdown.',
        'המכסה שלך גדולה מהדיסק הנוכחי. ההרחבה תתבצע בהפעלה הבאה לאחר כיבוי בטוח.'),
    'expanding':('The disk expansion request is being processed or its outcome is being checked. Do not purchase the same expansion again.',
        'בקשת הרחבת הדיסק מתבצעת או שתוצאתה בבדיקה. אין צורך לרכוש שוב את אותה הרחבה.'),
    'finishing':('The disk has been expanded. Preparing the additional space is not complete yet.',
        'הדיסק הורחב. הכנת המקום הנוסף לשימוש עדיין לא הושלמה.'),
    'review':('The last expansion attempt was rejected and needs review. Do not repeat the purchase to resolve this. Contact support.',
        'ניסיון ההרחבה האחרון נדחה ומצריך בירור. אין לחזור על הרכישה כדי לפתור זאת. פנה לתמיכה.'),
    'applied':('The disk expansion is complete. Your current allowed quota is shown below.',
        'הרחבת הדיסק הושלמה. מכסת האחסון המותרת כעת מוצגת להלן.'),
    'not-required':('Your current quota does not require an additional disk expansion.',
        'המכסה הנוכחית אינה מחייבת הרחבה נוספת של הדיסק.'),
    'unavailable':('Storage status is unavailable. This does not confirm or cancel an expansion.',
        'מצב האחסון אינו זמין. אין בכך אישור או ביטול של הרחבה.'),
}


def register_storage_status_route(app,context_for,configuration,page):
    deployment=configuration.deployment
    if deployment is None or deployment.name!='credits-new-azure':return

    @app.get('/cloud/storage')
    def status(request:Request):
        context=context_for(request)
        he=context.locale=='he';message=MESSAGES['unavailable'][int(he)];value=None
        try:value=read_status(context.access_token,context.user_id,deployment=deployment)
        except AccountFault as error:
            if error.code=='request_not_allowed':raise BrowserFault('request_not_allowed') from None
        if value is not None:message=MESSAGES[value['state']][int(he)]
        body=''
        if value is not None and value['quotaGiB'] is not None:
            body+='<p>'+('מכסה נוכחית: ' if he else 'Current quota: ')+'<span dir="ltr">'+str(value['quotaGiB'])+' GiB</span></p>'
        if value is not None and value['expansionGiB'] is not None:
            body+='<p>'+('נפח בהרחבה: ' if he else 'Expansion size: ')+'<span dir="ltr">'+str(value['expansionGiB'])+' GiB</span></p>'
        body+='<p><a href="/cloud/storage">'+('רענון מצב' if he else 'Refresh status')+'</a></p>'
        body+='<p><a href="/cloud/workspaces">'+('פתיחת העורך' if he else 'Open editor')+'</a></p>'
        body+='<p><a href="/account">'+('החשבון שלי' if he else 'My Account')+'</a></p>'
        response=page('מצב הרחבת האחסון' if he else 'Storage expansion status',message,locale=context.locale,form=body)
        response.headers['Cache-Control']='no-store'
        if value is not None and value['state'] in {'expanding','finishing'}:response.headers['Refresh']='15'
        return response
