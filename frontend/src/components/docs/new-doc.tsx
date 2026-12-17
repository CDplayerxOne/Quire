"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "next/navigation";

import { ApiError } from "@/lib/api";

import { createDoc, docHref, docKey, docsKey } from "./docs-api";
import { SignInAgain } from "./SignInAgain";

const BLANK_DOC = { title: "Untitled doc", blocks: [{ type: "text" as const, markdown: "" }] };

/** New doc: creates a blank doc in the workspace and opens it in edit mode. */
export function useNewDoc(workspaceId: string | undefined) {
  const router = useRouter();
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => {
      if (!workspaceId) throw new Error("No workspace to create a doc in");
      return createDoc(workspaceId, BLANK_DOC);
    },
    onSuccess: (doc) => {
      queryClient.setQueryData(docKey(doc.id), doc);
      void queryClient.invalidateQueries({ queryKey: docsKey(doc.workspace_id) });
      router.push(`${docHref(doc.id)}?edit=1`);
    },
  });
}

/** Why New doc failed. `next` is where to come back to after signing in again. */
export function NewDocError({ error, next }: { error: unknown; next: string }) {
  return (
    <p role="alert" className="text-body">
      {error instanceof ApiError && error.status === 401 ? (
        <>
          Your session ended. <SignInAgain next={next} />.
        </>
      ) : (
        "Couldn't create a doc. Check your connection and try again."
      )}
    </p>
  );
}
