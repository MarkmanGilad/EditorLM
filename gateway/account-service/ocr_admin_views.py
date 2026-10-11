"""Pure HTML fragments for the existing administrator host; no transport.

The remote operator client is deliberately not wired here. These views consume
validated metadata only and never inspect, forward or render access tokens.
"""
import math
import re
from datetime import datetime, timezone
from uuid import UUID

from admin_routes import escaped, hidden
from site_layout import card, empty_state, pill, text

DECISIONS={
    'operation_found':('An existing provider operation was found','נמצאה פעולה קיימת אצל הספק'),
    'not_accepted':('The provider did not accept this attempt','הספק לא קיבל את הניסיון הזה'),
    'provider_failed':('The provider operation definitively failed','פעולת הספק נכשלה באופן סופי'),
}
STATES={
    'reserving':('Waiting for funding','ממתין לשמירת קרדיטים'),
    'authorizing':('Waiting for send authorization','ממתין לאישור שליחה'),
    'submitting':('Sending','בשליחה'),
    'submission_unknown':('Submission needs investigation','השליחה דורשת בירור'),
    'rejected':('Provider rejected the attempt','הספק סירב לניסיון'),
    'running':('Provider operation in progress','הפעולה מתבצעת אצל הספק'),
    'delivering':('Recording delivery','תיעוד המסירה מתבצע'),
    'delivered':('Waiting for saved-result acknowledgement','ממתין לאישור שמירת התוצאה'),
    'acknowledged':('Result saved and settled','התוצאה נשמרה והחיוב הוסדר'),
    'reconciling':('Completing the recorded decision','השלמת ההחלטה המתועדת'),
    'failed':('Work ended without a delivered result','העבודה הסתיימה ללא מסירת תוצאה'),
}


def identifier(value):
    if type(value) is not str or str(UUID(value))!=value:raise ValueError('ocr_admin_metadata_invalid')


def digest(value):
    if type(value) is not str or not re.fullmatch('[a-f0-9]{64}',value):raise ValueError('ocr_admin_metadata_invalid')


def checked_job(value):
    if type(value) is not dict or set(value)!={'id','owner','state','attempt_id','sha','pages','provider_id'}:
        raise ValueError('ocr_admin_metadata_invalid')
    for key in ('id','owner'):identifier(value[key])
    for key in ('attempt_id','provider_id'):
        if value[key] is not None:identifier(value[key])
    digest(value['sha'])
    if type(value['pages']) is not int or not 1<=value['pages']<=16 or value['state'] not in STATES:
        raise ValueError('ocr_admin_metadata_invalid')
    return value


def checked_preview(value, actor):
    identifier(actor)
    if type(value) is not dict or set(value) not in ({'id','digest','expires','proposal'},
                                                    {'id','digest','expires','proposal','state','result'}):
        raise ValueError('ocr_admin_metadata_invalid')
    identifier(value['id']);digest(value['digest'])
    if type(value['expires']) not in (float,int) or not math.isfinite(value['expires']) or not 0<value['expires']<1e11:
        raise ValueError('ocr_admin_metadata_invalid')
    proposal=value['proposal']
    if (type(proposal) is not dict or set(proposal)!={'receipt_id','owner','job_id','attempt_id','payload_sha256','pages','operator_id','evidence_sha256','decision','provider_id'}
            or proposal['operator_id']!=actor or proposal['receipt_id']!=value['id']):
        raise ValueError('ocr_admin_metadata_invalid')
    for key in ('receipt_id','owner','job_id','attempt_id','operator_id'):identifier(proposal[key])
    for key in ('payload_sha256','evidence_sha256'):digest(proposal[key])
    if (type(proposal['pages']) is not int or not 1<=proposal['pages']<=16 or proposal['decision'] not in DECISIONS
            or (proposal['decision']=='not_accepted')!=(proposal['provider_id'] is None)):
        raise ValueError('ocr_admin_metadata_invalid')
    if proposal['provider_id'] is not None:identifier(proposal['provider_id'])
    state=value.get('state','preview');result=value.get('result')
    if state not in ('preview','applying','applied'):raise ValueError('ocr_admin_metadata_invalid')
    if state=='applied':
        if (type(result) is not dict or set(result)!={'receipt_id','job_id','status'} or result['receipt_id']!=value['id']
                or result['job_id']!=proposal['job_id'] or result['status']!=('operation_found' if proposal['decision']=='operation_found' else 'failed')):
            raise ValueError('ocr_admin_metadata_invalid')
    elif result is not None:raise ValueError('ocr_admin_metadata_invalid')
    return value


