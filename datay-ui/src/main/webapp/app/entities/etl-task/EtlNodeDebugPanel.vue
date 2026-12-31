<script setup>
import { computed, ref, watch } from 'vue';

/**
 * 画布底部调试面板（dock）：展示当前选中节点及其上游的调试输出。
 * 页签（数据 / 属性）、节点切换、运行调试按钮都收在标题栏里以节省竖向空间，
 * 默认折叠为标题栏，仅当用户点击「运行调试」或手动展开时才展开；支持拖拽调整高度。
 */
const props = defineProps({
  // [{ key, title, result }]，result 为节点调试输出快照
  blocks: { type: Array, default: () => [] },
  running: { type: Boolean, default: false },
  error: { type: String, default: '' },
  elapsed: { type: Number, default: 0 },
  hasResults: { type: Boolean, default: false },
  nodeLabel: { type: String, default: '' },
  hasNode: { type: Boolean, default: false },
});

const emits = defineEmits(['run', 'clear']);

const HEIGHT_STORAGE_KEY = 'etl-design-debug-dock-height';
const DOCK_MIN_HEIGHT = 160;
const DOCK_MAX_HEIGHT = 640;
const DOCK_DEFAULT_HEIGHT = 300;
const DEBUG_HINT = '运行调试将使用当前配置（无需先保存）；默认调试行数为 100 行（不可设置），调试运行时不写入目标库';

const expanded = ref(false);
const height = ref(readHeight());
const activeTab = ref('data');
const activeBlockKey = ref('');

