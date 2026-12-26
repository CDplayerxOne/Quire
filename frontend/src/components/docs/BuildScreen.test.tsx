import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useRouter } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BUILT_DOC, buildEvents, sse } from "@/test/build-fixtures";
import { createLinkRouter } from "@/test/link-router";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import { BUILD_LEAVE_MESSAGE, BuildScreen } from "./BuildScreen";
import { docKey, docsKey } from "./docs-api";

vi.mock("next/navigation", () => ({ useRouter: vi.fn() }));

const push = vi.fn();
const replace = vi.fn();

beforeEach(() => {
  push.mockReset();
  replace.mockReset();
  vi.mocked(useRouter).mockReturnValue({ push, replace } as unknown as ReturnType<
    typeof useRouter
  >);
  server.use(
    http.get("*/api/backend/workspaces", () =>
      HttpResponse.json([{ id: 1, public_id: "w1", user_id: 9, name: "CS 341" }]),
    ),
    http.get("*/api/backend/workspaces/w1/stacks", () =>
      HttpResponse.json([
        { id: "s1", title: "Lecture 8: Paging", kind: "pdf", chunk_count: 12 },
        { id: "s2", title: "OSTEP ch. 18", kind: "text", chunk_count: 30 },
      ]),
    ),
  );
});

afterEach(() => {
  vi.restoreAllMocks();
});

const STREAM = "*/api/backend/workspaces/w1/docs/build/stream";
type Sent = { brief: string; title?: string; source_ids: string[] };

