import {
  createContext, useCallback, useContext, useId, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore,
} from 'react';
import type { ReactNode } from 'react';
import { BrandMark } from './BrandMark';
import { cx } from './cx';
import { IconAlertCircle, IconChevronDown, IconChevronRight, IconChevronsUpDown, IconRefresh, IconSidebar } from './icons';
import { Menu, Tooltip } from './overlay';
import type { MenuItem } from './overlay';

// The sidebar both apps share. It collapses to icons; every icon then keeps its words as a tooltip
// and as its accessible name.

// ---------------------------------------------------------------------------------------------
// What a sidebar remembers (pure, unit-tested in tests/unit/web/sidebar-view.test.ts)
// ---------------------------------------------------------------------------------------------

export interface SidebarPrefs {
  readonly collapsed: boolean;
  /** Items the user opened (true) or closed (false), by id. */
  readonly open: Readonly<Record<string, boolean>>;
}

/** Stored text to preferences. Anything unreadable falls back to an expanded sidebar. */
export function parseSidebarPrefs(text: string | null): SidebarPrefs {
  let value: unknown = null;
  try {
    value = JSON.parse(text ?? 'null');
  } catch {
    // Not ours, or cut short.
  }
  const { collapsed, open } = (value ?? {}) as { collapsed?: unknown; open?: unknown };
  const choices = Object.entries((open ?? {}) as Record<string, unknown>);
  return {
    collapsed: collapsed === true,
    open: Object.fromEntries(choices.filter((entry): entry is [string, boolean] => typeof entry[1] === 'boolean')),
  };
}

/**
 * Whether an item shows its sub-items. `page` is the current page when it belongs to the item:
 * the item is then open, unless the user closed it on that very page (`closedOn`). Elsewhere the
 * user's last choice counts.
 */
export function navItemOpen(chosen: boolean | undefined, page: string | null, closedOn: string | null): boolean {
  return page === null ? chosen === true : closedOn !== page;
}

/** Focus is where plain typing goes, so text shortcuts such as Ctrl+B belong to the field. */
export function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement) return true;
  if (target instanceof HTMLInputElement) {
    return !['checkbox', 'radio', 'button', 'submit', 'reset', 'range', 'color'].includes(target.type);
  }
  return false;
}

type ShortcutKeys = Pick<KeyboardEvent, 'key' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'altKey' | 'repeat'>;

/** Ctrl+B or ⌘B, once per press. */
export function isSidebarShortcut(event: ShortcutKeys): boolean {
  return event.ctrlKey !== event.metaKey && !event.shiftKey && !event.altKey && !event.repeat && event.key.toLowerCase() === 'b';
}

const mac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

/** "Ctrl K", or "⌘ K" on a Mac. */
export function shortcutHint(key: string): string {
  return `${mac ? '⌘' : 'Ctrl'} ${key}`;
}

// ---------------------------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------------------------

export interface SidebarControls {
  /** Only icons are shown. Never true while the sidebar is a drawer. */
  collapsed: boolean;
  open: SidebarPrefs['open'];
  toggle: () => void;
  setOpen: (id: string, open: boolean) => void;
}

/** The web workspace's sidebar is a slide-over drawer at this width and below (web.css). */
const drawerQuery = typeof window === 'undefined' ? undefined : window.matchMedia?.('(max-width: 760px)');

function subscribeDrawer(notify: () => void) {
  drawerQuery?.addEventListener('change', notify);
  return () => drawerQuery?.removeEventListener('change', notify);
}

function readPrefs(key: string): SidebarPrefs {
  try {
    return parseSidebarPrefs(window.localStorage.getItem(key));
  } catch {
    return parseSidebarPrefs(null);
  }
}

function writePrefs(key: string, prefs: SidebarPrefs): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(prefs));
  } catch {
    // Storage is blocked or full: the choice lasts for this window only.
  }
}

/** Collapsed or not, and which items are open, kept under `key` in this browser or window. */
export function useSidebar(key: string, { drawer = false }: { drawer?: boolean } = {}): SidebarControls {
  const [prefs, setPrefs] = useState(() => readPrefs(key));
  const latest = useRef(prefs);
  const narrow = useSyncExternalStore(subscribeDrawer, () => drawerQuery?.matches ?? false, () => false);
  const sliding = drawer && narrow;

  const save = useCallback((next: SidebarPrefs) => {
    latest.current = next;
    setPrefs(next);
    writePrefs(key, next);
  }, [key]);
  const toggle = useCallback(() => {
    if (!sliding) save({ ...latest.current, collapsed: !latest.current.collapsed });
  }, [save, sliding]);
  const setOpen = useCallback((id: string, open: boolean) => {
    save({ ...latest.current, open: { ...latest.current.open, [id]: open } });
  }, [save]);

  return useMemo(
    () => ({ collapsed: prefs.collapsed && !sliding, open: prefs.open, toggle, setOpen }),
    [prefs, sliding, toggle, setOpen],
  );
}

