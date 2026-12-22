import * as React from "react";

/** Thin SVG disclosure chevron that rotates when expanded (replaces ▸/▾ text glyphs). */
export function Chevron({ open, size = 14, className = "" }: { open: boolean; size?: number; className?: string }) {
  return (
    <span className={`chevron ${open ? "chevron-open" : ""} ${className}`.trim()} aria-hidden="true">
      <svg
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
      >
        <path d="M9 6l6 6-6 6" />
      </svg>
    </span>
  );
}
