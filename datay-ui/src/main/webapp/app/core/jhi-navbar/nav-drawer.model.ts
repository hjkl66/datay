/** 二级菜单项：route 形如 `/etl-task`，租户切换项形如 `tenant:3`。 */
export interface NavDrawerChild {
  label: string;
  route: string;
}

/** 一级菜单项：带 children 时为分组，仅带 route 时点击直接跳转。 */
export interface NavDrawerEntry {
  label: string;
  route?: string;
  /** FontAwesome 图标名（已注册到 library 的名称），供左侧图标导航栏使用。 */
  icon?: string;
  children?: NavDrawerChild[];
}
