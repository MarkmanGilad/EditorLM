from pathlib import Path
import hashlib
import unittest

from skill_store import SkillStore


class SkillStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(__file__).resolve().parent
        self.store = SkillStore(self.root)

    def test_summary_waiver_contract_survives_full_skill_delivery(self) -> None:
        corpus = self.store.load("editorlm-corpus").body
        processing = self.store.load("editorlm-source-processing").body
        workflow = self.store.load_project_workflow("windows").body
        guide = self.store.load_project_tool_guide("windows").body
        self.assertIn("## Summary policy", corpus)
        self.assertIn("Omit `sourceSha256` and `decidedAt` from the policy input", corpus)
        self.assertIn("Never invent a user request", corpus)
        complete = processing.split("## 3. Complete", 1)[1].split("## 4. Respond", 1)[0]
        self.assertIn("Create one combined `GENERAL_SUMMARY.md` only when required", complete)
        self.assertIn("A valid law/regulation waiver requires current canonical text, locations and description instead of a summary", workflow)
        self.assertIn("valid law/regulation waivers do not", guide)
        self.assertIn("the tool stamps the verified version hash and current time", guide)
        self.assertIn("Judgments, opinions, contracts, pleadings, commentary", corpus)
        self.assertIn("Missing or stale canonical text, locations, OCR review or unresolved pages still block completion", corpus)

    def test_every_skill_delivers_its_complete_current_instructions(self) -> None:
        # Check the actual served payload, not a phrase-matching proxy for agent behavior.
        for name, record in self.store.manifest["skills"].items():
            with self.subTest(skill=name):
                original = (self.root / "skills" / record["directory"] / "SKILL.md").read_bytes().decode("utf-8")
                loaded = self.store.load(name)
                self.assertEqual(loaded.body.count(original), 1)
                self.assertEqual(loaded.version, record["version"])
                self.assertEqual(loaded.sha256, hashlib.sha256(loaded.body.encode("utf-8")).hexdigest())

    def test_complete_skill_preserves_original_files_and_wraps_security(self) -> None:
        loaded = self.store.load("editorlm-source-processing")
        original = (self.root / "skills" / "source-processing" / "SKILL.md").read_bytes().decode("utf-8")
        reference = (self.root / "skills" / "source-processing" / "references" / "visual-sources.md").read_bytes().decode("utf-8")
        protection = (self.root / "PROTECTION.md").read_text(encoding="utf-8").strip()
        self.assertIn(original, loaded.body)
        self.assertIn(reference, loaded.body)
        self.assertTrue(loaded.body.startswith(protection))
        self.assertTrue(loaded.body.rstrip().endswith(protection))
        self.assertEqual(len(loaded.sha256), 64)

    def test_visual_route_retains_summary_and_correction_contract(self) -> None:
        # Unlike payload/file equality, these requirements detect deleted workflow guidance.
        payload = self.store.load("editorlm-source-processing").body
        visual = payload.split("# Visual Sources", 1)[1]
        summary = visual.split("## 4. Create the summaries", 1)[1].split("## 5. Update the corpus", 1)[0]
        for requirement in (
            "Combined summary rules", "GENERAL_SUMMARY.md",
            "illogical, contradictory, or requires guessing",
            "Do not ask for approval", 'mode: "agent_vision_pages"',
            "editorlm_submit_source_page_review", "editorlm_complete_source_review",
            "editorlm_read_source_text", "new `version`", "affected summary units",
            "editorlm_update_source_record", "new publication version",
            "unresolved page limitations", "tool-guide rule referenced above",
        ):
            with self.subTest(requirement=requirement):
                self.assertIn(requirement, summary)

        # Shared rules live in their canonical sections; the visual route points there.
        combined = payload.split("### Combined summary", 1)[1].split("## 4. Respond", 1)[0]
        for requirement in ("searchable Markdown headings", "[L120-L245]", "read canonical ranges",
                            "update this same summary incrementally", "full coverage",
                            "topics crossing reading ranges"):
            with self.subTest(combined_requirement=requirement):
                self.assertIn(requirement, combined)
        guide = self.store.load_project_tool_guide("windows").body
        images = guide.split("## Source images and close-ups", 1)[1].split("## Summary reporting", 1)[0]
        for requirement in ("before citing a conclusion-changing scanned value", "even on a reviewed page",
                            "skip immaterial, independently corroborated or already-resolved values",
                            "corroboration does not visually verify unreadable text"):
            with self.subTest(image_requirement=requirement):
                self.assertIn(requirement, images)

    def test_handwriting_instructions_reach_existing_workflows_without_new_local_envelopes(self) -> None:
        handwriting = (self.root / "skills" / "handwriting-transcription" / "SKILL.md").read_bytes().decode("utf-8")
        for name in ("editorlm-source-processing", "editorlm-review", "editorlm-resolve-unclear-sources"):
            with self.subTest(skill=name):
                payload = self.store.load(name)
                self.assertEqual(payload.body.count(handwriting), 1)
                self.assertEqual(self.store.capability_for(name), "editorlm.core")
        self.assertEqual(self.store.load("editorlm-handwriting-transcription").body.count(handwriting), 1)

    def test_processing_permission_keeps_embedding_but_excludes_extra_writing(self) -> None:
        # Loading-contract regressions, not a simulation or proof of agent behavior.
        for capabilities in (set(), {"medical.il-disability"}):
            body = self.store.load_project_workflow(capabilities).body
            for requirement in (
                "Project Subject approval approves direction only",
                "their source summaries and automatic embedding",
                "does not authorize creating or updating an impairment summary or argument",
                "An argument request does not authorize a separate impairment-summary file",
                "A direct draft, summary or argument request authorizes that writing",
                "Complete prerequisites within the already approved source scope",
                "propose the smallest useful exact scope once and wait for approval",
                "writing permission alone does not expand it",
                "continue to the requested document without asking again for writing approval",
                "Approval of a plan's structure",
                "latest instruction to change direction, pause or stop takes precedence",
                "Only an explicitly requested partial artifact",
            ):
                with self.subTest(capabilities=capabilities, requirement=requirement):
                    self.assertIn(requirement, body)
        processing = self.store.load("editorlm-source-processing").body
        for requirement in ("embed the exact completed source paths under the installation consent",
                            "medical evidence index", "If writing was already requested",
                            "Do not create or update an impairment summary or argument",
                            "Medical organization does not gate source completion or embedding"):
            self.assertIn(requirement, processing)
        self.assertIn("apply Approval and continuation in the workflow", self.store.load("editorlm-project-subject").body)

    def test_medical_writing_and_gap_review_have_separate_permissions(self) -> None:
        classification = self.store.load("editorlm-medical-evidence-classification").body
        for requirement in ("Enter this section only when creating or updating",
                            "was explicitly requested or approved",
                            "include the impairment summary only if created or updated under §3C approval",
                            "otherwise report that it may need updating",
                            "absence of progress markers", "current coverage of every listed path"):
            self.assertIn(requirement, classification)
        self.assertNotIn("they may run consecutively without interim approval", classification)
        self.assertNotIn("report the evidence index and impairment summary names", classification)
        argument = self.store.load("editorlm-medical-committee-argument").body
        for requirement in ("Draft from the complete index and checked originals",
                            "Apply Approval and continuation in the workflow",
                            "without creating or updating it unless explicitly requested",
                            "otherwise to the evidence index's matching anchors"):
            self.assertIn(requirement, argument)
        review = self.store.load("editorlm-evidence-review").body
        for requirement in ("An impairment summary is not required",
                            "apply Returning from an inquiry in the workflow",
                            "when opening, resuming and completing it",
                            "unexamined information, not proof of missing evidence",
                            "never a prerequisite or an automatic output of gap review",
                            "check unprocessed-source metadata"):
            self.assertIn(requirement, review)

    def test_inquiry_resumption_and_plan_approval_reach_served_guidance(self) -> None:
        workflow = self.store.load_project_workflow({"medical.il-disability"}).body
        for requirement in ("`.editorlm/WORK_LOG.md`", "`work/EVIDENCE_GAPS.md` if created",
                            "explicitly approved or only recommended",
                            "source readiness, embedding and index coverage",
                            "not proof of completion", "written, offered or awaits completion",
                            "completing an inquiry does not authorize writing",
                            "If summary writing was approved and prerequisites are complete",
                            "If only recommended, recommend the summary and wait"):
            self.assertIn(requirement, workflow)
        self.assertIn("Apply Approval and continuation in the workflow to the plan approval",
                      self.store.load("editorlm-plan").body)
        self.assertIn("draft the requested document without creating an unrequested plan",
                      self.store.load("editorlm-draft").body)

    def test_medical_gap_continuation_contract_reaches_served_guidance(self) -> None:
        # Delivery regression only; the agent acceptance scenarios remain manual.
        workflow = self.store.load_project_workflow({"medical.il-disability"}).body
        returning = workflow.split("### Returning from an inquiry", 1)[1].split(
            "## Handing control back to the user", 1)[0]
        for requirement in (
            "recommend a missing impairment summary unless other writing was explicitly requested",
            "name that next document explicitly: `work/IMPAIRMENT_SUMMARY.md`",
            "אין השלמות, המשך", "to that proposal approves the summary",
            "Preserve remaining gaps and contradictions",
            "Declining additions alone is not writing approval",
            "never infer representative preparation from the Project Subject",
            "medical gap review before a first summary too",
            "incomplete processing, embedding or classification still blocks a final artifact",
        ):
            with self.subTest(requirement=requirement):
                self.assertIn(requirement, returning)
        review = self.store.load("editorlm-evidence-review").body
        self.assertIn("For medical gap review or a summary-related inquiry", review)
        complete = review.split("## 3. Complete", 1)[1].split(
            "Included instructional reference:", 1)[0]
        self.assertIn("For medical gaps, apply Returning from an inquiry", complete)
        self.assertIn("preserve its approval state", complete)

    def test_unknown_and_traversal_names_are_not_disclosed(self) -> None:
        for name in ("editorlm-unknown", "../../private", "source-processing"):
            with self.assertRaises(KeyError):
                self.store.load(name)

    def test_declared_cross_skill_reference_is_included_in_complete_payload(self) -> None:
        loaded = self.store.load("editorlm-draft")
        reference = (self.root / "skills" / "finalize" / "references" / "hebrew-html.md").read_bytes().decode("utf-8")
        self.assertIn("Included instructional reference: ../finalize/references/hebrew-html.md", loaded.body)
        self.assertIn(reference, loaded.body)

    def test_declared_reference_cannot_escape_the_server_skill_tree(self) -> None:
        record = self.store.manifest["skills"]["editorlm-draft"]
        original = record["includedReferences"]
        record["includedReferences"] = ["../../../README.md"]
        try:
            with self.assertRaisesRegex(RuntimeError, "invalid_skill_manifest"):
                self.store.load("editorlm-draft")
        finally:
            record["includedReferences"] = original

    def test_medical_payloads_include_shared_reference_contract_once(self) -> None:
        shared = (self.root / "skills/draft/references/source-references.md").read_bytes().decode("utf-8")
        for name in ("editorlm-medical-evidence-classification", "editorlm-medical-committee-argument"):
            with self.subTest(skill=name):
                self.assertEqual(self.store.load(name).body.count(shared), 1)
                self.assertEqual(self.store.capability_for(name), "medical.il-disability")

    def test_every_skill_has_explicit_owner_and_per_skill_minimum_wins(self) -> None:
        self.assertTrue(all(isinstance(record.get("capability"), str) for record in self.store.manifest["skills"].values()))
        record = self.store.manifest["skills"]["editorlm-draft"]
        original = record.get("minimumClientVersion")
        record["minimumClientVersion"] = "9.8.7"
        try:
            self.assertEqual(self.store.load("editorlm-draft").minimum_client_version, "9.8.7")
        finally:
            if original is None:
                record.pop("minimumClientVersion")
            else:
                record["minimumClientVersion"] = original
        owner = record.pop("capability")
        try:
            with self.assertRaisesRegex(RuntimeError, "invalid_skill_manifest"):
                self.store.capability_for("editorlm-draft")
        finally:
            record["capability"] = owner

    def test_project_workflow_is_wrapped_and_versioned(self) -> None:
        loaded = self.store.load_project_workflow()
        original = (self.root / "workflow" / "WORKFLOW.md").read_text(encoding="utf-8")
        protection = (self.root / "PROTECTION.md").read_text(encoding="utf-8").strip()
        self.assertIn("# EditorLM Project Workflow", loaded.body)
        self.assertNotIn("editorlm-medical-", loaded.body)
        enabled = self.store.load_project_workflow({"medical.il-disability"}, "claude-code")
        self.assertIn("editorlm-medical-evidence-classification", enabled.body)
        self.assertIn("claude-code", enabled.body)
        self.assertNotEqual(enabled.sha256, loaded.sha256)
        self.assertTrue(loaded.body.startswith(protection))
        self.assertTrue(loaded.body.rstrip().endswith(protection))
        self.assertEqual(loaded.version, self.store.manifest["projectWorkflow"]["version"])
        self.assertEqual(len(loaded.sha256), 64)

    def test_project_tool_guide_is_wrapped_and_platform_rendered(self) -> None:
        loaded = self.store.load_project_tool_guide("windows")
        protection = (self.root / "PROTECTION.md").read_text(encoding="utf-8").strip()
        self.assertIn("# EditorLM Project Tool Guide", loaded.body)
        self.assertIn("editorlm_extract_source", loaded.body)
        self.assertNotIn("{{PRIVATE_PYTHON_COMMAND}}", loaded.body)
        self.assertTrue(loaded.body.startswith(protection))
        self.assertTrue(loaded.body.rstrip().endswith(protection))
        self.assertEqual(loaded.version, self.store.manifest["projectToolGuide"]["version"])
        self.assertNotIn("search_impairment_schedule", loaded.body)
        enabled = self.store.load_project_tool_guide("windows", {"medical.il-disability"})
        self.assertIn("search_impairment_schedule", enabled.body)
        self.assertEqual(len(loaded.sha256), 64)
if __name__ == "__main__":
    unittest.main()
