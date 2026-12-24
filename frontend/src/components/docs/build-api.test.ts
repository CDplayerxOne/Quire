import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import { ApiError } from "@/lib/api";
import { BUILT_DOC, buildEvents, sse } from "@/test/build-fixtures";
import { server } from "@/test/msw";

import { streamBuild } from "./build-api";

const STREAM = "*/api/backend/workspaces/w1/docs/build/stream";

function serveEvents(body: string, record?: (json: unknown) => void) {
  server.use(
    http.post(STREAM, async ({ request }) => {
      record?.(await request.json());
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
  );
}

const REQUEST = { brief: "A midterm study guide", source_ids: [] };

describe("streamBuild", () => {
  it("reports title, section starts and sections, then resolves with the doc", async () => {
    serveEvents(buildEvents());
    const calls: unknown[] = [];

    const doc = await streamBuild("w1", REQUEST, {
      onProgress: (p) => calls.push(["progress", p]),
      onTitle: (t) => calls.push(["title", t]),
      onSectionStart: (s) => calls.push(["start", s]),
      onSection: (s) => calls.push(["section", s]),
    });

    expect(doc).toEqual(BUILT_DOC);
    expect(calls).toEqual([
      ["progress", { step: "reading" }],
      ["progress", { step: "thinking" }],
      ["progress", { step: "writing" }],
      ["title", "Midterm study guide"],
      ["start", { index: 0, heading: "" }],
      ["section", { index: 0, heading: "", markdown: "A guide to the first half of the course." }],
      ["start", { index: 1, heading: "CPU scheduling" }],
      [
        "section",
        {
          index: 1,
          heading: "CPU scheduling",
          markdown: "## CPU scheduling\n\nRound robin gives each job a slice.",
        },
      ],
      ["start", { index: 2, heading: "Virtual memory" }],
      [
        "section",
        { index: 2, heading: "Virtual memory", markdown: "## Virtual memory\n\nPages map to frames." },
      ],
    ]);
  });

  it("an error event rejects with ApiError 502 and its detail", async () => {
    serveEvents(
      sse("progress", { step: "reading" }) +
        sse("error", { detail: "Claude is busy right now. Try again in a minute." }),
    );

    const error = await streamBuild("w1", REQUEST).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({
      status: 502,
      detail: "Claude is busy right now. Try again in a minute.",
    });
  });

  it("an error event without a usable detail rejects with a null detail", async () => {
    serveEvents("event: error\ndata: not json\n\n");
    await expect(streamBuild("w1", REQUEST)).rejects.toMatchObject({ status: 502, detail: null });
  });

  it("a done event that isn't a doc rejects with ApiError 502", async () => {
    serveEvents(sse("done", { nope: true }));
    await expect(streamBuild("w1", REQUEST)).rejects.toMatchObject({ status: 502, detail: null });
  });

  it("ended without done rejects with ApiError 0", async () => {
    serveEvents(sse("progress", { step: "reading" }) + ": keep-alive\n\n");

    const error = await streamBuild("w1", REQUEST).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ApiError);
    expect(error).toMatchObject({ status: 0, detail: null });
  });

  it("ignores unknown events and malformed ones", async () => {
    const onProgress = vi.fn();
    const onTitle = vi.fn();
    const onSectionStart = vi.fn();
    const onSection = vi.fn();
    serveEvents(
      "event: surprise\ndata: {}\n\n" +
        sse("progress", { step: "dancing" }) +
        "event: progress\ndata: {oops\n\n" +
        sse("title", { title: 3 }) +
        sse("section_start", { index: "one", heading: "A" }) +
        sse("section_start", { index: -1, heading: "A" }) +
        sse("section", { index: 0, heading: "A" }) +
        sse("section", { index: 0.5, heading: "A", markdown: "x" }) +
        buildEvents(),
    );

    await expect(
      streamBuild("w1", REQUEST, { onProgress, onTitle, onSectionStart, onSection }),
    ).resolves.toEqual(BUILT_DOC);
    expect(onProgress.mock.calls[0]).toEqual([{ step: "reading" }]);
    expect(onTitle.mock.calls).toEqual([["Midterm study guide"]]);
    expect(onSectionStart).toHaveBeenCalledTimes(3);
    expect(onSection).toHaveBeenCalledTimes(3);
  });

  it("nothing after done or error reaches the callbacks", async () => {
    const onSection = vi.fn();
    serveEvents(
      sse("done", BUILT_DOC) + sse("section", { index: 5, heading: "Late", markdown: "Late" }),
    );
    await expect(streamBuild("w1", REQUEST, { onSection })).resolves.toEqual(BUILT_DOC);
    expect(onSection).not.toHaveBeenCalled();
  });

  it("sends brief, title and source_ids", async () => {
    let body: unknown;
    serveEvents(buildEvents(), (json) => {
      body = json;
    });

    await streamBuild("w1", { brief: "A guide", title: "Midterm", source_ids: ["s1", "s2"] });

    expect(body).toEqual({ brief: "A guide", title: "Midterm", source_ids: ["s1", "s2"] });
  });

  it("leaves the title out when there isn't one", async () => {
    let body: unknown;
    serveEvents(buildEvents(), (json) => {
      body = json;
    });

    await streamBuild("w1", { brief: "A guide", source_ids: ["s1"] });

    expect(body).toEqual({ brief: "A guide", source_ids: ["s1"] });
  });

  it("an error status before the stream is an ApiError with its detail", async () => {
    server.use(
      http.post(STREAM, () =>
        HttpResponse.json({ detail: "Add your Claude API key in settings to use AI." }, { status: 409 }),
      ),
    );
    await expect(streamBuild("w1", REQUEST)).rejects.toMatchObject({
      status: 409,
      detail: "Add your Claude API key in settings to use AI.",
    });
  });

  it("encodes the workspace id in the path", async () => {
    let url = "";
    server.use(
      http.post("*/api/backend/workspaces/:id/docs/build/stream", ({ request }) => {
        url = request.url;
        return new HttpResponse(buildEvents(), { headers: { "content-type": "text/event-stream" } });
      }),
    );

    await streamBuild("a/b", REQUEST).catch(() => undefined);

    expect(url).toContain("/workspaces/a%2Fb/docs/build/stream");
  });
});
