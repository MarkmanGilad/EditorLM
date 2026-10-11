"""Multi-item upgrade payment evidence; every provider boundary is synthetic."""
from copy import deepcopy
import json
import unittest
from urllib.parse import parse_qs
from uuid import uuid4

import httpx

from paddle_api import PaddleAPI,PaddleConfiguration
from paddle_payment import PaymentEvidenceFault,tags
from paddle_upgrade import upgrade_preview_observation
from paddle_upgrade_items import upgrade_item_contract
from paddle_upgrade_items_payment import upgrade_items_payment_observation,read_upgrade_items_payment
from paddle_upgrade_payment import upgrade_payment_observation,read_upgrade_payment
from payment_worker import PaymentWorker
from payment_store import PaymentStoreFault
from test_account_deployment import TARGET
from test_paddle_api import KEY,price as provider_price
from test_paddle_payment import evidence
from test_paddle_upgrade import AT,NEXT
from test_paddle_upgrade_items_preview import preview_fixture


def paid_items_fixture(*,negative=False,cash_credit=0):
    context,preview=preview_fixture();context.update(id=str(uuid4()),state='accepted')
    approved=upgrade_preview_observation(context,preview)
    due=int(approved['due_minor'])-cash_credit;approved.update(existing_credit_applied_minor=str(cash_credit),due_minor=str(due))
    dispatch=str(uuid4());custom=tags(context['target'],context['intent'])|dict(editorlm_upgrade_id=context['id'],
        editorlm_upgrade_dispatch_id=dispatch,editorlm_upgrade_quote_sha256='a'*64)
    permit=dict(preparation_id=context['id'],dispatch_id=dispatch,quote_sha256='a'*64,context=context,
        preview_projection=approved,state='uncertain',authorized_at=AT,send_before='2026-10-25T00:00:30.123456Z',
        request=dict(items=upgrade_item_contract(context)['items'],next_billed_at=NEXT,custom_data=custom,
            proration_billing_mode='prorated_immediately',on_payment_failure='prevent_change'))
    sub=deepcopy(preview)|dict(id=context['intent']['subscription_id'],custom_data=custom)
    _,transaction,_=evidence('base')
    transaction.update(id='txn_'+'u'*26,origin='subscription_update',customer_id=context['intent']['customer_id'],
        subscription_id=context['intent']['subscription_id'],custom_data=deepcopy(custom),billing_period=dict(starts_at=AT,ends_at=NEXT),
        created_at=AT,updated_at=AT,billed_at=AT,details=deepcopy(preview['immediate_transaction']['details']),items=[])
    for line,item in zip(transaction['details']['line_items'],sub['items']):
        line['id']='txnitm_'+uuid4().hex[:26]
        transaction['items'].append(dict(price=deepcopy(item['price']),quantity=1,proration=deepcopy(line['proration'])))
    transaction['details']['totals'].update(balance='0',credit=str(996+cash_credit),grand_total=str(due))
    transaction['payments'][0].update(amount=str(due),captured_at=AT)
    if due==0:transaction['payments']=[]
    old={row['transaction_id']:[] for row in context['paid_items']}
    for adjustment in deepcopy(preview['immediate_transaction']['adjustments']):
        adjustment.update(id='adj_'+uuid4().hex[:26],action='credit',status='approved',credit_applied_to_balance=True,
            customer_id=context['intent']['customer_id'],subscription_id=context['intent']['subscription_id'],
            currency_code='USD',reason='subscription_update',created_at=AT)
        for part in adjustment['items']:part['id']='adjitm_'+uuid4().hex[:26]
        old[adjustment['transaction_id']].append(adjustment)
    if negative:
        sources={record['line_id']:record for record in context['paid_items']}
        for rows in old.values():
            for adjustment in rows:
                for part in adjustment['items']:
                    source=sources[part['item_id']];offer=source['offer']
                    transaction['details']['line_items'].append(dict(id='txnitm_'+uuid4().hex[:26],price_id=offer['provider_price_id'],
                        product={'id':offer['product_id']},quantity=-1,proration=deepcopy(part['proration']),
                        totals={key:str(-int(amount)) for key,amount in part['totals'].items()}|{'discount':'0'}))
                    price=provider_price()|dict(id=offer['provider_price_id'],product_id=offer['product_id'],
                        unit_price=dict(amount=offer['amount_minor'],currency_code='USD'),billing_cycle=dict(interval=offer['billing_cycle'],frequency=1))
                    transaction['items'].append(dict(price=price,quantity=-1,proration=deepcopy(part['proration'])))
        old={identifier:[] for identifier in old}
        transaction['details']['totals'].update(subtotal='1786',tax='148',total='1934',credit=str(cash_credit))
    return permit,transaction,sub,old,[]


