"""Invoice item effects are validated and displayed before administrator consent."""
from copy import deepcopy
import unittest

from account_gateway import AccountFault
import test_refund_admin as fixture
import test_refund_correction as correction


def lines(base_before,base_after,addon_before=0,addon_after=700):
    def row(key,kind,amount,before,after):
        return dict(line_id='txnitm_'+key*26,kind=kind,amount_minor=str(amount),previous_refund_minor=str(before),refund_minor=str(after),
            disposition='existing_rights_unchanged' if after==0 else ('withdrawn_full_payment' if after==amount else 'retained_partial_payment'))
    return [row('a','base',1000,base_before,base_after),row('b','capability',700,addon_before,addon_after)]


class InvoiceRefundTests(unittest.TestCase):
    rpc=fixture.RefundAdminTests.rpc
    fields=fixture.RefundAdminTests.fields
    post=fixture.RefundAdminTests.post
    def setUp(self):fixture.RefundAdminTests.setUp(self)

    def test_http_displays_each_item_before_any_decision(self):
        self.quote['invoice_lines']=lines(0,333)
        response=self.post('/preview',self.fields())
        self.assertEqual(response.status_code,200,response.text)
        for value in ('Refund effect by invoice item','Base subscription','Capability add-on','USD 7.00','Withdrawn for this paid period'):
            self.assertIn(value,response.text)
        self.assertFalse(any(action=='admin_decide_editorlm_refund' for action,_ in self.calls))

    def test_inconsistent_foreign_or_injected_invoice_details_are_rejected(self):
        original=deepcopy(self.quote)|dict(invoice_lines=lines(0,333))
        for change in ('unknown','duplicate','order','money','base_amount','base_delta','disposition','injection'):
            self.quote=deepcopy(original);rows=self.quote['invoice_lines']
            if change=='unknown':rows[1]['kind']='unrecognized'
            elif change=='duplicate':rows[1]['line_id']=rows[0]['line_id']
            elif change=='order':rows.reverse()
            elif change=='money':rows[1]['refund_minor']='701'
            elif change=='base_amount':rows[0]['amount_minor']='1001'
            elif change=='base_delta':rows[0]['previous_refund_minor']='1'
            elif change=='disposition':rows[1]['disposition']='existing_rights_unchanged'
            else:rows[1]['line_id']='<script>alert(1)</script>'
            with self.assertRaises(AccountFault):self.refunds.preview('browser-access','sandbox',self.adjustment,'cancel_unused')

    def test_addon_only_reversal_can_have_zero_base_amount(self):
        self.reverse_quote.update(reversal_minor='0',remaining_minor='0',cumulative_cancel_minor='0',allocations=[],invoice_lines=lines(0,0,700,0))
        value=self.refunds.reversal_preview('browser-access','sandbox',self.adjustment,self.reverse_quote['reversal_adjustment'])
        self.assertEqual(value['reversal_minor'],'0')
        self.reverse_quote['invoice_lines']=lines(0,0,0,0)
        with self.assertRaises(AccountFault):self.refunds.reversal_preview('browser-access','sandbox',self.adjustment,self.reverse_quote['reversal_adjustment'])

    def test_standalone_addon_uses_its_own_amount_and_purchase_label(self):
        self.quote.update(denominator_minor='700',refund_minor='700',cumulative_cancel_minor='700',monthly_credit_units='0',
            allocations=[],invoice_lines=lines(0,0)[1:])
        response=self.post('/preview',self.fields())
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('Refund attributed to this purchase:',response.text)
        self.assertIn('Capability add-on',response.text)
        self.assertNotIn('Refund attributed to the base item:',response.text)
        self.quote['invoice_lines'][0]['amount_minor']='701'
        with self.assertRaises(AccountFault):self.refunds.preview('browser-access','sandbox',self.adjustment,'cancel_unused')

    def test_single_base_and_multiple_unbound_addons_are_rejected(self):
        for rows in (lines(0,333)[:1],lines(0,333)):
            if len(rows)==2:rows[0]['kind']='storage'
            self.quote['invoice_lines']=rows
            with self.assertRaises(AccountFault):self.refunds.preview('browser-access','sandbox',self.adjustment,'cancel_unused')


class InvoiceCorrectionTests(unittest.TestCase):
    rpc=correction.CorrectionTests.rpc
    fields=correction.CorrectionTests.fields
    post=correction.CorrectionTests.post
    def setUp(self):correction.CorrectionTests.setUp(self)

    def test_correction_http_shows_the_change_in_each_item(self):
        self.quote['invoice_lines']=lines(300,200,700,350)
        response=self.post(self.fields(),'/preview')
        self.assertEqual(response.status_code,200,response.text)
        self.assertIn('Refund effect by invoice item',response.text)
        self.assertIn('USD 7.00',response.text);self.assertIn('USD 3.50',response.text)
        self.assertFalse(any(action=='admin_correct_editorlm_refund' for action,_ in self.calls))


if __name__=='__main__':unittest.main()
