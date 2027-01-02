from pathlib import Path
import hashlib
import json
import re
import unittest

import tiktoken

from skill_store import SkillStore, ROOT, capability_sections, utf16_length, validate_guidance_lines


class SkillStoreTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.store = SkillStore()
        cls.proposal = ROOT.parents[1] / "Docs/Archive/Corrections/06_Skill_Delivery"

    def test_every_production_body_matches_the_approved_replacement_file(self):
        specification = (ROOT.parents[1] / "Docs/Archive/Corrections/10A_Exact_Managed_Skill_Changes.md").read_text(encoding="utf-8")
        edits = re.findall(r"### 2\.\d+ [^\n]+\n\nTarget: `([^`]+)`\n\nBefore:\n```markdown\n(.*?)\n```\n\nAfter:\n```markdown\n(.*?)\n```", specification, re.S)
        self.assertEqual(len(edits), 36)
        pdf_layout = json.loads((ROOT.parents[1] / "test/fixtures/pdfLayoutGuidance.json").read_text(encoding="utf-8"))
        def expected(relative):
            for change in pdf_layout:
                if change["file"] == relative and change["before"] is None:
                    return change["after"]
            if relative == "shared-references/medical-regulation-matching.md":
                body = re.search(r"## 3\. New shared regulation reference.*?```markdown\n(.*?)\n```", specification, re.S)[1] + "\n"
            else:
                body = (self.proposal / relative).read_text(encoding="utf-8")
            for target, before, after in edits:
                if target == "gateway/skill-service/" + relative:
                    self.assertEqual(body.count(before), 1, target)
                    body = body.replace(before, after)
            # Owner-approved OCR waiting amendment after catalog 164.
            rule = 'For every source format, read the available canonical text before opening or rendering the original. If conversion or OCR is queued or running, wait for that source and continue other ready sources in parallel. Use originals only for required verification or information absent or unclear in the canonical text; if conversion fails or produces no usable text, follow its recovery action. Do not repeat a completed review of unchanged content unless the user asks.'
            if relative == "workflow/WORKFLOW.md":
                anchor = "- Within an approved scope, how work is organized is the agent's decision, including parallel steps and sub-agents."
                body = body.replace(anchor, anchor + "\n- " + rule)
            if relative == "skills/source-processing/SKILL.md":
                anchor = "Do not resubmit a source that is queued or processing."
                body = body.replace(anchor, anchor + " " + rule)
            # Owner-approved optional planning amendment shared with the client asset test.
            amendments = json.loads((ROOT.parents[1] / "test/fixtures/optionalPlanningGuidance.json").read_text(encoding="utf-8"))
            for change in amendments.get(relative, []):
                self.assertTrue(change["before"])
                self.assertEqual(body.count(change["before"]), 1, relative)
                body = body.replace(change["before"], change["after"])
            filenames = json.loads((ROOT.parents[1] / "test/fixtures/hebrewWorkFilenamesGuidance.json").read_text(encoding="utf-8"))
            for change in filenames.get(relative, []):
                self.assertEqual(body.count(change["before"]), 1, relative)
                body = body.replace(change["before"], change["after"])
            # Owner-approved bounded reading and medical coverage amendment.
            reading = json.loads((ROOT.parents[1] / "test/fixtures/readingCoverageGuidance.json").read_text(encoding="utf-8"))
            for change in reading.get(relative, []):
                self.assertEqual(body.count(change["before"]), 1, relative)
                body = body.replace(change["before"], change["after"])
            if relative == "skills/embedding/SKILL.md":
                body = body.replace("\n## 4. Hand off", "\n3. If the results are insufficient, you may also use your host's own workspace search. Treat anything found that way as navigation only: map it to its registered source and location, re-read it with `editorlm_read_source_text`, and cite the original. Do not use a passage you cannot map.\n\n## 4. Hand off")
            if relative == "workflow/WORKFLOW.md":
                changes = json.loads((ROOT.parents[1] / "test/fixtures/workflowShorteningGuidance.json").read_text(encoding="utf-8"))
                for change in changes:
                    self.assertEqual(body.count(change["before"]), 1)
                    body = body.replace(change["before"], change["after"])
            if re.fullmatch(r"skills/[^/]+/SKILL.md", relative):
                directory = relative.split("/")[1]
                public = next(name for name, record in self.store.manifest["skills"].items() if record["directory"] == directory)
                body = re.sub(r"^name: .+$", "name: " + public, body, count=1, flags=re.M)
            removal = json.loads((ROOT.parents[1] / "test/fixtures/internalSourceRemovalGuidance.json").read_text(encoding="utf-8"))
            for change in removal:
                if change["file"] == relative:
                    self.assertEqual(body.count(change["before"]), 1, relative)
                    before_words = len(body.split())
                    body = body.replace(change["before"], change["after"])
                    self.assertLessEqual(len(body.split()), before_words, relative)
            readiness = json.loads((ROOT.parents[1] / "test/fixtures/writingReadinessGuidance.json").read_text(encoding="utf-8"))
            for change in readiness:
                if change["file"] == relative:
                    self.assertEqual(body.count(change["before"]), 1, relative)
                    body = body.replace(change["before"], change["after"])
            subject_changes = json.loads((ROOT.parents[1] / "test/fixtures/projectSubjectRemovalGuidance.json").read_text(encoding="utf-8"))
            applicable_subject_changes = [change for change in subject_changes if change["file"] == relative]
            before_subject_words = len(body.split())
            for change in applicable_subject_changes:
                occurrences = change.get("occurrences", 1)
                self.assertEqual(body.count(change["before"]), occurrences, relative)
                body = body.replace(change["before"], change["after"])
            if applicable_subject_changes:
                self.assertLess(len(body.split()), before_subject_words, relative)
            completeness = json.loads((ROOT.parents[1] / "test/fixtures/medicalClassificationCompletenessGuidance.json").read_text(encoding="utf-8"))
            for change in completeness:
                if change["file"] == relative:
                    self.assertEqual(body.count(change["before"]), 1, relative)
                    body = body.replace(change["before"], change["after"])
            # Owner-approved presentation of finalization formats and other requested outputs.
            if relative == "skills/finalize/SKILL.md":
                before = "If unspecified, ask for DOCX, PPTX, PDF or HTML."
                self.assertEqual(body.count(before), 1, relative)
                body = body.replace(before, "Offer Word (DOCX), PDF, PowerPoint (PPTX) or HTML and ask which format the user wants, unless already specified. For another requested format, check how it can be produced.")
            workflow15 = json.loads((ROOT.parents[1] / "test/fixtures/workflow15Guidance.json").read_text(encoding="utf-8"))
            for change in workflow15:
                if change["file"] == relative:
                    self.assertEqual(body, change["before"], relative)
                    body = change["after"]
                    if relative.startswith("skills/"):
                        self.assertLessEqual(len(body.split()), change["baselineWords"] + 25, relative)
            processing_changes = json.loads((ROOT.parents[1] / "test/fixtures/approvedSourceProcessingGuidance.json").read_text(encoding="utf-8"))
            for change in processing_changes:
                if change["file"] == relative:
                    self.assertEqual(body.count(change["before"]), 1, relative)
                    body = body.replace(change["before"], change["after"])
            word_changes = json.loads((ROOT.parents[1] / "test/fixtures/wordViewingGuidance.json").read_text(encoding="utf-8"))
            for change in word_changes:
                if change["file"] == relative:
                    self.assertEqual(body.count(change["before"]), 1, relative)
                    body = body.replace(change["before"], change["after"])
            template_changes = json.loads((ROOT.parents[1] / "test/fixtures/disabilityTemplatesGuidance.json").read_text(encoding="utf-8"))
            for change in template_changes:
                if change["file"] == relative:
                    self.assertEqual(body.count(change["before"]), 1, relative)
                    body = body.replace(change["before"], change["after"])
            # Owner-approved Word correction plan 19: resolve and report instead of failing.
            resolution_changes = json.loads((ROOT.parents[1] / "test/fixtures/wordResolutionGuidance.json").read_text(encoding="utf-8"))
            for change in resolution_changes:
                if change["file"] == relative:
                    self.assertEqual(body.count(change["before"]), 1, relative)
                    body = body.replace(change["before"], change["after"])
            # Owner-approved Azure OCR replacement and managed-skill wording.
            azure_changes = json.loads((ROOT.parents[1] / "test/fixtures/azureOcrGuidance.json").read_text(encoding="utf-8"))
            for change in azure_changes:
                if change["file"] == relative:
                    self.assertEqual(body.count(change["before"]), 1, relative)
                    body = body.replace(change["before"], change["after"])
            # Owner-approved server-delivered HTML/browser PDF layout guidance.
            for change in pdf_layout:
                if change["file"] == relative:
                    self.assertEqual(body.count(change["before"]), 1, relative)
                    body = body.replace(change["before"], change["after"])
            if relative == "workflow/WORKFLOW.md":
                before = "- **Evidence.** Base factual claims on the sources. Do not invent facts or evidence."
                self.assertEqual(body.count(before), 1, relative)
                body = body.replace(before,
                    "- **User skills and project routers.** Create or change reusable user procedures only in `user Skills/<name>/SKILL.md`, with matching `name` front matter and a description of when to use the skill. EditorLM manages the root `AGENTS.md`/`CLAUDE.md` routers and native skill stubs. Never edit or append to those managed files, including to add a pointer to a user skill; EditorLM discovers valid user skills automatically.\n"
                    + before)
            return body
        desktop = json.loads((ROOT.parents[1] / "test/fixtures/desktopGuidance.json").read_text(encoding="utf-8"))

        def check(relative):
            historical = expected(relative)
            current = (ROOT / relative).read_text(encoding="utf-8")
            change = desktop.pop(relative, None)
            if change:
                self.assertEqual(hashlib.sha256(historical.encode()).hexdigest(), change["before"], relative)
                self.assertEqual(hashlib.sha256(current.encode()).hexdigest(), change["after"], relative)
            else:
                self.assertEqual(current, historical, relative)
            return current

        for name, record in self.store.manifest["skills"].items():
            relative = f"skills/{record['directory']}/SKILL.md"
            self.assertEqual(self.store.load(name).body.replace("\r\n", "\n"), check(relative))
        for reference in self.store.manifest["references"].values():
            check(reference["file"])
        check("workflow/WORKFLOW.md")
        self.assertEqual(desktop, {})

    def test_catalog_exactly_covers_production_cores_and_references(self):
        cores = {path.parent.name for path in (ROOT / "skills").glob("*/SKILL.md")}
        self.assertEqual(cores, {record["directory"] for record in self.store.manifest["skills"].values()})
        self.assertEqual(len(cores), 12)
        self.assertEqual(len(self.store.manifest["references"]), 9)
        self.store.validate_catalog()
        self.assertNotIn("projectToolGuide", self.store.manifest)
        self.assertFalse((ROOT / "tool-guide").exists())
        self.assertFalse(list((ROOT / "skills/source-processing/references").glob("*.md")))

    def test_retired_names_and_traversal_do_not_resolve(self):
        for name in ["editorlm-research", "editorlm-review", "editorlm-evidence-review", "editorlm-github-projects", "editorlm-project-subject",
                     "editorlm-resolve-unclear-sources", "editorlm-handwriting-transcription", "../../manifest.json"]:
            with self.assertRaises(KeyError):
                self.store.load(name)

    def test_each_unit_has_a_large_measured_budget_margin(self):
        encoding = tiktoken.get_encoding("o200k_base")
        paths = list((ROOT / "skills").glob("*/SKILL.md")) + [ROOT / record["file"] for record in self.store.manifest["references"].values()]
        for path in paths:
            self.assertLess(len(encoding.encode_ordinary(path.read_bytes().decode())), 2000, str(path))

    def test_versions_and_digests_are_manifest_bound_without_instruction_wrappers(self):
        for name, record in self.store.manifest["skills"].items():
            skill = self.store.load(name)
            self.assertEqual(skill.name, name)
            self.assertEqual(skill.version, record["version"])
            self.assertEqual(skill.minimum_client_version, record.get("minimumClientVersion", self.store.manifest["minimumClientVersion"]))
            self.assertEqual(skill.sha256, hashlib.sha256(skill.body.encode()).hexdigest())
            self.assertNotIn("Included instructional reference:", skill.body)
            self.assertIn("references", record)
            self.assertNotIn("includedReferences", record)

    def test_transitive_shared_reference_is_declared_by_the_same_core(self):
        core = self.store.manifest["skills"]["editorlm-medical-evidence-classification"]
        self.assertIn("medical.topic-summary", core["references"])
        self.assertIn("shared.source-references", core["references"])
        refs, remaining = self.store.load_references("editorlm-medical-evidence-classification", core["version"], ["medical.topic-summary", "shared.source-references"])
        self.assertEqual(remaining, [])
        self.assertIn("shared.source-references", refs[0]["body"])

    def test_workflow_is_host_contextual_and_optional_medical_sections_are_filtered(self):
        raw = (ROOT / "workflow/WORKFLOW.md").read_bytes().decode()
        for host in ["codex", "claude-code", "github-copilot"]:
            for capabilities in [set(), {"medical.il-disability"}]:
                workflow = self.store.load_project_workflow(capabilities, host)
                self.assertIn(capability_sections(raw, capabilities), workflow.body)
                self.assertEqual(workflow.version, self.store.manifest["projectWorkflow"]["version"])
                self.assertEqual(workflow.sha256, hashlib.sha256(workflow.body.encode()).hexdigest())
                self.assertIn(host, workflow.body)
                self.assertEqual(workflow.body.count("**EditorLM failures.**"), 1)
                self.assertEqual(workflow.body.count("**Recordings.**"), 1)
                for phrase in ("editorlm-source-processing", "provider_required", "older tool", "update EditorLM"):
                    self.assertIn(phrase, workflow.body)
                for phrase in ("even without a user request", "after silence or refusal",
                               "closed `category` enum", "separate explicit native approval",
                               "show_details=true", "suggest updating EditorLM", "מידע טכני בלבד"):
                    self.assertIn(phrase, workflow.body)
                self.assertNotIn("editorlm-medical-", workflow.body)
        sample = "<!-- capability:medical.il-disability:start -->\nmedical body\n<!-- capability:medical.il-disability:end -->\n"
        self.assertEqual(capability_sections(sample, set()), "")
        self.assertEqual(capability_sections(sample, {"medical.il-disability"}), "medical body\n")

    def test_bootstrap_and_discovery_descriptions_match_approved_scope(self):
        shell = ROOT.parents[1] / "resources/project-shell"
        router = (shell / "AGENTS.md").read_text(encoding="utf-8")
        self.assertTrue(router.startswith("<!-- editorlm-agent-connection: v1 -->"))
        self.assertIn("once at the start of the first reply", router)
        self.assertIn("Whenever an EditorLM request returns a connection rejection", router)
        body = router.split("<!-- /editorlm-agent-connection -->\n\n", 1)[1]
        expected_router = (self.proposal / "bootstrap/AGENTS.md").read_text(encoding="utf-8").replace("in Claude Code, use the available names and tool search when definitions are deferred.", "in Claude Code and other hosts, use the available names and native tool search when definitions are deferred.")
        advice, separator, office = body.partition("\n## Office documents\n")
        self.assertEqual(advice, expected_router)
        self.assertTrue(separator)
        for text in ("under `work/`", "editorlm_word_edit", "editorlm_excel_edit", "editorlm_pptx_edit",
                     "repeat `expected_text` exactly", "tracked changes by default", "only on request"):
            self.assertIn(text, office)
        for name, record in self.store.manifest["skills"].items():
            relative = f"{record['directory']}/SKILL.md"
            expected = (self.proposal / "bootstrap/skills" / relative).read_text(encoding="utf-8")
            if record['directory'] in ('embedding', 'evidence-assessment', 'source-processing', 'medical-evidence-classification', 'medical-committee-argument'):
                description = re.search(r'^description: .+$', self.store.load(name).body, re.M)[0].rstrip('\r')
                expected = re.sub(r'^description: .+$', lambda match: description, expected, flags=re.M)
            self.assertEqual((shell / "skills/stubs" / relative).read_text(encoding="utf-8"), expected)
            self.assertIn(name, (shell / "skills/stubs" / relative).read_text(encoding="utf-8"))


if __name__ == "__main__":
    unittest.main()


class GuidanceDeliveryLimitTests(unittest.TestCase):
    def test_all_host_and_capability_combinations_keep_complete_workflow_under_budget(self):
        import itertools
        store = SkillStore()
        owners = sorted({record["capability"] for record in store.manifest["skills"].values()})
        for mask in itertools.product((False, True), repeat=len(owners)):
            selected = {name for name, enabled in zip(owners, mask) if enabled}
            for host in ("codex", "claude-code", "github-copilot"):
                result = store.load_project_workflow(selected, host)
                self.assertLessEqual(utf16_length(result.body), 9300)
                self.assertEqual(result.body.count(store.protection), 1)
                self.assertEqual(result.sha256, hashlib.sha256(result.body.encode()).hexdigest())
                validate_guidance_lines(result.body)

    def test_utf16_boundary_and_unicode_lines(self):
        self.assertEqual(utf16_length("😀"), 2)
        validate_guidance_lines("😀" * 1000)
        with self.assertRaisesRegex(RuntimeError, "guidance_line_too_long"):
            validate_guidance_lines("😀" * 1000 + "x")
