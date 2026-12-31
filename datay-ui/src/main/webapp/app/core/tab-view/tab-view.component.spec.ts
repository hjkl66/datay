import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { createPinia, setActivePinia } from 'pinia';
import { createMemoryHistory, createRouter } from 'vue-router';
import { beforeEach, describe, expect, it } from 'vitest';

import { useAccountStore } from '@/shared/config/store/account-store';
import { useTabStore } from '@/shared/config/store/tab-store';
import TabView from './tab-view.vue';

const createCreatePage = () => {
  const mounts = { value: 0 };
  const component = defineComponent({
    name: 'DataModelUpdate',
    setup() {
      mounts.value++;
      return () => h('div', `create-${mounts.value}`);
    },
  });
  return { mounts, component };
};

const createListPage = (name: string, mounts: { value: number }) =>
  defineComponent({
    name,
    setup() {
      mounts.value++;
      return () => h('div', name);
    },
  });

describe('TabView keep-alive cache lifecycle', () => {
  let pinia: ReturnType<typeof createPinia>;

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    useAccountStore().authenticated = true;
  });

  it('evicts cached create page when returning to the list route', async () => {
    const createPage = createCreatePage();
    const dataModelListMounts = { value: 0 };
    const dataSourceListMounts = { value: 0 };

    const EntitiesHost = defineComponent({
      name: 'Entities',
      components: {},
      setup() {
        const tabStore = useTabStore();
        return {
          cachedViews: () => tabStore.cachedViews,
        };
      },
      template: `
        <router-view v-slot="{ Component }">
          <keep-alive :include="cachedViews()">
            <component v-if="!$route.meta.listPage" :is="Component" :key="$route.fullPath" />
          </keep-alive>
          <component v-if="$route.meta.listPage" :is="Component" :key="$route.fullPath" />
        </router-view>
      `,
    });

    const RootHost = defineComponent({
      name: 'RootHost',
      components: { TabView },
      template: '<div><tab-view /><router-view /></div>',
    });

    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        {
          path: '/',
          name: 'Entities',
          component: EntitiesHost,
          children: [
            {
              path: 'data-model',
              name: 'DataModel',
              component: createListPage('DataModel', dataModelListMounts),
              meta: { listPage: true },
            },
            {
              path: 'data-model/new',
              name: 'DataModelCreate',
              component: createPage.component,
            },
            {
              path: 'data-source',
              name: 'DataSource',
              component: createListPage('DataSource', dataSourceListMounts),
              meta: { listPage: true },
            },
          ],
        },
      ],
    });

    router.push('/data-model');
    await router.isReady();

    const wrapper = mount(RootHost, {
      global: {
        plugins: [pinia, router],
        stubs: {
          'font-awesome-icon': true,
        },
      },
    });
    await flushPromises();
    expect(dataModelListMounts.value).toBe(1);

    await router.push('/data-model/new?directoryId=d1');
    await flushPromises();
    expect(createPage.mounts.value).toBe(1);
    expect(useTabStore().cachedViews).toContain('DataModelUpdate');

    // 切换到其他菜单页签再回来时保留新建页状态。
    await router.push('/data-source');
    await flushPromises();
    await router.push('/data-model/new?directoryId=d1');
    await flushPromises();
    expect(createPage.mounts.value).toBe(1);

    // 回到列表后释放嵌套页面缓存，再次新建应重新挂载。
    await router.push('/data-model');
    await flushPromises();
    expect(dataModelListMounts.value).toBe(2);
    expect(useTabStore().tabs.find(tab => tab.name === 'DataModel')?.cachedComponents).toEqual([]);

    await router.push('/data-model/new?directoryId=d1');
    await flushPromises();
    expect(createPage.mounts.value).toBe(2);

    wrapper.unmount();
  });
});

describe('TabView context menu', () => {
  let pinia: ReturnType<typeof createPinia>;

  const mountTabView = async () => {
    const page = (name: string) => defineComponent({ name, template: `<div>${name}</div>` });
    const RootHost = defineComponent({
      name: 'RootHost',
      components: { TabView },
      template: '<div><tab-view /><router-view /></div>',
    });
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/', name: 'Home', component: page('Home') },
        { path: '/data-map', name: 'DataMap', component: page('DataMap') },
        { path: '/data-source', name: 'DataSource', component: page('DataSource') },
        { path: '/data-model', name: 'DataModel', component: page('DataModel') },
      ],
    });
    await router.push('/');
    await router.isReady();
    const wrapper = mount(RootHost, {
      global: {
        plugins: [pinia, router],
        stubs: {
          'font-awesome-icon': true,
        },
      },
    });
    await flushPromises();
    return { wrapper, router };
  };

  const tabNames = () => useTabStore().tabs.map(tab => tab.name);
  const menuItems = () => Array.from(document.querySelectorAll<HTMLButtonElement>('.tab-context-menu__item'));

  beforeEach(() => {
    pinia = createPinia();
    setActivePinia(pinia);
    useAccountStore().authenticated = true;
  });

  it('closes other tabs on right-click menu and switches to the clicked tab', async () => {
    const { wrapper, router } = await mountTabView();
    await router.push('/data-source');
    await flushPromises();
    await router.push('/data-model');
    await flushPromises();

    const sourceTab = wrapper.findAll('.tab-item').find(item => item.text().includes('数据源管理'));
    await sourceTab!.trigger('contextmenu', { clientX: 80, clientY: 20 });
    await flushPromises();

    const items = menuItems();
    expect(items.map(item => item.textContent?.trim())).toEqual(['关闭', '关闭其他', '关闭全部']);
    expect(items[0].disabled).toBe(false);

    items[1].click();
    await flushPromises();

    expect(tabNames()).toEqual(['Home', 'DataMap', 'DataSource']);
    expect(router.currentRoute.value.path).toBe('/data-source');
    expect(document.querySelector('.tab-context-menu')).toBeNull();
    wrapper.unmount();
  });

  it('closes the clicked tab and closes all closable tabs', async () => {
    const { wrapper, router } = await mountTabView();
    await router.push('/data-source');
    await flushPromises();
    await router.push('/data-model');
    await flushPromises();

    const modelTab = wrapper.findAll('.tab-item').find(item => item.text().includes('维度建模'));
    await modelTab!.trigger('contextmenu', { clientX: 120, clientY: 20 });
    await flushPromises();
    menuItems()[0].click();
    await flushPromises();

    expect(tabNames()).not.toContain('DataModel');
    expect(router.currentRoute.value.path).toBe('/data-source');

    const sourceTab = wrapper.findAll('.tab-item').find(item => item.text().includes('数据源管理'));
    await sourceTab!.trigger('contextmenu', { clientX: 80, clientY: 20 });
    await flushPromises();
    menuItems()[2].click();
    await flushPromises();

    expect(tabNames()).toEqual(['Home', 'DataMap']);
    expect(router.currentRoute.value.path).toBe('/');
    wrapper.unmount();
  });

  it('disables closing for non-closable tabs', async () => {
    const { wrapper } = await mountTabView();

    const homeTab = wrapper.findAll('.tab-item').find(item => item.text() === '首页');
    await homeTab!.trigger('contextmenu', { clientX: 20, clientY: 20 });
    await flushPromises();

    expect(menuItems()[0].disabled).toBe(true);
    wrapper.unmount();
  });
});