function readHeight() {
  try {
    const saved = Number(window.localStorage.getItem(HEIGHT_STORAGE_KEY));
    if (Number.isFinite(saved) && saved >= DOCK_MIN_HEIGHT && saved <= DOCK_MAX_HEIGHT) {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }
  return DOCK_DEFAULT_HEIGHT;
}

const visibleBlocks = computed(() => (props.hasResults ? props.blocks : []));

// 默认看当前节点自己的输出（blocks 最后一个），切换节点后保持选择
const activeBlock = computed(() => {
  const list = visibleBlocks.value;
  if (!list.length) {
    return null;
  }
  return list.find(block => block.key === activeBlockKey.value) || list[list.length - 1];
});

watch(
  visibleBlocks,
  list => {
    if (!list.length) {
      activeBlockKey.value = '';
      return;
    }
    if (!list.some(block => block.key === activeBlockKey.value)) {
      activeBlockKey.value = list[list.length - 1].key;
    }
  },
  { immediate: true },
);

// 统一把 tables / columns 两种返回结构归一成待展示的表
const activeTables = computed(() => {
  const result = activeBlock.value?.result;
  if (!result) {
    return [];
  }
  if (Array.isArray(result.tables) && result.tables.length) {
    return result.tables.map(table => ({
      name: table.tableName || '',
      columns: table.columns || [],
      columnTypes: table.columnTypes || [],
      rows: table.rows || [],
      truncated: !!table.truncated,
    }));
  }
  if (Array.isArray(result.columns) && result.columns.length) {
    return [
      {
        name: '',
        columns: result.columns,
        columnTypes: [],
        rows: result.rows || [],
        truncated: !!result.truncated,
      },
    ];
  }
  return [];
});

const attributes = computed(() => {
  const attrs = activeBlock.value?.result?.attributes;
  return attrs ? Object.entries(attrs) : [];
});

const metaTables = computed(() => {
  const tables = activeBlock.value?.result?.tables;
  return Array.isArray(tables) ? tables : [];
});

const totalRows = computed(() => props.blocks.reduce((sum, block) => sum + ((block?.result?.rows || []).length || 0), 0));

const summary = computed(() => {
  if (props.running) {
    return '运行中...';
  }
  if (props.error) {
    return '调试失败';
  }
  if (props.hasResults) {
    return props.elapsed > 0 ? `${totalRows.value} 行 · 耗时 ${props.elapsed} ms` : `${totalRows.value} 行`;
  }
  return '未运行';
});

const emptyText = computed(() => {
  if (props.running) {
    return '正在运行调试...';
  }
  if (props.error) {
    return '本次调试失败，暂无可展示的数据';
  }
  return '暂无调试数据，点击右上角「运行调试」查看该节点及其上游的输出';
});

const toggleExpanded = () => {
  expanded.value = !expanded.value;
};

// 点「运行调试」就是要看结果，直接展开
const handleRun = () => {
  expanded.value = true;
  emits('run');
};

const startResize = event => {
  if (!expanded.value) {
    return;
  }
  event.preventDefault();
  const startY = event.clientY;
  const startHeight = height.value;
  const onMove = moveEvent => {
    const next = startHeight + (startY - moveEvent.clientY);
    height.value = Math.min(DOCK_MAX_HEIGHT, Math.max(DOCK_MIN_HEIGHT, Math.round(next)));
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    try {
      window.localStorage.setItem(HEIGHT_STORAGE_KEY, String(height.value));
    } catch {
      // 忽略本地存储不可用的情况
    }
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
};

const formatPreviewCell = value => {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
};

// 供外部（如画布右键菜单「运行调试」）主动展开
const expand = () => {
  expanded.value = true;
};

defineExpose({ expand });
</script>

<template>
  <div class="debug-dock" :class="{ 'is-expanded': expanded }" :style="expanded ? { height: `${height}px` } : null">
    <div v-if="expanded" class="debug-dock-resizer" title="拖拽调整高度" @mousedown="startResize"></div>
    <div class="debug-dock-header">
      <div class="debug-dock-title" @click="toggleExpanded">
        <font-awesome-icon icon="chevron-right" class="debug-dock-arrow" :class="{ rotated: expanded }" />
        <span class="debug-dock-title-label">调试</span>
        <el-tooltip :content="DEBUG_HINT" placement="top" :show-after="150">
          <font-awesome-icon icon="circle-question" class="debug-dock-hint-icon" @click.stop />
        </el-tooltip>
      </div>

      <template v-if="expanded && visibleBlocks.length">
        <div class="debug-dock-tabs">
          <div class="debug-tab-item" :class="{ active: activeTab === 'data' }" @click="activeTab = 'data'">数据</div>
          <div class="debug-tab-item" :class="{ active: activeTab === 'props' }" @click="activeTab = 'props'">属性</div>
        </div>
        <el-select
          v-if="visibleBlocks.length > 1"
          v-model="activeBlockKey"
          size="small"
          class="debug-dock-switcher"
          placeholder="选择输出源"
        >
          <el-option v-for="block in visibleBlocks" :key="block.key" :label="block.title" :value="block.key" />
        </el-select>
        <span v-else class="debug-dock-node" :title="activeBlock?.title">{{ activeBlock?.title }}</span>
      </template>
      <span v-else-if="nodeLabel" class="debug-dock-node" :title="nodeLabel">{{ nodeLabel }}</span>

      <span class="debug-dock-summary" :class="{ 'is-running': running, 'is-error': !!error }">{{ summary }}</span>
      <div class="debug-dock-actions">
        <el-button type="primary" size="small" :loading="running" :disabled="!hasNode" @click="handleRun">运行调试</el-button>
        <el-button v-if="hasResults" size="small" @click="emits('clear')">清空结果</el-button>
        <el-tooltip :content="expanded ? '收起' : '展开'" placement="top" :show-after="150">
          <el-button size="small" text class="debug-dock-toggle" @click="toggleExpanded">
            <font-awesome-icon :icon="expanded ? 'compress' : 'expand'" />
          </el-button>
        </el-tooltip>
      </div>
    </div>

    <div v-if="expanded" class="debug-dock-body">
      <el-alert v-if="!hasNode" title="请先在画布上点击选择一个节点，再运行调试" type="info" :closable="false" show-icon />
      <template v-else>
        <el-alert v-if="error" :title="error" type="error" :closable="false" show-icon class="debug-preview-error" />
        <div v-if="error && hasResults" class="debug-dock-note">以下为上一次成功调试的数据</div>
        <div class="debug-pane">
          <template v-if="!hasResults">
            <div class="debug-empty">{{ emptyText }}</div>
          </template>
          <!-- 数据 -->
          <template v-else-if="activeTab === 'data'">
            <div v-for="(table, index) in activeTables" :key="`${table.name}-${index}`" class="debug-table-block">
              <div v-if="table.name" class="debug-table-title">
                <span class="debug-table-label">表名</span>
                <code class="debug-meta-table">{{ table.name }}</code>
                <span class="debug-count"> {{ table.rows.length }} 行{{ table.truncated ? '（已截断）' : '' }} </span>
              </div>
              <div class="debug-table-wrap">
                <table class="debug-table">
                  <thead>
                    <tr>
                      <th v-for="(col, cidx) in table.columns" :key="col">
                        <span>{{ col }}</span>
                        <small v-if="table.columnTypes[cidx]" class="debug-col-type">{{ table.columnTypes[cidx] }}</small>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    <tr v-for="(row, ridx) in table.rows" :key="ridx">
                      <td v-for="(cell, cidx) in row" :key="cidx" :title="formatPreviewCell(cell)">
                        {{ formatPreviewCell(cell) }}
                      </td>
                    </tr>
                  </tbody>
                </table>
              </div>
            </div>
            <div v-if="!activeTables.length" class="debug-empty">该节点没有可展示的数据</div>
          </template>
          <!-- 属性 -->
          <template v-else>
            <template v-if="attributes.length">
              <div class="debug-section-label">关键属性</div>
              <div class="debug-attr-list">
                <div v-for="[key, value] in attributes" :key="key" class="debug-attr-item">
                  <span class="debug-attr-key" :title="key">{{ key }}</span>
                  <span class="debug-attr-value" :title="formatPreviewCell(value)">{{ formatPreviewCell(value) }}</span>
                </div>
              </div>
            </template>
            <template v-if="metaTables.length">
              <div class="debug-section-label">DuckDB 表元数据</div>
              <div v-for="tbl in metaTables" :key="tbl.tableName" class="debug-meta-block">
                <div class="debug-table-title">
                  <span class="debug-table-label">表名</span>
                  <code class="debug-meta-table">{{ tbl.tableName }}</code>
                  <span class="debug-count"> {{ (tbl.rows || []).length }} 行{{ tbl.truncated ? '（已截断）' : '' }} </span>
                </div>
                <div v-if="tbl.columns && tbl.columns.length" class="debug-meta-columns">
                  <span v-for="(col, cidx) in tbl.columns" :key="col" class="debug-meta-column-chip">
                    <span class="debug-meta-column-name">{{ col }}</span>
                    <small v-if="tbl.columnTypes && tbl.columnTypes[cidx]" class="debug-col-type">
                      {{ tbl.columnTypes[cidx] }}
                    </small>
                  </span>
                </div>
              </div>
            </template>
            <div v-if="!attributes.length && !metaTables.length" class="debug-empty">该节点没有属性信息</div>
          </template>
        </div>
      </template>
    </div>
  </div>
</template>

<style scoped>
.debug-dock {
  position: relative;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--el-bg-color, #fff);
  border-top: 1px solid var(--el-border-color-light);
  box-shadow: 0 -2px 8px rgba(0, 0, 0, 0.04);
}

.debug-dock-resizer {
  position: absolute;
  top: -3px;
  left: 0;
  right: 0;
  height: 6px;
  cursor: row-resize;
  z-index: 2;
}

.debug-dock-resizer:hover {
  background: var(--el-color-primary-light-7);
}

.debug-dock-header {
  display: flex;
  align-items: center;
  gap: 10px;
  height: 36px;
  padding: 0 10px 0 12px;
  flex-shrink: 0;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
}

.debug-dock-title {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
  user-select: none;
  flex-shrink: 0;
}

.debug-dock-arrow {
  font-size: 11px;
  color: var(--el-text-color-regular);
  transition: transform 0.2s;
}

.debug-dock-arrow.rotated {
  transform: rotate(90deg);
}

.debug-dock-title-label {
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.debug-dock-hint-icon {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  cursor: help;
}

.debug-dock-hint-icon:hover {
  color: var(--el-color-primary);
}

.debug-dock-tabs {
  display: flex;
  align-items: center;
  gap: 2px;
  flex-shrink: 0;
}

.debug-tab-item {
  padding: 2px 10px;
  font-size: 12px;
  line-height: 20px;
  color: var(--el-text-color-regular);
  border-radius: 4px;
  cursor: pointer;
  border: 1px solid transparent;
  transition:
    color 0.2s,
    background-color 0.2s;
}

.debug-tab-item:hover {
  color: var(--el-color-primary);
}

.debug-tab-item.active {
  color: var(--el-color-primary);
  background: var(--el-color-primary-light-9);
  border-color: var(--el-color-primary-light-8);
  font-weight: 600;
}

.debug-dock-switcher {
  width: 210px;
  flex-shrink: 1;
  min-width: 120px;
}

.debug-dock-node {
  font-size: 12px;
  color: var(--el-color-primary);
  max-width: 200px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.debug-dock-summary {
  margin-left: auto;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  flex-shrink: 0;
}

.debug-dock-summary.is-running {
  color: var(--el-color-primary);
}

.debug-dock-summary.is-error {
  color: var(--el-color-danger);
}

.debug-dock-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.debug-dock-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.debug-dock-toggle {
  padding: 4px 6px;
}

.debug-dock-body {
  flex: 1;
  min-height: 0;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 10px 12px;
  scrollbar-gutter: stable;
}

.debug-dock-note {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 8px;
  flex-shrink: 0;
}

.debug-preview-error {
  margin-bottom: 8px;
  flex-shrink: 0;
}

.debug-preview-error :deep(.el-alert__title) {
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.5;
}

.debug-pane {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
}

.debug-empty {
  padding: 10px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  background-color: var(--el-fill-color-lighter);
  border-radius: 4px;
}

.debug-section-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  margin: 8px 0 4px;
}

.debug-table-block,
.debug-meta-block {
  margin-bottom: 12px;
}

.debug-table-title {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  line-height: 1.6;
  margin-bottom: 4px;
}

.debug-table-label {
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}

.debug-meta-table {
  color: var(--el-color-primary);
  background-color: var(--el-fill-color-light);
  padding: 1px 6px;
  border-radius: 3px;
  font-family: 'Courier New', monospace;
}

.debug-count {
  font-weight: normal;
  color: var(--el-text-color-secondary);
}

.debug-table-wrap {
  overflow: auto;
  border: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  border-radius: 4px;
}

.debug-table {
  border-collapse: collapse;
  width: 100%;
  font-size: 12px;
  white-space: nowrap;
}

.debug-table th,
.debug-table td {
  border-right: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  border-bottom: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  padding: 4px 8px;
  text-align: left;
  max-width: 320px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.debug-table th {
  position: sticky;
  top: 0;
  background-color: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  z-index: 1;
}

.debug-col-type {
  display: block;
  font-weight: normal;
  color: var(--el-text-color-secondary);
  font-size: 10px;
  margin-top: 1px;
}

.debug-attr-list {
  border: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  border-radius: 4px;
  padding: 4px 8px;
  overflow: auto;
}

.debug-attr-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  line-height: 1.6;
}

.debug-attr-key {
  flex-shrink: 0;
  width: 160px;
  color: var(--el-color-primary);
  word-break: break-all;
}

.debug-attr-value {
  flex: 1;
  color: var(--el-text-color-regular);
  word-break: break-all;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}

.debug-meta-columns {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.debug-meta-column-chip {
  display: inline-flex;
  align-items: baseline;
  gap: 4px;
  padding: 2px 8px;
  font-size: 12px;
  background: var(--el-fill-color-light);
  border: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  border-radius: 4px;
}

.debug-meta-column-name {
  color: var(--el-text-color-primary);
}

.debug-meta-column-chip .debug-col-type {
  display: inline;
  margin-top: 0;
}
</style>
