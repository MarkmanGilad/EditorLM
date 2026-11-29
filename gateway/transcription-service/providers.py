"""Pinned provider transports. No redirects, proxy environment or arbitrary hosts.

Each adapter returns the shared result shape {"phrases": [...]}, so the workspace never
depends on a provider. Facts checked against the official documentation on 2026-11-28:
- OpenAI: POST https://api.openai.com/v1/audio/transcriptions, model gpt-transcribe,
  response {text, languages, usage}; no timestamps or speakers; 25 MB per file.
- Azure AI Speech fast transcription: POST {resource}.cognitiveservices.azure.com
  /speechtotext/transcriptions:transcribe?api-version=2025-10-15, multipart fields
  "audio" and "definition"; synchronous; phrases with offsetMilliseconds,
  durationMilliseconds, text and speaker when diarization is enabled; he-IL supported.
"""
import http.client
import json
import re
import uuid
from urllib.parse import urlsplit
from service import Fault

OPENAI_HOST = 'api.openai.com'
OPENAI_MODEL = 'gpt-transcribe'
AZURE_API = '2025-10-15'
AZURE_LOCALES = {'he': 'he-IL', 'en': 'en-US', 'ar': 'ar-IL', 'ru': 'ru-RU', 'fr': 'fr-FR', 'es': 'es-ES', 'de': 'de-DE'}
EXTENSIONS = {'audio/ogg': 'ogg', 'audio/mpeg': 'mp3', 'audio/wav': 'wav', 'audio/flac': 'flac'}
MAX_RESPONSE = 16 * 1024 * 1024


def multipart(fields):
    """fields: list of (name, filename or None, content type or None, bytes)."""
    boundary = 'editorlm-' + uuid.uuid4().hex
    body = bytearray()
    for name, filename, media, value in fields:
        body += f'--{boundary}\r\n'.encode()
        disposition = f'form-data; name="{name}"' + (f'; filename="{filename}"' if filename else '')
        body += f'Content-Disposition: {disposition}\r\n'.encode()
        if media: body += f'Content-Type: {media}\r\n'.encode()
        body += b'\r\n' + value + b'\r\n'
    body += f'--{boundary}--\r\n'.encode()
    return bytes(body), 'multipart/form-data; boundary=' + boundary


def send(connection, host, path, headers, body, timeout):
    c = connection(host, timeout=timeout)
    try:
        c.request('POST', path, body=body, headers=headers)
        r = c.getresponse(); raw = r.read(MAX_RESPONSE + 1)
        if len(raw) > MAX_RESPONSE: raise Fault('transcription_response_invalid', 502)
        if r.status == 429:
            try: wait = min(3600, max(2, int(r.getheader('Retry-After') or 5)))
            except ValueError: wait = 5
            raise Fault('transcription_unavailable', 429, wait)
        # 400/415 mean the audio was rejected; nothing was transcribed or billed by the provider.
        if r.status in (400, 413, 415, 422): raise Fault('transcription_audio_rejected', 400)
        if r.status != 200: raise Fault('transcription_unavailable', 502)
        try: return json.loads(raw)
        except Exception: raise Fault('transcription_response_invalid', 502) from None
    except Fault: raise
    except Exception: raise Fault('transcription_unavailable', 503) from None
    finally: c.close()


class OpenAI:
    """Route A: text only. Times come from EditorLM's local segmentation of short pieces."""

    def __init__(self, credential, *, connection=http.client.HTTPSConnection):
        self.credential, self.connection = credential, connection

    def transcribe(self, data, media, language=None):
        key = self.credential()
        if not isinstance(key, str) or not re.fullmatch(r'[A-Za-z0-9_\-]{20,512}', key): raise ValueError('invalid credential')
        fields = [('model', None, None, OPENAI_MODEL.encode()), ('response_format', None, None, b'json'),
                  ('file', 'audio.' + EXTENSIONS[media], media, data)]
        # gpt-transcribe takes a list of expected languages (`languages`), not the older single `language`.
        if language: fields.append(('languages[]', None, None, language.encode()))
        body, content_type = multipart(fields)
        value = send(self.connection, OPENAI_HOST, '/v1/audio/transcriptions',
                     {'Authorization': 'Bearer ' + key, 'Content-Type': content_type}, body, 300)
        if not isinstance(value, dict) or not isinstance(value.get('text'), str): raise Fault('transcription_response_invalid', 502)
        return dict(phrases=[dict(text=value['text'])] if value['text'].strip() else [])


