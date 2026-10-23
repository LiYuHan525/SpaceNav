import { useId } from 'react';
import type { DisplayOptions, DisplayOverrides, DisplayPatch, ListColumns, ListDensity, View } from './data';
import './DisplaySettings.css';

const modeName = (value: View) => value === 'list' ? '列表' : '图标';
const columnsName = (value: ListColumns) => value === 'auto' ? '自动（最多 4 列）' : `${value} 列`;

export function DisplaySettings({ label, overrides, effective, inherited, inheritLabel, onChange }: {
  label: string;
  overrides: DisplayOverrides;
  effective: DisplayOptions;
  inherited?: DisplayOptions;
  inheritLabel?: string;
  onChange: (patch: DisplayPatch) => void;
}) {
  const id = useId();
  const canInherit = !!inherited;
  const value = <T,>(explicit: T | undefined, fallback: T) => explicit === undefined ? canInherit ? 'inherit' : String(fallback) : String(explicit);
  const inheritOption = (text: string) => canInherit && <option value="inherit">继承{inheritLabel}（{text}）</option>;
  const hasOverrides = overrides.view && overrides.view !== 'inherit' || overrides.listColumns !== undefined || overrides.listDensity !== undefined || overrides.showUrl !== undefined;
  return <fieldset className="display-fields" onKeyDown={event => {
    if (event.key !== 'Escape') return;
    const details = event.currentTarget.closest('details');
    if (details) { event.preventDefault(); event.stopPropagation(); details.removeAttribute('open'); details.querySelector<HTMLElement>('summary')?.focus(); }
  }}>
    <legend>{label}</legend>
    <label className="display-field" htmlFor={`${id}-view`}>展示模式
      <select id={`${id}-view`} aria-label={`${label} 展示模式`} value={value(overrides.view === 'inherit' ? undefined : overrides.view, effective.view)} onChange={event => onChange({ view: event.target.value === 'inherit' ? null : event.target.value as View })}>
        {inheritOption(modeName(inherited?.view ?? effective.view))}<option value="grid">图标</option><option value="list">列表</option>
      </select>
    </label>
    <label className="display-field" htmlFor={`${id}-columns`}>列表列数
      <select id={`${id}-columns`} aria-label={`${label} 列表列数`} value={value(overrides.listColumns, effective.listColumns)} onChange={event => onChange({ listColumns: event.target.value === 'inherit' ? null : event.target.value === 'auto' ? 'auto' : Number(event.target.value) as ListColumns })}>
        {inheritOption(columnsName(inherited?.listColumns ?? effective.listColumns))}<option value="auto">自动（最多 4 列）</option>{[1, 2, 3, 4].map(count => <option key={count} value={count}>{count} 列</option>)}
      </select>
    </label>
    <label className="display-field" htmlFor={`${id}-density`}>列表密度
      <select id={`${id}-density`} aria-label={`${label} 列表密度`} value={value(overrides.listDensity, effective.listDensity)} onChange={event => onChange({ listDensity: event.target.value === 'inherit' ? null : event.target.value as ListDensity })}>
        {inheritOption((inherited?.listDensity ?? effective.listDensity) === 'compact' ? '紧凑' : '标准')}<option value="compact">紧凑</option><option value="standard">标准</option>
      </select>
    </label>
    <label className="display-field" htmlFor={`${id}-url`}>URL 展示
      <select id={`${id}-url`} aria-label={`${label} URL 展示`} value={value(overrides.showUrl, effective.showUrl)} onChange={event => onChange({ showUrl: event.target.value === 'inherit' ? null : event.target.value === 'true' })}>
        {inheritOption((inherited?.showUrl ?? effective.showUrl) ? '显示' : '隐藏')}<option value="false">隐藏 URL</option><option value="true">显示 URL</option>
      </select>
    </label>
    <p className="display-effective">当前：{modeName(effective.view)} · {columnsName(effective.listColumns)} · {effective.listDensity === 'compact' ? '紧凑' : '标准'} · {effective.showUrl ? '显示' : '隐藏'} URL</p>
    {canInherit && <button type="button" className="display-reset" disabled={!hasOverrides} onClick={() => onChange({ view: null, listColumns: null, listDensity: null, showUrl: null })}>全部恢复继承</button>}
  </fieldset>;
}
