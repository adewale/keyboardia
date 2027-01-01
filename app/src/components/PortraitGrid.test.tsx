// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Track } from '../types';
import { PortraitGrid } from './PortraitGrid';

const track: Track = {
  id: 'track-1',
  name: 'Kick',
  sampleId: 'kick',
  steps: Array(128).fill(false),
  parameterLocks: Array(128).fill(null),
  volume: 1,
  muted: false,
  soloed: false,
  transpose: 0,
  stepCount: 16,
};

afterEach(cleanup);

describe('PortraitGrid semantics', () => {
  it('exposes tap-anywhere playback as a labelled native control', () => {
    const onPlayPause = vi.fn();
    const { container } = render(
      <PortraitGrid
        tracks={[track]}
        currentStep={-1}
        isPlaying={false}
        onPlayPause={onPlayPause}
        anySoloed={false}
      />,
    );

    // The grid itself is presentational: no role, no tab stop, and no click
    // handler on a non-interactive element.
    const grid = container.querySelector('.portrait-grid')!;
    expect(grid.getAttribute('role')).toBeNull();
    expect(grid.getAttribute('tabindex')).toBeNull();

    // The documented tap gesture lives on an accessible real button rather
    // than an aria-hidden control that can still receive pointer focus.
    const tapLayer = screen.getByRole('button', { name: 'Play' });
    expect(tapLayer.classList.contains('portrait-grid-tap-layer')).toBe(true);
    expect(tapLayer.getAttribute('aria-hidden')).toBeNull();
    expect(tapLayer.getAttribute('tabindex')).toBeNull();
    fireEvent.click(tapLayer);
    expect(onPlayPause).toHaveBeenCalledOnce();
  });

  it('updates the full-grid control name to match stop semantics', () => {
    render(
      <PortraitGrid
        tracks={[track]}
        currentStep={0}
        isPlaying={true}
        onPlayPause={vi.fn()}
        anySoloed={false}
      />,
    );

    expect(screen.getByRole('button', { name: 'Stop' })).toBeDefined();
  });

  it('exposes page selection state without triggering playback', () => {
    const onPlayPause = vi.fn();
    render(
      <PortraitGrid
        tracks={[track]}
        currentStep={-1}
        isPlaying={false}
        onPlayPause={onPlayPause}
        anySoloed={false}
      />,
    );

    const first = screen.getByRole('button', { name: 'View steps 1-8' });
    const second = screen.getByRole('button', { name: 'View steps 9-16' });
    expect(first.getAttribute('aria-pressed')).toBe('true');
    expect(second.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(second);
    expect(second.getAttribute('aria-pressed')).toBe('true');
    expect(onPlayPause).not.toHaveBeenCalled();
  });

  it.each([24, 32, 64, 128])('provides every page for a %i-step pattern', (stepCount) => {
    render(
      <PortraitGrid
        tracks={[{ ...track, stepCount }]}
        currentStep={-1}
        isPlaying={false}
        onPlayPause={vi.fn()}
        anySoloed={false}
      />,
    );

    expect(screen.getAllByRole('button', { name: /^View steps/ })).toHaveLength(stepCount / 8);
    expect(screen.getByRole('button', { name: `View steps ${stepCount - 7}-${stepCount}` })).toBeDefined();
  });

  it('follows the longest track through mixed polymeter pages', () => {
    const shortTrack = { ...track, steps: [...track.steps] };
    shortTrack.steps[0] = true;
    render(
      <PortraitGrid
        tracks={[shortTrack, { ...track, id: 'track-2', stepCount: 24 }]}
        currentStep={16}
        isPlaying={true}
        onPlayPause={vi.fn()}
        anySoloed={false}
      />,
    );

    expect(screen.getByText('17').classList.contains('active')).toBe(true);
    expect(screen.getByRole('button', { name: 'View steps 17-24' }).getAttribute('aria-pressed')).toBe('true');
    const shortRowFirstCell = document.querySelector('.portrait-track-row .portrait-step-cell')!;
    expect(shortRowFirstCell.getAttribute('data-step')).toBe('16');
    expect(shortRowFirstCell.getAttribute('data-track-step')).toBe('0');
    expect(shortRowFirstCell.classList.contains('active')).toBe(true);
    expect(shortRowFirstCell.classList.contains('playing')).toBe(true);
  });

  it.each([3, 12])('shows the active %i-step row under the playhead on later passes', stepCount => {
    const short = { ...track, stepCount, steps: [...track.steps] };
    short.steps[128 % stepCount] = true;
    const { container } = render(
      <PortraitGrid
        tracks={[short, { ...track, id: 'long', stepCount: 16 }]}
        currentStep={128}
        isPlaying={true}
        onPlayPause={vi.fn()}
        anySoloed={false}
      />,
    );
    const playing = container.querySelectorAll('.portrait-track-row:first-child .portrait-step-cell.playing');
    expect(playing).toHaveLength(1);
    expect(playing[0].getAttribute('data-step')).toBe('0');
    expect(playing[0].getAttribute('data-track-step')).toBe(String(128 % stepCount));
    expect(playing[0].classList.contains('active')).toBe(true);
  });

  it('does not store an invisible manual page selection during playback', () => {
    const playingProps = {
      tracks: [{ ...track, stepCount: 24 }],
      currentStep: 0,
      isPlaying: true,
      onPlayPause: vi.fn(),
      anySoloed: false,
    };
    const { rerender } = render(<PortraitGrid {...playingProps} />);
    const thirdPage = screen.getByRole('button', { name: 'View steps 17-24' });

    expect(thirdPage.hasAttribute('disabled')).toBe(true);
    fireEvent.click(thirdPage);
    rerender(<PortraitGrid {...playingProps} currentStep={-1} isPlaying={false} />);

    expect(screen.getByRole('button', { name: 'View steps 1-8' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'View steps 17-24' }).getAttribute('aria-pressed')).toBe('false');
  });

  it.each([24, 48, 128])('normalizes global step %i at the longest-pattern boundary', (currentStep) => {
    const { container } = render(
      <PortraitGrid
        tracks={[{ ...track, stepCount: 24 }]}
        currentStep={currentStep}
        isPlaying={true}
        onPlayPause={vi.fn()}
        anySoloed={false}
      />,
    );

    const displayStep = currentStep % 24;
    const pageStart = Math.floor(displayStep / 8) * 8 + 1;
    expect(screen.getByText(String(displayStep + 1)).classList.contains('active')).toBe(true);
    expect(screen.getByRole('button', { name: `View steps ${pageStart}-${pageStart + 7}` }).getAttribute('aria-pressed')).toBe('true');
    const glow = container.querySelector<HTMLElement>('.portrait-playhead-glow');
    expect(glow).not.toBeNull();
    expect(glow?.style.getPropertyValue('--playhead-column')).toBe(String(displayStep % 8 + 1));
  });

  it('clamps a stopped manual page after the longest track is removed', () => {
    const props = {
      currentStep: -1, isPlaying: false, onPlayPause: vi.fn(), anySoloed: false,
    };
    const { rerender } = render(
      <PortraitGrid tracks={[{ ...track, stepCount: 24 }]} {...props} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'View steps 17-24' }));

    rerender(<PortraitGrid tracks={[track]} {...props} />);

    expect(screen.queryByRole('button', { name: 'View steps 17-24' })).toBeNull();
    expect(screen.getByRole('button', { name: 'View steps 9-16' }).getAttribute('aria-pressed')).toBe('true');
  });

  it('does not render nonexistent steps on a partial final page', () => {
    const { container } = render(
      <PortraitGrid
        tracks={[{ ...track, stepCount: 18 }]}
        currentStep={-1}
        isPlaying={false}
        onPlayPause={vi.fn()}
        anySoloed={false}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: 'View steps 17-18' }));

    expect(screen.getByText('17')).toBeDefined();
    expect(screen.getByText('18')).toBeDefined();
    expect(screen.queryByText('19')).toBeNull();
    expect(container.querySelectorAll('.portrait-track-row [data-step]')).toHaveLength(2);
  });
});