const SidebarContext = createContext<SidebarControls>({ collapsed: false, open: {}, toggle: () => {}, setOpen: () => {} });

/** False outside a sidebar. */
export function useSidebarCollapsed(): boolean {
  return useContext(SidebarContext).collapsed;
}

// ---------------------------------------------------------------------------------------------
// Frame
// ---------------------------------------------------------------------------------------------

export interface SidebarWorkspace {
  name: string;
  role: string;
  /** The menu behind the name. Leave empty when there is nothing to choose. */
  items: readonly MenuItem[];
}

export interface SidebarFrameProps {
  controls: SidebarControls;
  /** Named under the product, in an app that shows one workspace at a time. */
  workspace?: SidebarWorkspace;
  /** A second header row (search, quick create). */
  tools?: ReactNode;
  /** The part that scrolls. */
  children: ReactNode;
  footer: ReactNode;
}

/** Where focus goes when `target` goes away: the page a sub-item or chevron belongs to, if any. */
function focusHeir(target: Element): HTMLElement | null {
  const entry = target.closest('.web-nav__sub')?.parentElement ?? target.closest('li');
  return entry?.querySelector<HTMLElement>('.web-nav__item') ?? null;
}

export function SidebarFrame({ controls, workspace, tools, children, footer }: SidebarFrameProps) {
  const { collapsed, toggle } = controls;
  const toggleRef = useRef<HTMLButtonElement>(null);
  const focused = useRef<{ control: Element; heir: HTMLElement | null } | null>(null);
  // Ctrl+B works from any control, and some exist in one layout only. The keyboard must not lose its place.
  useLayoutEffect(() => {
    const last = focused.current;
    if (!last || last.control.isConnected || document.activeElement !== document.body) return;
    (last.heir?.isConnected ? last.heir : toggleRef.current)?.focus();
  }, [collapsed]);

  const action = collapsed ? 'Expand sidebar' : 'Collapse sidebar';
  const hint = `${action} (${shortcutHint('B')})`;
  const brand = <Brand key="brand" workspace={workspace} />;
  // Collapsed, the logo is this button; the icon takes its place on hover and focus.
  const button = (
    <SidebarTip key="toggle" text={hint}>
      <button ref={toggleRef} type="button" className="web-side-toggle" aria-label={action}
        aria-keyshortcuts={mac ? 'Meta+b' : 'Control+b'} title={collapsed ? undefined : hint} onClick={toggle}>
        {collapsed ? <Logo /> : null}
        <IconSidebar size={18} />
      </button>
    </SidebarTip>
  );
  return (
    <SidebarContext.Provider value={controls}>
      <aside className="web-sidebar" aria-label="Sidebar" data-collapsed={collapsed || undefined}
        onFocus={({ target }) => { focused.current = { control: target, heir: focusHeir(target) }; }}
        onBlur={() => { focused.current = null; }}>
        <div className="web-sidebar__inner">
          <header className="web-sidebar__header">
            {/* Keyed, so changing places never remounts the control that has the focus. */}
            <div className="web-side-bar">{collapsed ? [button, brand] : [brand, button]}</div>
            {tools ? <div className="web-side-bar web-side-tools">{tools}</div> : null}
          </header>
          <div className="web-sidebar__scroll">{children}</div>
          <footer className="web-sidebar__footer">{footer}</footer>
        </div>
        {/* A larger target for the pointer; the keyboard has the button above. */}
        <button type="button" className="web-rail" tabIndex={-1} aria-label={action} title={hint} onClick={toggle} />
      </aside>
    </SidebarContext.Provider>
  );
}

/**
 * The words an icon loses when the sidebar is collapsed, shown beside it. It always wraps the
 * control, so collapsing never remounts it and keyboard focus stays put.
 */
export function SidebarTip({ text, children }: { text: ReactNode; children: ReactNode }) {
  const collapsed = useSidebarCollapsed();
  return <Tooltip content={collapsed ? text : null} placement="right">{children}</Tooltip>;
}

/** A problem: the sentence, or an icon standing for it when collapsed. */
export function SidebarAlert({ children }: { children: string }) {
  const collapsed = useSidebarCollapsed();
  return (
    <SidebarTip text={children}>
      <p className="web-side-alert" role="alert">
        {collapsed ? <IconAlertCircle size={18} /> : null}
        <span className={collapsed ? 'sp-visually-hidden' : undefined}>{children}</span>
      </p>
    </SidebarTip>
  );
}

