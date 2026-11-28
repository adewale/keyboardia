// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import * as icons from './index';

const expectedNames = [
  'Add',
  'AudioWarning',
  'Check',
  'ChevronDown',
  'ChevronLeft',
  'ChevronRight',
  'ChevronUp',
  'Clear',
  'Close',
  'Copy',
  'CopyLink',
  'Delete',
  'FxActive',
  'FxBypass',
  'LaneView',
  'Minus',
  'NotesView',
  'Paste',
  'Play',
  'PlayerJoin',
  'PlayerLeave',
  'Qr',
  'RotateDevice',
  'ScaleLock',
  'ScaleUnlock',
  'Scissors',
  'Share',
  'Stop',
  'Tools',
  'Warning',
] as const;

afterEach(cleanup);

describe('semantic icon exports', () => {
  it('exposes only the production vocabulary', () => {
    expect(Object.keys(icons).sort()).toEqual([...expectedNames].sort());
  });

  it.each(Object.entries(icons))(
    'renders %s as a currentColor SVG at the requested size',
    (_name, Icon) => {
      render(<Icon data-testid="icon" size={18} aria-hidden="true" />);
      const svg = screen.getByTestId('icon');

      expect(svg.tagName.toLowerCase()).toBe('svg');
      expect(svg.getAttribute('width')).toBe('18');
      expect(svg.getAttribute('height')).toBe('18');
      expect(svg.getAttribute('stroke')).toBe('currentColor');
      expect(svg.getAttribute('aria-hidden')).toBe('true');
    },
  );

  it.each([
    ['Close', icons.Close, 'lucide-x'],
    ['Play', icons.Play, 'lucide-play'],
    ['Stop', icons.Stop, 'lucide-square'],
    ['QR code', icons.Qr, 'lucide-qr-code'],
    ['Scale lock', icons.ScaleLock, 'lucide-lock'],
    ['Tools', icons.Tools, 'lucide-settings'],
    ['Copy', icons.Copy, 'lucide-copy'],
    ['Paste', icons.Paste, 'lucide-clipboard-paste'],
    ['Clear', icons.Clear, 'lucide-eraser'],
    ['Delete', icons.Delete, 'lucide-trash-2'],
  ])('maps %s to the intended Lucide glyph', (_name, Icon, className) => {
    render(<Icon data-testid="icon" aria-hidden="true" />);
    expect(screen.getByTestId('icon').classList.contains(className)).toBe(true);
  });

  it.each([
    ['Notes view', icons.NotesView, 'keyboardia-notes-view'],
    ['Lane view', icons.LaneView, 'keyboardia-lane-view'],
  ])('draws the custom %s glyph to Lucide\'s rules', (_name, Icon, className) => {
    render(<Icon data-testid="icon" size={16} aria-hidden="true" />);
    const svg = screen.getByTestId('icon');
    expect(svg.classList.contains(className)).toBe(true);
    expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
    expect(svg.getAttribute('stroke-width')).toBe('2');
    expect(svg.getAttribute('stroke-linecap')).toBe('round');
    expect(svg.getAttribute('stroke-linejoin')).toBe('round');
    expect(svg.getAttribute('fill')).toBe('none');
    expect(svg.querySelector('[fill]:not(svg)')).toBeNull();
  });
});
