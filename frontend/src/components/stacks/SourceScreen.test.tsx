import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http, HttpResponse } from "msw";
import { useRouter, useSearchParams } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import { SourceScreen } from "./SourceScreen";
import { sourceKey, type SourceRead } from "./stacks-api";

vi.mock("next/navigation", () => ({
  useRouter: vi.fn(),
  usePathname: () => "/stacks/s1",
  useSearchParams: vi.fn(() => new URLSearchParams()),
}));

const push = vi.fn();
const replace = vi.fn();

beforeEach(() => {
  push.mockReset();
  replace.mockReset();
  vi.mocked(useRouter).mockReturnValue({ push, replace } as unknown as ReturnType<
    typeof useRouter
  >);
});

afterEach(() => {
  vi.useRealTimers();
});

const SOURCE: SourceRead = {
  id: "s1",
  workspace_id: "w2",
  kind: "pdf",
  title: "Lecture 8: Paging",
  text: "Pages map to frames.\n\nThe TLB caches translations.",
  chunk_count: 12,
  created_at: "2026-12-20T10:00:00Z",
  updated_at: "2026-12-20T10:00:00Z",
};

function serve(source: SourceRead = SOURCE) {
  server.use(
    http.get("*/api/backend/workspaces", () =>
      HttpResponse.json([
        { id: 1, public_id: "w1", user_id: 9, name: "Course notes" },
        { id: 2, public_id: "w2", user_id: 9, name: "Operating systems" },
      ]),
    ),
    http.get("*/api/backend/stacks/s1", () => HttpResponse.json(source)),
  );
}

function renderSource() {
  return renderWithQuery(<SourceScreen sourceId="s1" accountName="Sam Lee" />);
}

describe("SourceScreen, reading", () => {
  it("shows the title, kind, chunk count and text with its line breaks", async () => {
    serve();
    renderSource();
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "Lecture 8: Paging",
    );
    expect(screen.getByText("PDF · 12 chunks")).toBeInTheDocument();
    const text = screen.getByText(/Pages map to frames\./);
    expect(text.textContent).toBe(SOURCE.text);
    expect(text).toHaveClass("whitespace-pre-wrap");
  });

  it("counts one chunk in the singular", async () => {
    serve({ ...SOURCE, kind: "text", chunk_count: 1 });
    renderSource();
    expect(await screen.findByText("Text · 1 chunk")).toBeInTheDocument();
  });

  it("shows text as text, never as markup", async () => {
    serve({ ...SOURCE, text: "<b>bold</b> **stars**" });
    renderSource();
    expect(await screen.findByText("<b>bold</b> **stars**")).toBeInTheDocument();
  });

  it("puts the source in its workspace's frame with a way back to its Stacks", async () => {
    serve();
    renderSource();
    await screen.findByRole("heading", { level: 1 });
    const banner = screen.getByRole("banner");
    expect(within(banner).getByRole("button", { name: "Operating systems" })).toBeInTheDocument();
    expect(within(banner).getByText("Stacks")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Stacks" })).toHaveAttribute(
      "href",
      "/stacks?workspace=w2",
    );
    expect(screen.getByRole("link", { name: "Stacks" })).toHaveAttribute("aria-current", "page");
  });

  it.each([
    ["indexed", "Indexed"],
    ["pending", "Indexing…"],
    ["failed", "Not indexed"],
  ] as const)("says the index status %s in words", async (status, words) => {
    serve({ ...SOURCE, index_status: status, index_error: null });
    renderSource();
    expect(await screen.findByRole("status")).toHaveTextContent(words);
  });

  it("says nothing about indexing when the server doesn't report it", async () => {
    serve();
    renderSource();
    await screen.findByRole("heading", { level: 1 });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Index again" })).not.toBeInTheDocument();
  });
});

