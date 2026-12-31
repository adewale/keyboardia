// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { TrackRow } from './TrackRow';
import type { Track } from '../types';

afterEach(cleanup);

describe('TrackRow pitch panel playback', () => {
  it.each(['Grid', 'Piano Roll'])('pauses the hidden %s playhead and resumes at the current note', (view) => {
    const track: Track = {
      id: 'lead',
      name: 'Lead',
      sampleId: 'synth:lead',
      steps: [true, true, ...Array(126).fill(false)],
      parameterLocks: [{ pitch: 1 }, { pitch: 2 }, ...Array(126).fill(null)],
      volume: 1,
      muted: false,
      soloed: false,
      transpose: 0,
      stepCount: 16,
    };
    const props = {
      track,
      trackIndex: 0,
      swing: 0,
      anySoloed: false,
      hasSteps: true,
      canDelete: true,
      isCopySource: false,
      isCopyTarget: false,
      onToggleStep: vi.fn(),
      onToggleMute: vi.fn(),
      onToggleSolo: vi.fn(),
      onClear: vi.fn(),
      onDelete: vi.fn(),
      onStartCopy: vi.fn(),
      onCopyTo: vi.fn(),
      onSetParameterLock: vi.fn(),
    };
    const row = render(<TrackRow {...props} currentStep={0} />);
    const toggle = row.container.querySelector('.expand-toggle')!;
    const panel = row.container.querySelector('#pitch-panel-lead')!;
    fireEvent.click(toggle);
    fireEvent.click(screen.getByText(view));
    const notes = panel.querySelectorAll('.note');
    expect(notes).toHaveLength(2);
    const firstPlaying = panel.querySelector('.playing');
    expect(firstPlaying).toBeTruthy();
    fireEvent.click(toggle);
    expect(panel.getAttribute('aria-hidden')).toBe('true');
    row.rerender(<TrackRow {...props} currentStep={1} />);
    expect(row.container.querySelectorAll('.contour-dot')[1].classList.contains('playing')).toBe(true);
    expect(panel.querySelector('.playing')).toBeNull();
    fireEvent.click(toggle);
    expect(panel.querySelector('.playing')).toBeTruthy();
    expect(panel.querySelector('.playing')).not.toBe(firstPlaying);
  });
});