/** Something failed to load: a text button, or a refresh icon when collapsed. */
export function SidebarRetry({ label, onClick }: { label: string; onClick: () => void }) {
  const collapsed = useSidebarCollapsed();
  return (
    <SidebarTip text={label}>
      <button type="button" className="web-side-retry" onClick={onClick}>
        {collapsed ? <IconRefresh size={18} /> : null}
        <span className={collapsed ? 'sp-visually-hidden' : undefined}>{label}</span>
      </button>
    </SidebarTip>
  );
}

// ---------------------------------------------------------------------------------------------
// Header: product and workspace
// ---------------------------------------------------------------------------------------------

function Logo() {
  return <span className="web-side-logo"><BrandMark size={16} /></span>;
}

/** Collapsed, only the workspace menu is left of this, as a button under the logo. */
function Brand({ workspace }: { workspace: SidebarWorkspace | undefined }) {
  const collapsed = useSidebarCollapsed();
  const items = workspace?.items ?? [];
  const full = workspace ? `${workspace.name} · ${workspace.role}` : undefined;
  if (collapsed && !items.length) return null;
  const face = (
    <>
      <Logo />
      <span className="web-side-text">
        <span className="web-side-name">Studio Pulse</span>
        {workspace ? (
          <span className="web-side-detail web-side-workspace">
            <span>{workspace.name}</span>
            {items.length ? <IconChevronDown size={13} /> : null}
          </span>
        ) : null}
      </span>
    </>
  );
  if (!workspace || !items.length) return <div className="web-side-card" title={full}>{face}</div>;
  const action = `Switch workspace: ${workspace.name}`;
  return (
    <Menu aria-label="Switch workspace" label="Switch workspace" items={items} trigger={(props) => (
      <SidebarTip text={action}>
        <button {...props} type="button" className={collapsed ? 'web-side-square' : 'web-side-card'}
          aria-label={collapsed ? action : `Studio Pulse, ${workspace.name}. Switch workspace`}
          title={collapsed ? undefined : full}>
          {collapsed ? <IconChevronsUpDown size={18} /> : face}
        </button>
      </SidebarTip>
    )} />
  );
}

// ---------------------------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------------------------

interface NavTarget {
  id: string;
  label: string;
  /** Renders a real link; a plain click still goes through `onSelect`. */
  href?: string;
  onSelect: () => void;
  /** This is the current page. */
  current?: boolean;
}

export interface NavSubItem extends NavTarget {
  /** A small icon after the label, with the word it stands for. */
  mark?: { icon: ReactNode; label: string };
}

export interface NavItem extends NavTarget {
  icon: ReactNode;
  disabled?: boolean;
  /** Native tooltip, and the tooltip when collapsed. Defaults to the label. */
  title?: string;
  /** `label` is the whole phrase ("3 open tasks"). */
  count?: { value: number; label: string };
  /** Pages under this one. With any, a chevron named `itemsLabel` shows and hides them. */
  items?: readonly NavSubItem[];
  itemsLabel?: string;
}

export function SidebarNav({ label, labelHidden = false, items, children }: {
  label: string;
  /** The label is only for assistive technology. */
  labelHidden?: boolean;
  items: readonly NavItem[];
  /** Notes about the whole group, between its label and its items. */
  children?: ReactNode;
}) {
  const collapsed = useSidebarCollapsed();
  const id = useId();
  return (
    <nav className="web-group" aria-labelledby={id}>
      <h2 id={id} className={cx('web-group__label', (collapsed || labelHidden) && 'sp-visually-hidden')}>{label}</h2>
      {children}
      <ul className="web-nav">{items.map((item) => <NavEntry key={item.id} item={item} />)}</ul>
    </nav>
  );
}

