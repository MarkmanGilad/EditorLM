"""Compose the credit controller without opening a listener or deploying anything."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, contextmanager
from copy import deepcopy
import json
import os
from pathlib import Path
import re
import stat
import threading
import tempfile

from cloud_release_contract import parse
from workspace_billing import BillingStateError, identifier
from workspace_billing_client import MachineBillingClient
from workspace_billing_entry import BillingEntry
from workspace_billing_guest import bootstrap_manifest
from workspace_billing_identity import identity_target
from workspace_billing_lifecycle import BillingLifecycle
from workspace_billing_observer import machine_sizes
from workspace_billing_provisioning import BillingProvisioner
from workspace_billing_release import BillingRelease
from workspace_closure_inventory import ClosureInventoryObserver
from workspace_closure_delivery import ClosureInventoryDelivery
from workspace_closure_execution import ClosureExecutionPreparation
from workspace_closure_runner import ClosureRunner
from workspace_control import Azure, Coder, Control, Fault, Verify, sync_record_directory
from workspace_release_storage import ReleaseStorage
from workspace_target import target


def require(condition):
    if not condition: raise ValueError('workspace_billing_configuration_invalid')


def checked_configuration(value):
    required = {'deploymentTarget', 'accountDeployment', 'publishableKey', 'skillsOrigin', 'billingControllerId',
                'billingMachineSizes', 'templateId', 'imageVersionId', 'sshPublicKey', 'overlayHash', 'assets',
                'idleEnabled', 'releaseBroker', 'activeLimit'}
    require(isinstance(value, dict) and required <= set(value) <= required | {'ocrOrigin', 'allowedEmails', 'updateTestUsers', 'updateActivationTestUsers', 'replacementTestUsers', 'coderStartupHelper', 'softwareRetention', 'softwareCleanupEnabled', 'warmPool', 'warmPoolRelease', 'warmPoolHistory', 'cloudAvailability'})
    result = deepcopy(value)
    if 'cloudAvailability' in result:
        require(type(result['cloudAvailability']) is bool)
    if 'allowedEmails' in result:
        emails = result['allowedEmails']
        require(isinstance(emails, list) and 1 <= len(emails) <= 50
                and all(isinstance(email, str) and re.fullmatch(r'[A-Za-z0-9._+%-]+@[A-Za-z0-9.-]+', email) for email in emails)
                and len({email.casefold() for email in emails}) == len(emails))
    for field,limit in (('updateTestUsers',50),('updateActivationTestUsers',5),('replacementTestUsers',5)):
        if field not in result:continue
        users = result[field]
        require(isinstance(users, list) and len(users) <= limit
                and all(isinstance(user, str) for user in users) and len(users) == len(set(users)))
        try:
            for user in users: identifier(user)
        except BillingStateError:
            raise ValueError('workspace_billing_configuration_invalid') from None
    require(set(result.get('updateActivationTestUsers',[])) <= set(result.get('updateTestUsers',[])))
    if 'coderStartupHelper' in result:
        from workspace_coder_startup import policy
        policy(result)
    from workspace_software_retention_control import policy as retention_policy
    retention_policy(result)
    if 'softwareCleanupEnabled' in result:
        require(type(result['softwareCleanupEnabled']) is bool
            and (result['softwareCleanupEnabled'] is False or result.get('softwareRetention') is not None))
    from workspace_warm_pool_contract import policy as warm_policy
    warm = warm_policy(result)
    if 'warmPoolRelease' in result or warm is not None and warm['enabled']:
        from workspace_warm_pool_cache import release_pointer
        require(warm is not None)
        release_pointer(result.get('warmPoolRelease'))
    if 'warmPoolHistory' in result:
        from workspace_warm_pool_contract import intent_configurations
        intent_configurations(result)
    identity_target(result); bootstrap_manifest(result); machine_sizes(result)
    identifier(result['billingControllerId']); identifier(result['templateId'])
    selected = target(result)
    prefix = selected.scope + '/providers/Microsoft.Compute/galleries/' + selected.gallery + '/images/editorlmWorkspace/versions/'
    require(isinstance(result['imageVersionId'], str) and result['imageVersionId'].startswith(prefix)
            and re.fullmatch(r'\d+\.\d+\.\d+', result['imageVersionId'][len(prefix):]))
    key = result['sshPublicKey']
    require(isinstance(key, str) and 30 <= len(key) <= 8192 and key.startswith('ssh-') and '\n' not in key and '\r' not in key)
    require(type(result['activeLimit']) is int and 1 <= result['activeLimit'] <= 20 and type(result['idleEnabled']) is bool)
    release = result['releaseBroker']
    require(isinstance(release, dict) and set(release) == {'trustAnchor', 'base', 'node'})
    require(isinstance(release['trustAnchor'], str) and 0 < len(release['trustAnchor']) <= 4096
            and isinstance(release['base'], dict) and set(release['base']) == {'codeServer', 'core'}
            and all(isinstance(version, str) and re.fullmatch(r'\d{1,6}\.\d{1,6}\.\d{1,6}', version)
                    for version in release['base'].values())
            and isinstance(release['node'], str) and Path(release['node']).is_absolute())
    require(isinstance(result['assets'], str) and Path(result['assets']).is_absolute()
            and isinstance(result['overlayHash'], str) and re.fullmatch('[a-f0-9]{64}', result['overlayHash']))
    return result


def directory(path, *, create=True):
    path = Path(path)
    require(path.is_absolute() and all(not part.is_symlink() for part in (path, *path.parents)))
    if create:path.mkdir(mode=0o700, parents=True, exist_ok=True)
    info = path.stat()
    require(stat.S_ISDIR(info.st_mode))
    if os.name != 'nt': require(info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0)
    return path


@contextmanager
def protected_open(path, *, private=True):
    """Read an operator-owned regular file without following links."""
    path = Path(path)
    require(path.is_absolute() and all(not part.is_symlink() for part in (path, *path.parents)))
    with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)), 'rb') as stream:
        info = os.fstat(stream.fileno())
        require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
        if os.name != 'nt':
            require(info.st_uid in {0, os.geteuid()} and info.st_mode & (0o077 if private else 0o022) == 0)
            for parent in path.parents:
                metadata = parent.stat()
                require(metadata.st_uid in {0, os.geteuid()}
                        and (metadata.st_mode & 0o022 == 0 or metadata.st_mode & stat.S_ISVTX))
        yield stream


def protected_bytes(path, limit, *, private=True):
    with protected_open(path, private=private) as stream:
        require(os.fstat(stream.fileno()).st_size <= limit)
        raw = stream.read(limit + 1)
    require(len(raw) <= limit)
    return raw


def protected_json(path, limit):
    """Read operator input without exposing its contents in parse errors."""
    raw = protected_bytes(path, limit)
    try:
        return parse(raw)
    except Exception:
        raise ValueError('workspace_billing_configuration_invalid') from None


class ControllerLease:
    """Kernel-held lock; a stale lock file does not imply a live controller."""
    def __init__(self, folder):
        path = folder / 'controller.lock'
        require(not path.is_symlink())
        flags = os.O_RDWR | os.O_CREAT | getattr(os, 'O_NOFOLLOW', 0)
        descriptor = os.open(path, flags, 0o600)
        self.stream = os.fdopen(descriptor, 'r+b', buffering=0)
        try:
            info = os.fstat(self.stream.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1)
            if os.name != 'nt': require(info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0)
            if os.name == 'nt':
                import msvcrt
                if info.st_size == 0: self.stream.write(b'1'); self.stream.seek(0)
                msvcrt.locking(self.stream.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.stream.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BaseException:
            self.stream.close()
            raise Fault('workspace_controller_already_running') from None

    def close(self): self.stream.close()


def bind_store(root, configuration):
    folder = directory(root / 'runtime')
    identity = identity_target(configuration)
    descriptor = {'schemaVersion': 1, 'target': 'dedicated-test', 'scope': target(configuration).scope,
                  'projectRef': identity.project_ref, 'accountOrigin': identity.account_origin,
                  'controllerId': configuration['billingControllerId'], 'templateId': configuration['templateId']}
    path = folder / 'deployment.json'
    require(not path.is_symlink())
    if path.exists():
        with os.fdopen(os.open(path, os.O_RDONLY | getattr(os, 'O_NOFOLLOW', 0)), 'rb') as stream:
            info = os.fstat(stream.fileno())
            require(stat.S_ISREG(info.st_mode) and info.st_nlink == 1 and info.st_size <= 4096)
            if os.name != 'nt': require(info.st_uid == os.geteuid() and info.st_mode & 0o077 == 0)
            require(parse(stream.read(4097)) == descriptor)
        # Retry durability when an earlier atomic replace succeeded but its
        # directory fsync failed before startup could finish.
        sync_record_directory(folder)
    else:
        # A missing marker never grants permission to adopt historical records.
        require(not list(root.glob('*.json')))
        temporary = None
        try:
            with tempfile.NamedTemporaryFile(mode='w', encoding='utf-8', dir=folder,
                                             prefix='.deployment-', delete=False) as stream:
                temporary = Path(stream.name)
                json.dump(descriptor, stream)
                stream.flush(); os.fsync(stream.fileno())
            temporary.chmod(0o600); os.replace(temporary, path); temporary = None
            sync_record_directory(folder)
        finally:
            if temporary is not None: temporary.unlink()


def coder_token_provider(credentials_path, billing_token):
    """Read an operator-replaced secret per request without restarting workers.

    Only the Coder token is reloadable; a billing identity change needs the
    existing explicit restart. Protected-file validation remains mandatory.
    This reader never renews a token or changes provider permissions.
    """
    def read():
        credentials = protected_json(credentials_path, 4096)
        require(isinstance(credentials, dict) and set(credentials) == {'billingToken', 'coderToken'}
                and credentials['billingToken'] == billing_token)
        return credentials['coderToken']
    return read


class BillingControl(Control):
    def __init__(self, configuration, root, *, billing_token=None, coder_token=None, verifier=None, azure=None, coder=None,
                 client=None, storage=None, transfer_storage=None, clock=None, coder_token_reader=None):
        self.configuration = checked_configuration(configuration)
        require(client is not None or isinstance(billing_token, str) and re.fullmatch(r'[A-Za-z0-9_-]{43}', billing_token))
        require(coder is not None or isinstance(coder_token, str) and re.fullmatch(r'[A-Za-z0-9_-]{30,256}', coder_token))
        require(coder_token_reader is None or coder is None and callable(coder_token_reader))
        self.lock = threading.RLock()
        self._runtime_lock = threading.Condition(threading.RLock())
        self._close_lock = threading.Lock()
        self._requests = 0
        self._http_active = 0; self._http_closed = False
        self._closing = False; self._closed = False; self._started = False
        self.jobs = {}
        resources = ExitStack()
        try:
            self.root = directory(Path(root))
            runtime = directory(self.root / 'runtime')
            lease = ControllerLease(runtime); resources.callback(lease.close)
            bind_store(self.root, self.configuration)
            self.download_root = directory(self.root / 'downloads')
            directory(self.root / 'idle')
            self.verify = verifier if verifier is not None else Verify(self.configuration)
            self.azure = azure if azure is not None else Azure(self.configuration)
            if azure is None: resources.callback(self.azure.http.session.close)
            if coder is None and 'coderStartupHelper' in self.configuration:
                from workspace_coder_startup import StartupCoder
                self.coder = StartupCoder(self.configuration, token=coder_token, token_provider=coder_token_reader)
            else:
                self.coder = coder if coder is not None else Coder(self.configuration, token=coder_token,
                    isolated=True, token_provider=coder_token_reader)
            if coder is None: resources.callback(self.coder.http.session.close)
            identity = identity_target(self.configuration)
            self.billing_client = client if client is not None else MachineBillingClient(
                identity.account_origin, billing_token, target='dedicated-test')
            if client is None: resources.callback(self.billing_client.close)
            self.release_storage = storage if storage is not None else ReleaseStorage()
            if storage is None: resources.callback(self.release_storage.close)
            self.active_limit = self.configuration['activeLimit']
            self.billing_provisioner = BillingProvisioner(self, self.billing_client, clock=clock)
            from workspace_transfers import Storage, Transfers
            transfer_clock = lambda: int(self.billing_provisioner.power.meter.clock()) / 1000000
            self.transfer_storage = transfer_storage if transfer_storage is not None else Storage(
                'steditorlmtransferc05ec9', clock=transfer_clock)
            if transfer_storage is None: resources.callback(self.transfer_storage.http.session.close)
            self.transfers = Transfers(directory(self.root / 'transfers'), self.verify, self.transfer_storage,
                                       clock=transfer_clock, account_target=identity)
            resources.callback(self.transfers.close)
            self.billing_closure_observer = ClosureInventoryObserver(self, self.billing_provisioner.power.observer)
            self.billing_closure_delivery = ClosureInventoryDelivery(self, self.billing_closure_observer, self.billing_client)
            self.billing_closure_execution = ClosureExecutionPreparation(self.billing_closure_delivery)
            self.billing_closure_runner = ClosureRunner(self.billing_closure_execution)
            self.billing_releases = BillingRelease(self, self.configuration['releaseBroker'], storage=self.release_storage)
            from workspace_software_retention_control import BillingRetention
            self.billing_retention = BillingRetention(self, self.billing_provisioner, self.billing_releases)
            from workspace_software_cleanup_control import BillingSoftwareCleanup
            self.billing_cleanup = BillingSoftwareCleanup(self, self.billing_provisioner, self.billing_releases)
            self.billing_entry = BillingEntry(self, self.billing_provisioner, self.billing_releases)
            self.executor = ThreadPoolExecutor(max_workers=2, thread_name_prefix='credit-entry')
            resources.callback(self.executor.shutdown, wait=True, cancel_futures=True)
            from workspace_resource_cost_delivery import ResourceCostDelivery, ResourceCostScheduler
            self.resource_costs = ResourceCostScheduler(ResourceCostDelivery(self, self.billing_client, clock=self.billing_provisioner.power.meter.clock))
            resources.callback(self.resource_costs.close)
            from workspace_warm_pool_runtime import compose as warm_pool_runtime
            self.warm_pool = warm_pool_runtime(self, clock=self.billing_provisioner.power.meter.clock)
            if self.warm_pool is not None: resources.callback(self.warm_pool.close)
            self.lifecycle_manager = BillingLifecycle(self, Fault, self.billing_provisioner.power)
            resources.callback(self.lifecycle_manager.executor.shutdown, wait=True, cancel_futures=True)
            from workspace_billing_updates import preparation_services
            self.updates, self.release_broker = preparation_services(
                self, self.configuration['releaseBroker'], storage=self.release_storage, clock=transfer_clock)
            self._resources = resources.pop_all()
        except BaseException:
            resources.close()
            raise

    @classmethod
    def from_files(cls, configuration_path, credentials_path, root):
        configuration = checked_configuration(protected_json(configuration_path, 16384))
        credentials = protected_json(credentials_path, 4096)
        require(isinstance(credentials, dict) and set(credentials) == {'billingToken', 'coderToken'})
        return cls(configuration, root, billing_token=credentials['billingToken'], coder_token=credentials['coderToken'],
                   coder_token_reader=coder_token_provider(credentials_path, credentials['billingToken']))

    def start(self):
        with self._runtime_lock:
            if self._closing or self._closed: raise Fault('workspace_service_stopping')
            if self._started: return
            self.billing_closure_runner.recover_recorded()
            self.lifecycle_manager.start()
            self.transfers.start()
            self._started = True

    def prepare(self, token):
        with self._runtime_lock:
            if not self._started or self._closing or self._closed: raise Fault('workspace_service_stopping')
            self._requests += 1
        try:
            return super().prepare(token)
        finally:
            with self._runtime_lock:
                self._requests -= 1
                self._runtime_lock.notify_all()

    def storage_status(self, token):
        return self._owner_status(token,self.billing_entry.storage_status,'storage')

    def billing_status(self, token):
        return self._owner_status(token,self.billing_entry.billing_status,'billing_status')

    def owner_stop(self, token):
        return self._owner_status(token,self.billing_entry.owner_stop,'owner_stop')

    def _owner_status(self, token, reader, kind):
        from workspace_billing import BillingDenied, BillingStateError, BillingUnavailable
        with self._runtime_lock:
            if not self._started or self._closing or self._closed: raise Fault('workspace_service_stopping')
            self._requests += 1
        try:
            return reader(token)
        except BillingDenied:
            raise Fault('workspace_'+kind+'_not_allowed',403) from None
        except (BillingStateError,BillingUnavailable,ValueError):
            raise Fault('workspace_'+kind+'_unavailable') from None
        finally:
            with self._runtime_lock:
                self._requests -= 1
                self._runtime_lock.notify_all()

    @contextmanager
    def http_request(self):
        with self._runtime_lock:
            if not self._started or self._http_closed or self._closed: raise Fault('workspace_service_stopping')
            self._http_active += 1
        try:
            yield
        finally:
            with self._runtime_lock:
                self._http_active -= 1
                self._runtime_lock.notify_all()

    def observe_closure_inventory(self, token):
        """Private controller entry; no browser-supplied resource IDs or deletes.

        Keep the existing drain lease until all provider reads and the final
        owner check finish. The future consent flow must persist/recover the
        observation before sending it through the account inventory client.
        """
        with self._runtime_lock:
            if not self._started or self._closing or self._closed: raise Fault('workspace_service_stopping')
            self._requests += 1
        try:
            user, email = self.verify.identity(token)
            with self.lock:
                record = self.read(user)
                if record is not None and (not isinstance(record, dict) or record.get('userId') != user or record.get('email') != email):
                    raise Fault('workspace_owner_mismatch', 403)
                inventory = self.billing_closure_observer.collect(user, email=email)
                if self.verify.identity(token) != (user, email):
                    raise Fault('workspace_owner_mismatch', 403)
                return inventory
        finally:
            with self._runtime_lock:
                self._requests -= 1
                self._runtime_lock.notify_all()

    def prepare_closure_inventory(self, token, inventory_id):
        return self._closure_request(self.billing_closure_delivery.prepare, token, inventory_id)

    def execute_closure_step(self, token, inventory_id):
        return self._closure_request(self.billing_closure_runner.step, token, inventory_id)

    def _closure_request(self, action, token, inventory_id):
        from workspace_billing import BillingConflict, BillingDenied, BillingStateError, BillingUnavailable
        with self._runtime_lock:
            if not self._started or self._closing or self._closed: raise Fault('workspace_service_stopping')
            self._requests += 1
        try:
            return action(token, inventory_id)
        except BillingConflict:
            raise Fault('workspace_closure_conflict', 409) from None
        except BillingDenied:
            raise Fault('workspace_closure_not_allowed', 403) from None
        except (BillingStateError, BillingUnavailable):
            raise Fault('workspace_closure_unavailable') from None
        finally:
            with self._runtime_lock:
                self._requests -= 1
                self._runtime_lock.notify_all()

    def close(self):
        with self._close_lock:
            with self._runtime_lock:
                if self._closed: return
                self._closing = True
            # Serialize against the scheduler's admission check and submit.
            with self.lock: self.lifecycle_manager.quiescing.set()
            self.resource_costs.quiesce()
            if self.warm_pool is not None: self.warm_pool.quiesce()
            with self._runtime_lock:
                # An admitted request can still enqueue its entry worker.
                # Reject new requests, then wait before shutting its executor.
                while self._requests: self._runtime_lock.wait()
            # Keep renewal alive while already-running guest operations finish.
            self.executor.shutdown(wait=True, cancel_futures=True)
            self.lifecycle_manager.executor.shutdown(wait=True, cancel_futures=True)
            self.resource_costs.close()
            if self.warm_pool is not None: self.warm_pool.close()
            self.lifecycle_manager.shutdown.set()
            if self.lifecycle_manager.thread is not None: self.lifecycle_manager.thread.join()
            # Guest callbacks and downloads stay available until workers have
            # finished. Fence and drain HTTP before closing provider clients.
            with self._runtime_lock:
                self._http_closed = True
                while self._http_active: self._runtime_lock.wait()
            self._resources.close()
            with self._runtime_lock:
                self._closed = True
                self._runtime_lock.notify_all()

    def __enter__(self): return self
    def __exit__(self, *_): self.close()
