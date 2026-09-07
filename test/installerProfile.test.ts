import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import test from "node:test";

test("profile update preserves JSONC, backups and other profiles while restoring the assistant surface", () => {
  const code = String.raw`
import importlib.util, pathlib, tempfile, json, sys
spec=importlib.util.spec_from_file_location('profile_fix',sys.argv[1]); module=importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
with tempfile.TemporaryDirectory() as directory:
 root=pathlib.Path(directory); (root/'globalStorage').mkdir(); profile=root/'profiles/editorlm-id'; profile.mkdir(parents=True)
 registry=root/'globalStorage/storage.json'; registry.write_text(json.dumps({'userDataProfiles':[{'name':'EditorLM','location':'editorlm-id'}]}))
 settings=profile/'settings.json'; original=b'{\n // Preserve this comment\n "editor.fontSize": 19,\n "chat.disableAIFeatures": true,\n "note": "chat.disableAIFeatures: false",\n}\n'
 # Interpret only the explicit test newline escapes above.
 original=original.replace(b'\\n',b'\n')
 settings.write_bytes(original); default=root/'settings.json'; default.write_text('{"chat.disableAIFeatures":false}')
 assert module.configure(root) is True
 assert settings.read_bytes()==original.replace(b'"chat.disableAIFeatures": true',b'"chat.disableAIFeatures": false',1)
 assert list(profile.glob('settings.before-copilot-*.json'))[0].read_bytes()==original
 assert default.read_text()=='{"chat.disableAIFeatures":false}'
 assert module.configure(root) is False
 assert len(list(profile.glob('settings.before-copilot-*.json')))==1
 settings.write_text('{/*comment*/"editor.wordWrap":"on",}')
 assert module.configure(root) is True
 assert module.parse(settings.read_text())[0]=={'editor.wordWrap':'on','chat.disableAIFeatures':False}
 settings.write_bytes(original)
 default.write_text('{"workbench.settings.applyToAllProfiles":["chat.disableAIFeatures"]}')
 assert module.configure(root) is False and settings.read_bytes()==original
 default.write_text('{}')
 for location in ['../outside','other/nested']:
  registry.write_text(json.dumps({'userDataProfiles':[{'name':'EditorLM','location':location}]}))
  assert module.configure(root) is False
 registry.write_text(json.dumps({'userDataProfiles':[{'name':'EditorLM','location':'editorlm-id','useDefaultFlags':{'settings':True}}]}))
 assert module.configure(root) is False
 print('profile-update-passed')
`;
  const result = spawnSync(process.env.EDITORLM_TEST_SERVICE_PYTHON ?? "python", ["-c", code, resolve("installer/configure-editorlm-profile.py")], { encoding: "utf8", windowsHide: true });
  assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`);
  assert.match(result.stdout, /profile-update-passed/);
});