class HostedOpenAI:
    """Use the provider key in the same Edge project as embeddings.

    The server owns only a transcription-specific caller credential. Both the
    Edge project and its public key come from the protected account deployment.
    """
    def __init__(self, project_ref, publishable_key, caller, session_token, *, connection=http.client.HTTPSConnection):
        if (not re.fullmatch(r'[a-z]{20}', project_ref)
                or not re.fullmatch(r'sb_publishable_[A-Za-z0-9_-]+', publishable_key)
                or not re.fullmatch(r'[A-Za-z0-9_-]{43}', caller)):
            raise ValueError('invalid transcription service configuration')
        self.host = project_ref + '.supabase.co'
        self.publishable_key, self.caller, self.connection = publishable_key, caller, connection
        self.session_token = session_token

    def transcribe(self, data, media, language=None):
        headers = {'apikey': self.publishable_key, 'x-editorlm-service': self.caller, 'Content-Type': media,
                   'Authorization': 'Bearer ' + self.session_token()}
        if language: headers['x-editorlm-language'] = language
        result = send(self.connection, self.host, '/functions/v1/transcription-provider', headers, data, 180)
        if not isinstance(result, dict) or not isinstance(result.get('text'), str):
            raise Fault('transcription_response_invalid', 502)
        return dict(phrases=[dict(text=result['text'])] if result['text'].strip() else [])


class Azure:
    """Route C: provider phrase times and speaker labels, synchronous fast transcription."""

    def __init__(self, endpoint, credential, *, max_speakers=6, connection=http.client.HTTPSConnection):
        u = urlsplit(endpoint)
        if (u.scheme != 'https' or not re.fullmatch(r'[a-z0-9-]+\.cognitiveservices\.azure\.com', u.hostname or '')
                or u.port not in (None, 443) or u.username or u.password or u.query or u.fragment or u.path not in ('', '/')):
            raise ValueError('invalid Azure endpoint')
        if type(max_speakers) is not int or not 2 <= max_speakers <= 35: raise ValueError('invalid speaker bound')
        self.host, self.credential, self.max_speakers, self.connection = u.hostname, credential, max_speakers, connection

    def transcribe(self, data, media, language=None):
        headers = self.credential()
        if set(headers) not in ({'Authorization'}, {'Ocp-Apim-Subscription-Key'}): raise ValueError('invalid credential')
        definition = dict(diarization=dict(enabled=True, maxSpeakers=self.max_speakers), profanityFilterMode='None')
        if language: definition['locales'] = [AZURE_LOCALES[language]]
        body, content_type = multipart([('audio', 'audio.' + EXTENSIONS[media], media, data),
                                        ('definition', None, 'application/json', json.dumps(definition).encode())])
        value = send(self.connection, self.host, '/speechtotext/transcriptions:transcribe?api-version=' + AZURE_API,
                     {**headers, 'Content-Type': content_type}, body, 900)
        phrases = value.get('phrases') if isinstance(value, dict) else None
        if not isinstance(phrases, list): raise Fault('transcription_response_invalid', 502)
        result = []
        for phrase in phrases:
            if not isinstance(phrase, dict) or not isinstance(phrase.get('text'), str): raise Fault('transcription_response_invalid', 502)
            offset, duration = phrase.get('offsetMilliseconds'), phrase.get('durationMilliseconds')
            if type(offset) is not int or type(duration) is not int or offset < 0 or duration <= 0:
                raise Fault('transcription_response_invalid', 502)
            item = dict(text=phrase['text'], startMs=offset, endMs=offset + duration)
            if phrase.get('speaker') is not None:
                if type(phrase['speaker']) is not int: raise Fault('transcription_response_invalid', 502)
                item['speaker'] = str(phrase['speaker'])
            result.append(item)
        return dict(phrases=result)
