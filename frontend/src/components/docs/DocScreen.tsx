"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MessageCircleQuestion } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Fragment,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";

import { ASK_PANEL_ID, AskPanel } from "@/components/ask/AskPanel";
import { useAsk } from "@/components/ask/use-ask";
import { usePromote } from "@/components/ask/use-promote";
import {
  currentSelection,
  useTextSelection,
  type TextSelection,
} from "@/components/ask/use-text-selection";
import { ChangeCard, changeCardId, type Decision } from "@/components/compose/ChangeCard";
import type { ProposedChange } from "@/components/compose/compose-api";
import {
  COMPOSE_PANEL_ID,
  COMPOSE_PROMPT_ID,
  ComposePanel,
} from "@/components/compose/ComposePanel";
import { useCompose, type DecisionError } from "@/components/compose/use-compose";
import type { BlockLens, StaleInfo } from "@/components/lens/block-sources";
import { Citation } from "@/components/lens/Citation";
import { proposeUpdate, type ProposedUpdate } from "@/components/lens/propose-update";
import { useLens, type LensView } from "@/components/lens/use-lens";
import { Button, buttonVariants } from "@/components/ui/button";
import { ApiError } from "@/lib/api";
import { cn } from "@/lib/utils";

import { ReadBlock, TITLE_CLASS } from "./DocBlocks";
import { DocEditor, type DocDraft } from "./DocEditor";
import {
  docHref,
  docKey,
  docsKey,
  getDoc,
  updateDoc,
  useWorkspaces,
  type Block,
  type Doc,
  type TextBlock,
  type Workspace,
} from "./docs-api";
import { NewDocError, useNewDoc } from "./new-doc";
import { SignInAgain } from "./SignInAgain";
import { WorkspaceFrame } from "./WorkspaceFrame";

export interface DocScreenProps {
  docId: string;
  accountName?: string;
  /** `?edit=1`: a doc that was just created opens ready to write in. */
  startEditing?: boolean;
}

/** One doc in its workspace's frame (DESIGN.md, Layout). It opens in read mode. */
export function DocScreen({ docId, accountName, startEditing = false }: DocScreenProps) {
  const doc = useQuery({
    queryKey: docKey(docId),
    queryFn: ({ signal }) => getDoc(docId, signal),
  });
  const workspaces = useWorkspaces();
  const list = workspaces.data ?? [];

  // Keyed on data, not success: a failed background refetch keeps the doc, and its edits, on screen.
  if (doc.data) {
    return (
      <LoadedDoc
        doc={doc.data}
        refetch={async () => {
          const result = await doc.refetch();
          return result.isError ? undefined : result.data;
        }}
        workspaces={list}
        current={list.find((w) => w.id === doc.data.workspace_id) ?? null}
        accountName={accountName}
        startEditing={startEditing}
      />
    );
  }

  return (
    <WorkspaceFrame workspaces={list} current={null} accountName={accountName}>
      <Column>
        {doc.isPending ? (
          <p className="text-sm text-muted">Loading doc…</p>
        ) : isMissing(doc.error) ? (
          <div className="flex flex-col items-start gap-4">
            <p className="text-body">
              This doc doesn&apos;t exist, or you don&apos;t have access to it.
            </p>
            <Link href="/docs" className={buttonVariants({ variant: "secondary", size: "lg" })}>
              Back to docs
            </Link>
          </div>
        ) : (
          <div className="flex flex-col items-start gap-3">
            <p role="alert" className="text-body">
              Couldn&apos;t load this doc.
            </p>
            <Button type="button" variant="secondary" size="lg" onClick={() => void doc.refetch()}>
              Try again
            </Button>
          </div>
        )}
      </Column>
    </WorkspaceFrame>
  );
}

function Column({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-[680px] flex-col gap-6 px-6 py-12 sm:px-8 sm:py-16">
      {children}
    </div>
  );
}

// A malformed id is refused with 422 before the lookup: it can't name a doc either.
function isMissing(error: unknown): boolean {
  return error instanceof ApiError && (error.status === 404 || error.status === 422);
}

function draftOf(doc: Doc): DocDraft {
  return { title: doc.title, blocks: doc.blocks };
}

