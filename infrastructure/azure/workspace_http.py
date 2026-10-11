"""Shared controller HTTP transport and errors, including script-mode startup."""
import json
import requests

class Fault(Exception):
    def __init__(self, code, status=503):
        self.code, self.status = code, status
        super().__init__(code)

class Http:
    def __init__(self, *, timeout=(5, 25), max_bytes=2 * 1024 * 1024):
        if type(max_bytes) is not int or not 1 <= max_bytes <= 12 * 1024 * 1024:
            raise ValueError('provider_response_limit_invalid')
        self.timeout = timeout
        self.max_bytes = max_bytes
        self.session = requests.Session()
        self.session.trust_env = False

    def call(self, method, url, *, headers=None, body=None, data=None, raw=False):
        try:
            with self.session.request(method, url, headers=headers, json=body, data=data,
                    timeout=self.timeout, allow_redirects=False, stream=True) as response:
                chunks, size = [], 0
                for chunk in response.iter_content(65536):
                    size += len(chunk)
                    if size > self.max_bytes:
                        raise Fault('provider_response_invalid')
                    chunks.append(chunk)
                content = b''.join(chunks)
                value = content if raw else json.loads(content) if content else None
                return response.status_code, dict(response.headers), value
        except (requests.RequestException, ValueError):
            raise Fault('provider_unavailable') from None
