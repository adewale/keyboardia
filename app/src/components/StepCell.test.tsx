// @vitest-environment jsdom
/**
 * StepCell Unit Tests
 *
 * Tests for StepCell component rendering, tooltip generation, and accessibility.
 * Replaces E2E tests in e2e/plock-editor.spec.ts and e2e/accessibility.spec.ts
 * that only checked tooltip attributes and accessibility properties.
 *
 * @see src/components/StepCell.tsx
 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { fireEvent, render, screen, cleanup } from '@testing-library/react';
import * as fs from 'fs';
import * as path from 'path';
import { StepCell } from './StepCell';
import type { StepMark } from './step-marks';

/** The mark of a step that is off and stores no lock. */
const NO_MARK: StepMark = {
  level: null, pitch: null, tieFromPrevious: false, tieToNext: false, envelopeOnly: false, keptLock: false,
};
/** The mark of a plain active step: full level, nothing else. */
const NOTE: StepMark = { ...NO_MARK, level: 1 };

// Clean up after each test to prevent element accumulation
afterEach(() => {
  cleanup();
});

// Mock the useLongPress hook to simplify testing
vi.mock('../hooks/useLongPress', () => ({
  useLongPress: () => ({
    onPointerDown: vi.fn(),
    onPointerUp: vi.fn(),
    onPointerLeave: vi.fn(),
    onPointerCancel: vi.fn(),
  }),
}));

