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
 *
 * Not a live region: after a failed submit the form moves focus to the field to
 * fix, which reads this message as its description (`aria-describedby`). A live
 * region as well would read it twice. Messages that aren't about a field (a rate
 * limit, a lost connection) stay alerts in the form.
 */
export function FieldError({ id, children }: FieldErrorProps) {
  return (
    <p id={id} className="flex items-start gap-2 text-[13px] leading-5 text-fg">
      <CircleAlert aria-hidden="true" className="mt-[3px] size-3.5 shrink-0" strokeWidth={1.6} />
      <span>{children}</span>
    </p>
  );
}
