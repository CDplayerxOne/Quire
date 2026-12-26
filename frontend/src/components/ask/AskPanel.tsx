"use client";

import { useQueryClient } from "@tanstack/react-query";
import { MessageCircleQuestion, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { SourcePicker } from "@/components/compose/SourcePicker";
import { docHref, type Doc } from "@/components/docs/docs-api";
import { SignInAgain } from "@/components/docs/SignInAgain";
import { Citation } from "@/components/lens/Citation";
import { listSources, sourcesKey, type SourceSummary } from "@/components/stacks/stacks-api";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

import { answerText, MAX_PROMOTE_ANSWER, type AskCitation, type AskProgress } from "./ask-api";
import type { AskState, AskThreadTurn } from "./use-ask";

export const ASK_PANEL_ID = "ask-panel";
export const ASK_QUESTION_ID = "ask-question";

/** How much of the quote the card shows. */
const QUOTE_PREVIEW = 280;
/** The longest question the API takes (backend: AskRequest.question). */
const MAX_QUESTION = 4000;

export interface AskPanelProps {
  doc: Doc;
  ask: AskState;
  /** Close and Escape ask this; the doc screen closes the thread and moves focus. */
  onClose: () => void;
  /** Offered when the quoted text is no longer in the doc. */
  onReloadDoc?: () => void;
  /** Promote under each finished answer; the panel shows no Promote without it. */
  promote?: AskPromote;
}

export interface AskPromote {
  /** Promotes answer `index` (from 0). */
  onPromote: (index: number) => void;
  /** The answer being promoted, or null. */
  pendingIndex: number | null;
  /** The answer whose promote failed last, and why. */
  failed: { index: number; error: unknown } | null;
  /** Turns every Promote off, as while a new doc is being made. */
  disabled: boolean;
}

/**
 * An Ask thread in the margin (DESIGN.md, Thread card (Ask)): what it's
 * about, the sources it may read, the conversation with cited answers, and a
 * question field. Ask never changes the doc, and the thread is stored
 * nowhere: closing it discards it (SPEC §3).
 */
export function AskPanel({ doc, ask, onClose, onReloadDoc, promote }: AskPanelProps) {
  const queryClient = useQueryClient();
  const [question, setQuestion] = useState("");
  const textarea = useRef<HTMLTextAreaElement>(null);
  const { setPicked } = ask;

  useEffect(() => {
    textarea.current?.focus();
  }, []);

  // A promote that lands closes the thread, so no question starts meanwhile.
  const promoting = (promote?.pendingIndex ?? null) !== null;
  const canSend = !ask.running && !promoting && question.trim() !== "";
  const followUp = ask.turns.length > 0;

  async function send() {
    if (!canSend) return;
    const sent = question;
    const ok = await ask.ask(sent);
    // Clear only what was sent: text typed while Ask worked stays.
    if (ok) setQuestion((now) => (now === sent ? "" : now));
  }

  // A source removed elsewhere fails the question: refresh the list and drop
  // the picks that are gone, so the next try can go through.
  const { error } = ask;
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
  }, [error, queryClient, doc.workspace_id, setPicked]);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void send();
  }

  const numbers = citationNumbers(ask.turns);

  return (
    <aside
      id={ASK_PANEL_ID}
      aria-label="Ask"
      onKeyDown={(event) => {
        // Escape while an input method composes cancels the composition only.
        if (event.key === "Escape" && !event.nativeEvent.isComposing) {
          event.preventDefault();
          onClose();
        }
      }}
      // Sticky beside the reading column; 57px is the top bar's height.
      className="sticky top-0 flex max-h-[calc(100dvh-57px)] w-[320px] shrink-0 flex-col gap-2 self-start p-4"
    >
      <div className="flex min-h-0 flex-col gap-3 overflow-y-auto rounded-[14px] bg-surface-2 p-4 text-sm leading-[1.55] shadow-float">
        <div className="flex items-center gap-2">
          <MessageCircleQuestion aria-hidden="true" className="size-4 shrink-0" strokeWidth={1.6} />
          <h2 className="flex-1 text-sm font-semibold text-fg">Ask</h2>
          <Button type="button" variant="ghost" size="icon" aria-label="Close Ask" onClick={onClose}>
            <X aria-hidden="true" />
          </Button>
        </div>

        {ask.quote ? (
          <blockquote className="rounded-[10px] bg-accent-surface px-3 py-2 whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
            {preview(ask.quote.text)}
          </blockquote>
        ) : (
          <p className="rounded-[10px] bg-surface-4 px-3 py-2 text-[13px] text-body">About this doc</p>
        )}

        <SourcePicker
          workspaceId={doc.workspace_id}
          picked={ask.picked}
          onChange={ask.setPicked}
          hint="Ask reads the sources you pick and searches the rest of Stacks."
        />

        {ask.turns.map((turn, i) => (
          <Turn key={i} turn={turn} numbers={numbers}>
            {promote && (
              <PromoteAnswer
                index={i}
                turn={turn}
                promote={promote}
                busy={ask.running}
                docId={doc.id}
                onReloadDoc={onReloadDoc}
              />
            )}
          </Turn>
        ))}

        <p role="status" className="flex items-center gap-2 text-[13px] text-body">
          {ask.progress && (
            <>
              <span
                aria-hidden="true"
                className="h-1 w-6 shrink-0 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
              />
              {progressText(ask.progress)}
            </>
          )}
        </p>

        {ask.error !== null && (
          <AskError error={ask.error} docId={doc.id} onReloadDoc={onReloadDoc} />
        )}

        <form onSubmit={onSubmit} className="flex flex-col gap-2">
          <label htmlFor={ASK_QUESTION_ID} className="sr-only">
            {followUp ? "Follow-up question" : "Ask a question"}
          </label>
          <textarea
            ref={textarea}
            id={ASK_QUESTION_ID}
            rows={3}
            maxLength={MAX_QUESTION}
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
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
            placeholder={
              followUp
                ? "Ask a follow-up question."
                : ask.quote
                  ? "Ask about this text."
                  : "Ask about this doc."
            }
            className="w-full resize-none rounded-[10px] border border-line-strong bg-ground px-3 py-2.5 text-base text-fg placeholder:text-muted sm:text-sm"
          />
          <div className="flex justify-end">
            <Button type="submit" disabled={!canSend}>
              Ask
            </Button>
          </div>
        </form>
      </div>
      <p className="px-1 text-xs text-muted">Temporary. Closing this thread discards it.</p>
    </aside>
  );
}

