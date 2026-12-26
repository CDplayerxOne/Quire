"use client";

import { useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
  type MouseEvent,
  type ReactNode,
} from "react";

import { SourcePicker } from "@/components/compose/SourcePicker";
import { Button } from "@/components/ui/button";
import { ApiError } from "@/lib/api";

import { buildHref, streamBuild, type BuildProgress, type BuildSectionStart } from "./build-api";
import { TITLE_CLASS } from "./DocBlocks";
import { docHref, docKey, docsHref, docsKey, useWorkspaces, type Workspace } from "./docs-api";
import { Markdown } from "./Markdown";
import { NewDocError, useNewDoc } from "./new-doc";
import { SignInAgain } from "./SignInAgain";
import { WorkspaceFrame } from "./WorkspaceFrame";

/** What leaving asks while a build runs. The server still stores the doc. */
export const BUILD_LEAVE_MESSAGE =
  "Leave while the doc is being built? It will still be saved to your docs when it's done.";

/** The longest brief the build route takes (backend: schemas.compose.Prompt). */
const MAX_BRIEF = 4000;

export interface BuildScreenProps {
  /** `?workspace=`; the first workspace when it isn't one of the person's. */
  workspaceId?: string;
  accountName?: string;
}

/**
 * New doc from a brief (DESIGN.md, New doc build; mockup 05): describe the
 * doc, pick which sources in Stacks it may use, and watch it stream in section by
 * section. The doc is stored only when the build finishes, then it opens.
 */
export function BuildScreen({ workspaceId, accountName }: BuildScreenProps) {
  const workspaces = useWorkspaces();

  if (workspaces.isPending || workspaces.isError) {
    return (
      <WorkspaceFrame workspaces={[]} current={null} accountName={accountName} location="New doc">
        <Column>
          {workspaces.isError ? (
            <div className="flex flex-col items-start gap-3">
              <p role="alert" className="text-body">
                Couldn&apos;t load your workspaces.
              </p>
              <Button
                type="button"
                variant="secondary"
                size="lg"
                onClick={() => void workspaces.refetch()}
              >
                Try again
              </Button>
            </div>
          ) : (
            <p className="text-sm text-muted">Loading…</p>
          )}
        </Column>
      </WorkspaceFrame>
    );
  }

  const current = workspaces.data.find((w) => w.id === workspaceId) ?? workspaces.data[0];

  if (!current) {
    return (
      <WorkspaceFrame workspaces={[]} current={null} accountName={accountName} location="New doc">
        <Column>
          <p className="text-body">
            A doc needs a workspace.{" "}
            <Link href="/docs" className="font-medium text-fg underline underline-offset-4">
              Create a workspace in Docs
            </Link>
          </p>
        </Column>
      </WorkspaceFrame>
    );
  }

  // Keyed by workspace: switching workspace starts a fresh form.
  return (
    <BuildForm
      key={current.id}
      workspaces={workspaces.data}
      current={current}
      accountName={accountName}
    />
  );
}

function Column({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex max-w-[680px] flex-col gap-6 px-6 py-12 sm:px-8">{children}</div>
  );
}

/** A section of the build as the screen tracks it: `markdown` is null until it's finished. */
interface SectionState extends BuildSectionStart {
  markdown: string | null;
}

type Phase = "idle" | "building" | "done";

/** Only section 0 can be the intro; a later bare "##" section has no heading text. */
function sectionLabel({ index, heading }: BuildSectionStart): string {
  return heading.trim() || (index === 0 ? "Introduction" : "Untitled section");
}

function upsert(sections: SectionState[], next: SectionState): SectionState[] {
  const rest = sections.filter((s) => s.index !== next.index);
  return [...rest, next].sort((a, b) => a.index - b.index);
}

function statusText(
  phase: Phase,
  progress: BuildProgress | null,
  sections: SectionState[],
): string {
  if (phase === "done") return "Opening the doc…";
  if (phase !== "building") return "";
  const writing = sections.findLast((s) => s.markdown === null);
  if (writing) return `Writing ${sectionLabel(writing)}…`;
  switch (progress?.step) {
    case "thinking":
      return "Thinking…";
    case "writing":
      return "Writing…";
    default:
      return "Reading your sources…";
  }
}

