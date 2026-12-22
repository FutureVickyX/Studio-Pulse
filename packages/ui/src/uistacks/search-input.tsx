/** UI Stacks Search input (MIT, see LICENSE) · https://uistacks.dev/components/search-input
 * Controlled filters use local recents. Command palettes keep their own results and shortcuts.
 */
import { useId, useRef, useState, type KeyboardEvent, type ComponentProps } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { useReduce } from './useReduce';
import { Clock, LoaderCircle, Search, X } from 'lucide-react';

export interface SearchInputProps extends Pick<ComponentProps<'input'>,
  'autoFocus' | 'placeholder' | 'onKeyDown' | 'aria-controls' | 'aria-activedescendant' | 'aria-expanded'
> {
  'aria-label': string;
  value: string;
  onValueChange: (value: string) => void;
  /** Keep up to five explicitly submitted searches in this mounted filter only. */
  remember?: boolean;
  loading?: boolean;
  size?: 'sm' | 'md';
  inputRef?: React.RefObject<HTMLInputElement | null>;
  className?: string;
}

const spring = { type: 'spring', stiffness: 520, damping: 34 } as const;

/** Bolds the typed text inside a recent search. */
function Highlight({ text, query }: { text: string; query: string }) {
  const at = query ? text.toLowerCase().indexOf(query) : -1;
  if (at < 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <mark>{text.slice(at, at + query.length)}</mark>
      {text.slice(at + query.length)}
    </>
  );
}

export function SearchInput({
  value: query,
  onValueChange: setQuery,
  remember = false,
  loading = false,
  size = 'md',
  inputRef,
  className = '',
  onKeyDown,
  ...field
}: SearchInputProps) {
  const uid = useId();
  const listId = `${uid}-list`;
  const localInput = useRef<HTMLInputElement>(null);
  const input = inputRef ?? localInput;
  const reduce = useReduce();
  const [list, setRecent] = useState<string[]>([]);
  const [open, setOpenRaw] = useState(false);
  const [active, setActive] = useState(-1);
  const [said, setSaid] = useState('');

  const q = query.trim().toLowerCase();
  const rows = list.filter((r) => !q || (r.toLowerCase().includes(q) && r.toLowerCase() !== q));
  const showList = remember && open && rows.length > 0;
  const hot = active >= 0 && active < rows.length ? active : -1;

  const setOpen = (next: boolean) => {
    setOpenRaw(next);
    if (!next) setActive(-1);
  };
  const submit = (text: string) => {
    const t = text.trim();
    if (!t) return;
    if (t !== query) setQuery(t);
    setRecent([t, ...list.filter((r) => r.toLowerCase() !== t.toLowerCase())].slice(0, 5));
    setOpen(false);
  };
  const remove = (r: string) => {
    const i = rows.indexOf(r);
    setRecent(list.filter((x) => x !== r));
    setSaid(`Removed ${r} from recent searches`);
    if (hot >= 0) setActive(Math.min(i, rows.length - 2));
    input.current?.focus();
  };
  const clear = () => {
    setQuery('');
    input.current?.focus();
    setOpen(false);
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    onKeyDown?.(e);
    if (e.defaultPrevented) return;
    const k = e.key;
    if (k === 'Escape' && (showList || query)) {
      e.preventDefault();
      if (showList) setOpen(false);
      else clear();
      return;
    }
    if (!remember) return;
    if (rows.length && (k === 'ArrowDown' || k === 'ArrowUp')) {
      e.preventDefault();
      setOpenRaw(true);
      const n = rows.length;
      setActive(hot < 0 ? (k === 'ArrowDown' ? 0 : n - 1) : (hot + (k === 'ArrowDown' ? 1 : -1) + n) % n);
    } else if (k === 'Enter') {
      e.preventDefault();
      submit(rows[hot] ?? query);
    } else if (k === 'Delete' && rows[hot] && (e.shiftKey || input.current?.selectionStart === query.length)) {
      e.preventDefault();
      remove(rows[hot]);
    } else if (k === 'Tab') setOpen(false);
  };

  const pop = reduce ? false : { opacity: 0, scale: 0.6 };
  const transition = reduce ? { duration: 0 } : spring;
  const Icon = loading ? LoaderCircle : Search;
  return (
    <div className={`sp-search sp-search--${size} ${className}`}>
      <div className="sp-search__field" onMouseDown={(e) => {
        if (e.target === input.current || (e.target as HTMLElement).closest('button')) return;
        e.preventDefault();
        input.current?.focus();
      }}>
        <motion.span key={loading ? 'loading' : 'search'} className="sp-search__icon" aria-hidden
          initial={pop} animate={{ opacity: 1, scale: 1 }} transition={transition}>
          <Icon size={16} strokeWidth={1.5} className={loading ? 'sp-search__spinner' : undefined} />
        </motion.span>
        <input
          type="search"
          ref={input}
          role={remember || field['aria-controls'] ? 'combobox' : 'searchbox'}
          enterKeyHint="search"
          autoComplete="off"
          spellCheck={false}
          aria-autocomplete={remember ? 'list' : undefined}
          aria-expanded={remember ? showList : undefined}
          aria-controls={showList ? listId : undefined}
          aria-activedescendant={showList && hot >= 0 ? `${uid}-option-${hot}` : undefined}
          aria-describedby={showList ? `${uid}-help` : undefined}
          aria-busy={loading || undefined}
          {...field}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(-1);
            setOpenRaw(true);
          }}
          onFocus={() => setOpenRaw(true)}
          onBlur={() => setOpen(false)}
          onClick={() => setOpenRaw(true)}
          onKeyDown={handleKeyDown}
        />
        <AnimatePresence initial={false}>
          {query && (
            <motion.button
              key="clear" type="button" tabIndex={-1} aria-label="Clear search"
              initial={pop} animate={{ opacity: 1, scale: 1 }} exit={reduce ? undefined : { opacity: 0, scale: 0.6 }}
              transition={transition}
              onMouseDown={(e) => e.preventDefault()}
              onClick={clear}
            >
              <X size={16} strokeWidth={1.5} />
            </motion.button>
          )}
        </AnimatePresence>
      </div>
      {showList && (
        <motion.div
          className="sp-search__recent"
          initial={reduce ? false : { opacity: 0, scale: 0.96, y: -4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={transition}
          onMouseDown={(e) => e.preventDefault()}
        >
          <div id={`${uid}-heading`} className="sp-search__heading">Recent searches</div>
          <ul role="listbox" id={listId} aria-labelledby={`${uid}-heading`}>
            {rows.map((r, i) => (
              <li
                key={r}
                id={`${uid}-option-${i}`}
                role="option" aria-selected={i === hot} aria-label={r}
                onPointerMove={() => i !== hot && setActive(i)}
                onClick={() => submit(r)}
              >
                <Clock aria-hidden size={16} strokeWidth={1.5} />
                <span><Highlight text={r} query={q} /></span>
                <button
                  type="button" tabIndex={-1} aria-label={`Remove ${r}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    remove(r);
                  }}
                >
                  <X size={16} strokeWidth={1.5} />
                </button>
              </li>
            ))}
          </ul>
          <p id={`${uid}-help`} className="sp-visually-hidden">Use the arrow keys to move, Enter to search, and Delete to remove a search.</p>
        </motion.div>
      )}
      {remember && <span aria-live="polite" className="sp-visually-hidden">{said}</span>}
    </div>
  );
}
