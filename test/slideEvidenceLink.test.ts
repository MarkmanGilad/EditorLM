import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { splitDesktopEvidenceQuery } from "../src/integrations/pdfPageNavigation.js";
import { getSourceLineMetadata, readSourceText } from "../src/sources/sourceText.js";
import { checkReferences } from "../src/sources/referenceChecker.js";
import { processBasicTextSource } from "../src/sources/basicProcessing.js";
import { readSourceRegistry, saveSourceRegistry } from "../src/sources/sourceRegistry.js";
import { buildSlideLink, parseSlideQuery, parseSlideFragment, resolveSlideLink, slideLabelRange } from "../src/sources/slideEvidenceLink.js";
import { ensureProjectIdentity } from "../src/usage/projectIdentity.js";
import { presentationSlideCount } from "../src/shared/locationMap.js";

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const deck = "sources/מצגת 4.2 (א) #100% + [בדיקה].pptx";
const doc = "work/סיכום.md";
const encoded = deck.split("/").map(encodeURIComponent).join("/");
const adjacent = (lines: string) => " <!-- editorlm-source-ref: [" + encoded + "#L" + lines + "] -->";

async function fixture(t: TestContext) {
  const root = await fs.mkdtemp(path.join(tmpdir(), "editorlm-slides-"));
  t.after(async () => {
    assert.equal(path.dirname(path.resolve(root)), path.resolve(tmpdir()));
    assert.ok(path.basename(root).startsWith("editorlm-slides-"));
    await fs.rm(root, { recursive: true, force: true });
  });
  for (const dir of ["work","sources",".editorlm/state"]) await fs.mkdir(path.join(root,dir),{recursive:true});
  const original = path.join(root,deck);
  await fs.writeFile(original,"original presentation fixture");
  await processBasicTextSource(root,deck);
  const registry = await readSourceRegistry(root), record = registry.sources[deck]!;
  const parsed = ".editorlm/state/text.txt", location = ".editorlm/state/slides.json";
  const text = "two\ntwenty-six\nmore on 26\ntwenty-seven";
  const map = {schemaVersion:5, format:"pptx", sourcePath:deck, sourceSha256:record.sourceSha256,
    canonicalTextSha256:hash(text), slideCount:27, visualAssets:[],
    slides:Array.from({length:27},(_,i)=>({unitKind:"slide",unitIndex:i+1})),
    entries:[[2,1,1],[26,2,3],[27,4,4]].map(([slide,first,last])=>({
      unitKind:"slide", unitIndex:slide, elementId:"shape-"+slide,
      sourceLocation:"slide["+slide+"]/part[ppt/slides/slide"+slide+".xml]/shape[2]",
      parsedTextLineStart:first, parsedTextLineEnd:last,
    }))};
  await fs.writeFile(path.join(root,parsed),text);
  await fs.writeFile(path.join(root,location),JSON.stringify(map));
  Object.assign(record.lastProcessed, { parsedTextPath:parsed, canonicalTextSha256:hash(text),
    locationMapPath:location, locationMapSha256:hash(JSON.stringify(map)) });
  await saveSourceRegistry(root,registry);
  const {version,lines} = await readSourceText(root,deck);
  const header = "<!-- editorlm-source-versions: "+JSON.stringify({schemaVersion:1,sources:{[deck]:version}})+" -->\n";
  const check = async (body: string, metadata = false) => {
    await fs.writeFile(path.join(root,doc),(metadata ? header : "")+body);
    return (await checkReferences(root,[doc])).findings;
  };
  const link = (slide: number, line: number, projectId?: string) => buildSlideLink({...version,slide,line},projectId);
  return {root,original,location:path.join(root,location),map,version,lines,link,check,id:ensureProjectIdentity(root).id};
}

test("metadata and direct reads bind each link to the requested line on the original slide", async t => {
  const {root,lines,version,original} = await fixture(t);
  const originalRuntime = process.env.EDITORLM_DESKTOP_RUNTIME;
  try {
    for (const desktop of [false,true]) {
      if (desktop) process.env.EDITORLM_DESKTOP_RUNTIME = root;
      else delete process.env.EDITORLM_DESKTOP_RUNTIME;
      for (const detail of ["links","full"] as const) {
        const result = await getSourceLineMetadata(root,deck,{version,detail,line_ranges:[1,3,4]});
        assert.equal(result.versionStatus,"current");
        assert.equal(result.locations.length,3);
        for (const [i,slide,line] of [[0,2,1],[1,26,3],[2,27,4]] as const) {
          const url = new URL(result.locations[i]!.link);
          assert.equal(url.protocol,desktop?"editorlm:":"vscode:");
          assert.equal(url.pathname,"/open-slide");
          assert.equal(url.searchParams.has("path"),false);
          const query = desktop ? splitDesktopEvidenceQuery(url.search,parseSlideQuery).evidence : url.search;
          assert.equal(parseSlideQuery(query).line,line);
          assert.deepEqual(await resolveSlideLink(root,query),{absolutePath:original,slide});
        }
      }
    }
  } finally {
    if (originalRuntime===undefined) delete process.env.EDITORLM_DESKTOP_RUNTIME;
    else process.env.EDITORLM_DESKTOP_RUNTIME=originalRuntime;
  }
  assert.equal(new URL((lines[2]!.locations[0] as any).link).searchParams.get("line"),"3");
});

