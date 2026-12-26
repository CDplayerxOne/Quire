import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vitest";

import type { Doc } from "@/components/docs/docs-api";
import { ASK_ANSWER, askEvents } from "@/test/ask-fixtures";
import { sseEvent } from "@/test/compose-fixtures";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import type { AskAnswer, AskQuote, AskRequest } from "./ask-api";
import { AskPanel } from "./AskPanel";
import { useAsk } from "./use-ask";
import { usePromote } from "./use-promote";

const DOC: Doc = {
  id: "d1",
  workspace_id: "w1",
  title: "Virtual memory",
  revision: 3,
  created_at: "2026-12-15T10:00:00Z",
  updated_at: "2026-12-16T10:00:00Z",
  blocks: [{ id: "b1", type: "text", markdown: "# Paging\n\nPages map to *frames*." }],
};

const SOURCES = [
  { id: "s1", title: "Lecture 7 slides", kind: "pdf", chunk_count: 12 },
  { id: "s2", title: "Textbook ch. 9", kind: "text", chunk_count: 30 },
];

const STREAM = "*/api/backend/docs/d1/ask/stream";

function serveSources(sources = SOURCES) {
  server.use(http.get("*/api/backend/workspaces/w1/stacks", () => HttpResponse.json(sources)));
}

/** Answers each request with the next body (the last one repeats); records what was sent. */
function serveStream(...bodies: (string | (() => Response))[]) {
  const sent: AskRequest[] = [];
  const queue = bodies.length ? bodies : [askEvents()];
  server.use(
    http.post(STREAM, async ({ request }) => {
      sent.push((await request.json()) as AskRequest);
      const body = queue[Math.min(sent.length - 1, queue.length - 1)];
      if (typeof body === "function") return body();
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
  );
  return sent;
}

/** A stream the test feeds by hand. */
function manualStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  server.use(
    http.post(
      STREAM,
      () => new HttpResponse(stream, { headers: { "content-type": "text/event-stream" } }),
    ),
  );
  return {
    send: (text: string) => act(() => controller.enqueue(encoder.encode(text))),
    end: () => act(() => controller.close()),
  };
}

function Harness({ quote = null, onClose = () => {} }: { quote?: AskQuote | null; onClose?: () => void }) {
  const ask = useAsk(DOC.id);
  const { open, isOpen } = ask;
  useEffect(() => {
    open(quote);
  }, [open, quote]);
  return isOpen ? <AskPanel doc={DOC} ask={ask} onClose={onClose} /> : null;
}

function renderPanel(props: { quote?: AskQuote | null; onClose?: () => void } = {}) {
  return renderWithQuery(<Harness {...props} />);
}

const QUOTE: AskQuote = { block_id: "b1", text: "Pages map to frames." };

const field = () => screen.getByRole("textbox", { name: /question/ });
const panel = () => screen.getByRole("complementary", { name: "Ask" });
const send = () => within(panel()).getByRole("button", { name: "Ask" });

async function askQuestion(question: string) {
  await userEvent.type(await screen.findByRole("textbox", { name: /question/ }), question);
  await userEvent.click(send());
}

describe("AskPanel", () => {
  it("shows the quote, or About this doc", async () => {
    serveSources();
    const { unmount } = renderPanel({ quote: QUOTE });

    expect(await screen.findByRole("complementary", { name: "Ask" })).toHaveAttribute("id", "ask-panel");
    expect(within(panel()).getByRole("heading", { name: "Ask" })).toBeInTheDocument();
    expect(within(panel()).getByText("Pages map to frames.")).toBeInTheDocument();
    expect(field()).toHaveAccessibleName("Ask a question");
    expect(field()).toHaveAttribute("placeholder", "Ask about this text.");
    expect(screen.getByText("Temporary. Closing this thread discards it.")).toBeInTheDocument();
    expect(await screen.findByText("Ask reads the sources you pick and searches the rest of Stacks.")).toBeInTheDocument();
    unmount();

    renderPanel({ quote: null });
    expect(await screen.findByText("About this doc")).toBeInTheDocument();
    expect(field()).toHaveAttribute("placeholder", "Ask about this doc.");
  });

  it("cuts a long quote at 280 characters", async () => {
    serveSources();
    renderPanel({ quote: { block_id: "b1", text: "x".repeat(300) } });
    expect(await screen.findByText(`${"x".repeat(280)}…`)).toBeInTheDocument();
  });

  it("takes at most the API's 4,000 characters in a question", async () => {
    serveSources();
    renderPanel();
    await userEvent.click(await screen.findByRole("textbox", { name: /question/ }));
    await userEvent.paste("x".repeat(4001));
    expect(field()).toHaveValue("x".repeat(4000));
  });

  it("focuses the question when it opens", async () => {
    serveSources();
    renderPanel();
    await waitFor(() => expect(field()).toHaveFocus());
  });

  it("sends on Ctrl+Enter and on Ask", async () => {
    serveSources();
    const sent = serveStream();
    const user = userEvent.setup();
    renderPanel({ quote: QUOTE });
    await user.click(await screen.findByRole("button", { name: /Textbook ch\. 9/ }));

    await user.click(field());
    await user.keyboard("What's a frame?{Enter}Briefly");
    expect(sent).toHaveLength(0);
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      question: "What's a frame?\nBriefly",
      quote: QUOTE,
      source_ids: ["s2"],
      history: [],
    });
    await waitFor(() => expect(field()).toHaveValue(""));

    await user.type(field(), "And a page?");
    await user.click(send());
    await waitFor(() => expect(sent).toHaveLength(2));
  });

  it("shows the answer as it streams, then with numbered citations", async () => {
    serveSources();
    const stream = manualStream();
    renderPanel();
    await askQuestion("What's a page?");

    stream.send(sseEvent("progress", { step: "reading" }));
    expect(await within(panel()).findByRole("status")).toHaveTextContent(
      "Reading the doc and your sources…",
    );
    stream.send(sseEvent("progress", { step: "writing" }));
    stream.send(sseEvent("text", { text: "A page is " }));
    stream.send(sseEvent("text", { text: "a block." }));
    expect(await screen.findByText("A page is a block.")).toBeInTheDocument();
    expect(within(panel()).getByRole("status")).toHaveTextContent("Writing…");
    expect(send()).toBeDisabled();

    stream.send(sseEvent("done", ASK_ANSWER));
    stream.end();
    expect(await screen.findByText("A page is a fixed-size block of virtual memory.")).toBeInTheDocument();
    expect(screen.queryByText("A page is a block.")).not.toBeInTheDocument();
    // Segment 1 cites [0], segment 2 cites [1, 0]: numbered by first appearance.
    const citations = within(panel()).getAllByRole("button", { name: /^Source \d/ });
    expect(citations.map((c) => c.getAttribute("aria-label"))).toEqual([
      "Source 1: Lecture 7 slides",
      "Source 2: Textbook ch. 9",
      "Source 1: Lecture 7 slides",
    ]);
    expect(within(panel()).getByRole("status")).toBeEmptyDOMElement();
  });

  it("citation numbers continue across follow-ups", async () => {
    serveSources();
    const second: AskAnswer = {
      segments: [{ text: "Frames hold pages.", citations: [0, 1] }],
      citations: [
        { ...ASK_ANSWER.citations[1] },
        {
          source_id: "s1",
          source_title: "Lecture 7 slides",
          chunk_ids: ["c5"],
          start: 900,
          end: 1000,
          excerpt: "Frames are physical.",
        },
      ],
      model: "claude-opus-5-5",
    };
    serveStream(askEvents(), askEvents(second, []));
    renderPanel();
    await askQuestion("What's a page?");
    await screen.findByText("A page is a fixed-size block of virtual memory.");
    await askQuestion("And a frame?");
    await screen.findByText("Frames hold pages.");

    const labels = within(panel())
      .getAllByRole("button", { name: /^Source \d/ })
      .map((c) => c.getAttribute("aria-label"));
    // The textbook passage is 2 already; the new slides passage is 3.
    expect(labels.slice(3)).toEqual(["Source 2: Textbook ch. 9", "Source 3: Lecture 7 slides"]);
  });

  it("a follow-up sends the earlier turns as history", async () => {
    serveSources();
    const sent = serveStream();
    renderPanel({ quote: QUOTE });
    await askQuestion("What's a page?");
    await screen.findByText("A page is a fixed-size block of virtual memory.");
    expect(field()).toHaveAccessibleName("Follow-up question");
    expect(field()).toHaveAttribute("placeholder", "Ask a follow-up question.");

    await askQuestion("And the TLB?");
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual({
      question: "And the TLB?",
      quote: QUOTE,
      source_ids: [],
      history: [
        {
          question: "What's a page?",
          answer: ASK_ANSWER.segments.map((s) => s.text).join(""),
        },
      ],
    });
  });

  it("sends at most the last 10 turns as history", async () => {
    serveSources();
    const sent = serveStream(askEvents({ ...ASK_ANSWER, segments: [{ text: "Ok.", citations: [] }] }, []));
    renderPanel();
    for (let i = 1; i <= 11; i++) {
      await askQuestion(`Q${i}`);
      await waitFor(() => expect(within(panel()).getAllByText("Ok.")).toHaveLength(i));
    }
    await askQuestion("Q12");
    await waitFor(() => expect(sent).toHaveLength(12));
    expect(sent[11].history.map((t) => t.question)).toEqual(
      Array.from({ length: 10 }, (_, i) => `Q${i + 2}`),
    );
  });

  it("history skips empty answers and cuts long ones to the API's 20,000 characters", async () => {
    serveSources();
    const long = "é".repeat(20_005);
    const sent = serveStream(
      askEvents({ segments: [], citations: [], model: "m" }, []),
      askEvents({ segments: [{ text: long, citations: [] }], citations: [], model: "m" }, []),
      askEvents(),
    );
    renderPanel();
    await askQuestion("Q1");
    await waitFor(() => expect(send()).toBeDisabled());
    await waitFor(() => expect(field()).toHaveValue(""));
    await askQuestion("Q2");
    await waitFor(() => expect(field()).toHaveValue(""));
    await askQuestion("Q3");
    await waitFor(() => expect(sent).toHaveLength(3));

    expect(sent[1].history).toEqual([]);
    expect(sent[2].history).toEqual([{ question: "Q2", answer: "é".repeat(20_000) }]);
  });

  it("history skips answers that are only whitespace, which the API refuses", async () => {
    serveSources();
    const sent = serveStream(
      askEvents({ segments: [{ text: " \n ", citations: [] }], citations: [], model: "m" }, []),
      askEvents(),
    );
    renderPanel();
    await askQuestion("Q1");
    await waitFor(() => expect(field()).toHaveValue(""));
    await askQuestion("Q2");
    await waitFor(() => expect(sent).toHaveLength(2));

    expect(sent[1].history).toEqual([]);
  });

  it("says when an answer has no citations, whatever was picked", async () => {
    serveSources();
    serveStream(askEvents({ segments: [{ text: "From the doc alone.", citations: [] }], citations: [], model: "m" }, []));
    renderPanel();
    await userEvent.click(await screen.findByRole("button", { name: /Lecture 7 slides/ }));
    await askQuestion("What's a page?");
    expect(await screen.findByText("This answer cites no sources.")).toBeInTheDocument();
  });

  it("doesn't say so when an answer found sources by search, with nothing picked", async () => {
    serveSources();
    serveStream();
    renderPanel();
    await askQuestion("What's a page?");
    await screen.findByText("A page is a fixed-size block of virtual memory.");
    expect(screen.queryByText("This answer cites no sources.")).not.toBeInTheDocument();
  });

  it("keeps the question when asking fails and drops the partial answer", async () => {
    serveSources();
    serveStream(
      sseEvent("progress", { step: "writing" }) +
        sseEvent("text", { text: "Half an answ" }) +
        sseEvent("error", { detail: "Claude is busy right now. Try again in a minute." }),
    );
    renderPanel();
    await askQuestion("What's a page?");

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Claude is busy right now. Try again in a minute.",
    );
    expect(screen.queryByText("Half an answ")).not.toBeInTheDocument();
    expect(field()).toHaveValue("What's a page?");
    // The failed turn is gone, so it isn't sent as history either.
    expect(field()).toHaveAccessibleName("Ask a question");
  });

  it("no-key error links to settings", async () => {
    serveSources();
    serveStream(() =>
      HttpResponse.json({ detail: "Add your Claude API key in settings to use AI." }, { status: 409 }),
    );
    renderPanel();
    await askQuestion("What's a page?");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Add your Claude API key in settings to use AI.");
    expect(within(alert).getByRole("link", { name: "Open settings" })).toHaveAttribute(
      "href",
      "/settings",
    );
  });

  it("a quote that's gone offers Reload doc", async () => {
    serveSources();
    const detail =
      "The text you selected isn't in this doc any more. Reload the doc, then select it again.";
    serveStream(() => HttpResponse.json({ detail }, { status: 409 }));
    const onReload = vi.fn();
    renderWithQuery(<ReloadHarness onReload={onReload} />);
    await askQuestion("What's this?");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(detail);
    await userEvent.click(within(alert).getByRole("button", { name: "Reload doc" }));
    expect(onReload).toHaveBeenCalled();
  });

  it("401 shows sign in again", async () => {
    serveSources();
    serveStream(() => HttpResponse.json({ detail: "Not signed in" }, { status: 401 }));
    renderPanel();
    await askQuestion("What's a page?");
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended. Sign in again to use Ask.");
    expect(within(alert).getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fdocs%2Fd1",
    );
  });

  it("lost connection copy", async () => {
    serveSources();
    serveStream(sseEvent("progress", { step: "reading" }));
    renderPanel();
    await askQuestion("What's a page?");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Ask lost its connection before it finished. Try again.",
    );
  });

  it("other failures say Ask couldn't answer", async () => {
    serveSources();
    serveStream(() => new HttpResponse("nope", { status: 500 }));
    renderPanel();
    await askQuestion("What's a page?");
    expect(await screen.findByRole("alert")).toHaveTextContent("Ask couldn't answer. Try again.");
  });

  it("drops picks that are gone when a source isn't found", async () => {
    let sources = SOURCES;
    server.use(http.get("*/api/backend/workspaces/w1/stacks", () => HttpResponse.json(sources)));
    const sent = serveStream(
      () => HttpResponse.json({ detail: "Source not found" }, { status: 404 }),
      askEvents(),
    );
    renderPanel();
    await userEvent.click(await screen.findByRole("button", { name: /Lecture 7 slides/ }));
    await userEvent.click(screen.getByRole("button", { name: /Textbook ch\. 9/ }));
    sources = [SOURCES[1]];
    await askQuestion("What's a page?");
    expect(await screen.findByRole("alert")).toHaveTextContent("Source not found");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Lecture 7 slides/ })).not.toBeInTheDocument(),
    );

    await userEvent.click(send());
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].source_ids).toEqual(["s2"]);
  });

  it("answer text is shown as text", async () => {
    serveSources();
    const html = '<img src=x onerror="alert(1)">';
    serveStream(
      askEvents(
        {
          segments: [{ text: html, citations: [0] }],
          citations: [{ ...ASK_ANSWER.citations[0], excerpt: html }],
          model: "m",
        },
        [html],
      ),
    );
    renderPanel();
    await askQuestion(html);
    expect(await within(panel()).findAllByText(html)).not.toHaveLength(0);
    expect(panel().querySelector("img")).toBeNull();
  });

  it("Ask is disabled while running or blank", async () => {
    serveSources();
    manualStream();
    renderPanel();
    await screen.findByRole("textbox", { name: /question/ });
    expect(send()).toBeDisabled();
    await userEvent.type(field(), "   ");
    expect(send()).toBeDisabled();
    await userEvent.type(field(), "Why?");
    expect(send()).toBeEnabled();
    await userEvent.click(send());
    await waitFor(() => expect(send()).toBeDisabled());
    // Ctrl+Enter sends nothing more while it runs.
    await userEvent.type(field(), " Again{Control>}{Enter}{/Control}");
    expect(send()).toBeDisabled();
  });

  it("Close and Escape ask to close", async () => {
    serveSources();
    const onClose = vi.fn();
    renderPanel({ onClose });
    await userEvent.click(await screen.findByRole("button", { name: "Close Ask" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    field().focus();
    await userEvent.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

function ReloadHarness({ onReload }: { onReload: () => void }) {
  const ask = useAsk(DOC.id);
  const { open, isOpen } = ask;
  useEffect(() => {
    open(QUOTE);
  }, [open]);
  return isOpen ? <AskPanel doc={DOC} ask={ask} onClose={() => {}} onReloadDoc={onReload} /> : null;
}

const PROMOTE = "*/api/backend/docs/d1/ask/promote";

function PromoteHarness({ quote = QUOTE, onReload }: { quote?: AskQuote | null; onReload?: () => void }) {
  const ask = useAsk(DOC.id);
  const promote = usePromote(DOC.id);
  const { open, isOpen } = ask;
  useEffect(() => {
    open(quote);
  }, [open, quote]);
  if (!isOpen) return null;
  return (
    <AskPanel
      doc={DOC}
      ask={ask}
      onClose={() => {}}
      onReloadDoc={onReload}
      promote={{
        onPromote: (index) => {
          const turn = ask.turns[index];
          if (turn?.answer) void promote.promote(index, { question: turn.question, answer: turn.answer }, ask.quote);
        },
        pendingIndex: promote.pendingIndex,
        failed: promote.failed,
        disabled: false,
      }}
    />
  );
}

/** A promote route the test answers by hand; records what was sent. */
function holdPromote() {
  const sent: unknown[] = [];
  let release!: (response: Response) => void;
  server.use(
    http.post(PROMOTE, async ({ request }) => {
      sent.push(await request.json());
      return new Promise<Response>((resolve) => (release = resolve));
    }),
  );
  return { sent, release: (response: Response) => act(() => release(response)) };
}

function servePromoteError(status: number, detail?: string) {
  server.use(
    http.post(PROMOTE, () =>
      detail === undefined ? new HttpResponse(null, { status }) : HttpResponse.json({ detail }, { status }),
    ),
  );
}

describe("AskPanel Promote", () => {
  it("each finished answer offers Promote answer {n}", async () => {
    serveSources();
    serveStream(askEvents(), askEvents());
    renderWithQuery(<PromoteHarness />);

    await askQuestion("What's a page?");
    const first = await screen.findByRole("button", { name: "Promote answer 1" });
    expect(first).toHaveTextContent(/^Promote/);
    await askQuestion("And the TLB?");

    expect(await screen.findByRole("button", { name: "Promote answer 2" })).toBeEnabled();
    expect(first).toBeEnabled();
  });

  it("no Promote while an answer streams, and the others are disabled", async () => {
    serveSources();
    serveStream(askEvents());
    renderWithQuery(<PromoteHarness />);
    await askQuestion("What's a page?");
    const first = await screen.findByRole("button", { name: "Promote answer 1" });

    const stream = manualStream();
    await askQuestion("And the TLB?");
    await stream.send(sseEvent("text", { text: "Half an ans" }));

    expect(await screen.findByText("Half an ans")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Promote answer 2" })).not.toBeInTheDocument();
    expect(first).toBeDisabled();
  });

  it("reads Promoting… while sent, and the others are disabled", async () => {
    serveSources();
    serveStream(askEvents(), askEvents());
    const held = holdPromote();
    renderWithQuery(<PromoteHarness />);
    await askQuestion("What's a page?");
    await askQuestion("And the TLB?");

    await userEvent.click(await screen.findByRole("button", { name: "Promote answer 2" }));

    const pending = await screen.findByRole("button", { name: "Promoting… answer 2" });
    expect(pending).toHaveTextContent(/^Promoting…/);
    expect(pending).toBeDisabled();
    expect(screen.getByRole("button", { name: "Promote answer 1" })).toBeDisabled();
    expect(held.sent).toEqual([
      {
        question: "And the TLB?",
        answer:
          "A page is a fixed-size block of virtual memory. The TLB caches recent translations." +
          " That's all the sources say.",
        citations: [
          { source_id: "s1", chunk_ids: ["c1", "c2"] },
          { source_id: "s2", chunk_ids: ["c9"] },
        ],
        after_block_id: "b1",
        model: ASK_ANSWER.model,
      },
    ]);
  });

  it("asks nothing while an answer is being promoted", async () => {
    // A promote that lands closes the thread, which would discard a new question.
    serveSources();
    const asked = serveStream(askEvents());
    holdPromote();
    renderWithQuery(<PromoteHarness />);
    await askQuestion("What's a page?");
    await userEvent.click(await screen.findByRole("button", { name: "Promote answer 1" }));
    await screen.findByRole("button", { name: "Promoting… answer 1" });

    const field = screen.getByRole("textbox", { name: /question/ });
    await userEvent.type(field, "And the TLB?");
    expect(send()).toBeDisabled();
    await userEvent.type(field, "{Control>}{Enter}{/Control}");

    expect(asked).toHaveLength(1);
    expect(field).toHaveValue("And the TLB?");
  });

  it("a failed promote shows the server's message under that answer, with Reload doc when the text is gone", async () => {
    serveSources();
    serveStream(askEvents(), askEvents());
    const detail =
      "The text this answer was about isn't in this doc any more. Reload the doc, then ask again.";
    servePromoteError(409, detail);
    const onReload = vi.fn();
    renderWithQuery(<PromoteHarness onReload={onReload} />);
    await askQuestion("What's a page?");
    await askQuestion("And the TLB?");

    await userEvent.click(await screen.findByRole("button", { name: "Promote answer 1" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(detail);
    // Under answer 1's button, before answer 2's.
    const second = screen.getByRole("button", { name: "Promote answer 2" });
    expect(alert.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await userEvent.click(within(alert).getByRole("button", { name: "Reload doc" }));
    expect(onReload).toHaveBeenCalledOnce();
  });

  it("other failures keep their copy", async () => {
    serveSources();
    serveStream(askEvents());
    servePromoteError(500);
    renderWithQuery(<PromoteHarness />);
    await askQuestion("What's a page?");

    await userEvent.click(await screen.findByRole("button", { name: "Promote answer 1" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't promote this answer. Try again.");

    server.use(http.post(PROMOTE, () => HttpResponse.error()));
    await userEvent.click(screen.getByRole("button", { name: "Promote answer 1" }));
    await waitFor(() =>
      expect(screen.getByRole("alert")).toHaveTextContent(
        "Couldn't promote this answer. Check your connection and try again.",
      ),
    );
  });

  it("a signed-out promote asks to sign in again", async () => {
    serveSources();
    serveStream(askEvents());
    servePromoteError(401, "Not signed in");
    renderWithQuery(<PromoteHarness />);
    await askQuestion("What's a page?");

    await userEvent.click(await screen.findByRole("button", { name: "Promote answer 1" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended. Sign in again to promote this answer.");
    expect(within(alert).getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      expect.stringContaining("/sign-in?callbackURL="),
    );
  });

  it("an answer over 20,000 code points says it's too long to promote", async () => {
    serveSources();
    // 20,001 code points, but 40,002 UTF-16 units: counted as code points.
    const long: AskAnswer = { ...ASK_ANSWER, segments: [{ text: "😀".repeat(20_001), citations: [] }] };
    const fits: AskAnswer = { ...ASK_ANSWER, segments: [{ text: "😀".repeat(20_000), citations: [] }] };
    serveStream(askEvents(long, []), askEvents(fits, []));
    renderWithQuery(<PromoteHarness />);

    await askQuestion("Say a lot");
    expect(await screen.findByText("This answer is too long to promote.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Promote answer 1" })).not.toBeInTheDocument();

    await askQuestion("A bit less");
    expect(await screen.findByRole("button", { name: "Promote answer 2" })).toBeInTheDocument();
  });

  it("without the promote prop the panel is as before", async () => {
    serveSources();
    serveStream();
    renderPanel();
    await askQuestion("What's a page?");

    expect(await screen.findByText(/A page is a fixed-size block of virtual memory/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Promote/ })).not.toBeInTheDocument();
  });
});
