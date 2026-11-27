// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { CopyStatus, COPY_STATUS_RESULT_MS } from './CopyStatus';

afterEach(cleanup);

const css = readFileSync(resolve(__dirname, 'CopyStatus.css'), 'utf8');

describe('CopyStatus', () => {
  it('is a polite live region that is in the document while it has nothing to say', () => {
    render(<CopyStatus message={null} />);
    const status = screen.getByRole('status');
    expect(status.getAttribute('aria-live')).toBe('polite');
    expect(status.textContent).toBe('');
    // Empty, it has no children at all, which is what hides it.
    expect(status.childNodes).toHaveLength(0);
    expect(css).toMatch(/\.copy-status:empty\s*\{\s*display:\s*none;/);
  });

  it('names the source of a pending copy and says how to finish or cancel it', () => {
    render(<CopyStatus message={{ kind: 'copying', source: 'Piano' }} />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('Copying Piano. Press Paste on another row; Copy again or Esc cancels.');
    expect(status.querySelector('b')?.textContent).toBe('Piano');
    expect(status.getAttribute('data-kind')).toBe('copying');
    expect(status.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
  });

  it('confirms a paste with both track names', () => {
    render(<CopyStatus message={{ kind: 'pasted', source: 'Piano', target: 'Bass' }} />);
    const status = screen.getByRole('status');
    expect(status.textContent).toBe('Pasted Piano into Bass.');
    expect(Array.from(status.querySelectorAll('b')).map(b => b.textContent)).toEqual(['Piano', 'Bass']);
  });

  it('confirms a cancel', () => {
    render(<CopyStatus message={{ kind: 'cancelled' }} />);
    expect(screen.getByRole('status').textContent).toBe('Copy cancelled.');
  });

  it('never moves the grid: the line hangs from an anchor with no height', () => {
    expect(css).toMatch(/\.copy-status-anchor\s*\{[^}]*height:\s*0;/);
    expect(css).toMatch(/\.copy-status\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*0;/);
  });

  it('keeps a paste up longer than a cancel', () => {
    expect(COPY_STATUS_RESULT_MS).toEqual({ pasted: 4000, cancelled: 2500 });
  });
});
