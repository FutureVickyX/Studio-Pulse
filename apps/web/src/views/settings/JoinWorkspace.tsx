import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Card, Field, TextInput } from '@studio-pulse/ui';

import { useWorkspace } from '../../app/workspace';
import { useAction } from '../../components/common';
import { acceptInvitation } from '../../lib/api';

/** For people who already have a workspace: without one, the first screen asks for the code. */
export function JoinWorkspace() {
  const { client, selectWorkspace, reloadWorkspaces } = useWorkspace();
  const { run, pending } = useAction();
  const id = useId();
  const [code, setCode] = useState('');
  const [missing, setMissing] = useState(false);

  async function join(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    if (!code.trim()) {
      setMissing(true);
      document.getElementById(id)?.focus();
      return;
    }
    const joined = await run(() => acceptInvitation(client, code), 'You joined the workspace.', 'Couldn’t join:');
    if (!joined) return;
    await reloadWorkspaces();
    selectWorkspace(joined);
  }

  return (
    <Card title="Join another workspace" headingLevel={2} description="Ask an owner or admin of it for an invitation code.">
      <form className="web-form" noValidate onSubmit={(event) => void join(event)}>
        <Field label="Invitation code" htmlFor={id} hint="It works once, for the email address it was made for."
          error={missing ? 'Enter your invitation code.' : null} errorId={`${id}-error`}>
          <TextInput id={id} mono value={code} autoComplete="off" autoCapitalize="off" spellCheck={false} readOnly={pending}
            invalid={missing} aria-describedby={missing ? `${id}-error` : undefined}
            onChange={(event) => {
              setCode(event.currentTarget.value);
              setMissing(false);
            }} />
        </Field>
        <div><Button type="submit" pending={pending}>Join workspace</Button></div>
      </form>
    </Card>
  );
}
