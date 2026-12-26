"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { docKey, docsKey, type Doc } from "@/components/docs/docs-api";
import { ApiError } from "@/lib/api";

import type { Decision } from "./ChangeCard";
import {
  acceptChange,
  getComposeSession,
  rejectChange,
  streamCompose,
  type ComposeProgress,
  type ComposeResult,
  type ProposedChange,
} from "./compose-api";

/** One prompt in the session and what Compose answered. */
export interface ComposeTurn {
  prompt: string;
  /** Claude's note about what it proposed. Model text: show it as text. */
  message: string;
  /** The changes this prompt proposed, in position order. */
  changeIds: string[];
}

/**
 * Why the last decision failed, shown above the doc. A change that no longer
 * fits is shown on its own card instead (`cardErrors`).
 */
export type DecisionError =
  /** The doc changed since it was loaded: reload it, then decide again. */
  | { kind: "stale"; detail: string }
  /** The change was deleted with its doc or session; its card is dropped. */
  | { kind: "gone" }
  | { kind: "signed-out" }
  | { kind: "failed"; decision: Decision };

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
  /**
   * Starts over with a session made elsewhere (Ask's Promote) as its first
   * turn, so its changes get the usual review cards and later prompts add to
   * it. Does nothing while a prompt runs.
   */
  adopt: (result: ComposeResult, prompt: string) => void;

  /** The changes still waiting for a decision, in position order. */
  pendingChanges: ProposedChange[];
  /** Accepts or rejects one change; resolves true when it's decided. */
  decide: (change: ProposedChange, decision: Decision) => Promise<boolean>;
  /**
   * Accepts every pending change in position order; stops at the first
   * failure. Changes the server already said no longer fit are skipped.
   */
  acceptAll: () => Promise<void>;
  /** Rejects every pending change in position order; stops at the first failure. */
  rejectAll: () => Promise<void>;
  /** True while a decision is being sent. One at a time: each accept needs the new revision. */
  deciding: boolean;
  decisionError: DecisionError | null;
  clearDecisionError: () => void;
  /** The server's word, by change id, that a change no longer fits the doc. */
  cardErrors: Record<string, string>;
  /** The change whose decision failed last, or null; cleared as the next decision starts. */
  failedChangeId: string | null;
  /** The last decision, for a polite live region. */
  announcement: string;
}

/** How one decision went, so a batch knows whether to go on. */
type Outcome = "decided" | "failed";

function isNoLongerFits(error: ApiError): boolean {
  return error.status === 409 && /no longer fits/i.test(error.detail ?? "");
}

function isAlreadyDecided(error: ApiError): boolean {
  return error.status === 409 && /already accepted or rejected/i.test(error.detail ?? "");
}

