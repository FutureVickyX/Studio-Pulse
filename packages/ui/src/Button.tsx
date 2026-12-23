import type { ComponentPropsWithRef, ReactNode } from 'react';
import { motion } from 'motion/react';
import { cx } from './cx';
import { useReduce } from './uistacks/useReduce';

// UI Stacks Button and Icon Button, adapted to Studio Pulse's shared sizes and colours.
// https://uistacks.dev/components/button · /icon-button (MIT, see uistacks/LICENSE)
const spring = { type: 'spring', stiffness: 420, damping: 34 } as const;

export function Spinner({ size = 12, label }: { size?: number; label?: string }) {
  return (
    <span
      className="sp-spinner"
      style={{ width: size, height: size }}
      role={label ? 'status' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    />
  );
}

/** `link`: an action inside a line of text, at the size of that text. */
export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger' | 'link';
export type ButtonSize = 'sm' | 'md' | 'lg';

type NativeButton = Omit<ComponentPropsWithRef<'button'>,
  'onAnimationStart' | 'onAnimationEnd' | 'onDrag' | 'onDragStart' | 'onDragEnd'
>;

export interface ButtonProps extends NativeButton {
  variant?: ButtonVariant;
  size?: ButtonSize;
  icon?: ReactNode;
  iconAfter?: ReactNode;
  /**
   * Shows a spinner in place of the icon and blocks activation while an action runs. The button
   * stays focusable (`aria-disabled`, not `disabled`), so keyboard focus is not dropped to the
   * page body mid-action — inside a modal dialog that would strand the user.
   */
  pending?: boolean;
}

export function Button({
  variant = 'secondary',
  size = 'md',
  icon,
  iconAfter,
  pending = false,
  className,
  children,
  disabled,
  type = 'button',
  onClick,
  ...rest
}: ButtonProps) {
  const busy = pending && !disabled;
  const reduce = useReduce();
  const hasLabel = children != null && children !== false && children !== '';
  const pressed = disabled || pending ? 1 : hasLabel ? 0.97 : 0.92;
  return (
    <motion.button
      whileTap={reduce ? undefined : { scale: pressed }}
      transition={spring}
      type={type}
      className={cx('sp-btn', `sp-btn--${variant}`, size !== 'md' && `sp-btn--${size}`, className)}
      disabled={disabled}
      aria-disabled={busy || undefined}
      aria-busy={pending || undefined}
      data-busy-cover={(pending && !icon) || undefined}
      {...rest}
      onClick={(event) => {
        if (busy) {
          // Also stops a pending submit button from submitting its form again.
          event.preventDefault();
          return;
        }
        onClick?.(event);
      }}
    >
      {/* Keep the existing content in flow so starting a request never shifts adjacent actions. */}
      {icon && (
        <span className="sp-btn__leading">
          <span className="sp-btn__glyph">{icon}</span>
          {pending && <ButtonSpinner compact={size === 'sm'} reduce={reduce} />}
        </span>
      )}
      {hasLabel ? <span>{children}</span> : null}
      {iconAfter}
      {pending && !icon && <ButtonSpinner compact={size === 'sm'} reduce={reduce} />}
    </motion.button>
  );
}

function ButtonSpinner({ compact, reduce }: { compact: boolean; reduce: boolean }) {
  return (
    <motion.span
      aria-hidden
      className="sp-btn__pending"
      initial={reduce ? false : { opacity: 0, scale: 0.5 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={spring}
    >
      <Spinner size={compact ? 12 : 14} />
    </motion.span>
  );
}

export interface IconButtonProps extends Omit<ButtonProps, 'children' | 'icon' | 'iconAfter'> {
  /** Accessible name; also shown as the native tooltip. */
  label: string;
  icon: ReactNode;
}

export function IconButton({ label, icon, variant = 'ghost', className, title, ...rest }: IconButtonProps) {
  return (
    <Button
      variant={variant}
      className={cx('sp-btn--icon', className)}
      aria-label={label}
      title={title ?? label}
      icon={icon}
      {...rest}
    />
  );
}