function preview(text: string): string {
  const points = Array.from(text);
  return points.length > QUOTE_PREVIEW ? `${points.slice(0, QUOTE_PREVIEW).join("")}…` : text;
}

function citationKey(citation: AskCitation): string {
  return `${citation.source_id}\u0000${citation.chunk_ids.join(",")}`;
}

/** Each cited passage's number, by first appearance across the whole thread. */
function citationNumbers(turns: AskThreadTurn[]): Map<string, number> {
  const numbers = new Map<string, number>();
  for (const turn of turns) {
    for (const segment of turn.answer?.segments ?? []) {
      for (const i of segment.citations) {
        const citation = turn.answer?.citations[i];
        if (!citation) continue;
        const key = citationKey(citation);
        if (!numbers.has(key)) numbers.set(key, numbers.size + 1);
      }
    }
  }
  return numbers;
}

function progressText(progress: AskProgress): string {
  switch (progress.step) {
    case "reading":
      return "Reading the doc and your sources…";
    case "thinking":
      return "Thinking…";
    case "writing":
      return "Writing…";
  }
}

function Turn({
  turn,
  numbers,
  children,
}: {
  turn: AskThreadTurn;
  numbers: Map<string, number>;
  /** Shown under a finished answer. */
  children?: ReactNode;
}) {
  const { answer } = turn;
  return (
    <>
      <p className="max-w-[85%] self-end rounded-xl bg-surface-4 px-3 py-2 whitespace-pre-wrap text-fg [overflow-wrap:anywhere]">
        {turn.question}
      </p>
      {/* Model text: shown as text, never as HTML. */}
      {answer ? (
        <div className="flex flex-col gap-1.5">
          <p className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">
            {answer.segments.map((segment, i) => (
              <span key={i}>
                {segment.text}
                {segment.citations.map((c) => {
                  const citation = answer.citations[c];
                  if (!citation) return null;
                  return (
                    <Citation
                      key={c}
                      n={numbers.get(citationKey(citation)) ?? 0}
                      citation={citation}
                    />
                  );
                })}
              </span>
            ))}
          </p>
          {answer.citations.length === 0 && (
            <p className="text-[13px] text-muted">This answer cites no sources.</p>
          )}
          {children}
        </div>
      ) : (
        turn.streamed && (
          <p className="whitespace-pre-wrap text-body [overflow-wrap:anywhere]">{turn.streamed}</p>
        )
      )}
    </>
  );
}

