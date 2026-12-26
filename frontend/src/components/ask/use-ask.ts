"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { streamAsk, type AskAnswer, type AskProgress, type AskQuote, type AskTurn } from "./ask-api";

/** The most earlier turns one question carries (backend: AskRequest.history). */
export const MAX_HISTORY = 10;
/** The longest answer history may carry, in code points (backend: AskTurn.answer). */
export const MAX_HISTORY_ANSWER = 20_000;

/** One question in the thread and what Ask answered. */
export interface AskThreadTurn {
  question: string;
  /** Set once the answer is done. Model text: show it as text. */
  answer?: AskAnswer;
  /** The answer's text so far, while it streams (display only). */
  streamed: string;
  /** The sources picked when it was asked. */
  sourceIds: string[];
}

export interface AskState {
  isOpen: boolean;
  /** Opens a thread about `quote` (a selection), or about the whole doc for null. */
  open: (quote: AskQuote | null) => void;
  /** Ends the thread: aborts any answer and forgets every turn (SPEC §3: temporary). */
  close: () => void;
  /** What the thread is about; null for the whole doc. */
  quote: AskQuote | null;
  /** Picked source ids, kept for every question in the thread. */
  picked: string[];
  setPicked: (ids: string[] | ((now: string[]) => string[])) => void;
  turns: AskThreadTurn[];
  /** Asks a question; resolves true when its answer is in. */
  ask: (question: string) => Promise<boolean>;
  running: boolean;
  /** How far the running answer has got; null when nothing runs. */
  progress: AskProgress | null;
  /** Why the last question failed; cleared by the next one. */
  error: unknown;
}

/** The answer as plain text, as history sends it back. */
export function answerText(answer: AskAnswer): string {
  return answer.segments.map((s) => s.text).join("");
}

/**
 * One Ask thread for the doc, as the panel shows it. Nothing is stored: the
 * thread lives in this state until it's closed. Unmounting or closing stops
 * reading the stream, which stops the call on the server.
 */
export function useAsk(docId: string): AskState {
  const [isOpen, setIsOpen] = useState(false);
  const [quote, setQuote] = useState<AskQuote | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [turns, setTurns] = useState<AskThreadTurn[]>([]);
  const [progress, setProgress] = useState<AskProgress | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const controller = useRef<AbortController | null>(null);
  // The latest turns, so a question asked straight after another sees its answer.
  const turnsRef = useRef<AskThreadTurn[]>([]);
  useEffect(() => {
    turnsRef.current = turns;
  }, [turns]);

  const abort = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
  }, []);

  useEffect(() => abort, [abort]);

  const reset = useCallback(() => {
    abort();
    setTurns([]);
    turnsRef.current = [];
    setPicked([]);
    setProgress(null);
    setRunning(false);
    setError(null);
  }, [abort]);

  const open = useCallback(
    (next: AskQuote | null) => {
      reset();
      setQuote(next);
      setIsOpen(true);
    },
    [reset],
  );

  const close = useCallback(() => {
    reset();
    setQuote(null);
    setIsOpen(false);
  }, [reset]);

  const ask = useCallback(
    async (question: string) => {
      // One question at a time: the next one needs this one's answer as history.
      if (controller.current) return false;
      const own = new AbortController();
      controller.current = own;
      const history: AskTurn[] = turnsRef.current
        .flatMap((t) => {
          // The API refuses an answer that's empty or only whitespace, and one
          // past 20,000 code points.
          const text = t.answer ? answerText(t.answer) : "";
          if (!text.trim()) return [];
          const points = Array.from(text);
          return [{ question: t.question, answer: points.slice(0, MAX_HISTORY_ANSWER).join("") }];
        })
        .slice(-MAX_HISTORY);
      const sourceIds = picked;
      const index = turnsRef.current.length;
      const update = (change: (turn: AskThreadTurn) => AskThreadTurn) =>
        setTurns((now) => now.map((t, i) => (i === index ? change(t) : t)));

      setTurns((now) => [...now, { question, streamed: "", sourceIds }]);
      setRunning(true);
      setError(null);
      setProgress({ step: "reading" });
      try {
        const answer = await streamAsk(
          docId,
          { question, quote, source_ids: sourceIds, history },
          {
            signal: own.signal,
            onProgress: (step) => !own.signal.aborted && setProgress(step),
            onText: (delta) => {
              if (!own.signal.aborted) update((t) => ({ ...t, streamed: t.streamed + delta }));
            },
          },
        );
        if (own.signal.aborted) return false;
        update((t) => ({ ...t, answer, streamed: "" }));
        return true;
      } catch (caught) {
        if (own.signal.aborted) return false;
        // The partial answer goes with the failed turn; the question stays in the field.
        setTurns((now) => now.filter((_, i) => i !== index));
        setError(caught);
        return false;
      } finally {
        if (controller.current === own) {
          controller.current = null;
          setRunning(false);
          setProgress(null);
        }
      }
    },
    [docId, quote, picked],
  );

  return {
    isOpen,
    open,
    close,
    quote,
    picked,
    setPicked,
    turns,
    ask,
    running,
    progress,
    error,
  };
}