function hasChanges(draft: DocDraft, base: Doc): boolean {
  return (
    draft.title !== base.title ||
    draft.blocks.some((block, i) => {
      const was = base.blocks[i];
      return block.type === "text" && was?.type === "text" && block.markdown !== was.markdown;
    })
  );
}

function LoadedDoc({
  doc,
  refetch,
  workspaces,
  current,
  accountName,
  startEditing,
}: {
  doc: Doc;
  refetch: () => Promise<Doc | undefined>;
  workspaces: Workspace[];
  current: Workspace | null;
  accountName?: string;
  startEditing: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const queryClient = useQueryClient();
  const newDoc = useNewDoc(current?.id);
  // Keep the old doc locked until the successful navigation unmounts it.
  // A failed request unlocks the same draft; it never writes or discards it.
  const leavingForNewDoc = newDoc.isPending || newDoc.isSuccess;
  const titleRef = useRef<HTMLInputElement>(null);
  const composeToggleRef = useRef<HTMLButtonElement>(null);
  const askToggleRef = useRef<HTMLButtonElement>(null);
  const articleRef = useRef<HTMLElement>(null);

  const [editing, setEditing] = useState(startEditing);
  // Compose and Edit don't run at once, so an accepted change never makes
  // unsaved edits stale: Compose opens from read mode and disables Edit.
  const [composing, setComposing] = useState(false);
  const compose = useCompose(doc.id);
  // Ask is read-only, but it's exclusive with Compose and Edit too, so one
  // panel at a time sits beside the reading column (DESIGN.md, Thread card).
  const ask = useAsk(doc.id);
  const asking = ask.isOpen;
  // Promote turns an answer into a change for Compose's review cards.
  const promote = usePromote(doc.id);
  // The promoted change's card, focused once Compose shows it.
  const focusPromoted = useRef<string | null>(null);
  // Lens shows where the doc's text came from (DESIGN.md, Lens marks). It only
  // adds marks to read mode, so it works alongside Ask and Compose.
  const [lensOn, setLensOn] = useState(false);
  const lens = useLens(doc, lensOn && !editing);
  // What Compose opens with after Lens's Propose update. A new key remounts the
  // panel with this prompt and these picks; the session and its cards stay.
  const [seed, setSeed] = useState<(ProposedUpdate & { key: number }) | null>(null);
  const seedCount = useRef(0);
  const proposeDisabled = asking || compose.running || leavingForNewDoc;
  // The version the edits started from: its revision goes with the next save.
  const [base, setBase] = useState(doc);
  const [draft, setDraft] = useState(() => draftOf(doc));
  const [titleError, setTitleError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);
  // Set as a decision starts: once it's done, focus moves on from that change.
  const focusAfter = useRef<ProposedChange | "all" | null>(null);
  const pending = composing ? compose.pendingChanges : NO_CHANGES;

  const dirty = editing && hasChanges(draft, base);

  const save = useMutation({
    mutationFn: (edits: DocDraft) =>
      updateDoc(doc.id, { title: edits.title.trim(), blocks: edits.blocks, revision: base.revision }),
    onSuccess: (updated, edits) => {
      queryClient.setQueryData(docKey(updated.id), updated);
      void queryClient.invalidateQueries({
        queryKey: docsKey(updated.workspace_id),
      });
      setBase(updated);
      // Show the title as saved (trimmed), unless it was edited again meanwhile.
      setDraft((now) => (now.title === edits.title ? { ...now, title: updated.title } : now));
      setSaved(true);
    },
  });

  // ?edit=1 has done its job once the doc is open; reloading shouldn't reopen the editor.
  useEffect(() => {
    if (startEditing) router.replace(pathname, { scroll: false });
  }, [startEditing, router, pathname]);

  function startEdit() {
    setBase(doc);
    setDraft(draftOf(doc));
    setSaved(false);
    setReloadFailed(false);
    save.reset();
    setEditing(true);
  }

  function stopEdit() {
    setEditing(false);
    setTitleError(null);
    save.reset();
  }

  /** Saves the edits; `then` runs only if the save succeeds. */
  function saveDraft(then?: () => void) {
    // One save at a time: a second would carry the same revision and be refused
    // as a conflict once the first lands.
    if (save.isPending || leavingForNewDoc) return;
    if (!draft.title.trim()) {
      setTitleError("Give the doc a title.");
      titleRef.current?.focus();
      return;
    }
    setTitleError(null);
    save.mutate(draft, { onSuccess: () => then?.() });
  }

  function toggleEdit() {
    // While a save runs, Edit waits for it: pressing it again sends nothing.
    if (save.isPending || leavingForNewDoc) return;
    if (!editing) startEdit();
    else if (dirty) saveDraft(stopEdit);
    else stopEdit();
  }

  function toggleCompose() {
    if (composing) closeCompose();
    else setComposing(true);
  }

  function proposeUpdateFor(block: TextBlock, stale: StaleInfo) {
    if (proposeDisabled) return;
    seedCount.current += 1;
    setSeed({ ...proposeUpdate(block, stale), key: seedCount.current });
    setComposing(true);
  }

  function openAsk(from: TextSelection | null) {
    promote.cancel();
    ask.open(from ? { block_id: from.blockId, text: from.text } : null);
  }

  function toggleAsk() {
    if (asking) closeAsk();
    else openAsk(currentSelection(articleRef.current));
  }

  function closeAsk() {
    // The thread is temporary: closing stops any answer and discards it.
    promote.cancel();
    ask.close();
    askToggleRef.current?.focus();
  }

  async function reloadForAsk() {
    // The quoted text is gone from the doc: show the doc as it is now, and
    // end the thread so a new selection can start one.
    const fresh = await refetch();
    if (fresh) closeAsk();
  }

  async function promoteTurn(index: number) {
    const turn = ask.turns[index];
    if (!turn?.answer || leavingForNewDoc || compose.running) return;
    const result = await promote.promote(
      index,
      { question: turn.question, answer: turn.answer },
      ask.quote,
    );
    if (!result) return;
    // Ask and Compose are exclusive: the thread ends and the answer is reviewed
    // as change 1 of a new session (closeAsk would move focus to its toggle).
    ask.close();
    compose.adopt(result, turn.question);
    focusPromoted.current = result.changes[0]?.id ?? null;
    setComposing(true);
  }

  // Once Compose shows a promoted change, focus its card. Child effects run
  // first, so this comes after the panel focuses its prompt on mount. In
  // development StrictMode then mounts the new panel again, which focuses its
  // prompt once more, so the card is focused again once the commit is done.
  useEffect(() => {
    const id = focusPromoted.current;
    if (id === null || !composing) return;
    focusPromoted.current = null;
    const focusCard = () => {
      const promotedCard = document.getElementById(changeCardId(id));
      if (promotedCard) {
        promotedCard.focus();
        promotedCard.scrollIntoView?.({ block: "nearest" });
      } else {
        document.getElementById(COMPOSE_PROMPT_ID)?.focus();
      }
    };
    focusCard();
    let live = true;
    queueMicrotask(() => {
      if (live) focusCard();
    });
    return () => {
      live = false;
    };
  }, [composing, pending]);

  function closeCompose() {
    if (compose.running && !window.confirm(CLOSE_WHILE_RUNNING)) return;
    if (!compose.running && pending.length > 0 && !window.confirm(CLOSE_WITH_PENDING)) return;
    // Closing ends the session in the interface; a running call still
    // finishes on the server and is stored.
    compose.reset();
    setSeed(null);
    setComposing(false);
    composeToggleRef.current?.focus();
  }

  function decide(change: ProposedChange, decision: Decision) {
    if (compose.deciding) return;
    focusAfter.current = change;
    void compose.decide(change, decision);
  }

  function decideAll(decision: Decision) {
    if (compose.deciding) return;
    focusAfter.current = "all";
    void (decision === "accept" ? compose.acceptAll() : compose.rejectAll());
  }

  // Once a decision is done, focus goes to the next pending change after the
  // one decided (or the first), and to the prompt when none is left. After a
  // failure it goes to the card of the change that failed, unless it's still
  // inside it: the button pressed may be gone (Accept, once the change no
  // longer fits) or may have lost focus while it was disabled.
  const failedChangeId = compose.failedChangeId;
  useEffect(() => {
    const from = focusAfter.current;
    if (from === null || compose.deciding) return;
    focusAfter.current = null;
    const failed = pending.find((c) => c.id === failedChangeId);
    if (failed) {
      const failedCard = document.getElementById(changeCardId(failed.id));
      if (!failedCard?.contains(document.activeElement)) failedCard?.focus();
      return;
    }
    if (from !== "all" && pending.some((c) => c.id === from.id)) return;
    const next =
      from === "all" ? pending[0] : (pending.find((c) => c.position > from.position) ?? pending[0]);
    document.getElementById(next ? changeCardId(next.id) : COMPOSE_PROMPT_ID)?.focus();
  }, [compose.deciding, pending, failedChangeId]);

  async function reloadForDecision() {
    const fresh = await refetch();
    if (fresh) compose.clearDecisionError();
    setReloadFailed(!fresh);
  }

  async function reload() {
    const fresh = await refetch();
    setReloadFailed(!fresh);
    if (!fresh) return;
    setBase(fresh);
    setDraft(draftOf(fresh));
    setSaved(false);
    save.reset();
  }

  // Ctrl+S and Cmd+S save while editing, instead of saving the web page.
  const onSaveKey = useEffectEvent(() => {
    if (dirty) saveDraft();
  });
  useEffect(() => {
    if (!editing) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key.toLowerCase() !== "s" || !(event.ctrlKey || event.metaKey)) return;
      event.preventDefault();
      onSaveKey();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [editing]);

  // Closing or reloading the tab with unsaved edits gets the browser's warning;
  // the frame's own links ask through unsavedChanges below.
  useEffect(() => {
    if (!dirty) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [dirty]);

  const status = save.isPending ? "Saving…" : dirty ? "Unsaved changes" : saved ? "Saved" : "";

  const actions = (
    <>
      {pending.length > 0 && (
        <>
          <span className="text-[13px] font-semibold text-fg">
            {pending.length} proposed {pending.length === 1 ? "change" : "changes"}
          </span>
          <Button
            type="button"
            variant="secondary"
            disabled={compose.deciding}
            onClick={() => decideAll("reject")}
          >
            Reject all
          </Button>
          <Button
            type="button"
            // Changes the server refused can only be rejected.
            disabled={compose.deciding || pending.every((c) => c.id in compose.cardErrors)}
            onClick={() => decideAll("accept")}
          >
            Accept all
          </Button>
        </>
      )}
      {editing && (
        <>
          <span role="status" className="text-[13px] text-muted">
            {status}
          </span>
          <Button
            type="button"
            variant="secondary"
            disabled={!dirty || save.isPending || leavingForNewDoc}
            onClick={() => saveDraft()}
          >
            Save
          </Button>
        </>
      )}
      {!editing && (
        <Button
          type="button"
          variant={lensOn ? "primary" : "secondary"}
          aria-pressed={lensOn}
          onClick={() => setLensOn((on) => !on)}
        >
          Lens
        </Button>
      )}
      {!editing && (
        <Button
          ref={askToggleRef}
          type="button"
          variant={asking ? "primary" : "secondary"}
          aria-pressed={asking}
          aria-controls={ASK_PANEL_ID}
          disabled={leavingForNewDoc || composing}
          // The 320px thread column needs a wide screen, as Compose does; once
          // open it stays closable (and focus can return here) if the window narrows.
          className={asking ? undefined : "max-lg:hidden"}
          // Pressing it mustn't clear the selection it asks about.
          onMouseDown={(event) => event.preventDefault()}
          onClick={toggleAsk}
        >
          Ask
        </Button>
      )}
      <Button
        type="button"
        variant={editing ? "primary" : "secondary"}
        aria-pressed={editing}
        disabled={leavingForNewDoc || composing || asking}
        // Phones are read-only (SPEC §4).
        className="max-sm:hidden"
        onClick={toggleEdit}
      >
        Edit
      </Button>
      {!editing && (
        <Button
          ref={composeToggleRef}
          type="button"
          variant={composing ? "primary" : "secondary"}
          aria-pressed={composing}
          aria-controls={COMPOSE_PANEL_ID}
          disabled={leavingForNewDoc || asking}
          // The 400px panel needs a wide screen beside the reading column. Once
          // open it stays closable (and focus can return here) if the window narrows.
          className={composing ? undefined : "max-lg:hidden"}
          onClick={toggleCompose}
        >
          Compose
        </Button>
      )}
    </>
  );

  return (
    <WorkspaceFrame
      workspaces={workspaces}
      current={current}
      accountName={accountName}
      location={doc.title}
      actions={actions}
      onNewDoc={() => newDoc.mutate()}
      newDocPending={leavingForNewDoc}
      unsavedChanges={dirty}
    >
      <div className="flex">
        <div className="min-w-0 flex-1">
          <Column>
            {newDoc.isError && <NewDocError error={newDoc.error} next={docHref(doc.id)} />}
            {composing && compose.decisionError && (
              <DecisionCallout
                error={compose.decisionError}
                docId={doc.id}
                reloadFailed={reloadFailed}
                onReload={() => void reloadForDecision()}
              />
            )}
            {editing && save.isError && (
              <SaveError
                error={save.error}
                docId={doc.id}
                reloadFailed={reloadFailed}
                onReload={() => void reload()}
              />
            )}
            {editing ? (
              <>
                {/* The title is a field while editing; it's still the page's heading. */}
                <h1 className="sr-only">{doc.title}</h1>
                <fieldset className="min-w-0" disabled={leavingForNewDoc}>
                  <DocEditor
                    draft={draft}
                    onChange={setDraft}
                    titleError={titleError}
                    titleRef={titleRef}
                  />
                </fieldset>
              </>
            ) : (
              <DocArticle
                doc={doc}
                articleRef={articleRef}
                lens={lensOn ? lens : null}
                onProposeUpdate={proposeUpdateFor}
                proposeDisabled={proposeDisabled}
                changes={pending}
                renderCard={(change, block) => (
                  <ChangeCard
                    key={change.id}
                    change={change}
                    block={block}
                    disabled={compose.deciding}
                    error={compose.cardErrors[change.id] ?? null}
                    onDecide={(decision) => decide(change, decision)}
                  />
                )}
              />
            )}
          </Column>
        </div>
        {composing && !editing && (
          <ComposePanel
            key={seed?.key ?? "blank"}
            doc={doc}
            compose={compose}
            onClose={closeCompose}
            initialPrompt={seed?.prompt}
            initialPicked={seed?.sourceIds}
          />
        )}
        {asking && !editing && (
          <AskPanel
            doc={doc}
            ask={ask}
            onClose={closeAsk}
            onReloadDoc={() => void reloadForAsk()}
            promote={{
              onPromote: (index) => void promoteTurn(index),
              pendingIndex: promote.pendingIndex,
              failed: promote.failed,
              disabled: leavingForNewDoc,
            }}
          />
        )}
      </div>
      {!editing && !composing && !asking && (
        <AskAboutSelection articleRef={articleRef} onAsk={openAsk} />
      )}
      {/* Says how each decision went; mounted with the screen so it's heard. */}
      <p aria-live="polite" className="sr-only">
        {composing ? compose.announcement : ""}
      </p>
    </WorkspaceFrame>
  );
}

const NO_CHANGES: ProposedChange[] = [];

const CLOSE_WITH_PENDING = "Close Compose? Changes you haven't accepted won't be shown again.";

const CLOSE_WHILE_RUNNING =
  "Close Compose while it's working? It will still finish on your API key, but you won't see its changes here.";

function SaveError({
  error,
  docId,
  reloadFailed,
  onReload,
}: {
  error: unknown;
  docId: string;
  reloadFailed: boolean;
  onReload: () => void;
}) {
  const status = error instanceof ApiError ? error.status : 0;
  let message: ReactNode;
  if (status === 409) {
    message = error instanceof ApiError && error.detail
      ? error.detail
      : "This doc changed since you opened it. Reload to see the latest version.";
  } else if (status === 401) {
    message = (
      <>
        Your session ended. <SignInAgain next={docHref(docId)} /> to save.
      </>
    );
  } else if (status === 422) {
    message = "Couldn't save this doc. Reload it and try again.";
  } else {
    message = "Couldn't save. Check your connection and try again.";
  }

  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-xl border border-line bg-surface-3 px-4 py-3 text-sm text-body"
    >
      <p>{message}</p>
      {status === 409 && (
        <>
          <p className="text-muted">
            {reloadFailed
              ? "Couldn't reload the doc. Try again."
              : "Reloading replaces your unsaved changes."}
          </p>
          <Button type="button" variant="secondary" onClick={onReload}>
            Reload doc
          </Button>
        </>
      )}
    </div>
  );
}

function DecisionCallout({
  error,
  docId,
  reloadFailed,
  onReload,
}: {
  error: DecisionError;
  docId: string;
  reloadFailed: boolean;
  onReload: () => void;
}) {
  let message: ReactNode;
  switch (error.kind) {
    case "stale":
      message = error.detail || "This doc changed since you opened it. Reload to see the latest version.";
      break;
    case "gone":
      message = "This change is gone.";
      break;
    case "signed-out":
      message = (
        <>
          Your session ended. <SignInAgain next={docHref(docId)} /> to review changes.
        </>
      );
      break;
    case "failed":
      message = `Couldn't ${error.decision} this change. Try again.`;
      break;
  }

  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-3 rounded-xl border border-line bg-surface-3 px-4 py-3 text-sm text-body"
    >
      <p>{message}</p>
      {error.kind === "stale" && (
        <>
          {reloadFailed && <p className="text-muted">Couldn&apos;t reload the doc. Try again.</p>}
          <Button type="button" variant="secondary" onClick={onReload}>
            Reload doc
          </Button>
        </>
      )}
    </div>
  );
}

