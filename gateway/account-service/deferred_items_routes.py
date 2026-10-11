"""Select owned addons for removal using the existing renewal review flow."""
from uuid import uuid4
import re

from fastapi import Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import RedirectResponse

from account_gateway import AccountFault, identifier
from admin_routes import hidden
from browser_routes import form_fields
from browser_sessions import BrowserFault
from deferred_items_gateway import removal_selection
from sales_admin_routes import money
from site_layout import escaped, text


def removal_form(context, value, path):
    if value is None or not value['addons']:
        return '<p>'+text(context,'There are no add-ons to remove.','אין תוספות להסרה.')+'</p>'
    body='<p>'+text(context,'Select add-ons to remove at the next renewal. Current paid access remains until ',
        'בחרו תוספות להסרה בחידוש הבא. הגישה ששולמה נשמרת עד ')+escaped(value['effective_at'])+'</p>'
    body+='<p>'+text(context,'There is no refund for the remainder of the paid period.',
        'לא ניתן החזר על יתרת התקופה ששולמה.')+'</p>'
    body+='<form method="post" action="'+path+'/items/prepare">'
    for key,item in {'csrf':context.csrf,'operation_id':str(uuid4()),'price_id':value['base_price_id'],
            'price_revision':value['base_price_revision']}.items(): body+=hidden(key,item)
    for row in value['addons']:
        offer=row['offer']; cycle=text(context,'year','שנה') if offer['billing_cycle']=='year' else text(context,'month','חודש')
        body+='<p><label><input type="checkbox" name="remove_prices" value="'+escaped(row['price_id'])+'">'
        body+=escaped(offer['name'])+' · <span dir="ltr">USD '+money(offer['amount_minor'])+'</span> / '+cycle+'</label></p>'
    body+='<button>'+text(context,'Review removal at renewal','בדיקת ההסרה בחידוש')+'</button></form>'
    return body


def register_deferred_items(app,sessions,service,origin,*,path,identity,display,failure):
    @app.get(path+'/items')
    def items(request:Request):
        context=identity(request)
        if request.query_params: raise BrowserFault('request_not_allowed')
        try:
            pending=service.owner.current(context.access_token)
            if pending and pending['state'] in ('waiting','quoted','accepted','dispatching','uncertain','observed','scheduled'):
                return RedirectResponse(path+'/'+pending['id'],303)
            value=service.items.items(context.access_token)
            return display(context,removal_form(context,value,path))
        except AccountFault as error:
            return failure(context,error)

    @app.post(path+'/items/prepare')
    async def prepare(request:Request):
        context=await run_in_threadpool(identity,request)
        if request.query_params: raise BrowserFault('request_not_allowed')
        fields=await form_fields(request,origin,{'csrf','operation_id','price_id','price_revision'},
            repeated='remove_prices',optional={'remove_prices'})
        if not sessions.csrf_matches(context,fields.pop('csrf')): raise BrowserFault('request_not_allowed')
        operation,price=identifier(fields['operation_id']),identifier(fields['price_id'])
        if not re.fullmatch(r'[1-9][0-9]{0,9}',fields['price_revision']): raise BrowserFault('request_not_allowed')
        try:
            removals=removal_selection(fields.get('remove_prices','').split(',') if fields.get('remove_prices') else [])
            item=await run_in_threadpool(service.prepare_items,context,operation,price,int(fields['price_revision']),removals)
        except AccountFault as error:
            if error.code=='renewal_change_items_invalid':
                return display(context,'<p><a href="'+path+'/items">'+text(context,'Choose add-ons','בחירת תוספות')+'</a></p>',
                    message=text(context,'Select at least one add-on, once each.','יש לבחור לפחות תוספת אחת, ללא כפילויות.'),status=409)
            return failure(context,error,operation)
        return RedirectResponse(path+'/'+item['id'],303)
