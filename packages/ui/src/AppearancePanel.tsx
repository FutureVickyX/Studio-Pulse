import { useId } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { TEXT_SIZE, useDeviceTheme } from './appearance';
import type { Appearance, Density, ThemeChoice } from './appearance';
import { SegmentedControl, Switch } from './controls';
import { Separator } from './Separator';
import { CheckMark } from './uistacks/feedback';

const THEMES: ReadonlyArray<{ value: ThemeChoice; label: string }> = [
  { value: 'light', label: 'Light' },
  { value: 'dark', label: 'Dark' },
  { value: 'system', label: 'System' },
];

const THEME_NOTE: Record<Exclude<ThemeChoice, 'system'>, string> = {
  light: 'Always light, whatever your device uses.',
  dark: 'Always dark, whatever your device uses.',
};

export interface AppearancePanelProps {
  theme: ThemeChoice;
  onThemeChange: (theme: ThemeChoice) => void;
  /** The theme is being saved: the choices keep showing the confirmed one. */
  themePending?: boolean;
  /** Below the theme choices, e.g. why saving failed. */
  themeError?: ReactNode;
  appearance: Pick<Appearance, 'density' | 'textSize' | 'contrast'>;
  onChange: (patch: Partial<Pick<Appearance, 'density' | 'textSize' | 'contrast'>>) => void;
  /** Leave out where the sidebar can't be collapsed (the web app's phone layout). */
  sidebar?: { collapsed: boolean; onChange: (collapsed: boolean) => void } | undefined;
  /** Where these choices are kept. */
  scope: string;
}

/** Settings › Appearance in both apps. Every control applies at once. */
export function AppearancePanel({
  theme, onThemeChange, themePending = false, themeError, appearance, onChange, sidebar, scope,
}: AppearancePanelProps) {
  const id = useId();
  const device = useDeviceTheme();
  const { density, textSize, contrast } = appearance;
  const fill = (textSize - TEXT_SIZE.min) / (TEXT_SIZE.max - TEXT_SIZE.min);
  return (
    <section className="sp-card sp-look" aria-label="Appearance">
      <fieldset className="sp-look__themes" aria-describedby={`${id}-theme`} aria-busy={themePending || undefined}>
        <legend className="sp-look__title">Theme</legend>
        <div className="sp-look__cards">
          {THEMES.map(({ value, label }) => (
            <label key={value} className="sp-look__card">
              <input type="radio" name={`${id}-theme`} value={value} checked={theme === value}
                onChange={() => { if (!themePending) onThemeChange(value); }} />
              <ThemePicture theme={value} />
              <span className="sp-look__name">
                <span className="sp-look__radio" aria-hidden="true"><CheckMark checked={theme === value} /></span>
                {label}
              </span>
            </label>
          ))}
        </div>
        <p className="sp-look__note" id={`${id}-theme`}>
          {theme === 'system' ? `Follows your device, which is ${device === 'light' ? 'Light' : 'Dark'} right now.` : THEME_NOTE[theme]}
        </p>
        {themeError}
      </fieldset>

      <Separator />
      <div className="sp-look__group">
        <Row title="Density" note={density === 'compact' ? 'Shorter rows and controls, so more fits on screen' : 'Room to breathe'}>
          <SegmentedControl<Density> aria-label="Density" value={density} onChange={(next) => onChange({ density: next })}
            options={[{ value: 'comfortable', label: 'Comfortable' }, { value: 'compact', label: 'Compact' }]} />
        </Row>
        {sidebar ? (
          <Row title="Sidebar" note={sidebar.collapsed ? 'Icons; the names show when you point at them' : 'Icons with names'}>
            <SegmentedControl aria-label="Sidebar" value={sidebar.collapsed ? 'icons' : 'full'}
              onChange={(next) => sidebar.onChange(next === 'icons')}
              options={[{ value: 'full', label: 'Full' }, { value: 'icons', label: 'Icons only' }]} />
          </Row>
        ) : null}
      </div>

      <Separator />
      <div className="sp-look__group">
        <div className="sp-look__size">
          <label className="sp-look__title" htmlFor={`${id}-size`}>Text size</label>
          <output className="sp-look__value sp-num" htmlFor={`${id}-size`}>{textSize} px</output>
          <input id={`${id}-size`} type="range" className="sp-range" min={TEXT_SIZE.min} max={TEXT_SIZE.max} step={1} value={textSize}
            aria-valuetext={`${textSize} pixels`} aria-describedby={`${id}-size-note`} style={{ '--fill': `${fill * 100}%` } as CSSProperties}
            onChange={(event) => onChange({ textSize: event.currentTarget.valueAsNumber })} />
          <p className="sp-look__note" id={`${id}-size-note`}>
            {textSize === TEXT_SIZE.standard ? 'Default, the size the app is designed at.' : `The default is ${TEXT_SIZE.standard} px.`}
          </p>
        </div>
        <Row title="Increase contrast" note="Stronger secondary text and lines" htmlFor={`${id}-contrast`}>
          <Switch id={`${id}-contrast`} checked={contrast} onChange={(next) => onChange({ contrast: next })} />
        </Row>
      </div>

      <p className="sp-look__scope">{scope}</p>
    </section>
  );
}

function Row({ title, note, htmlFor, children }: { title: string; note: string; htmlFor?: string; children: ReactNode }) {
  const Title = htmlFor ? 'label' : 'span';
  return (
    <div className="sp-look__row">
      <div>
        <Title className="sp-look__title" {...(htmlFor ? { htmlFor } : {})}>{title}</Title>
        <p className="sp-look__note">{note}</p>
      </div>
      {children}
    </div>
  );
}

/** A tiny page in that theme. The colours are both themes' own, so they don't follow the current one. */
function ThemePicture({ theme }: { theme: ThemeChoice }) {
  return (
    <span className="sp-look__picture" aria-hidden="true">
      {theme !== 'dark' ? <PictureHalf tone="light" /> : null}
      {theme !== 'light' ? <PictureHalf tone="dark" half={theme === 'system'} /> : null}
    </span>
  );
}

function PictureHalf({ tone, half = false }: { tone: 'light' | 'dark'; half?: boolean }) {
  return (
    <span className="sp-look__page" data-tone={tone} data-half={half || undefined}>
      <span className="sp-look__lines"><i /><i /><i /></span>
      <span className="sp-look__sheet"><i /><i /><i /></span>
    </span>
  );
}
