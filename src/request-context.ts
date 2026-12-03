import { AsyncLocalStorage } from "node:async_hooks";

const requestTokens = new AsyncLocalStorage<string>();

export function runWithRequestToken<T>(token: string, callback: () => T): T {
    return requestTokens.run(token, callback);
}

export function getCurrentToken() {
    return requestTokens.getStore();
}
