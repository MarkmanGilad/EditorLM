"""Explicit entrypoint for the new Azure credit controller; no legacy fallback."""
import argparse
import hashlib
import os
from pathlib import Path
import signal
import threading

from workspace_bootstrap import MAX_OVERLAY_BYTES

from workspace_billing_runtime import (BillingControl, checked_configuration, protected_bytes,
                                       protected_json, protected_open, require, coder_token_provider)
from workspace_control import Fault, Handler, Server


def preflight(configuration):
    configuration = checked_configuration(configuration)
    assets = Path(configuration['assets'])
    overlay = protected_bytes(assets / 'workspace-overlay.tar.gz', MAX_OVERLAY_BYTES, private=False)
    require(bool(overlay) and hashlib.sha256(overlay).hexdigest() == configuration['overlayHash'])
    installer = protected_bytes(assets / 'install-workspace-overlay.sh', 262144, private=False).decode('utf-8')
    begin = installer.find('python3 - "$ARCHIVE"')
    require(begin >= 0 and installer.find('# Coder is fixed', begin) > begin)
    node = Path(configuration['releaseBroker']['node'])
    with protected_open(node, private=False): require(os.access(node, os.X_OK))
    # Signature verification still checks the trust anchor against the assigned
    # release before provisioning; preflight never reads a provider channel.
    return configuration


class BillingHandler(Handler):
    def _dispatch(self, method):
        try:
            with self.server.control.http_request(): method()
        except Fault as error:
            self.reply(error.status, {'error': error.code})
        except Exception:
            self.reply(503, {'error': 'workspace_service_unavailable'})

    def do_GET(self): self._dispatch(super().do_GET)
    def do_POST(self): self._dispatch(super().do_POST)


class BillingServer(Server):
    daemon_threads = False
    block_on_close = True

    def __init__(self, address, control):
        require(isinstance(control, BillingControl) and isinstance(address, tuple) and len(address) == 2
                and address[0] == '127.0.0.1' and type(address[1]) is int and 0 <= address[1] <= 65535)
        super().__init__(address, control)
        self.RequestHandlerClass = BillingHandler


def serve(control, stop, *, address=('127.0.0.1', 3901), server_factory=BillingServer):
    """Keep callbacks reachable during drain; own all resources until exit."""
    server = None; worker = None; failed = []
    try:
        server = server_factory(address, control)
        control.start()
        def listen():
            try: server.serve_forever(poll_interval=0.1)
            except BaseException: failed.append(True)
            finally:
                # A listener that disappears without a requested shutdown must
                # fail the service so Restart=on-failure can restore metering.
                if not stop.is_set() and not failed: failed.append(True)
                stop.set()
        worker = threading.Thread(target=listen, name='credit-http')
        worker.start()
        stop.wait()
    finally:
        # Do not stop the listener before guest jobs have received their assets
        # and idle decisions. HTTP request leases protect in-flight callbacks.
        try: control.close()
        finally:
            if server is not None:
                if worker is not None and worker.is_alive(): server.shutdown()
                server.server_close()
            if worker is not None and worker.ident is not None: worker.join()
    if failed: raise Fault('workspace_listener_failed')


def main(argv=None):
    parser = argparse.ArgumentParser(description='New Azure credit workspace controller')
    parser.add_argument('--configuration', default='/etc/editorlm-billing/controller.json')
    parser.add_argument('--credentials', default='/etc/editorlm-billing/credentials.json')
    parser.add_argument('--state', default='/srv/editorlm/billing-workspaces')
    parser.add_argument('--check', action='store_true', help='Validate local inputs without starting clients or a listener')
    args = parser.parse_args(argv)
    previous = {}
    try:
        configuration = preflight(protected_json(args.configuration, 16384))
        credentials = protected_json(args.credentials, 4096)
        require(isinstance(credentials, dict) and set(credentials) == {'billingToken', 'coderToken'})
        import re
        require(isinstance(credentials['billingToken'], str) and re.fullmatch(r'[A-Za-z0-9_-]{43}', credentials['billingToken'])
                and isinstance(credentials['coderToken'], str) and re.fullmatch(r'[A-Za-z0-9_-]{30,256}', credentials['coderToken']))
        if args.check:
            print('Credit controller local configuration valid. No service started.', flush=True)
            return 0
        require(os.name == 'posix' and os.geteuid() == 0)
        os.umask(0o077)
        stop = threading.Event()
        for name in (signal.SIGTERM, signal.SIGINT):
            previous[name] = signal.signal(name, lambda *_: stop.set())
        control = BillingControl(configuration, args.state, billing_token=credentials['billingToken'],
                                 coder_token=credentials['coderToken'],
                                 coder_token_reader=coder_token_provider(args.credentials, credentials['billingToken']))
        serve(control, stop)
        return 0
    except Exception:
        # Configuration/provider exceptions can include credential-bearing data.
        print('Credit controller could not start or complete shutdown; inspect local configuration and service health.', flush=True)
        return 1
    finally:
        for name, handler in previous.items(): signal.signal(name, handler)


if __name__ == '__main__': raise SystemExit(main())
