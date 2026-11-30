import { useState, useRef, useEffect } from 'react';
import { Filter, X, ChevronDown } from 'lucide-react';
import { cappedPanelWidth, popoverSide } from '../utils/popoverAlign';

/**
 * Reusable category filter component with multi-select dropdown.
 * Trigger is a pill with a circular icon badge — matches the visual
 * language of the "Timeline Explorer" / "Assignment" buttons in the page
 * header so filter controls feel consistent.
 *
 * @param {Array<string>} categories - Available categories
 * @param {Array<string>} selected - Currently selected categories
 * @param {function} onChange - Callback when selection changes (receives array of selected categories)
 * @param {string} placeholder - Dropdown button text
 * @param {string} className - Additional CSS classes
 */
export default function CategoryFilter({
  categories = [],
  selected = [],
  onChange,
  placeholder = 'Category',
  className = '',
}) {
  const [isOpen, setIsOpen] = useState(false);
  // QA 11-27 #1: hang the list from whichever edge keeps it on screen.
  const [panelSide, setPanelSide] = useState('right');
  const dropdownRef = useRef(null);

  // Close dropdown when clicking outside
  useEffect(() => {
    const handleClickOutside = (event) => {
      if (dropdownRef.current && !dropdownRef.current.contains(event.target)) {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen]);

  const handleToggleCategory = (category) => {
    if (selected.includes(category)) {
      onChange(selected.filter(c => c !== category));
    } else {
      onChange([...selected, category]);
    }
  };

  const handleClearAll = () => {
    onChange([]);
    setIsOpen(false);
  };

  const handleRemoveCategory = (category) => {
    onChange(selected.filter(c => c !== category));
  };

  // If no categories available, don't render
  if (categories.length === 0) {
    return null;
  }

  const hasSelection = selected.length > 0;

  return (
    <div className={`flex items-center gap-2 ${className}`}>
      {/* Pill-style trigger with circular icon badge — matches Timeline / Assignment buttons */}
      <div className="relative w-full sm:w-auto" ref={dropdownRef}>
        <button
          type="button"
          onClick={() => {
            if (!isOpen) setPanelSide(popoverSide(dropdownRef.current?.getBoundingClientRect?.(), cappedPanelWidth(20)));
            setIsOpen(!isOpen);
          }}
          className={`group flex w-full items-center justify-center gap-1.5 pl-1.5 pr-3 py-1.5 rounded-full text-xs font-semibold transition-all border whitespace-nowrap sm:w-auto ${
            hasSelection
              ? 'border-blue-300 dark:border-blue-500/40 bg-blue-100 dark:bg-blue-500/20 text-blue-800 dark:text-blue-200 hover:bg-blue-200 dark:hover:bg-blue-500/30 hover:border-blue-400 hover:shadow-sm'
              : 'border-blue-200 dark:border-blue-500/30 bg-blue-50 dark:bg-blue-500/15 text-blue-700 dark:text-blue-200 hover:bg-blue-100 dark:hover:bg-blue-500/20 hover:border-blue-300 dark:hover:border-blue-500/40 hover:shadow-sm'
          }`}
          title={hasSelection ? `${selected.length} categor${selected.length === 1 ? 'y' : 'ies'} selected` : 'Filter by category'}
        >
          <span className="w-5 h-5 rounded-full bg-blue-600 flex items-center justify-center group-hover:bg-blue-700 transition-colors flex-shrink-0">
            <Filter className="w-3 h-3 text-white" />
          </span>
          <span>{placeholder}</span>
          {hasSelection && (
            <span className="bg-blue-600 text-white text-[10px] leading-none rounded-full px-1.5 py-0.5 font-bold">
              {selected.length}
            </span>
          )}
          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </button>

        {/* Dropdown Menu */}
        {isOpen && (
          <div data-testid="category-filter-panel" data-side={panelSide} className="absolute top-full mt-1 bg-card border border-border rounded-lg shadow-xl z-50 w-[min(20rem,calc(100vw-2rem))] max-h-[320px] overflow-auto sm:min-w-[220px]" style={panelSide === 'left' ? { left: 0 } : { right: 0 }}>
            {hasSelection && (
              <div className="border-b border-border p-2 sticky top-0 bg-card">
                <button
                  type="button"
                  onClick={handleClearAll}
                  className="w-full text-left text-xs text-red-600 dark:text-red-300 hover:bg-red-50 dark:hover:bg-red-500/15 px-2 py-1 rounded transition-colors font-medium"
                >
                  Clear all filters
                </button>
              </div>
            )}

            <div className="p-2">
              {categories.map((category) => (
                <label
                  key={category}
                  className="flex items-center gap-2 px-2 py-1.5 hover:bg-blue-50 dark:hover:bg-blue-500/15 rounded cursor-pointer transition-colors"
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(category)}
                    onChange={() => handleToggleCategory(category)}
                    className="w-4 h-4 text-blue-600 dark:text-blue-300 border-input rounded focus:ring-2 focus:ring-blue-500"
                  />
                  <span className="text-sm text-foreground/85">{category}</span>
                </label>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Selected category chips — only render when there's space; on the
          tight merged row this can wrap below if needed */}
      {hasSelection && (
        <div className="flex items-center gap-1 flex-wrap">
          {selected.map((category) => (
            <div
              key={category}
              className="flex items-center gap-1 bg-blue-100 dark:bg-blue-500/20 text-blue-800 dark:text-blue-200 px-2 py-0.5 rounded-full text-[11px] font-medium border border-blue-200 dark:border-blue-500/30"
            >
              <span>{category}</span>
              <button
                type="button"
                onClick={() => handleRemoveCategory(category)}
                className="hover:text-blue-900 dark:hover:text-blue-200 transition-colors"
                title={`Remove ${category} filter`}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
