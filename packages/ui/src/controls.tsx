import { useId, useLayoutEffect, useRef } from 'react';
import type { ComponentPropsWithRef, KeyboardEvent, ReactNode, Ref } from 'react';
import { cx } from './cx';
import { IconChevronDown } from './icons';
import { CheckMark, SwitchThumb, useSegmentIndicator } from './uistacks/feedback';

// ---------------------------------------------------------------------------------------------
// Switch
// ---------------------------------------------------------------------------------------------

export interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
  /**
   * The change is being applied: the switch keeps showing the confirmed value and ignores input.
   * It stays focusable (`aria-disabled`), so toggling from the keyboard doesn't lose focus.
   */
  pending?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
}

export function Switch({ checked, onChange, disabled = false, pending = false, id, ...aria }: SwitchProps) {
  const busy = pending && !disabled;
  return (
    <button
      type="button"
      role="switch"
      id={id}
      className="sp-switch"
      aria-checked={checked}
      aria-busy={pending || undefined}
      aria-disabled={busy || undefined}
      data-pending={pending || undefined}
      disabled={disabled}
      onClick={() => {
        if (!busy) onChange(!checked);
      }}
      {...aria}
    >
      <SwitchThumb checked={checked} />
    </button>
  );
}

// ---------------------------------------------------------------------------------------------
// Checkbox
// ---------------------------------------------------------------------------------------------

export interface CheckboxProps {
  checked: boolean | 'mixed';
  onChange: (next: boolean) => void;
  label: ReactNode;
  description?: ReactNode;
  disabled?: boolean;
  className?: string;
}

export function Checkbox({ checked, onChange, label, description, disabled = false, className }: CheckboxProps) {
  const input = useRef<HTMLInputElement>(null);
  useLayoutEffect(() => {
    if (input.current) input.current.indeterminate = checked === 'mixed';
  }, [checked]);
  return (
    <label className={cx('sp-check', className)}>
      <input
        type="checkbox"
        ref={input}
        checked={checked === true}
        disabled={disabled}
        onChange={(event) => onChange(event.currentTarget.checked)}
      />
      <span className="sp-check__box" aria-hidden="true">
        <CheckMark checked={checked} />
      </span>
      <span className="sp-check__text">
        <span className="sp-check__label">{label}</span>
        {description ? <span className="sp-check__description">{description}</span> : null}
      </span>
    </label>
  );
}

// ---------------------------------------------------------------------------------------------
// Text input & select
// ---------------------------------------------------------------------------------------------

export interface TextInputProps extends ComponentPropsWithRef<'input'> {
  inputSize?: 'sm' | 'md' | 'lg';
  mono?: boolean;
  invalid?: boolean;
}

export function TextInput({ inputSize = 'md', mono = false, invalid = false, className, ...rest }: TextInputProps) {
  return (
    <input
      className={cx('sp-input', inputSize !== 'md' && `sp-input--${inputSize}`, mono && 'sp-input--mono', className)}
      aria-invalid={invalid || undefined}
      {...rest}
    />
  );
}

export interface TextAreaProps extends ComponentPropsWithRef<'textarea'> {
  invalid?: boolean;
}

/** Several lines of text: a `TextInput` that grows downwards. */
export function TextArea({ invalid = false, className, rows = 3, ...rest }: TextAreaProps) {
  return <textarea className={cx('sp-input sp-textarea', className)} rows={rows} aria-invalid={invalid || undefined} {...rest} />;
}

export interface SelectOption<T extends string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface SelectProps<T extends string>
  extends Omit<ComponentPropsWithRef<'select'>, 'value' | 'onChange' | 'children'> {
  value: T;
  options: ReadonlyArray<SelectOption<T>>;
  onChange: (value: T) => void;
  selectSize?: 'sm' | 'md';
  leadingIcon?: ReactNode;
}

export function Select<T extends string>({
  value,
  options,
  onChange,
  selectSize = 'md',
  leadingIcon,
  className,
  style,
  ...rest
}: SelectProps<T>) {
  return (
    <span className={cx('sp-select-wrap', className)} style={style}>
      {leadingIcon && <span className="sp-select-wrap__leading" aria-hidden>{leadingIcon}</span>}
      <select
        className={cx('sp-select', selectSize === 'sm' && 'sp-select--sm')}
        value={value}
        onChange={(event) => {
          const next = options.find((option) => option.value === event.currentTarget.value);
          if (next) onChange(next.value);
        }}
        {...rest}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value} disabled={option.disabled}>
            {option.label}
          </option>
        ))}
      </select>
      <IconChevronDown size={14} className="sp-select-wrap__icon" />
    </span>
  );
}