function NavEntry({ item }: { item: NavItem }) {
  const { collapsed, open: choices, setOpen } = useContext(SidebarContext);
  const [closedOn, setClosedOn] = useState<string | null>(null);
  const listId = useId();
  const { items = [], count } = item;

  const child = items.find((sub) => sub.current);
  const page = child?.id ?? (item.current ? item.id : null);
  // Going anywhere else ends the exception, so coming back opens the item again.
  if (closedOn !== null && closedOn !== page) setClosedOn(null);
  const open = items.length > 0 && !collapsed && navItemOpen(choices[item.id], page, closedOn);
  // One element marks the current page: the sub-item while it is visible, otherwise its parent.
  const current = page !== null && !(child && open);
  const name = count ? `${item.label}, ${count.label}` : item.label;
  // Browsers send no pointer events from a disabled button, so only a native tooltip shows there.
  const native = !collapsed || item.disabled;

  return (
    <li>
      <div className={cx('web-nav__row', items.length > 0 && !collapsed && 'web-nav__row--parent')} data-current={current || undefined}>
        <SidebarTip text={native ? null : item.title ?? name}>
          <NavControl item={{ ...item, current }} disabled={item.disabled} within={page !== null}
            title={native ? item.title ?? item.label : undefined}>
            {item.icon}
            <span className={cx('web-nav__label', collapsed && 'sp-visually-hidden')}>{item.label}</span>
            {count ? (
              <>
                {collapsed
                  ? <span className="web-nav__dot" aria-hidden="true" />
                  : <span className="web-nav__count" title={count.label} aria-hidden="true">{count.value}</span>}
                <span className="sp-visually-hidden">, {count.label}</span>
              </>
            ) : null}
          </NavControl>
        </SidebarTip>
        {items.length > 0 && !collapsed ? (
          <button type="button" className="web-nav__toggle" aria-expanded={open} aria-controls={open ? listId : undefined}
            aria-label={item.itemsLabel ?? `${item.label} pages`}
            onClick={() => {
              if (page !== null) setClosedOn(open ? page : null);
              setOpen(item.id, !open);
            }}>
            <IconChevronRight size={15} />
          </button>
        ) : null}
      </div>
      {open ? (
        <ul className="web-nav web-nav__sub" id={listId} aria-label={item.itemsLabel ?? `${item.label} pages`}>
          {items.map((sub) => (
            <li key={sub.id}>
              <NavControl item={sub} title={sub.label}>
                <span className="web-nav__label">{sub.label}</span>
                {sub.mark ? <>{sub.mark.icon}<span className="sp-visually-hidden">, {sub.mark.label}</span></> : null}
              </NavControl>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

function NavControl({ item, within, disabled, title, children }: {
  item: NavTarget;
  /** The current page is this one or under it. */
  within?: boolean;
  disabled?: boolean;
  title: string | undefined;
  children: ReactNode;
}) {
  const shared = {
    className: 'web-nav__item',
    'aria-current': item.current ? 'page' : undefined,
    'data-within': within || undefined,
    title,
  } as const;
  if (item.href === undefined) {
    return <button type="button" {...shared} disabled={disabled} onClick={item.onSelect}>{children}</button>;
  }
  return (
    <a {...shared} href={item.href} onClick={(event) => {
      if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      item.onSelect();
    }}>{children}</a>
  );
}

// ---------------------------------------------------------------------------------------------
// Footer: profile menu
// ---------------------------------------------------------------------------------------------

export interface SidebarProfileProps {
  /** Initials or an icon. */
  avatar: ReactNode;
  name: string;
  /** Under the name in the menu. */
  email: string | null;
  /** The line under the name in the sidebar. Defaults to the email. */
  detail?: ReactNode;
  /** `detail` in words, for the accessible name and the tooltip. */
  detailText?: string;
  /** The line asks for attention: collapsed, a dot on the avatar says so. */
  attention?: boolean;
  /** A longer explanation for the tooltip. */
  title?: string;
  /** Something new behind the menu: a badge, or a dot on the avatar when collapsed. */
  unread?: { value: number; label: string };
  items: readonly MenuItem[];
}

export function SidebarProfile({ avatar, name, email, detail, detailText, attention = false, title, unread, items }: SidebarProfileProps) {
  const collapsed = useSidebarCollapsed();
  // An account without a name goes by its email: say it once.
  const address = email === name ? null : email;
  const words = detailText ?? address;
  const full = title ?? [name, words, unread?.label].filter(Boolean).join(' · ');
  return (
    <Menu
      aria-label="Account"
      placement="top-start"
      items={items}
      header={
        <>
          <span className="web-side-avatar" aria-hidden="true">{avatar}</span>
          <span className="web-side-text">
            <span className="web-side-name" title={name}>{name}</span>
            {address ? <span className="web-side-detail" title={address}>{address}</span> : null}
          </span>
        </>
      }
      trigger={(props) => (
        <SidebarTip text={full}>
          <button {...props} type="button" className="web-side-card" title={collapsed ? undefined : full}
            data-current={items.some((item) => item.current) || undefined}
            aria-label={`Account: ${[name, words, unread?.label].filter(Boolean).join('. ')}`}>
            <span className="web-side-avatar" aria-hidden="true">
              {avatar}
              {collapsed && (attention || unread) ? <span className="web-side-avatar__dot" data-unread={!attention || undefined} /> : null}
            </span>
            {collapsed ? null : (
              <>
                <span className="web-side-text">
                  <span className="web-side-name">{name}</span>
                  {detail || address ? <span className="web-side-detail">{detail ?? address}</span> : null}
                </span>
                {unread ? <span className="web-side-unread" aria-hidden="true">{unread.value > 99 ? '99+' : unread.value}</span> : null}
                <IconChevronsUpDown size={16} />
              </>
            )}
          </button>
        </SidebarTip>
      )}
    />
  );
}
