"""Linux worker for test-desktop-registration-qa.cjs, never part of the shipped service.

The optional prepare step downloads verified archives into this run's /tmp tree.
Offline and check require a private /tmp/elm-auth-qa-*/downloads cache instead.
Only the loopback test harness ever runs account, mail and database processes.
"""
import base64
import hashlib
import io
import json
import os
from pathlib import Path
import platform
import re
import shutil
import select
import signal
import time
import socket
import stat
import subprocess
import sys
import tarfile
import tempfile
import zipfile

# Node release SHASUMS, GitHub asset digests, pip PyPI metadata and the
# PostgreSQL signed jammy-pgdg Packages index (ACCC4CF8). npm is checked
# again against the source package-lock's SHA512 before compiling.
ARCHIVES = [
    ('node.tar.xz','https://nodejs.org/dist/v24.24.0/node-v24.24.0-linux-x64.tar.xz','e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17'),
    ('auth.tar.xz','https://github.com/supabase/auth/releases/download/v2.196.0/auth-v2.196.0-amd64.tar.xz','0d35d4c06a9ae673d06bc8579aeef6bba6f7551fa7842f9fcdac33ec926e360c'),
    ('postgrest.tar.xz','https://github.com/PostgREST/postgrest/releases/download/v16.2/postgrest-v16.2-linux-static-x86-64.tar.xz','4712595baae0f5d84a527d55a11166d6bf4d9b0f1d102505c5e9d59219787f08'),
    ('pip-25.3-py3-none-any.whl','https://files.pythonhosted.org/packages/44/3c/d717024885424591d5376220b5e836c2d5293ce2011523c9de23ff7bf068/pip-25.3-py3-none-any.whl','9655943313a94722b7774661c21049070f6bbb0a1516bf02f7c8d5d9201514cd'),
    ('postgresql-17.deb','https://apt.postgresql.org/pub/repos/apt/pool/main/p/postgresql-17/postgresql-17_17.12-1.pgdg22.04+1_amd64.deb','7a0711320e9df05e59ae4b5ba125a93feea231194cfd1faab559eefb557b7ef3'),
    ('postgresql-client-17.deb','https://apt.postgresql.org/pub/repos/apt/pool/main/p/postgresql-17/postgresql-client-17_17.12-1.pgdg22.04+1_amd64.deb','b83fc57d4da027d3b9642c3521b5d027ff4984dfb7bcc0db3cfd648fb5ebdccc'),
    ('libpq5.deb','https://apt.postgresql.org/pub/repos/apt/pool/main/p/postgresql-19/libpq5_19.0-2.pgdg22.04+1_amd64.deb','f38d2f56f11204d4607d10aca6bb22796c05974f8467cb0f72ed0459484ea1c7'),
    ('python312.tar.gz','https://github.com/astral-sh/python-build-standalone/releases/download/20261215/cpython-3.12.16%2B20261215-x86_64-unknown-linux-gnu-install_only_stripped.tar.gz','482ab7e324d42b0701f9ae88a8a86e9591b84a9a89d69e91d760796474609aad'),
    ('typescript.tgz','https://registry.npmjs.org/typescript/-/typescript-5.9.3.tgz','10e108c9cf7d5f2879053dff18515fb405abf2ccef63eaaf017d9c571687a1d3'),
]
# Hashes for CPython 3.12, manylinux x86_64 only. No build hooks or sdists.
WHEELS = """Jinja2==3.1.6 --hash=sha256:85ece4451f492d0c13c5dd7c13a64681a86afae63a5f347908daf103ce6d2f67
MarkupSafe==3.0.4 --hash=sha256:8e124f974786f831d6043728e38296969d3579db8896fe004682f5758e613581
PyJWT==2.15.1 --hash=sha256:42d59d631f7768a1028a64c7ff581a9bf7519804daf91fc5b6c56e30eec5e193
annotated-types==0.9.0 --hash=sha256:aaec44242fa1ca64010f6ee8b9f5c19108ad9d0ffed1bdf51a6676c639261ed0
anyio==4.17.0 --hash=sha256:211f4001d0faeb9c51acbb0555f063aa074a1b19f93ae577af258c1a4b6db765
certifi==2026.11.20 --hash=sha256:7422df25243767b9877031a2248cb14d09ddac9beee846f4cef3d5c9191d488f
cffi==2.1.1 --hash=sha256:c1453022f490d2459a11819d83ad1d586e9ff65a12ac3e705ffebd46d3685dcf
charset-normalizer==3.5.3 --hash=sha256:e5e4785d8a0adeadfbdf75f4efc357911842674651cbafd7e97f69b11ec3cbc6
click==8.5.1 --hash=sha256:8bb5376d2006950386f8c6427613334a2acadc5f559cb80e638d00b4df957e37
cryptography==50.0.1 --hash=sha256:51afcfceb15597cf2635068e4ac9a56b2abde622edde17f37d85fd7b5306497a
fastapi==0.116.1 --hash=sha256:c46ac7c312df840f0c9e220f7964bada936781bc4e2e6eb71f1c4d7553786565
h11==0.16.0 --hash=sha256:63cf8bbe7522de3bf65932fda1d9c2772064ffb3dae62d55932da54b31cb6c86
httpcore==1.0.9 --hash=sha256:2d400746a40668fc9dec9810239072b40b4484b640a8c38fd654a024c7a1bf55
httpx==0.28.1 --hash=sha256:d909fcccc110f8c7faf814ca82a9a4d816bc5a6dbfea25d6591d6985b8ba59ad
idna==3.22 --hash=sha256:31a31af1332d71003834bba75d6ace36b5c68932a27e803d745d3fb0e78988e4
msal==1.39.0 --hash=sha256:2d2577886906cd7293850dffa2da29119966c213bfc6ec0cecf8bf7621e1ca77
psycopg-binary==3.3.5 --hash=sha256:682a17a57415c3ca1731eec018ed031f012ffcb81ba74806eb219cb396065672
psycopg==3.3.5 --hash=sha256:ce5aa5cdb4f9379f00f487590e5890bfa7df9a164648c969ffa628505e21af4e
pycparser==3.12 --hash=sha256:a076f3f489b39b43ed13563a1dafe42447445bec2e294154ec5c57fcdda4c85e
pydantic==2.13.5 --hash=sha256:346a034f080da3755d8e9cb5e00e8b07de1d39e4f6e2c87d8ab7cafa0b269a73
pydantic_core==2.46.5 --hash=sha256:0fc5be0abd4a407e200d844b404e33639a554e7bd0d448e7b9ae181be4789ac2
requests==2.34.2 --hash=sha256:2a0d60c172f83ac6ab31e4554906c0f3b3588d37b5cb939b1c061f4907e278e0
starlette==0.47.3 --hash=sha256:89c0778ca62a76b826101e7c709e70680a1699ca7da6b44d38eb0a7e61fe4b51
typing-inspection==0.4.5 --hash=sha256:bc210535442b39e1bf2805e0c7a17dfd6a4ace760c84c7f7d16245d23a6b1c39
typing_extensions==4.16.0 --hash=sha256:481caa481374e813c1b176ada14e97f1f67a4539ce9cfeb3f350d78d6370c2e8
urllib3==2.8.1 --hash=sha256:12e17a1ecf5a4b92c85b50e43c624b039033bf0ffadb98f77cd8e53fa57b0435
uvicorn==0.35.0 --hash=sha256:197535216b25ff9b785e29a0b79199f55222193d47f820816e7da751e9bc8d4a
"""
STATE = {"ready": False, "stage": "environment"}
PIP = "pip-25.3-py3-none-any.whl"
SERVICE_TESTS = """
import importlib, json, sys, unittest
from pathlib import Path

class Report(unittest.TextTestResult):
    def addSuccess(self, test):
        super().addSuccess(test)
        passed.append(test.id())

passed = []
suite = unittest.TestSuite()
for name in sys.argv[1:]:
    module = importlib.import_module(name)
    for cls in vars(module).values():
        if isinstance(cls, type) and cls.__module__ == name and issubclass(cls, unittest.TestCase):
            suite.addTests(unittest.defaultTestLoader.loadTestsFromTestCase(cls))
result = unittest.TextTestRunner(resultclass=Report).run(suite)
if not result.wasSuccessful() or result.skipped or result.expectedFailures or len(passed) != result.testsRun:
    sys.exit(1)
print(json.dumps(passed))
"""