test("a wrong slide, wrong line, reversed range, label mismatch or different project fails verification", async t => {
  const {root,link,id,check} = await fixture(t);
  const cases: Array<[string,string,string?]> = [
    ["מצגת 4.2, שקף 2",link(2,1,id),"1"],["שקפים 26–27",link(26,2),"2-L4"],["Slides 26–27",link(26,3,id)],
    ["שקף 28",link(28,4)],["שקף 26",link(26,1)],["שקופית 2",link(26,2)],
    ["שקפים 26–28",link(26,2)],["Slides 26-25",link(26,2)],["שקפים 26–27",link(26,2),"2-L3"],
    ["שקף 2",link(2,1),"2-L3"],["שקף 2",link(2,1,randomUUID())],["שקף 2",link(2,1)+"&slide=26"],
  ];
  for (const [index,[label,target,ref]] of cases.entries()) {
    const result = await check("["+label+"]("+target+")"+(ref?adjacent(ref):""),true);
    assert.equal(result.at(-1)!.status,index<3?"valid":"broken",JSON.stringify(result));
  }
  for (const query of [link(28,4),link(26,1),link(2,99)]) await assert.rejects(resolveSlideLink(root,new URL(query).search),/slide/);
});

test("delivery links, reference-style links and legacy paths preserve the degree of verification", async t => {
  const {check,link,id} = await fixture(t);
  const valid=link(26,2,id);
  for (const body of ["<"+valid+">", "[שקף 26](<"+valid+">)", "[שקף 26][a]\n\n[a]: <"+valid+">"]) {
    assert.deepEqual((await check(body)).map(f=>f.status),["valid"]);
  }
  for (const body of ["[שקף 26](<"+valid+"> \"deck\")"+adjacent("4"),"[שקף 26][a]"+adjacent("4")+"\n\n[a]: "+valid]) {
    assert.equal((await check(body,true)).at(-1)!.status,"broken");
  }
  const local = "../"+encoded;
  const results = await check(["", "#slide=2", "#slide=26-27", "#slide=0", "#slide=28", "#slide=26-99"]
    .map(suffix=>"[deck]("+local+suffix+")").join("\n"));
  assert.deepEqual(results.map(f=>f.status),["not_checked","not_checked","not_checked","broken","broken","broken"]);
  assert.equal((await check("[שקפים 26–27]("+local+"#slide=26-27)"+adjacent("2-L4"),true)).at(-1)!.status,"valid");
});

test("stale identities, changed originals and changed location maps cannot silently resolve a slide", async t => {
  const {root,original,link,check,location,map,version} = await fixture(t);
  const target = link(2,1);
  const stale = [target.replace("versionId=v1","versionId=v2"),target.replace(/canonicalRevision=\d+/,"canonicalRevision=99")];
  for (const href of stale) {
    assert.equal((await check("[שקף 2]("+href+")"))[0]!.status,"stale");
    await assert.rejects(resolveSlideLink(root,new URL(href).search));
  }
  await assert.rejects(resolveSlideLink(root,new URL(target.replace(version.sourceId,"missing")).search));
  await fs.writeFile(location,JSON.stringify({...map, slideCount:30}));
  assert.equal((await check("[שקף 2]("+target+")"))[0]!.status,"stale");
  await assert.rejects(resolveSlideLink(root,new URL(target).search));
  await fs.writeFile(location,JSON.stringify(map));
  await fs.appendFile(original," changed");
  assert.equal((await check("[שקף 2]("+target+")"))[0]!.status,"stale");
  await assert.rejects(resolveSlideLink(root,new URL(target).search));
});

test("strict slide syntax and range endpoints never clamp or accept arbitrary paths", () => {
  const url = buildSlideLink({sourceId:"deck + #%",versionId:"v1",canonicalRevision:0,slide:26,line:103});
  const query = new URL(url).search;
  assert.equal(parseSlideQuery(query).sourceId,"deck + #%");
  for (const invalid of ["&path=deck.pptx","&line=0","&extra=1","&projectId=abc","&slide=2"]) assert.throws(()=>parseSlideQuery(query+invalid));
  for (const value of ["0","01","-1","1.2","9007199254740993","abc","%ZZ",""]) {
    assert.throws(()=>parseSlideQuery(query.replace("slide=26","slide="+value)));
    assert.throws(()=>parseSlideFragment("slide="+value));
  }
  for (const value of ["slide=26–27","slide=26-27","slide=26—27"]) assert.deepEqual(parseSlideFragment(value),{slide:26,end:27});
  assert.throws(()=>parseSlideFragment("slide=26-2"));
  assert.deepEqual(slideLabelRange("מצגת 4.2, שקפים 26–27"),{slide:26,end:27});
  assert.deepEqual(slideLabelRange("מצגת 4.2, שקפים \u206626–27\u2069"),{slide:26,end:27});
  assert.equal(slideLabelRange("מצגת 4.2"),undefined);
  assert.equal(presentationSlideCount({schemaVersion:5,format:"pptx",slideCount:2,slides:[{unitKind:"slide",unitIndex:1}]}),undefined);
});