function BuildForm({
  workspaces,
  current,
  accountName,
}: {
  workspaces: Workspace[];
  current: Workspace;
  accountName?: string;
}) {
  const router = useRouter();
  const queryClient = useQueryClient();
  const newDoc = useNewDoc(current.id);
  const [brief, setBrief] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [phase, setPhase] = useState<Phase>("idle");
  const [progress, setProgress] = useState<BuildProgress | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [sections, setSections] = useState<SectionState[]>([]);
  const [error, setError] = useState<unknown>(null);
  const controller = useRef<AbortController | null>(null);
  const statusRef = useRef<HTMLParagraphElement>(null);
  const buildRef = useRef<HTMLButtonElement>(null);
  const briefId = useId();
  const hintId = useId();

  const building = phase === "building";
  const busy = phase !== "idle";
  const canBuild = !busy && brief.trim() !== "";

  // Leaving stops reading the stream; the server still finishes and stores the doc.
  useEffect(() => () => controller.current?.abort(), []);

  // Focus follows the build: to the status line as it starts, back to Build if it fails.
  useEffect(() => {
    if (building) statusRef.current?.focus();
  }, [building]);
  useEffect(() => {
    if (error !== null) buildRef.current?.focus();
  }, [error]);

  // Closing or reloading the tab mid-build gets the browser's own warning.
  useEffect(() => {
    if (!building) return;
    function onBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
    }
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [building]);

  async function build() {
    if (!canBuild) return;
    controller.current?.abort();
    const run = new AbortController();
    controller.current = run;
    setPhase("building");
    setError(null);
    setProgress(null);
    setTitle(null);
    setSections([]);
    try {
      const doc = await streamBuild(
        current.id,
        { brief, source_ids: picked },
        {
          signal: run.signal,
          onProgress: setProgress,
          onTitle: setTitle,
          onSectionStart: (s) => setSections((now) => upsert(now, { ...s, markdown: null })),
          onSection: (s) => setSections((now) => upsert(now, s)),
        },
      );
      setPhase("done");
      queryClient.setQueryData(docKey(doc.id), doc);
      void queryClient.invalidateQueries({ queryKey: docsKey(doc.workspace_id) });
      router.replace(docHref(doc.id));
    } catch (e) {
      if (run.signal.aborted) return;
      setError(e);
      setPhase("idle");
      // Nothing is being written any more: keep only the sections that finished.
      setSections((now) => now.filter((s) => s.markdown !== null));
    }
  }

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    void build();
  }

  // The frame's links (rail, workspace switcher) ask before leaving mid-build.
  // They're plain links, so one capturing listener covers them all.
  function guardLinks(event: MouseEvent) {
    if (!building) return;
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
      return;
    if (!(event.target instanceof Element)) return;
    const link = event.target.closest("a[href]");
    if (!link || link.getAttribute("target") === "_blank" || link.hasAttribute("download")) return;
    if (!window.confirm(BUILD_LEAVE_MESSAGE)) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  const finished = sections.filter(
    (s): s is SectionState & { markdown: string } => s.markdown !== null,
  );

  return (
    <div className="contents" onClickCapture={guardLinks}>
      <WorkspaceFrame
        workspaces={workspaces}
        current={current}
        accountName={accountName}
        location="New doc"
        onNewDoc={() => {
          if (!building || window.confirm(BUILD_LEAVE_MESSAGE)) newDoc.mutate();
        }}
        newDocPending={newDoc.isPending}
      >
        <Column>
          {/* Phones are read-only (SPEC §4), so the build is offered from 640px up. */}
          <p className="text-body sm:hidden">
            Build a doc on a larger screen.{" "}
            <Link
              href={docsHref(current.id)}
              className="inline-flex min-h-11 items-center font-medium text-fg underline underline-offset-4"
            >
              Back to Docs
            </Link>
          </p>

          <div className="flex flex-col gap-8 max-sm:hidden">
            <h1 className={TITLE_CLASS}>What should this doc be?</h1>

            <form onSubmit={onSubmit}>
              <fieldset disabled={busy} className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0">
                <div className="flex flex-col gap-2">
                  <label htmlFor={briefId} className="text-sm font-medium text-fg">
                    Describe the doc
                  </label>
                  <textarea
                    id={briefId}
                    rows={5}
                    maxLength={MAX_BRIEF}
                    value={brief}
                    onChange={(event) => setBrief(event.target.value)}
                    onKeyDown={(event) => {
                      if (
                        event.key === "Enter" &&
                        (event.ctrlKey || event.metaKey) &&
                        !event.nativeEvent.isComposing
                      ) {
                        event.preventDefault();
                        void build();
                      }
                    }}
                    aria-describedby={hintId}
                    placeholder="A study guide covering scheduling, virtual memory and concurrency, with practice questions."
                    className="w-full resize-y rounded-[10px] border border-line-strong bg-ground px-3 py-2.5 text-base text-fg placeholder:text-muted disabled:opacity-60 sm:text-sm"
                  />
                  <p id={hintId} className="text-xs text-muted">
                    Up to 4,000 characters.
                  </p>
                </div>

                <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
                  <legend className="mb-2 p-0 text-sm font-medium text-fg">Build from</legend>
                  <SourcePicker
                    workspaceId={current.id}
                    picked={picked}
                    onChange={setPicked}
                    hint="The build reads only the sources you pick."
                  />
                </fieldset>

                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <Button ref={buildRef} type="submit" size="lg" disabled={!canBuild}>
                    Build doc
                  </Button>
                  <span className="text-sm text-body">
                    or{" "}
                    <button
                      type="button"
                      disabled={newDoc.isPending}
                      onClick={() => newDoc.mutate()}
                      className="font-medium text-fg underline underline-offset-4 disabled:opacity-50 pointer-coarse:min-h-11"
                    >
                      start from a blank page
                    </button>
                  </span>
                </div>
              </fieldset>
            </form>

            {newDoc.isError && <NewDocError error={newDoc.error} next={buildHref(current.id)} />}
            {error !== null && <BuildError error={error} workspaceId={current.id} />}

            <p
              ref={statusRef}
              role="status"
              tabIndex={-1}
              className="flex items-center gap-2 text-[13px] text-body"
            >
              {building && (
                <span
                  aria-hidden="true"
                  className="h-1 w-6 shrink-0 animate-pulse rounded-full bg-accent motion-reduce:animate-none"
                />
              )}
              {statusText(phase, progress, sections) || null}
            </p>

            {sections.length > 0 && (
              <ol aria-label="Sections" className="flex flex-col gap-1.5 text-sm">
                {sections.map((s) => (
                  <li key={s.index} className={s.markdown === null ? "text-body" : "text-fg"}>
                    {s.markdown !== null && <span aria-hidden="true">✓ </span>}
                    <span className="[overflow-wrap:anywhere]">{sectionLabel(s)}</span>
                    {s.markdown === null ? (
                      <span className="text-muted"> · writing…</span>
                    ) : (
                      <span className="sr-only"> done</span>
                    )}
                  </li>
                ))}
              </ol>
            )}

            {(title !== null || finished.length > 0) && (
              <section
                aria-label="Preview"
                className="flex flex-col gap-6 border-t border-line-subtle pt-8"
              >
                {/* Model text: the title as text, sections through Markdown. */}
                {title !== null && (
                  <h2 className={`${TITLE_CLASS} [overflow-wrap:anywhere]`}>{title}</h2>
                )}
                {finished.map((s) => (
                  <Markdown key={s.index}>{s.markdown}</Markdown>
                ))}
              </section>
            )}
          </div>
        </Column>
      </WorkspaceFrame>
    </div>
  );
}

function mentionsSettings(detail: string): boolean {
  return /\bsettings\b/i.test(detail);
}

function BuildError({ error, workspaceId }: { error: unknown; workspaceId: string }) {
  const status = error instanceof ApiError ? error.status : -1;
  const detail = error instanceof ApiError ? error.detail : null;
  let message: ReactNode;
  if (status === 401) {
    message = (
      <>
        Your session ended. <SignInAgain next={buildHref(workspaceId)} /> to build a doc.
      </>
    );
  } else if (status === 0) {
    message = "The build lost its connection before it finished. Try again.";
  } else if (detail) {
    message = detail;
  } else {
    message = "Couldn't build this doc. Try again.";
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
