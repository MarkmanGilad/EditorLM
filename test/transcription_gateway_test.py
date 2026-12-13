"""Offline transcription gateway acceptance; synthetic audio, fake providers, no paid calls."""
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import threading
from concurrent.futures import ThreadPoolExecutor
import unittest
from unittest.mock import patch
import uuid
from types import SimpleNamespace
ROOT = Path(__file__).resolve().parents[1]
# The OCR and transcription deployments both have top-level app/service
# modules. A combined discovery run must not import one service into the other.
with patch.dict(sys.modules), patch.object(sys, "path", [str(ROOT/'gateway/transcription-service'), *sys.path]):
    for name in ("app", "service", "duration", "providers", "token_policy"):
        sys.modules.pop(name, None)
    from service import Service, Fault, RESULT_RETENTION_SECONDS
    import app as transcription_app
    from app import Application
    from providers import OpenAI, Azure
    from token_policy import TokenPolicy


def uid(): return str(uuid.uuid4())


class XorCipher:
    """Test-only reversible cipher that proves the stored blob is not the plaintext."""
    def encrypt(self, data, associated): return bytes(b ^ 0x5A for b in data) + hashlib.sha256(associated).digest()
    def decrypt(self, sealed, associated):
        if sealed[-32:] != hashlib.sha256(associated).digest(): raise ValueError('wrong job')
        return bytes(b ^ 0x5A for b in sealed[:-32])


class Policy:
    def __init__(self): self.actions = []
    def authenticate(self, token): return self.owner
    def admit(self, owner, provider): self.actions.append(('admit', provider))
    def reserve(self, owner, job, recording, provider, duration, sha, language): self.actions.append(('reserve', job, duration))
    def before_submit(self, owner, job): self.actions.append(('dispatch', job))
    def capture(self, owner, job, recording, provider, duration, receipt): self.actions.append(('capture', job, duration))
    def release(self, owner, job, outcome, failure): self.actions.append(('release', job))
    def status(self, owner): return dict(ok=True)


class Provider:
    def __init__(self, replies): self.replies, self.calls = list(replies), 0
    def transcribe(self, data, media, language):
        self.calls += 1
        reply = self.replies.pop(0)
        if isinstance(reply, Exception): raise reply
        return reply


AUDIO = b'synthetic opus bytes'
SHA = hashlib.sha256(AUDIO).hexdigest()


class ServiceTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.now = 1_000_000.0
        self.policy = Policy(); self.owner = uid(); self.policy.owner = self.owner
        self.recording = uid()
    def service(self, provider, name='openai'):
        return Service(Path(self.temp.name)/'jobs.sqlite', {name: provider}, self.policy, XorCipher(), clock=lambda: self.now)
    def submit(self, service, job, name='openai'):
        return service.submit(self.owner, job, self.recording, name, AUDIO, SHA, 20_000, 'audio/ogg', 'he')
    def count(self, verb): return sum(1 for action in self.policy.actions if action[0] == verb)

    def test_result_is_retained_encrypted_until_acknowledged_then_deleted_and_charged_once(self):
        provider = Provider([dict(phrases=[dict(text='יש כאב')])]); service = self.service(provider); job = uid()
        result = self.submit(service, job)
        self.assertEqual(result['result'], dict(phrases=[dict(text='יש כאב')]))
        with service.db() as db: stored = db.execute('SELECT result FROM jobs WHERE id=?', (job,)).fetchone()[0]
        self.assertNotIn('יש כאב'.encode(), stored)
        service.acknowledge(self.owner, job, result['resultSha256'])
        service.acknowledge(self.owner, job, result['resultSha256'])
        with service.db() as db: self.assertIsNone(db.execute('SELECT result FROM jobs WHERE id=?', (job,)).fetchone()[0])
        self.assertEqual((self.count('reserve'), provider.calls), (1, 1))
        self.assertEqual(self.count('capture'), 2)  # idempotent at the ledger: same job ID

    def test_scheduled_purge_deletes_expired_results_without_any_request(self):
        provider = Provider([dict(phrases=[dict(text='א')])]); service = self.service(provider); job = uid()
        self.submit(service, job)
        self.now += RESULT_RETENTION_SECONDS + 1
        stop = service.schedule_purge(0.01)
        try:
            for _ in range(200):
                with service.db() as db: row = db.execute('SELECT result,state FROM jobs WHERE id=?', (job,)).fetchone()
                if row['state'] == 'expired': break
                import time; time.sleep(0.01)
        finally: stop()
        self.assertEqual((row['result'], row['state']), (None, 'expired'))

    def test_disconnect_after_provider_before_save_recovers_without_second_call_or_charge(self):
        provider = Provider([dict(phrases=[dict(text='שלום')])]); service = self.service(provider); job = uid()
        first = self.submit(service, job)  # the workspace never received this answer
        again = self.submit(service, job)
        polled = service.poll(self.owner, job)
        self.assertEqual(again['resultSha256'], first['resultSha256'])
        self.assertEqual(polled['result'], first['result'])
        self.assertEqual((provider.calls, self.count('reserve'), self.count('capture'), self.count('release')), (1, 1, 0, 0))

    def test_expired_retention_resends_under_the_same_reservation_at_editorlm_cost(self):
        provider = Provider([dict(phrases=[dict(text='א')]), dict(phrases=[dict(text='א')])]); service = self.service(provider); job = uid()
        self.submit(service, job)
        self.now += RESULT_RETENTION_SECONDS + 1
        with self.assertRaisesRegex(Fault, 'result_expired'): service.poll(self.owner, job)
        with service.db() as db: self.assertIsNone(db.execute('SELECT result FROM jobs WHERE id=?', (job,)).fetchone()[0])
        result = self.submit(service, job)
        service.acknowledge(self.owner, job, result['resultSha256'])
        self.assertEqual((provider.calls, self.count('reserve'), self.count('capture')), (2, 1, 1))

    def test_lost_provider_answer_is_retried_without_new_reservation_and_rejected_audio_releases(self):
        provider = Provider([ConnectionError('reset'), dict(phrases=[])]); service = self.service(provider); job = uid()
        with self.assertRaisesRegex(Fault, 'submission_unknown'): self.submit(service, job)
        self.assertEqual(self.submit(service, job)['result'], dict(phrases=[]))
        self.assertEqual((provider.calls, self.count('reserve'), self.count('release')), (2, 1, 0))
        rejected = Provider([Fault('transcription_audio_rejected', 400)]); service = self.service(rejected); other = uid()
        with self.assertRaisesRegex(Fault, 'audio_rejected'): self.submit(service, other)
        self.assertEqual(self.policy.actions[-1], ('release', other))

    def test_concurrent_duplicate_while_reserving_uses_one_hold_and_one_provider_call(self):
        adapter = Provider([dict(phrases=[])])
        service = self.service(adapter)
        job, entered, resume = uid(), threading.Event(), threading.Event()
        reserve = self.policy.reserve
        def paused(*args):
            reserve(*args)
            entered.set()
            if not resume.wait(5): raise RuntimeError("reservation test timed out")
        self.policy.reserve = paused
        with ThreadPoolExecutor(max_workers=1) as pool:
            first = pool.submit(self.submit, service, job)
            try:
                self.assertTrue(entered.wait(5))
                self.assertEqual(self.submit(service, job), dict(status='running'))
            finally:
                resume.set()
            self.assertEqual(first.result(timeout=5)['status'], 'succeeded')
        self.assertEqual((self.count('reserve'), self.count('dispatch'), adapter.calls), (1, 1, 1))

    def test_job_fields_are_pinned_and_invalid_results_never_reach_the_workspace(self):
        service = self.service(Provider([dict(phrases=[dict(text='x', startMs=5, endMs=2)])])); job = uid()
        with self.assertRaisesRegex(Fault, 'submission_unknown'): self.submit(service, job)
        with self.assertRaisesRegex(Fault, 'request_invalid'):
            service.submit(self.owner, job, self.recording, 'openai', AUDIO, SHA, 21_000, 'audio/ogg', 'he')
        with self.assertRaisesRegex(Fault, 'request_invalid'):
            service.submit(self.owner, uid(), self.recording, 'azure', AUDIO, SHA, 20_000, 'audio/ogg', 'he')
        with self.assertRaisesRegex(Fault, 'request_invalid'):
            service.submit(self.owner, uid(), self.recording, 'openai', AUDIO, '0'*64, 20_000, 'audio/ogg', 'he')


class ApplicationTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(); self.addCleanup(self.temp.cleanup)
        self.policy = Policy(); self.policy.owner = uid()
        self.provider = Provider([dict(phrases=[dict(text='שלום', startMs=0, endMs=900, speaker='1')])])
        self.app = Application(Path(self.temp.name)/'jobs.sqlite', {'azure': self.provider}, self.policy, XorCipher())
        self.addCleanup(self.app.stop_purge)
        meter = patch.object(transcription_app, 'measured_duration', return_value=5244)
        self.measure = meter.start()
        self.addCleanup(meter.stop)
    def call(self, method, path, body=b'', **headers):
        env = dict(REQUEST_METHOD=method, PATH_INFO=path, QUERY_STRING='', HTTP_AUTHORIZATION='Bearer verified',
                   CONTENT_LENGTH=str(len(body)), **{'wsgi.input': io.BytesIO(body)}, **headers)
        captured = {}
        raw = b''.join(self.app(env, lambda status, headers: captured.update(status=int(status.split()[0]))))
        return captured['status'], json.loads(raw)
    def test_provider_is_admitted_before_audio_is_read_and_result_round_trips(self):
        job = uid()
        status, value = self.call('PUT', f'/v1/transcriptions/{job}', AUDIO, CONTENT_TYPE='audio/ogg', HTTP_X_TRANSCRIPTION_PROVIDER='azure',
                                  HTTP_X_RECORDING_ID=uid(), HTTP_X_CONTENT_SHA256=SHA, HTTP_X_AUDIO_DURATION_MS='60000',
                                  HTTP_X_TRANSCRIPTION_LANGUAGE='he')
        self.assertEqual((status, value['result']['phrases'][0]['speaker']), (200, '1'))
        self.assertEqual(self.policy.actions[0], ('admit', 'azure'))
        self.measure.assert_called_once_with(AUDIO, 'audio/ogg', 'azure')
        self.assertIn(('reserve', job, 5244), self.policy.actions)
        status, value = self.call('POST', f'/v1/transcriptions/{job}/ack', json.dumps(dict(resultSha256=value['resultSha256'])).encode(),
                                  CONTENT_TYPE='application/json')
        self.assertEqual((status, value), (200, dict(status='acknowledged')))
        status, value = self.call('PUT', f'/v1/transcriptions/{uid()}', AUDIO, CONTENT_TYPE='audio/ogg', HTTP_X_TRANSCRIPTION_PROVIDER='whisper')
        self.assertEqual((status, value['code']), (400, 'transcription_request_invalid'))
        status, _ = self.call('PUT', f'/v1/transcriptions/{uid()}', AUDIO, CONTENT_TYPE='audio/ogg', HTTP_X_TRANSCRIPTION_PROVIDER='openai',
                              HTTP_X_RECORDING_ID=uid(), HTTP_X_CONTENT_SHA256=SHA, HTTP_X_AUDIO_DURATION_MS='20000')
        self.assertEqual(status, 400)  # no OpenAI adapter configured in this deployment


class Connection:
    def __init__(self, status, payload): self.status, self.payload, self.requests = status, payload, []
    def __call__(self, host, timeout):
        outer = self
        class C:
            def request(self, method, path, body, headers): outer.requests.append((host, method, path, body, headers))
            def getresponse(self):
                return SimpleNamespace(status=outer.status, read=lambda n: json.dumps(outer.payload).encode(), getheader=lambda name: None)
            def close(self): pass
        return C()


