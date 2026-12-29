import { Button, Dialog, Kbd } from '@studio-pulse/ui';
import { shortcutList } from '../lib/keyboard';

/** The shortcuts sheet: `?` and the page search open it. */
export function ShortcutsDialog({ team, onClose }: { team: boolean; onClose: () => void }) {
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
        {shortcutList(team).map((shortcut) => (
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
    </Dialog>
  );
}
