import { Button, Dialog, Kbd } from '@studio-pulse/ui';
import { SHORTCUTS, workspaceShortcutNote } from '../lib/keyboard';

const workspaceNote = workspaceShortcutNote();

/** The shortcuts sheet: `?`, the page search and Settings › About open it. */
export function ShortcutsDialog({ onClose }: { onClose: () => void }) {
  return (
    <Dialog
      open
      onClose={onClose}
      title="Keyboard shortcuts"
      footer={
        <Button variant="primary" onClick={onClose}>
          Done
        </Button>
      }
    >
      <dl className="app-shortcuts">
        {SHORTCUTS.map((shortcut) => (
          <div key={shortcut.keys.join('+') + shortcut.description} className="app-shortcuts__row">
            <dt>{shortcut.description}</dt>
            <dd>
              {shortcut.keys.map((key, index) => (
                <span key={key}>
                  {index > 0 ? <span className="app-shortcuts__plus">+</span> : null}
                  <Kbd>{key}</Kbd>
                </span>
              ))}
            </dd>
          </div>
        ))}
      </dl>
      {workspaceNote ? <p className="app-dialog-text sp-faint">{workspaceNote}</p> : null}
    </Dialog>
  );
}
