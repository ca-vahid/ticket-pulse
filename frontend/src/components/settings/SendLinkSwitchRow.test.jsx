/** @vitest-environment jsdom */
// eslint-disable-next-line no-unused-vars
import React, { useState } from 'react';
import '@testing-library/jest-dom/vitest';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import SendLinkSwitchRow, { LINK_UNDO_MS } from './SendLinkSwitchRow';

const KEY = 'appendAfterHoursSupportLink';
const OPTION = { key: KEY, title: 'Append after-hours link', description: 'Adds the hosted page.', activePreview: 'Request immediate support', liveRule: 'Live rule.' };

function graph(nodes, edges) {
  return {
    version: 1,
    nodes: nodes.map(([id, type, data = {}]) => ({ id, type, data: { ...data } })),
    edges: edges.map((e, i) => { const [source, target] = e.split('>'); return { id: `e${i}`, source, target }; }),
    metadata: {},
  };
}
// Path A has the link on (set on its template), path B does not: "on for some paths".
const mixedDefinition = () => graph(
  [['t', 'trigger'], ['b', 'branch'], ['A', 'template_render', { label: 'After-hours reply', [KEY]: true }], ['B', 'template_render'], ['s', 'send_email']],
  ['t>b', 'b>A', 'b>B', 'A>s', 'B>s'],
);
const clone = (d) => JSON.parse(JSON.stringify(d));

let latest = null;
function Harness() {
  const [definition, setDefinition] = useState(mixedDefinition);
  latest = definition;
  return (
    <>
      <SendLinkSwitchRow
        definition={definition}
        sendNodeId="s"
        option={OPTION}
        onEdit={(mutator) => setDefinition((cur) => { const next = clone(cur); mutator(next); return next; })}
        onRestore={(previous) => setDefinition(clone(previous))}
      />
      <button type="button" onClick={() => setDefinition((cur) => ({ ...clone(cur), metadata: { touched: true } }))}>other edit</button>
    </>
  );
}

// The panel keys each row by node, so an Undo never carries over to another Send step.
function TwoNodes() {
  const [nodeId, setNodeId] = useState('s');
  const [definition, setDefinition] = useState(() => {
    const d = mixedDefinition();
    d.nodes.push({ id: 's2', type: 'send_email', data: {} });
    d.edges.push({ id: 'e9', source: 'B', target: 's2' });
    return d;
  });
  return (
    <>
      <button type="button" onClick={() => setNodeId('s2')}>select second send</button>
      <SendLinkSwitchRow
        key={`${nodeId}:${OPTION.key}`}
        definition={definition}
        sendNodeId={nodeId}
        option={OPTION}
        onEdit={(mutator) => setDefinition((cur) => { const next = clone(cur); mutator(next); return next; })}
        onRestore={(previous) => setDefinition(clone(previous))}
      />
    </>
  );
}

afterEach(() => { cleanup(); vi.useRealTimers(); latest = null; });

describe('mixed link switch', () => {
  test('on for some paths: an indeterminate switch (aria-checked="mixed") and the explanation', () => {
    render(<Harness />);
    const sw = screen.getByRole('switch');
    expect(sw).toHaveAttribute('aria-checked', 'mixed');
    expect(sw).toHaveAttribute('data-mixed');
    expect(sw).toHaveAttribute('data-state', 'unchecked'); // the normal neutral track, no third colour
    expect(screen.getByTestId(`send-email-link-mixed-${KEY}`)).toHaveTextContent('On for some paths (set on After-hours reply)');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  test('a click turns it on for every path; Undo restores the exact previous definition', () => {
    render(<Harness />);
    const before = clone(latest);
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
    expect(latest.nodes.find((n) => n.id === 's').data[KEY]).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(latest).toEqual(before);
    expect(screen.getByRole('switch')).toHaveAttribute('aria-checked', 'mixed');
    // one undo only
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  test('Undo goes after about 10 seconds', () => {
    vi.useFakeTimers();
    render(<Harness />);
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    act(() => { vi.advanceTimersByTime(LINK_UNDO_MS + 50); });
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  test('Undo goes at the next edit', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'other edit' }));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  test('switching to another Send step while Undo shows hides it', () => {
    render(<TwoNodes />);
    fireEvent.click(screen.getByRole('switch'));
    expect(screen.getByRole('button', { name: 'Undo' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'select second send' }));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  test('after Undo, no second Undo is offered', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  test('keyboard: Space toggles it (a real button), with the shared focus ring', () => {
    render(<Harness />);
    const sw = screen.getByRole('switch');
    expect(sw.tagName).toBe('BUTTON');
    expect(sw.className).toContain('tp-focus-ring');
    sw.focus();
    // jsdom does not turn Space into a click; the button's own activation is the click.
    fireEvent.click(sw);
    expect(sw).toHaveAttribute('aria-checked', 'true');
  });
});