def field(context, name, labels, *, required=True, maximum=64, value=''):
    return ('<label>'+text(context,*labels)+'<input name="'+name+'" type="text" maxlength="'+str(maximum)+'"'
            +(' required' if required else '')+' autocomplete="off" dir="ltr" value="'+escaped(value)+'"></label>')


def metadata(context, fields):
    return '<dl class="account-details">'+''.join('<dt>'+text(context,*label)+'</dt><dd><bdi dir="ltr">'+escaped(value)+'</bdi></dd>'
                                                    for label,value in fields if value is not None)+'</dl>'


def overview(context, job=None, *, issue=None):
    messages={
        'unavailable':('The operator service is unavailable. No new decision has been confirmed.','שירות הבירור אינו זמין. לא אושרה החלטה חדשה.'),
        'conflict':('The work changed or the request is invalid. Read its current status before making a decision.','מצב העבודה השתנה או שהבקשה אינה תקינה. יש לקרוא את המצב העדכני לפני החלטה.'),
    }
    if issue is not None and issue not in messages:raise ValueError('ocr_admin_message_invalid')
    body='<p role="status">'+text(context,*messages[issue])+'</p>' if issue else ''
    lookup='<form method="post" action="/admin/ocr/lookup">'+hidden('csrf',context.csrf)
    lookup+=field(context,'job_id',('OCR job ID','מזהה עבודת OCR'),maximum=36)+'<button>'+text(context,'Read current status','קריאת המצב העדכני')+'</button></form>'
    body+=card(lookup,title=text(context,'Investigate OCR work','בירור עבודת OCR'))
    recover='<form method="post" action="/admin/ocr/receipt">'+hidden('csrf',context.csrf)
    recover+=field(context,'preview_id',('Decision receipt ID','מזהה קבלת החלטה'),maximum=36)+'<button>'+text(context,'Recover this decision','שחזור ההחלטה')+'</button></form>'
    body+=card(recover,title=text(context,'Recover a previous confirmation','שחזור אישור קודם'))
    if job is None:return body
    job=checked_job(job)
    detail=pill(text(context,*STATES[job['state']]),'warn' if job['state'] in ('submission_unknown','authorizing') else 'info')
    detail+=metadata(context,[(('Account ID','מזהה חשבון'),job['owner']),(('Job ID','מזהה עבודה'),job['id']),
                             (('Attempt ID','מזהה ניסיון'),job['attempt_id']),(('Pages','עמודים'),job['pages']),
                             (('Payload SHA-256','גיבוב המטען'),job['sha']),(('Provider operation','פעולת ספק'),job['provider_id'])])
    can_decide=job['state'] in ('submission_unknown','authorizing') and job['attempt_id'] is not None and job['provider_id'] is None
    if can_decide:
        detail+='<form method="post" action="/admin/ocr/preview">'+hidden('csrf',context.csrf)+hidden('job_id',job['id'])
        detail+='<label>'+text(context,'Verified finding','ממצא שאומת')+'<select name="decision" required><option value="">'+text(context,'Choose a finding','בחירת ממצא')+'</option>'
        for key,labels in DECISIONS.items():
            if job['state']=='authorizing' and key!='not_accepted':continue
            detail+='<option value="'+key+'">'+text(context,*labels)+'</option>'
        detail+='</select></label>'
        detail+=field(context,'provider_id',('Existing provider operation ID (when applicable)','מזהה פעולת ספק קיימת, אם יש'),required=False,maximum=36)
        detail+=field(context,'evidence_sha256',('Verified evidence SHA-256','גיבוב הראיה שנבדקה'))
        detail+='<p>'+text(context,'Verify that provider records match this account, job and attempt. A timeout or 404 alone does not prove nonacceptance or failure.',
                               'יש לוודא שרישומי הספק תואמים לחשבון, לעבודה ולניסיון. חריגת זמן או שגיאת 404 לבדן אינן הוכחה לאי־קבלה או לכשל.')+'</p>'
        detail+='<label><input type="checkbox" name="evidence_verified" value="yes" required>'+text(context,'I verified the evidence for this exact attempt.','בדקתי שהראיה מתייחסת לניסיון המדויק הזה.')+'</label>'
        detail+='<button>'+text(context,'Review the proposed decision','הצגת ההחלטה לפני אישור')+'</button></form>'
    else:detail+=empty_state(text(context,'This status does not allow a new reconciliation decision.','המצב הנוכחי אינו מאפשר החלטת בירור חדשה.'))
    return body+card(detail,title=text(context,'Current work status','מצב העבודה הנוכחי'))


