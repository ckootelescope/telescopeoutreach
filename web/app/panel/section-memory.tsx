'use client';

import { useEffect } from 'react';

/**
 * Remembers which Overview sections Calvin keeps open or closed, across
 * companies, in localStorage (keyed by the section title). Renders nothing.
 */
export function SectionMemory() {
  useEffect(() => {
    const secs = Array.from(document.querySelectorAll<HTMLDetailsElement>('details.psec[data-mem]'));
    const off: (() => void)[] = [];
    for (const d of secs) {
      const key = 'psec:' + d.dataset.mem;
      const saved = localStorage.getItem(key);
      if (saved !== null) d.open = saved === '1';
      const on = () => localStorage.setItem(key, d.open ? '1' : '0');
      d.addEventListener('toggle', on);
      off.push(() => d.removeEventListener('toggle', on));
    }
    return () => off.forEach((f) => f());
  }, []);
  return null;
}
