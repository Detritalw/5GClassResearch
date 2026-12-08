/* 教师可读的数据展示组件：消费 readable-model 的输出，绝不直接展示原始 JSON 或英文蛇形字段名。
 * SPDX-License-Identifier: GPL-3.0-or-later */
import { describe, itemName, rowSummary, tableModel } from './readable-model';
import type { Fact, TableModel } from './readable-model';
import { FileTypeIcon } from './icons';

function TableView({ table, empty = '暂无数据。' }: { table: TableModel; empty?: string }) {
  if (!table.columns.length || !table.rows.length) return <p className="empty">{empty}</p>;
  return <div className="scroll-table"><table className="rd-table">
    <thead><tr>{table.columns.map(column => <th key={column.key}>{column.label}</th>)}</tr></thead>
    <tbody>{table.rows.map((cells, rowIndex) => <tr key={rowIndex}>{cells.map((cell, cellIndex) => <td key={cellIndex}>
      {cell.href ? <a className="button mini" href={cell.href} target="_blank" rel="noopener noreferrer">{cell.text}</a> : cell.text || '—'}
    </td>)}</tr>)}</tbody>
  </table></div>;
}

export function ReadableTable({ rows, empty = '暂无记录。' }: { rows: unknown; empty?: string }) {
  return <TableView table={tableModel(rows)} empty={empty} />;
}

function FactList({ facts }: { facts: Fact[] }) {
  const scalars = facts.filter((f): f is Extract<Fact, { kind: 'text' | 'link' }> => f.kind === 'text' || f.kind === 'link');
  const blocks = facts.filter(f => f.kind !== 'text' && f.kind !== 'link');
  return <div className="rd-facts">
    {scalars.length > 0 && <dl className="rd-grid">{scalars.map(fact => <div key={fact.key} className={'rd-cell' + (fact.kind === 'text' && fact.long ? ' wide' : '')}>
      <dt>{fact.label}</dt>
      <dd>{fact.kind === 'link' ? <a className="button mini" href={fact.href} target="_blank" rel="noopener noreferrer">{fact.text}</a> : fact.text}</dd>
    </div>)}</dl>}
    {blocks.map(fact => {
      if (fact.kind === 'chips') return <section key={fact.key} className="rd-block">
        <h4>{fact.label}</h4>
        <div className="rd-chips">{fact.chips.map((chip, index) => chip.href
          ? <a key={index} className="rd-chip link" href={chip.href} target="_blank" rel="noopener noreferrer">{chip.file && <FileTypeIcon inline name={chip.file} />}{chip.text}</a>
          : <span key={index} className="rd-chip">{chip.file && <FileTypeIcon inline name={chip.file} />}{chip.text}</span>)}</div>
      </section>;
      if (fact.kind === 'table') return <section key={fact.key} className="rd-block">
        <h4>{fact.label}</h4>
        <TableView table={fact.table} />
      </section>;
      if (fact.kind === 'group') return <section key={fact.key} className="rd-block">
        <h4>{fact.label}</h4>
        <FactList facts={fact.facts} />
      </section>;
      return null;
    })}
  </div>;
}

export function ReadableDetail({ value, empty = '暂无可显示的详细信息。' }: { value: unknown; empty?: string }) {
  if (value === null || value === undefined || value === '') return <p className="empty">{empty}</p>;
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return <p className="rd-text">{String(value)}</p>;
  if (Array.isArray(value)) {
    if (!value.length) return <p className="empty">{empty}</p>;
    const table = tableModel(value);
    if (table.columns.length) return <TableView table={table} empty={empty} />;
    const names = value.map(itemName).filter(Boolean);
    if (names.length) return <div className="rd-chips">{names.map((text, index) => <span key={index} className="rd-chip">{text}</span>)}</div>;
    return <p className="empty">{empty}</p>;
  }
  const facts = describe(value);
  if (!facts.length) return <p className="empty">{empty}</p>;
  return <FactList facts={facts} />;
}

export function RowSummary({ row, limit = 5 }: { row: unknown; limit?: number }) {
  const items = rowSummary(row, limit);
  if (!items.length) return null;
  return <div className="rd-meta">{items.map(item => <span key={item.label}><small>{item.label}</small><b>{item.text}</b></span>)}</div>;
}
