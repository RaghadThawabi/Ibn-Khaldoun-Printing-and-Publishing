import { useMemo, useState } from 'react';
import { Check, ChevronDown, Search } from 'lucide-react';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';

export interface StaffMultiSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface StaffMultiSelectProps {
  value: string[];
  options: StaffMultiSelectOption[];
  onChange: (value: string[]) => void;
  ariaLabel: string;
  placeholder: string;
  disabled?: boolean;
  testId: string;
}

export function StaffMultiSelect({
  value,
  options,
  onChange,
  ariaLabel,
  placeholder,
  disabled = false,
  testId,
}: StaffMultiSelectProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const selectedValues = useMemo(() => new Set(value), [value]);
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const visibleOptions = normalizedSearch
    ? options.filter((option) =>
        option.label.toLocaleLowerCase().includes(normalizedSearch),
      )
    : options;
  const selectedOptions = value.map(
    (selectedValue) =>
      options.find((option) => option.value === selectedValue) ?? {
        value: selectedValue,
        label: selectedValue,
      },
  );

  const toggleOption = (option: StaffMultiSelectOption) => {
    if (option.disabled) return;
    onChange(
      selectedValues.has(option.value)
        ? value.filter((selectedValue) => selectedValue !== option.value)
        : [...value, option.value],
    );
  };

  return (
    <Popover
      open={open}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen);
        if (!nextOpen) setSearch('');
      }}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          className="staff-multi-trigger"
          aria-label={ariaLabel}
          aria-haspopup="listbox"
          aria-expanded={open}
          disabled={disabled}
          data-testid={testId}
        >
          <span className="staff-multi-summary">
            {selectedOptions.length === 0 ? (
              <span className="staff-multi-placeholder">{placeholder}</span>
            ) : (
              <>
                <span className="staff-multi-chip" title={selectedOptions[0].label}>
                  {selectedOptions[0].label}
                </span>
                {selectedOptions.length > 1 && (
                  <span className="staff-multi-overflow">
                    +{selectedOptions.length - 1}
                  </span>
                )}
              </>
            )}
          </span>
          {value.length > 0 && (
            <span className="staff-multi-count" aria-hidden="true">
              {value.length}
            </span>
          )}
          <ChevronDown size={16} className="staff-multi-chevron" aria-hidden="true" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={5}
        collisionPadding={12}
        className="staff-multi-popover"
        data-testid={`${testId}-menu`}
      >
        {options.length > 5 && (
          <label className="staff-multi-search">
            <Search size={16} aria-hidden="true" />
            <span className="sr-only">بحث في {ariaLabel}</span>
            <input
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="ابحث في الخيارات"
              aria-label={`بحث في ${ariaLabel}`}
              data-testid={`${testId}-search`}
            />
          </label>
        )}
        <div
          className="staff-multi-options"
          role="listbox"
          aria-label={ariaLabel}
          aria-multiselectable="true"
          data-testid={`${testId}-options`}
        >
          {visibleOptions.length === 0 ? (
            <p className="staff-multi-empty" role="status">
              {options.length === 0 ? 'لا توجد خيارات متاحة' : 'لا توجد نتائج مطابقة'}
            </p>
          ) : (
            visibleOptions.map((option) => {
              const selected = selectedValues.has(option.value);
              return (
                <button
                  type="button"
                  key={option.value}
                  className="staff-multi-option"
                  role="option"
                  aria-selected={selected}
                  disabled={option.disabled}
                  onClick={() => toggleOption(option)}
                  data-testid={`${testId}-option-${option.value}`}
                >
                  <span className={`staff-multi-check${selected ? ' is-selected' : ''}`}>
                    {selected && <Check size={14} aria-hidden="true" />}
                  </span>
                  <span className="staff-multi-option-label">{option.label}</span>
                  {option.disabled && (
                    <span className="staff-multi-inactive">محفوظ</span>
                  )}
                </button>
              );
            })
          )}
        </div>
        <div className="staff-multi-footer">
          <span aria-live="polite">
            {value.length === 0 ? 'لم يتم اختيار شيء' : `${value.length} محدد`}
          </span>
          <button
            type="button"
            className="staff-multi-close"
            onClick={() => setOpen(false)}
            data-testid={`${testId}-close`}
          >
            تم
          </button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
