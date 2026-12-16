import { csvCell, csvLine, guardFormula } from '../src/utils/csv.js';

// Review of #813 (Dec 2026): one CSV cell helper with the spreadsheet-formula guard.
describe('csvCell', () => {
  test('text starting with = + - @ tab or CR gets a leading quote', () => {
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(csvCell('+44 20')).toBe("'+44 20");
    expect(csvCell('-3')).toBe("'-3");
    expect(csvCell('@SUM(A1)')).toBe("'@SUM(A1)");
    expect(csvCell('\tx')).toBe("'\tx");
    expect(csvCell('\rx')).toBe('"\'\rx"');
  });

  test('then quoted when it holds , " CR or LF, quotes doubled', () => {
    expect(csvCell('=HYPERLINK("https://evil.example","x")')).toBe('"\'=HYPERLINK(""https://evil.example"",""x"")"');
    expect(csvCell('a, b')).toBe('"a, b"');
    expect(csvCell('line\nbreak')).toBe('"line\nbreak"');
    expect(csvCell('plain')).toBe('plain');
  });

  test('real numbers stay numbers, negatives included; empty for null', () => {
    expect(csvCell(-3)).toBe('-3');
    expect(csvCell(42)).toBe('42');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(true)).toBe('true');
  });

  test('csvLine and guardFormula', () => {
    expect(csvLine(['TP-1', '=cmd', 2])).toBe("TP-1,'=cmd,2");
    expect(guardFormula('=x')).toBe("'=x");
    expect(guardFormula(5)).toBe(5);
  });
});
