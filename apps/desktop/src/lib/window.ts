import { isTauri } from "./backend";

/** 窗口控制：仅在 Tauri 桌面容器内生效；非桌面环境下为无操作。 */

export async function minimizeWindow(): Promise<void> {
  if (!isTauri) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().minimize();
  } catch {
    /* 忽略 */
  }
}

export async function toggleMaximizeWindow(): Promise<void> {
  if (!isTauri) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().toggleMaximize();
  } catch {
    /* 忽略 */
  }
}

export async function closeWindow(): Promise<void> {
  if (!isTauri) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().close();
  } catch {
    /* 忽略 */
  }
}

export async function isWindowMaximized(): Promise<boolean> {
  if (!isTauri) return false;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    return await getCurrentWindow().isMaximized();
  } catch {
    return false;
  }
}

/** 监听窗口尺寸变化并回传最大化状态，返回取消监听函数 */
export async function watchMaximized(cb: (maximized: boolean) => void): Promise<() => void> {
  if (!isTauri) return () => {};
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const win = getCurrentWindow();
    const unlisten = await win.onResized(() => {
      void win
        .isMaximized()
        .then(cb)
        .catch(() => undefined);
    });
    void win
      .isMaximized()
      .then(cb)
      .catch(() => undefined);
    return unlisten;
  } catch {
    return () => {};
  }
}
