import { memo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { STEP_COUNT_OPTIONS } from '../types';
import { STEP_COUNT_GROUPS, stepCountLabel } from './step-count-labels';
import { useDropdownMenu } from '../hooks/useDropdownMenu';
import { Check, ChevronDown, ChevronUp } from '../icons';
import './Dropdown.css';
import './StepCountDropdown.css';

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

  const currentLabel = stepCountLabel(value);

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
          {STEP_COUNT_GROUPS.map(category => {
            return (
              <div key={category.key} className="dropdown-category menu-category">
                <div className="dropdown-category-header category-header">
                  <span className="dropdown-category-label category-label">{category.label}</span>
                </div>

                <div className="dropdown-category-options category-options">
                  {category.values.map(stepValue => {
                    // Only show values that are in STEP_COUNT_OPTIONS
                    if (!STEP_COUNT_OPTIONS.includes(stepValue)) return null;
                    const isSelected = stepValue === value;
                    const label = stepCountLabel(stepValue);

                    return (
                      <button
                        key={stepValue}
                        className={`dropdown-option step-option ${isSelected ? 'selected' : ''}`}
                        onClick={() => handleSelect(stepValue)}
                        role="option"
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
