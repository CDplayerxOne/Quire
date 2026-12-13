import { useId } from "react";

import { cn } from "@/lib/utils";

// Geometry from docs/design/logo-mono.svg (48×48 viewBox): ring centre (21, 20),
// radius 13; the ribbon is the Q's tail, rotated -45°.
const RIBBON_PATH = "M-4 0 H4 V20 L0 16.5 L-4 20 Z";
const RIBBON_TRANSFORM = "translate(25.95 24.95) rotate(-45)";
// The mask strokes the ribbon 2.6 units wider on each side to cut the gap in the ring.
const GAP_STROKE = 5.2;

/** Thicker strokes keep the ring legible at favicon and small sizes (DESIGN.md, Logo). */
function ringStroke(size: number): number {
  if (size <= 16) return 5.5;
  if (size <= 24) return 4.5;
  return 4;
}

export interface LogoProps {
  /** Rendered width and height in pixels. */
  size?: number;
  /** Accessible name. */
  label?: string;
  className?: string;
}

/** The Quire mark: a ring in the text colour with an accent ribbon. */
export function Logo({ size = 30, label = "Quire", className }: LogoProps) {
  // useId output contains characters that aren't safe in url(#…) references.
  const maskId = `quire-logo-${useId().replace(/[^A-Za-z0-9_-]/g, "")}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 48 48"
      width={size}
      height={size}
      role="img"
      aria-label={label}
      className={cn("shrink-0 text-fg", className)}
    >
      <title>{label}</title>
      <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="48" height="48">
        <rect width="48" height="48" fill="white" />
        <path
          d={RIBBON_PATH}
          transform={RIBBON_TRANSFORM}
          fill="black"
          stroke="black"
          strokeWidth={GAP_STROKE}
          strokeLinejoin="round"
        />
      </mask>
      <circle
        cx="21"
        cy="20"
        r="13"
        fill="none"
        stroke="currentColor"
        strokeWidth={ringStroke(size)}
        mask={`url(#${maskId})`}
      />
      <path d={RIBBON_PATH} transform={RIBBON_TRANSFORM} className="fill-accent" />
    </svg>
  );
}
