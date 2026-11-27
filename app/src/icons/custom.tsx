/**
 * Glyphs Lucide has no equivalent for, drawn to Lucide's rules so they sit
 * beside its icons unnoticed: a 24px grid, a 2px stroke in currentColor,
 * round caps and joins, and no fills (specs/ICON-SYSTEM.md).
 */
import { forwardRef, type ReactNode } from 'react';
import type { LucideProps } from 'lucide-react';

function customIcon(name: string, paths: ReactNode) {
  const Icon = forwardRef<SVGSVGElement, LucideProps>(function Icon(
    { size = 24, color = 'currentColor', strokeWidth = 2, absoluteStrokeWidth, className, children, ...rest },
    ref,
  ) {
    const stroke = absoluteStrokeWidth ? (Number(strokeWidth) * 24) / Number(size) : strokeWidth;
    return (
      <svg
        ref={ref}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeLinejoin="round"
        className={['lucide', `keyboardia-${name}`, className].filter(Boolean).join(' ')}
        {...rest}
      >
        {paths}
        {children}
      </svg>
    );
  });
  Icon.displayName = name;
  return Icon;
}

/** The Notes view (piano roll): a keyboard, two outlined black keys, white-key joins below them. */
export const NotesView = customIcon('notes-view', (
  <>
    <rect x="2" y="5" width="20" height="14" rx="2" />
    <path d="M7.5 5v6a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1V5M13.5 5v6a1 1 0 0 0 1 1h1a1 1 0 0 0 1-1V5M9 12v7M15 12v7" />
  </>
));

/** The velocity lane: four rising bars. */
export const LaneView = customIcon('lane-view', (
  <path d="M4.5 20v-4M9.5 20v-8M14.5 20V8M19.5 20V4" />
));
