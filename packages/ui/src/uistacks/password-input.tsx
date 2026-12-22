// UI Stacks Password input (MIT, see LICENSE). Validation stays in the two account forms.
import { motion } from 'motion/react';
import { IconButton } from '../Button';
import { IconEye, IconEyeOff, IconLock } from '../icons';
import { TextInput, type TextInputProps } from '../controls';
import { useReduce } from './useReduce';

interface PasswordInputProps extends Omit<TextInputProps, 'type' | 'value' | 'defaultValue' | 'onChange'> {
  id: string;
  value: string;
  onValueChange: (value: string) => void;
  visible: boolean;
  onToggleVisible: () => void;
}

export function PasswordInput({
  id, value, onValueChange, visible, onToggleVisible, disabled, readOnly, ...rest
}: PasswordInputProps) {
  const reduce = useReduce();
  return (
    <span className="sp-password">
      <IconLock className="sp-password__lock" size={16} />
      <TextInput
        {...rest}
        id={id}
        type={visible ? 'text' : 'password'}
        value={value}
        disabled={disabled}
        readOnly={readOnly}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(event) => onValueChange(event.currentTarget.value)}
      />
      <IconButton
        size="sm"
        label="Show password"
        title={visible ? 'Hide password' : 'Show password'}
        aria-pressed={visible}
        aria-controls={id}
        disabled={disabled || readOnly}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onToggleVisible}
        icon={
          <motion.span key={String(visible)} className="sp-password__eye" aria-hidden
            initial={reduce ? false : { opacity: 0, scale: 0.65 }}
            animate={{ opacity: 1, scale: 1 }}
            transition={{ type: 'spring', stiffness: 520, damping: 34 }}>
            {visible ? <IconEyeOff size={16} /> : <IconEye size={16} />}
          </motion.span>
        }
      />
    </span>
  );
}
