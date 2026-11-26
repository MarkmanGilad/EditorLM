import { test } from "node:test";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import { mountAgentInstallation, type AgentInstallation } from "../src/ui/agentInstallation.js";
import { getWelcomeHtml } from "../src/ui/welcome.js";

test("a restricted desktop folder shows its confirmation action before queued assistants in both languages", () => {
  const rows: AgentInstallation[] = [{name: "Codex", phase: "queued"}, {name: "Claude Code", phase: "queued"}];
  for (const locale of ["en", "he"]) {
    const state = {desktopInstallation: rows, workspaceOpen: true, initialized: false, accountState: "active" as const, interfaceLocale: locale};
    const restricted = getWelcomeHtml({...state, workspaceTrusted: false});
    assert.match(restricted, /data-command="manage-trust"/);
    assert.match(restricted, locale === "he" ? /פתיחת חלון האישור/ : /Open folder confirmation/);
    assert.doesNotMatch(restricted, /id="install-row-0"|vscode\.postMessage\(\{command:"desktop-installation-status"/);
    assert.match(getWelcomeHtml({...state, workspaceTrusted: true}), /id="install-row-0"/);
  }
});

test("desktop setup follows real installation states and only offers a usable next step", () => {
  const elements = new Map<string, {textContent: string; hidden: boolean; dataset: Record<string, string>; value?: number; max?: number; removeAttribute(name: string): void}>();
  function element(id: string) {
    if (!elements.has(id)) elements.set(id, {textContent: "", hidden: false, dataset: {}, removeAttribute() { delete this.value; }});
    return elements.get(id)!;
  }
  let send!: (message: {data: {type: string; rows: AgentInstallation[]}}) => void;
  const rows: AgentInstallation[] = [{name: "Codex", phase: "connecting"}, {name: "Claude Code", phase: "queued"}];
  const html = getWelcomeHtml({desktopInstallation: rows, workspaceOpen: false, initialized: false, accountState: "active", interfaceLocale: "he"});
  assert.doesNotMatch(html, /guide-copilot|Connecting an assistant from the browser editor|data-command="guide-codex"/);
  runInNewContext("(" + mountAgentInstallation.toString() + ")(true, rows)", {
    rows, document: {getElementById: element}, window: {addEventListener: (_: string, handler: typeof send) => { send = handler; }}
  });
  const change = () => send({data: {type: "agent-installation", rows}});
  assert.equal(element("desktop-next").hidden, true);
  assert.match(element("install-help").textContent, /להמתין/);
  Object.assign(rows[0], {phase: "downloading", received: 4*1048576, total: 8*1048576}); change();
  assert.equal(element("install-progress-0").value, 4*1048576);
  assert.match(element("install-state-0").textContent, /4 \/ 8 MiB/);
  rows[0].phase = "installing"; change(); assert.equal(element("install-progress-0").value, undefined);
  rows[0].phase = "ready"; rows[1].phase = "failed"; rows[1].reason = "store"; change();
  assert.equal(element("desktop-next").hidden, false); assert.equal(element("install-retry").hidden, false);
  assert.match(element("install-state-1").textContent, /חנות/);
  rows[0].phase = "failed"; change(); assert.equal(element("desktop-next").hidden, true);
  rows[0].phase = "ready"; rows[1].phase = "installing"; change(); assert.equal(element("desktop-next").hidden, true);
  rows[1].phase = "ready"; change();
  assert.equal(element("desktop-next").hidden, false); assert.equal(element("install-retry").hidden, true);
  assert.match(element("install-title").textContent, /הותקנו/);
});
