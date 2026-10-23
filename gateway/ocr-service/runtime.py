"""Explicit credit OCR WSGI factory for the isolated new Azure environment.

Construction opens the local journal only. Credentials are read on each call
from operator-protected files; there are no defaults, downloads or cloud setup.
"""
import json
import os
from pathlib import Path
import re
import stat

from app import Application
from azure import Azure
from billing import Billing, object_pairs


def protected_file(value, maximum=8192):
    path = Path(value)
    if not path.is_absolute() or any(p.is_symlink() for p in (path,*path.parents)):
        raise ValueError('ocr_runtime_file_invalid')
    fd = os.open(path, os.O_RDONLY | getattr(os,'O_NOFOLLOW',0))
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode) or info.st_nlink != 1 or info.st_size > maximum:
            raise ValueError('ocr_runtime_file_invalid')
        if os.name == 'posix':
            if info.st_uid not in (0,os.geteuid()) or info.st_mode & 0o027:
                raise ValueError('ocr_runtime_file_invalid')
            for parent in path.parents:
                info = parent.stat()
                if info.st_uid not in (0,os.geteuid()) or info.st_mode & 0o022:
                    raise ValueError('ocr_runtime_file_invalid')
        with os.fdopen(fd,'rb',closefd=False) as stream: raw = stream.read(maximum+1)
        if len(raw)>maximum: raise ValueError('ocr_runtime_file_invalid')
        return raw.decode('utf-8')
    finally: os.close(fd)


def configured_application(config_path=None):
    try:
        value = json.loads(protected_file(config_path or os.environ['EDITORLM_OCR_CONFIGURATION']), object_pairs_hook=object_pairs)
        if type(value) is not dict or set(value) != {'schemaVersion','deploymentId','serviceId','origin','database',
                'azureEndpoint','azureKeyFile','billingTokenFile','operatorConfirmationSeconds'}:
            raise ValueError()
        if type(value['schemaVersion']) is not int or value['schemaVersion'] != 1: raise ValueError()
        origin = value['origin']
        if (not isinstance(origin,str) or not re.fullmatch(r'https://[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.editorlm\.com',origin)
                or origin in {'https://ocr.editorlm.com','https://cloud.editorlm.com','https://app.editorlm.com',
                    'https://skills.editorlm.com','https://test-cloud.editorlm.com','https://test-workspaces.editorlm.com',
                    'https://workspaces.editorlm.com','https://www.editorlm.com'}): raise ValueError()
        confirmation = value['operatorConfirmationSeconds']
        if type(confirmation) is not int or not 1<=confirmation<=900: raise ValueError()
        def billing_token():
            token = protected_file(value['billingTokenFile'],128).strip()
            if not re.fullmatch('[A-Za-z0-9_-]{43}',token): raise ValueError('ocr_runtime_secret_invalid')
            return token
        def azure_key():
            key = protected_file(value['azureKeyFile'],512).strip()
            if not re.fullmatch('[A-Za-z0-9_-]{16,256}',key): raise ValueError('ocr_runtime_secret_invalid')
            return {'Ocp-Apim-Subscription-Key':key}
        policy = Billing(value['deploymentId'], value['serviceId'], billing_token)
        if origin == 'https://'+policy.host: raise ValueError()
        provider = Azure(value['azureEndpoint'],azure_key)
        billing_token(); azure_key()  # Fail before opening/creating a journal.
        database = Path(value['database'])
        if (not database.is_absolute() or not database.parent.is_dir()
                or any(p.is_symlink() for p in (database,*database.parents))): raise ValueError()
        if os.name == 'posix':
            for parent in database.parents:
                info = parent.stat()
                if info.st_uid not in (0,os.geteuid()) or info.st_mode & 0o022: raise ValueError()
            if database.exists():
                info = database.stat()
                if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid() or info.st_nlink != 1 or info.st_mode & 0o077:
                    raise ValueError()
        # SQLite otherwise inherits the operator's umask. A first validation
        # outside systemd must not create a 0644 journal that the next start
        # correctly rejects. Create only a new file; never chmod existing data.
        try:
            fd = os.open(database, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os,'O_NOFOLLOW',0), 0o600)
        except FileExistsError:
            pass
        else:
            os.close(fd)
        return Application(database,provider,policy,operator_confirmation_seconds=confirmation)
    except Exception:
        raise RuntimeError('ocr_runtime_configuration_invalid') from None