BUILD = """
const fs = require('node:fs'), path = require('node:path');
const ts = require(process.argv[1]);
const opt = ts.convertCompilerOptionsFromJson(JSON.parse(fs.readFileSync('tsconfig.json')).compilerOptions, '.');
if (opt.errors.length) throw Error('config');
for (const id of ['capabilities/state','capabilities/signatures','capabilities/contracts','core/agentHosts','shared/atomicReplace']) {
  const fileName = 'src/' + id + '.ts', dest = 'out/src/' + id + '.js';
  const result = ts.transpileModule(fs.readFileSync(fileName,'utf8'), {fileName, compilerOptions: opt.options, reportDiagnostics:true});
  if (result.diagnostics.length) throw Error('compile');
  fs.mkdirSync(path.dirname(dest), {recursive:true});
  fs.writeFileSync(dest,result.outputText,{flag:'wx'});
}
require('./scripts/prepare-accounts-baseline.cjs');
if (process.env.EDITORLM_TEST_LINKED_CLIENT === '1') {
  require('./desktop/test/registration-client.cjs').compileProject(ts, opt.options);
}
"""


def ensure(test):
    if not test:
        raise ValueError("verification")


def execute(args, env, cwd, timeout=120, forms=False):
    # Only the interactive test fixture inherits the private pipe to the
    # renderer. Keep ordinary test output and provider errors off that pipe.
    with os.fdopen(os.dup(sys.stdout.fileno()), "wb") as channel:
        if forms:
            env = dict(env, EDITORLM_TEST_FORM_FD=str(channel.fileno()))
        proc = subprocess.Popen(args, cwd=cwd, env=env, start_new_session=True,
                                pass_fds=(channel.fileno(),) if forms else (),
                                stdin=sys.stdin if forms else subprocess.DEVNULL,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE)
    try:
        out, err = proc.communicate(timeout=timeout)
    except BaseException:
        # Isolate the child and its local test services, never signal an existing server.
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.wait()
        raise
    if proc.returncode:
        if forms:
            steps = re.findall(rb"^editorlm-qa-step ([a-z-]{1,24})$", out, flags=re.M)
            if steps:
                STATE["testStep"] = steps[-1].decode()
        match = re.search(rb"(?:test-(?:accounts-auth|desktop-registration(?:-journey-flow|-controller|-client-flow)?)|registration-client)\.cjs:\d{1,5}:\d{1,4}", err)
        if match:
            STATE["location"] = match[0].decode()
        frames = re.findall(rb'File "[^"\n]*/([a-zA-Z_][a-zA-Z0-9_]{0,60}\.py)", line (\d{1,5})', err)
        if frames:
            local = [row for row in frames if row[0] not in {b'pathlib.py', b'__init__.py', b'loader.py'}]
            STATE["frame"] = b":".join((local or frames)[-1]).decode()
        kinds = re.findall(rb"^([A-Za-z]{1,35}(?:Error|Exception)):", err, flags=re.M)
        if kinds:
            STATE["errorType"] = kinds[-1].decode()
        for pattern, reason in [
            (b"ModuleNotFoundError", "module"), (b"ImportError", "import"),
            (b"ENOENT", "missing-file"), (b"AssertionError", "assertion"),
            (b"FAILED (", "unittest"), (b"ERROR:", "postgres")]:
            if pattern in err:
                STATE["reason"] = reason
                break
        raise RuntimeError("child")
    return out, err


