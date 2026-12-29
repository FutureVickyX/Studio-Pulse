import { useState } from 'react';
import { Badge, Button, Card, Separator, SkeletonLines } from '@studio-pulse/ui';

import { keys, useWorkspace } from '../../app/workspace';
import { Avatar, ConfirmDialog, ProblemBanner, useAction } from '../../components/common';
import { InviteForm } from '../../components/InviteForm';
import { formatLongDate } from '../../lib/format';
import { ROLE_LABEL } from '../../lib/model';
import { listPendingInvitations, revokeInvitation } from '../../lib/settings';
import type { PendingInvitation } from '../../lib/settings';
import { invalidate, useQuery } from '../../lib/store';

export function PeopleCard() {
  const { client, workspace, members, user } = useWorkspace();
  return (
    <Card title="People" className="web-people-card">
      {members.length ? (
        <ul className="web-people">
          {members.map((member) => (
            <li key={member.userId} className="web-people__item">
              <Avatar name={member.displayName} size={30} />
              <span className="web-people__name">{member.displayName}</span>
              {member.userId === user.id ? <Badge tone="subtle">You</Badge> : null}
              <span className="web-people__role">{ROLE_LABEL[member.role]}</span>
            </li>
          ))}
        </ul>
      ) : <SkeletonLines lines={3} label="Loading people" />}
      {workspace.role === 'member' ? null : (
        <>
          <Separator />
          <section className="web-people-card__group">
            <h3>Invite someone</h3>
            <InviteForm client={client} workspaceId={workspace.id} role={workspace.role} />
          </section>
          <Separator />
          <PendingInvitations />
        </>
      )}
    </Card>
  );
}

export function invitationNote({ role, expiresAt, locked }: PendingInvitation): string {
  return `${ROLE_LABEL[role]} · ${locked ? 'Too many wrong codes. Invite them again.' : `Expires ${formatLongDate(expiresAt)}`}`;
}

function PendingInvitations() {
  const { client, workspace } = useWorkspace();
  const invitations = useQuery(keys.invitations(workspace.id), () => listPendingInvitations(client, workspace.id));
  const { run } = useAction();
  const [revoking, setRevoking] = useState<PendingInvitation | null>(null);

  async function revoke({ id, email }: PendingInvitation): Promise<boolean> {
    const done = await run(async () => {
      await revokeInvitation(client, id);
      return true;
    }, `The invitation for ${email} was revoked.`, 'Couldn’t revoke the invitation:');
    if (done) invalidate(keys.invitations(workspace.id));
    return done ?? false;
  }

  return (
    <section className="web-people-card__group">
      <h3>Pending invitations</h3>
      {invitations.problem ? (
        <ProblemBanner problem={invitations.problem} onRetry={() => void invitations.reload()} title="Couldn’t load the invitations" />
      ) : null}
      {invitations.data ? (
        invitations.data.length ? (
          <ul className="web-people">
            {invitations.data.map((invitation) => (
              <li key={invitation.id} className="web-people__item">
                <div className="web-people__name">
                  {invitation.email}
                  <p className="sp-muted">{invitationNote(invitation)}</p>
                </div>
                <Button size="sm" aria-label={`Revoke the invitation for ${invitation.email}`} onClick={() => setRevoking(invitation)}>Revoke</Button>
              </li>
            ))}
          </ul>
        ) : <p className="sp-muted">No one is waiting to join.</p>
      ) : invitations.problem ? null : <SkeletonLines lines={2} label="Loading invitations" />}
      <ConfirmDialog open={revoking !== null} title="Revoke this invitation?" confirmLabel="Revoke" danger
        onConfirm={async () => (revoking ? revoke(revoking) : true)} onClose={() => setRevoking(null)}>
        <p>The code for {revoking?.email} stops working. You can invite them again later.</p>
      </ConfirmDialog>
    </section>
  );
}