def confirmation(context, preview, *, now, uncertain=False):
    value=checked_preview(preview,context.user_id);proposal=value['proposal'];state=value.get('state','preview')
    if type(now) not in (int,float) or not math.isfinite(now):raise ValueError('ocr_admin_time_invalid')
    details='<h2>'+text(context,*DECISIONS[proposal['decision']])+'</h2>'
    details+=metadata(context,[(('Decision receipt','קבלת החלטה'),value['id']),(('Account ID','מזהה חשבון'),proposal['owner']),
                             (('Job ID','מזהה עבודה'),proposal['job_id']),(('Attempt ID','מזהה ניסיון'),proposal['attempt_id']),
                             (('Pages','עמודים'),proposal['pages']),(('Payload SHA-256','גיבוב המטען'),proposal['payload_sha256']),
                             (('Provider operation','פעולת ספק'),proposal['provider_id']),
                             (('Evidence SHA-256','גיבוב הראיה'),proposal['evidence_sha256'])])
    if state=='applied':
        details+='<p role="status">'+text(context,'This decision was recorded and completed.','ההחלטה תועדה והושלמה.')+'</p>'
    else:
        if uncertain or state=='applying':
            details+='<p role="status">'+text(context,'The result was not confirmed. Recover or retry this same decision; do not create a replacement.',
                                             'התוצאה לא אושרה. יש לשחזר או לנסות שוב את אותה החלטה, ולא ליצור החלטה חלופית.')+'</p>'
        if state=='preview' and now>=value['expires'] and not uncertain:
            details+='<p role="status">'+text(context,'This unconfirmed preview has expired. Read current work status before preparing a new decision.',
                                             'תוקף התצוגה שלא אושרה פג. יש לקרוא את מצב העבודה לפני הכנת החלטה חדשה.')+'</p>'
        else:
            if state=='preview' and not uncertain:
                expiry=datetime.fromtimestamp(value['expires'],timezone.utc).isoformat()
                details+='<p>'+text(context,'Confirm before: ','יש לאשר עד: ')+'<bdi dir="ltr">'+escaped(expiry)+'</bdi></p>'
            effect=('Resume the existing provider operation. This confirmation does not itself charge the customer.',
                    'חידוש הפעולה הקיימת אצל הספק. האישור עצמו אינו מחייב את הלקוח.') if proposal['decision']=='operation_found' else (
                    'Record the verified failure and release its credit hold when the account service confirms it.',
                    'תיעוד הכשל שאומת ושחרור שמירת הקרדיטים לאחר אישור שירות החשבונות.')
            details+='<p>'+text(context,*effect)+'</p><form method="post" action="/admin/ocr/apply">'+hidden('csrf',context.csrf)
            details+=hidden('preview_id',value['id'])+hidden('confirmed_digest',value['digest'])+hidden('confirmed','yes')
            details+='<button>'+text(context,'Confirm this exact decision','אישור ההחלטה המוצגת')+'</button></form>'
    return card(details,title=text(context,'Review OCR decision','בדיקת החלטת OCR'))+'<p><a href="/admin/ocr">'+text(context,'Return to OCR administration','חזרה לניהול OCR')+'</a></p>'
