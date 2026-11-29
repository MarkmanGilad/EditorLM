"""Obtain short-lived Speech credentials from the Azure VM identity."""
from http.client import HTTPConnection
import json
from threading import Lock
from time import time
from service import Fault


class SpeechIdentity:
    def __init__(self):
        self.lock = Lock()
        self.token, self.expires = None, 0

    def __call__(self):
        with self.lock:
            if self.expires < time()+120:
                connection = HTTPConnection('169.254.169.254',timeout=5)
                try:
                    connection.request('GET','/metadata/identity/oauth2/token?api-version=2018-02-01&resource=https%3A%2F%2Fcognitiveservices.azure.com%2F',headers={'Metadata':'true'})
                    response = connection.getresponse()
                    raw = response.read(65537)
                    if response.status != 200 or len(raw)>65536: raise ValueError()
                    payload = json.loads(raw)
                    token, expires = payload['access_token'], int(payload['expires_on'])
                    if not isinstance(token,str) or not token or any(c.isspace() for c in token) or expires<=time()+120:
                        raise ValueError()
                    self.token, self.expires = token, expires
                except (OSError,ValueError,TypeError,KeyError):
                    raise Fault('transcription_unavailable',503) from None
                finally: connection.close()
            return {'Authorization':'Bearer '+self.token}
