<template>
  <aside
    class="jh-nav-rail"
    :class="{ 'is-expanded': expanded }"
    aria-label="主导航"
    @mouseenter="open"
    @mouseleave="scheduleClose"
    @focusin="open"
    @focusout="scheduleClose"
    @keydown.esc.stop="close"
    @wheel="handleWheel"
  >
    <router-link class="jh-nav-rail__brand" to="/" aria-label="T-GIS ETL 首页">
      <img class="jh-nav-rail__logo" :src="logoUrl" alt="" width="28" height="28" />
      <span class="jh-nav-rail__brand-text">
        <span class="jh-nav-rail__brand-title">T-GIS <span class="jh-nav-rail__logo-y">ETL</span></span>
        <span class="jh-nav-rail__brand-tagline">数据治理平台</span>
      </span>
    </router-link>
    <div class="jh-nav-rail__inner">
      <div class="jh-nav-rail__groups">
        <button
          v-for="entry in entries"
          :key="entry.label"
          type="button"
          class="jh-nav-rail__group"
          :class="{ 'is-active': entry.label === activeGroupLabel }"
          :title="expanded ? undefined : entry.label"
          @click="handleGroupClick(entry)"
        >
          <span class="jh-nav-rail__icon">
            <font-awesome-icon :icon="entry.icon || 'puzzle-piece'" />
          </span>
          <span class="jh-nav-rail__group-label">{{ entry.label }}</span>
          <font-awesome-icon v-if="entry.children && entry.children.length" icon="chevron-right" class="jh-nav-rail__group-arrow" />
        </button>
      </div>
      <div ref="panelRef" class="jh-nav-rail__children">
        <section
          v-for="group in groups"
          :key="group.label"
          class="jh-nav-rail__section"
          :class="{ 'is-active': group.label === activeGroupLabel, 'is-pulsing': group.label === pulseGroup }"
          :data-group="group.label"
        >
          <div class="jh-nav-rail__section-title">{{ group.label }}</div>
          <div class="jh-nav-rail__grid">
            <button
              v-for="child in group.children"
              :key="child.route"
              type="button"
              class="jh-nav-rail__link"
              :class="{ 'is-active': group.label === activeGroupLabel && isChildActive(child.route) }"
              @click="handleChildClick(child.route)"
            >
              <span class="jh-nav-rail__link-text">{{ child.label }}</span>
            </button>
          </div>
        </section>
      </div>
    </div>
  </aside>
</template>

<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue';

import type { NavDrawerEntry } from './nav-drawer.model';

defineOptions({ name: 'JhNavRail' });

const props = defineProps<{
  entries: NavDrawerEntry[];
  activeLabel?: string;
  activeRoute?: string;
}>();

const emit = defineEmits<{
  select: [route: string];
}>();

/** 鼠标移出后延迟收起，避免指针穿过缝隙时反复开合。 */
const CLOSE_DELAY = 160;

const logoUrl = '/content/images/logo.svg';

const expanded = ref(false);
const pulseGroup = ref('');
/** 点击一级菜单后选中的分组：展开期间保持高亮，收起或跳转后交回给路由决定。 */
const selectedLabel = ref('');
const panelRef = ref<HTMLElement | null>(null);
let closeTimer: ReturnType<typeof setTimeout> | null = null;
let pulseTimer: ReturnType<typeof setTimeout> | null = null;

/** 右栏只展示有二级菜单的分组。 */
const groups = computed(() => props.entries.filter(entry => entry.children && entry.children.length > 0));

const activeGroupLabel = computed(() => selectedLabel.value || props.activeLabel || '');

const clearCloseTimer = () => {
  if (closeTimer) {
    clearTimeout(closeTimer);
    closeTimer = null;
  }
};

const clearPulseTimer = () => {
  if (pulseTimer) {
    clearTimeout(pulseTimer);
    pulseTimer = null;
  }
};

