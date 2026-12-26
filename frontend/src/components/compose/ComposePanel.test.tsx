import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";

import type { Doc } from "@/components/docs/docs-api";
import { COMPOSE_RESULT, composeEvents, sseEvent } from "@/test/compose-fixtures";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import type { ComposeResult } from "./compose-api";
import { ComposePanel } from "./ComposePanel";
import { useCompose } from "./use-compose";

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

const STREAM = "*/api/backend/docs/d1/compose/stream";

function serveSources(sources = SOURCES) {
  server.use(http.get("*/api/backend/workspaces/w1/stacks", () => HttpResponse.json(sources)));
}

type Sent = { prompt: string; source_ids: string[]; session_id?: string | null };

/** Answers the stream route with `body` (a whole SSE body or a Response); records each request. */
function serveStream(body: string | (() => Response) = composeEvents()) {
  const sent: Sent[] = [];
  server.use(
    http.post(STREAM, async ({ request }) => {
      sent.push((await request.json()) as Sent);
      if (typeof body === "function") return body();
      return new HttpResponse(body, { headers: { "content-type": "text/event-stream" } });
    }),
  );
  return sent;
}

/** A stream the test feeds by hand; `sent` records each request. */
function manualStream() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const sent: Sent[] = [];
  server.use(
    http.post(STREAM, async ({ request }) => {
      sent.push((await request.json()) as Sent);
      return new HttpResponse(stream, { headers: { "content-type": "text/event-stream" } });
    }),
  );
  return {
    sent,
    send: (text: string) => act(() => controller.enqueue(encoder.encode(text))),
    end: () => act(() => controller.close()),
  };
}

function Harness({
  onClose = () => {},
  initialPrompt,
  initialPicked,
}: {
  onClose?: () => void;
  initialPrompt?: string;
  initialPicked?: string[];
}) {
  const compose = useCompose(DOC.id);
  return (
    <ComposePanel
      doc={DOC}
      compose={compose}
      onClose={onClose}
      initialPrompt={initialPrompt}
      initialPicked={initialPicked}
    />
  );
}

function renderPanel(onClose?: () => void) {
  return renderWithQuery(<Harness onClose={onClose} />);
}

function prompt() {
  return screen.getByRole("textbox", { name: "Message Compose" });
}