def digest(data):
    return hashlib.sha256(data).hexdigest()


def pin_file(path, sha):
    ensure(path.is_file() and path.resolve() == path and path.stat().st_size < 55_000_000)
    data = path.read_bytes()
    ensure(digest(data) == sha)
    return data


def download_files(folder, scratch, env):
    # This is the sole networked step. No service, account or source archive
    # has been started or opened. The child only sees a disposable home.
    import urllib.parse
    import urllib.request
    allowed = {"github.com", "release-assets.githubusercontent.com", "files.pythonhosted.org",
               "nodejs.org", "apt.postgresql.org", "registry.npmjs.org"}

    class Restrict(urllib.request.HTTPRedirectHandler):
        def redirect_request(self, req, fp, code, msg, headers, newurl):
            target = urllib.parse.urlsplit(newurl)
            ensure(target.scheme == "https" and target.hostname in allowed)
            return super().redirect_request(req, fp, code, msg, headers, newurl)

    reader = urllib.request.build_opener(urllib.request.ProxyHandler({}), Restrict())
    for name, url, sha in ARCHIVES:
        with reader.open(url, timeout=45) as response:
            data = response.read(55_000_000)
        ensure(digest(data) == sha)
        (folder / name).write_bytes(data)
    pip = pip_cli(Path(sys.executable), folder)
    execute(pip + ["download", "--no-cache-dir", "--index-url", "https://pypi.org/simple", "--only-binary=:all:",
                   "--python-version", "3.12", "--no-deps", "--require-hashes", "--dest", folder/"wheels312", "-r", scratch/"wheels.txt"],
            env, scratch, timeout=240)


