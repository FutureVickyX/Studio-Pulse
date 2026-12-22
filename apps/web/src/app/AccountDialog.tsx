import { Button, Dialog, Separator } from '@studio-pulse/ui';
import { ROLE_LABEL } from '../lib/model';
import { useWorkspace } from './workspace';

/** Who is signed in, and where (read-only). */
export function AccountDialog({ onClose }: { onClose: () => void }) {
  const { user, workspace, workspaces } = useWorkspace();
  const others = workspaces.filter((w) => w.id !== workspace.id);
  return (
    <Dialog open title="Account" onClose={onClose} footer={<Button variant="primary" onClick={onClose}>Done</Button>}>
      <dl className="web-meta">
        <div><dt>Name</dt><dd>{user.displayName}</dd></div>
        <div><dt>Email</dt><dd>{user.email ?? 'None'}</dd></div>
      </dl>
      <Separator />
      <dl className="web-meta">
        <div><dt>Workspace</dt><dd>{workspace.name}</dd></div>
        <div><dt>Your role</dt><dd>{ROLE_LABEL[workspace.role]}</dd></div>
        {others.length > 0 && (
          <div>
            <dt>Other workspaces</dt>
            <dd><ul>{others.map((w) => <li key={w.id}>{w.name} · {ROLE_LABEL[w.role]}</li>)}</ul></dd>
          </div>
        )}
      </dl>
    </Dialog>
  );
}
