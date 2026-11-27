import copy
import unittest
from unittest.mock import patch
import credit_sandbox_reset as local
import credit_sandbox_reset_control as control

UID='77000000-0000-4000-8000-000000000001'
EMAIL='markman.gilad@gmail.com'
DISK='/subscriptions/'+local.SUBSCRIPTION+'/resourceGroups/'+local.GROUP+'/providers/Microsoft.Compute/disks/editorlm-ws-test-data'

class CreditResetGuards(unittest.TestCase):
 def record(self):
  return dict(userId=UID,email=EMAIL,lifecycle='archived',operation=None,vmName=None,diskId=DISK,diskUniqueId=UID,
   workspaceId=UID,coderOwnerId=UID,billing=dict(phase='closed'),billingArchive=dict(plan=dict(accountId=UID),completion=dict(evidenceSha256='a'*64),steps=[dict(state='done') for _ in range(4)]))
 def test_exact_scope_rejects_old_subscription_and_non_document_disk(self):
  self.assertEqual(local.disk_resource(DISK),DISK)
  for value in [DISK.replace(local.SUBSCRIPTION,'0066c9e7-8dbb-4ceb-b33a-4db95c4e89ce'),DISK.replace('-data','-os'),DISK+'/child',None]:
   with self.assertRaises(local.shared.Refused):local.disk_resource(value)
 def test_archive_requires_completed_provider_steps_closed_funding_and_exact_owner(self):
  value=self.record();self.assertEqual(control.resource_binding(value,UID,EMAIL)['disk_id'],DISK)
  variants=[]
  for key,new in [('lifecycle','active'),('operation',{}),('vmName','running-vm'),('userId','another')]:
   changed=copy.deepcopy(value);changed[key]=new;variants.append(changed)
  changed=copy.deepcopy(value);changed['billingArchive']['completion']=None;variants.append(changed)
  changed=copy.deepcopy(value);changed['billingArchive']['steps'][0]['state']='pending';variants.append(changed)
  changed=copy.deepcopy(value);changed['billing']['queue']=[{}];variants.append(changed)
  for item in variants:
   with self.assertRaises(RuntimeError):control.resource_binding(item,UID,EMAIL)
 def test_ordinary_emails_cannot_enter_reset_or_trigger_database_reads(self):
  with self.assertRaisesRegex(local.shared.Refused,'sandbox_test_email_not_approved'):
   local.account(None,UID,'ordinary@example.invalid')

if __name__=='__main__':unittest.main()