/** Answers the build route with `body` (events, or a whole response); records each request. */
function serveBuild(body: string | (() => Response) = buildEvents()) {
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

/** A build stream the test feeds by hand. */
function manualBuild() {
  const encoder = new TextEncoder();
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  const sent = serveBuild(
    () => new HttpResponse(stream, { headers: { "content-type": "text/event-stream" } }),
  );
  return {
    sent,
    send: (text: string) => act(() => controller.enqueue(encoder.encode(text))),
    end: () => act(() => controller.close()),
  };
}

function renderScreen() {
  const link = createLinkRouter();
  const Wrapper = link.wrapper;
  const result = renderWithQuery(
    <Wrapper>
      <BuildScreen workspaceId="w1" accountName="Sam" />
    </Wrapper>,
  );
  return { ...result, linkPush: link.push };
}

const brief = () => screen.findByRole("textbox", { name: "Describe the doc" });
const buildButton = () => screen.getByRole("button", { name: "Build doc" });

async function startBuild(text = "A midterm study guide") {
  await userEvent.type(await brief(), text);
  await userEvent.click(await screen.findByRole("button", { name: /Lecture 8: Paging/ }));
  await userEvent.click(buildButton());
}

describe("BuildScreen", () => {
  it("asks what the doc should be, in the frame at New doc", async () => {
    renderScreen();

    expect(
      await screen.findByRole("heading", { level: 1, name: "What should this doc be?" }),
    ).toBeVisible();
    expect(await brief()).toHaveAccessibleDescription("Up to 4,000 characters.");
    expect(screen.getByRole("banner")).toHaveTextContent("New doc");
    expect(await screen.findByText("The build reads only the sources you pick.")).toBeVisible();
    expect(screen.getByRole("group", { name: "Build from" })).toBeVisible();
  });

  it("builds with the brief and picked sources", async () => {
    const sent = serveBuild();
    renderScreen();

    await startBuild("  A midterm study guide  ");

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]).toEqual({ brief: "  A midterm study guide  ", source_ids: ["s1"] });
  });

  it("lists sections as they start and finish", async () => {
    const stream = manualBuild();
    renderScreen();
    await startBuild();

    const status = screen.getByRole("status");
    await stream.send(sse("progress", { step: "reading" }));
    await waitFor(() => expect(status).toHaveTextContent("Reading your sources…"));
    expect(status).toHaveFocus();

    await stream.send(sse("progress", { step: "thinking" }));
    await waitFor(() => expect(status).toHaveTextContent("Thinking…"));

    // The intro has no section_start: it shows once it's written.
    await stream.send(sse("progress", { step: "writing" }));
    await waitFor(() => expect(status).toHaveTextContent("Writing…"));
    expect(screen.queryByRole("list", { name: "Sections" })).toBeNull();

    await stream.send(
      sse("section", { index: 0, heading: "", markdown: "A guide." }) +
        sse("section_start", { index: 1, heading: "CPU scheduling" }),
    );
    await waitFor(() => expect(status).toHaveTextContent("Writing CPU scheduling…"));
    const list = screen.getByRole("list", { name: "Sections" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "✓ Introduction done",
      "CPU scheduling · writing…",
    ]);
    // The check mark is decoration; the words say it's done.
    expect(within(list).getByText("✓", { exact: false })).toHaveAttribute("aria-hidden", "true");

    await stream.send(
      sse("section", { index: 1, heading: "CPU scheduling", markdown: "## CPU scheduling\n\nRR." }),
    );
    await waitFor(() =>
      expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "✓ Introduction done",
        "✓ CPU scheduling done",
      ]),
    );
    expect(status).toHaveTextContent("Writing…");
  });

  it("renders finished sections as markdown, safely", async () => {
    const stream = manualBuild();
    const { container } = renderScreen();
    await startBuild();

    await stream.send(
      sse("title", { title: "Midterm <b>guide</b>" }) +
        sse("section_start", { index: 0, heading: "Paging" }) +
        sse("section", {
          index: 0,
          heading: "Paging",
          markdown:
            "## Paging\n\n**Pages** map to frames. <script>window.hacked = 1</script><img src=x onerror=alert(1)> [link](javascript:alert(1))",
        }),
    );

    const preview = await screen.findByRole("region", { name: "Preview" });
    expect(within(preview).getByRole("heading", { level: 2 })).toHaveTextContent(
      "Midterm <b>guide</b>",
    );
    expect(within(preview).getByRole("heading", { level: 3, name: "Paging" })).toBeVisible();
    expect(within(preview).getByText("Pages").tagName).toBe("STRONG");
    expect(container.querySelector("script, img, b")).toBeNull();
    expect(within(preview).queryByRole("link")).toBeNull();
    // A section that has only started isn't shown until it's finished.
    await stream.send(sse("section_start", { index: 1, heading: "TLBs" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Writing TLBs…"));
    expect(within(preview).queryByRole("heading", { name: "TLBs" })).toBeNull();
  });

  it("opens the doc when done", async () => {
    serveBuild();
    const { queryClient } = renderScreen();
    queryClient.setQueryData(docsKey("w1"), []);

    await startBuild();

    await waitFor(() => expect(replace).toHaveBeenCalledWith("/docs/d9"));
    expect(screen.getByRole("status")).toHaveTextContent("Opening the doc…");
    expect(queryClient.getQueryData(docKey("d9"))).toEqual(BUILT_DOC);
    expect(queryClient.getQueryState(docsKey("w1"))?.isInvalidated).toBe(true);
  });

  it("keeps the brief when the build fails", async () => {
    serveBuild(
      sse("progress", { step: "reading" }) +
        sse("error", { detail: "Claude is busy right now. Try again in a minute." }),
    );
    renderScreen();
    await startBuild("A study guide");

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Claude is busy right now. Try again in a minute.");
    expect(await brief()).toHaveValue("A study guide");
    expect(screen.getByRole("button", { name: /Lecture 8: Paging/ })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    expect(buildButton()).toBeEnabled();
    expect(buildButton()).toHaveFocus();
    expect(replace).not.toHaveBeenCalled();
  });

  it("says the build couldn't finish when the error has no detail", async () => {
    serveBuild("event: error\ndata: {}\n\n");
    renderScreen();
    await startBuild();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't build this doc. Try again.",
    );
  });

  it("no-key error links to settings", async () => {
    serveBuild(() =>
      HttpResponse.json(
        { detail: "Add your Claude API key in settings to use AI." },
        { status: 409 },
      ),
    );
    renderScreen();
    await startBuild();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Add your Claude API key in settings to use AI.");
    expect(within(alert).getByRole("link", { name: "Open settings" })).toHaveAttribute(
      "href",
      "/settings",
    );
  });

  it("401 shows sign in again", async () => {
    serveBuild(() => HttpResponse.json({ detail: "Not signed in" }, { status: 401 }));
    renderScreen();
    await startBuild();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended. Sign in again to build a doc.");
    expect(within(alert).getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fdocs%2Fnew%3Fworkspace%3Dw1",
    );
  });

  it("lost connection copy", async () => {
    serveBuild(sse("progress", { step: "reading" }) + ": keep-alive\n\n");
    renderScreen();
    await startBuild();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The build lost its connection before it finished. Try again.",
    );
  });

  it("drops a section it hadn't finished when the build fails", async () => {
    serveBuild(
      sse("section", { index: 0, heading: "", markdown: "A guide." }) +
        sse("section_start", { index: 1, heading: "CPU scheduling" }),
    );
    renderScreen();
    await startBuild();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "The build lost its connection before it finished. Try again.",
    );
    // Nothing is still being written, so no section says it is.
    const list = screen.getByRole("list", { name: "Sections" });
    expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
      "✓ Introduction done",
    ]);
    expect(screen.queryByText(/writing…/)).toBeNull();
  });

  it("names a later section without heading text as untitled, not as the intro", async () => {
    // The build route sends a bare "##" section with a body as a section with
    // heading "" and no section_start; only index 0 is the intro.
    const stream = manualBuild();
    renderScreen();
    await startBuild();

    await stream.send(
      sse("section", { index: 0, heading: "", markdown: "A guide." }) +
        sse("section_start", { index: 1, heading: "Paging" }) +
        sse("section", { index: 1, heading: "Paging", markdown: "## Paging\n\nPages." }) +
        sse("section", { index: 2, heading: "", markdown: "##\n\nMore." }),
    );

    const list = await screen.findByRole("list", { name: "Sections" });
    await waitFor(() =>
      expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "✓ Introduction done",
        "✓ Paging done",
        "✓ Untitled section done",
      ]),
    );
  });

  it("clears the last build's sections and error when it starts again", async () => {
    serveBuild(
      sse("section_start", { index: 0, heading: "Old" }) +
        sse("section", { index: 0, heading: "Old", markdown: "Old." }) +
        sse("error", { detail: "Claude is busy right now. Try again in a minute." }),
    );
    renderScreen();
    await startBuild();
    expect(await screen.findByRole("alert")).toBeVisible();

    const stream = manualBuild();
    await userEvent.click(buildButton());
    await stream.send(sse("section_start", { index: 0, heading: "New" }));

    const list = await screen.findByRole("list", { name: "Sections" });
    await waitFor(() =>
      expect(within(list).getAllByRole("listitem").map((li) => li.textContent)).toEqual([
        "New · writing…",
      ]),
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Build is disabled while building or when the brief is blank", async () => {
    manualBuild();
    renderScreen();

    await brief();
    expect(buildButton()).toBeDisabled();
    await userEvent.type(await brief(), "   ");
    expect(buildButton()).toBeDisabled();
    await userEvent.type(await brief(), "A guide");
    expect(buildButton()).toBeEnabled();

    await userEvent.click(buildButton());
    await waitFor(() => expect(buildButton()).toBeDisabled());
    expect(await brief()).toBeDisabled();
    expect(screen.getByRole("button", { name: /Lecture 8: Paging/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "start from a blank page" })).toBeDisabled();
  });

  it("start from a blank page creates a blank doc", async () => {
    let body: unknown;
    server.use(
      http.post("*/api/backend/workspaces/w1/docs", async ({ request }) => {
        body = await request.json();
        return HttpResponse.json({ ...BUILT_DOC, id: "d2", title: "Untitled doc" });
      }),
    );
    renderScreen();

    await userEvent.click(await screen.findByRole("button", { name: "start from a blank page" }));

    await waitFor(() => expect(push).toHaveBeenCalledWith("/docs/d2?edit=1"));
    expect(body).toEqual({ title: "Untitled doc", blocks: [{ type: "text", markdown: "" }] });
  });

  it("asks before leaving mid-build", async () => {
    const stream = manualBuild();
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const { linkPush } = renderScreen();
    await startBuild();
    await stream.send(sse("progress", { step: "reading" }));

    // The rail's links ask first; saying no stays on the page.
    await userEvent.click(screen.getByRole("link", { name: "Docs" }));
    expect(confirm).toHaveBeenCalledWith(BUILD_LEAVE_MESSAGE);
    expect(linkPush).not.toHaveBeenCalled();

    // So does New doc.
    confirm.mockClear();
    await userEvent.click(screen.getByRole("button", { name: "New doc" }));
    expect(confirm).toHaveBeenCalledWith(BUILD_LEAVE_MESSAGE);

    // Closing or reloading the tab gets the browser's warning.
    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(true);

    // Saying yes leaves.
    confirm.mockReturnValue(true);
    await userEvent.click(screen.getByRole("link", { name: "Docs" }));
    expect(linkPush).toHaveBeenCalledTimes(1);
  });

  it("doesn't ask before leaving when nothing is building", async () => {
    const confirm = vi.spyOn(window, "confirm");
    const { linkPush } = renderScreen();
    await brief();

    await userEvent.click(screen.getByRole("link", { name: "Docs" }));
    expect(confirm).not.toHaveBeenCalled();
    expect(linkPush).toHaveBeenCalledTimes(1);

    const unload = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(unload);
    expect(unload.defaultPrevented).toBe(false);
  });

  it("phones get a message instead of the form", async () => {
    renderScreen();
    // CSS hides one or the other by width; the e2e phone project checks which.
    const phone = await screen.findByText("Build a doc on a larger screen.");
    expect(within(phone).getByRole("link", { name: "Back to Docs" })).toHaveAttribute(
      "href",
      "/docs?workspace=w1",
    );
  });
});