class AdapterTests(unittest.TestCase):
    def test_openai_adapter_sends_gpt_transcribe_and_returns_one_untimed_phrase(self):
        connection = Connection(200, dict(text=' שלום עולם ', languages=[dict(code='he')], usage={}))
        result = OpenAI(lambda: 'sk-' + 'a'*40, connection=connection).transcribe(AUDIO, 'audio/ogg', 'he')
        self.assertEqual(result, dict(phrases=[dict(text=' שלום עולם ')]))
        host, method, path, body, headers = connection.requests[0]
        self.assertEqual((host, method, path), ('api.openai.com', 'POST', '/v1/audio/transcriptions'))
        self.assertIn(b'gpt-transcribe', body); self.assertIn(b'name="languages[]"', body); self.assertNotIn(b'name="language"', body); self.assertIn(AUDIO, body)
        self.assertEqual(OpenAI(lambda: 'sk-' + 'a'*40, connection=Connection(200, dict(text=''))).transcribe(AUDIO, 'audio/ogg'), dict(phrases=[]))
        with self.assertRaisesRegex(Fault, 'audio_rejected'):
            OpenAI(lambda: 'sk-' + 'a'*40, connection=Connection(400, {})).transcribe(AUDIO, 'audio/ogg')
    def test_azure_adapter_maps_phrases_to_times_and_speakers_with_hebrew_locale(self):
        connection = Connection(200, dict(durationMilliseconds=5000, combinedPhrases=[dict(text='x')], phrases=[
            dict(offsetMilliseconds=200, durationMilliseconds=1300, text='יש כאב', speaker=1, locale='he-IL', confidence=0.9),
            dict(offsetMilliseconds=1600, durationMilliseconds=900, text='לא', speaker=2)]))
        azure = Azure('https://editorlm-speech.cognitiveservices.azure.com', lambda: {'Ocp-Apim-Subscription-Key': 'k'}, connection=connection)
        self.assertEqual(azure.transcribe(AUDIO, 'audio/ogg', 'he'), dict(phrases=[
            dict(text='יש כאב', startMs=200, endMs=1500, speaker='1'), dict(text='לא', startMs=1600, endMs=2500, speaker='2')]))
        host, _, path, body, _ = connection.requests[0]
        self.assertEqual(host, 'editorlm-speech.cognitiveservices.azure.com')
        self.assertEqual(path, '/speechtotext/transcriptions:transcribe?api-version=2025-10-15')
        self.assertIn(b'"he-IL"', body); self.assertIn(b'"diarization"', body)
        with self.assertRaises(ValueError): Azure('https://evil.example.com', lambda: {})
        with self.assertRaisesRegex(Fault, 'response_invalid'):
            Azure('https://a.cognitiveservices.azure.com', lambda: {'Authorization': 'Bearer t'},
                  connection=Connection(200, dict(phrases=[dict(text='x', offsetMilliseconds=-1, durationMilliseconds=1)]))).transcribe(AUDIO, 'audio/ogg')


class TokenPolicyTests(unittest.TestCase):
    def setUp(self):
        self.owner = uid(); self.calls = []; self.providers = ['openai', 'azure']
        authority = SimpleNamespace(authenticate=lambda token: self.owner,
            status=lambda token: dict(allowed=True, remainingTokens=500000),
            approval=lambda token: dict(approved=True, consentVersion='transcription-2026-12-v1', providers=self.providers),
            action=lambda *args: self.calls.append(args) or dict(state='reserved', dispatched=True, chargedTokens=57))
        self.policy = TokenPolicy(authority, 'transcription-2026-12-v1', dict(openai=170, azure=None))
        self.policy.authenticate('verified')
    def test_unpriced_or_unconsented_provider_is_refused_before_any_ledger_action(self):
        with self.assertRaisesRegex(Fault, 'provider_unavailable'): self.policy.reserve(self.owner, uid(), uid(), 'azure', 60000)
        self.providers = ['azure']
        with self.assertRaisesRegex(Fault, 'consent_required'): self.policy.reserve(self.owner, uid(), uid(), 'openai', 60000)
        self.assertEqual(self.calls, [])
        self.providers = ['openai']
        job, recording = uid(), uid()
        self.policy.reserve(self.owner, job, recording, 'openai', 20000)
        self.policy.capture(self.owner, job, recording, 'openai', 20000)
        self.assertEqual([call[2] for call in self.calls], ['reserve', 'capture'])
        self.assertEqual(self.calls[0][3:], (recording, 'openai', 20000))


if __name__ == '__main__': unittest.main()
