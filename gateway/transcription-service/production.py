"""WSGI factory for the private EditorLM credits deployment."""
import json
import os
from functools import partial
from pathlib import Path
import psycopg
from psycopg.conninfo import conninfo_to_dict

from app import Application
from cipher import ResultCipher
from credit_policy import CreditPolicy
from duration import measured_duration
from providers import Azure, HostedOpenAI
from speech_identity import SpeechIdentity


def create_app():
    config = json.loads(Path(os.environ['EDITORLM_TRANSCRIPTION_CONFIG']).read_text())
    credentials = Path(os.environ['CREDENTIALS_DIRECTORY'])
    def secret(name):
        return (credentials/name).read_text().strip()
    project = config['projectRef']
    if project != 'yjpsfrrhmjhaxqwjakgr' or config['azureRegion'] != 'northeurope':
        raise ValueError('production transcription deployment mismatch')
    dsn = secret('billing-dsn')
    params = conninfo_to_dict(dsn)
    if (params.get('sslmode') != 'verify-full' or params.get('dbname')!='postgres' or
        params.get('user') not in ('editorlm_transcription_worker','editorlm_transcription_worker.'+project)):
        raise ValueError('verified connection and dedicated transcription database role required')
    connect = partial(psycopg.connect,dsn,connect_timeout=8)
    with connect() as db:
        current = db.execute('select current_user').fetchone()[0]
        if current!='editorlm_transcription_worker': raise ValueError('unexpected billing identity')
    key = config['publishableKey']
    policy = CreditPolicy(project,key,connect)
    providers = dict(openai=HostedOpenAI(project,key,secret('openai-relay-caller'),policy.provider_session_token),
                     azure=Azure(config['azureEndpoint'],SpeechIdentity()))
    decoder = Path(config['ffmpeg'])
    if not decoder.is_absolute() or not os.access(decoder,os.X_OK): raise ValueError('verified decoder required')
    return Application(Path(os.environ['STATE_DIRECTORY'])/'jobs.sqlite',providers,policy,
                       ResultCipher(secret('retention-key')),measure=partial(measured_duration,decoder=str(decoder)))
