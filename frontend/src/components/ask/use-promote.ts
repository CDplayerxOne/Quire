"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import type { ComposeResult } from "@/components/compose/compose-api";

import { promoteAnswer, promoteRequest, type AskAnswer, type AskQuote } from "./ask-api";

export interface PromoteState {
  /**
   * Promotes one finished answer. Resolves with the new Compose session, or
   * null when it failed (see `failed`), was cancelled, or another is sent.
   */
  promote: (
    index: number,
    turn: { question: string; answer: AskAnswer },
    quote: AskQuote | null,
  ) => Promise<ComposeResult | null>;
  /** The answer being promoted, or null. */
  pendingIndex: number | null;
  /** The answer whose promote failed last, and why; cleared by the next one. */
  failed: { index: number; error: unknown } | null;
  /** Stops listening for the one being sent and forgets any failure. */
  cancel: () => void;
}

/**
 * Promote for an Ask thread, one answer at a time. Cancelling doesn't undo a
 * request the server already got: the session it made is left unreviewed.
 */
export function usePromote(docId: string): PromoteState {
  const [pendingIndex, setPendingIndex] = useState<number | null>(null);
  const [failed, setFailed] = useState<PromoteState["failed"]>(null);
  const controller = useRef<AbortController | null>(null);

  const cancel = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
    setPendingIndex(null);
    setFailed(null);
  }, []);

  useEffect(
    () => () => {
      controller.current?.abort();
      controller.current = null;
    },
    [],
  );

  const promote = useCallback<PromoteState["promote"]>(
    async (index, turn, quote) => {
      if (controller.current) return null;
      const own = new AbortController();
      controller.current = own;
      setPendingIndex(index);
      setFailed(null);
      try {
        const result = await promoteAnswer(docId, promoteRequest(turn, quote), own.signal);
        return own.signal.aborted ? null : result;
      } catch (caught) {
        if (!own.signal.aborted) setFailed({ index, error: caught });
        return null;
      } finally {
        if (controller.current === own) {
          controller.current = null;
          setPendingIndex(null);
        }
      }
    },
    [docId],
  );

  return { promote, pendingIndex, failed, cancel };
}
