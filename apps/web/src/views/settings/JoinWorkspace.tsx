import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { Button, Card } from '@studio-pulse/ui';

import { useWorkspace } from '../../app/workspace';
import { useAction } from '../../components/common';
import { INVITE_CODE_MISSING, InviteCodeField } from '../../components/InviteCodeField';
import { acceptInvitation } from '../../lib/api';
import { readInviteCode } from '../../lib/model';

/** For people who already have a workspace: without one, the first screen asks for the code. */
export function JoinWorkspace() {
  const { client, workspaces, selectWorkspace, reloadWorkspaces } = useWorkspace();
  const { run, pending } = useAction();
  const id = useId();
  const [text, setText] = useState('');
  const [missing, setMissing] = useState(false);

  async function join(event: FormEvent) {
    event.preventDefault();
    if (pending) return;
    const code = readInviteCode(text);
    if (code === null) {
      setMissing(true);
      document.getElementById(id)?.focus();
      return;
    }
    const joined = await run(() => acceptInvitation(client, code, workspaces.map((w) => w.id)), 'You joined the workspace.', 'Couldn’t join:');
    if (!joined) return;
    await reloadWorkspaces();
    selectWorkspace(joined);
  }

  return (
    <Card title="Join another workspace" headingLevel={2} description="Ask an owner or admin of it for an invitation code.">
      <form className="web-form" noValidate onSubmit={(event) => void join(event)}>
        <InviteCodeField id={id} value={text} readOnly={pending} error={missing ? INVITE_CODE_MISSING : null}
          onChange={(value) => {
            setText(value);
            setMissing(false);
          }} />
        <div><Button type="submit" pending={pending}>Join workspace</Button></div>
      </form>
    </Card>
  );
}
