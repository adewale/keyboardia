// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { ParameterLockEditor } from './ParameterLockEditor';

afterEach(cleanup);

function renderEditor(overrides: Partial<ComponentProps<typeof ParameterLockEditor>> = {}) {
  const props: ComponentProps<typeof ParameterLockEditor> = {
    step: 0,
    lock: { pitch: 4 },
    onPitchChange: vi.fn(),
    onVolumeChange: vi.fn(),
    onTieToggle: vi.fn(),
    onClearLock: vi.fn(),
    ...overrides,
  };
  return { props, ...render(<ParameterLockEditor {...props} />) };
}

describe('ParameterLockEditor accessibility', () => {
  it('keeps the destructive clear action visibly labeled', () => {
    const { props } = renderEditor();

    const clearButton = screen.getByRole('button', { name: 'Clear lock' });
    expect(clearButton.textContent).toContain('Clear lock');

    fireEvent.click(clearButton);
    expect(props.onClearLock).toHaveBeenCalledOnce();
  });

  it('does not render the clear action when no parameter is locked', () => {
    renderEditor({ lock: null });
    expect(screen.queryByRole('button', { name: 'Clear lock' })).toBeNull();
  });

  it('associates names with both sliders', () => {
    renderEditor();
    expect(screen.getByRole('slider', { name: 'Pitch' })).toBeDefined();
    expect(screen.getByRole('slider', { name: 'Volume' })).toBeDefined();
  });

  it('exposes tie as a visibly labeled pressed toggle', () => {
    const { props } = renderEditor({ step: 1, lock: { tie: true } });
    const tie = screen.getByRole('button', { name: 'Tie' });

    expect(tie.textContent).toContain('Tie');
    expect(tie.getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(tie);
    expect(props.onTieToggle).toHaveBeenCalledOnce();
  });

  it('describes an out-of-range pitch as silent', () => {
    renderEditor({ sampleId: 'sampled:808-kick', transpose: 24, lock: { pitch: 24 } });
    const pitch = screen.getByRole('slider', { name: 'Pitch' });
    const descriptionId = pitch.getAttribute('aria-describedby');

    expect(descriptionId).toBeTruthy();
    expect(document.getElementById(descriptionId!)?.textContent).toMatch(/outside.*playable range.*silent/i);
  });

  it('disables every control in a published session', () => {
    renderEditor({ step: 1, lock: { pitch: 4, tie: true }, disabled: true });

    expect(screen.getByRole('slider', { name: 'Pitch' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('slider', { name: 'Volume' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Tie' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: 'Clear lock' }).hasAttribute('disabled')).toBe(true);
  });

  it('stays put on an outside click: the dock decides when the Step pane leaves', () => {
    const { container } = renderEditor();
    fireEvent.mouseDown(document.body);

    expect(container.querySelector('.plock-inline')).not.toBeNull();
    expect(screen.getByText('Step 1')).toBeDefined();
  });
});

describe('ParameterLockEditor in the dock Step toolbar', () => {
  it('embedded: leaves the step label and Clear lock to the toolbar', () => {
    renderEditor({ embedded: true });
    expect(screen.queryByText(/^Step \d+$/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear lock' })).toBeNull();
    expect(screen.getByRole('slider', { name: 'Pitch' })).toBeTruthy();
  });

  it('a tied step shows its attack\'s pitch and volume, read-only, while Tie stays usable', () => {
    renderEditor({ step: 3, lock: { tie: true }, inherited: { from: 1, pitch: 7, volume: 0.4 } });
    const pitch = screen.getByRole('slider', { name: 'Pitch' }) as HTMLInputElement;
    const volume = screen.getByRole('slider', { name: 'Volume' }) as HTMLInputElement;
    expect(pitch.value).toBe('7');
    expect(volume.value).toBe('40');
    expect(pitch.disabled).toBe(true);
    expect(volume.disabled).toBe(true);
    expect(pitch.title).toBe('Inherited from step 2; switch Tie off to edit');
    expect((screen.getByRole('button', { name: 'Tie' }) as HTMLButtonElement).disabled).toBe(false);
  });
});
