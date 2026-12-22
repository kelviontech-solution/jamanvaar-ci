// @vitest-environment jsdom
import { describe, it, expect, beforeAll, afterEach, vi } from 'vitest';
import React from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react-dom/test-utils';
import { KdsSettingsDrawer } from '../apps/restaurant-system/kds/src/KdsSettingsDrawer';
import { DEFAULT_KITCHEN_DISPLAY } from '../apps/restaurant-system/kds/src/displayPreferences';

/**
 * Bugs #2 and #4: Staff Practice (a floating popover anchored to the header) and "Display & station
 * timing" (an inline <details> that pushed the board down when opened) both moved into this one
 * gear-icon drawer. Covers: it renders nothing when closed, both former panels' content is reachable
 * inside it once open, closing calls back out, and editing a prep-time field reports the new value.
 */

let container: HTMLDivElement;
let root: Root | null = null;

beforeAll(() => {
  (globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
afterEach(() => {
  act(() => root?.unmount());
  container?.remove();
  root = null;
});

function render(props: Partial<React.ComponentProps<typeof KdsSettingsDrawer>> = {}) {
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
  const onClose = vi.fn();
  const onSwitchStation = vi.fn();
  const onUpdateDisplay = vi.fn();
  act(() => root!.render(
    <KdsSettingsDrawer
      isOpen
      onClose={onClose}
      stationName="Main Kitchen"
      onSwitchStation={onSwitchStation}
      display={DEFAULT_KITCHEN_DISPLAY}
      onUpdateDisplay={onUpdateDisplay}
      displayError=""
      {...props}
    />
  ));
  return { onClose, onSwitchStation, onUpdateDisplay };
}

describe('KdsSettingsDrawer', () => {
  it('renders nothing when closed', () => {
    render({ isOpen: false });
    expect(container.innerHTML).toBe('');
  });

  it('shows the current station and lets the cook switch it', () => {
    const { onSwitchStation } = render({ stationName: 'Pizza Station' });
    expect(container.textContent).toContain('Pizza Station');
    const btn = [...container.querySelectorAll('button')].find((b) => b.textContent?.includes('Switch Station'))!;
    act(() => btn.click());
    expect(onSwitchStation).toHaveBeenCalledTimes(1);
  });

  it('contains the Staff Practice panel (moved out of the floating header popover)', () => {
    render();
    expect(container.textContent).toContain('Staff practice');
  });

  it('contains screen density and prep-time controls (moved out of the page-squashing <details>)', () => {
    render();
    expect(container.querySelector('select[aria-label="Kitchen screen layout"]')).toBeTruthy();
    expect(container.querySelector('input[aria-label="minimumMinutes"]')).toBeTruthy();
    expect(container.querySelector('input[aria-label="fallbackMinutes"]')).toBeTruthy();
    expect(container.querySelector('input[aria-label="maximumMinutes"]')).toBeTruthy();
  });

  it('reports a changed prep-time field on blur', () => {
    const { onUpdateDisplay } = render();
    const input = container.querySelector('input[aria-label="fallbackMinutes"]') as HTMLInputElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    act(() => { setter.call(input, '12'); input.dispatchEvent(new Event('input', { bubbles: true })); input.dispatchEvent(new FocusEvent('focusout', { bubbles: true })); });
    expect(onUpdateDisplay).toHaveBeenCalledWith({ fallbackMinutes: 12 });
  });

  it('calls onClose when the close button is tapped', () => {
    const { onClose } = render();
    const closeBtn = container.querySelector('button[aria-label="Close settings"]') as HTMLButtonElement;
    act(() => closeBtn.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('calls onClose when the backdrop is tapped', () => {
    const { onClose } = render();
    const backdrop = container.firstElementChild as HTMLElement;
    act(() => backdrop.dispatchEvent(new MouseEvent('click', { bubbles: true })));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows a sound on/off toggle', () => {
    render();
    expect([...container.querySelectorAll('button')].some((b) => /Sound (on|off)/.test(b.textContent ?? ''))).toBe(true);
  });

  it('shows a fullscreen toggle', () => {
    render();
    expect([...container.querySelectorAll('button')].some((b) => /fullscreen/i.test(b.textContent ?? ''))).toBe(true);
  });
});
