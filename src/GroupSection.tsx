import type { CSSProperties, DragEvent, KeyboardEvent, MouseEvent, ReactNode } from 'react';
import type { Bookmark, DisplayOptions, Group } from './data';
import { Icon } from './Icon';
import type { SortDrag, SortTarget } from './dragSort';

export interface GroupSectionProps {
  group: Group | null;
  items: Bookmark[];
  collapsed: boolean;
  display: DisplayOptions;
  sortDrag: SortDrag | null;
  sortTarget: SortTarget | null;
  isFirstGroup: boolean;
  isLastGroup: boolean;
  isEditing: boolean;
  onToggleCollapse: () => void;
  onBeginSortDrag: (event: DragEvent, item: SortDrag) => void;
  onEndSortDrag: () => void;
  onSectionDragOver: (event: DragEvent, groupId: string | null) => void;
  onSectionDragLeave: (event: DragEvent) => void;
  onSectionDrop: (event: DragEvent, groupId: string | null) => void;
  onAddBookmark: (groupId: string | null) => void;
  onOpenDisplaySettings: (groupId: string) => void;
  onRenameGroup: (groupId: string) => void;
  onMoveGroup: (group: Group, direction: -1 | 1) => void;
  onDeleteGroup: (groupId: string) => void;
  renderBookmark: (bookmark: Bookmark, mode: DisplayOptions['view']) => ReactNode;
  onCloseMenu: (event: MouseEvent) => void;
  onCloseOnEscape: (event: KeyboardEvent) => void;
}

export function GroupSection({
  group,
  items,
  collapsed,
  display,
  sortDrag,
  sortTarget,
  isFirstGroup,
  isLastGroup,
  isEditing,
  onToggleCollapse,
  onBeginSortDrag,
  onEndSortDrag,
  onSectionDragOver,
  onSectionDragLeave,
  onSectionDrop,
  onAddBookmark,
  onOpenDisplaySettings,
  onRenameGroup,
  onMoveGroup,
  onDeleteGroup,
  renderBookmark,
  onCloseMenu,
  onCloseOnEscape,
}: GroupSectionProps) {
  const id = group?.id ?? 'ungrouped';
  const mode = display.view;

  return (
    <section
      key={id}
      className={`bookmark-group ${sortDrag?.type === 'group' && sortDrag.id === id ? 'is-dragging' : ''}`}
      data-group-id={id}
      data-sort-edge={sortDrag?.type === 'group' && sortTarget?.id === id ? sortTarget.edge : undefined}
      onDragOver={event => onSectionDragOver(event, group?.id ?? null)}
      onDragLeave={onSectionDragLeave}
      onDrop={event => onSectionDrop(event, group?.id ?? null)}
    >
      <div className="group-heading">
        <button
          type="button"
          className="group-toggle"
          aria-expanded={!collapsed}
          aria-label={`${collapsed ? '展开' : '折叠'} ${group?.name ?? '未分组'}`}
          onClick={onToggleCollapse}
        >
          <span className={`group-chevron ${collapsed ? 'collapsed' : ''}`} aria-hidden="true">▾</span>
          <span className="group-name">{group?.name ?? '未分组'}</span>
          <span className="group-count">{items.length}</span>
        </button>
        {isEditing && (
          <div className="group-actions">
            {group && (
              <button
                type="button"
                className="group-drag"
                draggable
                title="拖动分组排序"
                aria-label={`拖动分组 ${group.name}`}
                onDragStart={event => onBeginSortDrag(event, { type: 'group', id: group.id })}
                onDragEnd={onEndSortDrag}
              >
                ⠿
              </button>
            )}
            {group && (
              <button
                type="button"
                className="icon-button"
                aria-label={`在 ${group.name} 添加书签`}
                title="添加书签"
                onClick={() => onAddBookmark(group.id)}
              >
                <Icon name="plus" size={14} />
              </button>
            )}
            {group && (
              <details onKeyDown={onCloseOnEscape}>
                <summary className="group-menu-trigger" title="分组操作" aria-label={`${group.name} 分组操作`}>⋯</summary>
                <div className="action-menu group-action-menu">
                  <button type="button" onClick={event => { onCloseMenu(event); onOpenDisplaySettings(group.id); }}>展示设置…</button>
                  <button type="button" onClick={event => { onCloseMenu(event); onRenameGroup(group.id); }}>重命名</button>
                  <button type="button" disabled={isFirstGroup} onClick={event => { onCloseMenu(event); onMoveGroup(group, -1); }}>上移</button>
                  <button type="button" disabled={isLastGroup} onClick={event => { onCloseMenu(event); onMoveGroup(group, 1); }}>下移</button>
                  <button type="button" className="danger-text" onClick={event => { onCloseMenu(event); onDeleteGroup(group.id); }}>删除分组</button>
                </div>
              </details>
            )}
          </div>
        )}
      </div>
      {!collapsed && (
        items.length ? (
          <div
            className={`bookmarks ${mode}`}
            style={{ '--list-column-limit': display.listColumns === 'auto' ? 4 : display.listColumns } as CSSProperties}
            data-density={display.listDensity}
            data-show-url={display.showUrl}
            aria-label={`${group?.name ?? '未分组'} 的书签`}
          >
            {items.map(item => renderBookmark(item, mode))}
          </div>
        ) : (
          <div className="group-empty">
            暂无书签 <button type="button" onClick={() => onAddBookmark(group?.id ?? null)}>添加书签</button>
          </div>
        )
      )}
    </section>
  );
}
