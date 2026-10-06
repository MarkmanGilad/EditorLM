"""Real Supabase Auth contract for the website email code (no production URL or key).

Run against a local Auth server built from the upstream source, e.g. the
version kept in .test-runtime/auth-tools, configured with:
  GOTRUE_MAILER_OTP_LENGTH=8, GOTRUE_MAILER_AUTOCONFIRM=false,
  GOTRUE_URI_ALLOW_LIST containing http://localhost:31991/auth/complete,
  GOTRUE_SMTP_MAX_FREQUENCY=1s, GOTRUE_RATE_LIMIT_VERIFY / _EMAIL_SENT high,
  magic-link and confirmation templates that contain
  <b id="code">{{ .Token }}</b> and <a href="{{ .ConfirmationURL }}">.
Point EDITORLM_TEST_AUTH_URL at it and EDITORLM_TEST_MAIL_DIR at a directory
where a local SMTP catcher writes one .eml file per message.
"""
import email, glob, html, os, re, secrets, sys, time
from urllib.parse import urlsplit, parse_qs
sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "gateway", "account-service"))
import httpx
from auth_provider import AuthProvider, AuthFault, pkce_challenge

P = AuthProvider(os.environ.get("EDITORLM_TEST_AUTH_URL", "http://127.0.0.1:9999"), "sb_publishable_local", "http://localhost:31991",
                 "77000000-0000-4000-8000-000000000001", "local-client-secret", local_test=True)
raw = httpx.Client(follow_redirects=False)
results = []

def check(name, cond):
    results.append((name, bool(cond))); print(("PASS " if cond else "FAIL ") + name)

MAIL_DIR = os.environ["EDITORLM_TEST_MAIL_DIR"]

def mails(): return sorted(glob.glob(os.path.join(MAIL_DIR, "*.eml")))

def send(addr, verifier, state=None):
    before = len(mails())
    P.send_email(addr, state or secrets.token_hex(32), pkce_challenge(verifier))
    for _ in range(50):
        if len(mails()) > before: break
        time.sleep(0.1)
    msg = email.message_from_bytes(open(mails()[-1], "rb").read())
    body = (msg.get_payload(decode=True) if not msg.is_multipart() else msg.get_payload()[0].get_payload(decode=True)).decode()
    code = re.search(r'id="code">([0-9]+)<', body)[1]
    link = html.unescape(re.search(r'href="([^"]+/verify\?[^"]+)"', body)[1])
    return code, link

def open_link(link):
    r = raw.get(link)
    loc = r.headers.get("location", "")
    return parse_qs(urlsplit(loc).query).get("code", [None])[0], loc

stamp = secrets.token_hex(4)
# 1. New user (signup confirmation template), code path
a = f"new-{stamp}@example.invalid"; v = secrets.token_urlsafe(48)
code, link = send(a, v)
check("code is exactly 8 digits", re.fullmatch(r"[0-9]{8}", code))
s = P.verify_email_code(a, code)
check("new user: PKCE email code returns a session", s.access_token and s.user_id)
check("new user: email confirmed by code", P.verified_user(s.access_token)["email_confirmed_at"])
auth_code, loc = open_link(link)
check("new user: link no longer completes after code", auth_code is None)
time.sleep(1.2)

# 2. Existing user, magic-link template, code path
v = secrets.token_urlsafe(48)
code, link = send(a, v)
s2 = P.verify_email_code(a, code)
check("existing user: code returns a session for same user", s2.user_id == s.user_id)
try:
    P.verify_email_code(a, code); check("code is single use", False)
except AuthFault as e:
    check("code is single use", e.code == "authentication_code_rejected")
time.sleep(1.2)

# 3. Existing link flow unchanged (template shows code too): link -> PKCE exchange; then code fails
v = secrets.token_urlsafe(48)
code, link = send(a, v)
auth_code, loc = open_link(link)
check("link still redirects with PKCE code", auth_code)
s3 = P.exchange_desktop(auth_code, v, a)
check("link: exchange_desktop with stored verifier still works", s3.user_id == s.user_id)
try:
    P.verify_email_code(a, code); check("code rejected after link used", False)
except AuthFault as e:
    check("code rejected after link used", e.code == "authentication_code_rejected")
time.sleep(1.2)

# 4. Wrong code
v = secrets.token_urlsafe(48)
code, link = send(a, v)
wrong = str((int(code) + 1) % 10**8).zfill(8)
try:
    P.verify_email_code(a, wrong); check("wrong code rejected", False)
except AuthFault as e:
    check("wrong code rejected as authentication_code_rejected", e.code == "authentication_code_rejected")
check("right code still works after one wrong guess", P.verify_email_code(a, code).user_id == s.user_id)
time.sleep(1.2)

# 5. Resend with the same state and challenge
v = secrets.token_urlsafe(48); state = secrets.token_hex(32)
code1, link1 = send(a, v, state)
time.sleep(1.2)
code2, link2 = send(a, v, state)
try:
    P.verify_email_code(a, code1); check("resend: first code replaced", False)
except AuthFault as e:
    check("resend: first code replaced", e.code == "authentication_code_rejected")
c1, _ = open_link(link1)
check("resend: first link replaced", c1 is None)
c2, loc2 = open_link(link2)
check("resend: new link redirects with same state", c2 and parse_qs(urlsplit(loc2).query).get("state") == [state])
check("resend: new link exchanges with the same verifier", P.exchange_desktop(c2, v, a).user_id == s.user_id)
time.sleep(1.2)

# 6. Resend then the new code
v = secrets.token_urlsafe(48)
code1, _ = send(a, v); time.sleep(1.2); code2, _ = send(a, v)
check("resend: new code works", P.verify_email_code(a, code2).user_id == s.user_id)

# 7. Code bound to its email address
b = f"other-{stamp}@example.invalid"; time.sleep(1.2)
code, _ = send(a, secrets.token_urlsafe(48))
try:
    P.verify_email_code(b, code); check("code cannot be used for another address", False)
except AuthFault as e:
    check("code cannot be used for another address", e.code in {"authentication_code_rejected"})

print(f"\n{sum(ok for _, ok in results)}/{len(results)} passed")
sys.exit(0 if all(ok for _, ok in results) else 1)
