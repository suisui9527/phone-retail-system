/**
 * safeStorage — 全项目唯一允许接触 localStorage 的地方。
 *
 * 沙盒 iframe 的源可能不透明（opaque origin），此时直接访问
 * localStorage 会抛错并导致白屏。因此所有读写都包 try/catch，
 * 失败时退化为内存存储。调用方永远不会因此抛错。
 */

const memoryFallback = new Map<string, string>();

function storageAvailable(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    const probe = '__safe_storage_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return true;
  } catch {
    return false;
  }
}

let available: boolean | null = null;
function isAvailable(): boolean {
  if (available === null) available = storageAvailable();
  return available;
}

export const safeStorage = {
  get(key: string): string | null {
    try {
      if (isAvailable()) return window.localStorage.getItem(key);
    } catch {
      // fall through to memory
    }
    return memoryFallback.has(key) ? memoryFallback.get(key)! : null;
  },
  set(key: string, value: string): void {
    try {
      if (isAvailable()) {
        window.localStorage.setItem(key, value);
        return;
      }
    } catch {
      // fall through to memory
    }
    memoryFallback.set(key, value);
  },
  remove(key: string): void {
    try {
      if (isAvailable()) window.localStorage.removeItem(key);
    } catch {
      // ignore
    }
    memoryFallback.delete(key);
  },
};

export default safeStorage;
