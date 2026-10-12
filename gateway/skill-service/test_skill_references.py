import hashlib
import json
import shutil
import tempfile
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi import HTTPException
from fastapi.testclient import TestClient

import app as service
from skill_store import ROOT, SkillStore
from release_skill import build_release_manifest


class SkillReferenceTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = SkillStore()

    def test_every_core_and_reference_is_exact_original_bytes(self):
        self.assertEqual(len(self.store.manifest['skills']), 12)
        self.assertEqual(len(self.store.manifest['references']), 9)
        for name, record in self.store.manifest['skills'].items():
            core = self.store.load(name)
            original = (ROOT / 'skills' / record['directory'] / 'SKILL.md').read_bytes()
            self.assertEqual(core.body.encode(), original)
            self.assertEqual(core.sha256, hashlib.sha256(original).hexdigest())
            if record['references']:
                refs, remaining = self.store.load_references(name, core.version, list(record['references']))
                self.assertEqual(remaining, [])
                for ref in refs:
                    original = (ROOT / self.store.manifest['references'][ref['id']]['file']).read_bytes()
                    self.assertEqual(ref['body'].encode(), original)
                    self.assertEqual(ref['sha256'], hashlib.sha256(original).hexdigest())

    def test_unknown_undeclared_and_stale_requests_fail(self):
        core = self.store.load('editorlm-draft')
        for ids, error in [(['unknown'], 'skill_reference_not_found'),
                           (['shared.source-references', 'medical.topic-summary'], 'skill_reference_not_declared')]:
            with self.assertRaisesRegex(KeyError, error):
                self.store.load_references(core.name, core.version, ids)
        with self.assertRaisesRegex(ValueError, 'skill_binding_stale'):
            self.store.load_references(core.name, '0.0.0', ['shared.hebrew'])
        for ids in ([], ['shared.hebrew', 'shared.hebrew']):
            with self.assertRaisesRegex(ValueError, 'invalid_reference_ids'):
                self.store.load_references(core.name, core.version, ids)

    def test_packing_stops_before_first_nonfitting_body_without_skipping(self):
        store = SkillStore()
        core = store.load('editorlm-finalize')
        ids = ['finalize.docx-templates', 'shared.hebrew', 'shared.source-references']
        for reference_id, cost in zip(ids, [6000, 4000, 100]):
            reference, _ = store._references[reference_id]
            store._references[reference_id] = (reference, cost)
        refs, remaining = store.load_references(core.name, core.version, ids)
        self.assertEqual([ref['id'] for ref in refs], ids[:1])
        self.assertEqual(remaining, ids[1:])
        next_refs, rest = store.load_references(core.name, core.version, remaining)
        self.assertEqual([ref['id'] for ref in next_refs], ids[1:])
        self.assertEqual(rest, [])

    def test_closed_catalog_rejects_orphans_unknown_ids_and_undeclared_files(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            for name in ['manifest.json', 'PROTECTION.md', 'skills', 'shared-references']:
                source = ROOT / name
                if source.is_dir():
                    shutil.copytree(source, root / name)
                else:
                    shutil.copyfile(source, root / name)
            original = json.loads((root / 'manifest.json').read_bytes())
            for directory in ['shared-references', 'skills/draft/references']:
                orphan = root / directory / 'orphan.md'
                orphan.parent.mkdir(parents=True, exist_ok=True)
                orphan.write_text('Undeclared body', encoding='utf-8')
                with self.assertRaisesRegex(RuntimeError, 'invalid_skill_manifest'):
                    SkillStore(root)
                orphan.unlink()
            for mutate in [
                lambda m: m['skills']['editorlm-draft']['references'].update({'unknown': 'always'}),
                lambda m: m['references'].update({'unconsumed': {'file': 'shared-references/missing.md', 'capability': 'editorlm.core'}}),
                lambda m: m['skills']['editorlm-embedding'].pop('references'),
            ]:
                manifest = json.loads(json.dumps(original))
                mutate(manifest)
                (root / 'manifest.json').write_text(json.dumps(manifest), encoding='utf-8')
                with self.assertRaisesRegex(RuntimeError, 'invalid_skill_manifest'):
                    SkillStore(root)

    def test_shared_reference_changes_bump_all_and_only_consuming_cores_once(self):
        base = self.store.manifest
        result = build_release_manifest(base, {'draft'}, changed_reference_files={'shared-references/source-references.md'})
        for name, record in base['skills'].items():
            changed = record['directory'] == 'draft' or 'shared.source-references' in record['references']
            old = record['version'].split('.')
            expected = '.'.join([*old[:2], str(int(old[2]) + int(changed))])
            self.assertEqual(result['skills'][name]['version'], expected)
        self.assertEqual(result['references'], base['references'])

    def test_single_owner_reference_bumps_only_its_core(self):
        base = self.store.manifest
        result = build_release_manifest(base, set(), changed_reference_files={'skills/finalize/references/docx-templates.md'})
        self.assertEqual([name for name in base['skills'] if base['skills'][name]['version'] != result['skills'][name]['version']], ['editorlm-finalize'])

    def test_request_uses_cached_body_and_digest(self):
        core = self.store.load('editorlm-draft')
        with patch.object(Path, 'read_bytes', side_effect=AssertionError('request read')), \
             patch('skill_store.hashlib.sha256', side_effect=AssertionError('request hash')):
            self.store.load(core.name)
            self.store.load_references(core.name, core.version, ['shared.hebrew'])


class SkillReferenceAuthorizationTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(service.app)
        self.headers = {'Authorization': 'Bearer test', 'X-EditorLM-Client-Version': '99.0.0',
                        'X-Client-Request-Id': '36b7d3c8-e312-4bad-958b-bd9d1a671fad',
                        'X-EditorLM-Capability-Version': '1.0.0'}

    def request(self, name, ids, version=None):
        return self.client.post('/v1/skills/references/get', headers=self.headers,
                                json={'name': name, 'version': version or service.store.load(name).version,
                                      'reference_ids': ids, 'capabilities': [{'id': 'medical.il-disability', 'version': '1.0.0'}]})

    def test_core_and_reference_permissions_are_both_checked(self):
        with patch.object(service, 'authorize_skill_request', AsyncMock()), \
             patch.object(service, 'authorize_capability', AsyncMock()) as authorize:
            result = self.request('editorlm-medical-evidence-classification', ['medical.topic-summary', 'shared.source-references'])
            self.assertEqual(result.status_code, 200, result.text)
            self.assertEqual(authorize.await_count, 2)
            authorize.reset_mock()
            result = self.request('editorlm-evidence-assessment', ['evidence.medical-gaps'])
            self.assertEqual(result.status_code, 200, result.text)
            authorize.assert_awaited_once_with('Bearer test', 'medical.il-disability', '1.0.0')

    def test_permission_failure_stale_binding_and_undeclared_tail_expose_no_body(self):
        with patch.object(service, 'authorize_skill_request', AsyncMock()), \
             patch.object(service, 'authorize_capability', AsyncMock(side_effect=HTTPException(403, 'capability_entitlement_required'))):
            denied = self.request('editorlm-evidence-assessment', ['shared.source-references', 'evidence.medical-gaps'])
            self.assertEqual(denied.status_code, 403)
            self.assertNotIn('body', denied.json())
            stale = self.request('editorlm-draft', ['shared.hebrew'], '0.0.0')
            self.assertEqual(stale.json(), {'error': 'skill_binding_stale'})
            undeclared = self.request('editorlm-draft', ['shared.hebrew', 'medical.topic-summary'])
            self.assertEqual(undeclared.json(), {'error': 'skill_reference_not_declared'})

    def test_tool_guide_route_is_retired_and_health_validates_references(self):
        self.assertEqual(self.client.post('/v1/project-tools/get', json={}).status_code, 404)
        with patch.object(service.store, 'validate_catalog', side_effect=RuntimeError('invalid_skill_manifest')):
            self.assertEqual(self.client.get('/healthz').status_code, 503)


if __name__ == '__main__':
    unittest.main()