def pip_cli(python, folder):
    pip = folder/PIP
    pin_file(pip, next(sha for name, _, sha in ARCHIVES if name == PIP))
    code = ("import sys;sys.path.insert(0," + repr(str(pip)) +
            ");from pip._internal.cli.main import main;sys.exit(main())")
    return [python, "-I", "-B", "-c", code, "--isolated", "--disable-pip-version-check"]


def validate_cache(path, local):
    ensure(path.is_dir() and path.resolve() == path)
    for name, _, sha in ARCHIVES:
        data = pin_file(path/name, sha)
        if path != local:
            (local/name).write_bytes(data)
    ensure((path/"wheels312").resolve() == path/"wheels312")
    wanted = set(re.findall(r"sha256:([0-9a-f]{64})", WHEELS))
    for wheel in (path/"wheels312").glob("*.whl"):
        ensure(wheel.is_file() and wheel.resolve() == wheel and wheel.stat().st_size < 32_000_000)
        data = wheel.read_bytes()
        wanted.remove(digest(data))
        if path != local:
            (local/"wheels312"/wheel.name).write_bytes(data)
    ensure(not wanted)


def stage_source(target, diagnostic, journey=False):
    header = json.loads(sys.stdin.buffer.readline(64000))
    size = header.pop("bytes") if journey else 80_000_000
    ensure(type(size) is int and 0 < size <= 80_000_000)
    raw = sys.stdin.buffer.read(size)
    ensure(not journey or len(raw) == size)
    ensure(re.fullmatch("[0-9a-f]{40}", header["revision"]))
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        ensure(archive.comment == header["revision"].encode())
        ensure(sum(f.file_size for f in archive.infolist()) < 96_000_000)
        for item in archive.infolist():
            if item.is_dir():
                continue
            dest = target/item.filename
            ensure(dest.is_relative_to(target) and dest.resolve() == dest and not dest.exists())
            ensure(not stat.S_ISLNK(item.external_attr >> 16))
            dest.parent.mkdir(parents=True, exist_ok=True)
            dest.write_bytes(archive.read(item))
    inputs = None
    if journey and "client" in header:
        inputs = header.pop("client")
        base, current = inputs["baseRevision"], inputs["productRevision"]
        ensure(all(re.fullmatch("[0-9a-f]{40}", rev) for rev in (base, current)))
        ensure(type(inputs["forward"]) is bool and inputs["forward"] == (base == current))
        length = header.pop("baseBytes")
        ensure(type(length) is int and 0 <= length < 1_000_000 and inputs["forward"] == (length == 0))
        ensure(not (target/"baseline").exists() and (target/"desktop/test/registration-client.cjs").is_file())
        common = {name+".cjs" for name in ("gate", "agent-selection", "updates", "lease", "update-status", "manual-update")}
        localized = common | {"languages.js", "entry-locale.cjs", "account-text.js", "update-text.js", "package.json"}
        checked = 0
        if length:
            data = sys.stdin.buffer.read(length)
            ensure(len(data) == length)
            files = set(inputs["basePins"])
            ensure(files == common or files == localized)
            expected = {"baseline/desktop/access/"+name for name in files}
            with zipfile.ZipFile(io.BytesIO(data)) as archive:
                ensure(archive.comment == base.encode())
                for item in archive.infolist():
                    if item.is_dir():
                        continue
                    ensure(item.filename in expected and 0 < item.file_size < 1_000_000)
                    ensure(not stat.S_ISLNK(item.external_attr >> 16))
                    expected.remove(item.filename)
                    dest = target/item.filename
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    with dest.open("xb") as stream:
                        stream.write(archive.read(item))
                ensure(not expected)
        for group, root in (("basePins", target/"baseline" if length else target), ("targetPins", target)):
            pins = inputs.pop(group)
            gate = (root/"desktop/access/gate.cjs").read_text(encoding="utf-8-sig")
            files = localized if "./entry-locale.cjs" in gate else common
            ensure(set(pins) == files)
            for name in files:
                text = (root/"desktop/access"/name).read_text(encoding="utf-8-sig")
                ensure(hashlib.sha256(text.encode()).hexdigest() == pins[name])
                checked += 1
        ensure(set(inputs) == {"forward", "baseRevision", "productRevision", "base", "target",
                               "installerBytes", "installerSha256", "vsixSha256"})
        STATE.update(baseRevision=base, productRevision=current, checkedSourceFiles=checked)
    if diagnostic:
        (target/"scripts/test-desktop-registration.cjs").write_bytes(base64.b64decode(header["fixture"], validate=True))
    else:
        ensure(set(header) == {"revision"})
    required = (target/"gateway/account-service/requirements.txt").read_text()
    pins = {line.split(" ")[0].lower() for line in WHEELS.splitlines()}
    ensure(all(line.lower().replace("[binary]", "") in pins for line in required.splitlines() if line.strip()))
    STATE["revision"] = header["revision"]
    return inputs


