"use client";

import { useId, type InputHTMLAttributes, type ReactNode, type Ref } from "react";

import { cn } from "@/lib/utils";

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  label: string;
  /** A short hint under the field, read out with it. */
  hint?: string;
  /** The id of an error message about this field: marks it invalid and reads it out with it. */
  errorId?: string;
  /** The error message to show under the input, usually a FieldError whose id is `errorId`. */
  error?: ReactNode;
  ref?: Ref<HTMLInputElement>;
}

/**
 * A labelled input (DESIGN.md, Text fields): 44px tall, radius 8, strong border.
 * Invalid, the border turns to the text colour with a 1px inset ring, so it reads
 * 2px without shifting the layout; the accent focus ring still shows on top.
 */
export function TextField({ label, hint, errorId, error, className, ...props }: TextFieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  // The error comes first: it says what to fix.
  const describedBy = [errorId, hintId].filter(Boolean).join(" ") || undefined;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-sm font-medium text-fg">
        {label}
      </label>
      <input
        id={id}
        aria-describedby={describedBy}
        aria-invalid={errorId ? true : undefined}
        className={cn(
          "h-11 w-full rounded-lg border border-line-strong bg-surface-1 px-3 text-base text-fg placeholder:text-muted disabled:opacity-50 sm:text-sm",
          "aria-[invalid=true]:border-fg aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-fg aria-[invalid=true]:ring-inset",
          className,
        )}
        {...props}
      />
      {error}
      {hint && (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}
