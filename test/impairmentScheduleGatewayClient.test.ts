import assert from "node:assert/strict";
import test from "node:test";

import { ImpairmentScheduleGatewayClient } from "../src/gateway/impairmentScheduleGatewayClient.js";
import { publicError } from "../src/shared/publicError.js";

const requestId = "f596d54d-b970-4cbc-91de-2cc43e3672ff";

test("schedule navigation lists need no query and preserve bounded continuation without exposing full provisions", async () => {
  for (const action of ["list_chapters", "list_sections"] as const) {
    const chapter = action === "list_sections" ? "פרק ראשון" : undefined;
    const item = action === "list_chapters" ? { navigationId: "פרק ראשון", chapter: "פרק ראשון", title: "Chapter", description: "Description" }
      : { navigationId: "פרק ראשון-1", parentNavigationId: "פרק ראשון", title: "Heading", childNavigationIds: ["פרק ראשון-1-1"], provisionIds: ["פרק ראשון-1-1"], headingOnly: true };
    let corrupt = false;
    const client = new ImpairmentScheduleGatewayClient({ serviceUrl: "https://skills.editorlm.example/",
      sessionProvider: { getActiveAccessToken: async () => "token" }, fetchImplementation: async (_url, init) => {
        assert.deepEqual(JSON.parse(String(init?.body)), { action, ...(chapter ? { chapter } : {}), cursor: "current-cursor", limit: 1, view: "structured" });
        return Response.json({ requestId, action, view: "structured", datasetVersion: "1.0.0", sourceVersion: "2026-04-15",
          sourceSha256: "a".repeat(64), currencyWarning: "Not independently verified.",
          navigation: { chapter: chapter ?? null, items: [{ ...item, ...(corrupt ? { disability: 30 } : {}) }], total: 3, offset: 1, nextCursor: "next-cursor", complete: false } });
      } });
    const request = { action, chapter, cursor: "current-cursor", limit: 1, clientVersion: "99.0.0", requestId };
    assert.equal((await client.lookup(request)).navigation?.nextCursor, "next-cursor");
    corrupt = true;
    await assert.rejects(client.lookup(request), /invalid schedule navigation/);
  }
});

test("schedule client sends only bounded lookup fields and refreshes once on 401", async () => {
  const bodies: unknown[] = [];
  const refreshes: Array<boolean | undefined> = [];
  let attempt = 0;
  const client = new ImpairmentScheduleGatewayClient({
    serviceUrl: "https://skills.editorlm.example/",
    sessionProvider: { getActiveAccessToken: async (force?: boolean) => { refreshes.push(force); return "account-token"; } },
    fetchImplementation: async (_url: string | URL | Request, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body)));
      attempt += 1;
      if (attempt === 1) return new Response("{}", { status: 401, headers: { "Content-Type": "application/json" } });
      return new Response(JSON.stringify({
        requestId,
        view: "structured",
        datasetVersion: "1.0.0",
        sourceVersion: "2026-04-15",
        sourceSha256: "a".repeat(64),
        currencyWarning: "Not independently verified.",
        structuredInterpretation: { results: [] },
      }), { headers: { "Content-Type": "application/json" } });
    },
  });

  const result = await client.lookup({ query: "סוכרת", limit: 3, view: "structured", clientVersion: "1.3.0", requestId });
  assert.equal(result.view, "structured");
  assert.deepEqual(bodies, [
    { query: "סוכרת", limit: 3, view: "structured" },
    { query: "סוכרת", limit: 3, view: "structured" },
  ]);
  assert.deepEqual(refreshes, [undefined, true]);
});

test("schedule client requires a provision ID for source views and rejects patient-shaped fields", async () => {
  const client = new ImpairmentScheduleGatewayClient({
    serviceUrl: "https://skills.editorlm.example",
    sessionProvider: { getActiveAccessToken: async () => "token" },
    fetchImplementation: async () => { throw new Error("must not send"); },
  });
  await assert.rejects(
    () => client.lookup({ query: "סוכרת", view: "source", clientVersion: "1.3.0", requestId }),
    error => {
      const exposed = publicError(error, "bridge_error");
      assert.equal(exposed.code, "invalid_schedule_request");
      assert.match(exposed.message, /provision ID/i);
      assert.match(exposed.message, /structured/);
      assert.doesNotMatch(exposed.message, /Reopen VS Code/);
      return true;
    },
  );
  await assert.rejects(
    () => client.lookup({ provisionId: "פרק ראשון-4", view: "both", clientVersion: "1.3.0", requestId, patientName: "private" } as never),
    /unsupported schedule request field/i,
  );
});
