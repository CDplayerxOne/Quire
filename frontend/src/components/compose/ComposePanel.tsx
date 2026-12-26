"use client";

import { useQueryClient } from "@tanstack/react-query";
import { PencilLine, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from "react";

import { docHref, type Doc } from "@/components/docs/docs-api";
import { SignInAgain } from "@/components/docs/SignInAgain";
import { listSources, sourcesKey, type SourceSummary } from "@/components/stacks/stacks-api";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

import { changeCardId } from "./ChangeCard";
import { changeKindLabel, type ComposeProgress, type ProposedChange } from "./compose-api";
import { SourcePicker } from "./SourcePicker";
import type { ComposeState } from "./use-compose";

export const COMPOSE_PANEL_ID = "compose-panel";
/** The prompt's id, so focus can come back to it once every change is decided. */
export const COMPOSE_PROMPT_ID = "compose-prompt";

export interface ComposePanelProps {
  doc: Doc;
  compose: ComposeState;
  /** Close and Escape ask this; the doc screen decides (it confirms while a prompt runs). */
  onClose: () => void;
  /** A prompt to start with, such as Lens's Propose update. Read on mount only. */
  initialPrompt?: string;
  /** Sources to start with picked. Read on mount only. */
  initialPicked?: string[];
}

/**
 * Compose beside the doc (DESIGN.md, Compose panel): pick sources, write a
 * prompt, watch it work, then read what it proposed. Nothing here writes to
 * the doc: changes are only proposed (SPEC §3).
 */
export function ComposePanel({
  doc,
  compose,
  onClose,
  initialPrompt = "",
  initialPicked = NO_PICKS,
}: ComposePanelProps) {
  const queryClient = useQueryClient();
  // Initial values only: to start again from new ones, the doc screen remounts the panel.
  const [picked, setPicked] = useState<string[]>(initialPicked);
  const [prompt, setPrompt] = useState(initialPrompt);
  const textarea = useRef<HTMLTextAreaElement>(null);
  const hintId = useId();

  useEffect(() => {
    const box = textarea.current;
    if (!box) return;
    box.focus();
    // A prefilled prompt is there to be added to: the caret goes at its end.
    box.setSelectionRange(box.value.length, box.value.length);
  }, []);

  const canSend = !compose.running && prompt.trim() !== "";

  async function send() {
    if (!canSend) return;
    const sent = prompt;
    const ok = await compose.run(sent, picked);
    // Clear only what was sent: text typed while Compose worked stays.
    if (ok) setPrompt((now) => (now === sent ? "" : now));
  }

  // A source removed elsewhere fails the prompt: refresh the list and drop
  // the picks that are gone, so the next try can go through.
  const { error } = compose;
  useEffect(() => {
    if (!(error instanceof ApiError) || error.status !== 404 || error.detail !== "Source not found")
      return;
    let live = true;
    void queryClient
      .fetchQuery({
        queryKey: sourcesKey(doc.workspace_id),
        queryFn: ({ signal }) => listSources(doc.workspace_id, signal),
        staleTime: 0,
      })
      .then((fresh: SourceSummary[]) => {
        if (live) setPicked((now) => now.filter((id) => fresh.some((s) => s.id === id)));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [error, queryClient, doc.workspace_id]);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void send();
  }

  return (
    <aside
      id={COMPOSE_PANEL_ID}
      aria-label="Compose"
      onKeyDown={(event) => {
        // Escape while an input method composes cancels the composition only.
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onClose();
        }
      }}
      // Sticky beside the reading column; 57px is the top bar's height.
      className="sticky top-0 flex h-[calc(100dvh-57px)] w-[400px] shrink-0 flex-col self-start border-l border-line-subtle bg-surface-1"
    >
      <div className="flex items-center gap-2 border-b border-line-subtle py-1.5 pr-2 pl-[18px]">
        <PencilLine aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.6} />
        <h2 className="flex-1 text-sm font-semibold text-fg">Compose</h2>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Close Compose"
          onClick={onClose}
        >
          <X aria-hidden="true" />
        </Button>
      </div>

      <div className="flex flex-wrap gap-1.5 border-b border-line-subtle px-[18px] py-3 text-xs text-body">
        <span className="max-w-full truncate rounded-[10px] bg-surface-4 px-2 py-1">
          Open doc: {doc.title}
        </span>
        <span className="rounded-[10px] bg-surface-4 px-2 py-1">{stacksChip(picked.length)}</span>
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-[18px] text-sm leading-[1.55]">
        <SourcePicker workspaceId={doc.workspace_id} picked={picked} onChange={setPicked} />

        {compose.turns.map((turn, i) => (
          <Turn
            key={i}
            prompt={turn.prompt}
            message={turn.message}
            changes={turn.changeIds
              .map((id) => compose.changes.find((c) => c.id === id))
              .filter((c): c is ProposedChange => c !== undefined)}
            cardErrors={compose.cardErrors}
          />
        ))}
        {compose.pending !== null && <PromptBubble>{compose.pending}</PromptBubble>}

        <p role="status" className="flex items-center gap-2 text-[13px] text-body">
          {compose.progress && (
            <>
              <span
                aria-hidden="true"
                className="h-1 w-6 shrink-0 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
              />
              {progressText(compose.progress)}
            </>
          )}
        </p>

        {compose.error !== null && <ComposeError error={compose.error} docId={doc.id} />}
      </div>

      <form
        onSubmit={onSubmit}
        className="flex flex-col gap-2 border-t border-line-subtle px-[18px] pt-3.5 pb-[18px]"
      >
        <label htmlFor={COMPOSE_PROMPT_ID} className="sr-only">
          Message Compose
        </label>
        <textarea
          ref={textarea}
          id={COMPOSE_PROMPT_ID}
          rows={3}
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.ctrlKey || event.metaKey) &&
              !event.nativeEvent.isComposing
            ) {
              event.preventDefault();
              void send();
            }
          }}
          aria-describedby={hintId}
          placeholder="Ask Compose to write or restructure this doc."
          className="w-full resize-none rounded-[10px] border border-line-strong bg-ground px-3 py-2.5 text-base text-fg placeholder:text-muted sm:text-sm"
        />
        <div className="flex items-start gap-3">
          <p id={hintId} className="flex-1 text-xs leading-normal text-muted">
            This session ends when you close it. Accepted changes save this prompt in version
            history.
          </p>
          <Button type="submit" disabled={!canSend}>
            Send
          </Button>
        </div>
      </form>
    </aside>
  );
}

