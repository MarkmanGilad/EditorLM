"""Add a same-origin browser logout page; Coder owns session revocation."""


def configuration(original):
    if '# editorlm-cloud-sign-out' in original:
        return original
    start = original.index('    server_name cloud.editorlm.com;', original.index('listen 443 ssl;'))
    at = original.index('    location ', start)
    block = '''    # editorlm-cloud-sign-out
    location = /editorlm/sign-out {
        if ($http_sec_fetch_site = cross-site) { return 403; }
        alias /var/www/editorlm-cloud/cloud-sign-out.html;
        default_type text/html;
        add_header Cache-Control "no-store" always;
        add_header Content-Security-Policy "default-src 'none'; script-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'" always;
        add_header X-Content-Type-Options nosniff always;
    }
    location = /editorlm/sign-out.js {
        alias /var/www/editorlm-cloud/cloud-sign-out.js;
        default_type application/javascript;
        add_header Cache-Control "no-store" always;
        add_header X-Content-Type-Options nosniff always;
    }
'''
    return original[:at] + block + original[at:]
