import { QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook } from "@testing-library/react";
import { http, HttpResponse } from "msw";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { promoteResult } from "@/test/ask-fixtures";
import { COMPOSE_RESULT, composeEvents } from "@/test/compose-fixtures";
import { server } from "@/test/msw";
import { createTestQueryClient } from "@/test/render";

import type { ComposeResult } from "./compose-api";
import { useCompose } from "./use-compose";

function renderCompose() {
  const queryClient = createTestQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useCompose("d1"), { wrapper });
}

describe("useCompose adopt", () => {
  it("takes a result as the session's first turn and announces change 1", () => {
    const { result } = renderCompose();
    const promoted = promoteResult({ question: "What's a page?" });

    act(() => result.current.adopt(promoted, "What's a page?"));

    expect(result.current.sessionId).toBe("cs9");
    expect(result.current.turns).toEqual([
      {
        prompt: "What's a page?",
        message: "Promoted from Ask. Accept or reject it in the doc.",
        changeIds: ["pp1"],
      },
    ]);
    expect(result.current.pendingChanges.map((c) => c.id)).toEqual(["pp1"]);
    expect(result.current.announcement).toBe(
      "Answer promoted. Accept or reject change 1 in the doc.",
    );
  });

  it("orders the changes by position", () => {
    const { result } = renderCompose();
    const reversed: ComposeResult = {
      ...COMPOSE_RESULT,
      changes: [...COMPOSE_RESULT.changes].reverse(),
    };

    act(() => result.current.adopt(reversed, "Add a summary"));

    expect(result.current.changes.map((c) => c.id)).toEqual(["pc1", "pc2"]);
    expect(result.current.turns[0].changeIds).toEqual(["pc1", "pc2"]);
  });

  it("replaces whatever the session held before", async () => {
    server.use(
      http.post(
        "*/api/backend/docs/d1/compose/stream",
        () => new HttpResponse(composeEvents(), { headers: { "content-type": "text/event-stream" } }),
      ),
    );
    const { result } = renderCompose();
    await act(() => result.current.run("Add a summary", []));
    expect(result.current.changes).toHaveLength(2);

    act(() => result.current.adopt(promoteResult(), "What's a page?"));

    expect(result.current.sessionId).toBe("cs9");
    expect(result.current.turns).toHaveLength(1);
    expect(result.current.changes.map((c) => c.id)).toEqual(["pp1"]);
  });

  it("a later prompt adds to the adopted session", async () => {
    let sent: unknown;
    server.use(
      http.post("*/api/backend/docs/d1/compose/stream", async ({ request }) => {
        sent = await request.json();
        return new HttpResponse(composeEvents(), {
          headers: { "content-type": "text/event-stream" },
        });
      }),
    );
    const { result } = renderCompose();
    act(() => result.current.adopt(promoteResult(), "What's a page?"));

    await act(() => result.current.run("Shorter, please", []));

    expect(sent).toMatchObject({ session_id: "cs9" });
    expect(result.current.turns.map((t) => t.prompt)).toEqual(["What's a page?", "Shorter, please"]);
  });
});
