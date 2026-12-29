/** Where an invitation code is typed: on the first screen, and in Settings for another workspace. */

import { Field, TextInput } from '@studio-pulse/ui';

export const INVITE_CODE_MISSING = 'Enter the 6-digit code you were sent.';

export function InviteCodeField({ id, value, onChange, error, readOnly = false, inputSize }: {
  id: string;
  /** As typed or pasted: `readInviteCode` finds the code in it. */
  value: string;
  onChange: (value: string) => void;
  error: string | null;
  readOnly?: boolean;
  inputSize?: 'lg';
}) {
  return (
    <Field label="Invitation code" htmlFor={id} hint="It works once, for the email address it was made for." error={error} errorId={`${id}-error`}>
      <TextInput
        id={id}
        inputSize={inputSize}
        mono
        inputMode="numeric"
        autoComplete="one-time-code"
        placeholder="000 000"
        value={value}
        readOnly={readOnly}
        invalid={error !== null}
        aria-describedby={error === null ? undefined : `${id}-error`}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </Field>
  );
}
