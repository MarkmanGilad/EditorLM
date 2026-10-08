"""Root-document wake admission; all editor assets keep native Coder routing."""

def configuration(original):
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