describe('StepCell', () => {
  const defaultProps = {
    active: false,
    playing: false,
    stepIndex: 0,
    parameterLock: null,
    swing: 0,
    selected: false,
    mark: NO_MARK,
    onClick: vi.fn(),
    onSelect: vi.fn(),
  };

  describe('Tooltip Content Generation', () => {
    it('SC-T01: inactive step has no tooltip', () => {
      render(<StepCell {...defaultProps} active={false} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toBeNull();
    });

    it('SC-T02: active step shows step number in tooltip', () => {
      render(<StepCell {...defaultProps} active={true} stepIndex={0} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toContain('Step 1');
    });

    it('SC-T03: active step shows pitch 0 correctly', () => {
      render(<StepCell {...defaultProps} active={true} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toContain('Pitch: 0');
    });

    it('SC-T04: active step shows positive pitch with + sign', () => {
      render(
        <StepCell
          {...defaultProps}
          active={true}
          parameterLock={{ pitch: 5 }}
        />
      );
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toContain('Pitch: +5');
    });

    it('SC-T05: active step shows negative pitch with - sign', () => {
      render(
        <StepCell
          {...defaultProps}
          active={true}
          parameterLock={{ pitch: -3 }}
        />
      );
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toContain('Pitch: -3');
    });

    it('SC-T06: active step shows volume as percentage', () => {
      render(<StepCell {...defaultProps} active={true} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toContain('Vol: 100%');
    });

    it('SC-T07: active step shows reduced volume percentage', () => {
      render(
        <StepCell
          {...defaultProps}
          active={true}
          parameterLock={{ volume: 0.5 }}
        />
      );
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toContain('Vol: 50%');
    });

    it('SC-T08: tooltip includes edit instruction', () => {
      render(<StepCell {...defaultProps} active={true} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toContain('Shift+Click to edit');
    });

    it('SC-T09: tied step shows tie indicator in tooltip', () => {
      render(
        <StepCell
          {...defaultProps}
          active={true}
          parameterLock={{ tie: true }}
        />
      );
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toContain('Tied');
    });

    it('SC-T10: step 10 shows Step 10 in tooltip (1-indexed)', () => {
      render(<StepCell {...defaultProps} active={true} stepIndex={9} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('title')).toContain('Step 10');
    });
  });

  describe('Accessibility Attributes', () => {
    it('SC-A00: handles the detail=0 click emitted by native keyboard activation', () => {
      const onClick = vi.fn();
      render(<StepCell {...defaultProps} onClick={onClick} />);
      const button = screen.getByRole('button');

      fireEvent.click(button, { detail: 0 });

      expect(onClick).toHaveBeenCalledOnce();
    });

    it('SC-A00a: ignores pointer-generated clicks because pointerdown owns painting', () => {
      const onClick = vi.fn();
      render(<StepCell {...defaultProps} onClick={onClick} />);

      fireEvent.click(screen.getByRole('button'), { detail: 1 });

      expect(onClick).not.toHaveBeenCalled();
    });

    it('SC-A00b: removes read-only steps from keyboard activation', () => {
      const onClick = vi.fn();
      render(<StepCell {...defaultProps} disabled onClick={onClick} />);
      const button = screen.getByRole('button');

      expect((button as HTMLButtonElement).disabled).toBe(true);
      fireEvent.click(button, { detail: 0 });
      expect(onClick).not.toHaveBeenCalled();
    });

    it('SC-A01: renders as a button element', () => {
      render(<StepCell {...defaultProps} />);
      const button = screen.getByRole('button');
      expect(button).toBeDefined();
    });

    it('SC-A02: has aria-label with step number', () => {
      render(<StepCell {...defaultProps} stepIndex={0} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('aria-label')).toContain('Step 1');
    });

    it('SC-A03: aria-label indicates inactive state', () => {
      render(<StepCell {...defaultProps} active={false} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('aria-label')).toContain('inactive');
    });

    it('SC-A04: aria-label indicates active state', () => {
      render(<StepCell {...defaultProps} active={true} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('aria-label')).toContain('active');
    });

    it('SC-A05: aria-label indicates parameter lock presence', () => {
      render(
        <StepCell
          {...defaultProps}
          active={true}
          parameterLock={{ pitch: 5 }}
        />
      );
      const button = screen.getByRole('button');
      expect(button.getAttribute('aria-label')).toContain('has parameter lock');
    });

    it('SC-A06: has data-step-index attribute', () => {
      render(<StepCell {...defaultProps} stepIndex={7} />);
      const button = screen.getByRole('button');
      expect(button.getAttribute('data-step-index')).toBe('7');
    });
  });

  describe('CSS Classes', () => {
    it('SC-C01: has step-cell base class', () => {
      render(<StepCell {...defaultProps} />);
      const button = screen.getByRole('button');
      expect(button.classList.contains('step-cell')).toBe(true);
    });

    it('SC-C02: has active class when active', () => {
      render(<StepCell {...defaultProps} active={true} />);
      const button = screen.getByRole('button');
      expect(button.classList.contains('active')).toBe(true);
    });

    it('SC-C03: has playing class when playing', () => {
      render(<StepCell {...defaultProps} playing={true} />);
      const button = screen.getByRole('button');
      expect(button.classList.contains('playing')).toBe(true);
    });

    it('SC-C04: has beat-start class on beat boundaries', () => {
      render(<StepCell {...defaultProps} stepIndex={0} />);
      const button = screen.getByRole('button');
      expect(button.classList.contains('beat-start')).toBe(true);
    });

    it('SC-C05: no beat-start class on non-beat steps', () => {
      render(<StepCell {...defaultProps} stepIndex={1} />);
      const button = screen.getByRole('button');
      expect(button.classList.contains('beat-start')).toBe(false);
    });

    it('SC-C06: has selected class when selected', () => {
      render(<StepCell {...defaultProps} selected={true} />);
      const button = screen.getByRole('button');
      expect(button.classList.contains('selected')).toBe(true);
    });

    it('SC-C07: has has-lock class when has parameter lock', () => {
      render(
        <StepCell
          {...defaultProps}
          parameterLock={{ pitch: 5 }}
        />
      );
      const button = screen.getByRole('button');
      expect(button.classList.contains('has-lock')).toBe(true);
    });

    it('SC-C08: has dimmed class when dimmed', () => {
      render(<StepCell {...defaultProps} dimmed={true} />);
      const button = screen.getByRole('button');
      expect(button.classList.contains('dimmed')).toBe(true);
    });
  });

  describe('Lock Marks', () => {
    const css = fs.readFileSync(path.resolve(__dirname, 'StepCell.css'), 'utf8');
    /** The declarations of the first rule whose selector is exactly `selector`. */
    const rule = (selector: string) => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
      if (!match) throw new Error(`No rule for ${selector}`);
      return match[1];
    };
    const cell = () => screen.getByRole('button');

    it('SC-M01: an active cell carries its level as --note-velocity', () => {
      render(<StepCell {...defaultProps} active mark={{ ...NOTE, level: 0.3 }} />);
      expect(cell().style.getPropertyValue('--note-velocity')).toBe('0.3');
    });

    it('SC-M02: a step that is off carries no level', () => {
      render(<StepCell {...defaultProps} />);
      expect(cell().style.getPropertyValue('--note-velocity')).toBe('');
    });

    it('SC-M03: the level is one gradient on the cell: accent up to the volume, the dim tint above', () => {
      const fill = rule('.step-cell.active').replace(/\s+/g, ' ');
      expect(fill).toContain(
        'background: linear-gradient(to top, var(--note-velocity-accent) calc(var(--note-velocity, 1) * 100%), var(--note-velocity-dim) 0);',
      );
      // Hover and selection keep the level: neither replaces the fill.
      expect(rule('.step-cell.active:hover')).not.toMatch(/background/);
      expect(rule('.step-cell.active.selected')).not.toMatch(/background/);
    });

    it('SC-M04: a pitch lock is a badge with an arrow and the semitones', () => {
      const { rerender } = render(<StepCell {...defaultProps} active mark={{ ...NOTE, pitch: 7 }} />);
      expect(screen.getByTestId('step-pitch-badge').textContent).toBe('↑7');
      rerender(<StepCell {...defaultProps} active mark={{ ...NOTE, pitch: -5 }} />);
      expect(screen.getByTestId('step-pitch-badge').textContent).toBe('↓5');
      // The badge is decoration: the cell's label and tooltip carry the value.
      expect(screen.getByTestId('step-pitch-badge').getAttribute('aria-hidden')).toBe('true');
      expect(rule('.step-pitch-badge')).toMatch(/font-family:\s*var\(--font-mono\);\s*font-size:\s*10px;\s*font-weight:\s*600;/);
    });

    it('SC-M05: no badge without a pitch to show', () => {
      render(<StepCell {...defaultProps} active mark={NOTE} parameterLock={{ volume: 0.5 }} />);
      expect(screen.queryByTestId('step-pitch-badge')).toBeNull();
    });

    it('SC-M06: a tied cell is fused to the one before it by a bridge across the 3px gap', () => {
      render(<StepCell {...defaultProps} active stepIndex={3} mark={{ ...NOTE, tieFromPrevious: true }} parameterLock={{ tie: true }} />);
      expect(cell().classList.contains('tie')).toBe(true);
      expect(cell().classList.contains('tie-next')).toBe(false);
      expect(screen.getByTestId('step-tie-bridge')).toBeTruthy();
      expect(cell().style.getPropertyValue('--tie-gap')).toBe('3px');
      expect(rule('.step-cell.tie')).toMatch(/border-left-width:\s*0 !important;/);
      const bridge = rule('.step-tie-bridge');
      expect(bridge).toMatch(/left:\s*calc\(-1 \* var\(--tie-gap, 3px\)\);/);
      expect(bridge).toMatch(/width:\s*var\(--tie-gap, 3px\);/);
      // The bridge takes the cell's own fill and border colour.
      expect(bridge).toMatch(/background:\s*inherit;/);
      expect(bridge).toMatch(/border-color:\s*inherit;/);
    });

    it('SC-M07: the cell before a tie loses its right edge and draws no bridge of its own', () => {
      render(<StepCell {...defaultProps} active mark={{ ...NOTE, tieToNext: true }} />);
      expect(cell().classList.contains('tie-next')).toBe(true);
      expect(cell().classList.contains('tie')).toBe(false);
      expect(screen.queryByTestId('step-tie-bridge')).toBeNull();
      expect(rule('.step-cell.tie-next')).toMatch(/border-right-width:\s*0 !important;/);
    });

    it('SC-M08: a tie across a page boundary bridges the page gap too', () => {
      render(<StepCell {...defaultProps} active stepIndex={16} mark={{ ...NOTE, tieFromPrevious: true }} />);
      expect(cell().style.getPropertyValue('--tie-gap')).toBe('11px');
    });

    it('SC-M09: the bridge follows swing, which moves odd steps to the right', () => {
      // An odd, swung cell sits 4px further right at 50% swing: the gap grows.
      const { rerender } = render(<StepCell {...defaultProps} active swing={50} stepIndex={3} mark={{ ...NOTE, tieFromPrevious: true }} />);
      expect(cell().style.getPropertyValue('--tie-gap')).toBe('7px');
      // An even cell after a swung one: the gap closes, and never goes negative.
      rerender(<StepCell {...defaultProps} active swing={50} stepIndex={4} mark={{ ...NOTE, tieFromPrevious: true }} />);
      expect(cell().style.getPropertyValue('--tie-gap')).toBe('0px');
    });

    it('SC-M10: an envelope-only lock is a corner fold', () => {
      const { rerender } = render(<StepCell {...defaultProps} active mark={{ ...NOTE, envelopeOnly: true }} parameterLock={{ attack: 0.2 }} />);
      expect(screen.getByTestId('step-envelope-fold')).toBeTruthy();
      rerender(<StepCell {...defaultProps} active mark={NOTE} />);
      expect(screen.queryByTestId('step-envelope-fold')).toBeNull();
    });

    it('SC-M11: a lock kept on a step that is off is dashed, with its badge dimmed', () => {
      render(<StepCell {...defaultProps} mark={{ ...NO_MARK, keptLock: true, pitch: -12 }} parameterLock={{ pitch: -12 }} />);
      expect(cell().classList.contains('kept-lock')).toBe(true);
      expect(cell().classList.contains('active')).toBe(false);
      expect(screen.getByTestId('step-pitch-badge').textContent).toBe('↓12');
      expect(rule('.step-cell.kept-lock:not(.active)')).toMatch(/border-style:\s*dashed;/);
      expect(rule('.step-cell:not(.active) .step-pitch-badge')).toMatch(/opacity:\s*0\.55;/);
    });

    it('SC-M12: the old encodings are gone: no lock border, coloured badge, contour or white wash', () => {
      render(
        <StepCell
          {...defaultProps}
          active
          mark={{ ...NOTE, level: 0.5, pitch: 5, tieFromPrevious: true }}
          parameterLock={{ pitch: 5, volume: 0.5, tie: true }}
        />,
      );
      expect(cell().querySelector('.lock-badges, .lock-badge, .velocity-fill, .step-contour')).toBeNull();
      expect(cell().classList.contains('has-tie')).toBe(false);
      for (const selector of ['.lock-badge', '.velocity-fill', '.step-contour', '.has-tie']) {
        expect(css).not.toContain(selector);
      }
      expect(css).not.toMatch(/\.step-cell(\.active)?\.has-lock\s*\{/);
      expect(css).not.toContain('var(--color-purple)');
    });
  });
});
