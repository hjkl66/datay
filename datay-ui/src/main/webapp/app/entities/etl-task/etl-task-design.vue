<script setup>
import { ref, reactive, onMounted, onUnmounted, inject, provide, computed, watch, markRaw, nextTick } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { VueFlow, useVueFlow } from '@vue-flow/core';
import { Background } from '@vue-flow/background';
import { MiniMap } from '@vue-flow/minimap';
import { MarkerType } from '@vue-flow/core';
import ETLComponentService from '../etl-component/etl-component.service';
import ETLTaskService from '../etl-task/etl-task.service';
import ETLTaskNode from './etl-task-node.vue';
import EtlTaskEdge from './EtlTaskEdge.vue';
import SyncProgressPanel from '@/components/SyncProgressPanel.vue';
import { createSyncProgressParser } from '@/shared/job/sync-progress';

import DynamicComponentForm from './dynamic/DynamicComponentForm.vue';
import EtlTaskAiAssistant from './etl-task-ai-assistant.vue';
import EtlNodeConfigForm from './EtlNodeConfigForm.vue';
import EtlNodeDebugPanel from './EtlNodeDebugPanel.vue';
import { buildAiTaskContext, buildFlowNodes, buildFlowEdges } from './etl-task-ai-spec';
import { useAlertService } from '@/shared/alert/alert.service';
import { getEtlConfigComponent } from '@/extension/registry';

import '@vue-flow/core/dist/style.css';
import '@vue-flow/core/dist/theme-default.css';
import '@vue-flow/controls/dist/style.css';
import '@vue-flow/minimap/dist/style.css';
import '@vue-flow/node-resizer/dist/style.css';

const {
  onInit,
  onNodeDragStart,
  onNodeDragStop,
  onNodeClick,
  onNodeDoubleClick,
  onNodeContextMenu,
  onPaneClick,
  onPaneContextMenu,
  onConnect,
  addEdges,
  setViewport,
  toObject,
  addNodes,
  getNodes,
  getEdges,
  setEdges,
  screenToFlowPosition,
  removeNodes,
  removeEdges,
} = useVueFlow();
const etlComponentService = new ETLComponentService();
const eTLTaskService = inject('eTLTaskService', () => new ETLTaskService());
const alertService = inject('alertService', () => useAlertService(), true);

const etlComponents = ref([]);
const eTLTask = ref({});
const configEntity = ref(null);
const vueFlowInstance = ref(null);
const aiPanelVisible = ref(false);

const nodes = ref([]);
const edges = ref([]);

let skipNextCanvasFit = false;

const DEBUG_ROW_LIMIT = 100;
// 连线队列默认容量（批次数），与引擎 DAGParser.DEFAULT_QUEUE_CAPACITY 保持一致
const DEFAULT_QUEUE_CAPACITY = 4;
const debugResults = ref({});
const debugRunning = ref(false);
// 各节点调试获取到的上游表清单缓存，避免每次打开配置界面都自动执行调试
const upstreamTablesCache = new Map();
const debugError = ref('');
const debugElapsed = ref(0);
const activeConfigTab = ref('config');
const nodeParallelism = ref(1);

const route = useRoute();
const router = useRouter();

const isCreateMode = computed(() => !route.params.eTLTaskId);
const taskKind = computed(() => (route.meta.taskKind === 'STREAM' ? 'STREAM' : 'BATCH'));
const isRealtimeTask = computed(() => taskKind.value === 'STREAM');
const listRouteName = computed(() => (isRealtimeTask.value ? 'ETLTaskRealtime' : 'ETLTask'));
const designRouteName = computed(() => (isRealtimeTask.value ? 'ETLTaskRealtimeDesign' : 'ETLTaskDesign'));

const nodeTypes = { etl: markRaw(ETLTaskNode) };
const edgeTypes = { etl: markRaw(EtlTaskEdge) };

const componentGroupMap = computed(() => {
  const map = {};
  for (const comp of etlComponents.value) {
    map[comp.code] = comp.group;
  }
  return map;
});

const aiTaskContext = computed(() => buildAiTaskContext(eTLTask.value, nodes.value, edges.value));

const deleteNode = nodeId => {
  removeNodes([nodeId]);
};

const deleteEdge = edgeId => {
  removeEdges([edgeId]);
};

const normalizeQueueCapacity = value => {
  const capacity = Number(value);
  return Number.isFinite(capacity) && capacity > 0 ? Math.floor(capacity) : DEFAULT_QUEUE_CAPACITY;
};

const edgeSettingsVisible = ref(false);
const edgeSettings = reactive({ id: '', label: '', queueCapacity: DEFAULT_QUEUE_CAPACITY });

// 双击连线：同时设置标签与队列容量
const editEdgeLabel = edgeId => {
  const edge = edges.value.find(item => item.id === edgeId);
  if (!edge) {
    return;
  }
  edgeSettings.id = edgeId;
  edgeSettings.label = edge.label || edge.data?.label || '';
  edgeSettings.queueCapacity = normalizeQueueCapacity(edge.data?.queueCapacity);
  edgeSettingsVisible.value = true;
};

const saveEdgeSettings = () => {
  const label = (edgeSettings.label || '').trim();
  const queueCapacity = normalizeQueueCapacity(edgeSettings.queueCapacity);
  setEdges(
    edges.value.map(item =>
      item.id === edgeSettings.id
        ? { ...item, label, data: { ...(item.data || {}), label, queueCapacity, onEditLabel: editEdgeLabel, onDeleteEdge: deleteEdge } }
        : item,
    ),
  );
  edgeSettingsVisible.value = false;
};

const loadComponents = async () => {
  try {
    etlComponents.value = await etlComponentService.catalog();
  } catch (error) {
    console.error('获取 ETL 组件数据失败', error);
  }
};

const expandedGroups = reactive({
  数据输入: true,
  数据处理: true,
  数据输出: true,
  实时输入: true,
});

const groupOrder = computed(() =>
  isRealtimeTask.value
    ? ['实时输入', '数据输入', '数据输出', '数据处理', '调试组件', 'DuckDB 组件', '其他']
    : ['数据输入', '数据输出', '数据处理', '数据质量', '实时输入', '调试组件', 'DuckDB 组件', '其他'],
);

const componentSearch = ref('');

/** 元数据采集由数据源页面独立创建，不在 ETL 组件面板中展示。 */
const INTERNAL_COMPONENT_CODES = new Set(['MetadataCollect']);

/** 批量任务不展示实时输入组件；实时任务不展示批处理才支持的数据质量组件。 */
const visibleComponents = computed(() => {
  const components = etlComponents.value.filter(comp => !INTERNAL_COMPONENT_CODES.has(comp.code));
  return isRealtimeTask.value ? components.filter(comp => comp.group !== '数据质量') : components.filter(comp => comp.group !== '实时输入');
});

