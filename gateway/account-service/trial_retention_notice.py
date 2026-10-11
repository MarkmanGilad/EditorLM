"""Closed bilingual trial-retention email, using the existing Resend transport.

No polling, retries or retention authorization live here. The durable worker
must bind the verified recipient and claim this exact route before sending.
"""
import hashlib
import hmac
import json
from uuid import UUID

from paddle_api import scan_time
from payment_notice import NoticeConfiguration, NoticeSender


def notice_body(configuration,notice):
    if not isinstance(configuration,NoticeConfiguration) or not isinstance(notice,dict) or set(notice)!={
            'id','case_id','account_id','environment','mode','stage','lead_days','announced_not_before'}:
        raise ValueError('trial_notice_invalid')
    for key in ('id','case_id','account_id'):
        value=notice[key]
        if not isinstance(value,str) or str(UUID(value))!=value:raise ValueError('trial_notice_invalid')
    if (notice['environment']!=configuration.environment or notice['mode'] not in ('standard','empty')
            or type(notice['stage']) is not int or notice['stage'] not in (1,2)
            or notice['mode']=='empty' and notice['stage']!=1
            or type(notice['lead_days']) is not int or not 1<=notice['lead_days']<=36500):
        raise ValueError('trial_notice_invalid')
    stamp=scan_time(notice['announced_not_before']).strftime('%Y-%m-%d %H:%M UTC')
    final=notice['mode']=='empty' or notice['stage']==2
    text='\n'.join([
        'EditorLM — '+('התראה אחרונה לפני מחיקת סביבת הניסיון' if final else 'התראה לפני מחיקת סביבת הניסיון'),
        'תקופת הניסיון הסתיימה. לפי מדיניות השימור, המסמכים וסביבת הניסיון מיועדים למחיקה.',
        'המחיקה לא תתבצע לפני: '+stamp+'.',
        'מחיקת המסמכים היא סופית. שמרו עותק של מידע שאתם זקוקים לו לפני מועד המחיקה.',
        'המדיניות הזו אינה חלה על חשבון שרכש מנוי או על רישיון חינם בתוקף.',
        'חזרה לעבודה דורשת זכאות ויתרת קרדיטים. לאחר ארכוב המכונה נדרשת הקמתה מחדש.',
        'מצב החשבון והסביבה: '+configuration.deployment.web_origin+'/cloud/status',
        '',
        'EditorLM — '+('Final trial environment retention notice' if final else 'Trial environment retention notice'),
        'Your trial has ended. Under the retention policy, the trial documents and environment are scheduled for deletion.',
        'Deletion will not occur before: '+stamp+'.',
        'Document deletion is permanent. Keep a copy of information you need before the deletion date.',
        'This policy does not apply to an account that purchased a subscription or holds a current free license.',
        'Returning to work requires an entitlement and a credit balance. An archived machine must be recreated.',
        'Account and environment status: '+configuration.deployment.web_origin+'/cloud/status',
    ])
    return {'from':'EditorLM <'+configuration.sender+'>','to':[configuration.recipient],
            'reply_to':configuration.reply_to,'subject':'EditorLM: הודעה לפני מחיקת סביבת הניסיון / Trial retention notice','text':text}


class TrialRetentionSender(NoticeSender):
    def route_hash(self,notice):
        body=notice_body(self.configuration,notice)
        value=['trial-retention-v1',self.configuration.route_hash,notice,body]
        return hashlib.sha256(json.dumps(value,sort_keys=True,separators=(',',':'),ensure_ascii=False).encode()).hexdigest()

    def send(self,notice,*,expected_route):
        actual=self.route_hash(notice)
        if not isinstance(expected_route,str) or not hmac.compare_digest(actual,expected_route):
            raise ValueError('trial_notice_route_changed')
        return self._send_body(notice_body(self.configuration,notice),'editorlm-trial-retention/'+notice['id'])
