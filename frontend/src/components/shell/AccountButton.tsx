import { CircleUser } from "lucide-react";
import type { ButtonHTMLAttributes } from "react";

import { cn } from "@/lib/utils";

export interface AccountButtonProps extends Omit<
  ButtonHTMLAttributes<HTMLButtonElement>,
  "children" | "aria-label"
> {
  /** The signed-in person's name. Without one, a generic account icon shows. */
  name?: string;
}

/** First letters of the first and last words, so "Ada Byron King Lovelace" is "AL". */
function initialsOf(name: string | undefined): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "";
  const first = words[0][0];
  const last = words.length > 1 ? words[words.length - 1][0] : "";
  return (first + last).toUpperCase();
}

/** The account control at the bottom of the rail (DESIGN.md, Rail). */
export function AccountButton({ name, className, type = "button", ...props }: AccountButtonProps) {
  const initials = initialsOf(name);

  return (
    <button
      type={type}
      // The initials are decoration; the control is always announced as "Account".
      aria-label="Account"
      title={name?.trim() || undefined}
      className={cn(
        "flex size-11 items-center justify-center rounded-full text-xs font-semibold text-fg transition-colors hover:bg-surface-4",
        className,
      )}
      {...props}
    >
      {initials ? (
        <span
          aria-hidden="true"
          className="flex size-[30px] items-center justify-center rounded-full bg-surface-4"
        >
          {initials}
        </span>
      ) : (
        <CircleUser aria-hidden="true" className="size-5 text-muted" strokeWidth={1.6} />
      )}
    </button>
  );
}