function isEmpty(blocks: Block[]): boolean {
  return blocks.every((block) => block.type === "text" && !block.markdown.trim());
}

/** Where a change's card goes: below this block, or at the top for null. */
function placeOf(change: ProposedChange): string | null {
  switch (change.change.kind) {
    case "edit_text":
      return change.change.anchor.block_id;
    case "insert_block":
      return change.change.after_block_id;
    case "delete_block":
      return change.change.block_id;
  }
}

/**
 * The doc as it reads. While Compose has pending changes, each one's card
 * sits directly below the block it affects (DESIGN.md, Diffs); the blocks
 * themselves still read as they are until a change is accepted.
 */
function DocArticle({
  doc,
  articleRef,
  lens = null,
  onProposeUpdate,
  proposeDisabled = false,
  changes = [],
  renderCard,
}: {
  doc: Doc;
  /** The article, so Ask can tell which block a selection is in. */
  articleRef?: RefObject<HTMLElement | null>;
  /** Lens's marks while it's on; null when it's off. */
  lens?: LensView | null;
  /** Lens's Propose update on a stale block; without it, stale blocks offer none. */
  onProposeUpdate?: (block: TextBlock, stale: StaleInfo) => void;
  proposeDisabled?: boolean;
  changes?: ProposedChange[];
  renderCard?: (change: ProposedChange, block: Block | undefined) => ReactNode;
}) {
  const below = new Map<string | null, ProposedChange[]>();
  for (const change of [...changes].sort((a, b) => a.position - b.position)) {
    const place = placeOf(change);
    // A change for a block the doc no longer has goes at the end, to be rejected.
    const key = place === null || doc.blocks.some((b) => b.id === place) ? place : "";
    below.set(key, [...(below.get(key) ?? []), change]);
  }
  const cards = (key: string | null) =>
    renderCard
      ? (below.get(key) ?? []).map((change) => {
          const place = placeOf(change);
          return renderCard(change, doc.blocks.find((b) => b.id === place));
        })
      : null;

  return (
    <article ref={articleRef} className="flex flex-col gap-6">
      <h1 className={TITLE_CLASS}>{doc.title}</h1>
      {lens && (
        <p role="status" className="text-[13px] text-muted empty:hidden">
          {lens.checking
            ? "Checking sources…"
            : lens.traced
              ? ""
              : "Nothing in this doc is traced to Stacks yet."}
        </p>
      )}
      {cards(null)}
      {isEmpty(doc.blocks) && changes.length === 0 ? (
        <p className="text-muted">This doc is empty.</p>
      ) : (
        doc.blocks.map((block) => (
          <Fragment key={block.id}>
            {lens?.blocks.has(block.id) ? (
              <LensBlock
                block={block}
                lens={lens.blocks.get(block.id)!}
                onProposeUpdate={
                  onProposeUpdate && block.type === "text"
                    ? (stale) => onProposeUpdate(block, stale)
                    : undefined
                }
                proposeDisabled={proposeDisabled}
              />
            ) : (
              <BlockWrapper block={block}>
                <ReadBlock block={block} />
              </BlockWrapper>
            )}
            {cards(block.id)}
          </Fragment>
        ))
      )}
      {cards("")}
    </article>
  );
}

