// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TrackNameEditor } from './TrackNameEditor';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('TrackNameEditor disclosure behavior', () => {
  it('exposes the landscape dock disclosure state and supports immediate keyboard activation', () => {
    const onClickOverride = vi.fn();
    render(
      <TrackNameEditor
        name="Kick"
        instrumentName="Kick"
        sampleId="kick"
        canRename={false}
        onSave={vi.fn()}
        onPreview={vi.fn()}
        onClickOverride={onClickOverride}
        disclosureExpanded={false}
        disclosureControls="editor-dock"
      />,
    );

    const trigger = screen.getByRole('button', { name: 'Kick' });
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    expect(trigger.getAttribute('aria-controls')).toBe('editor-dock');

    fireEvent.keyDown(trigger, { key: 'Enter' });
    expect(onClickOverride).toHaveBeenCalledOnce();
  });
});

describe('TrackNameEditor tooltip', () => {
  function renderEditor(name: string, instrumentName: string, sampleId: string) {
    render(
      <TrackNameEditor
        name={name}
        instrumentName={instrumentName}
        sampleId={sampleId}
        canRename
        onSave={vi.fn()}
        onPreview={vi.fn()}
      />,
    );
    return screen.getByRole('button', { name });
  }

  it('shows the ID and rename hint for an unchanged track name', () => {
    const trigger = renderEditor('Kick', 'Kick', 'kick');

    expect(trigger.getAttribute('title')).toBe('ID: kick\nDouble-click to rename');
  });

  it('also shows the original instrument for a renamed track', () => {
    const trigger = renderEditor('Beat 1', 'Kick', 'kick');

    expect(trigger.getAttribute('title'))
      .toBe('Instrument: Kick\nID: kick\nDouble-click to rename');
  });
});

describe('TrackNameEditor rename request', () => {
  function editor(editRequest: number | undefined, canRename = true) {
    return (
      <TrackNameEditor
        name="Bass"
        instrumentName="Bass"
        sampleId="synth:bass"
        canRename={canRename}
        onSave={vi.fn()}
        onPreview={vi.fn()}
        editRequest={editRequest}
      />
    );
  }

  it('starts an inline rename when a new request arrives, not on mount', () => {
    const { rerender } = render(editor(undefined));
    expect(screen.queryByRole('textbox')).toBeNull();

    rerender(editor(1));
    const input = screen.getByRole('textbox') as HTMLInputElement;
    expect(input.value).toBe('Bass');
    expect(document.activeElement).toBe(input);

    // The same request does not reopen the edit once it is dismissed.
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(editor(1));
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(editor(2));
    expect(screen.getByRole('textbox')).toBeTruthy();
  });

  it('ignores a request it was mounted with, and one it may not act on', () => {
    const { rerender } = render(editor(3));
    expect(screen.queryByRole('textbox')).toBeNull();
    rerender(editor(4, false));
    expect(screen.queryByRole('textbox')).toBeNull();
  });
});
