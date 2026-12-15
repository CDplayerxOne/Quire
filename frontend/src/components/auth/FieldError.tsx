import { CircleAlert } from "lucide-react";
import type { ReactNode } from "react";

interface FieldErrorProps {
  /** Point the field's `errorId` here so the message is read with it. */
  id: string;
  children: ReactNode;
}

/**
 * The message under an invalid field (DESIGN.md, Text fields): 13px text in the
 * text colour, led by a 14px alert icon. No status colour, so it reads the same
 * in both themes and doesn't lean on colour alone.
 */
export function FieldError({ id, children }: FieldErrorProps) {
  return (
    <p id={id} role="alert" className="flex items-start gap-1.5 text-[13px] leading-5 text-fg">
      <CircleAlert aria-hidden="true" className="mt-[3px] size-3.5 shrink-0" strokeWidth={1.6} />
      <span>{children}</span>
    </p>
  );
}
