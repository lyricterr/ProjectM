-- 002：待办手工拖拽排序（v2）
-- sort_order 为 NULL 表示「未手工排序」，列表仍按 02 §3.4 的业务规则排序；
-- 用户拖拽后写入 10/20/30… 递增序号，手工排序的项始终排在未手工排序的项之前。
ALTER TABLE todos ADD COLUMN sort_order INTEGER;

CREATE INDEX IF NOT EXISTS ix_todos_sort ON todos(project_id, sort_order);
