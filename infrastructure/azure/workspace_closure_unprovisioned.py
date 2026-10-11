"""Read-only absence evidence for no record or an exact initial entry record.

Coder v2.36.7 users/workspaces pagination is offset-based. Count matters:
workspace conversion can omit rows lacking readable template/build data.
Never infer absence from a short page or a missing controller record alone.
"""
import re

from workspace_billing import BillingUnavailable, identifier
from workspace_closure_inventory import require, digest
from workspace_coder_inventory import complete_list, PAGE_SIZE, MAX_ITEMS


def absent_context(user, email):
    identifier(user)
    require(isinstance(email, str) and re.fullmatch(r'[^\s@]+@[^\s@]+', email) and email == email.casefold())
    return {'userId': user, 'email': email, 'recordAbsent': True}


def empty_context(record, user, email):
    base = absent_context(user, email)
    if record is None:
        return base
    # Owner-approved 2026-10-10: only the actual initial entry schema can
    # reach provider absence checks. No missing billing field implies absence.
    from workspace_closure_reconciliation import entry_only
    require(entry_only(record, user, email))
    return base | {'recordAbsent': False, 'preparationSha256': digest(record)}


def validate_empty_context(value, user):
    require(isinstance(value, dict))
    base = absent_context(user, value.get('email'))
    if value.get('recordAbsent') is True:
        require(value == base)
    else:
        require(value.get('recordAbsent') is False
                and set(value) == set(base) | {'preparationSha256'}
                and value.get('userId') == user
                and isinstance(value.get('preparationSha256'), str)
                and re.fullmatch('[a-f0-9]{64}', value['preparationSha256']))


def normalized_tags(item):
    tags = item.get('tags') or {}
    require(all(isinstance(key, str) and isinstance(value, str) for key, value in tags.items()))
    result = {key.casefold(): value for key, value in tags.items()}
    require(len(result) == len(tags))
    return result


