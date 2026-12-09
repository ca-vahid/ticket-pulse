/** @vitest-environment jsdom */
import { describe, expect, test } from 'vitest';
import { render } from '@testing-library/react';
import { createElement } from 'react';
import { highlightText, snippetText } from './highlight';

const marks = (nodes) => {
  const { container } = render(createElement('span', null, nodes));
  return [...container.querySelectorAll('mark.tp-search-mark')].map((m) => m.textContent);
};

describe('search highlighting', () => {
  test('marks a query word only where it starts a word', () => {
    expect(marks(highlightText('Cannot receive external email', 'not'))).toEqual([]);
    expect(marks(highlightText('Mail will not send', 'not'))).toEqual(['not']);
    expect(marks(highlightText('Email stopped working', 'email'))).toEqual(['Email']);
  });

  test('word starts after punctuation, digits stay part of a word, any script', () => {
    expect(marks(highlightText('Re: (email) bounce', 'email'))).toEqual(['email']);
    expect(marks(highlightText('TP-1042 and 21042', '1042'))).toEqual(['1042']);
    expect(marks(highlightText('Café Ödeme ödeme', 'ödeme'))).toEqual(['Ödeme', 'ödeme']);
    expect(marks(highlightText('Grünödeme', 'ödeme'))).toEqual([]);
  });

  test('several words, any order, and the text is kept whole', () => {
    const { container } = render(createElement('span', null, highlightText('Printer jam on floor 3', 'jam printer')));
    expect(container.textContent).toBe('Printer jam on floor 3');
    expect([...container.querySelectorAll('mark')].map((m) => m.textContent)).toEqual(['Printer', 'jam']);
  });

  test('conversation snippets keep the server marks exactly, even inside words', () => {
    expect(marks(snippetText('the [[not]]ification and Can[[not]]'))).toEqual(['not', 'not']);
  });
});
