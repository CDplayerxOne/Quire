import userEvent from "@testing-library/user-event";
import { delay, http, HttpResponse } from "msw";
import { render, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import ReactQueryProvider from "@/components/providers/ReactQueryProvider";
import { server } from "@/test/msw";
import { renderWithQuery } from "@/test/render";

import { ApiKeySettings } from "./ApiKeySettings";

const ENDPOINT = "*/api/backend/me/api-keys/anthropic";
const KEY = "sk-ant-api03-secret-test-key-abcd";

const NO_KEY = { provider: "anthropic", saved: false, last_four: null, updated_at: null };
const SAVED = {
  provider: "anthropic",
  saved: true,
  last_four: "abcd",
  updated_at: "2026-12-16T12:00:00Z",
};

function withStatus(status: object) {
  server.use(http.get(ENDPOINT, () => HttpResponse.json(status)));
}

async function typeKeyAndSave(user: ReturnType<typeof userEvent.setup>) {
  await user.type(await screen.findByLabelText("Claude API key"), KEY);
  await user.click(screen.getByRole("button", { name: "Save key" }));
}

describe("ApiKeySettings", () => {
  it("shows that no key is saved, with a password field and a large Save key button", async () => {
    withStatus(NO_KEY);
    renderWithQuery(<ApiKeySettings />);

    const field = await screen.findByLabelText("Claude API key");
    expect(field).toHaveAttribute("type", "password");
    expect(field).toHaveAttribute("autocomplete", "off");
    expect(field).toHaveAttribute("spellcheck", "false");
    expect(field).toBeRequired();
    // Unnamed, so even a submit before the page's script runs can't put the key in a URL.
    expect(field).not.toHaveAttribute("name");
    const save = screen.getByRole("button", { name: "Save key" });
    expect(save).toHaveClass("h-11");
    expect(screen.queryByText(/Key ending in/)).not.toBeInTheDocument();
  });

  it("saves a key, then shows the last four, clears the field and announces Key saved", async () => {
    withStatus(NO_KEY);
    let sent: unknown;
    server.use(
      http.put(ENDPOINT, async ({ request }) => {
        sent = await request.json();
        return HttpResponse.json(SAVED);
      }),
    );
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await typeKeyAndSave(user);

    expect(await screen.findByText("Key ending in abcd")).toBeInTheDocument();
    expect(sent).toEqual({ api_key: KEY });
    expect(screen.queryByDisplayValue(KEY)).not.toBeInTheDocument();
    expect(screen.getByRole("status")).toHaveTextContent("Key saved.");
  });

  it("shows Checking key… and blocks a second submit while it waits", async () => {
    withStatus(NO_KEY);
    let puts = 0;
    server.use(
      http.put(ENDPOINT, async () => {
        puts += 1;
        await delay(100);
        return HttpResponse.json(SAVED);
      }),
    );
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await typeKeyAndSave(user);

    const checking = await screen.findByRole("button", { name: "Checking key…" });
    expect(checking).toBeDisabled();
    await user.type(screen.getByLabelText("Claude API key"), "{Enter}");
    await user.click(checking);
    expect(await screen.findByText("Key ending in abcd")).toBeInTheDocument();
    expect(puts).toBe(1);
  });

  it("shows Claude's refusal under the field, marks it invalid and focuses it", async () => {
    withStatus(NO_KEY);
    const refusal =
      "Claude didn't accept this key. Copy it again from the Claude Console and paste it here.";
    server.use(http.put(ENDPOINT, () => HttpResponse.json({ detail: refusal }, { status: 422 })));
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await typeKeyAndSave(user);

    const field = screen.getByLabelText("Claude API key");
    await waitFor(() => expect(field).toHaveAccessibleDescription(refusal));
    expect(field).toHaveAttribute("aria-invalid", "true");
    expect(field).toHaveFocus();
    expect(screen.getByRole("button", { name: "Save key" })).toBeEnabled();
  });

  it("reads Claude's refusal when Enter sent the key, by moving focus to the field again", async () => {
    withStatus(NO_KEY);
    const refusal =
      "Claude didn't accept this key. Copy it again from the Claude Console and paste it here.";
    server.use(http.put(ENDPOINT, () => HttpResponse.json({ detail: refusal }, { status: 422 })));
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);
    const field = await screen.findByLabelText("Claude API key");
    await user.type(field, KEY);
    // Field errors aren't live regions (DESIGN.md, Text fields): the focus move reads them.
    // Enter leaves focus on the field, so focusing it again must be a real move.
    const focused = vi.fn();
    field.addEventListener("focus", focused);

    await user.keyboard("{Enter}");

    await waitFor(() => expect(field).toHaveAccessibleDescription(refusal));
    await waitFor(() => expect(focused).toHaveBeenCalledTimes(1));
    expect(field).toHaveFocus();
  });

  it("shows a 503 under the button without marking the field, and focuses the button", async () => {
    withStatus(NO_KEY);
    const unreachable = "Couldn't reach Claude to check the key. Try again.";
    server.use(
      http.put(ENDPOINT, () => HttpResponse.json({ detail: unreachable }, { status: 503 })),
    );
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await typeKeyAndSave(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(unreachable);
    const field = screen.getByLabelText("Claude API key");
    expect(field).not.toHaveAttribute("aria-invalid");
    expect(field).not.toHaveAccessibleDescription();
    await waitFor(() => expect(screen.getByRole("button", { name: "Save key" })).toHaveFocus());
  });

  it("explains a network failure", async () => {
    withStatus(NO_KEY);
    server.use(http.put(ENDPOINT, () => HttpResponse.error()));
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await typeKeyAndSave(user);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't save the key. Check your connection and try again.",
    );
  });

  it("sends a signed-out person to sign in", async () => {
    withStatus(NO_KEY);
    server.use(
      http.put(ENDPOINT, () =>
        HttpResponse.json({ detail: "Your session ended. Sign in again." }, { status: 401 }),
      ),
    );
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await typeKeyAndSave(user);

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("Your session ended. Sign in again.");
    expect(within(alert).getByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fsettings",
    );
  });

  it("with a saved key, shows the last four, the save date, Replace key and Delete key", async () => {
    withStatus(SAVED);
    renderWithQuery(<ApiKeySettings />);

    expect(await screen.findByText("Key ending in abcd")).toBeInTheDocument();
    const date = screen.getByText("Dec 16, 2026");
    expect(date.tagName).toBe("TIME");
    expect(date).toHaveAttribute("datetime", SAVED.updated_at);
    expect(date.parentElement).toHaveTextContent("Saved Dec 16, 2026");
    expect(screen.getByRole("button", { name: "Replace key" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete key" })).toBeInTheDocument();
    expect(screen.queryByLabelText("Claude API key")).not.toBeInTheDocument();
  });

  it("shows the field on Replace key, and hides it again on Cancel", async () => {
    withStatus(SAVED);
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await user.click(await screen.findByRole("button", { name: "Replace key" }));
    const field = screen.getByLabelText("Claude API key");
    expect(field).toHaveFocus();
    expect(screen.getByRole("button", { name: "Save key" })).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Claude API key")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Replace key" })).toHaveFocus();
  });

  it("asks before deleting, then deletes, announces Key deleted and focuses the field", async () => {
    withStatus(SAVED);
    let deletes = 0;
    server.use(
      http.delete(ENDPOINT, () => {
        deletes += 1;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await user.click(await screen.findByRole("button", { name: "Delete key" }));
    expect(
      screen.getByText("Delete this key? Quire can't write or answer until you add another."),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Cancel" })).toHaveFocus();
    expect(deletes).toBe(0);

    await user.click(screen.getByRole("button", { name: "Delete key" }));

    const field = await screen.findByLabelText("Claude API key");
    expect(deletes).toBe(1);
    expect(screen.getByRole("status")).toHaveTextContent("Key deleted.");
    expect(screen.queryByText(/Key ending in/)).not.toBeInTheDocument();
    await waitFor(() => expect(field).toHaveFocus());
  });

  it("keeps the key when the delete is cancelled, and returns focus to Delete key", async () => {
    withStatus(SAVED);
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await user.click(await screen.findByRole("button", { name: "Delete key" }));
    await user.click(screen.getByRole("button", { name: "Cancel" }));

    expect(screen.queryByText(/Delete this key\?/)).not.toBeInTheDocument();
    expect(screen.getByText("Key ending in abcd")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Delete key" })).toHaveFocus();
  });

  it("explains a failed delete and keeps the key", async () => {
    withStatus(SAVED);
    server.use(http.delete(ENDPOINT, () => HttpResponse.error()));
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    await user.click(await screen.findByRole("button", { name: "Delete key" }));
    await user.click(screen.getByRole("button", { name: "Delete key" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn't delete the key. Check your connection and try again.",
    );
    expect(screen.getByText("Key ending in abcd")).toBeInTheDocument();
  });

  it("never keeps the key in the query client", async () => {
    withStatus(NO_KEY);
    server.use(
      http.put(ENDPOINT, () => HttpResponse.json({ detail: "Rejected." }, { status: 422 }), {
        once: true,
      }),
      http.put(ENDPOINT, () => HttpResponse.json(SAVED)),
    );
    const user = userEvent.setup();
    const { queryClient } = renderWithQuery(<ApiKeySettings />);

    await typeKeyAndSave(user);
    await screen.findByText("Rejected.");
    await user.click(screen.getByRole("button", { name: "Save key" }));
    await screen.findByText("Key ending in abcd");

    const cached = JSON.stringify({
      queries: queryClient.getQueryCache().getAll().map((query) => query.state),
      mutations: queryClient.getMutationCache().getAll().map((mutation) => mutation.state),
    });
    expect(cached).toContain("abcd");
    expect(cached).not.toContain(KEY);
    expect(cached).not.toContain("secret-test-key");
  });

  it("retries a failed load", async () => {
    server.use(
      http.get(ENDPOINT, () => new HttpResponse(null, { status: 500 }), { once: true }),
      http.get(ENDPOINT, () => HttpResponse.json(NO_KEY)),
    );
    const user = userEvent.setup();
    renderWithQuery(<ApiKeySettings />);

    expect(await screen.findByText("Couldn't load your key settings.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByLabelText("Claude API key")).toBeInTheDocument();
  });

  it("doesn't retry a load refused because the session ended", async () => {
    let gets = 0;
    server.use(
      http.get(ENDPOINT, () => {
        gets += 1;
        return HttpResponse.json({ detail: "Your session ended. Sign in again." }, { status: 401 });
      }),
    );
    // The app's own query client, which retries other failures; the test helper's never does.
    render(
      <ReactQueryProvider>
        <ApiKeySettings />
      </ReactQueryProvider>,
    );

    expect(await screen.findByRole("link", { name: "Sign in again" })).toBeInTheDocument();
    expect(gets).toBe(1);
  });

  it("sends a signed-out person to sign in when the load is refused", async () => {
    server.use(
      http.get(ENDPOINT, () =>
        HttpResponse.json({ detail: "Your session ended. Sign in again." }, { status: 401 }),
      ),
    );
    renderWithQuery(<ApiKeySettings />);

    expect(await screen.findByRole("link", { name: "Sign in again" })).toHaveAttribute(
      "href",
      "/sign-in?callbackURL=%2Fsettings",
    );
    expect(screen.queryByRole("button", { name: "Try again" })).not.toBeInTheDocument();
  });
});