class UpgradeItemsPaymentTests(unittest.TestCase):
    def test_actual_adjustments_and_negative_lines_retain_every_paid_item(self):
        for negative in (False,True):
            parts=paid_items_fixture(negative=negative,cash_credit=100)
            result=upgrade_items_payment_observation(*parts)
            self.assertEqual(upgrade_payment_observation(*parts),result)
            self.assertEqual(result['due_minor'],'1834');self.assertEqual(result['new_cycle_amount_minor'],'2930')
            self.assertEqual(result['old_credit_minor'],'996')
            positive=[line for line in result['invoice_lines'] if line['quantity']==1]
            self.assertEqual(len(positive),4)
            self.assertEqual(sum(int(line['amount_minor']) for line in positive),2930)
            self.assertEqual(len(result['invoice_lines']),8 if negative else 4)
            self.assertEqual(len(result['credit_adjustments']),0 if negative else 4)
            self.assertNotIn('cash_minor',str(positive));self.assertNotIn('grant_credit_units',result)
            for key in ('method_details','cardholder_name','last4'):self.assertNotIn(json.dumps(key)+':',json.dumps(result))

    def test_zero_cash_payment_has_no_invented_capture(self):
        for negative in (False,True):
            parts=paid_items_fixture(negative=negative,cash_credit=1934)
            result=upgrade_items_payment_observation(*parts)
            self.assertEqual(result['due_minor'],'0');self.assertEqual(result['paid_at'],AT)
            self.assertEqual(parts[1]['payments'],[])

    def test_each_addon_credit_requires_its_actual_owned_payment_and_adjustment(self):
        for variant in ('missing_read','missing_adjustment','wrong_line','wrong_transaction','refund','pending','duplicate','new_refund'):
            parts=paid_items_fixture();key=parts[0]['context']['paid_items'][1]['transaction_id'];row=parts[3][key][0]
            if variant=='missing_read':del parts[3][key]
            elif variant=='missing_adjustment':parts[3][key]=[]
            elif variant=='wrong_line':row['items'][0]['item_id']='txnitm_'+'z'*26
            elif variant=='wrong_transaction':row['transaction_id']='txn_'+'z'*26
            elif variant=='refund':row['action']='refund'
            elif variant=='pending':row['status']='pending_approval'
            elif variant=='duplicate':parts[3][key].append(deepcopy(row))
            else:parts[4].append({'action':'refund'})
            with self.subTest(variant=variant),self.assertRaises(PaymentEvidenceFault):upgrade_items_payment_observation(*parts)

    def test_incomplete_changed_or_duplicate_new_items_cannot_become_paid_rights(self):
        for path,value in [(['status'],'paid'),(['custom_data'],{}),(['customer_id'],'ctm_'+'z'*26),
                (['details','line_items',1,'totals','total'],'309'),(['items',1,'quantity'],True),
                (['items',1,'price','unit_price','amount'],'309'),(['payments',0,'amount'],'1933'),
                (['details','totals','grand_total'],'1933')]:
            parts=paid_items_fixture();position=parts[1]
            for key in path[:-1]:position=position[key]
            position[path[-1]]=value
            with self.subTest(path=path),self.assertRaises(PaymentEvidenceFault):upgrade_items_payment_observation(*parts)
        parts=paid_items_fixture();parts[1]['details']['line_items'].pop();parts[1]['items'].pop()
        with self.assertRaises(PaymentEvidenceFault):upgrade_items_payment_observation(*parts)
        parts=paid_items_fixture();parts[1]['items'][1]=deepcopy(parts[1]['items'][0])
        with self.assertRaises(PaymentEvidenceFault):upgrade_items_payment_observation(*parts)

    def test_double_credit_and_missing_negative_lines_are_rejected(self):
        parts=paid_items_fixture(negative=True)
        key=parts[0]['context']['paid_items'][1]['transaction_id']
        parts[3][key]=paid_items_fixture()[3][key]
        with self.assertRaises(PaymentEvidenceFault):upgrade_items_payment_observation(*parts)
        parts=paid_items_fixture(negative=True);parts[1]['details']['line_items'].pop();parts[1]['items'].pop()
        with self.assertRaises(PaymentEvidenceFault):upgrade_items_payment_observation(*parts)

    def test_complete_request_and_current_subscription_must_match_the_consent(self):
        for variant in ('request','subscription','quote','source'):
            parts=paid_items_fixture()
            if variant=='request':parts[0]['request']['items'].pop()
            elif variant=='subscription':parts[2]['items'].pop()
            elif variant=='quote':parts[0]['preview_projection']['paid_item_credits'][1]['credit_minor']='1'
            else:parts[0]['context']['paid_items'][1]['line_id']='txnitm_'+'z'*26
            with self.subTest(variant=variant),self.assertRaises(PaymentEvidenceFault):upgrade_items_payment_observation(*parts)

    def test_reader_gets_each_old_transaction_and_new_invoice_without_any_mutation(self):
        parts=paid_items_fixture();permit,transaction,subscription,old,_=parts;calls=[];scanned=[]
        def provider(request):
            self.assertEqual(request.method,'GET');calls.append(request.url.path)
            if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
            if request.url.path=='/subscriptions/'+subscription['id']:return httpx.Response(200,json={'data':subscription})
            self.assertEqual(request.url.path,'/adjustments')
            query=parse_qs(request.url.query.decode());identifier=query['transaction_id'][0];scanned.append(identifier)
            self.assertEqual(set(query),{'transaction_id','per_page','order_by'})
            return httpx.Response(200,json={'data':old.get(identifier,[]),
                'meta':{'pagination':{'has_more':False,'per_page':30,'next':''}}})
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider));self.addCleanup(api.close)
        result,hashes=read_upgrade_payment(api,permit,transaction['id'])
        self.assertEqual(result,upgrade_items_payment_observation(*parts))
        self.assertEqual(set(scanned),set(old)|{transaction['id']});self.assertEqual(len(scanned),5)
        self.assertEqual(len(calls),7);self.assertEqual(len(hashes),7)

    def test_runtime_worker_carries_complete_invoice_and_recovers_lost_settlement_reply(self):
        permit,transaction,subscription,old,_=paid_items_fixture()
        state={'settled':False,'records':[],'calls':[],'lost':True}
        job=dict(event_id='evt_'+'a'*26,lease_token=str(uuid4()),resource_kind='transaction',
                 event_type='transaction.completed',resource_id=transaction['id'])
        class Store:
            target=permit['context']['target']
            def call(self,operation,*args):
                if operation=='claim':return deepcopy(job)
                if operation=='upgrade_context':return dict(settled=state['settled'],permission=permit,preparation_id=permit['preparation_id'])
                if operation=='settle_upgrade':
                    state['records'].append(args);state['settled']=True
                    if state['lost']:
                        state['lost']=False
                        raise PaymentStoreFault()
                    return {}
                if operation=='finish':return {}
                raise AssertionError(operation)
        def provider(request):
            self.assertEqual(request.method,'GET');state['calls'].append(request.url.path)
            if request.url.path=='/transactions/'+transaction['id']:return httpx.Response(200,json={'data':transaction})
            if request.url.path=='/subscriptions/'+subscription['id']:return httpx.Response(200,json={'data':subscription})
            self.assertEqual(request.url.path,'/adjustments')
            identifier=request.url.params['transaction_id']
            self.assertIn(identifier,set(old)|{transaction['id']})
            return httpx.Response(200,json={'data':old.get(identifier,[]),
                'meta':{'pagination':{'has_more':False,'per_page':30,'next':''}}})
        api=PaddleAPI(PaddleConfiguration(TARGET,'sandbox',KEY),transport=httpx.MockTransport(provider));self.addCleanup(api.close)
        worker=PaymentWorker(Store(),api)
        self.assertEqual(worker.process_one(),'uncertain')
        recorded=state['records'][0]
        self.assertEqual(recorded[3],permit['preparation_id'])
        self.assertEqual(len(recorded[4]['invoice_lines']),4)
        self.assertEqual(recorded[4]['new_cycle_amount_minor'],'2930')
        self.assertEqual(len(recorded[5]['responses_sha256']),7)
        calls=len(state['calls'])
        self.assertEqual(worker.process_one(),'settled')
        self.assertEqual(state['calls'][calls:],['/transactions/'+transaction['id']])
        self.assertIsNone(state['records'][1][4])
        self.assertEqual(set(state['records'][1][5]),{'transaction_identity_sha256'})
