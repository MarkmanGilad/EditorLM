<div align="center">

<a href="https://editorlm.com"><img src="media/readme/banner.svg" alt="EditorLM — Plan together. Write a winning document." width="100%"></a>

**Turn your sources into clear, convincing documents on your own computer — with the AI you prefer, and the final say kept by you.**

[![Website](https://img.shields.io/badge/website-editorlm.com-c98d24?style=flat-square)](https://editorlm.com)
[![Free desktop trial](https://img.shields.io/badge/desktop-free%20trial-2a5bd7?style=flat-square)](https://account.editorlm.com/register)
[![Windows x64](https://img.shields.io/badge/Windows-x64-0078d4?style=flat-square)](https://account.editorlm.com/download?platform=windows)
[![macOS Apple Silicon](https://img.shields.io/badge/macOS-Apple%20Silicon-0e1a45?style=flat-square&logo=apple&logoColor=white)](https://account.editorlm.com/download?platform=macos)
![Version](https://img.shields.io/github/package-json/v/MarkmanGilad/EditorLM/desktop?style=flat-square&label=version&color=5a6582)

[Website](https://editorlm.com) ·
[Start a free trial](https://account.editorlm.com/register) ·
[Download for Windows](https://account.editorlm.com/download?platform=windows) ·
[Download for Mac](https://account.editorlm.com/download?platform=macos) ·
[Project Book](Docs/Project_Book/00_README.md) ·
[ספר הפרויקט](Docs/Project_Book_Hebrew/00_README.md)

</div>

---

## What is EditorLM?

**EditorLM Desktop** is an IDE for **source-grounded writing** on Windows and Mac. It brings the way software developers work — ordinary files, explicit plans, inspectable intermediate results, version control, review and final validation — to research-heavy writing: reports, academic papers, grant proposals, legal pleadings and medical-committee submissions.

You keep your original material in `sources/`, write in `work/`, and **ask the agent how to continue**. Codex or Claude Code does the reasoning and writing. Your files stay on your computer. EditorLM adds what those agents don't have on their own:

- **Automatic source preparation** — every supported file is registered, converted and, when needed, OCR'd as soon as you add it.
- **Claims linked to their sources** — each source keeps page-level locations, so every statement can point back to the original page.
- **Semantic search across the whole collection** — usable sources are indexed automatically into a local index, so the agent can find evidence in hundreds of documents.
- **Guided writing workflows** — curated, editable skills lead you from plan to draft to a verified, finished document.

<p align="center">
  <img src="media/readme/flow.svg" alt="Your sources (PDF, Word, Excel, scanned pages, images) flow to your AI plus EditorLM (explore, shape, write, check, refine) and on to cited documents ready to deliver" width="100%">
</p>

## Install

1. **Start a free trial.** [Verify your email](https://account.editorlm.com/register) to get **200 credits for one calendar month** — no payment card required.
2. **Download and run one installer.**
   [Windows (x64)](https://account.editorlm.com/download?platform=windows) · [Mac (Apple Silicon)](https://account.editorlm.com/download?platform=macos)
   The editor, the EditorLM extension, Python and the document tools come ready. You are not sent to a store, a terminal or a separate Python installer.
3. **Sign in on first launch.** EditorLM checks your account and finishes setting up the agents. Your first project opens at `Documents/EditorLM/My Project` with the agent panel open.
4. **Connect your agent.** Trust the project folder once, then sign in to Codex or Claude Code in the provider's own panel. You pay the agent provider directly.

From then on, the status bar shows one indicator — `EditorLM · X/Y available for search` — and the panel shows your account and file counts. Everything else starts with one question to the agent: *how should I continue?*

## Inside EditorLM

**Sources, document and AI — side by side.** Browse your material on the left, write in the middle, and ask your AI on the right.

<p align="center">
  <img src="gateway/account-service/landing/app-screenshot-small.webp" alt="EditorLM with project sources in the Explorer, a grant proposal open in the editor, and a request to the AI agent to create an executive summary" width="100%">
  <br><sub>A demo project with sample documents.</sub>
</p>

## Your workspace — write it your way

<table>
  <tr>
    <td width="50%" valign="top">
      <img src="media/readme/workspace-versions.svg" alt="Documents, chapters and versions" width="100%">
      <h3>Documents, chapters &amp; versions</h3>
      One set of sources. As many drafts and directions as you need.
    </td>
    <td width="50%" valign="top">
      <img src="media/readme/workspace-merge.svg" alt="Merge, split, refine" width="100%">
      <h3>Merge. Split. Refine.</h3>
      Bring pieces together. Break them apart. Make every section fit.
    </td>
  </tr>
  <tr>
    <td width="50%" valign="top">
      <img src="media/readme/workspace-side-by-side.svg" alt="Read side by side" width="100%">
      <h3>Read side by side</h3>
      Sources and results in one view. Compare without losing your place.
    </td>
    <td width="50%" valign="top">
      <img src="media/readme/workspace-edit.svg" alt="Your words, your way" width="100%">
      <h3>Your words. Your way.</h3>
      Edit by hand, with AI, or both. You decide what changes.
    </td>
  </tr>
</table>

## Why EditorLM — writing you can stand behind

| | |
|---|---|
| 🛡️ **Write with evidence** | Trace claims to the originals. Check before you share. |
| 💻 **Stay in control** | You review every change. Your documents, drafts and search index stay on your computer. |
| ⚡ **Move faster** | From scattered sources to a polished result, with guidance along the way. |
| 🔀 **Choose your AI** | Codex or Claude Code. Your assistant, your model — the choice stays yours. |

## How it works

<p align="center">
  <img src="media/readme/how-it-works.svg" alt="1 Install and sign in, 2 Add your material, 3 Ask the agent, 4 Deliver with confidence; recommended workflow: Plan, Draft, Review and verify, Finalize" width="100%">
</p>

1. **Install and sign in.** One installer prepares the editor, tools and agents, and opens your first project.
2. **Add your material.** Drop documents, notes and scans into `sources/`. EditorLM converts them on your computer, runs OCR where needed and makes them searchable — PDF, Word, PowerPoint, Excel, HTML, RTF, CSV, notebooks and images.
3. **Ask the agent.** The agent completes any checks that need judgement (with your approval), then plans, drafts and revises with you.
4. **Deliver with confidence.** Review and verify against the original pages, then finalize a document ready to share.

The recommended order is **Plan → Draft → Review and verify → Finalize**, but it is a recommendation, not a gate: you can ask for any step directly.

A project is just a folder on your computer that you can open, back up and version with Git:

```text
Documents/EditorLM/My Project/
├── sources/              originals — evidence is never modified
│   ├── starter/          optional starter documents (copied to work/ before editing)
│   ├── examples/         optional result examples
│   └── templates/        optional user templates (e.g. DOCX)
├── work/                 plans, drafts and deliverables
├── AGENTS.md             short guidance that routes the agent to the project map
└── .editorlm/
    ├── PROJECT_MAP.md    the agent's map of the project and its skills
    ├── skills/defaults/  managed workflow skills
    ├── skills/user/      your own skills — preserved by updates and reset
    └── index.sqlite      local semantic index
```

## Medical files

**Medical documents. Smart preparation for committees.** Turn a stack of medical records into a clear, referenced case file with your chosen AI:

- **Sort material by impairment** — every document placed where it belongs.
- **Summaries by topic** — clear, organized medical summaries.
- **Links back to the source** — each statement points to its original page.
- **Spot missing evidence** — gaps are flagged before the committee does.
- **A file ready for the committee** — relevant original pages collected into one PDF.

## Privacy and your data

- **Your files stay on your computer.** Source files, processed text, project files and the search index are stored locally. You are responsible for your backups.
- **Accounts don't hold project files.** Your EditorLM account and provider credentials never contain your documents; provider keys stay server-side.
- **Clear approval boundaries.** Embedding and semantic search run under the consent you give at installation and use EditorLM credits. Agent work on your sources, web searches and downloads each need your approval.
- **Originals are protected.** Files under `sources/` are evidence and are never edited; work happens in `work/`.

Legal: [Trial terms](https://editorlm.com/legal/trial-terms-2026-10-03-v1) · [Privacy](https://editorlm.com/legal/trial-privacy-2026-10-03-v1) · [My account](https://app.editorlm.com/sign-in?destination=account)

> **EditorLM Cloud.** EditorLM also has a browser edition in a personal Azure workspace. New cloud workspaces are temporarily unavailable; existing users can [open the original workspace](https://app.editorlm.com/cloud). See [Cloud edition](Docs/Project_Book/13_Cloud_Edition.md).

## What EditorLM deliberately does not build

EditorLM reuses what already works. VS Code is the editor and file environment, the agent is the chat and reasoning engine, and Git is the history. EditorLM does **not** add a second chat, planner, artifact editor, file explorer or skill runtime. It owns only the differentiated layer: source discovery and readiness, conversion and OCR, source locations, semantic retrieval, and curated workflow skills.

## Repository layout

| Path | Contents |
|---|---|
| [`src/`](src) | The EditorLM extension: project shell, source registration and conversion, embedding and retrieval, MCP tools, agent integrations and panel UI |
| [`desktop/`](desktop) | EditorLM Desktop packaging for Windows and macOS, access checks and installed-app tests |
| [`installer/`](installer) | Installer scripts and runtime manifests |
| [`gateway/`](gateway) | Hosted services: account website and sign-in, OCR, managed skills, transcription, and the Supabase schema |
| [`resources/`](resources) | Bundled viewers and editors (PDF, Office, RTF) and guide images |
| [`infrastructure/azure/`](infrastructure/azure) | Azure deployment for the account site and the cloud edition |
| [`scripts/`](scripts) · [`test/`](test) | Build, packaging and verification scripts; unit and integration tests |
| [`Docs/`](Docs) | The Project Book, implementation plans and the documentation index |

## Development

Requirements: Node.js and npm, Python 3, and VS Code 1.101 or later.

```powershell
npm install
```

```powershell
npm run compile
```

```powershell
npm test
```

`npm test` compiles the extension and runs the test suite. `npm run package:vsix` runs the tests and builds a VSIX candidate under `release/candidates/`. Desktop packaging and installed-app checks are described in the [desktop installation and access plan](Docs/Implementation_Plans/Desktop_Installation_and_Access_HE.md) and [Testing, build and operations](Docs/Project_Book/08_Testing_Build_Installation_and_Operations.md). Increment the version in `package.json` for every local VSIX or installer update.

## Documentation

- **[Project Book](Docs/Project_Book/00_README.md)** / **[ספר הפרויקט](Docs/Project_Book_Hebrew/00_README.md)** — the product and its implementation, chapter by chapter
  - [Product overview](Docs/Project_Book/01_Product_Overview.md) · [User workflow](Docs/Project_Book/02_User_Workflow.md) · [Technical architecture](Docs/Project_Book/03_Technical_Architecture_and_Repository.md)
  - [Managed skills and agent hosts](Docs/Project_Book/04_Managed_Skills_and_Agent_Hosts.md) · [VS Code extension](Docs/Project_Book/05_VS_Code_Extension.md) · [MCP and local tools](Docs/Project_Book/06_MCP_and_Local_Tools.md)
  - [Hosted services, auth and data](Docs/Project_Book/07_Hosted_Services_Auth_and_Data.md) · [Testing, build and operations](Docs/Project_Book/08_Testing_Build_Installation_and_Operations.md)
  - [Current state and release history](Docs/Project_Book/11_Current_State_Verification.md) · [Glossary](Docs/Project_Book/12_Glossary.md)
- **[Desktop installation and access plan](Docs/Implementation_Plans/Desktop_Installation_and_Access_HE.md)** (Hebrew)
- **[Documentation index](Docs/Repository_Context.md)** — every plan and reference document in the repository

---

<div align="center">

<a href="https://editorlm.com"><img src="media/readme/logo.svg" alt="EditorLM logo" width="56"></a>

**Precise planning. Strong content.**

**Author:** Gilad Markman · [editorlm.com](https://editorlm.com)

</div>