const NO_PICKS: string[] = [];

function stacksChip(count: number): string {
  if (count === 0) return "Stacks: no sources";
  return `Stacks: ${count} ${count === 1 ? "source" : "sources"}`;
}

function progressText(progress: ComposeProgress): string {
  switch (progress.step) {
    case "reading":
      return "Reading the doc and your sources…";
    case "thinking":
      return "Thinking…";
    case "writing":
      return progress.changes === 0 ? "Writing changes…" : `Writing change ${progress.changes}…`;
  }
}

function PromptBubble({ children }: { children: ReactNode }) {
  return (
    <p className="max-w-[85%] self-end rounded-xl bg-surface-4 px-3.5 py-2.5 whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
      {children}
    </p>
  );
}

function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** Where a change stands, for its summary row; null while it waits to be decided. */
function rowStatus(change: ProposedChange, cardErrors: Record<string, string>): string | null {
  if (change.status === "accepted") return "Accepted";
  if (change.status === "rejected") return "Rejected";
  return change.id in cardErrors ? "Doesn't fit" : null;
}

/** Scrolls to a change's card in the doc and moves focus to it. */
function jumpTo(change: ProposedChange) {
  const card = document.getElementById(changeCardId(change.id));
  card?.scrollIntoView?.({ block: "center" });
  card?.focus({ preventScroll: true });
}

function Turn({
  prompt,
  message,
  changes,
  cardErrors,
}: {
  prompt: string;
  message: string;
  changes: ProposedChange[];
  cardErrors: Record<string, string>;
}) {
  const listId = useId();
  return (
    <>
      <PromptBubble>{prompt}</PromptBubble>
      <div className="flex flex-col gap-2.5 text-body">
        {/* Model text: shown as text, never as HTML. */}
        <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{message}</div>
        {changes.length === 0 ? (
          <p className="text-[13px] text-muted">No changes proposed.</p>
        ) : (
          <>
            <h3 id={listId} className="sr-only">
              Proposed changes
            </h3>
            <ol aria-labelledby={listId} className="flex flex-col gap-2">
              {changes.map((change) => {
                const status = rowStatus(change, cardErrors);
                const content = (
                  <>
                    <span className="block font-semibold text-fg [overflow-wrap:anywhere]">
                      {change.position + 1}. {change.summary}
                    </span>
                    <span className="block text-muted">
                      {sentenceCase(changeKindLabel(change.kind))}
                      {status && ` · ${status}`}
                    </span>
                  </>
                );
                const row = "w-full rounded-[10px] border border-line-strong px-3 py-2.5 text-left text-[13px]";
                return (
                  <li key={change.id}>
                    {change.status === "proposed" ? (
                      // Still pending: its card is in the doc, so the row jumps to it.
                      <button
                        type="button"
                        className={`${row} transition-colors hover:bg-surface-3 max-sm:min-h-11 pointer-coarse:min-h-11`}
                        onClick={() => jumpTo(change)}
                      >
                        {content}
                      </button>
                    ) : (
                      <div className={row}>{content}</div>
                    )}
                  </li>
                );
              })}
            </ol>
          </>
        )}
      </div>
    </>
  );
}

function mentionsSettings(detail: string): boolean {
  return /\bsettings\b/i.test(detail);
}

function ComposeError({ error, docId }: { error: unknown; docId: string }) {
  const status = error instanceof ApiError ? error.status : -1;
  const detail = error instanceof ApiError ? error.detail : null;
  let message: ReactNode;
  if (status === 401) {
    message = (
      <>
        Your session ended. <SignInAgain next={docHref(docId)} /> to use Compose.
      </>
    );
  } else if (status === 0) {
    message = "Compose lost its connection before it finished. Try again.";
  } else if (detail) {
    message = detail;
  } else {
    message = "Compose couldn't finish. Try again.";
  }

  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-xl border border-line bg-surface-3 px-4 py-3 text-[13px] text-body"
    >
      <p>{message}</p>
      {status === 409 && detail && mentionsSettings(detail) && (
        <Link href="/settings" className="font-medium text-fg underline underline-offset-4">
          Open settings
        </Link>
      )}
    </div>
  );
}
