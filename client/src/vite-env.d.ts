/// <reference types="vite/client" />

declare global {
  interface Window {
    __appMounted?: boolean;
  }
}

export {};
