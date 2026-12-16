import { describe, expect, test } from 'vitest';
import { csvCell, csvLine, guardFormula } from './csv';
import { ticketsToCsv } from './exportUtils';

// Review of #813 (Dec 2026): every CSV writer goes through csvCell (formula guard + quoting).
describe('csvCell', () => {
  test('formula starts get a leading quote; quoting doubles quotes', () => {
    expect(csvCell('=HYPERLINK("https://evil.example","x")')).toBe('"\'=HYPERLINK(""https://evil.example"",""x"")"');
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@me')).toBe("'@me");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('a,b')).toBe('"a,b"');
  });

  test('real numbers stay as they are, null is empty', () => {
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell(null)).toBe('');
    expect(csvLine(['x', 1, '=y'])).toBe("x,1,'=y");
    expect(guardFormula('-x')).toBe("'-x");
  });

  test('the ticket CSV export writes every cell through it', () => {
    const csv = ticketsToCsv([{ 'Ticket ID': 501, Subject: '=cmd|"/c calc"!A1', Requester: 'Example, Person' }]);
    expect(csv).toBe('Ticket ID,Subject,Requester\r\n501,"\'=cmd|""/c calc""!A1","Example, Person"');
  });
});
