// Keep physical line numbers for diagnostics, including after quoted newlines.
function parseCsv(text) {
  const rows = [];
  let cells = [];
  let value = '';
  let line = 1;
  let start = 1;
  let state = 'start';
  const fail = message => ({ error: { row: start, message } });
  const finishCell = () => {
    cells.push(value.trim());
    value = '';
    state = 'start';
  };
  const finishRow = () => {
    const blank = cells.length === 0 && state !== 'closed' && !value.trim();
    finishCell();
    if (!blank) rows.push({ row: start, cells });
    cells = [];
  };

  for (const character of text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n')) {
    if (character === '"') {
      if (state === 'plain') return fail('Unexpected quote in an unquoted field');
      if (state === 'closed') value += '"';
      state = state === 'quoted' ? 'closed' : 'quoted';
    } else if (state === 'quoted') {
      value += character;
    } else if (character === ',') {
      finishCell();
    } else if (character === '\n') {
      finishRow();
      start = line + 1;
    } else if (state === 'closed') {
      return fail('Expected a comma or line ending after the closing quote');
    } else {
      value += character;
      state = 'plain';
    }
    if (character === '\n') line++;
  }
  if (state === 'quoted') return fail('Unclosed quoted field');
  finishRow();
  return { rows };
}

module.exports = parseCsv;