const groupedComponents = computed(() => {
  const keyword = componentSearch.value.trim().toLowerCase();
  const map = {};
  for (const comp of visibleComponents.value) {
    if (
      keyword &&
      !String(comp.name || '')
        .toLowerCase()
        .includes(keyword) &&
      !String(comp.code || '')
        .toLowerCase()
        .includes(keyword)
    ) {
      continue;
    }
    const g = comp.group || '其他';
    if (!map[g]) {
      map[g] = [];
    }
    map[g].push(comp);
  }
  const sortedGroups = Object.keys(map).sort((a, b) => {
    const ia = groupOrder.value.indexOf(a);
    const ib = groupOrder.value.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  return sortedGroups.map(g => ({ group: g, components: map[g] }));
});

const toggleGroup = group => {
  expandedGroups[group] = !expandedGroups[group];
};

const isGroupCollapsed = group => {
  return !expandedGroups[group];
};

const loadTaskData = async () => {
  if (route.params.eTLTaskId) {
    await retrieveETLTask(route.params.eTLTaskId);
  } else {
    eTLTask.value = {
      taskName: '',
      taskDesc: '',
      cron: '',
      type: taskKind.value,
      directoryId: route.query.directoryId ? String(route.query.directoryId) : null,
    };
    nodes.value = [];
    edges.value = [];
  }
};

const configModules = import.meta.glob('./component/*Config.vue', { eager: true });

const componentConfigMap = {};
for (const [path, module] of Object.entries(configModules)) {
  const filename = path
    .split('/')
    .pop()
    .replace(/\.vue$/, '');
  componentConfigMap[filename.replace(/Config$/, '')] = markRaw(module.default);
}

// SqlUnit 组件复用 StreamSqlUnit 的配置界面
componentConfigMap.SqlUnit = componentConfigMap.StreamSqlUnit;

const retrieveETLTask = async eTLTaskId => {
  try {
    const res = await eTLTaskService().find(eTLTaskId);
    res.updateTime = new Date(res.updateTime);
    res.createTime = new Date(res.createTime);
    eTLTask.value = res;

    const convertedNodes = (res.nodes || []).map(node => ({
      id: node.code.toString(),
      type: 'etl',
      data: {
        label: node.label,
        config: node.config ? JSON.parse(node.config) : {},
        type: node.type,
        id: node.id,
        group: componentGroupMap.value[node.type] || '其他',
        onDelete: deleteNode,
      },
      position: { x: parseFloat(node.xAxis), y: parseFloat(node.yAxis) },
    }));

    const convertedEdges = (res.edges || []).map(edge => {
      let edgeConfig = {};
      if (edge.config) {
        try {
          edgeConfig = JSON.parse(edge.config);
        } catch (error) {
          console.warn('解析连线配置失败，使用默认队列容量', edge.config, error);
          edgeConfig = {};
        }
      }
      return {
        id: edge.code.toString(),
        source: edge.source.toString(),
        target: edge.target.toString(),
        type: 'etl',
        label: edge.name || '',
        markerEnd: MarkerType.ArrowClosed,
        data: {
          label: edge.name || '',
          queueCapacity: normalizeQueueCapacity(edgeConfig.queueCapacity),
          onEditLabel: editEdgeLabel,
          onDeleteEdge: deleteEdge,
        },
      };
    });

    nodes.value = convertedNodes;
    edges.value = convertedEdges;
  } catch (error) {
    console.error('获取 ETL 任务数据失败', error);
    alertService.showHttpError(error.response);
  }
};

const dark = ref(false);
const showConfigModal = ref(false);
const selectedNode = ref(null);
const selectedConfigComponent = ref(null);
const selectedComponentMeta = ref(null);
const selectedFields = ref([]);
const editingNodeLabel = ref('');
const currentSavedConfig = ref(null);

onMounted(async () => {
  await loadComponents();
  await loadTaskData();
  fitCanvasView();
});

onMounted(() => {
  window.addEventListener('keydown', onEscapeKeydown);
  window.addEventListener('mousedown', onContextMenuPointerDown, true);
  window.addEventListener('wheel', onContextMenuWheel, { capture: true, passive: true });
});

/** 左键点菜单外直接关闭；右键交给 contextmenu 重新打开，实现菜单切换 */
const onContextMenuPointerDown = event => {
  if (!contextMenuVisible.value) {
    return;
  }
  if (event.target?.closest?.('.context-menu')) {
    return;
  }
  if (event.button === 0) {
    closeContextMenu();
    return;
  }
  // 右键：划布区域内会重新打开对应菜单，区域外直接关掉
  if (!event.target?.closest?.('.canvas-container')) {
    closeContextMenu();
  }
};

const onContextMenuWheel = () => {
  if (contextMenuVisible.value) {
    closeContextMenu();
  }
};

const onEscapeKeydown = event => {
  if (event.key !== 'Escape') {
    return;
  }
  if (contextMenuVisible.value) {
    closeContextMenu();
    return;
  }
  if (drawerVisible.value) {
    closeNodeDrawer();
  }
};

watch(
  () => route.params.eTLTaskId,
  async () => {
    await loadTaskData();
    if (skipNextCanvasFit) {
      skipNextCanvasFit = false;
      return;
    }
    fitCanvasView();
  },
);

onInit(instance => {
  vueFlowInstance.value = instance;
});

const fitCanvasView = () => {
  if (vueFlowInstance.value) {
    setTimeout(() => vueFlowInstance.value.fitView({ padding: 0.2 }), 100);
  }
};

/** 右侧属性面板是否展开（单击节点打开） */
const drawerVisible = ref(false);

// 属性面板宽度可由左侧边缘拖拽调节，并记住上次宽度
const PANEL_WIDTH_STORAGE_KEY = 'etl-design-node-panel-width';
const PANEL_MIN_WIDTH = 300;
const PANEL_DEFAULT_WIDTH = 340;

const readPanelWidth = () => {
  try {
    const saved = Number(window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY));
    if (Number.isFinite(saved) && saved >= PANEL_MIN_WIDTH && saved <= 900) {
      return saved;
    }
  } catch {
    // 忽略本地存储不可用的情况
  }
  return PANEL_DEFAULT_WIDTH;
};

const nodePanelWidth = ref(readPanelWidth());

const startPanelResize = event => {
  if (!drawerVisible.value) {
    return;
  }
  event.preventDefault();
  const area = event.currentTarget.closest('.canvas-area');
  const areaWidth = area ? area.getBoundingClientRect().width : window.innerWidth;
  // 给画布留出至少 320px，避免面板拉满把画布挤没
  const maxWidth = Math.max(PANEL_MIN_WIDTH, Math.min(900, Math.round(areaWidth - 320)));
  const startX = event.clientX;
  const startWidth = nodePanelWidth.value;
  const onMove = moveEvent => {
    const next = startWidth - (moveEvent.clientX - startX);
    nodePanelWidth.value = Math.min(maxWidth, Math.max(PANEL_MIN_WIDTH, Math.round(next)));
  };
  const onUp = () => {
    window.removeEventListener('mousemove', onMove);
    window.removeEventListener('mouseup', onUp);
    try {
      window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(nodePanelWidth.value));
    } catch {
      // 忽略本地存储不可用的情况
    }
  };
  window.addEventListener('mousemove', onMove);
  window.addEventListener('mouseup', onUp);
};

// 双击节点会先触发一次 click，这里用短延时消抖，避免先开属性面板又立刻弹弹窗
const NODE_CLICK_DELAY = 220;
let nodeClickTimer = null;
let nodeDragInProgress = false;

const clearNodeClickTimer = () => {
  if (nodeClickTimer) {
    clearTimeout(nodeClickTimer);
    nodeClickTimer = null;
  }
};

/**
 * 打开节点配置。mode = 'drawer'（单击，右侧属性面板）| 'modal'（双击，弹窗），
 * 两种入口共用同一套表单与保存逻辑，且互斥，保证表单实例唯一。
 */
const openNodeConfig = (node, mode = 'drawer') => {
  if (!node) {
    return;
  }
  selectedNode.value = node;
  editingNodeLabel.value = node.data?.label || '';
  currentSavedConfig.value = null;
  activeConfigTab.value = 'config';
  nodeParallelism.value = Number(node.data?.config?.parallelism) || 1;
  debugError.value = '';
  const componentType = node.data.type;
  const componentMeta = etlComponents.value.find(item => item.code === componentType);
  selectedComponentMeta.value = componentMeta || null;
  if (componentMeta?.fields?.length) {
    selectedFields.value = componentMeta.fields;
    selectedConfigComponent.value = markRaw(DynamicComponentForm);
  } else {
    selectedFields.value = [];
    const resolvedComponent = getEtlConfigComponent(componentType) ?? componentConfigMap[componentType];
    selectedConfigComponent.value = resolvedComponent ? markRaw(resolvedComponent) : null;
  }

  if (!selectedConfigComponent.value) {
    console.warn(`未找到 ${componentType} 对应的配置组件`);
    return;
  }
  if (mode === 'modal') {
    drawerVisible.value = false;
    configEntity.value.show();
    showConfigModal.value = true;
  } else {
    closeConfigModal();
    drawerVisible.value = true;
  }
};

onNodeClick(event => {
  if (nodeDragInProgress) {
    return;
  }
  clearNodeClickTimer();
  const node = event.node;
  nodeClickTimer = setTimeout(() => {
    nodeClickTimer = null;
    openNodeConfig(node, 'drawer');
  }, NODE_CLICK_DELAY);
});

onNodeDoubleClick(event => {
  clearNodeClickTimer();
  openNodeConfig(event.node, 'modal');
});

// ---------------- 右键菜单 ----------------

const CONTEXT_MENU_WIDTH = 168;
const CONTEXT_MENU_HEIGHT = 150;

const contextMenuVisible = ref(false);
const contextMenuX = ref(0);
const contextMenuY = ref(0);
const contextMenuNode = ref(null);
const debugDockRef = ref(null);

const openContextMenu = (event, node) => {
  if (!event) {
    return;
  }
  event.preventDefault?.();
  const height = node ? CONTEXT_MENU_HEIGHT : 96;
  contextMenuX.value = Math.max(8, Math.min(event.clientX, window.innerWidth - CONTEXT_MENU_WIDTH - 8));
  contextMenuY.value = Math.max(8, Math.min(event.clientY, window.innerHeight - height - 8));
  contextMenuNode.value = node || null;
  contextMenuVisible.value = true;
};

const closeContextMenu = () => {
  contextMenuVisible.value = false;
  contextMenuNode.value = null;
};

/** 画布空白处右键：pane 自身会 stopPropagation，只能靠 vue-flow 的钩子接 */
onNodeContextMenu(({ event, node }) => {
  clearNodeClickTimer();
  openContextMenu(event, node);
});

onPaneContextMenu(payload => {
  // 节点右键会开启节点菜单，这里只在确实没有节点时开画布菜单
  const event = payload?.event || payload;
  if (!event) {
    return;
  }
  openContextMenu(event, null);
});

const contextMenuOpenNodeProps = () => {
  const node = contextMenuNode.value;
  closeContextMenu();
  if (node) {
    openNodeConfig(node, 'modal');
  }
};

const contextMenuRunNodeDebug = async () => {
  const node = contextMenuNode.value;
  closeContextMenu();
  if (!node) {
    return;
  }
  selectedNode.value = node;
  debugDockRef.value?.expand();
  await runDebug(node.id);
};

const contextMenuDeleteNode = () => {
  const node = contextMenuNode.value;
  closeContextMenu();
  if (node) {
    deleteNode(node.id);
  }
};

const contextMenuRunTask = () => {
  closeContextMenu();
  runTask();
};

const contextMenuSaveTask = () => {
  closeContextMenu();
  saveTask();
};

onNodeDragStart(() => {
  nodeDragInProgress = true;
});

// 点击画布空白处只收起属性面板，保留调试面板的展示内容
onPaneClick(() => {
  closeNodeDrawer();
});

const isApplyingConfig = ref(false);
let appliedConfigForDebug = false;

// 并发数随节点配置一起保存到 config 中，由后端转换为引擎 unit 的 parallelism 属性
const buildConfigWithParallelism = config => ({
  ...(config || {}),
  parallelism: nodeParallelism.value,
});

const applyConfigToSelectedNode = config => {
  const nodeIndex = nodes.value.findIndex(node => node.id === selectedNode.value.id);
  if (nodeIndex !== -1) {
    nodes.value[nodeIndex].data.config = config;
    if (editingNodeLabel.value && editingNodeLabel.value.trim()) {
      nodes.value[nodeIndex].data.label = editingNodeLabel.value.trim();
    }
  }
};

