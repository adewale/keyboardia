import { memo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { STEP_COUNT_OPTIONS } from '../types';
import { useDropdownMenu } from '../hooks/useDropdownMenu';
import { Check, ChevronDown, ChevronUp } from '../icons';
import './Dropdown.css';
import './StepCountDropdown.css';

/**
 * Step count categories with labels for the grouped dropdown
 * See specs/PHASE-31-UI-ENHANCEMENTS.md for full documentation
 */
const STEP_CATEGORIES = {
  standard: {
    label: 'Standard',
    values: [4, 8, 16, 32, 64, 128] as const,
  },
  groupsOfThree: {
    label: 'Groups of 3',
    values: [3, 6, 12, 24, 48, 96] as const,
  },
  polyrhythmic: {
    label: 'Polyrhythmic',
    values: [5, 7, 9, 10, 11, 13, 14, 15, 18, 20, 21, 27, 28, 36] as const,
  },
} as const;

type CategoryKey = keyof typeof STEP_CATEGORIES;

/**
 * Short labels for each step count value
 */
const STEP_LABELS: Record<number, string> = {
  // Standard
  4: '¼ bar',
  8: '½ bar',
  16: '1 bar',
  32: '2 bars',
  64: '4 bars',
  128: '8 bars',
  // Groups of 3
  3: '¾ beat',
  6: '1½ beats',
  12: '3 beats',
  24: '6 beats',
  48: '3 bars',
  96: '6 bars',
  // Polyrhythmic
  5: '1¼ beats',
  7: '1¾ beats',
  9: '2¼ beats',
  10: '2½ beats',
  11: '2¾ beats',
  13: '3¼ beats',
  14: '3½ beats',
  15: '3¾ beats',
  18: '4½ beats',
  20: '5 beats',
  21: '5¼ beats',
  27: '6¾ beats',
  28: '7 beats',
  36: '9 beats',
};

interface StepCountDropdownProps {
  value: number;
  onChange: (value: number) => void;
  disabled?: boolean;
}

/**
 * Simple dropdown for selecting step count with category headers
 * All options visible, no collapsing - just scroll
 */
export const StepCountDropdown = memo(function StepCountDropdown({
  value,
  onChange,
  disabled = false,
}: StepCountDropdownProps) {
  const {
    isOpen,
    toggle,
    close,
    menuPosition,
    triggerRef,
    menuRef,
  } = useDropdownMenu<HTMLButtonElement, HTMLDivElement>({
    selectedSelector: '.step-option.selected',
    disabled,
  });

  const handleSelect = useCallback((newValue: number) => {
    onChange(newValue);
    close();
  }, [onChange, close]);

  const currentLabel = STEP_LABELS[value] || `${value}`;

  // Menu rendered via portal to escape overflow containers
  const menu = isOpen
    ? createPortal(
        <div
          className="dropdown-menu step-count-menu"
          role="listbox"
          ref={menuRef}
          style={{
            position: 'fixed',
            top: menuPosition.top,
            left: menuPosition.left,
          }}
        >
          {(Object.keys(STEP_CATEGORIES) as CategoryKey[]).map(categoryKey => {
            const category = STEP_CATEGORIES[categoryKey];

            return (
              <div key={categoryKey} className="dropdown-category menu-category">
                <div className="dropdown-category-header category-header">
                  <span className="dropdown-category-label category-label">{category.label}</span>
                </div>

                <div className="dropdown-category-options category-options">
                  {category.values.map(stepValue => {
                    // Only show values that are in STEP_COUNT_OPTIONS
                    if (!STEP_COUNT_OPTIONS.includes(stepValue)) return null;
                    const isSelected = stepValue === value;
                    const label = STEP_LABELS[stepValue];

                    return (
                      <button
                        key={stepValue}
                        className={`dropdown-option step-option ${isSelected ? 'selected' : ''}`}
                        onClick={() => handleSelect(stepValue)}
                        role="option"
                        aria-label={`${stepValue} steps, ${label}`}
                        aria-selected={isSelected}
                      >
                        <span className="dropdown-option-value option-value">{stepValue}</span>
                        <span className="dropdown-option-label option-label">{label}</span>
                        {isSelected && <span className="dropdown-option-check option-check"><Check size={13} aria-hidden="true" /></span>}
                      </button>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>,
        document.body
      )
    : null;

  return (
    <div className="dropdown-shell step-count-dropdown">
      <button
        ref={triggerRef}
        className={`dropdown-trigger step-count-trigger ${isOpen ? 'open' : ''}`}
        onClick={toggle}
        disabled={disabled}
        aria-label={`${value} steps, ${currentLabel}`}
        title={`${value} steps (${currentLabel})`}
        aria-expanded={isOpen}
        aria-haspopup="listbox"
      >
        <span className="dropdown-value step-count-value">{value}</span>
        <span className="dropdown-chevron step-count-chevron">
          {isOpen
            ? <ChevronUp size={12} aria-hidden="true" />
            : <ChevronDown size={12} aria-hidden="true" />}
        </span>
      </button>
      {menu}
    </div>
  );
});
