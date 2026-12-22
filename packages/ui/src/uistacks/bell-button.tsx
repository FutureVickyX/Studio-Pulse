// UI Stacks Bell button (MIT, see LICENSE). The existing notification feed owns every read state.
import { useEffect, useRef } from 'react';
import { animate } from 'motion/react';
import { IconButton } from '../Button';
import { IconBell } from '../icons';
import { useReduce } from './useReduce';

interface BellProps {
  /** Undefined while loading, so the first response never rings. */
  count?: number | undefined;
  size?: number;
}

export function NotificationBell({ count, size = 18 }: BellProps) {
  const swing = useRef<HTMLSpanElement>(null);
  const previous = useRef(count);
  const reduce = useReduce();
  useEffect(() => {
    const last = previous.current;
    previous.current = count;
    const el = swing.current;
    if (!el || reduce || last == null || count == null || count <= last || !el.getClientRects().length) return;
    const playback = animate(el, { rotate: [0, -14, 10, -4, 1.5, 0] }, {
      duration: 0.72, times: [0, 0.17, 0.34, 0.56, 0.78, 1], ease: 'easeInOut',
    });
    return () => playback.cancel();
  }, [count, reduce]);

  return <span className="sp-bell__glyph" ref={swing} aria-hidden><IconBell size={size} /></span>;
}

/** Use the existing notification route so a tap never marks unseen messages read. */
export function BellButton({ count, onClick }: Pick<BellProps, 'count'> & { onClick: () => void }) {
  const unread = count ?? 0;
  return (
    <IconButton
      className="sp-bell"
      label={unread > 0 ? `Notifications, ${unread} unread` : 'Notifications'}
      onClick={onClick}
      icon={<>
        <NotificationBell count={count} size={20} />
        {unread > 0 && <span aria-hidden className="sp-bell__count">{unread > 99 ? '99+' : unread}</span>}
      </>}
    />
  );
}