const handleComponentSave = config => {
  const mergedConfig = buildConfigWithParallelism(config);
  currentSavedConfig.value = mergedConfig;
  applyConfigToSelectedNode(mergedConfig);
  if (isApplyingConfig.value) {
    appliedConfigForDebug = true;
    return;
  }
  // 属性面板：「应用」只回写配置并保持面板打开（关闭由面板右上角完成），弹窗则保存后关闭
  if (drawerVisible.value) {
    alertService.showSuccess('配置已应用');
    return;
  }
  closeNodePanel();
};

/** 属性面板里回车确认节点名称时，仅同步名称，不动配置 */
const applyNodeLabelFromDrawer = () => {
  const node = selectedNode.value;
  const label = (editingNodeLabel.value || '').trim();
  if (!node || !label) {
    return;
  }
  const target = nodes.value.find(item => item.id === node.id);
  if (target) {
    target.data.label = label;
  }
  node.data.label = label;
};

const saveNodeConfig = config => {
  const nodeIndex = nodes.value.findIndex(node => node.id === selectedNode.value.id);
  if (nodeIndex !== -1) {
    nodes.value[nodeIndex].data.config = config;
  }
  configEntity.value.hide();
  showConfigModal.value = false;
};

const saveNodeConfigWithLabel = (config, label) => {
  const nodeIndex = nodes.value.findIndex(node => node.id === selectedNode.value.id);
  if (nodeIndex !== -1) {
    nodes.value[nodeIndex].data.config = config;
    if (label && label.trim()) {
      nodes.value[nodeIndex].data.label = label.trim();
    }
  }
  configEntity.value.hide();
  showConfigModal.value = false;
};

onNodeDragStop(({ event, nodes, node }) => {
  console.log('Node Drag Stop', { event, nodes, node });
  // 拖拽结束后浏览器仍会派发一次 click，短暂屏蔽，避免误开属性面板
  setTimeout(() => {
    nodeDragInProgress = false;
  }, 150);
});

onConnect(connection => {
  addEdges({
    ...connection,
    type: 'etl',
    markerEnd: { type: MarkerType.ArrowClosed },
    data: { label: '', queueCapacity: DEFAULT_QUEUE_CAPACITY, onEditLabel: editEdgeLabel, onDeleteEdge: deleteEdge },
  });
});

function updatePos() {
  nodes.value = nodes.value.map(node => {
    return {
      ...node,
      position: {
        x: Math.random() * 400,
        y: Math.random() * 400,
      },
    };
  });
}

function logToObject() {
  console.log(toObject());
}

function resetTransform() {
  setViewport({ x: 0, y: 0, zoom: 1 });
}

function toggleDarkMode() {
  dark.value = !dark.value;
}

const closeConfigModal = () => {
  configEntity.value.hide();
  showConfigModal.value = false;
};

const closeNodeDrawer = () => {
  drawerVisible.value = false;
};

/** 弹窗受控回调：关闭（含右上角 X）时同步状态，避免表单实例残留 */
const onConfigModalVisible = value => {
  showConfigModal.value = value;
  if (value) {
    drawerVisible.value = false;
  }
};

/** 弹窗与属性面板互斥，保存/取消时一起收起 */
const closeNodePanel = () => {
  closeConfigModal();
  closeNodeDrawer();
};

const onDragStart = (event, component) => {
  event.dataTransfer.setData('text/plain', JSON.stringify(component));
};

const onDrop = event => {
  event.preventDefault();
  const componentJson = event.dataTransfer.getData('text/plain');
  const component = JSON.parse(componentJson);

  let position = { x: 0, y: 0 };
  if (vueFlowInstance.value && typeof vueFlowInstance.value.screenToFlowCoordinate === 'function') {
    position = vueFlowInstance.value.screenToFlowCoordinate({ x: event.clientX, y: event.clientY });
  } else {
    const canvasContainer = event.currentTarget;
    const rect = canvasContainer.getBoundingClientRect();
    position = {
      x: event.clientX - rect.left,
      y: event.clientY - rect.top,
    };
  }

  addNodes({
    id: `${Date.now()}`,
    type: 'etl',
    data: {
      label: `${component.name}`,
      type: component.code,
      config: {},
      group: component.group || '其他',
      onDelete: deleteNode,
    },
    position,
  });
};

const onDragOver = event => {
  event.preventDefault();
};

const modalConfigRef = ref(null);
const drawerConfigRef = ref(null);

// 弹窗与属性面板互斥，取当前展开的那一个表单实例
const activeConfigRef = computed(() => {
  const target = showConfigModal.value ? modalConfigRef.value : drawerVisible.value ? drawerConfigRef.value : null;
  return Array.isArray(target) ? target[0] : target;
});

const handleConfigSave = async () => {
  const componentInstance = activeConfigRef.value;
  if (componentInstance && typeof componentInstance.saveConfig === 'function') {
    await componentInstance.saveConfig();
  } else {
    console.warn('子组件未提供 saveConfig 方法');
  }
};
const flow = ref(null);

const buildTaskPayload = () => {
  const updatedNodes = nodes.value.map(node => ({
    id: node.data.id ? node.data.id : '',
    label: node.data.label,
    code: node.id,
    type: node.data.type,
    xAxis: node.position.x,
    yAxis: node.position.y,
    config: node.data.config ? JSON.stringify(node.data.config) : '',
  }));

  const updatedEdges = edges.value.map(edge => ({
    code: edge.id,
    source: edge.source,
    target: edge.target,
    name: (edge.label || edge.data?.label || '').trim(),
    config: JSON.stringify({ queueCapacity: normalizeQueueCapacity(edge.data?.queueCapacity) }),
  }));

  return { ...eTLTask.value, nodes: updatedNodes, edges: updatedEdges };
};

const runDebug = async targetNodeId => {
  if (debugRunning.value) {
    return;
  }
  debugRunning.value = true;
  debugError.value = '';
  try {
    const payload = buildTaskPayload();
    const res = await eTLTaskService().debug(payload, DEBUG_ROW_LIMIT, targetNodeId || null);
    if (res.error) {
      // 调试失败时保留上一次成功的结果，仅展示错误信息
      debugError.value = res.error;
      return;
    }
    debugElapsed.value = res.elapsedMs || 0;
    debugResults.value = res.nodes || {};
    debugError.value = '';
  } catch (error) {
    console.error('调试运行失败', error);
    debugError.value = error?.response?.data?.message || error?.message || '调试运行失败';
  } finally {
    debugRunning.value = false;
  }
};

/**
 * 从调试结果中收集上游组件输出的表清单（含字段）。
 * 物化到 DuckDB 的组件从 tables 中取表名与字段，流式组件从 _table / _tableMetadata 属性与采样列中解析。
 */
const parseMetadataTableName = meta => {
  const text = String(meta).trim();
  const bracketIndex = text.indexOf(' [');
  let head = bracketIndex >= 0 ? text.substring(0, bracketIndex) : text;
  const parenIndex = head.indexOf(' (');
  if (parenIndex >= 0) {
    head = head.substring(0, parenIndex);
  }
  return head.includes('.') ? head.substring(head.lastIndexOf('.') + 1) : head;
};

/**
 * 从 _tableMetadata 属性字符串中解析字段名与类型。格式：schema.table [dbType] (col:type, col:type, ...)
 * 类型可能含括号与逗号（如 DECIMAL(10,2)），按括号嵌套层级切分。
 */
const parseMetadataColumns = meta => {
  const text = String(meta);
  const open = text.indexOf('(');
  const close = text.lastIndexOf(')');
  if (open < 0 || close <= open) {
    return [];
  }
  const inner = text.substring(open + 1, close);
  const parts = [];
  let depth = 0;
  let current = '';
  for (const char of inner) {
    if (char === '(') {
      depth++;
    } else if (char === ')') {
      depth--;
    }
    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  parts.push(current);
  return parts
    .map(part => {
      const trimmed = part.trim();
      const colon = trimmed.indexOf(':');
      if (colon < 0) {
        return { name: trimmed, type: '' };
      }
      return { name: trimmed.substring(0, colon).trim(), type: trimmed.substring(colon + 1).trim() };
    })
    .filter(item => item.name);
};

const DEBUG_TABLE_NAMES_ATTR = '_debug_table_names';

/**
 * 解析多表源组件写入的调试表名清单，兼容 JSON 数组字符串和逗号分隔格式。
 */
const parseDebugTableNames = raw => {
  if (raw === null || raw === undefined) {
    return [];
  }
  if (Array.isArray(raw)) {
    return raw.map(item => String(item).trim()).filter(Boolean);
  }
  const text = String(raw).trim();
  if (!text) {
    return [];
  }
  try {
    const parsed = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed.map(item => String(item).trim()).filter(Boolean);
    }
  } catch {
    // 兼容逗号分隔的旧格式
  }
  return text
    .split(',')
    .map(item => item.trim())
    .filter(Boolean);
};

