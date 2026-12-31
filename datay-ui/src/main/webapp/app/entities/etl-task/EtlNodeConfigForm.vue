<script setup>
import { ref } from 'vue';

/**
 * 节点配置表单容器：统一渲染动态表单（字段驱动）或专用配置组件，
 * 供弹窗（双击节点）与右侧属性面板（单击节点）共用，保证两处行为一致。
 */
defineProps({
  node: { type: Object, default: null },
  configComponent: { type: [Object, Function], default: null },
  fields: { type: Array, default: () => [] },
  component: { type: Object, default: null },
});

const emits = defineEmits(['save']);

// 指向内部动态组件实例，用于调用其暴露的 saveConfig()
const innerRef = ref(null);

const saveConfig = async () => {
  const instance = innerRef.value;
  if (instance && typeof instance.saveConfig === 'function') {
    await instance.saveConfig();
    return;
  }
  console.warn('子组件未提供 saveConfig 方法');
};

defineExpose({ saveConfig });
</script>

<template>
  <component
    :is="configComponent"
    v-if="configComponent"
    ref="innerRef"
    :key="node ? node.id : 'empty'"
    :node="node"
    :fields="fields"
    :component="component"
    @save="emits('save', $event)"
  />
  <div v-else class="node-config-form-empty">该组件暂无可配置项</div>
</template>

<style scoped>
.node-config-form-empty {
  padding: 24px 8px;
  font-size: 13px;
  color: var(--el-text-color-secondary);
  text-align: center;
}
</style>
