"""Build provenance for the dedicated candidate workflow; never sign or promote."""
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import zipfile

from cloud_release_candidate import build_candidate, sha
from cloud_release_contract import MAX_MANIFEST, digest, fields, integer, name, parse, require

WORKFLOW = '.github/workflows/cloud-release-candidate.yml'
REPOSITORY = 'MarkmanGilad/EditorLM'
SUBSCRIPTION = 'c05ec920-9a4d-4735-a244-dea788a58964'
TENANT = '9a01805e-e524-4232-9a08-e1fac3b477de'


def verify_native_inputs(components, inputs, temporary):
    """Exercise exact cached vendor code without activating an extension/provider."""
    folder = temporary / 'native-activity-verification'
    folder.mkdir(mode=0o700)
    for identity, paths in {'codex': ['out/extension.js'],
                            'claude-code': ['extension.js', 'webview/index.js']}.items():
        selected = [c for c in components if c['id'] == identity]
        require(len(selected) == 1, 'native_activity_components_missing')
        artifact = selected[0]['artifact']; archive = inputs / artifact['file']
        require(archive.stat().st_size == artifact['bytes'] and sha(archive) == artifact['sha256'], 'artifact_hash_mismatch')
        with zipfile.ZipFile(archive) as package:
            for path in paths:
                info = package.getinfo('extension/' + path)
                require(0 < info.file_size <= 12 * 1024 * 1024, 'native_activity_file_invalid')
                destination = folder / identity / path
                destination.parent.mkdir(parents=True, exist_ok=True)
                destination.write_bytes(package.read(info))
    codex_version = next(c['version'] for c in components if c['id'] == 'codex')
    environment = dict(os.environ,
        EDITORLM_CLAUDE_CURRENT_TEST_BUNDLE=str(folder / 'claude-code/extension.js'))
    codex_bundle = str(folder / 'codex/out/extension.js')
    if codex_version == '26.1117.41037':
        environment['EDITORLM_CODEX_NOV24_ACTIVITY_FIXTURE'] = codex_bundle
        environment.pop('EDITORLM_CODEX_TEST_BUNDLE', None)
    else:
        environment['EDITORLM_CODEX_TEST_BUNDLE'] = codex_bundle
        environment.pop('EDITORLM_CODEX_NOV24_ACTIVITY_FIXTURE', None)
    result = subprocess.run([shutil.which('node'), '--test', 'test/cloudClaudeActivity.test.cjs',
                             'test/cloudCodexActivity.test.cjs'], env=environment, timeout=120)
    require(result.returncode == 0, 'native_activity_verification_failed')


def check_run(run):
    require(isinstance(run, dict) and run.get('status') == 'completed' and run.get('conclusion') == 'success'
            and run.get('head_branch') == 'codex/azure-integrated-rollout' and run.get('event') == 'workflow_dispatch'
            and run.get('head_repository', {}).get('full_name') == REPOSITORY and run.get('path') == WORKFLOW
            and isinstance(run.get('head_sha'), str) and re.fullmatch('[a-f0-9]{40}', run['head_sha'])
            and integer(run.get('id'), 1) and integer(run.get('run_attempt'), 1), 'candidate_run_untrusted')


def verify_candidate_provenance(folder, run, approved_id, approved_sha):
    check_run(run); folder = Path(folder)
    provenance = parse((folder / 'provenance.json').read_bytes())
    require(provenance == {'schemaVersion': 1, 'repository': REPOSITORY, 'workflow': WORKFLOW,
                           'sourceCommit': run['head_sha'], 'runId': run['id'], 'runAttempt': run['run_attempt'],
                           'releaseId': approved_id, 'manifestSha256': approved_sha}, 'candidate_provenance_mismatch')
    receipt = parse((folder / 'candidate.json').read_bytes())
    require(receipt.get('sourceCommit') == run['head_sha'] and receipt.get('manifestSha256') == approved_sha
            and receipt.get('releaseId') == approved_id and receipt.get('signed') is False
            and receipt.get('deployed') is False and receipt.get('validation') == 'archive-preparation-only',
            'candidate_provenance_mismatch')
    raw = (folder / 'manifest.json').read_bytes()
    require(__import__('hashlib').sha256(raw).hexdigest() == approved_sha, 'approval_hash_mismatch')
    manifest = parse(raw, MAX_MANIFEST)
    require(manifest.get('releaseId') == approved_id and manifest.get('channel') == 'sandbox', 'approval_release_mismatch')
    core = [c for c in manifest.get('components', []) if c.get('id') == 'editorlm-core']
    require(len(core) == 1 and core[0].get('buildId') == run['head_sha'], 'candidate_source_mismatch')


