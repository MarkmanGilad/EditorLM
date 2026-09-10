import test from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { tmpdir } from "node:os";
import { migrateMedicalEvidence, MEDICAL_EVIDENCE_INDEX, LEGACY_MEDICAL_EVIDENCE_INDEX } from "../src/project/medicalEvidence.js";
import { refreshManagedProjectMap } from "../src/project/projectAssets.js";
import { initializeTestProject } from "./projectFixture.js";

test("managed map refresh integrates migration and exposes conflicts without overwriting evidence", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "medical-refresh-"));
  try {
    await initializeTestProject(root);
    await refreshManagedProjectMap(root, 2);
    const mapPath = path.join(root, ".editorlm/PROJECT_MAP.md");
    const initialMap = await fs.readFile(mapPath, "utf8");
    assert.ok(initialMap.includes(MEDICAL_EVIDENCE_INDEX));
    assert.ok(!initialMap.includes("{{MEDICAL_EVIDENCE_INDEX}}"));
    await assert.rejects(fs.access(path.join(root, MEDICAL_EVIDENCE_INDEX)));
    const legacy = path.join(root, LEGACY_MEDICAL_EVIDENCE_INDEX);
    await fs.mkdir(path.dirname(legacy), { recursive: true });
    await fs.writeFile(legacy, "Legacy evidence");
    await refreshManagedProjectMap(root, 2);
    assert.equal(await fs.readFile(path.join(root, MEDICAL_EVIDENCE_INDEX), "utf8"), "Legacy evidence");
    await fs.writeFile(legacy, "Different evidence");
    await refreshManagedProjectMap(root, 2);
    assert.match(await fs.readFile(mapPath, "utf8"), /Medical evidence migration needs review/);
    assert.equal(await fs.readFile(path.join(root, MEDICAL_EVIDENCE_INDEX), "utf8"), "Legacy evidence");
    assert.equal(await fs.readFile(legacy, "utf8"), "Different evidence");
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});

test("medical migration preserves content, rebases links, archives the old index and is repeat-safe", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "medical-migration-"));
  try {
    await fs.mkdir(path.dirname(path.join(root, LEGACY_MEDICAL_EVIDENCE_INDEX)), {recursive:true});
    await fs.mkdir(path.join(root, "work"));
    const old = '<a id="editorlm-a-001"></a>\n## A\n<!-- editorlm-source-versions: {} -->\n[law](../../law/rules.html#Seif1)';
    await fs.writeFile(path.join(root, LEGACY_MEDICAL_EVIDENCE_INDEX), old);
    await fs.writeFile(path.join(root, "work/IMPAIRMENT_SUMMARY.md"), '[all](../.editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md#editorlm-a-001)');
    assert.equal(await migrateMedicalEvidence(root), "migrated");
    const visible = await fs.readFile(path.join(root, MEDICAL_EVIDENCE_INDEX), "utf8");
    assert.ok(visible.includes('<!-- editorlm-source-versions: {} -->'));
    assert.ok(visible.includes('../.editorlm/law/rules.html#Seif1'));
    assert.equal(await fs.readFile(path.join(root, LEGACY_MEDICAL_EVIDENCE_INDEX + '.legacy'), 'utf8'), old);
    await assert.rejects(fs.access(path.join(root, LEGACY_MEDICAL_EVIDENCE_INDEX)));
    assert.equal(await fs.readFile(path.join(root, 'work/IMPAIRMENT_SUMMARY.md'), 'utf8'), '[all](MEDICAL_REFERENCES_BY_IMPAIRMENT.md#editorlm-a-001)');
    await fs.writeFile(path.join(root, 'work/later.md'), '[old](../.editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md#editorlm-a-001)');
    await fs.writeFile(path.join(root, 'work/defined.md'), '[first][index] [second][index]\n\n[index]: ../.editorlm/knowledge/medical/MEDICAL_REFERENCES_BY_IMPAIRMENT.md#editorlm-a-001');
    assert.equal(await migrateMedicalEvidence(root), 'current');
    assert.equal(await fs.readFile(path.join(root, 'work/defined.md'), 'utf8'), '[first][index] [second][index]\n\n[index]: MEDICAL_REFERENCES_BY_IMPAIRMENT.md#editorlm-a-001');
    assert.equal(await fs.readFile(path.join(root, 'work/later.md'), 'utf8'), '[old](MEDICAL_REFERENCES_BY_IMPAIRMENT.md#editorlm-a-001)');
  } finally { await fs.rm(root, {recursive:true, force:true}); }
});

test("divergent medical indexes are preserved for explicit reconciliation", async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), "medical-conflict-"));
  try {
    await fs.mkdir(path.dirname(path.join(root, LEGACY_MEDICAL_EVIDENCE_INDEX)), {recursive:true});
    await fs.mkdir(path.join(root, 'work'));
    await fs.writeFile(path.join(root, LEGACY_MEDICAL_EVIDENCE_INDEX), 'legacy evidence');
    await fs.writeFile(path.join(root, MEDICAL_EVIDENCE_INDEX), 'user changes');
    assert.equal(await migrateMedicalEvidence(root), 'conflict');
    assert.equal(await fs.readFile(path.join(root, MEDICAL_EVIDENCE_INDEX), 'utf8'), 'user changes');
    assert.equal(await fs.readFile(path.join(root, LEGACY_MEDICAL_EVIDENCE_INDEX), 'utf8'), 'legacy evidence');
  } finally { await fs.rm(root, {recursive:true, force:true}); }
});
