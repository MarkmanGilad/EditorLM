from pathlib import Path
import hashlib
import re
import unittest

from skill_store import SkillStore


class SkillStoreTests(unittest.TestCase):
    def setUp(self) -> None:
        self.root = Path(__file__).resolve().parent
        self.store = SkillStore(self.root)

    def test_local_extraction_does_not_inherit_agent_review_approval(self) -> None:
        processing = self.store.load("editorlm-source-processing").body
        self.assertIn("These approval rules apply to agent completions and summaries", processing)
        self.assertIn("do not require separate processing approval", processing)
        self.assertIn("This does not authorize agent vision/review, installing language data", processing)
        for host in ("codex", "claude-code"):
            guide = self.store.load_project_tool_guide("windows", set(), host).body
            self.assertIn("**No new approval:**", guide)
            self.assertIn("Agent vision and review still need approved source scope", guide)
            self.assertIn("**Approved source scope:**", guide)
            self.assertIn("does not waive mandatory review", self.store.load_project_tool_guide("windows", set(), host, "pdf-review").body)

    def test_xlsx_instructions_are_composed_once_with_navigation_references(self) -> None:
        body = self.store.load("editorlm-source-processing").body
        for clause in ("XLSX extraction records sheet/drawing occurrences", "A cell anchor is not a verified full object extent",
                       "Missing or ambiguous fallback blocks rendering", "A simple table needs no render"):
            self.assertEqual(body.count(clause), 1, clause)
        self.assertIn("[XLSX sources](xlsx-sources.md)", body)
        for host in ("codex", "claude-code"):
            guide = self.store.load_project_tool_guide("windows", set(), host).body
            office = self.store.load_project_tool_guide("windows", set(), host, "office-review").body
            self.assertIn("`office-review`", guide)
            self.assertIn("DOCX and XLSX occurrence review", office)
            self.assertNotIn("Calc views frozen stored results", office)

    def test_valid_portions_policy_is_coherent_across_hosts_and_composed_skills(self) -> None:
        for host in ("codex", "claude-code"):
            for capabilities in (set(), {"medical.il-disability"}):
                workflow = self.store.load_project_workflow(capabilities, host).body
                for clause in (
                    "Source completion, usability of a passage, and embedding eligibility are separate facts",
                    "documented basis that it does not affect the request",
                    "Qualify only affected claims", "Unknown content is not irrelevant by default",
                    "Do not require a separate request for a partial artifact",
                    "including partial summaries", "ordinary local search of registered processed text",
                    "Before relying on a match, read it through the managed tools",
                    "eligible for explicitly scoped embedding before review or summary completion",
                    "Separate permission to create an impairment summary",
                ):
                    self.assertIn(clause, workflow)
                self.assertNotIn("Only an explicitly requested partial artifact", workflow)
                self.assertNotIn("embedding gates remain unchanged", workflow)
        for name in ("draft", "review", "evidence-review", "medical-evidence-classification",
                     "medical-committee-argument", "resolve-unclear-sources", "source-processing", "corpus"):
            body = self.store.load(f"editorlm-{name}").body
            self.assertIn("Valid portions of sources", body, name)
            for obsolete in ("complete sources only", "Only an explicitly requested partial artifact",
                             "create a partial argument only on explicit request", "label later work partial"):
                self.assertNotIn(obsolete, body, name)
        evidence_review = self.store.load("editorlm-evidence-review").body
        self.assertIn("do not infer medical coverage from the technical reference check", evidence_review)
        self.assertIn("Mere presence of medical sources does not start classification", evidence_review)

    def test_request_readiness_and_deferred_actions_survive_host_filtering(self) -> None:
        # Served instruction contracts only; real host behavior needs separate acceptance.
        for host in ("codex", "claude-code"):
            for capabilities in (set(), {"medical.il-disability"}):
                with self.subTest(host=host, capabilities=capabilities):
                    workflow = self.store.load_project_workflow(capabilities, host).body
                    for clause in (
                        "At each such request, check the processing status",
                        "Complete necessary processing within the already approved source scope",
                        "without asking again for approval of that scope",
                        "sources outside the approved scope, or a requested review point",
                        "does not waive the check at the next request",
                        "do not repeat the notice for an agreed outline-led workflow",
                        "record it in WORK_LOG with its agreed return point and approval status",
                        "only once the agreed return point is reached",
                        "resume the deferred action if authorized, otherwise propose it",
                        "Update the entry after the action is done or cancelled",
                        "latest instruction to change direction, pause or stop takes precedence",
                    ):
                        self.assertIn(clause, workflow)
                    guide = self.store.load_project_tool_guide("windows", capabilities, host).body
                    self.assertIn("For writing, review and research", guide)
                    self.assertIn("For writing, review and research", guide)
                    self.assertNotIn("| Complete sources only |", guide)

    def test_pending_mandatory_review_notice_and_early_text_eligibility_across_hosts(self) -> None:
        for host in ("codex", "claude-code"):
            workflow = self.store.load_project_workflow(set(), host).body
            for clause in ("At each new writing or revision request", "one concise notice of pending mandatory reviews",
                           "does not block writing or require extra approval", "Do not repeat it per section",
                           "a new request requires a fresh status check and notice", "remain pending until actually resolved"):
                self.assertIn(clause, workflow)
            guide = self.store.load_project_tool_guide("windows", set(), host, "search-and-embedding").body
            for clause in ("without completed summaries or visual reviews", "identical provider text and model",
                           "including overlaps", "it never expands scope, saves readiness or deletes vectors"):
                self.assertIn(clause, guide)
        embedding = self.store.load("editorlm-embedding").body
        self.assertIn("pending summary, mandatory visual review or other coverage gap does not block", embedding)
        self.assertIn("never omit the scope or add other sources", embedding)
        self.assertIn("`partialSources`", embedding)
        self.assertIn("approved_locations_only", embedding)
        self.assertIn("bounded approval requires precise scope mapping and approval", embedding)
        self.assertIn("do not create a competing request", embedding)
        self.assertIn("Before first execution, record the selected embedding scope as a continuing approval", embedding)
        self.assertIn("explicitly limits the request to one execution", embedding)
        self.assertIn("never broaden a location-limited request", embedding)
        self.assertIn("pass `source_scopes`", embedding)
        processing = self.store.load("editorlm-source-processing").body
        self.assertIn("Record the approved domains, scope and continuing maintenance before beginning agent work", processing)
        self.assertIn("do not postpone recording until processing finishes", processing)
        self.assertNotIn("Embed only sources ready under Corpus Map", embedding)
        resolve = self.store.load("editorlm-resolve-unclear-sources").body
        self.assertNotIn("incomplete and unembedded", resolve)
        self.assertIn("Deferral is not a completed review", resolve)

    def test_writing_and_review_readiness_remain_distinct_from_technical_checks(self) -> None:
        draft = self.store.load("editorlm-draft").body
        prepare = draft.split("## 1. Prepare", 1)[1].split("## 2. Draft", 1)[0]
        for clause in ("At each new writing or revision request", "editorlm_project_status",
                       "editorlm_get_source_processing_status", "Valid portions of sources",
                       "An outline is sufficient", "do not require a separate section plan",
                       "ask one focused question"):
            self.assertIn(clause, prepare)
        self.assertNotIn("Read relevant originals", draft)
        plan = self.store.load("editorlm-plan").body
        self.assertIn("an outline-only request does not require a detailed plan", plan)
        self.assertIn("per-section source scope and its current processing status", plan)
        review = self.store.load("editorlm-review").body
        self.assertIn("Check the current processing status of every cited source", review)
        self.assertIn("verify each claim from current valid passages", review)
        self.assertIn("qualify or leave unverified only claims affected by material gaps", review)
        self.assertIn("A successful `editorlm_check_references` result does not establish source-processing completion", review)
        self.assertNotIn("source_not_complete", review)

    def test_visual_format_guidance_is_short_and_in_full_payload_with_matching_client(self) -> None:
        loaded = self.store.load("editorlm-source-processing")
        reference = (self.root / "skills/source-processing/references/pptx-sources.md").read_bytes().decode("utf-8")
        self.assertEqual(loaded.body.count(reference), 1)
        self.assertLessEqual(len(reference.split()), 250)
        notebook = (self.root / "skills/source-processing/references/notebook-sources.md").read_bytes().decode("utf-8")
        self.assertEqual(loaded.body.count(notebook), 1)
        self.assertLessEqual(len(notebook.split()), 250)
        self.assertIn("Legacy completion reports without coverage are insufficient", loaded.body)
        self.assertIn("Truncation remains a coverage gap", loaded.body)
        self.assertIn("omitted text has no canonical evidence lines", loaded.body)
        common = (self.root / "skills/source-processing/references/visual-sources.md").read_text(encoding="utf-8").split("## Slide and cell assets", 1)[1]
        self.assertLessEqual(len(common.split()) + 20, 200)
        self.assertIn("editorlm_submit_source_page_review", common)
        self.assertNotIn("outputOmissions", loaded.body)
        self.assertNotIn("omitted_by_user", loaded.body)
        self.assertNotIn("Inspect selected content through the tool guide's viewing route", reference)
        self.assertNotIn("OCR-queued", reference)
        self.assertEqual(loaded.minimum_client_version, "2.3.1")
        self.assertIn('classified page scans have no separate appearance obligation', loaded.body)
        self.assertIn('mandatory OCR reasons and exact threshold defined in the tool guide', loaded.body)
        guide = self.store.load_project_tool_guide('windows', topic="pdf-review").body
        for reason in ('empty-output', 'character-noise', 'low-confidence-rate'):
            self.assertIn(reason, guide)
        self.assertIn('optionalSuggestions.offeredPageCount', loaded.body)
        self.assertIn('one user decision covers its source and version scope', guide)
        self.assertIn('Vector drawing alone creates a visible proposal', loaded.body)
        self.assertIn('decline remains in history', guide)
        self.assertIn('empty extraction on a page does not prove that page is blank', loaded.body)
        self.assertIn('whole_physical_page', loaded.body)
        self.assertIn('Same-source decisions survive OCR publication', guide)
        self.assertIn('Extraction already publishes current OCR text and locations', loaded.body)
        self.assertIn('node/depth limits and cycle handling', loaded.body)
        self.assertIn('before review, retaining review reasons and pending counts', guide)
        self.assertIn('do not by themselves block explicitly scoped embedding', self.store.load('editorlm-resolve-unclear-sources').body)
        self.assertIn('not the current Writer or fonts', loaded.body)
        self.assertIn('review_element_id', loaded.body)
        self.assertIn('Viewing it needs no Office installation', self.store.load_project_tool_guide('windows', topic="office-review").body)

    def test_summary_waiver_contract_survives_full_skill_delivery(self) -> None:
        corpus = self.store.load("editorlm-corpus").body
        processing = self.store.load("editorlm-source-processing").body
        workflow = self.store.load_project_workflow("windows").body
        guide = self.store.load_project_tool_guide("windows", topic="source-records").body
        self.assertIn("## Summary policy", corpus)
        self.assertIn("Omit `sourceSha256` and `decidedAt` from the policy input", corpus)
        self.assertIn("Never invent a user request", corpus)
        self.assertIn("An explicit user decision follows the registered source identity", corpus)
        self.assertIn("Content-based agent and managed defaults remain bound", corpus)
        self.assertNotIn("All decisions are bound to `sourceSha256`", corpus)
        complete = processing.split("## 3. Complete", 1)[1].split("## 4. Respond", 1)[0]
        self.assertIn("Create one combined `GENERAL_SUMMARY.md` only when required", complete)
        self.assertIn("A valid law/regulation waiver requires current canonical text, locations and description instead of a summary", workflow)
        self.assertIn("valid law/regulation waivers do not", guide)
        self.assertIn("The tool stamps the verified version hash and current time", guide)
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
            "offer a focused visual check", "Perform already approved review without asking again", 'Use `agent_vision_pages` only',
            "check the current status and review queue first", "do not prepare existing OCR again",
            "preserve the text and its uncertainty",
            "editorlm_submit_source_page_review", "editorlm_complete_source_review",
            "editorlm_read_source_text", "editorlm_get_source_line_metadata", "new `version`", "affected summary units",
            "editorlm_update_source_record", "new publication version",
            "unresolved page limitations", "one-call-per-value cost rule",
            "handwriting has no per-value budget",
        ):
            with self.subTest(requirement=requirement):
                self.assertIn(requirement, summary)

        # Shared rules live in their canonical sections; the visual route points there.
        combined = payload.split("### Combined summary", 1)[1].split("## 4. Respond", 1)[0]
        for requirement in ("searchable Markdown headings", "[L120-L245]",
                            "continuous full-source coverage",
                            "topics that cross internal reading boundaries"):
            with self.subTest(combined_requirement=requirement):
                self.assertIn(requirement, combined)
        for removed_method in ("read canonical ranges", "update this same summary incrementally"):
            self.assertNotIn(removed_method, combined)
        guide = self.store.load_project_tool_guide("windows").body
        for requirement in ("not by OCR confidence", "skip immaterial, independently corroborated or already-resolved values",
                            "allow one close-up per value", "sourceSha256",
                            "older-version rendering"):
            with self.subTest(image_requirement=requirement):
                self.assertIn(requirement, guide)

    def test_guidance_cleanup_removes_agent_method_and_schema_duplication(self) -> None:
        payloads = {
            name: self.store.load(name).body
            for name in self.store.manifest["skills"]
        }
        guide = self.store.load_project_tool_guide("windows", {"medical.il-disability"}).body
        workflow = self.store.load_project_workflow({"medical.il-disability"}).body
        removed = (
            "Read visually before consulting OCR", "Work line by line",
            "overlapping crops covering the page", "up to six crops per call",
            "Search headings first when revisiting", "read only the relevant sections",
            "resume with necessary overlap", "retry with equivalent clinical",
            "If useful, narrow by the returned chapter",
            "Use workspace search for exact wording and citations",
            "Ask one focused follow-up only when needed",
            "Ask for structure or offer one", "Do not repeat completed stages",
            "do not invent more work", "tool-guide rule referenced above",
        )
        joined = "\n".join((*payloads.values(), guide, workflow))
        for phrase in removed:
            with self.subTest(removed=phrase):
                self.assertNotIn(phrase, joined)
        for schema_detail in ("`long_edge_px`", "`reductionReasons`", "`scaleUnit`",
                              "`rangeClipped`", "`context_lines`", "40,000"):
            with self.subTest(schema_detail=schema_detail):
                self.assertNotIn(schema_detail, guide)

    def test_cleanup_preserves_visual_state_and_source_boundaries(self) -> None:
        processing = self.store.load("editorlm-source-processing").body
        handwriting = self.store.load("editorlm-handwriting-transcription").body
        corpus = self.store.load("editorlm-corpus").body
        guide = self.store.load_project_tool_guide("windows").body
        visual = processing.split("# Visual Sources", 1)[1]

        for requirement in ("actually inspect the source at a useful level of detail",
                            "report what was inspected", "context never justifies guessing",
                            "cover all page content, including margins, additions and continuation"):
            self.assertIn(requirement, handwriting)
        for requirement in ("Creating an image is not reviewing it",
                            "navigation sheet is navigation only"):
            self.assertIn(requirement, handwriting)
        for requirement in ("Do not use `editorlm_project_status.processedSources`",
                            "When status is `canonically_complete`",
                            "do not call `editorlm_extract_source` or `editorlm_start_source_ocr`"):
            self.assertIn(requirement, visual)
        self.assertIn("do not load the full registry", corpus)
        self.assertIn("Never invent a location, load the full location map, write a replacement lookup or guess unreadable text", guide)
        self.assertIn("Register the summary path with the first `complete: false` report before checking references", corpus)
        self.assertIn("returned `sourceSha256`", guide)
        self.assertIn("cannot support a submission", guide)

    def test_cleanup_preserves_status_and_medical_outcome_contracts(self) -> None:
        corpus = self.store.load("editorlm-corpus").body
        classification = self.store.load("editorlm-medical-evidence-classification").body
        for state, outcome in (
            ("`registered`", "existing canonical content"),
            ("`automatic_processing_pending`", "instead of polling indefinitely"),
            ("`unsupported`", "editorlm_submit_source_coverage"),
            ("`incorrectly_placed`", "ordinary source folder"),
        ):
            with self.subTest(state=state):
                self.assertIn(state, corpus)
                self.assertIn(outcome, corpus)
        for requirement in ("its own candidate provision path", "Do not merge separate impairments",
                            "mark that issue explicitly **to complete**",
                            "Do not read the large HTML directly",
                            "do not load original-law text for discarded candidates"):
            self.assertIn(requirement, classification)

    def test_alternative_creation_preserves_validation_and_approval_requirements(self) -> None:
        finalize = self.store.load("editorlm-finalize").body
        self.assertIn("Use an available generator suitable for the requested format", finalize)
        self.assertNotIn("use MCP tools only", finalize)
        self.assertIn("without a Markdown round-trip", finalize)
        self.assertIn("Do not install tools, call external services", finalize)
        self.assertIn("template/RTL requirements", finalize)
        self.assertIn('mode: "validate"', finalize)
        self.assertIn("Inspect every returned image", finalize)
        for name, entry in self.store.manifest["skills"].items():
            references = entry.get("includedReferences", [])
            if any(ref.endswith("source-references.md") or ref.endswith("hebrew-html.md") for ref in references) or name == "editorlm-finalize":
                expected = "2.3.1"
                self.assertEqual(entry["minimumClientVersion"], expected)

    def test_cleanup_preserves_tool_and_approval_contracts(self) -> None:
        guide = self.store.load_project_tool_guide("windows").body
        source_records = self.store.load_project_tool_guide("windows", topic="source-records").body
        delivery = self.store.load_project_tool_guide("windows", topic="delivery-validation").body
        workflow = self.store.load_project_workflow({"medical.il-disability"}).body
        finalize = self.store.load("editorlm-finalize").body
        for requirement in ("`path_collision`", "rename one file",
                            "editorlm-hebrew-docx-tool: v1", "editorlm-evidence-pdf-tool: v3"):
            self.assertIn(requirement, source_records if requirement in ("`path_collision`", "rename one file") else delivery)
        self.assertNotIn("validate_structure(template_path, output_path)", finalize)
        self.assertIn("`editorlm_finalize_word` performs managed structural validation", finalize)
        self.assertIn("Do not import, edit or invoke internal managed helper modules directly", finalize)
        self.assertNotIn("build_hebrew_docx.py", finalize)
        self.assertIn("Inspect every returned image", finalize)
        for requirement in ("without creating unrequested plans, gap reviews or verification reports",
                            "does not authorize creating or updating an impairment summary or argument",
                            "An argument request does not authorize a separate impairment-summary file",
                            "Do not ask for repeated approval",
                            "one or two approved changes unless asked to complete all"):
            self.assertIn(requirement, workflow if "one or two" not in requirement else self.store.load("editorlm-review").body)

        all_guidance = "\n".join(
            path.read_text(encoding="utf-8")
            for path in self.root.rglob("*.md")
        )
        self.assertEqual(all_guidance.count("A missing required tool needs an EditorLM update."), 1)

    def test_served_asset_versions_and_hashes_are_derived_from_manifest(self) -> None:
        self.assertRegex(str(self.store.manifest["skillCatalogRevision"]), r"^[1-9][0-9]*$")
        assets = (
            (self.store.load_project_workflow(), self.store.manifest["projectWorkflow"]),
            (self.store.load_project_tool_guide("windows"), self.store.manifest["projectToolGuide"]),
        )
        for loaded, record in assets:
            with self.subTest(file=record["file"]):
                self.assertRegex(loaded.version, r"^[0-9]+\.[0-9]+\.[0-9]+$")
                self.assertEqual(loaded.version, record["version"])
                self.assertEqual(loaded.sha256, hashlib.sha256(loaded.body.encode("utf-8")).hexdigest())
        for topic, record in self.store.manifest["projectToolGuide"]["topics"].items():
            loaded = self.store.load_project_tool_guide("windows", topic=topic)
            self.assertEqual(loaded.topic, topic)
            self.assertEqual(loaded.version, record["version"])
            self.assertEqual(loaded.sha256, hashlib.sha256(loaded.body.encode("utf-8")).hexdigest())

        for name, record in self.store.manifest["skills"].items():
            with self.subTest(skill=name):
                loaded = self.store.load(name)
                self.assertRegex(loaded.version, r"^[0-9]+\.[0-9]+\.[0-9]+$")
                self.assertEqual(loaded.version, record["version"])
                self.assertEqual(loaded.sha256, hashlib.sha256(loaded.body.encode("utf-8")).hexdigest())

    def test_agent_ocr_uses_shared_queue_without_duplicate_requests(self) -> None:
        payload = self.store.load("editorlm-source-processing").body
        self.assertNotIn("Process one scanned source at a time", payload)
        self.assertIn("All local extraction and OCR requests use the shared queue", payload)
        self.assertIn("a waiting request is not a failed source", payload)
        self.assertNotIn("scheduling and delegation are up to the agent", payload)
        visual = payload.split("# Visual Sources", 1)[1]
        self.assertIn("another separate approved source before polling", visual)
        self.assertIn("do not resubmit to advance the queue", visual)
        self.assertIn("queued means accepted and waiting for capacity", visual)
        self.assertNotIn("It completes the whole source-processing workflow", visual)

    def test_automatic_extraction_and_summary_corrections_reach_assembled_guidance(self) -> None:
        for host in ("codex", "claude-code"):
            workflow = self.store.load_project_workflow(set(), host).body
            self.assertIn("queues supported local extraction automatically", workflow)
            self.assertIn("pending `agentMaintenance`", workflow)
            self.assertIn("missing required summaries and missing or stale canonical text", workflow)
        processing = self.store.load("editorlm-source-processing").body
        self.assertIn("Reuse valid extraction and its inventory", processing)
        self.assertIn("Read the returned canonical revision and locations", processing)
        self.assertIn("If publication fails, preserve uncertainty", processing)
        self.assertNotIn("Inspect all physical pages with the page viewer", processing)
        plan = self.store.load("editorlm-plan").body
        self.assertIn("Valid portions of sources in the workflow", plan)
        self.assertIn("required summaries or canonical text", plan)

    def test_unclear_sources_routes_visual_items_without_waiving_page_or_readiness_contracts(self) -> None:
        body = self.store.load("editorlm-resolve-unclear-sources").body
        for requirement in (
            'item_type: "all"', 'status: "unresolved"', 'nextCursor',
            'An empty unresolved queue does not establish completion',
            'editorlm_project_status', 'docx-sources.md',
            'original logical location and identity',
            'item_type: "visual"',
            'Do not send a visual item as an OCR correction',
            'User-supplied descriptions alone cannot establish a verified visual decision',
            'text_origin: "user_supplied_unverified"',
            'work/UNREADABLE_PAGES.md',
        ):
            with self.subTest(requirement=requirement):
                self.assertIn(requirement, body)
        self.assertNotIn('Continue to Embedding if no unresolved records exist', body)

    def test_handwriting_instructions_reach_existing_workflows_without_new_local_envelopes(self) -> None:
        handwriting = (self.root / "skills" / "handwriting-transcription" / "SKILL.md").read_bytes().decode("utf-8")
        for name in ("editorlm-source-processing", "editorlm-review", "editorlm-resolve-unclear-sources"):
            with self.subTest(skill=name):
                payload = self.store.load(name)
                self.assertEqual(payload.body.count(handwriting), 1)
                self.assertEqual(self.store.capability_for(name), "editorlm.core")
        self.assertEqual(self.store.load("editorlm-handwriting-transcription").body.count(handwriting), 1)

    def test_processing_permission_preserves_selected_embedding_but_excludes_extra_writing(self) -> None:
        # Loading-contract regressions, not a simulation or proof of agent behavior.
        for name in ("editorlm-source-processing", "editorlm-corpus", "editorlm-embedding", "editorlm-medical-evidence-classification"):
            assembled = self.store.load(name).body
            self.assertIn("workflow's Embedding scope rule", assembled)
            for retired in ("Embed completed sources automatically", "embed the exact completed source paths",
                            "do not offer embedding as a choice", "Source Processing and automatic Embedding",
                            "Then embed the completed source immediately"):
                self.assertNotIn(retired, assembled)
        for capabilities in (set(), {"medical.il-disability"}):
            body = self.store.load_project_workflow(capabilities).body
            for requirement in (
                "Project Subject approval approves direction only",
                "Embedding requires a selected embedding scope",
                "retain it without another approval",
                "Installation consent authorizes service usage, not automatic selection of every completed source",
                "does not authorize creating or updating an impairment summary or argument",
                "An argument request does not authorize a separate impairment-summary file",
                "A direct draft, summary or argument request authorizes that writing",
                "Complete necessary processing within the already approved source scope",
                "propose the smallest useful exact scope once and wait for approval",
                "writing permission alone does not expand it",
                "complete it and the requested writing without asking again for approval of that scope",
                "Approval of a plan's structure",
                "latest instruction to change direction, pause or stop takes precedence",
                "Do not require a separate request for a partial artifact",
            ):
                with self.subTest(capabilities=capabilities, requirement=requirement):
                    self.assertIn(requirement, body)
        processing = self.store.load("editorlm-source-processing").body
        for requirement in ("If an embedding scope is already selected",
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
        for requirement in ("Draft from checked original passages and current relevant index entries",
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

    def test_medical_artifacts_keep_event_index_separate_from_integrated_summary(self) -> None:
        classification = self.store.load("editorlm-medical-evidence-classification").body
        for requirement in (
            "`GENERAL_SUMMARY.md`: combined source summary",
            "evidence index by impairment; follow §3A",
            "integrated summary by impairment; follow §3C only",
            "Give every material visit, test or other event one separate entry",
            "Never combine distinct events",
            "relevant to several impairments",
            "repeat it as a separate entry under each",
        ):
            with self.subTest(requirement=requirement):
                self.assertIn(requirement, classification)
        self.assertNotIn("If events share an entry", classification)

    def test_inquiry_resumption_and_plan_approval_reach_served_guidance(self) -> None:
        workflow = self.store.load_project_workflow({"medical.il-disability"}).body
        for requirement in ("`.editorlm/WORK_LOG.md`", "`work/EVIDENCE_GAPS.md` if created",
                            "explicitly approved or only recommended",
                            "source readiness, embedding and index coverage",
                            "not proof of completion", "written, offered or awaits completion",
                            "completing an inquiry does not authorize writing",
                            "If summary writing was approved and the relied-on passages are valid",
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
            "do not equate missing processing, embedding or classification elsewhere with unusable evidence",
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
        self.assertIn("# EditorLM Tool Policy and Topic Index", loaded.body)
        self.assertIn("## Approval boundaries", loaded.body)
        self.assertNotIn("{{PRIVATE_PYTHON_COMMAND}}", loaded.body)
        self.assertTrue(loaded.body.startswith(protection))
        self.assertTrue(loaded.body.rstrip().endswith(protection))
        self.assertEqual(loaded.version, self.store.manifest["projectToolGuide"]["version"])
        self.assertNotIn("<!-- capability:", loaded.body)
        enabled = self.store.load_project_tool_guide("windows", {"medical.il-disability"})
        self.assertEqual(enabled.body, loaded.body)
        topic = self.store.load_project_tool_guide("windows", topic="pdf-review")
        self.assertEqual(topic.topic, "pdf-review")
        self.assertIn("# Topic: PDF review", topic.body)
        with self.assertRaisesRegex(RuntimeError, "project_tool_guide_topic_unknown"):
            self.store.load_project_tool_guide("windows", topic="unknown-topic")
        self.assertEqual(len(loaded.sha256), 64)

    def test_policy_index_lists_exactly_the_manifest_topics(self) -> None:
        policy = (self.root / "tool-guide" / "TOOL_GUIDE.md").read_text(encoding="utf-8")
        listed = set(re.findall(r"^\| `(?!topic`)([a-z][a-z0-9-]+)` \|", policy, re.MULTILINE))
        self.assertEqual(listed, set(self.store.manifest["projectToolGuide"]["topics"]))
if __name__ == "__main__":
    unittest.main()
