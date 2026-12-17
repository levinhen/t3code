// The slice of Chrome's extension API this extension uses.
declare namespace chrome {
  export interface Event<Listener extends (...args: never[]) => unknown> {
    addListener(listener: Listener): void;
  }

  export namespace runtime {
    const id: string;
    function getURL(path: string): string;
    function reload(): void;
    function sendMessage<Response = unknown>(message: unknown): Promise<Response>;
    const onStartup: Event<() => void>;
    const onInstalled: Event<() => void>;
    const onMessage: Event<
      (
        message: unknown,
        sender: unknown,
        sendResponse: (response: unknown) => void,
      ) => boolean | void
    >;
  }

  export namespace storage {
    interface StorageArea {
      get(keys: string | ReadonlyArray<string>): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | ReadonlyArray<string>): Promise<void>;
    }
    const local: StorageArea;
    const session: StorageArea;
  }

  export namespace alarms {
    function create(name: string, info: { periodInMinutes: number }): Promise<void>;
    const onAlarm: Event<(alarm: { name: string }) => void>;
  }

  export namespace windows {
    interface Window {
      id?: number;
      focused: boolean;
      state?: "normal" | "minimized" | "maximized" | "fullscreen" | "locked-fullscreen";
      type?: string;
      left?: number;
      top?: number;
      width?: number;
      height?: number;
      tabs?: tabs.Tab[];
    }
    function create(data: {
      url?: string;
      focused?: boolean;
      left?: number;
      top?: number;
      width?: number;
      height?: number;
      state?: "normal" | "minimized";
      tabId?: number;
    }): Promise<Window>;
    function get(windowId: number): Promise<Window>;
    function getAll(filter?: { windowTypes?: ReadonlyArray<"normal"> }): Promise<Window[]>;
    function getLastFocused(filter?: { windowTypes?: ReadonlyArray<"normal"> }): Promise<Window>;
    const onRemoved: Event<(windowId: number) => void>;
  }

  export namespace tabs {
    interface Tab {
      id?: number;
      windowId: number;
      groupId: number;
      active: boolean;
      url?: string;
      title?: string;
    }
    function get(tabId: number): Promise<Tab>;
    function create(properties: {
      windowId?: number;
      url?: string;
      active?: boolean;
    }): Promise<Tab>;
    function update(tabId: number, properties: { active?: boolean; url?: string }): Promise<Tab>;
    function remove(tabId: number): Promise<void>;
    function move(tabId: number, properties: { windowId: number; index: number }): Promise<Tab>;
    function query(info: { groupId?: number }): Promise<Tab[]>;
    function group(options: {
      tabIds: number | ReadonlyArray<number>;
      groupId?: number;
      createProperties?: { windowId?: number };
    }): Promise<number>;
    function ungroup(tabIds: number | ReadonlyArray<number>): Promise<void>;
    const onRemoved: Event<
      (tabId: number, info: { windowId: number; isWindowClosing: boolean }) => void
    >;
    const onUpdated: Event<
      (tabId: number, change: { url?: string; title?: string }, tab: Tab) => void
    >;
  }

  export namespace tabGroups {
    type Color =
      | "grey"
      | "blue"
      | "red"
      | "yellow"
      | "green"
      | "pink"
      | "purple"
      | "cyan"
      | "orange";
    const TAB_GROUP_ID_NONE: -1;
    function update(
      groupId: number,
      properties: { title?: string; color?: Color; collapsed?: boolean },
    ): Promise<unknown>;
  }

  export namespace _debugger {
    interface Debuggee {
      tabId?: number;
      sessionId?: string;
    }
    interface TargetInfo {
      id: string;
      tabId?: number;
      type: string;
    }
    function attach(target: Debuggee, requiredVersion: string): Promise<void>;
    function detach(target: Debuggee): Promise<void>;
    function sendCommand(target: Debuggee, method: string, params?: object): Promise<unknown>;
    function getTargets(): Promise<TargetInfo[]>;
    const onEvent: Event<(source: Debuggee, method: string, params?: object) => void>;
    const onDetach: Event<(source: Debuggee, reason: string) => void>;
  }
  export { _debugger as debugger };
}
