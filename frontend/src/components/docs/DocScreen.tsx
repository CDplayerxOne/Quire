"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from "react";

import { COMPOSE_PANEL_ID, ComposePanel } from "@/components/compose/ComposePanel";
import { useCompose } from "@/components/compose/use-compose";
import { Button, buttonVariants } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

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

  const [editing, setEditing] = useState(startEditing);
  // Compose and Edit don't run at once, so an accepted change never makes
  // unsaved edits stale: Compose opens from read mode and disables Edit.
  const [composing, setComposing] = useState(false);
  const compose = useCompose(doc.id);
  // The version the edits started from: its revision goes with the next save.
  const [base, setBase] = useState(doc);
  const [draft, setDraft] = useState(() => draftOf(doc));
  const [titleError, setTitleError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);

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

  function closeCompose() {
    if (compose.running && !window.confirm(CLOSE_WHILE_RUNNING)) return;
    // Closing ends the session in the interface; a running call still
    // finishes on the server and is stored.
    compose.reset();
    setComposing(false);
    composeToggleRef.current?.focus();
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
      <Button
        type="button"
        variant={editing ? "primary" : "secondary"}
        aria-pressed={editing}
        disabled={leavingForNewDoc || composing}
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
          disabled={leavingForNewDoc}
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
              <DocArticle doc={doc} />
            )}
          </Column>
        </div>
        {composing && !editing && (
          <ComposePanel doc={doc} compose={compose} onClose={closeCompose} />
        )}
      </div>
    </WorkspaceFrame>
  );
}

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

function isEmpty(blocks: Block[]): boolean {
  return blocks.every((block) => block.type === "text" && !block.markdown.trim());
}

function DocArticle({ doc }: { doc: Doc }) {
  return (
    <article className="flex flex-col gap-6">
      <h1 className={TITLE_CLASS}>{doc.title}</h1>
      {isEmpty(doc.blocks) ? (
        <p className="text-muted">This doc is empty.</p>
      ) : (
        doc.blocks.map((block) => <ReadBlock key={block.id} block={block} />)
      )}
    </article>
  );
}
