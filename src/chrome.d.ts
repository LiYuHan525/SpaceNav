declare const chrome: {
  runtime: {
    id?: string;
    lastError?: { message?: string };
    getURL(path: string): string;
    getManifest?(): { version?: string; name?: string };
    sendMessage<T = unknown>(message: unknown): Promise<T>;
    onMessage: {
      addListener(
        listener: (
          message: unknown,
          sender: { tab?: { id?: number; url?: string; title?: string } },
          sendResponse: (response?: unknown) => void,
        ) => boolean | void,
      ): void;
      removeListener(listener: (...args: unknown[]) => void): void;
    };
  };
  tabs?: {
    query(queryInfo: { active?: boolean; currentWindow?: boolean }): Promise<Array<{ id?: number; url?: string; title?: string }>>;
    sendMessage<T = unknown>(tabId: number, message: unknown): Promise<T>;
    create(createProperties: { url: string }): Promise<{ id?: number }>;
  };
  permissions?: {
    request(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
    contains(permissions: { origins?: string[]; permissions?: string[] }): Promise<boolean>;
  };
  storage: {
    local: {
      get(keys: string | string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    };
    onChanged: {
      addListener(listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void;
      removeListener(listener: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void;
    };
  };
};
