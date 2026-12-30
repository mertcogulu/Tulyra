/** Rows and columns added to and removed from a table on the document editor's page, with merged cells kept whole. Own code. */

export type TableChange = "addRow" | "addCol" | "delRow" | "delCol";

/** The cell at each row and column of a table on the page. */
function cellsOf(table: HTMLTableElement): HTMLTableCellElement[][] {
  const rows = [...table.rows];
  const map: HTMLTableCellElement[][] = rows.map(() => []);
  rows.forEach((row, r) => {
    let c = 0;
    for (const cell of row.cells) {
      while (map[r]![c]) c++;
      const down = cell.rowSpan === 0 ? rows.length : cell.rowSpan;
      for (let i = r; i < Math.min(rows.length, r + down); i++) for (let k = 0; k < Math.min(63, cell.colSpan); k++) map[i]![c + k] ??= cell;
    }
  });
  return map;
}

const emptyCell = (table: HTMLTableElement) => {
  const td = table.ownerDocument.createElement("td");
  td.innerHTML = "<br>";
  return td;
};

/** Puts a cell into a row before the first one of that row which stands past a column. */
function putInRow(row: HTMLTableRowElement, places: HTMLTableCellElement[], past: number, cell: HTMLTableCellElement) {
  const after = [...row.cells].find((x) => x !== cell && places.indexOf(x) > past);
  if (after) after.before(cell);
  else row.append(cell);
}

/** Adds a row below or a column beside a cell of the table, or removes the cell's. */
export function changeTable(table: HTMLTableElement, cell: HTMLTableCellElement, change: TableChange) {
  const rows = [...table.rows];
  const map = cellsOf(table);
  const r = (cell.parentElement as HTMLTableRowElement).rowIndex;
  const c = map[r]!.indexOf(cell);
  const cols = Math.max(...map.map((row) => row.length));
  if (change === "addRow") {
    const last = Math.min(rows.length, r + Math.max(1, cell.rowSpan)) - 1;
    const row = table.ownerDocument.createElement("tr");
    const grown = new Set<HTMLTableCellElement>();
    for (let k = 0; k < cols; k++) {
      const above = map[last]![k];
      if (above && above === map[last + 1]?.[k]) grown.add(above);
      else row.append(emptyCell(table));
    }
    for (const x of grown) x.rowSpan++;
    rows[last]!.after(row);
  } else if (change === "delRow") {
    for (const x of new Set(map[r]!.filter(Boolean))) {
      if (x.rowSpan <= 1) continue;
      x.rowSpan--;
      // A cell that starts in the row and goes on below it moves down with its contents.
      if (x.parentElement === rows[r] && rows[r + 1]) putInRow(rows[r + 1]!, map[r + 1]!, map[r]!.indexOf(x), x);
    }
    rows[r]!.remove();
  } else if (change === "addCol") {
    const last = c + Math.min(63, cell.colSpan) - 1;
    const grown = new Set<HTMLTableCellElement>();
    rows.forEach((row, i) => {
      const left = map[i]![last];
      if (left && left === map[i]![last + 1]) grown.add(left);
      else putInRow(row, map[i]!, last, emptyCell(table));
    });
    for (const x of grown) x.colSpan++;
  } else
    for (const x of new Set(map.map((row) => row[c]).filter((x) => x !== undefined))) {
      if (x.colSpan > 1) x.colSpan--;
      else x.remove();
    }
}