class UnprovisionedInventory:
    def __init__(self, collector):
        self.collector, self.c = collector, collector.c

    def _call(self, method, path, body=None):
        try:
            if body is None: return self.c.coder.call(method, path)
            return self.c.coder.call(method, path, body)
        except Exception:
            raise BillingUnavailable('closure_inventory_unavailable') from None

    def _authority(self):
        me = self._call('GET', '/users/me')
        require(isinstance(me, dict) and me.get('status') == 'active' and isinstance(me.get('roles'), list)
                and any(isinstance(role, dict) and role.get('name') == 'owner'
                        and role.get('organization_id') in (None, '') for role in me['roles']))
        operator = identifier(me.get('id'))
        # Fixed global read checks, without an owner/organization restriction.
        # POST authcheck is a permission query, not a permission grant.
        checks = {kind: {'action': 'read', 'object': {'resource_type': kind}}
                  for kind in ('user', 'workspace', 'template')}
        answer = self._call('POST', '/authcheck', {'checks': checks})
        require(isinstance(answer, dict) and set(answer) == set(checks)
                and all(answer[key] is True for key in checks))
        return operator

    def _list(self, kind):
        result={}
        for key,item in complete_list(self._call,kind,require=require,identifier=identifier).items():
            if kind == 'users':
                require(isinstance(item.get('email'), str) and re.fullmatch(r'[^\s@]+@[^\s@]+', item['email'])
                        and isinstance(item.get('username'), str) and 1 <= len(item['username']) <= 128
                        and isinstance(item.get('login_type'), str) and isinstance(item.get('status'), str))
                value = {field: item[field] for field in ('id', 'email', 'username', 'login_type', 'status')}
                value['email'] = value['email'].casefold(); value['username'] = value['username'].casefold()
            else:
                identifier(item.get('owner_id')); identifier(item.get('template_id'))
                require(isinstance(item.get('owner_name'), str) and isinstance(item.get('name'), str))
                value = {field: item[field] for field in ('id', 'owner_id', 'owner_name', 'name', 'template_id')}
                value['owner_name'] = value['owner_name'].casefold()
            result[key] = value
        return result

    def _coder(self, user, email, *, expected_workspace=None):
        operator = self._authority()
        users, workspaces = self._list('users'), self._list('workspaces')
        require(operator in users)
        require(len({item['email'] for item in users.values()}) == len(users)
                and len({item['username'] for item in users.values()}) == len(users))
        expected_name = 'u-' + user.replace('-', '')[:16]
        owners = [item for item in users.values() if item['email'] == email or item['username'] == expected_name]
        require(len(owners) <= 1)
        owner = owners[0] if owners else None
        if owner is not None:
            require(owner['email'] == email and owner['username'] == expected_name and owner['login_type'] == 'oidc')
        for workspace in workspaces.values():
            require(workspace['owner_id'] in users
                    and workspace['owner_name'] == users[workspace['owner_id']]['username']
                    and (owner is None or workspace['owner_id'] != owner['id']
                         or workspace['id'] == expected_workspace
                         and workspace['name'] == 'integration-workspace'
                         and workspace['template_id'] == self.c.configuration['templateId']))
        if expected_workspace is not None:
            require(owner is not None and expected_workspace in workspaces
                    and workspaces[expected_workspace]['owner_id'] == owner['id'])
        require(self._authority() == operator)
        return {'operatorId': operator, 'ownerId': owner['id'] if owner else None,
                'users': users, 'workspaces': workspaces}

    def _azure(self, user):
        collection = self.collector._collection()
        # Check every resource for the account tag, including resources with
        # nonstandard names. Untagged OS/NIC siblings require a tagged anchor;
        # an unexplained customer-shaped orphan cannot count as absence.
        anchors = {}
        for item in collection.values():
            tags = normalized_tags(item)
            require(tags.get('ownerid', '').casefold() != user)
            name = item['name'].casefold()
            if re.fullmatch(r'editorlm-ws-[a-f0-9]{8}(?:-data)?', name):
                owner, workspace = identifier(tags.get('ownerid')), identifier(tags.get('workspaceid'))
                base = 'editorlm-ws-' + workspace[:8]
                require(name in (base, base + '-data') and item['type'].casefold() ==
                        ('microsoft.compute/disks' if name.endswith('-data') else 'microsoft.compute/virtualmachines'))
                pair = (owner, workspace)
                require(base not in anchors or anchors[base] == pair)
                anchors[base] = pair
        for item in collection.values():
            name, tags = item['name'].casefold(), normalized_tags(item)
            if name.startswith('editorlm-ws-'):
                match = re.fullmatch(r'(editorlm-ws-[a-f0-9]{8})(?:-(?:data|os|nic))?', name)
                require(match is not None and match[1] in anchors)
                owner, workspace = anchors[match[1]]
                require(tags.get('ownerid', owner) == owner and tags.get('workspaceid', workspace) == workspace)
            elif 'workspaceid' in tags:
                # A workspace-tagged nonstandard resource still needs explicit
                # foreign ownership; no unknown resource is silently excluded.
                identifier(tags.get('workspaceid')); identifier(tags.get('ownerid'))
        return collection

    def collect(self, user, email):
        absent_context(user, email)
        with self.c.lock:
            path = self.c.root / (user + '.json')
            record = self.c.read(user)
            context = empty_context(record, user, email)
            require(record is not None or not path.exists())
            job = getattr(self.c, 'jobs', {}).get(user)
            require(job is None or job.done())
            coder = self._coder(user, email)
            azure = self._azure(user)
            require(self._coder(user, email) == coder and self._azure(user) == azure)
            current = self.c.read(user)
            require(empty_context(current, user, email) == context
                    and (current is not None or not path.exists()))
            job = getattr(self.c, 'jobs', {}).get(user)
            require(job is None or job.done())
            # Keep audit hashes/counts, not other users' emails or provider data.
            absence = {'coderOperatorId': coder['operatorId'], 'coderOwnerId': coder['ownerId'],
                       'coderUsers': len(coder['users']), 'coderWorkspaces': len(coder['workspaces']),
                       'coderSha256': digest(coder), 'azureResources': len(azure), 'azureSha256': digest(azure)}
            evidence = {'schemaVersion': 1, 'controllerId': self.collector.controller,
                        'context': context, 'power': 'absent', 'resources': [], 'absence': absence}
            return {'workspace_id': None, 'binding_revision': 0, 'resources': [],
                    'evidence_sha256': digest(evidence), 'evidence': evidence}