describe("SourceScreen, indexing", () => {
  const FAILED: SourceRead = {
    ...SOURCE,
    index_status: "failed",
    index_error: "Couldn't index this source. Choose Index again in a few minutes.",
  };

  it("explains a failed index and indexes again", async () => {
    serve(FAILED);
    let posts = 0;
    server.use(
      http.post("*/api/backend/stacks/s1/index", () => {
        posts += 1;
        return HttpResponse.json({ ...SOURCE, index_status: "pending" }, { status: 202 });
      }),
    );
    renderSource();
    const status = await screen.findByRole("status");
    expect(status).toHaveTextContent("Not indexed");
    expect(status).toHaveTextContent(FAILED.index_error as string);

    await userEvent.click(screen.getByRole("button", { name: "Index again" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Indexing…"));
    expect(posts).toBe(1);
    expect(screen.queryByRole("button", { name: "Index again" })).not.toBeInTheDocument();
  });

  it("says when indexing couldn't start", async () => {
    serve(FAILED);
    server.use(
      http.post("*/api/backend/stacks/s1/index", () => HttpResponse.json({}, { status: 500 })),
    );
    renderSource();
    await userEvent.click(await screen.findByRole("button", { name: "Index again" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't start indexing. Check your connection and try again.",
    );
  });

  it("checks again while indexing and stops once it's indexed", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reads = 0;
    serve();
    server.use(
      http.get("*/api/backend/stacks/s1", () => {
        reads += 1;
        return HttpResponse.json({ ...SOURCE, index_status: reads < 3 ? "pending" : "indexed" });
      }),
    );
    renderSource();
    expect(await screen.findByRole("status")).toHaveTextContent("Indexing…");

    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(reads).toBe(2));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Indexed"));
    expect(reads).toBe(3);

    await act(() => vi.advanceTimersByTimeAsync(30_000));
    expect(reads).toBe(3);
  });

  it("stops checking after 40 tries and still says it's indexing", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reads = 0;
    serve();
    server.use(
      http.get("*/api/backend/stacks/s1", () => {
        reads += 1;
        return HttpResponse.json({ ...SOURCE, index_status: "pending" });
      }),
    );
    renderSource();
    expect(await screen.findByRole("status")).toHaveTextContent("Indexing…");
    for (let i = 0; i < 50; i++) await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(reads).toBe(41);
    expect(screen.getByRole("status")).toHaveTextContent("Indexing…");
  });

  it("counts failed checks toward the limit too", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reads = 0;
    serve();
    server.use(
      http.get("*/api/backend/stacks/s1", () => {
        reads += 1;
        return reads === 1
          ? HttpResponse.json({ ...SOURCE, index_status: "pending" })
          : HttpResponse.json({}, { status: 500 });
      }),
    );
    renderSource();
    expect(await screen.findByRole("status")).toHaveTextContent("Indexing…");
    for (let i = 0; i < 50; i++) await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(reads).toBe(41);
  });
});

describe("SourceScreen, removing", () => {
  it("asks first; Cancel sends nothing and returns focus", async () => {
    serve();
    let deletes = 0;
    server.use(
      http.delete("*/api/backend/stacks/s1", () => {
        deletes += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderSource();
    const trigger = await screen.findByRole("button", { name: "Remove from Stacks" });
    await userEvent.click(trigger);

    // Focus lands on Cancel, so the question has to be the name of the group it's in.
    const question = screen.getByRole("group", {
      name: "Remove “Lecture 8: Paging” from Stacks? This can't be undone.",
    });
    const cancel = within(question).getByRole("button", { name: "Cancel" });
    expect(cancel).toHaveFocus();
    await userEvent.click(cancel);

    expect(screen.queryByText(/This can't be undone/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Remove from Stacks" })).toHaveFocus();
    expect(deletes).toBe(0);
  });

  it.each([204, 404])(
    "removes the source and returns to the workspace's Stacks (%i)",
    async (answer) => {
      serve();
      let deletes = 0;
      server.use(
        http.delete("*/api/backend/stacks/s1", () => {
          deletes += 1;
          return answer === 204
            ? new HttpResponse(null, { status: 204 })
            : HttpResponse.json({ detail: "Source not found" }, { status: 404 });
        }),
      );
      const { queryClient } = renderSource();
      queryClient.setQueryData(["stacks", "w2"], [{ id: "s1" }]);
      await userEvent.click(await screen.findByRole("button", { name: "Remove from Stacks" }));
      const confirm = screen.getAllByRole("button", { name: "Remove from Stacks" });
      await userEvent.click(confirm[confirm.length - 1]);

      await waitFor(() => expect(replace).toHaveBeenCalledWith("/stacks?workspace=w2"));
      expect(deletes).toBe(1);
      expect(queryClient.getQueryState(["stacks", "w2"])?.isInvalidated).toBe(true);
      expect(queryClient.getQueryData(sourceKey("s1"))).toBeUndefined();
      // Until the list opens, the page says what happened rather than "Loading source…".
      expect(screen.getByRole("status")).toHaveTextContent("Removed from Stacks.");
      expect(screen.queryByText("Loading source…")).not.toBeInTheDocument();
      expect(
        within(screen.getByRole("banner")).getByRole("button", { name: "Operating systems" }),
      ).toBeInTheDocument();
    },
  );

  it("keeps the question open when removing fails", async () => {
    serve();
    server.use(
      http.delete("*/api/backend/stacks/s1", () => HttpResponse.json({}, { status: 500 })),
    );
    renderSource();
    await userEvent.click(await screen.findByRole("button", { name: "Remove from Stacks" }));
    const confirm = screen.getAllByRole("button", { name: "Remove from Stacks" });
    await userEvent.click(confirm[confirm.length - 1]);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't remove this source. Check your connection and try again.",
    );
    expect(screen.getByText(/This can't be undone/)).toBeInTheDocument();
    expect(replace).not.toHaveBeenCalled();
  });

  it("offers to sign in again when the session ended while removing", async () => {
    serve();
    server.use(
      http.delete("*/api/backend/stacks/s1", () => HttpResponse.json({}, { status: 401 })),
    );
    renderSource();
    await userEvent.click(await screen.findByRole("button", { name: "Remove from Stacks" }));
    const confirm = screen.getAllByRole("button", { name: "Remove from Stacks" });
    await userEvent.click(confirm[confirm.length - 1]);

    expect(await screen.findByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fstacks%2Fs1",
    );
  });
});

describe("SourceScreen, loading", () => {
  it("offers to sign in again when the session ended", async () => {
    serve();
    server.use(http.get("*/api/backend/stacks/s1", () => HttpResponse.json({}, { status: 401 })));
    renderSource();
    expect(await screen.findByText(/Your session ended\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fstacks%2Fs1",
    );
  });

  it.each([404, 422])("says the source isn't there (%i)", async (answer) => {
    serve();
    server.use(
      http.get("*/api/backend/stacks/s1", () => HttpResponse.json({}, { status: answer })),
    );
    renderSource();
    expect(
      await screen.findByText("This source isn't in your Stacks. It may have been removed."),
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Back to Stacks" })).toHaveAttribute(
      "href",
      "/stacks",
    );
  });

  it("explains a failed load and tries again", async () => {
    let reads = 0;
    serve();
    server.use(
      http.get("*/api/backend/stacks/s1", () =>
        ++reads === 1 ? HttpResponse.json({}, { status: 500 }) : HttpResponse.json(SOURCE),
      ),
    );
    renderSource();
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't load this source. Check your connection and try again.",
    );
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
      "Lecture 8: Paging",
    );
  });
});

describe("SourceScreen, a cited passage", () => {
  // An emoji is one code point but two UTF-16 units: offsets count code points.
  const CHUNKED: SourceRead = {
    ...SOURCE,
    text: "🙂 Pages map to frames.\n\nThe TLB caches translations. It is small.",
    chunk_count: 3,
    chunks: [
      { id: "c1", position: 0, start: 0, end: 22, content_hash: "h1" },
      { id: "c2", position: 1, start: 24, end: 52, content_hash: "h2" },
      { id: "c3", position: 2, start: 53, end: 65, content_hash: "h3" },
    ],
  };

  const scrollIntoView = vi.fn();

  beforeEach(() => {
    scrollIntoView.mockReset();
    Element.prototype.scrollIntoView = scrollIntoView;
  });

  afterEach(() => {
    vi.mocked(useSearchParams).mockImplementation(
      () => new URLSearchParams() as unknown as ReturnType<typeof useSearchParams>,
    );
  });

  function citing(chunks: string) {
    vi.mocked(useSearchParams).mockImplementation(
      () => new URLSearchParams({ chunks }) as unknown as ReturnType<typeof useSearchParams>,
    );
  }

  async function findMark() {
    await screen.findByRole("heading", { level: 1 });
    return document.getElementById("cited-passage");
  }

  it("marks and focuses the cited passage", async () => {
    citing("c2");
    serve(CHUNKED);
    renderSource();
    const mark = await findMark();
    expect(mark?.tagName).toBe("MARK");
    expect(mark).toHaveTextContent("The TLB caches translations.");
    await waitFor(() => expect(mark).toHaveFocus());
    expect(mark).toHaveAttribute("tabindex", "-1");
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: "center" }));
    // Screen readers hear where the passage starts and ends.
    const text = mark?.parentElement;
    expect(text?.textContent).toContain("Cited passage: The TLB caches translations., end of cited passage");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("the mark holds exactly the chunk text", async () => {
    citing("c1");
    serve(CHUNKED);
    renderSource();
    const mark = await findMark();
    expect(mark?.textContent).toBe("🙂 Pages map to frames.");
  });

  it("marks from the first to the last cited chunk", async () => {
    citing("c3,c2");
    serve(CHUNKED);
    renderSource();
    const mark = await findMark();
    expect(mark?.textContent).toBe("The TLB caches translations. It is small.");
  });

  it("doesn't take focus back when the page checks the source again", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let reads = 0;
    citing("c2");
    serve();
    server.use(
      http.get("*/api/backend/stacks/s1", () => {
        reads += 1;
        // Each check brings something new, so the page renders again while it's indexing.
        return HttpResponse.json({
          ...CHUNKED,
          index_status: "pending",
          updated_at: `2026-12-20T10:00:0${reads}Z`,
        });
      }),
    );
    renderSource();
    const mark = await findMark();
    await waitFor(() => expect(mark).toHaveFocus());
    const remove = screen.getByRole("button", { name: "Remove from Stacks" });
    remove.focus();

    await act(() => vi.advanceTimersByTimeAsync(3000));
    await waitFor(() => expect(reads).toBe(2));
    expect(remove).toHaveFocus();
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  });

  it("says the passage changed when a chunk is gone", async () => {
    citing("c2,gone");
    serve(CHUNKED);
    renderSource();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "This passage has changed since it was cited. Here's the source as it is now.",
    );
    expect(await findMark()).toHaveTextContent("The TLB caches translations.");
  });

  it("says so and marks nothing when no chunk is found", async () => {
    citing("gone");
    serve(CHUNKED);
    renderSource();
    expect(await screen.findByRole("status")).toHaveTextContent(
      "This passage has changed since it was cited.",
    );
    expect(await findMark()).toBeNull();
    expect(screen.getByText(/Pages map to frames\./).textContent).toBe(CHUNKED.text);
  });

  it("renders as before without chunks in the URL", async () => {
    serve(CHUNKED);
    renderSource();
    expect(await findMark()).toBeNull();
    expect(screen.getByText(/Pages map to frames\./).textContent).toBe(CHUNKED.text);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(scrollIntoView).not.toHaveBeenCalled();
  });

  it("shows the source text as text inside and around the mark", async () => {
    citing("c1");
    serve({
      ...CHUNKED,
      text: "<img src=x onerror=1> after",
      chunks: [{ id: "c1", position: 0, start: 0, end: 21, content_hash: "h" }],
    });
    renderSource();
    const mark = await findMark();
    expect(mark?.textContent).toBe("<img src=x onerror=1>");
    expect(document.querySelector("img")).toBeNull();
  });
});