const collectUpstreamTables = debugMap => {
  // name -> Map<字段名, 字段类型>
  const tableMap = new Map();
  const ensureTable = name => {
    const key = (name || '').toString().trim();
    if (!key) {
      return null;
    }
    if (!tableMap.has(key)) {
      tableMap.set(key, new Map());
    }
    return tableMap.get(key);
  };
  const putColumn = (columns, name, type) => {
    if (!columns || !name) {
      return;
    }
    if (!columns.has(name) || (!columns.get(name) && type)) {
      columns.set(name, type || '');
    }
  };

  Object.values(debugMap || {}).forEach(result => {
    if (!result) {
      return;
    }
    // 多表源组件优先声明完整表名，避免调试仅采样第一张表时表名缺失
    parseDebugTableNames(result.attributes?.[DEBUG_TABLE_NAMES_ATTR]).forEach(name => ensureTable(name));
    const tables = result.tables || [];
    if (tables.length > 0) {
      tables.forEach(table => {
        if (!table || !table.tableName) {
          return;
        }
        const columns = ensureTable(table.tableName);
        if (!columns) {
          return;
        }
        const names = table.columns || [];
        const types = table.columnTypes || [];
        names.forEach((column, index) => putColumn(columns, column, types[index]));
      });
      return;
    }
    const attributes = result.attributes || {};
    let tableName = attributes['_table'] ? String(attributes['_table']).trim() : '';
    if (!tableName && attributes['_tableMetadata']) {
      tableName = parseMetadataTableName(attributes['_tableMetadata']);
    }
    const columns = ensureTable(tableName);
    if (!columns) {
      return;
    }
    let fields = attributes['_tableMetadata'] ? parseMetadataColumns(attributes['_tableMetadata']) : [];
    if (fields.length === 0) {
      fields = (result.columns || []).map(column => ({ name: column, type: '' }));
    }
    fields.forEach(field => putColumn(columns, field.name, field.type));
  });

  return Array.from(tableMap.entries())
    .map(([name, columnMap]) => {
      const columns = Array.from(columnMap.keys()).sort();
      const columnTypes = {};
      columns.forEach(column => {
        columnTypes[column] = columnMap.get(column) || '';
      });
      return { name, columns, columnTypes };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
};

/**
 * 调试当前节点的直接上游组件，返回上游输出的表清单。
 * 供下游组件（如 Join）配置时以下拉方式选择表名。
 */
const debugUpstreamTables = async (nodeId, force = false) => {
  if (!nodeId) {
    return { tables: [], error: '节点信息为空' };
  }
  // 已有字段信息时直接返回缓存，不再自动执行调试；force=true 时忽略缓存重新获取
  if (!force && upstreamTablesCache.has(nodeId)) {
    return { tables: upstreamTablesCache.get(nodeId), error: '' };
  }
  if (debugRunning.value) {
    return { tables: [], error: '正在调试中，请稍候再试' };
  }
  const upstreamIds = edges.value.filter(edge => edge.target === nodeId).map(edge => edge.source);
  if (upstreamIds.length === 0) {
    return { tables: [], error: '当前节点没有上游组件，无法获取表清单' };
  }
  debugRunning.value = true;
  const merged = {};
  const errors = [];
  try {
    for (const upstreamId of upstreamIds) {
      try {
        const payload = buildTaskPayload();
        const res = await eTLTaskService().debug(payload, DEBUG_ROW_LIMIT, upstreamId);
        if (res && res.error) {
          errors.push(res.error);
        }
        if (res && res.nodes) {
          Object.assign(merged, res.nodes);
        }
      } catch (error) {
        errors.push(error?.response?.data?.message || error?.message || '调试失败');
      }
    }
    debugResults.value = { ...debugResults.value, ...merged };
    const tables = collectUpstreamTables(merged);
    if (tables.length) {
      upstreamTablesCache.set(nodeId, tables);
    }
    return { tables, error: tables.length === 0 && errors.length > 0 ? errors.join('; ') : '' };
  } finally {
    debugRunning.value = false;
  }
};

/** 传递给大模型的调试采样上限，避免提示词过长。 */
const UPSTREAM_SAMPLE_ROW_LIMIT = 10;
const UPSTREAM_SAMPLE_CELL_LIMIT = 200;
const UPSTREAM_SAMPLE_TABLE_LIMIT = 3;
const UPSTREAM_CONTEXT_CHAR_LIMIT = 20000;

const normalizeSampleCell = value => {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'object') {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  const text = String(value);
  return text.length > UPSTREAM_SAMPLE_CELL_LIMIT ? `${text.slice(0, UPSTREAM_SAMPLE_CELL_LIMIT)}…` : text;
};

const buildUpstreamSample = (upstreamId, node, result) => {
  const sample = { node: node?.data?.label || upstreamId };
  const attributes = result.attributes || {};
  const attrKeys = Object.keys(attributes);
  if (attrKeys.length) {
    sample.attributes = {};
    attrKeys.slice(0, UPSTREAM_SAMPLE_ROW_LIMIT).forEach(key => {
      sample.attributes[key] = normalizeSampleCell(attributes[key]);
    });
  }
  if (Array.isArray(result.tables) && result.tables.length) {
    sample.tables = result.tables.slice(0, UPSTREAM_SAMPLE_TABLE_LIMIT).map(table => ({
      tableName: table.tableName,
      columns: (table.columns || []).map((name, index) => ({ name, type: (table.columnTypes || [])[index] || '' })),
      rows: (table.rows || []).slice(0, UPSTREAM_SAMPLE_ROW_LIMIT).map(row => (row || []).map(normalizeSampleCell)),
      truncated: !!table.truncated,
    }));
  } else if (Array.isArray(result.columns) && result.columns.length) {
    sample.columns = result.columns.map(name => ({ name, type: '' }));
    sample.rows = (result.rows || []).slice(0, UPSTREAM_SAMPLE_ROW_LIMIT).map(row => (row || []).map(normalizeSampleCell));
    sample.truncated = !!result.truncated;
  }
  return sample;
};

/**
 * 整体超出长度上限时，退化为只保留字段名与类型，去掉样例行，避免提示词过大。
 */
const trimUpstreamContext = upstream => {
  if (JSON.stringify(upstream).length <= UPSTREAM_CONTEXT_CHAR_LIMIT) {
    return upstream;
  }
  return upstream.map(entry => {
    const trimmed = { ...entry };
    if (Array.isArray(trimmed.tables)) {
      trimmed.tables = trimmed.tables.map(table => {
        const schemaOnly = { ...table };
        delete schemaOnly.rows;
        return schemaOnly;
      });
    }
    delete trimmed.rows;
    return trimmed;
  });
};

/**
 * 获取当前节点直接上游组件的调试采样数据，供下游组件（如 Java 脚本）交给大模型参考。
 * 无有效采样时返回空数组；force=true 时忽略缓存重新调试。
 */
const debugUpstreamData = async (nodeId, force = false) => {
  if (!nodeId) {
    return { upstream: [], error: '节点信息为空' };
  }
  const res = await debugUpstreamTables(nodeId, force);
  const upstreamIds = edges.value.filter(edge => edge.target === nodeId).map(edge => edge.source);
  const upstream = [];
  upstreamIds.forEach(upstreamId => {
    const snapshot = debugResults.value[upstreamId];
    if (!snapshot) {
      return;
    }
    const node = nodes.value.find(n => n.id === upstreamId);
    upstream.push(buildUpstreamSample(upstreamId, node, snapshot));
  });
  return { upstream: trimUpstreamContext(upstream), error: res.error || '' };
};

provide('etlTaskDesignContext', {
  debugUpstreamTables,
  debugUpstreamData,
  debugRunning,
});

const applyConfigAndRunDebug = async () => {
  if (debugRunning.value) {
    return;
  }
  const nodeId = selectedNode.value && selectedNode.value.id;
  const instance = activeConfigRef.value;
  if (instance && typeof instance.saveConfig === 'function') {
    isApplyingConfig.value = true;
    appliedConfigForDebug = false;
    try {
      await instance.saveConfig();
    } catch (error) {
      console.error('应用节点配置失败', error);
      return;
    } finally {
      isApplyingConfig.value = false;
    }
    if (!appliedConfigForDebug) {
      // 配置校验未通过，保留当前调试结果
      return;
    }
  }
  await runDebug(nodeId);
};

/**
 * 调试完成后清空数据
 */
const clearDebugResults = () => {
  debugResults.value = {};
  debugError.value = '';
  debugElapsed.value = 0;
};

const previewBlocks = computed(() => {
  if (!selectedNode.value) {
    return [];
  }
  const nodeId = selectedNode.value.id;
  const blocks = [];
  const upstreamIds = edges.value.filter(edge => edge.target === nodeId).map(edge => edge.source);
  for (const upstreamId of upstreamIds) {
    const node = nodes.value.find(n => n.id === upstreamId);
    blocks.push({
      key: `upstream-${upstreamId}`,
      title: `上游 · ${node?.data?.label || upstreamId}`,
      result: debugResults.value[upstreamId],
    });
  }
  blocks.push({
    key: `self-${nodeId}`,
    title: `本组件输出 · ${selectedNode.value.data?.label || nodeId}`,
    result: debugResults.value[nodeId],
  });
  return blocks;
});

const hasDebugResults = computed(() => Object.keys(debugResults.value || {}).length > 0);

const hasAttributes = result => !!result && result.attributes && Object.keys(result.attributes).length > 0;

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

const saveTask = async () => {
  if (!eTLTask.value.taskName || !eTLTask.value.taskName.trim()) {
    alertService.showError('请输入任务名称');
    return;
  }
  try {
    const payload = buildTaskPayload();
    // 按当前菜单入口归类，保存后任务归属于对应的批量 / 实时列表
    eTLTask.value.type = taskKind.value;
    eTLTask.value.nodes = payload.nodes;
    eTLTask.value.edges = payload.edges;

    if (isCreateMode.value) {
      const res = await eTLTaskService().create(eTLTask.value);
      alertService.showSuccess('任务创建成功');
      skipNextCanvasFit = true;
      router.push({ name: designRouteName.value, params: { eTLTaskId: res.id } });
    } else {
      await eTLTaskService().update(eTLTask.value);
      alertService.showSuccess('任务保存成功');
    }
  } catch (error) {
    console.error('保存任务失败', error);
    alertService.showHttpError(error.response);
  }
};

// ---------------- 批量任务立即执行与本次执行日志 ----------------

const runningTask = ref(false);
const logModal = ref(null);
const currentLogInstance = ref({});
const logContent = ref('');
const isLogLoading = ref(false);
const logPlaceholder = '等待任务输出日志...';
const TERMINAL_STATUSES = ['SUCCESSFUL', 'FAILED', 'TIMEOUT', 'INTERRUPTED'];

const LOG_MAX_LINES = 5000;
const LOG_REFRESH_INTERVAL_MS = 3000;
const logContentRef = ref(null);
const logOffset = ref(0);
const logAutoRefresh = ref(false);
let logAutoRefreshTimer = null;
let logStickToBottom = true;
let logRefreshing = false;

const syncProgress = ref(null);
const syncProgressParser = createSyncProgressParser();

const resetSyncProgress = () => {
  syncProgressParser.reset();
  syncProgress.value = null;
};

const consumeSyncProgress = chunk => {
  if (!chunk || isRealtimeTask.value) {
    return;
  }
  syncProgress.value = syncProgressParser.consume(chunk);
};

const flushSyncProgress = () => {
  if (!syncProgress.value || isRealtimeTask.value) {
    return;
  }
  syncProgress.value = syncProgressParser.consume('\n');
};

const isLogNearBottom = () => {
  const el = logContentRef.value;
  if (!el) {
    return true;
  }
  return el.scrollHeight - el.scrollTop - el.clientHeight < 40;
};

const scrollLogToBottom = async (force = false) => {
  await nextTick();
  const el = logContentRef.value;
  if (el && (force || logStickToBottom)) {
    el.scrollTop = el.scrollHeight;
  }
};

const handleLogScroll = () => {
  logStickToBottom = isLogNearBottom();
};

const limitLogLines = content => {
  if (!content) {
    return '';
  }
  const lines = content.split(/\r?\n/);
  if (lines.length <= LOG_MAX_LINES) {
    return content;
  }
  return lines.slice(lines.length - LOG_MAX_LINES).join('\n');
};

const appendLogContent = chunk => {
  if (!chunk) {
    return;
  }
  logContent.value = limitLogLines(`${logContent.value}${chunk}`);
};

const stopLogAutoRefresh = () => {
  if (logAutoRefreshTimer) {
    clearInterval(logAutoRefreshTimer);
    logAutoRefreshTimer = null;
  }
  logAutoRefresh.value = false;
};

const refreshRunLog = async (silent = false) => {
  const instance = currentLogInstance.value;
  if (!instance?.instanceCode || !instance?.jobCode || logRefreshing) {
    return;
  }
  logRefreshing = true;
  if (!silent) {
    isLogLoading.value = true;
  }
  try {
    const stickToBottom = isLogNearBottom();
    const logData = await eTLTaskService().getTaskLog(
      instance.jobCode,
      instance.instanceCode,
      logOffset.value,
      10485760,
      logOffset.value === 0 ? LOG_MAX_LINES : 0,
    );
    if (logData.success) {
      logOffset.value = Number(logData.newOffset ?? logOffset.value);
      if (logData.content) {
        consumeSyncProgress(logData.content);
        appendLogContent(logData.content);
        logStickToBottom = stickToBottom;
        await scrollLogToBottom();
      }
    } else if (!silent) {
      alertService.showError(logData.message || '加载日志失败');
    }
  } catch (err) {
    if (!silent) {
      alertService.showHttpError(err.response);
    }
  } finally {
    logRefreshing = false;
    if (!silent) {
      isLogLoading.value = false;
    }
  }
};

const checkRunLogFinished = async () => {
  const taskId = eTLTask.value?.id;
  const instanceCode = currentLogInstance.value?.instanceCode;
  if (!taskId || !instanceCode) {
    return;
  }
  try {
    const res = await eTLTaskService().getTaskInstances(taskId, {
      page: 0,
      size: 50,
      sort: ['createTime,desc', 'id,desc'],
    });
    const latest = (res.data || []).find(item => item.instanceCode === instanceCode);
    if (!latest || !TERMINAL_STATUSES.includes((latest.status || '').toUpperCase())) {
      return;
    }
    currentLogInstance.value = { ...currentLogInstance.value, ...latest };
    await refreshRunLog(true);
    flushSyncProgress();
    stopLogAutoRefresh();
    await scrollLogToBottom();
  } catch {
    // 状态查询失败不影响日志刷新，下一轮继续检查
  }
};

const refreshLogTick = async () => {
  await refreshRunLog(true);
  await checkRunLogFinished();
};

const startLogAutoRefresh = () => {
  stopLogAutoRefresh();
  logAutoRefresh.value = true;
  logAutoRefreshTimer = setInterval(() => {
    void refreshLogTick();
  }, LOG_REFRESH_INTERVAL_MS);
};

const handleLogAutoRefreshChange = enabled => {
  if (enabled) {
    startLogAutoRefresh();
  } else {
    stopLogAutoRefresh();
  }
};

const openRunLog = async instance => {
  stopLogAutoRefresh();
  currentLogInstance.value = instance;
  resetSyncProgress();
  logContent.value = '';
  logOffset.value = 0;
  logStickToBottom = true;
  isLogLoading.value = true;
  logModal.value.show();
  try {
    const logData = await eTLTaskService().getTaskLog(instance.jobCode, instance.instanceCode, 0, 10485760, LOG_MAX_LINES);
    if (logData.success) {
      consumeSyncProgress(logData.content);
      logContent.value = limitLogLines(logData.content || '');
      logOffset.value = Number(logData.newOffset || 0);
      if (TERMINAL_STATUSES.includes((instance.status || '').toUpperCase())) {
        flushSyncProgress();
      }
    }
  } catch {
    // 日志文件可能尚未生成，交给自动刷新继续尝试
  } finally {
    isLogLoading.value = false;
    await scrollLogToBottom(true);
  }
  if (TERMINAL_STATUSES.includes((instance.status || '').toUpperCase())) {
    return;
  }
  startLogAutoRefresh();
};

const handleLogRefresh = async () => {
  await refreshRunLog(false);
};

const closeLogModal = () => {
  stopLogAutoRefresh();
  logOffset.value = 0;
  logModal.value.hide();
  resetSyncProgress();
  logContent.value = '';
  currentLogInstance.value = {};
};

const runTask = async () => {
  if (isCreateMode.value || !eTLTask.value.id || runningTask.value) {
    return;
  }
  if (!eTLTask.value.taskName || !eTLTask.value.taskName.trim()) {
    alertService.showError('请输入任务名称');
    return;
  }
  runningTask.value = true;
  try {
    // 立即执行前先保存当前设计，确保运行的是编辑器中的最新配置。
    const payload = buildTaskPayload();
    eTLTask.value.type = taskKind.value;
    eTLTask.value.nodes = payload.nodes;
    eTLTask.value.edges = payload.edges;
    await eTLTaskService().update(eTLTask.value);
    const instance = await eTLTaskService().run(eTLTask.value.id);
    alertService.showInfo('ETL Task has been triggered to run once', { variant: 'success' });
    if (instance?.instanceCode) {
      await openRunLog(instance);
    }
  } catch (error) {
    console.error('立即执行任务失败', error);
    alertService.showHttpError(error.response);
  } finally {
    runningTask.value = false;
  }
};

onUnmounted(() => {
  stopLogAutoRefresh();
  window.removeEventListener('keydown', onEscapeKeydown);
  window.removeEventListener('mousedown', onContextMenuPointerDown, true);
  window.removeEventListener('wheel', onContextMenuWheel, true);
  clearNodeClickTimer();
});

const applyAiSpec = async rawSpec => {
  if (!rawSpec || !Array.isArray(rawSpec.nodes) || rawSpec.nodes.length === 0) {
    alertService.showError('AI 返回的任务定义中没有节点');
    return;
  }

  // 批量任务不允许引入实时输入组件，应用 AI 结果时同步过滤
  let spec = rawSpec;
  if (!isRealtimeTask.value) {
    const realtimeCodes = new Set(etlComponents.value.filter(comp => comp.group === '实时输入').map(comp => comp.code));
    const nodeKey = (node, index) => String(node?.key || node?.id || `n${index + 1}`);
    const rejectedKeys = new Set();
    const rejectedLabels = [];
    rawSpec.nodes.forEach((node, index) => {
      if (node && node.type && realtimeCodes.has(node.type)) {
        rejectedKeys.add(nodeKey(node, index));
        rejectedLabels.push(node.label || node.type);
      }
    });
    if (rejectedKeys.size > 0) {
      spec = {
        ...rawSpec,
        nodes: rawSpec.nodes.filter((node, index) => !rejectedKeys.has(nodeKey(node, index))),
        edges: (rawSpec.edges || []).filter(
          edge => edge && !rejectedKeys.has(String(edge.source)) && !rejectedKeys.has(String(edge.target)),
        ),
      };
      alertService.showWarning(`批量任务不支持实时输入组件，已忽略：${rejectedLabels.join('、')}`);
      if (spec.nodes.length === 0) {
        alertService.showError('AI 返回的节点均为实时输入组件，无法应用到批量任务');
        return;
      }
    }
  }

  const { nodes: builtNodes, keyToId } = buildFlowNodes(spec, type => componentGroupMap.value[type] || '其他', deleteNode);
  const builtEdges = buildFlowEdges(spec, keyToId, DEFAULT_QUEUE_CAPACITY, editEdgeLabel, deleteEdge).map(edge => ({
    ...edge,
    markerEnd: { type: MarkerType.ArrowClosed },
  }));

  if (spec.taskName && !String(eTLTask.value.taskName || '').trim()) {
    eTLTask.value.taskName = spec.taskName;
  }
  if (spec.taskDesc && !String(eTLTask.value.taskDesc || '').trim()) {
    eTLTask.value.taskDesc = spec.taskDesc;
  }
  if (spec.cron && !String(eTLTask.value.cron || '').trim()) {
    eTLTask.value.cron = spec.cron;
  }

  nodes.value = builtNodes;
  edges.value = builtEdges;
  await nextTick();
  fitCanvasView();
};

const cancelTask = () => {
  router.push({ name: listRouteName.value });
};
</script>

<template>
  <div class="design-container">
    <div class="header">
      <div class="header-left">
        <router-link :to="{ name: listRouteName }" class="back-link">
          <font-awesome-icon icon="arrow-left" />
          <span>返回</span>
        </router-link>
        <h3 class="header-title">{{ isRealtimeTask ? '实时任务设计' : '批量任务设计' }}</h3>
      </div>
      <div class="header-form">
        <div class="form-item">
          <label class="field-label">任务名称</label>
          <el-input v-model="eTLTask.taskName" size="small" placeholder="请输入任务名称" class="header-input" />
        </div>
        <div class="form-item">
          <label class="field-label">任务描述</label>
          <el-input v-model="eTLTask.taskDesc" size="small" placeholder="请输入任务描述" class="header-input" />
        </div>
      </div>
      <div class="header-actions">
        <el-button @click="aiPanelVisible = true" size="small">
          <span>AI 设计</span>
        </el-button>
        <el-button
          v-if="!isRealtimeTask && !isCreateMode"
          type="success"
          :loading="runningTask"
          data-cy="entityRunButton"
          @click="runTask"
          size="small"
        >
          <span>立即执行</span>
        </el-button>
        <el-button type="primary" @click="saveTask" size="small">
          <span>保存</span>
        </el-button>
      </div>
    </div>
    <div class="main-container">
      <div class="sidebar">
        <div class="sidebar-search">
          <input type="text" class="search-input" v-model="componentSearch" placeholder="搜索组件名称 / code" />
        </div>
        <div v-if="groupedComponents.length === 0 && componentSearch" class="sidebar-empty">无匹配组件</div>
        <div class="sidebar-tree">
          <div v-for="groupData in groupedComponents" :key="groupData.group" class="sidebar-group">
            <div class="sidebar-group-header" @click="toggleGroup(groupData.group)">
              <span class="sidebar-group-arrow" :class="{ collapsed: isGroupCollapsed(groupData.group) }">&#9662;</span>
              <span class="sidebar-group-name">{{ groupData.group }}</span>
            </div>
            <div class="sidebar-group-items" v-show="!isGroupCollapsed(groupData.group)">
              <div
                v-for="component in groupData.components"
                :key="component.code"
                class="draggable-component"
                :draggable="true"
                :title="component.desc"
                @dragstart="onDragStart($event, component)"
              >
                {{ component.name }}
              </div>
            </div>
          </div>
        </div>
      </div>
      <div class="canvas-area">
        <div class="canvas-column">
          <div class="canvas-container" @drop="onDrop" @dragover="onDragOver">
            <VueFlow
              ref="flow"
              v-model:nodes="nodes"
              v-model:edges="edges"
              :node-types="nodeTypes"
              :edge-types="edgeTypes"
              :class="{ dark }"
              class="basic-flow full-height-vueflow"
              :default-viewport="{ zoom: 1.5 }"
              :min-zoom="0.2"
              :max-zoom="1.2"
            >
              <Background pattern-color="#aaa" :gap="16" />
              <MiniMap />
            </VueFlow>
          </div>
          <EtlNodeDebugPanel
            ref="debugDockRef"
            :blocks="previewBlocks"
            :running="debugRunning"
            :error="debugError"
            :elapsed="debugElapsed"
            :has-results="hasDebugResults"
            :node-label="selectedNode?.data?.label || ''"
            :has-node="!!selectedNode"
            @run="applyConfigAndRunDebug"
            @clear="clearDebugResults"
          />
        </div>
        <!-- 单击节点：右侧全高属性面板（双击仍打开弹窗，两者互斥） -->
        <aside v-if="drawerVisible && selectedNode" class="node-panel" :style="{ width: `${nodePanelWidth}px` }">
          <div class="node-panel-resizer" title="拖拽调整宽度" @mousedown="startPanelResize"></div>
          <div class="node-panel-header">
            <div class="node-panel-title">
              <span class="node-panel-component">{{ selectedComponentMeta?.name || selectedNode?.data?.type || '节点' }}</span>
              <span class="node-panel-code">{{ selectedNode?.data?.type }}</span>
            </div>
            <el-tooltip content="收起面板（Esc）" placement="bottom" :show-after="150">
              <el-button text circle size="small" class="node-panel-collapse" aria-label="收起面板" @click="closeNodeDrawer">
                <font-awesome-icon icon="chevron-right" />
              </el-button>
            </el-tooltip>
          </div>
          <div class="node-panel-body">
            <div class="node-panel-field">
              <label class="node-panel-label">节点名称</label>
              <el-input
                v-model="editingNodeLabel"
                placeholder="请输入节点名称"
                clearable
                @keyup.enter="applyNodeLabelFromDrawer"
                @blur="applyNodeLabelFromDrawer"
              />
            </div>
            <div class="node-panel-section-title">配置</div>
            <EtlNodeConfigForm
              ref="drawerConfigRef"
              :node="selectedNode"
              :config-component="selectedConfigComponent"
              :fields="selectedFields"
              :component="selectedComponentMeta"
              @save="handleComponentSave"
            />
            <div class="node-panel-section-title">更多设置</div>
            <el-form label-position="top" class="parallelism-form">
              <el-form-item label="并发数（parallelism）">
                <el-input-number v-model="nodeParallelism" :min="1" :max="1000" :step="1" controls-position="right" />
                <small class="form-text text-muted">
                  组件的并发线程数，默认为 1；数值越大写入/处理吞吐越高，请根据数据源承载能力设置。
                </small>
              </el-form-item>
            </el-form>
          </div>
          <div class="node-panel-footer">
            <el-button type="primary" size="small" @click="handleConfigSave">应用</el-button>
          </div>
        </aside>
      </div>
    </div>
    <EtlTaskAiAssistant
      :visible="aiPanelVisible"
      :current-task="aiTaskContext"
      :has-canvas-content="nodes.length > 0"
      @close="aiPanelVisible = false"
      @apply="applyAiSpec"
    />
    <app-modal
      ref="configEntity"
      id="configEntity"
      class="config-modal"
      size="xl"
      :model-value="showConfigModal"
      @update:model-value="onConfigModalVisible"
    >
      <template #modal-title>
        <div class="config-modal-title">
          <span class="config-modal-title-label">节点名称: </span>
          <input
            type="text"
            class="config-node-name-input"
            v-model="editingNodeLabel"
            placeholder="请输入节点名称"
            @keyup.enter="saveNodeConfigWithLabel(currentSavedConfig, editingNodeLabel)"
          />
        </div>
      </template>
      <div class="config-modal-body">
        <div class="config-tab-header">
          <div class="config-tab-item" :class="{ active: activeConfigTab === 'config' }" @click="activeConfigTab = 'config'">配置</div>
          <div class="config-tab-item" :class="{ active: activeConfigTab === 'parallelism' }" @click="activeConfigTab = 'parallelism'">
            并发设置
          </div>
          <div class="config-tab-item" :class="{ active: activeConfigTab === 'debug' }" @click="activeConfigTab = 'debug'">调试</div>
        </div>
        <div v-show="activeConfigTab === 'config'" class="config-tab-panel">
          <EtlNodeConfigForm
            v-if="showConfigModal"
            ref="modalConfigRef"
            :node="selectedNode"
            :config-component="selectedConfigComponent"
            :fields="selectedFields"
            :component="selectedComponentMeta"
            @save="handleComponentSave"
          />
        </div>
        <div v-show="activeConfigTab === 'parallelism'" class="config-tab-panel">
          <el-form label-position="top" class="parallelism-form">
            <el-form-item label="并发数（parallelism）">
              <el-input-number v-model="nodeParallelism" :min="1" :max="1000" :step="1" controls-position="right" />
              <small class="form-text text-muted">组件的并发线程数，默认为 1；数值越大写入/处理吞吐越高，请根据数据源承载能力设置。</small>
            </el-form-item>
          </el-form>
        </div>
        <div v-show="activeConfigTab === 'debug'" class="config-tab-panel">
          <div class="debug-tab-toolbar">
            <div class="debug-tab-hint">
              运行调试将使用当前配置（无需先保存）；默认调试行数为 100 行（不可设置），调试运行时不写入目标库
            </div>
            <div class="debug-tab-actions">
              <el-button type="primary" size="small" :loading="debugRunning" @click="applyConfigAndRunDebug"> 运行调试 </el-button>
            </div>
          </div>
          <div class="debug-tab-status">
            <span v-if="debugRunning" class="debug-preview-running">运行中...</span>
            <span v-else-if="debugElapsed > 0">上次运行耗时 {{ debugElapsed }} ms</span>
          </div>
          <el-alert v-if="debugError" :title="debugError" type="error" :closable="false" show-icon class="debug-preview-error" />
          <div v-if="debugError && hasDebugResults" class="debug-tab-hint">以下为上一次成功调试的数据</div>
          <div v-for="block in previewBlocks" :key="block.key" class="debug-preview-block">
            <div class="debug-preview-block-title">
              <span>{{ block.title }}</span>
              <span v-if="block.result" class="debug-preview-count">
                {{ (block.result.rows || []).length }} 行{{ block.result.truncated ? '（已截断）' : '' }}
              </span>
            </div>
            <template v-if="block.result">
              <div v-if="hasAttributes(block.result)" class="debug-preview-attrs">
                <div class="debug-preview-section-label">关键属性</div>
                <div class="debug-preview-attr-list">
                  <div v-for="(value, key) in block.result.attributes" :key="key" class="debug-preview-attr-item">
                    <span class="debug-preview-attr-key" :title="key">{{ key }}</span>
                    <span class="debug-preview-attr-value" :title="value">{{ value }}</span>
                  </div>
                </div>
              </div>
              <template v-if="block.result.tables && block.result.tables.length">
                <div class="debug-preview-section-label">DuckDB 表元数据</div>
                <div v-for="tbl in block.result.tables" :key="tbl.tableName" class="debug-preview-table-block">
                  <div class="debug-preview-meta-item">
                    <span class="debug-preview-meta-label">表名</span>
                    <code class="debug-preview-meta-table">{{ tbl.tableName }}</code>
                    <span class="debug-preview-count"> {{ (tbl.rows || []).length }} 行{{ tbl.truncated ? '（已截断）' : '' }} </span>
                  </div>
                  <div v-if="tbl.columns && tbl.columns.length" class="debug-preview-table-wrap">
                    <table class="debug-preview-table">
                      <thead>
                        <tr>
                          <th v-for="(col, cidx) in tbl.columns" :key="col">
                            <span>{{ col }}</span>
                            <small v-if="tbl.columnTypes && tbl.columnTypes[cidx]" class="debug-preview-col-type">
                              {{ tbl.columnTypes[cidx] }}
                            </small>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        <tr v-for="(row, ridx) in tbl.rows" :key="ridx">
                          <td v-for="(cell, cidx) in row" :key="cidx">{{ formatPreviewCell(cell) }}</td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </div>
              </template>
              <template v-else>
                <div class="debug-preview-section-label">数据</div>
                <div v-if="block.result.columns && block.result.columns.length" class="debug-preview-table-wrap">
                  <table class="debug-preview-table">
                    <thead>
                      <tr>
                        <th v-for="col in block.result.columns" :key="col">{{ col }}</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr v-for="(row, ridx) in block.result.rows" :key="ridx">
                        <td v-for="(cell, cidx) in row" :key="cidx">{{ formatPreviewCell(cell) }}</td>
                      </tr>
                    </tbody>
                  </table>
                </div>
                <div v-else class="debug-preview-empty">暂无数据</div>
              </template>
            </template>
            <div v-else class="debug-preview-empty">暂无数据，请点击上方按钮运行调试</div>
          </div>
        </div>
      </div>
      <template #modal-footer>
        <el-button type="primary" @click="handleConfigSave">保存</el-button>
        <el-button @click="closeConfigModal">取消</el-button>
      </template>
    </app-modal>

    <el-dialog v-model="edgeSettingsVisible" title="连线设置" width="420px" append-to-body>
      <el-form label-position="top" class="edge-settings-form">
        <el-form-item label="连线标签">
          <el-input v-model="edgeSettings.label" placeholder="例如：vip / normal / other" clearable />
          <small class="form-text text-muted">供属性路由（RouteOnAttribute）等组件按标签分流。</small>
        </el-form-item>
        <el-form-item label="队列大小（queueCapacity）">
          <el-input-number v-model="edgeSettings.queueCapacity" :min="1" :max="100000" :step="1" controls-position="right" />
          <small class="form-text text-muted">
            该连线最多积压的批次数，默认 {{ DEFAULT_QUEUE_CAPACITY }}。越大吞吐越高，内存占用也越大。
          </small>
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="edgeSettingsVisible = false">取消</el-button>
        <el-button type="primary" @click="saveEdgeSettings">确定</el-button>
      </template>
    </el-dialog>

    <app-modal ref="logModal" id="logModal" size="xl" scrollable>
      <template #modal-title>
        <span>本次执行日志 - {{ currentLogInstance?.instanceCode }}</span>
      </template>
      <div class="modal-body">
        <SyncProgressPanel
          v-if="!isRealtimeTask && syncProgress?.available"
          :progress="syncProgress"
          :status="currentLogInstance?.status"
        />
        <div class="log-hint">正在跟踪本次执行日志，最多显示最近 {{ LOG_MAX_LINES }} 行；自动刷新间隔 3 秒，任务结束后自动停止。</div>
        <div v-if="isLogLoading && !logContent" class="text-center">
          <font-awesome-icon icon="spinner" spin></font-awesome-icon>
          <span>正在加载日志...</span>
        </div>
        <pre
          v-show="!isLogLoading || logContent"
          ref="logContentRef"
          class="log-content"
          style="
            max-height: 400px;
            overflow-y: auto;
            background-color: #f8f9fa;
            padding: 10px;
            border-radius: 4px;
            font-size: 12px;
            white-space: pre-wrap;
            word-break: break-all;
          "
          @scroll="handleLogScroll"
          >{{ logContent || logPlaceholder }}</pre
        >
      </div>
      <template #modal-footer>
        <div class="log-footer">
          <el-switch v-model="logAutoRefresh" active-text="自动刷新" @change="handleLogAutoRefreshChange" />
          <el-button type="primary" @click="handleLogRefresh" :disabled="isLogLoading">刷新</el-button>
          <el-button @click="closeLogModal()">关闭</el-button>
        </div>
      </template>
    </app-modal>

    <!-- 右键菜单：节点 / 空白画布 -->
    <template v-if="contextMenuVisible">
      <div class="context-menu" :style="{ left: `${contextMenuX}px`, top: `${contextMenuY}px` }">
        <template v-if="contextMenuNode">
          <div class="context-menu-title" :title="contextMenuNode.data?.label">
            {{ contextMenuNode.data?.label || '节点' }}
          </div>
          <div class="context-menu-item" @click="contextMenuOpenNodeProps">
            <font-awesome-icon icon="pen" />
            <span>节点属性</span>
          </div>
          <div class="context-menu-item" @click="contextMenuRunNodeDebug">
            <font-awesome-icon icon="play" />
            <span>运行调试</span>
          </div>
          <div class="context-menu-divider"></div>
          <div class="context-menu-item is-danger" @click="contextMenuDeleteNode">
            <font-awesome-icon icon="trash" />
            <span>删除节点</span>
          </div>
        </template>
        <template v-else>
          <div v-if="!isRealtimeTask && !isCreateMode" class="context-menu-item" @click="contextMenuRunTask">
            <font-awesome-icon icon="bolt" />
            <span>立即执行</span>
          </div>
          <div class="context-menu-item" @click="contextMenuSaveTask">
            <font-awesome-icon icon="save" />
            <span>保存</span>
          </div>
        </template>
      </div>
    </template>
  </div>
</template>

<style scoped>
.design-container {
  display: flex;
  flex-direction: column;
  height: calc(100vh - var(--app-topbar-height, 88px));
  background: var(--el-bg-color, #fff);
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 4px 16px;
  border-bottom: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  background: var(--el-bg-color, #fff);
  flex-shrink: 0;
  border-bottom: 1px solid #ddd;
}

.header-left {
  display: flex;
  align-items: center;
  gap: 12px;
}

.back-link {
  display: flex;
  align-items: center;
  gap: 4px;
  color: var(--el-text-color-regular);
  text-decoration: none;
  cursor: pointer;
  font-size: 14px;
}

.back-link:hover {
  color: var(--el-color-primary);
}

.header-title {
  margin: 0;
  font-size: 16px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.task-name {
  font-weight: normal;
  color: var(--el-text-color-regular);
  font-size: 14px;
}

.header-form {
  display: flex;
  gap: 16px;
  flex: 1;
  align-items: center;
  justify-content: center;
  flex-wrap: wrap;
}

.form-item {
  display: flex;
  flex-direction: row;
  align-items: center;
  gap: 6px;
}

.field-label {
  font-size: 13px;
  color: var(--el-text-color-regular);
  white-space: nowrap;
  font-weight: 500;
  height: 28px;
  line-height: 28px;
  margin: 0;
}

.header-input {
  width: 200px;
}

.cron-display {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  color: var(--el-color-primary);
  background-color: var(--el-color-light-9, var(--el-color-primary-light-9));
  border-color: var(--el-color-light-5, var(--el-color-primary-light-8));
  transition:
    background-color 0.2s,
    border-color 0.2s;
}

.cron-display:hover {
  background-color: var(--el-color-light-7, var(--el-color-primary-light-8));
  border-color: var(--el-color-primary);
}

.header-actions {
  display: flex;
  align-items: center;
  gap: 8px;
}

.header-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.mr-1 {
  margin-right: 4px;
}

.log-hint {
  margin-bottom: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.log-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 12px;
}

.main-container {
  display: flex;
  flex-direction: row;
  flex: 1;
  overflow: hidden;
}

.sidebar {
  width: 240px;
  background-color: var(--el-fill-color-light);
  padding: 12px;
  border-right: 1px solid var(--el-border-color-light);
  overflow-y: auto;
}

.sidebar-search {
  margin-bottom: 8px;
}

.sidebar-search .search-input {
  width: 100%;
  height: 30px;
  padding: 0 8px;
  font-size: 13px;
  border: 1px solid var(--el-border-color);
  border-radius: 4px;
  outline: none;
  box-sizing: border-box;
}

.sidebar-search .search-input:focus {
  border-color: var(--el-color-primary);
}

.sidebar-empty {
  padding: 12px 8px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  text-align: center;
}

.sidebar-title {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  margin-bottom: 10px;
  padding-bottom: 6px;
  border-bottom: 1px solid var(--el-border-color-light);
}

.sidebar-tree {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sidebar-group {
  border: 1px solid var(--el-border-color-light);
  border-radius: 4px;
  background-color: #fff;
  overflow: hidden;
}

.sidebar-group-header {
  display: flex;
  align-items: center;
  padding: 6px 10px;
  cursor: pointer;
  background-color: var(--el-fill-color);
  user-select: none;
  transition: background-color 0.2s;
}

.sidebar-group-header:hover {
  background-color: #e6e8eb;
}

.sidebar-group-arrow {
  display: inline-block;
  width: 14px;
  font-size: 10px;
  color: var(--el-text-color-regular);
  transition: transform 0.2s;
}

.sidebar-group-arrow.collapsed {
  transform: rotate(-90deg);
}

.sidebar-group-name {
  flex: 1;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
}

.sidebar-group-count {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  background-color: var(--el-border-color);
  padding: 1px 6px;
  border-radius: 4px;
}

.sidebar-group-items {
  padding: 6px 8px;
  display: flex;
  flex-direction: column;
  gap: 4px;
}

.draggable-component {
  background-color: #fff;
  border: 1px solid var(--el-border-color);
  padding: 5px 8px;
  cursor: grab;
  border-radius: 4px;
  font-size: 13px;
  color: var(--el-text-color-primary);
  transition:
    border-color 0.2s,
    box-shadow 0.2s;
}

.draggable-component:hover {
  border-color: var(--el-color-primary);
  box-shadow: 0 2px 8px rgba(64, 158, 255, 0.15);
}

.canvas-area {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: row;
}

/* 画布 + 底部调试面板 */
.canvas-column {
  flex: 1;
  min-width: 0;
  min-height: 0;
  display: flex;
  flex-direction: column;
}

.canvas-container {
  flex: 1;
  min-width: 0;
  position: relative;
  overflow: hidden;
}

/* 单击节点展开的右侧属性面板（宽度可拖拽调节） */
.node-panel {
  position: relative;
  width: 340px;
  max-width: 70%;
  flex-shrink: 0;
  display: flex;
  flex-direction: column;
  background: var(--el-bg-color, #fff);
  border-left: 1px solid var(--el-border-color-light);
  box-shadow: -2px 0 8px rgba(0, 0, 0, 0.04);
}

.node-panel-resizer {
  position: absolute;
  top: 0;
  bottom: 0;
  left: -3px;
  width: 6px;
  cursor: col-resize;
  z-index: 2;
}

.node-panel-resizer:hover {
  background: var(--el-color-primary-light-7);
}

.node-panel-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  height: 40px;
  padding: 0 8px 0 12px;
  flex-shrink: 0;
  background: var(--el-fill-color-light);
  border-bottom: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
}

.node-panel-collapse {
  padding: 4px 6px;
  color: var(--el-text-color-regular);
}

.node-panel-collapse:hover {
  color: var(--el-color-primary);
}

.node-panel-title {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}

.node-panel-component {
  font-size: 14px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-panel-code {
  font-size: 11px;
  color: var(--el-text-color-secondary);
  font-family: Menlo, Monaco, Consolas, monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.node-panel-body {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding: 12px 14px;
  box-sizing: border-box;
  scrollbar-gutter: stable;
}

/* 属性面板已有自己的保存/取消，隐藏各配置组件自带的表单按钮，避免两套按钮 */
.node-panel-body :deep(.form-actions) {
  display: none;
}

.node-panel-field {
  margin-bottom: 10px;
}

.node-panel-label {
  display: block;
  margin-bottom: 6px;
  font-size: 13px;
  font-weight: 500;
  color: var(--el-text-color-regular);
}

.node-panel-section-title {
  margin: 14px 0 8px;
  padding-bottom: 6px;
  font-size: 13px;
  font-weight: 600;
  color: var(--el-text-color-primary);
  border-bottom: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
}

.node-panel-footer {
  display: flex;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
  flex-shrink: 0;
  padding: 10px 14px;
  background: var(--el-bg-color, #fff);
  border-top: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
}

.node-panel-footer :deep(.el-button + .el-button) {
  margin-left: 0;
}

.full-height-vueflow {
  width: 100%;
  height: 100%;
}

.vue-flow__minimap {
  transform: scale(75%);
  transform-origin: bottom right;
}

.cron-preview {
  margin-top: 12px;
  padding: 8px 12px;
  background-color: var(--el-fill-color-light);
  border-radius: 4px;
  font-size: 13px;
  display: flex;
  align-items: center;
  gap: 8px;
}

.cron-preview-label {
  color: var(--el-text-color-regular);
}

.cron-preview-value {
  color: var(--el-color-primary);
  font-family: Menlo, Monaco, Consolas, monospace;
}

.config-modal-body {
  height: 64vh;
  max-height: 64vh;
  overflow-y: auto;
  overflow-x: hidden;
  /* 左右留出边距，右侧同时预留滚动条空间，避免滚动条遮挡表单内容 */
  padding-left: 18px;
  padding-right: 18px;
  box-sizing: border-box;
  scrollbar-gutter: stable;
}

.config-modal-body :deep(.form-actions) {
  padding-right: 16px;
}

.config-tab-header {
  display: flex;
  align-items: center;
  gap: 4px;
  border-bottom: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  margin-bottom: 12px;
}

.config-tab-item {
  padding: 6px 16px;
  font-size: 14px;
  color: var(--el-text-color-regular);
  cursor: pointer;
  border-bottom: 2px solid transparent;
  transition:
    color 0.2s,
    border-color 0.2s;
}

.config-tab-item:hover {
  color: var(--el-color-primary);
}

.config-tab-item.active {
  color: var(--el-color-primary);
  border-bottom-color: var(--el-color-primary);
  font-weight: 600;
}

.config-tab-panel {
  padding-top: 4px;
}

.parallelism-form .form-text {
  display: block;
  margin-top: 4px;
  color: var(--el-text-color-secondary);
  font-size: 12px;
  line-height: 1.5;
}

.debug-tab-toolbar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  flex-wrap: wrap;
  margin-bottom: 8px;
}

.debug-tab-hint {
  flex: 1;
  min-width: 260px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
}

.debug-tab-actions {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-shrink: 0;
}

.debug-tab-actions :deep(.el-button + .el-button) {
  margin-left: 0;
}

.debug-tab-status {
  font-size: 12px;
  color: var(--el-text-color-secondary);
  margin-bottom: 10px;
}

.debug-preview-running {
  color: var(--el-color-primary);
}

.debug-preview-error {
  margin-bottom: 10px;
}

.debug-preview-error :deep(.el-alert__title) {
  white-space: pre-wrap;
  word-break: break-all;
  line-height: 1.5;
}

.debug-preview-block {
  margin-bottom: 12px;
}

.debug-preview-block-title {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  font-weight: 600;
  color: var(--el-text-color-regular);
  margin-bottom: 4px;
}

.debug-preview-count {
  font-weight: normal;
  color: var(--el-text-color-secondary);
}

.debug-preview-section-label {
  font-size: 11px;
  font-weight: 600;
  color: var(--el-text-color-secondary);
  margin: 6px 0 4px;
}

.debug-preview-attr-list {
  border: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  border-radius: 4px;
  padding: 4px 8px;
  margin-bottom: 6px;
  max-height: 140px;
  overflow: auto;
}

.debug-preview-attr-item {
  display: flex;
  align-items: flex-start;
  gap: 8px;
  font-size: 12px;
  line-height: 1.6;
}

.debug-preview-attr-key {
  flex-shrink: 0;
  width: 140px;
  color: var(--el-color-primary);
  word-break: break-all;
}

.debug-preview-attr-value {
  flex: 1;
  color: var(--el-text-color-regular);
  word-break: break-all;
  overflow: hidden;
  text-overflow: ellipsis;
  display: -webkit-box;
  -webkit-line-clamp: 3;
  -webkit-box-orient: vertical;
}

.debug-preview-table-wrap {
  max-height: 220px;
  overflow: auto;
  border: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  border-radius: 4px;
}

.debug-preview-meta {
  margin-bottom: 6px;
}

.debug-preview-table-block {
  margin-bottom: 10px;
}

.debug-preview-meta-item {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: 12px;
  line-height: 1.6;
}

.debug-preview-meta-label {
  flex-shrink: 0;
  color: var(--el-text-color-secondary);
}

.debug-preview-meta-table {
  color: var(--el-color-primary);
  background-color: var(--el-fill-color-light);
  padding: 1px 6px;
  border-radius: 3px;
  font-family: 'Courier New', monospace;
}

.debug-preview-col-type {
  display: block;
  font-weight: normal;
  color: var(--el-text-color-secondary);
  font-size: 10px;
  margin-top: 1px;
}

.debug-preview-table {
  border-collapse: collapse;
  width: 100%;
  font-size: 12px;
  white-space: nowrap;
}

.debug-preview-table th,
.debug-preview-table td {
  border-right: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  border-bottom: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  padding: 4px 8px;
  text-align: left;
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}

.debug-preview-table th {
  position: sticky;
  top: 0;
  background-color: var(--el-fill-color-light);
  color: var(--el-text-color-primary);
  z-index: 1;
}

.debug-preview-empty {
  padding: 8px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  background-color: var(--el-fill-color-lighter);
  border-radius: 4px;
}

/* 画布右键菜单 */
.context-menu {
  position: fixed;
  z-index: 3001;
  min-width: 168px;
  padding: 4px;
  background: var(--el-bg-color-overlay, #fff);
  border: 1px solid var(--el-border-color-light);
  border-radius: 6px;
  box-shadow: 0 6px 16px rgba(0, 0, 0, 0.12);
}

.context-menu-title {
  padding: 4px 10px 6px;
  margin-bottom: 4px;
  max-width: 220px;
  font-size: 12px;
  color: var(--el-text-color-secondary);
  border-bottom: 1px solid var(--el-border-color-lighter, var(--el-border-color-light));
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.context-menu-item {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 10px;
  font-size: 13px;
  color: var(--el-text-color-regular);
  border-radius: 4px;
  cursor: pointer;
  transition:
    background-color 0.15s,
    color 0.15s;
}

.context-menu-item:hover {
  background-color: var(--el-color-primary-light-9);
  color: var(--el-color-primary);
}

.context-menu-item.is-danger:hover {
  background-color: var(--el-color-danger-light-9);
  color: var(--el-color-danger);
}

.context-menu-item :deep(svg) {
  width: 12px;
  height: 12px;
  flex-shrink: 0;
}

.context-menu-divider {
  height: 1px;
  margin: 4px 0;
  background-color: var(--el-border-color-lighter, var(--el-border-color-light));
}
</style>
