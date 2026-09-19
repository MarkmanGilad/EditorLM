// After actual visual acceptance, remove only this fresh test's render cache
// from view and prove retained Office evidence renders without Office discovery.
const fs = require('node:fs/promises');
const path = require('node:path');
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { getVisualReview } = require('../out/src/sources/visualReview.js');
(async () => {
  const [supplied, source] = process.argv.slice(2);
  assert.ok(supplied && source);
  const root = await fs.realpath(path.resolve(supplied));
  const sandbox = await fs.realpath(path.resolve('.test-runtime'));
  const contained = (parent, child) => { const rel = path.relative(parent, child); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
  assert.ok(contained(sandbox, root) && path.basename(root).startsWith('plan14-'));
  const accepted = JSON.parse(await fs.readFile(path.join(root, 'acceptance-result.json'), 'utf8'));
  assert.equal(accepted.source, source);
  const queue = await getVisualReview(root, source);
  assert.equal(queue.pendingCount + queue.unresolvedCount, 0);
  const cache = path.join(root, '.editorlm/tmp/render');
  const moved = path.join(root, '.editorlm/tmp/render-inspected-' + randomUUID());
  assert.ok(contained(root, await fs.realpath(cache)) && contained(root, moved));
  await fs.rename(cache, moved); // Preserve the old cache rather than delete evidence.
  const registryFile = path.join(root, '.editorlm/state/source-registry.json');
  const before = await fs.readFile(registryFile);
  const selected = [], seen = new Set();
  for (const item of queue.items) {
    const mapping = item.review.mapping;
    const key = [mapping.assetPath ?? mapping.derivativePath, mapping.pageStart ?? 0].join(':');
    if (!seen.has(key)) { seen.add(key); selected.push(item); }
  }
  const runtime = path.join(process.env.LOCALAPPDATA, 'EditorLM/runtime/python-3.12.10/Scripts/python.exe');
  const script = `import sys,json,runpy,uuid,os
from pathlib import Path
root=Path(sys.argv[1]);sys.path.insert(0,str(root/'.editorlm/tools'))
import office_renderer
def forbidden(*args,**kwargs): raise AssertionError('Retained evidence attempted Office discovery')
office_renderer.find_soffice=forbidden
execute=runpy.run_path(str(root/'.editorlm/tools/render-source-page.py'))['execute']
print(json.dumps(execute(root,json.loads(sys.argv[2]),uuid.uuid4().hex,os.getpid())))
`;
  const images = [];
  for (const item of selected) {
    const request = {source,mode:'review',review_element_id:item.elementId,
      source_sha256:queue.version.sourceSha256,location_map_sha256:queue.locationMapSha256};
    const output = await promisify(execFile)(runtime, ['-B','-c',script,root,JSON.stringify(request)],{timeout:60000});
    images.push(...JSON.parse(output.stdout).images.map(image => path.join(root,image.imagePath)));
  }
  assert.deepEqual(await fs.readFile(registryFile),before);
  assert.equal((await getVisualReview(root,source)).resolvedCount,queue.resolvedCount);
  const pixelCheck = await promisify(execFile)(runtime,['-B','-c',`import sys,json,hashlib
from pathlib import Path
from PIL import Image
def pixels(file):
 with Image.open(file) as i:
  i=i.convert('RGB');return hashlib.sha256(str(i.size).encode()+i.tobytes()).hexdigest()
old={pixels(p) for p in Path(sys.argv[1]).rglob('1.png')}
result=[pixels(p) in old for p in json.loads(sys.argv[2])]
assert all(result),result
print(json.dumps(result))
`,moved,JSON.stringify(images)]);
  const result = {source, renderCacheMovedAside:true, movedCachePath:moved, officeDiscoveryForbidden:true,
    retainedPixelsMatchActuallyInspectedViews:JSON.parse(pixelCheck.stdout),
    renderedRetainedMappings:selected.length, registryUnchanged:true, images};
  await fs.writeFile(path.join(root,'retained-acceptance.json'),JSON.stringify(result,null,2));
  console.log(JSON.stringify(result));
})().catch(error => {console.error(error);process.exitCode=1;});
