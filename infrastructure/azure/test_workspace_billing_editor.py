from copy import deepcopy
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest.mock import patch
import json
import stat
import struct
import unittest

from workspace_billing_editor import EditorClient, EditorEvidenceError, disconnect_evidence, evidence, parse, policy, process_identity, sample_editors


POLICY = {'revision': 8, 'warningMs': 1800000, 'disconnectMs': 2700000}
DEPLOYMENT = 'credits-new-azure:' + 'a' * 20 + ':https://new-account.editorlm.com'
HOLD = 'b' * 64


class UsageWarningBridgeTests(unittest.TestCase):
    def test_warning_acknowledgment_is_bound_to_challenge_deployment_policy_and_event(self):
        selected={'episode':'c'*64,'revision':2,'intervalMs':60000,'bucket':1,'idleForMs':60000}
        class WarningClient(EditorClient):
            change={}
            def exchange(self,pid,method,params):
                self.seen=(pid,method,params)
                return dict(schemaVersion=1,scope='editor-usage-warning',deploymentId=DEPLOYMENT,
                    challenge=params['challenge'],policy=params['policy'],usage=params['usage'],accepted=True)|self.change
        client=WarningClient(DEPLOYMENT,1000)
        self.assertTrue(client.usage_warning(20,POLICY,selected))
        self.assertEqual(client.seen[1],'cloud_idle_usage_warning')
        for change in (dict(deploymentId='foreign'),dict(challenge='d'*64),dict(usage=selected|dict(bucket=2)),
                       dict(accepted=1),dict(extra=True),dict(policy=POLICY|dict(revision=9))):
            client.change=change
            with self.assertRaises(ValueError):client.usage_warning(20,POLICY,selected)
        client.change={'accepted':False}
        self.assertFalse(client.usage_warning(20,POLICY,selected))


def receipt(params, *, prepared=False):
    return {'schemaVersion': 1, 'scope': 'editor', 'deploymentId': DEPLOYMENT,
            'challenge': params['challenge'], 'policy': deepcopy(POLICY), 'sequence': 4, 'idleForMs': 2700000,
            'background': 'idle', 'dirty': False, 'warningShown': True, 'prepared': prepared,
            'holdId': HOLD if prepared else None, 'holdRemainingMs': 14000 if prepared else 0}


class Client(EditorClient):
    def __init__(self):
        super().__init__(DEPLOYMENT, 1000)
        self.calls = []; self.fail = None; self.mutate = lambda result: result

    def exchange(self, pid, method, params):
        self.calls.append((pid, method, deepcopy(params)))
        if pid == self.fail and method != 'cloud_idle_cancel':
            raise TimeoutError('synthetic uncertain reply')
        if method == 'cloud_idle_disconnect':
            return self.mutate(dict(schemaVersion=1, scope='editor-disconnect', deploymentId=DEPLOYMENT,
                challenge=params['challenge'], policy=deepcopy(POLICY), holdId=params['holdId'], requested=True))
        return self.mutate(receipt(params, prepared=method == 'cloud_idle_prepare'))