def unpack_python(folder, scratch):
    with tarfile.open(folder/'python312.tar.gz') as runtime:
        size = 0
        for item in runtime:
            # Only the interpreter and standard library. No links, scripts, user packages or installers.
            if not item.isfile() or not (item.name == 'python/bin/python3.12' or item.name.startswith('python/lib/')):
                continue
            if '/site-packages/' in item.name:
                continue
            size += item.size
            dest = scratch/item.name
            if not (size < 200_000_000 and dest.resolve() == dest and dest.is_relative_to(scratch)):
                raise ValueError('python runtime')
            dest.parent.mkdir(parents=True, exist_ok=True)
            with dest.open('xb') as file:
                shutil.copyfileobj(runtime.extractfile(item), file)
    interpreter = scratch/'python/bin/python3.12'
    interpreter.chmod(0o700)
    return interpreter


def unpack(scratch, folder, env, repo):
    tools, pg, venv = scratch/"bin", scratch/"pg", scratch/"venv"
    tools.mkdir()
    for name, _, _ in ARCHIVES:
        if name.endswith(".deb"):
            execute(["/usr/bin/dpkg-deb", "-x", folder/name, pg], env, scratch)
    for name, member, binary in [
            ("node.tar.xz", "node-v24.24.0-linux-x64/bin/node", "node"),
            ("postgrest.tar.xz", "postgrest", "postgrest"),
            ("auth.tar.xz", "auth", "auth"),
            ("typescript.tgz", "package/lib/typescript.js", "typescript.js")]:
        if binary == "typescript.js":
            lock = json.loads((repo/"package-lock.json").read_bytes())["packages"]["node_modules/typescript"]
            checksum = base64.b64encode(hashlib.sha512((folder/name).read_bytes()).digest()).decode()
            ensure(lock["integrity"] == "sha512-" + checksum)
        with tarfile.open(folder/name) as tf:
            entry = tf.getmember(member)
            ensure(entry.isfile() and 0 < entry.size < 160_000_000)
            (tools/binary).write_bytes(tf.extractfile(entry).read())
            (tools/binary).chmod(0o700)
    python = unpack_python(folder, scratch)
    expected = (repo/"gateway/account-service/.python-version").read_text().strip()
    version, _ = execute([python, "-I", "-B", "--version"], env, scratch)
    ensure(version.decode().startswith("Python " + expected + "."))
    execute([python, "-I", "-B", "-m", "venv", "--without-pip", venv], env, scratch)
    py = venv/"bin/python3"
    execute(pip_cli(py, folder) + ["install", "--no-index", "--no-cache-dir", "--no-compile", "--no-deps",
                                  "--only-binary=:all:", "--require-hashes", "--find-links", folder/"wheels312",
                                  "-r", scratch/"wheels.txt"], env, scratch)
    execute([py, "-I", "-B", "-c", "import cryptography.hazmat,fastapi,msal,psycopg,httpx"], env, scratch)
    pg_bin = pg/"usr/lib/postgresql/17/bin"
    env.update(EDITORLM_TEST_POSTGREST=str(tools/"postgrest"), EDITORLM_TEST_AUTH_BIN=str(tools/"auth"),
               EDITORLM_TEST_PYTHON=str(py), EDITORLM_TEST_PSQL=str(pg_bin/"psql"),
               LD_LIBRARY_PATH=str(pg/"usr/lib/x86_64-linux-gnu"))
    STATE["stage"] = "compile"
    execute([tools/"node", "-e", BUILD, tools/"typescript.js"], env, repo)
    return pg_bin, py, tools/"node"


