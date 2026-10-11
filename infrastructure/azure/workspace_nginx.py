import re
"""Native Coder routing with separate production wake and test maintenance gates."""


def dedicated_test_maintenance(original):
    """Fence new editor requests during updates/restores without changing Coder auth."""
    marker = '# editorlm-test-maintenance'
    host = '    server_name *.test-workspaces.editorlm.com;'
    if original.count(host) != 1:
        raise ValueError('test_maintenance_configuration_conflict')
    start = original.index(host)
    end = original.find('\nserver {', start)
    end = len(original) if end < 0 else end
    section = original[start:end]
    if marker in original:
        if (marker not in section or section.count('auth_request /_editorlm_admission;') != 1
                or 'proxy_pass http://127.0.0.1:3901/internal/editor-admission;' not in section
                or len(re.findall(r'(?m)^\s*location\b', section)) != 3
                or '    location / {\n        auth_request /_editorlm_admission;' not in section):
            raise ValueError('test_maintenance_configuration_conflict')
        return original
    if section.count('    location ') != 1 or '    location / {' not in section:
        raise ValueError('test_maintenance_proxy_unknown')
    at = original.index('    location / {', start, end)
    close = original.index('\n    }', at, end) + len('\n    }')
    proxy = original[at:close]
    if proxy.count('proxy_pass http://127.0.0.1:3000;') != 1:
        raise ValueError('test_maintenance_proxy_unknown')
    proxy = proxy.replace('        proxy_pass', '''        auth_request /_editorlm_admission;
        error_page 403 = @editorlm_preparing;
        proxy_pass''', 1)
    if 'auth_request /_editorlm_admission;' not in proxy:
        raise ValueError('test_maintenance_proxy_unknown')
    gate = '''    # editorlm-test-maintenance
    location = /_editorlm_admission {
        internal;
        proxy_pass http://127.0.0.1:3901/internal/editor-admission;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header Origin "";
        proxy_set_header X-EditorLM-Host $host;
        proxy_connect_timeout 5s;
        proxy_read_timeout 10s;
        access_log off;
    }
    location @editorlm_preparing {
        default_type text/plain;
        add_header Cache-Control "no-store" always;
        add_header Retry-After "5" always;
        return 503 "Your workspace is preparing. Please refresh shortly.\\n";
    }
'''
    return original[:at] + gate + proxy + original[close:]

def dedicated_test_configuration(original):
    """Expose only the isolated test controller routes; retain native Coder auth."""
    if '# editorlm-dedicated-test-api' in original:
        if '    server_name test-cloud.editorlm.com;' not in original:
            raise ValueError('test_api_configuration_conflict')
        for endpoint, predecessor in [('update-delivery', 'update-report'), ('update-check', 'update-delivery')]:
            if '    location = /api/editorlm/workspace/' + endpoint + ' {' not in original:
                start = original.index('    location = /api/editorlm/workspace/' + predecessor + ' {')
                end = original.index('\n    }\n', start) + len('\n    }\n')
                original = original[:end] + original[start:end].replace('/' + predecessor, '/' + endpoint) + original[end:]
        return original
    host = '    server_name test-cloud.editorlm.com;'
    ssl = original.index('listen 443 ssl;')
    start = original.index(host, ssl)
    end = original.find('\nserver {', start)
    end = len(original) if end < 0 else end
    at = original.index('    location / {', start, end)
    if 'proxy_pass http://127.0.0.1:3000' not in original[at:end]:
        raise ValueError('test_coder_proxy_missing')
    if '/api/editorlm/' in original[start:end]:
        raise ValueError('test_api_configuration_conflict')
    routes = []
    for match, timeout in [('= /api/editorlm/workspace', 35),
                           ('= /api/editorlm/workspace/assets', 60),
                           ('= /api/editorlm/workspace/idle-ready', 35),
                           ('= /api/editorlm/workspace/update-report', 35),
                           ('= /api/editorlm/workspace/update-delivery', 35),
                           ('= /api/editorlm/workspace/update-check', 35),
                           ('^~ /api/editorlm/transfers/', 35)]:
        routes.append('''    location __MATCH__ {
        limit_req zone=editorlm_test_api burst=40 nodelay;
        client_max_body_size 4k;
        access_log off;
        proxy_pass http://127.0.0.1:3901;
        proxy_http_version 1.1;
        proxy_connect_timeout 5s;
        proxy_read_timeout __TIMEOUT__s;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
    }
'''.replace('__MATCH__', match).replace('__TIMEOUT__', str(timeout)))
    prefix = 'limit_req_zone $binary_remote_addr zone=editorlm_test_api:1m rate=10r/s;\n'
    return prefix + original[:at] + '    # editorlm-dedicated-test-api\n' + ''.join(routes) + original[at:]

def transfer_configuration(original):
    """Expose the bounded JWT transfer API on the control host only."""
    if '# editorlm-transfer-api' in original:
        return original
    if '# editorlm-authenticated-cloud' not in original or '# editorlm-workspace-api' not in original:
        raise ValueError('nginx_configuration_unknown')
    start = original.index('    server_name cloud.editorlm.com;', original.index('listen 443 ssl;'))
    at = original.index('    location ', start)
    location = '''    # editorlm-transfer-api
    location ^~ /api/editorlm/transfers/ {
        limit_req zone=editorlm_workspace_api burst=40 nodelay;
        client_max_body_size 4k;
        access_log off;
        proxy_pass http://127.0.0.1:3901;
        proxy_http_version 1.1;
        proxy_connect_timeout 5s;
        proxy_read_timeout 35s;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
    }
'''
    return original[:at] + location + original[at:]

