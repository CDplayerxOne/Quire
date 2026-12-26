import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { ASK_ANSWER, ASK_DELTAS, askEvents } from "@/test/ask-fixtures";
import { sseEvent } from "@/test/compose-fixtures";
import { server } from "@/test/msw";

import { streamAsk, type AskRequest } from "./ask-api";

const STREAM = "*/api/backend/docs/d1/ask/stream";

function serveEvents(body: string, record?: (json: unknown) => void) {
  server.use(
    http.post(STREAM, async ({ request }) => {
      record?.(await request.json());
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
  );
}

const REQUEST: AskRequest = { question: "What's a page?", source_ids: [], history: [] };

describe("streamAsk", () => {
  it("streams text and progress, then resolves with the answer", async () => {
    serveEvents(askEvents());
    const onProgress = vi.fn();
    const onText = vi.fn();

    const answer = await streamAsk("d1", REQUEST, { onProgress, onText });

    expect(answer).toEqual(ASK_ANSWER);
    expect(onProgress.mock.calls.map(([p]) => p)).toEqual([
      { step: "reading" },
      { step: "thinking" },
      { step: "writing" },
    ]);
    expect(onText.mock.calls.map(([t]) => t)).toEqual(ASK_DELTAS);
  });

  it("an error event rejects with 502 and its detail", async () => {
    serveEvents(
      sseEvent("progress", { step: "reading" }) +
        sseEvent("text", { text: "Half an ans" }) +
        sseEvent("error", { detail: "Claude is busy right now. Try again in a minute." }),
    );

    const error = await streamAsk("d1", REQUEST).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 502,
      detail: "Claude is busy right now. Try again in a minute.",
    });
  });

  it("a malformed done rejects with 502", async () => {
    serveEvents(sseEvent("done", { segments: "nope" }));
    const error = await streamAsk("d1", REQUEST).catch((e: unknown) => e);
    expect(error).toMatchObject({ status: 502, detail: null });
  });

  it("ending without done rejects with 0", async () => {
    serveEvents(sseEvent("progress", { step: "reading" }) + sseEvent("text", { text: "Hal" }));
    const error = await streamAsk("d1", REQUEST).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0 });
  });

  it("ignores unknown events and malformed progress or text", async () => {
    serveEvents(
      sseEvent("progress", { step: "dreaming" }) +
        sseEvent("text", { text: 3 }) +
        sseEvent("surprise", { anything: true }) +
        sseEvent("done", ASK_ANSWER),
    );
    const onProgress = vi.fn();
    const onText = vi.fn();

    await expect(streamAsk("d1", REQUEST, { onProgress, onText })).resolves.toEqual(ASK_ANSWER);
    expect(onProgress).not.toHaveBeenCalled();
    expect(onText).not.toHaveBeenCalled();
  });

  it("sends quote, source_ids and history", async () => {
    let sent: unknown;
    serveEvents(askEvents(), (json) => (sent = json));
    const request: AskRequest = {
      question: "And the TLB?",
      quote: { block_id: "b1", text: "Pages map to frames." },
      source_ids: ["s1", "s2"],
      history: [{ question: "What's a page?", answer: "A fixed-size block." }],
    };

    await streamAsk("d1", request);

    expect(sent).toEqual(request);
  });

  it("errors before the stream keep their status and detail", async () => {
    server.use(
      http.post(STREAM, () =>
        HttpResponse.json(
          { detail: "Add your Claude API key in settings to use AI." },
          { status: 409 },
        ),
      ),
    );
    const error = await streamAsk("d1", REQUEST).catch((e: unknown) => e);
    expect(error).toMatchObject({
      status: 409,
      detail: "Add your Claude API key in settings to use AI.",
    });
  });
});
