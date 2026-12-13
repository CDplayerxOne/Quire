import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

// DESIGN.md, Buttons. Main buttons are never indigo: primary is the text colour on
// the ground (white on black, black on white). The focus ring comes from the
// global :focus-visible rule in globals.css.
const variants = {
  primary: "bg-fg font-semibold text-ground hover:bg-body",
  secondary:
    "border border-line-strong bg-transparent font-medium text-body hover:bg-surface-3 hover:text-fg",
  ghost: "bg-transparent font-medium text-body hover:bg-surface-3 hover:text-fg",
  destructive:
    "border border-destructive-line bg-transparent font-medium text-destructive hover:bg-surface-3",
};

// Radius lives in the sizes, not the base, so buttonVariants() never returns two
// conflicting radius classes when it's used without cn().
const sizes = {
  default: "h-8 rounded-lg px-3",
  // Main calls to action.
  lg: "h-11 rounded-lg px-5",
  // Icon-only: pass an aria-label.
  icon: "size-11 rounded-full",
};

const buttonVariants = cva(
  // 44px touch targets on phones and touch screens, whatever the size.
  "inline-flex items-center justify-center gap-2 whitespace-nowrap text-sm transition-colors disabled:pointer-events-none disabled:opacity-50 max-sm:min-h-11 pointer-coarse:min-h-11 [&_svg]:pointer-events-none [&_svg]:size-4 [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        ...variants,
        // RE:ZERO names, kept until the pages using them are replaced.
        default: variants.primary,
        outline: variants.secondary,
      },
      size: {
        ...sizes,
        // RE:ZERO name, kept until the pages using it are replaced.
        sm: sizes.default,
      },
    },
    defaultVariants: {
      variant: "primary",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp
        className={cn(buttonVariants({ variant, size, className }))}
        ref={ref}
        {...props}
      />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