def build(environment):
    require(environment.get('GITHUB_EVENT_NAME') == 'workflow_dispatch'
            and environment.get('GITHUB_REPOSITORY') == REPOSITORY and environment.get('GITHUB_REF') == 'refs/heads/codex/azure-integrated-rollout'
            and environment.get('GITHUB_ACTOR') == 'MarkmanGilad'
            and environment.get('GITHUB_TRIGGERING_ACTOR') == 'MarkmanGilad'
            and environment.get('GITHUB_WORKFLOW_REF') == REPOSITORY + '/' + WORKFLOW + '@refs/heads/codex/azure-integrated-rollout',
            'candidate_workflow_required')
    commit = environment.get('GITHUB_SHA', '')
    require(re.fullmatch('[a-f0-9]{40}', commit), 'candidate_source_invalid')
    require(subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip() == commit
            and not subprocess.check_output(['git', 'status', '--porcelain', '--untracked-files=no'], text=True).strip(),
            'candidate_checkout_changed')
    require(name(environment.get('RELEASE_ID')) and re.fullmatch('[1-9][0-9]{0,14}', environment.get('RELEASE_SEQUENCE', '')),
            'candidate_invalid')
    for key in ('GITHUB_RUN_ID', 'GITHUB_RUN_ATTEMPT'):
        require(re.fullmatch('[1-9][0-9]{0,19}', environment.get(key, '')), 'candidate_run_untrusted')
    lock = parse(Path('infrastructure/azure/cloud-release-inputs.json').read_bytes())
    fields(lock, ['schemaVersion', 'base', 'components', 'failureRecovery'], ['schemaVersion', 'base', 'components'])
    require(type(lock['schemaVersion']) is int and lock['schemaVersion'] == 1, 'candidate_invalid')
    version = json.loads(Path('package.json').read_bytes())['version']
    require(re.fullmatch(r'[0-9]+\.[0-9]+\.[0-9]+', version)
            and tuple(map(int, version.split('.'))) > tuple(map(int, lock['base']['core'].split('.'))),
            'candidate_core_version_must_advance')
    account = json.loads(subprocess.check_output(['az', 'account', 'show', '-o', 'json']))
    require(account['id'] == SUBSCRIPTION and account['tenantId'] == TENANT, 'candidate_storage_target_invalid')
    temporary = Path(environment['RUNNER_TEMP']); inputs = temporary / 'release-inputs'
    inputs.mkdir(mode=0o700, exist_ok=False)
    components = []
    for item in lock['components']:
        artifact = item['artifact']; require(digest(artifact['sha256']), 'artifact_invalid')
        file = artifact['sha256'] + '.artifact'
        # A separate read-only identity is required. No account key or signer is used.
        fetched = subprocess.run(['az', 'storage', 'blob', 'download', '--account-name', 'steditorlmtestc05ec920',
            '--container-name', 'release-inputs', '--name', 'artifacts/' + artifact['sha256'],
            '--file', str(inputs / file), '--auth-mode', 'login', '--only-show-errors', '--no-progress'],
            capture_output=True, timeout=300)
        require(fetched.returncode == 0, 'candidate_input_unavailable')
        components.append({**item, 'artifact': dict(artifact, file=file)})
    verify_native_inputs(components, inputs, temporary)
    core = inputs / 'editorlm-core.vsix'; shutil.copyfile(temporary / 'editorlm-core.vsix', core)
    components.append({'id': 'editorlm-core', 'version': version, 'buildId': commit,
                       'artifact': {'file': core.name, 'format': 'vsix', 'sha256': sha(core), 'bytes': core.stat().st_size}})
    output = temporary / 'cloud-release-candidate'
    specification = {'schemaVersion': 1, 'releaseId': environment['RELEASE_ID'],
        'sequence': int(environment['RELEASE_SEQUENCE']), 'base': lock['base'], 'components': components,
        'nativeActivity': True}
    if 'failureRecovery' in lock: specification['failureRecovery'] = lock['failureRecovery']
    receipt = build_candidate(specification, inputs, output,
        adapters=Path('infrastructure/azure').resolve(), node=shutil.which('node'), source_commit=commit)
    provenance = {'schemaVersion': 1, 'repository': REPOSITORY, 'workflow': WORKFLOW, 'sourceCommit': commit,
                  'runId': int(environment['GITHUB_RUN_ID']), 'runAttempt': int(environment['GITHUB_RUN_ATTEMPT']),
                  'releaseId': receipt['releaseId'], 'manifestSha256': receipt['manifestSha256']}
    (output / 'provenance.json').write_text(json.dumps(provenance, sort_keys=True, indent=2), encoding='utf-8')
    # Job logs remain readable when the Actions artifact download endpoint is unavailable.
    print('CANDIDATE_RELEASE_ID=' + receipt['releaseId'], flush=True)
    print('CANDIDATE_MANIFEST_SHA256=' + receipt['manifestSha256'], flush=True)
    with Path(environment['GITHUB_STEP_SUMMARY']).open('a', encoding='utf-8') as summary:
        summary.write('Unsigned test candidate (not deployed)\n\nRelease: `' + receipt['releaseId']
                      + '`\n\nManifest SHA-256: `' + receipt['manifestSha256'] + '`\n')


if __name__ == '__main__':
    try: build(os.environ)
    except Exception:
        raise SystemExit('Candidate build failed; no promotion or deployment was attempted.') from None
