"use client";

import { useCallback, useEffect, useRef, useState } from "react";

import { streamCompose, type ComposeProgress, type ProposedChange } from "./compose-api";

/** One prompt in the session and what Compose answered. */
export interface ComposeTurn {
  prompt: string;
  /** Claude's note about what it proposed. Model text: show it as text. */
  message: string;
  /** The changes this prompt proposed, in position order. */
  changeIds: string[];
}

export interface ComposeState {
  /** Set after the first prompt; later prompts add to the same session. */
  sessionId: string | null;
  turns: ComposeTurn[];
  /** Every change proposed in the session, in position order. */
  changes: ProposedChange[];
  /** The prompt being worked on, or null. */
  pending: string | null;
  running: boolean;
  /** How far the running prompt has got; null when nothing runs. */
  progress: ComposeProgress | null;
  /** Why the last prompt failed; cleared by the next one. */
  error: unknown;
  /** Sends a prompt; resolves true when its changes are in. */
  run: (prompt: string, sourceIds: string[]) => Promise<boolean>;
  /** Stops reading the running prompt's stream. The server still finishes and stores it. */
  abort: () => void;
  /** Ends the session in the interface: aborts any run and forgets every turn. */
  reset: () => void;
}

/**
 * One Compose session for the doc, as the panel shows it (SPEC §3). The
 * session lives as long as the component that holds it: closing Compose ends
 * it. Unmounting stops reading any stream still open.
 */
export function useCompose(docId: string): ComposeState {
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [turns, setTurns] = useState<ComposeTurn[]>([]);
  const [changes, setChanges] = useState<ProposedChange[]>([]);
  const [pending, setPending] = useState<string | null>(null);
  const [progress, setProgress] = useState<ComposeProgress | null>(null);
  const [error, setError] = useState<unknown>(null);
  const controller = useRef<AbortController | null>(null);

  const abort = useCallback(() => {
    controller.current?.abort();
    controller.current = null;
  }, []);

  useEffect(() => abort, [abort]);

  const reset = useCallback(() => {
    abort();
    setSessionId(null);
    setTurns([]);
    setChanges([]);
    setPending(null);
    setProgress(null);
    setError(null);
  }, [abort]);

  const run = useCallback(
    async (prompt: string, sourceIds: string[]) => {
      // One prompt at a time: a second would race the first for positions.
      if (controller.current) return false;
      const own = new AbortController();
      controller.current = own;
      setPending(prompt);
      setError(null);
      setProgress({ step: "reading" });
      try {
        const result = await streamCompose(
          docId,
          { prompt, source_ids: sourceIds, session_id: sessionId },
          { signal: own.signal, onProgress: (step) => !own.signal.aborted && setProgress(step) },
        );
        if (own.signal.aborted) return false;
        const ordered = [...result.changes].sort((a, b) => a.position - b.position);
        setSessionId(result.session.id);
        setTurns((now) => [
          ...now,
          { prompt, message: result.message, changeIds: ordered.map((c) => c.id) },
        ]);
        setChanges((now) =>
          [...now.filter((c) => !ordered.some((o) => o.id === c.id)), ...ordered].sort(
            (a, b) => a.position - b.position,
          ),
        );
        return true;
      } catch (caught) {
        if (!own.signal.aborted) setError(caught);
        return false;
      } finally {
        if (controller.current === own) controller.current = null;
        setPending(null);
        setProgress(null);
      }
    },
    [docId, sessionId],
  );

  return {
    sessionId,
    turns,
    changes,
    pending,
    running: pending !== null,
    progress,
    error,
    run,
    abort,
    reset,
  };
}
