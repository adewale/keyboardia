// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { getStepDuration } from '../audio/timing-calculations';
import { STEP_COUNT_OPTIONS } from '../types';
import { StepCountDropdown } from './StepCountDropdown';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it('gives each preset its duration on the sixteenth-note grid and selects its step count', () => {
  // jsdom does not lay out the menu or implement scrolling.
  const scroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: vi.fn() });
  try {
    const select = vi.fn();
    render(<StepCountDropdown value={12} onChange={select} />);
    const trigger = screen.getByRole('button');
    expect(trigger.title).toBe('12 steps (3 beats)');
    expect(trigger.getAttribute('aria-label')).toBe('12 steps, 3 beats');
    fireEvent.click(trigger);
    expect(screen.getByText('Groups of 3')).toBeTruthy();
    const options = screen.getAllByRole('option');
    const counts = options.map(option => Number(option.querySelector('.option-value')?.textContent));
    expect([...counts].sort((a, b) => a - b)).toEqual(STEP_COUNT_OPTIONS);

    // At 60 BPM one beat lasts one second. Read the displayed duration
    // independently of the dropdown's label table.
    const fractions: Record<string, number> = { '¼': 0.25, '½': 0.5, '¾': 0.75 };
    for (const [index, option] of options.entries()) {
      const label = option.querySelector('.option-label')!.textContent!;
      const match = /^(\d*)([¼½¾]?) (beat|bar)s?$/.exec(label);
      expect(match, label).not.toBeNull();
      const [, whole, fraction, unit] = match!;
      const length = Number(whole) + (fractions[fraction] ?? 0);
      expect(length * (unit === 'bar' ? 4 : 1), label).toBe(counts[index] * getStepDuration(60));
    }
    fireEvent.click(screen.getByRole('option', { name: '24 steps, 6 beats' }));
    expect(select).toHaveBeenCalledWith(24);
  } finally {
    if (scroll) Object.defineProperty(Element.prototype, 'scrollIntoView', scroll);
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  }
});
