import type { PluginContext } from '@toast-ui/editor';

/** Size selection uses the actual cell target, so popup relocation cannot change its coordinates. */
export function tablePicker({ eventEmitter }: PluginContext) {
  const body = document.createElement('div');
  body.className = 'table-size-picker';
  const fields = document.createElement('div');
  fields.className = 'table-size-fields';
  const input = (text: string, min: number, max: number) => {
    const label = document.createElement('label');
    label.textContent = text;
    const field = document.createElement('input');
    field.type = 'number';
    field.min = String(min);
    field.max = String(max);
    field.step = '1';
    field.value = '2';
    field.setAttribute('aria-label', text);
    label.append(field);
    fields.append(label);
    return field;
  };
  const columns = input('列数', 1, 10);
  const rows = input('行数（含表头）', 2, 15);
  const grid = document.createElement('div');
  grid.className = 'toastui-editor-table-selection';
  grid.setAttribute('aria-hidden', 'true');
  const table = document.createElement('div');
  table.className = 'toastui-editor-table';
  for (let r = 1; r <= 15; r++) {
    const row = document.createElement('div');
    row.className = 'toastui-editor-table-row';
    for (let c = 1; c <= 10; c++) {
      const cell = document.createElement('div');
      cell.className = 'toastui-editor-table-cell' + (r === 1 ? ' header' : '');
      cell.dataset.columns = String(c);
      cell.dataset.rows = String(Math.max(2, r));
      row.append(cell);
    }
    table.append(row);
  }
  const layer = document.createElement('div');
  layer.className = 'toastui-editor-table-selection-layer';
  grid.append(table, layer);
  const description = document.createElement('p');
  description.className = 'toastui-editor-table-description';
  description.setAttribute('aria-live', 'polite');
  const insert = document.createElement('button');
  insert.type = 'button';
  insert.textContent = '插入';
  insert.className = 'table-size-insert';
  const valid = () =>
    columns.checkValidity() && rows.checkValidity() && columns.value !== '' && rows.value !== '';
  const update = () => {
    insert.disabled = !valid();
    layer.hidden = !valid();
    if (!valid()) {
      description.textContent = '请输入 1–10 列、2–15 行';
      return;
    }
    description.textContent = `${columns.valueAsNumber} x ${rows.valueAsNumber}`;
    layer.style.width = `${columns.valueAsNumber * 20 - 1}px`;
    layer.style.height = `${rows.valueAsNumber * 20 - 1}px`;
  };
  const choose = (event: MouseEvent) => {
    const cell =
      event.target instanceof Element ? event.target.closest<HTMLElement>('[data-columns]') : null;
    if (!cell || !grid.contains(cell)) return false;
    columns.value = cell.dataset.columns!;
    rows.value = cell.dataset.rows!;
    update();
    return true;
  };
  const submit = () => {
    if (!valid()) return;
    eventEmitter.emit('command', 'addTable', {
      rowCount: rows.valueAsNumber,
      columnCount: columns.valueAsNumber,
    });
    eventEmitter.emit('closePopup');
  };
  grid.addEventListener('mousemove', choose);
  grid.addEventListener('click', (event) => {
    if (choose(event)) submit();
  });
  for (const field of [columns, rows]) {
    field.addEventListener('input', update);
    field.addEventListener('keydown', (event) => {
      if (event.key === 'Enter') {
        event.preventDefault();
        submit();
      }
    });
  }
  insert.addEventListener('click', submit);
  body.append(grid, description, fields, insert);
  update();
  return {
    toolbarItems: [
      {
        groupIndex: 3,
        itemIndex: 0,
        item: {
          name: 'table',
          className: 'table toastui-editor-toolbar-icons',
          tooltip: '插入表格',
          state: 'table' as const,
          popup: { body, className: 'toastui-editor-popup-add-table' },
        },
      },
    ],
  };
}
