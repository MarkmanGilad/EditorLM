"""Safety checks for DNS renewal and the proposed provisioning permission scope."""
import importlib.util
from pathlib import Path
import unittest
from urllib.error import HTTPError


def load(name):
    spec = importlib.util.spec_from_file_location(name, Path(__file__).with_name(name + '.py'))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


dns = load('azure-dns-hook')
role = load('automation-role')
OWN = 'a' * 43
OTHER = 'b' * 43


class DnsTests(unittest.TestCase):
    def test_challenge_refuses_other_domains_and_invalid_values(self):
        for domain in [dns.ZONE, '*.' + dns.ZONE]:
            self.assertEqual(dns.challenge({'CERTBOT_DOMAIN': domain, 'CERTBOT_VALIDATION': OWN}), OWN)
        for domain in ['editorlm.com', 'cloud.editorlm.com', dns.ZONE + '.evil.invalid']:
            with self.assertRaises(ValueError):
                dns.challenge({'CERTBOT_DOMAIN': domain, 'CERTBOT_VALIDATION': OWN})
        with self.assertRaises(ValueError):
            dns.challenge({'CERTBOT_DOMAIN': dns.ZONE, 'CERTBOT_VALIDATION': '../other-record'})

    def test_cleanup_retains_another_challenge_and_its_ttl(self):
        record = {'etag': 'v1', 'properties': {'TTL': 300, 'TXTRecords': [{'value': [OWN]}, {'value': [OTHER]}]}}
        result = dns.mutate(record, OWN, True)
        self.assertEqual(result['properties'], {'TTL': 300, 'TXTRecords': [{'value': [OTHER]}]})
        self.assertEqual(len(record['properties']['TXTRecords']), 2)
        self.assertIsNone(dns.mutate({'properties': {'TXTRecords': [{'value': [OWN]}]}}, OWN, True))

    def test_concurrent_creation_retries_with_fresh_record_and_preserves_other_value(self):
        writes = []
        state = {'record': None}

        def send(method, url, headers, body=None):
            if url == dns.IDENTITY_URL:
                self.assertEqual(headers, {'Metadata': 'true'})
                return {'access_token': 'test-token-never-logged'}
            self.assertEqual(url, dns.RECORD_URL)
            if method == 'GET':
                if state['record'] is None:
                    raise HTTPError(url, 404, '', {}, None)
                return state['record']
            writes.append((method, dict(headers), body))
            if len(writes) == 1:
                state['record'] = {'etag': 'v2', 'properties': {'TTL': 120, 'TXTRecords': [{'value': [OTHER]}]}}
                raise HTTPError(url, 412, '', {}, None)
            state['record'] = body

        dns.update(OWN, False, send, lambda _: None)
        self.assertEqual(writes[0][1]['If-None-Match'], '*')
        self.assertEqual(writes[1][1]['If-Match'], 'v2')
        self.assertEqual(state['record']['properties']['TXTRecords'], [{'value': [OTHER]}, {'value': [OWN]}])

    def test_cleanup_without_own_value_does_not_write_or_delete(self):
        calls = []

        def send(method, url, headers, body=None):
            calls.append(method)
            if url == dns.IDENTITY_URL:
                return {'access_token': 'test'}
            return {'etag': 'v3', 'properties': {'TXTRecords': [{'value': [OTHER]}]}}

        dns.update(OWN, True, send)
        self.assertEqual(calls, ['GET', 'GET'])

    def test_existing_record_without_etag_fails_before_mutation(self):
        calls = []

        def send(method, url, headers, body=None):
            calls.append(method)
            return {'access_token': 'test'} if url == dns.IDENTITY_URL else {'properties': {}}

        with self.assertRaisesRegex(RuntimeError, 'concurrency'):
            dns.update(OWN, False, send)
        self.assertEqual(calls, ['GET', 'GET'])


class RoleTests(unittest.TestCase):
    def test_role_is_confined_and_cannot_delete_documents_or_change_network_security(self):
        definition = role.definition()
        self.assertEqual(definition['AssignableScopes'], [role.SCOPE])
        self.assertEqual(definition['DataActions'], [])
        for action in definition['Actions'] + definition['DataActions']:
            self.assertNotIn('*', action)
            self.assertNotIn('Microsoft.Authorization/', action)
            self.assertNotIn('publicIPAddresses', action)
            self.assertNotIn('networkSecurityGroups', action)
            self.assertNotIn('Microsoft.KeyVault/', action)
            self.assertNotIn('Microsoft.Storage/', action)
        self.assertNotIn('Microsoft.Compute/disks/delete', definition['Actions'])
        self.assertIn('Microsoft.Compute/virtualMachines/deallocate/action', definition['Actions'])

    def test_transfer_access_is_separate_and_scoped_to_its_storage(self):
        principal = '77000000-0000-4000-8000-000000000011'
        delegation, data = role.transfer_bindings(principal)
        account = role.SCOPE + '/providers/Microsoft.Storage/storageAccounts/editorlmtransfers'
        self.assertEqual(delegation['scope'], account)
        self.assertEqual(delegation['roleDefinitionId'], 'db58b8e5-c6ad-4a2a-8342-4190687cbf4a')
        self.assertEqual(data['scope'], account + '/blobServices/default/containers/transfers')
        self.assertEqual(data['roleDefinitionId'], 'ba92f5b4-2d11-453d-a403-e96b0029c9fe')
        self.assertTrue(all(item['principalId'] == principal and item['principalType'] == 'ServicePrincipal'
                            for item in (delegation, data)))
        with self.assertRaises(ValueError):
            role.transfer_bindings('../wrong-principal')


if __name__ == '__main__':
    unittest.main()