function plural(count: number): string {
  return `${count} ${count === 1 ? "change" : "changes"}`;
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
  const queryClient = useQueryClient();
  const [deciding, setDeciding] = useState(false);
  const decidingRef = useRef(false);
  const [decisionError, setDecisionError] = useState<DecisionError | null>(null);
  const [cardErrors, setCardErrors] = useState<Record<string, string>>({});
  const [failedChangeId, setFailedChangeId] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  // The latest changes, for batches that run across several renders.
  const changesRef = useRef<ProposedChange[]>([]);
  const cardErrorsRef = useRef<Record<string, string>>({});
  useEffect(() => {
    changesRef.current = changes;
    cardErrorsRef.current = cardErrors;
  }, [changes, cardErrors]);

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
    setDecisionError(null);
    setCardErrors({});
    setFailedChangeId(null);
    setAnnouncement("");
  }, [abort]);

  const adopt = useCallback(
    (result: ComposeResult, prompt: string) => {
      if (controller.current) return;
      reset();
      const ordered = [...result.changes].sort((a, b) => a.position - b.position);
      setSessionId(result.session.id);
      setTurns([{ prompt, message: result.message, changeIds: ordered.map((c) => c.id) }]);
      setChanges(ordered);
      setAnnouncement("Answer promoted. Accept or reject change 1 in the doc.");
    },
    [reset],
  );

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

  /** Puts the server's copy of these changes in place of ours. */
  const replace = useCallback((fresh: ProposedChange[]) => {
    setChanges((now) => now.map((c) => fresh.find((f) => f.id === c.id) ?? c));
  }, []);

  const decideOne = useCallback(
    async (change: ProposedChange, decision: Decision): Promise<Outcome> => {
      try {
        if (decision === "accept") {
          // The revision on screen, which is the latest after an earlier accept.
          const doc = queryClient.getQueryData<Doc>(docKey(docId));
          if (!doc) throw new ApiError(0, null);
          const result = await acceptChange(change.id, doc.revision);
          queryClient.setQueryData(docKey(docId), result.doc);
          void queryClient.invalidateQueries({ queryKey: docsKey(result.doc.workspace_id) });
          replace([result.change]);
        } else {
          replace([await rejectChange(change.id)]);
        }
        return "decided";
      } catch (caught) {
        const error = caught instanceof ApiError ? caught : new ApiError(0, null);
        setFailedChangeId(change.id);
        if (isNoLongerFits(error)) {
          setCardErrors((now) => ({ ...now, [change.id]: error.detail ?? "" }));
        } else if (isAlreadyDecided(error)) {
          // Decided elsewhere (another tab): take the session's word for every change.
          try {
            replace((await getComposeSession(change.session_id)).changes);
          } catch {
            setDecisionError({ kind: "failed", decision });
          }
        } else if (error.status === 409) {
          setDecisionError({ kind: "stale", detail: error.detail ?? "" });
        } else if (error.status === 404) {
          setChanges((now) => now.filter((c) => c.id !== change.id));
          setDecisionError({ kind: "gone" });
        } else if (error.status === 401) {
          setDecisionError({ kind: "signed-out" });
        } else {
          setDecisionError({ kind: "failed", decision });
        }
        return "failed";
      }
    },
    [docId, queryClient, replace],
  );

  /** Runs `work` as the one decision in flight; refuses while another runs. */
  const exclusive = useCallback(async <T,>(work: () => Promise<T>): Promise<T | undefined> => {
    if (decidingRef.current) return undefined;
    decidingRef.current = true;
    setDeciding(true);
    setDecisionError(null);
    setFailedChangeId(null);
    try {
      return await work();
    } finally {
      decidingRef.current = false;
      setDeciding(false);
    }
  }, []);

  const decide = useCallback(
    async (change: ProposedChange, decision: Decision) => {
      const outcome = await exclusive(() => decideOne(change, decision));
      if (outcome !== "decided") return false;
      setAnnouncement(
        `Change ${change.position + 1} ${decision === "accept" ? "accepted" : "rejected"}.`,
      );
      return true;
    },
    [exclusive, decideOne],
  );

  const decideAll = useCallback(
    async (decision: Decision) => {
      await exclusive(async () => {
        // A change the server refused as no longer fitting would only be
        // refused again and stop the batch there every time, so skip it.
        const queue = changesRef.current.filter(
          (c) =>
            c.status === "proposed" && (decision === "reject" || !(c.id in cardErrorsRef.current)),
        );
        let done = 0;
        for (const change of queue) {
          if ((await decideOne(change, decision)) !== "decided") break;
          done += 1;
        }
        if (done > 0) {
          setAnnouncement(`${decision === "accept" ? "Accepted" : "Rejected"} ${plural(done)}.`);
        }
      });
    },
    [exclusive, decideOne],
  );

  const acceptAll = useCallback(() => decideAll("accept"), [decideAll]);
  const rejectAll = useCallback(() => decideAll("reject"), [decideAll]);
  const clearDecisionError = useCallback(() => setDecisionError(null), []);

  const pendingChanges = useMemo(() => changes.filter((c) => c.status === "proposed"), [changes]);

  return {
    pendingChanges,
    decide,
    acceptAll,
    rejectAll,
    deciding,
    decisionError,
    clearDecisionError,
    cardErrors,
    failedChangeId,
    announcement,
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
    adopt,
  };
}
