import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * An invisible copy of some UI, only there to be measured (the ticket header's
 * chips while they sit on the created line — hooks/useActionFold). Out of the
 * tab order and the accessibility tree; its `id` and `data-testid` attributes
 * are stripped after every render, so the page never carries duplicates.
 */
export default function MeasureCopy({ measureRef, className = '', children }) {
  const boxRef = useRef(null);
  const setRef = useCallback((el) => {
    boxRef.current = el;
    if (typeof measureRef === 'function') measureRef(el);
    else if (measureRef) measureRef.current = el;
  }, [measureRef]);
  useLayoutEffect(() => {
    for (const el of boxRef.current?.querySelectorAll('[id], [data-testid]') || []) {
      el.removeAttribute('id');
      el.removeAttribute('data-testid');
    }
  });
  return (
    <div aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 h-0 w-0 overflow-hidden">
      <div ref={setRef} inert="" className={`flex w-max flex-nowrap items-center whitespace-nowrap ${className}`}>
        {children}
      </div>
    </div>
  );
}