describe("ComposePanel", () => {
  it("is a labelled region with the doc and its picked sources as context", async () => {
    serveSources();
    renderPanel();

    const panel = screen.getByRole("complementary", { name: "Compose" });
    expect(panel).toHaveAttribute("id", "compose-panel");
    expect(within(panel).getByRole("heading", { name: "Compose" })).toBeInTheDocument();
    expect(within(panel).getByText("Open doc: Virtual memory")).toBeInTheDocument();
    expect(within(panel).getByText("Stacks: no sources")).toBeInTheDocument();
    expect(prompt()).toHaveAttribute(
      "placeholder",
      "Ask Compose to write or restructure this doc.",
    );
    expect(
      screen.getByText(
        "This session ends when you close it. Accepted changes save this prompt in version history.",
      ),
    ).toBeInTheDocument();

    await userEvent.click(await screen.findByRole("button", { name: /Lecture 7 slides/ }));
    expect(within(panel).getByText("Stacks: 1 source")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Textbook ch\. 9/ }));
    expect(within(panel).getByText("Stacks: 2 sources")).toBeInTheDocument();
  });

  it("focuses the prompt when it opens", () => {
    serveSources();
    renderPanel();
    expect(prompt()).toHaveFocus();
  });

  it("starts with the given prompt and picks, focused with the caret at the end", async () => {
    serveSources();
    const text = "Update the block that starts “Swapping.” so it matches “Textbook ch. 9” as it is now.";
    renderWithQuery(<Harness initialPrompt={text} initialPicked={["s2"]} />);
    const box = prompt() as HTMLTextAreaElement;
    expect(box).toHaveValue(text);
    expect(box).toHaveFocus();
    expect(box.selectionStart).toBe(text.length);
    expect(box.selectionEnd).toBe(text.length);
    expect(screen.getByText("Stacks: 1 source")).toBeInTheDocument();
    expect(await screen.findByRole("button", { name: /Textbook ch\. 9/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(screen.getByRole("button", { name: /Lecture 7 slides/ })).toHaveAttribute(
      "aria-pressed",
      "false",
    );
  });

  it("Send sends the prefilled prompt and those source_ids", async () => {
    serveSources();
    const sent = serveStream();
    renderWithQuery(<Harness initialPrompt="Update it." initialPicked={["s2", "s1"]} />);
    await userEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ prompt: "Update it.", source_ids: ["s2", "s1"], session_id: null });
  });

  it("sends the prompt with the picked sources on Ctrl+Enter and on Send", async () => {
    serveSources();
    const sent = serveStream();
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole("button", { name: /Textbook ch\. 9/ }));

    await user.click(prompt());
    await user.keyboard("Add a summary{Enter}at the end");
    // Enter alone is a newline, not a send.
    expect(sent).toHaveLength(0);
    expect(prompt()).toHaveValue("Add a summary\nat the end");
    await user.keyboard("{Control>}{Enter}{/Control}");
    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({
      prompt: "Add a summary\nat the end",
      source_ids: ["s2"],
      session_id: null,
    });
    await waitFor(() => expect(prompt()).toHaveValue(""));

    await user.type(prompt(), "And a title");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].prompt).toBe("And a title");
    // The picks stay for the next prompt.
    expect(sent[1].source_ids).toEqual(["s2"]);
  });

  it("sends on Cmd+Enter too", async () => {
    serveSources();
    const sent = serveStream();
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Hi");
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    await waitFor(() => expect(sent).toHaveLength(1));
  });

  it("shows each progress step as a status", async () => {
    serveSources();
    const stream = manualStream();
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Add a summary");
    await user.click(screen.getByRole("button", { name: "Send" }));

    const status = () => screen.getByRole("status");
    await waitFor(() => expect(status()).toHaveTextContent("Reading the doc and your sources…"));
    stream.send(sseEvent("progress", { step: "reading" }));
    stream.send(sseEvent("progress", { step: "thinking" }));
    await waitFor(() => expect(status()).toHaveTextContent("Thinking…"));
    stream.send(sseEvent("progress", { step: "writing", changes: 0 }));
    await waitFor(() => expect(status()).toHaveTextContent("Writing changes…"));
    stream.send(sseEvent("progress", { step: "writing", changes: 2 }));
    await waitFor(() => expect(status()).toHaveTextContent("Writing change 2…"));
    // The prompt shows in the conversation while it runs.
    expect(screen.getByText("Add a summary", { selector: "p" })).toBeInTheDocument();

    stream.send(sseEvent("done", COMPOSE_RESULT));
    stream.end();
    await waitFor(() => expect(status()).toHaveTextContent(""));
  });

  it("shows the prompt, Claude's message and the proposed changes' summaries", async () => {
    serveSources();
    serveStream();
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Add a summary");
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(
      await screen.findByText("I've proposed two changes. Nothing changes until you accept them."),
    ).toBeInTheDocument();
    expect(screen.getByText("Add a summary", { selector: "p" })).toBeInTheDocument();
    const list = screen.getByRole("list", { name: "Proposed changes" });
    const items = within(list).getAllByRole("listitem");
    expect(items).toHaveLength(2);
    expect(items[0]).toHaveTextContent("1.");
    expect(items[0]).toHaveTextContent("Define a page frame where it's first used.");
    expect(items[0]).toHaveTextContent("Edit text");
    expect(items[1]).toHaveTextContent("2.");
    expect(items[1]).toHaveTextContent("Add a short summary at the end.");
    expect(items[1]).toHaveTextContent("New text block");
  });

  it("says when nothing was proposed", async () => {
    serveSources();
    serveStream(
      composeEvents({ ...COMPOSE_RESULT, message: "The doc already covers this.", changes: [] }),
    );
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Add a summary");
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText("No changes proposed.")).toBeInTheDocument();
    expect(screen.getByText("The doc already covers this.")).toBeInTheDocument();
  });

  it("keeps the session id for the next prompt", async () => {
    serveSources();
    const sent = serveStream();
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "First");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByRole("list", { name: "Proposed changes" });

    await user.type(prompt(), "Second");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0].session_id).toBeNull();
    expect(sent[1].session_id).toBe("cs1");
  });

  it("keeps the prompt when sending fails", async () => {
    serveSources();
    serveStream(
      sseEvent("progress", { step: "reading" }) +
        sseEvent("error", { detail: "Claude is busy right now. Try again in a minute." }),
    );
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Add a summary");
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Claude is busy right now. Try again in a minute.",
    );
    expect(prompt()).toHaveValue("Add a summary");
    // A failed prompt isn't left in the conversation as if it had an answer.
    expect(screen.queryByText("Add a summary", { selector: "p" })).not.toBeInTheDocument();
  });

  it("says Compose couldn't finish when an error has no detail", async () => {
    serveSources();
    serveStream(() => HttpResponse.json({ detail: [{ msg: "bad" }] }, { status: 422 }));
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Compose couldn't finish. Try again.",
    );
  });

  it("shows the no-key error with a link to settings", async () => {
    serveSources();
    serveStream(() =>
      HttpResponse.json(
        { detail: "Add your Claude API key in settings to use AI." },
        { status: 409 },
      ),
    );
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Add your Claude API key in settings to use AI.");
    expect(within(alert).getByRole("link", { name: "Open settings" })).toHaveAttribute(
      "href",
      "/settings",
    );
  });

  it("shows sign in again on 401", async () => {
    serveSources();
    serveStream(() => HttpResponse.json({ detail: "Not signed in" }, { status: 401 }));
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended. Sign in again to use Compose.");
    expect(within(alert).getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fdocs%2Fd1",
    );
  });

  it("shows the lost-connection copy when the stream breaks off", async () => {
    serveSources();
    serveStream(sseEvent("progress", { step: "reading" }));
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Compose lost its connection before it finished. Try again.",
    );
  });

  it("drops picks that are gone when a source isn't found", async () => {
    let list = SOURCES;
    server.use(http.get("*/api/backend/workspaces/w1/stacks", () => HttpResponse.json(list)));
    let calls = 0;
    const sent = serveStream(() => {
      calls += 1;
      return calls === 1
        ? HttpResponse.json({ detail: "Source not found" }, { status: 404 })
        : new HttpResponse(composeEvents(), { headers: { "content-type": "text/event-stream" } });
    });
    const user = userEvent.setup();
    renderPanel();
    await user.click(await screen.findByRole("button", { name: /Lecture 7 slides/ }));
    await user.click(screen.getByRole("button", { name: /Textbook ch\. 9/ }));
    // Someone removes the first source in another tab.
    list = [SOURCES[1]];

    await user.type(prompt(), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Source not found");
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: /Lecture 7 slides/ })).not.toBeInTheDocument(),
    );
    expect(screen.getByText("Stacks: 1 source")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1].source_ids).toEqual(["s2"]);
  });

  it("renders model text as text", async () => {
    serveSources();
    const hostile = '<img src=x onerror="alert(1)"> and **bold**';
    const result: ComposeResult = {
      ...COMPOSE_RESULT,
      message: hostile,
      changes: [{ ...COMPOSE_RESULT.changes[0], summary: "<b>summary</b>" }],
    };
    serveStream(composeEvents(result));
    const user = userEvent.setup();
    const { container } = renderPanel();
    await user.type(prompt(), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));

    expect(await screen.findByText(hostile)).toBeInTheDocument();
    expect(screen.getByRole("list", { name: "Proposed changes" })).toHaveTextContent(
      "1. <b>summary</b>",
    );
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("b")).toBeNull();
  });

  it("disables Send while it runs or when the prompt is blank", async () => {
    serveSources();
    const stream = manualStream();
    const user = userEvent.setup();
    renderPanel();
    const send = screen.getByRole("button", { name: "Send" });
    expect(send).toBeDisabled();
    await user.type(prompt(), "   ");
    expect(send).toBeDisabled();
    await user.type(prompt(), "Hi");
    expect(send).toBeEnabled();

    await user.click(send);
    await waitFor(() => expect(send).toBeDisabled());
    // Ctrl+Enter doesn't send a second prompt while one runs.
    await user.type(prompt(), " more");
    await user.keyboard("{Control>}{Enter}{/Control}");
    stream.send(sseEvent("done", COMPOSE_RESULT));
    stream.end();
    await screen.findByRole("list", { name: "Proposed changes" });
    expect(stream.sent).toHaveLength(1);
  });

  it("keeps what was typed while Compose was working", async () => {
    serveSources();
    const stream = manualStream();
    const user = userEvent.setup();
    renderPanel();
    await user.type(prompt(), "Hi");
    await user.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(stream.sent).toHaveLength(1));

    await user.type(prompt(), " and then");
    stream.send(sseEvent("done", COMPOSE_RESULT));
    stream.end();
    await screen.findByRole("list", { name: "Proposed changes" });
    // Only the sent text is cleared; the next prompt being written stays.
    expect(prompt()).toHaveValue("Hi and then");
  });

  it("doesn't close on Escape while an input method is composing", () => {
    serveSources();
    const onClose = vi.fn();
    renderPanel(onClose);

    // Escape there cancels the composition, not the panel (and its prompt).
    fireEvent.keyDown(prompt(), { key: "Escape", isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(prompt(), { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("closes from its close button and from Escape", async () => {
    serveSources();
    const onClose = vi.fn();
    const user = userEvent.setup();
    renderPanel(onClose);

    await user.click(screen.getByRole("button", { name: "Close Compose" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    prompt().focus();
    await user.keyboard("{Escape}");
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