def configuration(original):
    original = transfer_configuration(original)
    if '# editorlm-lifecycle-gate' in original:
        return original
    if '# editorlm-authenticated-cloud' not in original or '# editorlm-workspace-api' not in original:
        raise ValueError('nginx_configuration_unknown')
    callback = """    # editorlm-idle-callback
    location = /api/editorlm/workspace/idle-ready {
        limit_req zone=editorlm_workspace_api burst=10 nodelay;
        access_log off;
        client_max_body_size 4k;
        proxy_pass http://127.0.0.1:3901;
        proxy_http_version 1.1;
        proxy_read_timeout 35s;
        proxy_set_header Host $host;
    }
"""
    start = original.index('    server_name cloud.editorlm.com;', original.index('listen 443 ssl;'))
    at = original.index('    location = /api/editorlm/workspace/assets {', start)
    updated = original[:at] + callback + original[at:]
    start = updated.index('    server_name *.workspaces.editorlm.com;')
    at = updated.index('    location / {', start)
    end = updated.index('    }', at) + len('    }')
    proxy = updated[at:end].replace('    location / {', '    location = / {', 1)
    proxy = proxy.replace('        proxy_pass', """        auth_request /_editorlm_state;
        auth_request_set $editorlm_owner $upstream_http_x_editorlm_owner;
        error_page 401 = @editorlm_wake;
        proxy_pass""", 1)
    gate = """    # editorlm-lifecycle-gate
    location = /_editorlm_state {
        internal;
        proxy_pass http://127.0.0.1:3901/internal/editor-state;
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header Origin "";
        proxy_set_header X-EditorLM-Host $host;
        proxy_connect_timeout 5s;
        proxy_read_timeout 35s;
    }
    location @editorlm_wake {
        if ($editorlm_owner = "") { return 503; }
        add_header Cache-Control "no-store" always;
        return 302 https://app.editorlm.com/cloud/open?owner=$editorlm_owner;
    }
"""
    return updated[:at] + gate + proxy + '\n' + updated[at:]

def dedicated_billing_api(original):
    """Render the fixed new-controller API routes; never write/reload nginx.

    Only the dedicated TLS control virtual host is changed. The old host and
    editor wildcard are preserved. An existing conflicting route requires
    review, rather than silently routing credentials to another service.
    """
    marker='    # editorlm-dedicated-billing-api'
    zone='limit_req_zone $binary_remote_addr zone=editorlm_billing_api:10m rate=10r/s;\n'
    routes=[('/api/editorlm/workspace','POST'),('/api/editorlm/workspace/assets','GET'),
        ('/api/editorlm/workspace/idle-ready','POST'),('/api/editorlm/workspace/closure-inventory','POST'),
        ('/api/editorlm/workspace/closure-execute','POST'),('/api/editorlm/workspace/storage-status','POST'),
        ('/api/editorlm/workspace/billing-status','POST'),('/api/editorlm/workspace/owner-stop','POST'),
        ('/api/editorlm/transfers/','POST')]
    block=marker+'\n'
    for route,method in routes:
        block+='''    location __MATCH__ __ROUTE__ {
        limit_except __METHOD__ { deny all; }
        limit_req zone=editorlm_billing_api burst=10 nodelay;
        access_log off;
        client_max_body_size 4k;
        add_header Cache-Control "no-store" always;
        proxy_pass http://127.0.0.1:3901;
        proxy_http_version 1.1;
        proxy_connect_timeout 5s;
        proxy_read_timeout 35s;
        proxy_set_header Host $host;
        proxy_set_header Authorization $http_authorization;
    }
'''.replace('__MATCH__','^~' if route.endswith('/') else '=').replace('__ROUTE__',route).replace('__METHOD__',method)
    starts=[m.start() for m in re.finditer(r'(?m)^server \{',original)]
    candidates=[]
    for start,end in zip(starts,starts[1:]+[len(original)]):
        section=original[start:end]
        if ('    server_name test-cloud.editorlm.com;' in section and '    listen 443 ssl;' in section):
            candidates.append((start,end,section))
    if len(candidates)!=1:raise ValueError('billing_nginx_target_invalid')
    start,end,section=candidates[0]
    if section.count('server_name ')!=1 or section.count('    location / {')!=1:
        raise ValueError('billing_nginx_proxy_unknown')
    if marker in original:
        if (original.count(marker)!=1 or section.count(block)!=1 or original.count(zone)!=1
                or 'editorlm_billing_api' in original.replace(block,'').replace(zone,'')):
            raise ValueError('billing_nginx_conflict')
        remainder=section.replace(block,'')
        if any(route in remainder for route,_ in routes):raise ValueError('billing_nginx_conflict')
        return original
    if 'editorlm_billing_api' in original or any(route in section for route,_ in routes):
        raise ValueError('billing_nginx_conflict')
    at=start+section.index('    location / {')
    return zone+original[:at]+block+original[at:]

def dedicated_billing_configuration(original):
    """Offline complete API routing plus the existing editor admission gate."""
    return dedicated_test_maintenance(dedicated_billing_api(original))
