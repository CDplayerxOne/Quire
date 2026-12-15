"use client";

import { useId, type InputHTMLAttributes, type Ref } from "react";

import { cn } from "@/lib/utils";

interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, "id"> {
  label: string;
  /** A short hint under the field, read out with it. */
  hint?: string;
  /** The id of an error message about this field: marks it invalid and reads it out with it. */
  errorId?: string;
  ref?: Ref<HTMLInputElement>;
}

/** A labelled input (DESIGN.md, Accessibility): 44px tall, radius 8, strong border. */
export function TextField({ label, hint, errorId, className, ...props }: TextFieldProps) {
  const id = useId();
  const hintId = hint ? `${id}-hint` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;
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
          className,
        )}
        {...props}
      />
      {hint && (
        <p id={hintId} className="text-xs text-muted">
          {hint}
        </p>
      )}
    </div>
  );
}
