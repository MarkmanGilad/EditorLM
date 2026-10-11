"""Connection-start allowance for disposable PostgreSQL acceptance fixtures.

Windows may take over five seconds to start a backend during a long test run.
Only connection establishment changes; statements, locks, leases, faults and
the deployed service's settings are untouched. No operation is retried.
"""
from contextlib import contextmanager
import re
import sys
from unittest.mock import patch

import psycopg
from psycopg.conninfo import conninfo_to_dict


@contextmanager
def disposable_connection_budget(port):
    original=psycopg.connect
    def connect(conninfo='',**kwargs):
        values=conninfo_to_dict(conninfo)
        values.update({key:str(kwargs[key]) for key in ('host','hostaddr','port','dbname') if key in kwargs})
        local=(values.get('host')=='127.0.0.1' and values.get('hostaddr','127.0.0.1')=='127.0.0.1'
                and values.get('port')==str(port)
                and re.fullmatch(r'editorlm_billing_test_[a-f0-9]{16}_credits',values.get('dbname','')) is not None)
        if local and 0<int(kwargs.get('connect_timeout',values.get('connect_timeout',15)))<15:
            kwargs=kwargs|{'connect_timeout':15}
        try:
            return original(conninfo,**kwargs)
        except psycopg.Error as error:
            if local:
                # Class only: no DSN, credentials, SQL or user data.
                print('local_postgres_connection_failed:'+type(error).__name__,file=sys.stderr)
            raise
    with patch.object(psycopg,'connect',side_effect=connect):
        yield