const prefersReducedMotion = () =>
  typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const scrollToGroup = (label: string | undefined, fallbackToFirst = false) => {
  const panel = panelRef.value;
  if (!panel) {
    return;
  }
  const groups = Array.from(panel.querySelectorAll<HTMLElement>('[data-group]'));
  const target = groups.find(el => el.dataset.group === label) ?? (fallbackToFirst ? groups[0] : undefined);
  if (!target) {
    return;
  }
  const top = target.getBoundingClientRect().top - panel.getBoundingClientRect().top + panel.scrollTop - 8;
  if (typeof panel.scrollTo === 'function') {
    panel.scrollTo({ top: Math.max(top, 0), behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }
};

const open = () => {
  clearCloseTimer();
  expanded.value = true;
};

const close = () => {
  clearCloseTimer();
  expanded.value = false;
};

const scheduleClose = (event?: MouseEvent | FocusEvent) => {
  // 键盘焦点仍在侧栏内部时保持展开。
  if (event && event.type === 'focusout') {
    const next = (event as FocusEvent).relatedTarget as Node | null;
    const current = event.currentTarget as HTMLElement | null;
    if (next && current && current.contains(next)) {
      return;
    }
  }
  clearCloseTimer();
  closeTimer = setTimeout(() => {
    expanded.value = false;
    closeTimer = null;
  }, CLOSE_DELAY);
};

const handleChildClick = (route: string) => {
  close();
  emit('select', route);
};

const handleGroupClick = (entry: NavDrawerEntry) => {
  if (entry.children && entry.children.length > 0) {
    open();
    // 一级、二级分区同时保持高亮，直到收起或跳转到其他页面。
    selectedLabel.value = entry.label;
    nextTick(() => {
      scrollToGroup(entry.label);
      // 右栏无需滚动时也给到可见反馈。
      clearPulseTimer();
      pulseGroup.value = '';
      nextTick(() => {
        pulseGroup.value = entry.label;
        pulseTimer = setTimeout(() => {
          pulseGroup.value = '';
          pulseTimer = null;
        }, 650);
      });
    });
    return;
  }
  if (entry.route) {
    handleChildClick(entry.route);
  }
};

const isChildActive = (route: string) => {
  const current = props.activeRoute ?? '';
  if (!route || !current) {
    return false;
  }
  return current === route || current.startsWith(`${route}/`);
};

/** 滚轮只用于侧栏自身，不穿透到下面的页面滚动。 */
const handleWheel = (event: WheelEvent) => {
  if (expanded.value) {
    const panel = panelRef.value;
    // 展开时只有二级菜单栏可滚动；在品牌头/一级菜单上滚轮时同样不透传。
    if (panel && event.target instanceof Node && panel.contains(event.target)) {
      return;
    }
  }
  event.preventDefault();
};

watch(expanded, value => {
  if (value) {
    nextTick(() => scrollToGroup(props.activeLabel, true));
  } else {
    // 收起后不再记住手动点击的分组，下次展开回到当前路由所属分组。
    selectedLabel.value = '';
  }
});

watch(
  () => props.activeLabel,
  () => {
    if (expanded.value) {
      nextTick(() => scrollToGroup(props.activeLabel, true));
    }
  },
);

watch(
  () => props.activeRoute,
  () => close(),
);

onBeforeUnmount(() => {
  clearCloseTimer();
  clearPulseTimer();
});
</script>

<style scoped>
/* ==========================================================================
   左侧图标导航栏（与顶部品牌头一体，从屏幕顶端到底部）
   收起态：只显示 logo 与一级菜单图标（56px）
   展开态：左栏一级菜单（图标 + 文字），右栏二级菜单两列平铺（总宽 420px）
   ========================================================================== */
.jh-nav-rail {
  --jh-nav-rail-collapsed-width: 56px;
  --jh-nav-rail-groups-expanded-width: 144px;
  --jh-nav-rail-children-width: 276px;
  position: fixed;
  top: 0;
  bottom: 0;
  left: 0;
  z-index: 2;
  display: flex;
  flex-direction: column;
  width: var(--jh-nav-rail-collapsed-width);
  overflow: hidden;
  background: #fff;
  /*border-right: 1px solid #e6ecf5;*/
  transition:
    width 0.18s ease,
    box-shadow 0.18s ease;
}

.jh-nav-rail.is-expanded {
  width: calc(var(--jh-nav-rail-groups-expanded-width) + var(--jh-nav-rail-children-width));
  box-shadow: 8px 0 24px rgb(16 24 40 / 12%);
}

/* 顶部品牌头：旧深蓝 #182d57，收起态与顶栏拼成一体 */
.jh-nav-rail__brand {
  display: flex;
  flex: none;
  align-items: center;
  gap: 16px;
  width: calc(var(--jh-nav-rail-groups-expanded-width) + var(--jh-nav-rail-children-width));
  height: 48px;
  padding: 0 14px;
  /* 收起态与顶栏拼成一体：底色用顶栏渐变起点 #182d57，并叠加同一道高光，
     避免 56px 宽度内重新铺一遍渐变导致接缝处出现色阶 */
  background: radial-gradient(1100px 130px at 10% -40%, rgba(92, 145, 255, 0.22), transparent 62%), #182d57;
  border-bottom: 1px solid rgba(126, 166, 255, 0.16);
  box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.05);
  text-decoration: none;
}

.jh-nav-rail__logo {
  display: block;
  flex: none;
  width: 28px;
  height: 28px;
  border-radius: 4px;
  filter: drop-shadow(0 4px 10px rgba(47, 125, 246, 0.35));
}

.jh-nav-rail__brand-text {
  display: flex;
  flex-direction: column;
  justify-content: center;
  line-height: 1.15;
}

.jh-nav-rail__brand-title {
  color: #fff;
  font-size: 19px;
  font-weight: 700;
  letter-spacing: 0.4px;
  white-space: nowrap;
}

.jh-nav-rail__logo-y {
  color: #8ec5ff;
}

.jh-nav-rail__brand-tagline {
  margin-top: 2px;
  color: rgba(210, 226, 255, 0.5);
  font-size: 10px;
  font-weight: 400;
  letter-spacing: 0.16em;
  white-space: nowrap;
}

.jh-nav-rail:not(.is-expanded) .jh-nav-rail__brand-text {
  display: none;
}

/* 展开态：只换背景（柔和斜向渐变 + 左上角微光），
   logo 与文字的位置、字号与收起态完全一致，避免展开时视觉跳动 */
.jh-nav-rail.is-expanded .jh-nav-rail__brand {
  background:
    radial-gradient(420px 150px at 0% -20%, rgba(92, 145, 255, 0.3), transparent 68%),
    linear-gradient(115deg, #1c3765 0%, #182d57 42%, #132b59 100%);
}

.jh-nav-rail__inner {
  display: flex;
  flex: 1 1 auto;
  width: calc(var(--jh-nav-rail-groups-expanded-width) + var(--jh-nav-rail-children-width));
  min-height: 0;
}

/* 第一栏：一级菜单 */
.jh-nav-rail__groups {
  display: flex;
  flex: none;
  flex-direction: column;
  gap: 2px;
  width: var(--jh-nav-rail-collapsed-width);
  padding: 8px;
  overflow: hidden;
  background: #f5f8fd;
  border-right: 1px solid #e6ecf5;
  transition: width 0.18s ease;
}

.jh-nav-rail.is-expanded .jh-nav-rail__groups {
  width: var(--jh-nav-rail-groups-expanded-width);
}

.jh-nav-rail__group {
  display: flex;
  flex: none;
  align-items: center;
  gap: 8px;
  width: 100%;
  height: 40px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #5b6b82;
  font-size: 13px;
  font-weight: 500;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.18s ease,
    color 0.18s ease;
}

.jh-nav-rail__group:hover,
.jh-nav-rail__group:focus-visible {
  color: #2563eb;
  background: #eaf2ff;
}

.jh-nav-rail__group.is-active {
  color: #1d4ed8;
  background: #e3edff;
  box-shadow: inset 3px 0 0 #3b82f6;
  font-weight: 600;
}

.jh-nav-rail__icon {
  display: inline-flex;
  flex: none;
  align-items: center;
  justify-content: center;
  width: 20px;
  font-size: 15px;
}

.jh-nav-rail__group-label {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.jh-nav-rail__group-arrow {
  flex: none;
  font-size: 10px;
  opacity: 0.45;
}

/* 收起态只保留图标，文字与二级菜单不占位、不可聚焦 */
.jh-nav-rail:not(.is-expanded) .jh-nav-rail__group-label,
.jh-nav-rail:not(.is-expanded) .jh-nav-rail__group-arrow {
  display: none;
}

.jh-nav-rail:not(.is-expanded) .jh-nav-rail__children {
  display: none;
}

/* 第二栏：二级菜单，一行两个平铺 */
.jh-nav-rail__children {
  flex: 1 1 auto;
  min-width: 0;
  padding: 8px 14px 16px;
  overflow: hidden;
  background: #fff;
}

.jh-nav-rail.is-expanded .jh-nav-rail__children {
  overflow-x: hidden;
  overflow-y: auto;
  overscroll-behavior: contain;
}

.jh-nav-rail__section {
  padding: 4px 6px;
  border-radius: 8px;
  transition: background-color 0.18s ease;
}

.jh-nav-rail__section + .jh-nav-rail__section {
  margin-top: 4px;
  padding-top: 8px;
  border-top: 1px dashed #e8eef7;
}

.jh-nav-rail__section.is-active {
  background: #f0f6ff;
}

.jh-nav-rail__section.is-active .jh-nav-rail__section-title {
  color: #2563eb;
}

/* 右栏内容全部可见、无需滚动时，点击一级菜单仍能获得可见反馈。 */
@keyframes jh-nav-rail-section-pulse {
  0% {
    background: #dbeafe;
  }

  100% {
    background: #f0f6ff;
  }
}

.jh-nav-rail__section.is-pulsing {
  animation: jh-nav-rail-section-pulse 0.65s ease-out;
}

.jh-nav-rail__section-title {
  padding: 4px 4px 7px;
  color: #94a3b8;
  font-size: 11px;
  letter-spacing: 0.08em;
}

.jh-nav-rail__grid {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  gap: 6px;
}

.jh-nav-rail__link {
  display: flex;
  align-items: center;
  justify-content: flex-start;
  width: 100%;
  height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 6px;
  background: transparent;
  color: #334155;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
  transition:
    background-color 0.18s ease,
    color 0.18s ease;
}

.jh-nav-rail__link:hover,
.jh-nav-rail__link:focus-visible {
  color: #2563eb;
  background: #eef4ff;
}

.jh-nav-rail__link.is-active {
  color: #1d4ed8;
  background: #e3edff;
  font-weight: 600;
}

.jh-nav-rail__link-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* 小屏降级：使用导航栏上的抽屉按钮 */
@media screen and (max-width: 800px) {
  .jh-nav-rail {
    display: none;
  }
}

@media (prefers-reduced-motion: reduce) {
  .jh-nav-rail,
  .jh-nav-rail__groups,
  .jh-nav-rail__section {
    transition: none;
  }

  .jh-nav-rail__section.is-pulsing {
    animation: none;
  }
}
</style>