// ---------------------------------------------------------------------------------------------
// Field
// ---------------------------------------------------------------------------------------------

export interface FieldProps {
  label: ReactNode;
  htmlFor?: string;
  hint?: ReactNode;
  error?: ReactNode;
  errorId?: string;
  children: ReactNode;
  className?: string;
}

export function Field({ label, htmlFor, hint, error, errorId, children, className }: FieldProps) {
  return (
    <div className={cx('sp-field', className)}>
      <label className="sp-field__label" htmlFor={htmlFor}>
        {label}
      </label>
      {children}
      {error ? (
        <span className="sp-field__error" id={errorId} role="alert">
          {error}
        </span>
      ) : hint ? (
        <span className="sp-field__hint">{hint}</span>
      ) : null}
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Segmented control (radio group)
// ---------------------------------------------------------------------------------------------

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
  disabled?: boolean;
}

export interface SegmentedControlProps<T extends string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onChange: (value: T) => void;
  'aria-label': string;
  disabled?: boolean;
  className?: string;
}

export function SegmentedControl<T extends string>(props: SegmentedControlProps<T>) {
  return <ChoiceStrip {...props} />;
}

interface TabsProps<T extends string> {
  items: ReadonlyArray<SegmentedOption<T>>;
  label: string;
  value: T;
  onValueChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
  panelClassName?: string;
  panelRef?: Ref<HTMLElement>;
  children: ReactNode;
}

/** UI Stacks horizontal tabs. Reuse the strip's spring and roving focus, with tab semantics. */
export function Tabs<T extends string>({
  items, label, value, onValueChange, disabled = false, className, panelClassName, panelRef, children,
}: TabsProps<T>) {
  const id = useId();
  return (
    <>
      <ChoiceStrip tabsId={id} options={items} aria-label={label} value={value} onChange={onValueChange}
        disabled={disabled} className={cx('sp-tabs', className)} />
      <section ref={panelRef} className={panelClassName} role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${value}`} tabIndex={0}>
        {children}
      </section>
    </>
  );
}

function ChoiceStrip<T extends string>({
  tabsId,
  options,
  value,
  onChange,
  disabled = false,
  className,
  'aria-label': ariaLabel,
}: SegmentedControlProps<T> & { tabsId?: string }) {
  const group = useRef<HTMLDivElement>(null);
  const refs = useRef<Array<HTMLButtonElement | null>>([]);

  // Measure after React has attached this group's ref and all of its buttons.
  const indicator = useSegmentIndicator({ group, value, itemKey: JSON.stringify(options.map((item) => item.value)) });
  const enabled = options.flatMap((option, i) => option.disabled ? [] : [i]);
  const selectedIndex = options.findIndex((option) => option.value === value && !option.disabled);
  const tabStop = selectedIndex >= 0 ? selectedIndex : enabled[0];

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (tabsId && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) return;
    const keys = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];
    if (disabled || !keys.includes(event.key) || enabled.length === 0) return;
    event.preventDefault();
    const current = enabled.indexOf(refs.current.findIndex((button) => button === event.target));
    let next = current;
    if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = enabled.length - 1;
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp')
      next = current <= 0 ? enabled.length - 1 : current - 1;
    else next = (current + 1) % enabled.length;
    const index = enabled[next];
    if (index === undefined) return;
    const target = options[index];
    if (target && target.value !== value) onChange(target.value);
    refs.current[index]?.focus();
  }

  return (
    <div
      ref={group}
      role={tabsId ? 'tablist' : 'radiogroup'}
      aria-label={ariaLabel}
      aria-disabled={disabled || undefined}
      className={cx('sp-seg', className)}
      onKeyDown={onKeyDown}
    >
      {indicator}
      {options.map((option, index) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            ref={(node) => {
              refs.current[index] = node;
            }}
            type="button"
            role={tabsId ? 'tab' : 'radio'}
            id={tabsId ? `${tabsId}-tab-${option.value}` : undefined}
            aria-controls={tabsId && selected ? `${tabsId}-panel` : undefined}
            aria-selected={tabsId ? selected : undefined}
            aria-checked={tabsId ? undefined : selected}
            tabIndex={index === tabStop ? 0 : -1}
            disabled={disabled || option.disabled}
            className="sp-seg__item"
            onClick={() => {
              if (!selected) onChange(option.value);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