/**
 * Marks a block's own content for Ask, which quotes only text inside one
 * `[data-block-id]` element. display: contents, so the article's gap and the
 * cards' order hold.
 */
function BlockWrapper({ block, children }: { block: Block; children: ReactNode }) {
  return (
    <div data-block-id={block.id} data-block-type={block.type} className="contents">
      {children}
    </div>
  );
}

const STALE_COPY = {
  changed: "A source this came from has changed since it was written.",
  removed: "A source this came from was removed from Stacks.",
} as const;

/**
 * A traced block in Lens (DESIGN.md, Lens marks): its text with the trace mark,
 * then its sources as numbered citations. A block whose source changed or went
 * away sits on the stale surface with a line that says so.
 */
function LensBlock({
  block,
  lens,
  onProposeUpdate,
  proposeDisabled = false,
}: {
  block: Block;
  lens: BlockLens;
  onProposeUpdate?: (stale: StaleInfo) => void;
  proposeDisabled?: boolean;
}) {
  const { citations, stale, unchecked } = lens;
  const staleId = useId();
  return (
    <div
      data-lens-block={block.id}
      className={cn(
        "flex flex-col gap-3",
        stale && "-mx-4 rounded-xl bg-stale-surface px-4 py-4 sm:-mx-5 sm:px-5",
      )}
    >
      {stale && (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[13px] text-stale">
          <p id={staleId} className="flex min-w-0 flex-1 basis-56 items-center gap-2">
            <span aria-hidden="true" className="size-2.5 shrink-0 rounded-full bg-stale" />
            {STALE_COPY[stale.reason]}
          </p>
          {stale.href && (
            <Link
              href={stale.href}
              className="inline-flex min-h-11 items-center rounded-lg border border-stale-line px-3 font-medium text-stale transition-colors hover:bg-ground"
            >
              See what changed
            </Link>
          )}
          {onProposeUpdate && (
            <button
              type="button"
              aria-describedby={staleId}
              disabled={proposeDisabled}
              onClick={() => onProposeUpdate(stale)}
              // Compose's panel needs a wide screen (mockup 02's filled stale button).
              className="inline-flex min-h-11 items-center rounded-lg bg-stale px-3 font-semibold text-ground transition-opacity hover:opacity-90 disabled:pointer-events-none disabled:opacity-50 max-lg:hidden"
            >
              Propose update
            </button>
          )}
        </div>
      )}
      {/* Only the block's text is the block, so Lens's lines never end up in an Ask quote. */}
      <BlockWrapper block={block}>
        <ReadBlock block={block} traced />
      </BlockWrapper>
      {citations.length > 0 && (
        <p className="text-xs text-muted">
          <span>Sources</span>{" "}
          {citations.map((citation, i) => (
            <Citation key={citation.source_id} n={i + 1} citation={citation} />
          ))}
        </p>
      )}
      {unchecked && <p className="text-xs text-muted">Couldn&apos;t check this block&apos;s sources.</p>}
    </div>
  );
}

/**
 * The floating Ask just above a selection in a text block (DESIGN.md, Thread
 * card (Ask)). It watches the selection itself, so following it as the page
 * scrolls re-renders only this button, not the whole doc.
 */
function AskAboutSelection({
  articleRef,
  onAsk,
}: {
  articleRef: RefObject<HTMLElement | null>;
  onAsk: (selection: TextSelection) => void;
}) {
  const selection = useTextSelection(articleRef);
  if (!selection) return null;
  const { rect } = selection;
  return (
    <button
      type="button"
      aria-label="Ask about the selected text"
      // Pressing it mustn't clear the selection it asks about.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onAsk(selection)}
      style={{
        top: Math.max(8, rect.top - 48),
        left: Math.max(8, rect.left + rect.width / 2),
      }}
      className="fixed z-40 inline-flex h-9 pointer-coarse:h-11 -translate-x-1/2 items-center gap-1.5 rounded-[10px] bg-surface-3 px-3 text-[13px] font-semibold text-fg shadow-float transition-colors hover:bg-surface-4 max-lg:hidden"
    >
      <MessageCircleQuestion aria-hidden="true" className="size-4" strokeWidth={1.6} />
      Ask
    </button>
  );
}