def registration(scratch, repo, env, pg_bin, py, node, journey=False):
    STATE["stage"] = "service"
    passed, _ = execute([py, "-B", "-c", SERVICE_TESTS, "test_desktop_signin", "test_desktop_lease",
                         "test_desktop_public_trial", "test_desktop_signup_download"],
                        env, repo/"gateway/account-service")
    STATE["service"] = json.loads(passed)
    data = scratch/"db"
    STATE["stage"] = "initdb"
    execute([pg_bin/"initdb", "-D", data, "-U", "postgres", "--no-locale", "--encoding=UTF8", "-A", "trust"],
            env, scratch)
    # Never reuse a cluster, role, service URL, port or local user's credentials.
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = str(sock.getsockname()[1])
    env["EDITORLM_TEST_PGPORT"] = port
    ctl = [pg_bin/"pg_ctl", "-D", data, "-w", "-t", "90"]
    STATE["stage"] = "startup"
    try:
        execute(ctl + ["-l", scratch/"pg.log", "-o", "-h 127.0.0.1 -k " + str(scratch) + " -p " + port, "start"],
                env, scratch)
        marker = (data/"postmaster.pid").read_text().splitlines()
        ensure(marker[1] == str(data) and marker[3] == port and marker[5] == "127.0.0.1")
        STATE["stage"] = "registration"
        route = "--desktop-journey" if journey else "--desktop"
        out, _ = execute([node, "scripts/test-accounts-auth.cjs", route], env, repo,
                         timeout=1200 if journey else 270, forms=journey)
        names = re.findall(rb"^ok \d+ - (.+)$", out, flags=re.M)
        [measurement] = re.findall(rb"^editorlm-auth-qa-v1 (.+)$", out, flags=re.M)
        STATE.update(auth=[name.decode() for name in names], observed=json.loads(measurement))
    finally:
        previous = STATE["stage"]
        STATE["stage"] = "reset"
        if (data/"postmaster.pid").exists():
            execute(ctl + ["-m", "fast", "stop"], env, scratch)
        ensure(not (data/"postmaster.pid").exists())
        STATE["stage"] = previous


