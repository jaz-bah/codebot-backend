import { csvCell, csvLine, toCsv } from '../src/common/utils/csv';

describe('csv utils', () => {
  it('serializes primitives and empties', () => {
    expect(csvCell('hello')).toBe('hello');
    expect(csvCell(42)).toBe('42');
    expect(csvCell(-7.5)).toBe('-7.5');
    expect(csvCell(true)).toBe('true');
    expect(csvCell(false)).toBe('false');
    expect(csvCell(null)).toBe('');
    expect(csvCell(undefined)).toBe('');
    expect(csvCell(Number.NaN)).toBe('');
    expect(csvCell(Number.POSITIVE_INFINITY)).toBe('');
  });

  it('quotes cells containing commas, quotes or newlines (RFC 4180)', () => {
    expect(csvCell('a,b')).toBe('"a,b"');
    expect(csvCell('say "hi"')).toBe('"say ""hi"""');
    expect(csvCell('line1\nline2')).toBe('"line1\nline2"');
    expect(csvCell('line1\r\nline2')).toBe('"line1\r\nline2"');
  });

  it('guards spreadsheet formula triggers in strings only', () => {
    expect(csvCell('=SUM(A1:A2)')).toBe("'=SUM(A1:A2)");
    expect(csvCell('+1')).toBe("'+1");
    expect(csvCell('-1')).toBe("'-1");
    expect(csvCell('@cmd')).toBe("'@cmd");
    expect(csvCell('\tindented')).toBe("'\tindented");
    expect(csvCell('\rcr')).toBe('"\'\rcr"');
    // Real numeric negatives stay numeric.
    expect(csvCell(-12)).toBe('-12');
    // Formula prefix + special chars are both handled (quoted).
    expect(csvCell('=HYPERLINK("http://x","y")')).toBe('"\'=HYPERLINK(""http://x"",""y"")"');
  });

  it('serializes dates as ISO strings and objects as JSON', () => {
    expect(csvCell(new Date('2026-12-29T10:20:30.000Z'))).toBe('2026-12-29T10:20:30.000Z');
    expect(csvCell(new Date('not a date'))).toBe('');
    expect(csvCell({ a: 1 })).toBe('"{""a"":1}"');
    expect(csvCell([1, 2])).toBe('"[1,2]"');
    expect(csvCell({ note: 'a,b' })).toBe('"{""note"":""a,b""}"');
  });

  it('builds lines and documents with CRLF + trailing newline', () => {
    expect(csvLine(['a', 'b,c', null, 1])).toBe('a,"b,c",,1');
    const csv = toCsv(
      ['id', 'name'],
      [
        [1, 'Alice'],
        [2, 'Bob, Jr.'],
      ],
    );
    expect(csv).toBe('id,name\r\n1,Alice\r\n2,"Bob, Jr."\r\n');
    expect(toCsv(['only'], [])).toBe('only\r\n');
  });
});
