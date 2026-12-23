import { IconCheck, IconClose, Separator } from '@studio-pulse/ui';

export const RECORDED: readonly string[] = [
  'Which tracked application was in front (its name)',
  'With terminal detection on: which AI coding tool ran in that terminal (its name)',
  'When each stretch started and ended',
  'Whether that time was active or idle',
  'This device’s random identifier',
];

export const NEVER_RECORDED: readonly string[] = [
  'Screenshots or screen recordings',
  'Keystrokes, key counts or mouse movements',
  'Window titles, file names or file contents',
  'Executable paths, the other programs running, or command lines',
  'Clipboard contents',
  'Browsing history, URLs or messages',
];

export function RecordedLists() {
  return (
    <div className="app-split">
      <div>
        <h3 className="app-list-title">What Studio Pulse records</h3>
        <ul className="app-checklist">
          {RECORDED.map((item) => (
            <li key={item}>
              <IconCheck size={14} className="app-checklist__yes" />
              {item}
            </li>
          ))}
        </ul>
      </div>
      <Separator orientation="vertical" />
      <div>
        <h3 className="app-list-title">Never recorded</h3>
        <ul className="app-checklist">
          {NEVER_RECORDED.map((item) => (
            <li key={item}>
              <IconClose size={14} className="app-checklist__no" />
              {item}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