def work(mode, location, scratch):
    repo = scratch/"src"
    folder = scratch/"downloads"
    for sub in [repo, folder, folder/"wheels312", scratch/"home"]:
        sub.mkdir(mode=0o700)
    env = {"PATH": "/usr/bin:/bin", "HOME": str(scratch/"home"), "TMPDIR": str(scratch),
           "LC_ALL": "C.UTF-8", "PYTHONDONTWRITEBYTECODE": "1", "PYTHONNOUSERSITE": "1"}
    (scratch/"wheels.txt").write_text(WHEELS)
    if mode in {"prepare-and-run", "prepare-tools", "journey"}:
        STATE["stage"] = "preparation"
        download_files(folder, scratch, env)
        validate_cache(folder, folder)
        if mode == "prepare-tools":
            # One-use, dependency-only cache for a subsequent Offline run. No
            # account or product files enter the holder. Discard on timeout,
            # parent exit or successful copy into the isolated run.
            (scratch/"prepared").write_text("registration-cache-v1")
            print(json.dumps({"cache": str(scratch)}), flush=True)
            until = time.monotonic() + 1800
            while time.monotonic() < until and not (scratch/"consumed").exists():
                if select.select([sys.stdin], [], [], 1)[0]:
                    break
            ensure((scratch/"consumed").is_file())
            STATE.update(ready=True, stage="consumed")
            return
    else:
        STATE["stage"] = "dependencies"
        ensure(re.fullmatch(r"/tmp/elm-auth-qa-[a-z0-9_-]{8,40}", location))
        cache = Path(location)
        ensure(cache.is_dir() and cache.resolve() == cache and cache.stat().st_uid == os.getuid())
        ensure((cache.stat().st_mode & 0o077) == 0)
        validate_cache(cache/"downloads", folder)
        marker = cache/"prepared"
        if mode == "offline" and marker.is_file() and marker.resolve() == marker:
            ensure(marker.read_text() == "registration-cache-v1")
            with (cache/"consumed").open("xb") as file:
                file.write(b"copied")
    STATE.update(ready=True, stage="dependencies")
    if mode == "check":
        return
    STATE["stage"] = "source"
    inputs = stage_source(repo, mode == "diagnose", mode == "journey")
    if inputs:
        env["EDITORLM_TEST_LINKED_CLIENT"] = "1"
        env["EDITORLM_TEST_CLIENT_INPUT"] = json.dumps(inputs)
    STATE["stage"] = "preparation"
    registration(scratch, repo, env, *unpack(scratch, folder, env, repo), journey=mode == "journey")


def main():
    mode, location = sys.argv[1:]
    ensure(mode in {"offline", "prepare-and-run", "prepare-tools", "check", "diagnose", "journey"})
    ensure(sys.version_info[:2] == (3, 10) and platform.machine() == "x86_64" and os.getuid() > 0)
    ensure(Path("/tmp").resolve() == Path("/tmp") and shutil.rmtree.avoids_symlink_attacks)
    os.umask(0o077)
    prefix = "elm-auth-qa-" if mode == "prepare-tools" else "elm-registration-"
    scratch = Path(tempfile.mkdtemp(dir="/tmp", prefix=prefix))
    try:
        work(mode, location, scratch)
    finally:
        previous = STATE["stage"]
        STATE["stage"] = "cleanup"
        ensure(scratch.resolve() == scratch and scratch.parent == Path("/tmp") and scratch.stat().st_uid == os.getuid())
        ensure(not (scratch/"db/postmaster.pid").exists())
        shutil.rmtree(scratch)
        STATE.update(reset=not scratch.exists(), stage=previous)
    if mode not in {"check", "prepare-tools"}:
        STATE["stage"] = "complete"


if __name__ == "__main__":
    def stop(*_):
        raise InterruptedError()

    signal.signal(signal.SIGTERM, stop)
    code = 0
    try:
        main()
    except BaseException as error:
        import traceback
        line = [frame.lineno for frame in traceback.extract_tb(error.__traceback__) if frame.filename == __file__]
        STATE["line"] = line[-1] if line else 0
        if not STATE.get("reason"):
            STATE["reason"] = "timeout" if isinstance(error, subprocess.TimeoutExpired) else (
                "missing-file" if isinstance(error, FileNotFoundError) else "verification")
        code = 2 if STATE["stage"] == "dependencies" and not STATE["ready"] else 1
    print(json.dumps(STATE))
    sys.exit(code)