function mentionsSettings(detail: string): boolean {
  return /\bsettings\b/i.test(detail);
}

function isQuoteGone(status: number, detail: string | null): boolean {
  return status === 409 && /isn't in this doc any more/i.test(detail ?? "");
}

/** Promote under one finished answer, or why it can't be promoted, and its error. */
function PromoteAnswer({
  index,
  turn,
  promote,
  busy,
  docId,
  onReloadDoc,
}: {
  index: number;
  turn: AskThreadTurn;
  promote: AskPromote;
  /** An answer is coming. */
  busy: boolean;
  docId: string;
  onReloadDoc?: () => void;
}) {
  const text = turn.answer ? answerText(turn.answer) : "";
  if (!text.trim()) return null;
  const failure = promote.failed?.index === index ? promote.failed.error : null;
  if (Array.from(text).length > MAX_PROMOTE_ANSWER) {
    return <p className="text-[13px] text-muted">This answer is too long to promote.</p>;
  }
  const sending = promote.pendingIndex === index;
  const label = sending ? "Promoting…" : "Promote";
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        variant="secondary"
        disabled={busy || promote.pendingIndex !== null || promote.disabled}
        onClick={() => promote.onPromote(index)}
      >
        {label}{" "}
        <span className="sr-only">answer {index + 1}</span>
      </Button>
      {failure !== null && (
        <AskError
          error={failure}
          docId={docId}
          onReloadDoc={onReloadDoc}
          copy={{
            signInTo: "promote this answer",
            offline: "Couldn't promote this answer. Check your connection and try again.",
            fallback: "Couldn't promote this answer. Try again.",
          }}
        />
      )}
    </div>
  );
}

/** What an error says, by what was being done. */
interface ErrorCopy {
  /** "Sign in again to …". */
  signInTo: string;
  offline: string;
  fallback: string;
}

const ASK_COPY: ErrorCopy = {
  signInTo: "use Ask",
  offline: "Ask lost its connection before it finished. Try again.",
  fallback: "Ask couldn't answer. Try again.",
};

function AskError({
  error,
  docId,
  onReloadDoc,
  copy = ASK_COPY,
}: {
  error: unknown;
  docId: string;
  onReloadDoc?: () => void;
  copy?: ErrorCopy;
}) {
  const status = error instanceof ApiError ? error.status : -1;
  const detail = error instanceof ApiError ? error.detail : null;
  let message: ReactNode;
  if (status === 401) {
    message = (
      <>
        Your session ended. <SignInAgain next={docHref(docId)} /> to {copy.signInTo}.
      </>
    );
  } else if (status === 0) {
    message = copy.offline;
  } else if (detail) {
    message = detail;
  } else {
    message = copy.fallback;
  }

  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-xl border border-line bg-surface-3 px-3 py-2.5 text-[13px] text-body"
    >
      <p>{message}</p>
      {status === 409 && detail && mentionsSettings(detail) && (
        <Link href="/settings" className="font-medium text-fg underline underline-offset-4">
          Open settings
        </Link>
      )}
      {isQuoteGone(status, detail) && onReloadDoc && (
        <Button type="button" variant="secondary" onClick={onReloadDoc}>
          Reload doc
        </Button>
      )}
    </div>
  );
}
