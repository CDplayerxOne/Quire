import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import {
  ASK_ANSWER,
  ASK_ANSWER_5_6,
  ASK_DELTAS,
  askEvents,
  promoteResult,
} from "@/test/ask-fixtures";
import { sseEvent } from "@/test/compose-fixtures";
import { server } from "@/test/msw";

import {
  promoteAnswer,
  promoteRequest,
  streamAsk,
  type AskAnswer,
  type AskRequest,
  type PromoteRequest,
} from "./ask-api";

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

describe("promoteRequest", () => {
  it("joins the segments and maps citations, after the quoted block", () => {
    const request = promoteRequest(
      { question: "What's a page?", answer: ASK_ANSWER_5_6 },
      { block_id: "b2", text: "Pages map to frames." },
    );

    expect(request).toEqual({
      question: "What's a page?",
      answer:
        "A page is a fixed-size block of virtual memory. The TLB caches recent translations." +
        " That's all the sources say.",
      citations: [
        { source_id: "s1", chunk_ids: ["c1", "c2"] },
        { source_id: "s2", chunk_ids: ["c9"] },
      ],
      after_block_id: "b2",
      model: "claude-opus-5-6",
    });
  });

  it("is about the whole doc without a quote", () => {
    const request = promoteRequest({ question: "Sum it up", answer: ASK_ANSWER_5_6 }, null);
    expect(request.after_block_id).toBeNull();
  });

  it("keeps at most 50 citations and 20 chunk ids each", () => {
    const base = ASK_ANSWER_5_6.citations[0];
    const answer: AskAnswer = {
      ...ASK_ANSWER_5_6,
      citations: Array.from({ length: 60 }, (_, i) => ({
        ...base,
        source_id: `s${i}`,
        chunk_ids: Array.from({ length: 25 }, (_, j) => `c${i}-${j}`),
      })),
    };

    const { citations } = promoteRequest({ question: "Q", answer }, null);

    expect(citations).toHaveLength(50);
    expect(citations[49].source_id).toBe("s49");
    expect(citations.every((c) => c.chunk_ids.length === 20)).toBe(true);
    expect(citations[0].chunk_ids[19]).toBe("c0-19");
  });
});

describe("promoteAnswer", () => {
  const PROMOTE = "*/api/backend/docs/d1/ask/promote";
  const REQUEST: PromoteRequest = {
    question: "What's a page?",
    answer: "A fixed-size block.",
    citations: [{ source_id: "s1", chunk_ids: ["c1"] }],
    after_block_id: "b1",
    model: "claude-opus-5-6",
  };

  it("posts to /docs/{id}/ask/promote and returns the Compose result", async () => {
    let sent: unknown;
    const result = promoteResult();
    server.use(
      http.post(PROMOTE, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json(result, { status: 201 });
      }),
    );

    await expect(promoteAnswer("d1", REQUEST)).resolves.toEqual(result);
    expect(sent).toEqual(REQUEST);
  });

  it("throws ApiError with the 409 detail", async () => {
    const detail =
      "The text this answer was about isn't in this doc any more. Reload the doc, then ask again.";
    server.use(http.post(PROMOTE, () => HttpResponse.json({ detail }, { status: 409 })));

    const error = await promoteAnswer("d1", REQUEST).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 409, detail });
  });
});
