let currentController: AbortController | null = null;
let busy = false;
let busyLock: symbol | null = null;
const auxiliaryControllers = new Set<AbortController>();

export function newAbortController(): AbortController {
  if (currentController) currentController.abort();
  currentController = new AbortController();
  return currentController;
}

/** Cancellable operation that does not take the generation busy lock (e.g. connection test). */
export function newAuxController(): AbortController {
  const controller = new AbortController();
  auxiliaryControllers.add(controller);
  return controller;
}

export function releaseAuxController(controller: AbortController): void {
  auxiliaryControllers.delete(controller);
}

export function cancelAll(): void {
  if (currentController) {
    currentController.abort();
    currentController = null;
  }
  for (const controller of auxiliaryControllers) controller.abort();
  auxiliaryControllers.clear();
  busy = false;
  busyLock = null;
}

export function isBusy(): boolean { return busy; }
export function setBusy(v: boolean): void { busy = v; }

export function acquireLock(): symbol | null {
  if (busy) return null;
  busy = true;
  busyLock = Symbol('busy');
  return busyLock;
}

export function releaseLock(token: symbol): void {
  if (token === busyLock) { busy = false; busyLock = null; currentController = null; }
}