class EditorTests(unittest.TestCase):
    def test_funding_reason_is_bound_to_receipts_and_never_fabricates_idle_evidence(self):
        request={'challenge':'a'*64,'policy':POLICY,'holdId':HOLD,'reason':'funding'}
        value=dict(receipt(request,prepared=True),reason='funding',warningShown=False,idleForMs=0)
        self.assertTrue(evidence(value,DEPLOYMENT,request)['prepared'])
        for field,changed in [('reason','idle'),('background','busy'),('dirty',True),('holdRemainingMs',0)]:
            with self.subTest(field=field),self.assertRaises(EditorEvidenceError):
                evidence(dict(value,**{field:changed}),DEPLOYMENT,request)
        idle_request={key:item for key,item in request.items() if key!='reason'}
        with self.assertRaises(EditorEvidenceError): evidence(value,DEPLOYMENT,idle_request)
        del value['reason']
        with self.assertRaises(EditorEvidenceError): evidence(value,DEPLOYMENT,request)
        with self.assertRaises(EditorEvidenceError): evidence(value,DEPLOYMENT,idle_request)

    def test_disconnect_acknowledgement_is_bound_to_the_request_but_is_not_idle_evidence(self):
        client = Client()
        result = client.request(100, 'disconnect', POLICY, hold_id=HOLD)
        self.assertTrue(result['requested'])
        self.assertEqual(result['scope'], 'editor-disconnect')
        params = client.calls[-1][2]
        with self.assertRaises(EditorEvidenceError): evidence(result, DEPLOYMENT, params)
        client.mutate = lambda value: dict(value, requested=False)
        self.assertFalse(client.request(100, 'disconnect', POLICY, hold_id=HOLD)['requested'])
        with self.assertRaises(EditorEvidenceError):
            sample_editors(client, lambda: {100: '1000'}, POLICY, action='disconnect', hold_id=HOLD)

    def test_disconnect_rejects_wrong_target_challenge_hold_policy_and_ambiguous_outcome(self):
        client = Client(); result = client.request(100, 'disconnect', POLICY, hold_id=HOLD)
        params = client.calls[-1][2]
        for key, value in [('schemaVersion', True), ('scope', 'editor'), ('deploymentId', 'legacy'),
                           ('challenge', 'f' * 64), ('holdId', 'c' * 64), ('requested', 1),
                           ('policy', dict(POLICY, revision=9))]:
            with self.subTest(key=key), self.assertRaises(EditorEvidenceError):
                disconnect_evidence(dict(result, **{key: value}), DEPLOYMENT, params)
        with self.assertRaises(EditorEvidenceError):
            disconnect_evidence(dict(result, stopped=True), DEPLOYMENT, params)

    def test_native_contract_requires_an_exact_challenge_and_policy(self):
        client = Client()
        result = client.request(100, 'prepare', POLICY, hold_id=HOLD)
        self.assertTrue(result['prepared'])
        self.assertEqual(result['scope'], 'editor')
        client.request(100, 'prepare', POLICY, hold_id=HOLD)
        self.assertNotEqual(client.calls[0][2]['challenge'], client.calls[1][2]['challenge'])
        self.assertEqual(client.calls[0][2]['holdId'], client.calls[1][2]['holdId'])

    def test_omitted_foreign_or_ambiguous_evidence_cannot_be_used(self):
        params = {'challenge': 'a' * 64, 'policy': POLICY, 'holdId': HOLD}
        for key, value in [('schemaVersion', True), ('scope', 'workspace'), ('deploymentId', 'legacy'),
                           ('challenge', 'c' * 64), ('policy', dict(POLICY, revision=9)), ('sequence', True),
                           ('background', 'maybe'), ('idleForMs', -1), ('dirty', 0), ('warningShown', None),
                           ('holdRemainingMs', 15001), ('holdId', 'other')]:
            result = receipt(params, prepared=True); result[key] = value
            with self.subTest(key=key), self.assertRaises(EditorEvidenceError): evidence(result, DEPLOYMENT, params)
        for field in receipt(params):
            result = receipt(params); result.pop(field)
            with self.subTest(missing=field), self.assertRaises(EditorEvidenceError): evidence(result, DEPLOYMENT, params)
        result = receipt(params); result['files'] = []
        with self.assertRaises(EditorEvidenceError): evidence(result, DEPLOYMENT, params)

    def test_prepared_receipt_requires_saved_idle_current_hold_with_warning(self):
        params = {'challenge': 'a' * 64, 'policy': POLICY, 'holdId': HOLD}
        for key, value in [('dirty', True), ('background', 'busy'), ('background', 'unknown'),
                           ('holdRemainingMs', 0), ('warningShown', False), ('idleForMs', 2699999),
                           ('holdId', None), ('holdId', 'c' * 64)]:
            result = receipt(params, prepared=True); result[key] = value
            with self.subTest(key=key,value=value), self.assertRaises(EditorEvidenceError): evidence(result, DEPLOYMENT, params)

    def test_all_enumerated_hosts_are_sampled_with_distinct_challenges(self):
        client = Client(); hosts = {100: '1000', 101: '2000'}
        values = sample_editors(client, lambda: hosts, POLICY, action='status')
        self.assertEqual(set(values), set(hosts))
        self.assertFalse(any(value['prepared'] for value in values.values()))
        self.assertEqual(len({call[2]['challenge'] for call in client.calls}), 2)

    def test_new_window_or_pid_reuse_cancels_all_partial_preparations(self):
        for changed in ({100: '1001', 101: '2000'}, {100: '1000', 101: '2000', 102: '3000'}):
            client = Client(); samples = iter([{100: '1000', 101: '2000'}, changed])
            with self.assertRaises(EditorEvidenceError):
                sample_editors(client, lambda: next(samples), POLICY, action='prepare', hold_id=HOLD)
            self.assertEqual([(pid, method) for pid, method, _ in client.calls][-2:],
                             [(100, 'cloud_idle_cancel'), (101, 'cloud_idle_cancel')])

    def test_uncertain_preparation_cancels_even_the_host_whose_reply_was_lost(self):
        client = Client(); client.fail = 101
        with self.assertRaises(EditorEvidenceError):
            sample_editors(client, lambda: {100: '1000', 101: '2000', 102: '3000'}, POLICY, action='prepare', hold_id=HOLD)
        self.assertEqual([pid for pid, method, _ in client.calls if method == 'cloud_idle_cancel'], [100, 101, 102])

    def test_one_busy_window_cancels_the_other_prepared_windows(self):
        client = Client()
        def mutate(value):
            if client.calls[-1][0] == 101:
                value.update(prepared=False, background='busy', holdId=None, holdRemainingMs=0)
            return value
        client.mutate = mutate
        with self.assertRaises(EditorEvidenceError):
            sample_editors(client, lambda: {100: '1000', 101: '2000'}, POLICY, action='prepare', hold_id=HOLD)
        self.assertEqual([pid for pid, method, _ in client.calls if method == 'cloud_idle_cancel'], [100, 101])

    def test_slow_collection_cannot_return_expired_editor_holds(self):
        for elapsed in (14, 15, -1):
            client = Client(); times = iter([100, 100 + elapsed]); client.clock = lambda: next(times)
            with self.subTest(elapsed=elapsed), self.assertRaises(EditorEvidenceError):
                sample_editors(client, lambda: {100: '1000', 101: '2000'}, POLICY, action='prepare', hold_id=HOLD)
            self.assertEqual([pid for pid, method, _ in client.calls if method == 'cloud_idle_cancel'], [100, 101])
        client = Client(); times = iter([100, 102]); client.clock = lambda: next(times)
        values = sample_editors(client, lambda: {100: '1000', 101: '2000'}, POLICY, action='prepare', hold_id=HOLD)
        self.assertEqual([value['holdRemainingMs'] for value in values.values()], [12000, 12000])

    def test_no_hosts_and_invalid_enumeration_are_unknown_not_idle(self):
        for hosts in ({}, [], {True: '1000'}, {100: None}, {100: 'invalid'}):
            client = Client()
            with self.subTest(hosts=hosts), self.assertRaises(EditorEvidenceError): sample_editors(client, lambda: hosts, POLICY)
            self.assertEqual(client.calls, [])

    def test_policy_needs_explicit_valid_values_and_no_duration_fallback(self):
        for value in (None, {}, dict(POLICY, revision=True), dict(POLICY, warningMs=0),
                      dict(POLICY, disconnectMs=POLICY['warningMs']), dict(POLICY, extra=1)):
            with self.subTest(value=value), self.assertRaises(EditorEvidenceError): policy(value)
        self.assertEqual(policy({'revision': 1, 'warningMs': 100, 'disconnectMs': 200})['disconnectMs'], 200)

    def test_wire_parser_rejects_duplicates_nonfinite_and_oversized_documents(self):
        for raw in ('{"ok":true,"ok":false}', '{"state":NaN}', 'x' * 8193, b'\xff', '{}{}'):
            with self.subTest(raw=raw[:40]), self.assertRaises(EditorEvidenceError): parse(raw)

    def test_process_incarnation_parser_handles_parentheses_in_process_names(self):
        with TemporaryDirectory() as directory:
            proc = Path(directory); (proc / '100').mkdir()
            (proc / '100' / 'stat').write_text('100 (node (editor)) S ' + '0 ' * 18 + '123456 0 0')
            self.assertEqual(process_identity(proc, 100), '123456')
            (proc / '100' / 'stat').write_text('101 (node) S ' + '0 ' * 18 + '123456')
            with self.assertRaises(EditorEvidenceError): process_identity(proc, 100)

    def test_borrowed_enumeration_cannot_hide_a_new_window_by_mutating_the_same_dictionary(self):
        hosts = {100: '1000'}; reads = 0
        def enumerate_hosts():
            nonlocal reads
            reads += 1
            if reads > 1: hosts[101] = '2000'
            return hosts
        with self.assertRaises(EditorEvidenceError): sample_editors(Client(), enumerate_hosts, POLICY)

    def test_transport_uses_private_namespace_peer_identity_and_bounded_reply(self):
        # Filesystem ownership, Unix peer credentials and socket syscalls are
        # simulated on Windows. The actual framing/descriptor checks run here.
        for mode in ('ok', 'wrong_pid', 'wrong_uid', 'reused_pid', 'duplicate', 'oversize', 'foreign_target', 'socket_path'):
            with self.subTest(mode=mode), TemporaryDirectory() as directory:
                proc = Path(directory); registry = proc / 'registry'; registry.mkdir()
                bridge_id = '100-' + 'd' * 16
                (registry / ('bridge-' + bridge_id + '.json')).write_text('{}')
                descriptor = {'schemaVersion': 2, 'pid': 100, 'bridgeId': bridge_id, 'workspaceRoot': None,
                              'pipeName': '/tmp/editorlm-bridge-abcdef/bridge.sock', 'secret': 'e' * 64,
                              'createdAt': '2026-01-01T00:00:00Z', 'expiresAt': '2099-01-01T00:00:00Z',
                              'cloudIdle': {'schemaVersion': 1, 'deploymentId': DEPLOYMENT}}
                if mode == 'foreign_target': descriptor['cloudIdle']['deploymentId'] = 'legacy'
                if mode == 'socket_path': descriptor['pipeName'] = '/tmp/other/bridge.sock'
                calls = []
                class Channel:
                    def __enter__(self): return self
                    def __exit__(self, *args): pass
                    def settimeout(self, seconds): self.timeout = seconds
                    def connect(self, address): calls.append(address)
                    def getsockopt(self, *args):
                        return struct.pack('3i', 101 if mode == 'wrong_pid' else 100, 1001 if mode == 'wrong_uid' else 1000, 1000)
                    def sendall(self, raw): self.sent = json.loads(raw)
                    def recv(self, count):
                        if mode == 'oversize': return b'x' * count
                        result = receipt(self.sent['params'], prepared=True)
                        if mode == 'duplicate': return b'{"ok":true,"ok":false,"result":{}}\n'
                        return json.dumps({'ok': True, 'result': result}).encode() + b'\n'
                def metadata(path):
                    return SimpleNamespace(st_uid=1000, st_mode=(stat.S_IFSOCK | 0o700) if path.name == 'bridge.sock' else (stat.S_IFDIR | 0o700))
                identities = ['1000', '1001' if mode == 'reused_pid' else '1000']
                with patch('workspace_billing_editor.protected_path', return_value=registry), \
                     patch('workspace_billing_editor.protected_read', return_value=descriptor), \
                     patch('workspace_billing_editor.process_identity', side_effect=identities), \
                     patch('workspace_billing_editor.socket.SO_PEERCRED', 17, create=True), \
                     patch('workspace_billing_editor.socket.AF_UNIX', 1, create=True), \
                     patch('workspace_billing_editor.socket.socket', return_value=Channel()), \
                     patch.object(Path, 'lstat', metadata):
                    client = EditorClient(DEPLOYMENT, 1000, proc=proc)
                    if mode == 'ok':
                        self.assertTrue(client.request(100, 'prepare', POLICY, hold_id=HOLD)['prepared'])
                        self.assertEqual(calls, [str(proc / '100/root/tmp/editorlm-bridge-abcdef/bridge.sock')])
                    else:
                        with self.assertRaises(EditorEvidenceError): client.request(100, 'prepare', POLICY, hold_id=HOLD)


if __name__ == '__main__': unittest.main()
