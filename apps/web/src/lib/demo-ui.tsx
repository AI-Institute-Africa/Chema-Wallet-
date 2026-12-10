'use client';
// React side of demo mode (see demo.ts): fill a form once on load, and show the
// "sample details" note with a Clear button. Renders nothing outside demo sessions.
import { useEffect, useRef, useState } from 'react';
import { isDemo } from './demo';

/** Runs `fill` once after mount when this session is a demo. Returns [shown, hide]. */
export function useDemoFill(fill: () => void): [boolean, () => void] {
  const [on, setOn] = useState(false);
  const once = useRef(fill);
  useEffect(() => {
    if (!isDemo()) return;
    once.current();
    setOn(true);
  }, []);
  return [on, () => setOn(false)];
}

export function DemoNote({ shown, onClear }: { shown: boolean; onClear: () => void }) {
  if (!shown) return null;
  return (
    <p className="hint" role="note">
      Demo mode: sample details are filled in. Change anything you like.{' '}
      <button type="button" className="secondary small" onClick={onClear}>
        Clear
      </button>
    </p>
  );
}
