// Vitest stand-in for electron-vite's `?nodeWorker` imports: runs the worker module's
// `handle` in this process and answers through the same events a Worker emits.
import { EventEmitter } from "node:events";

export function inProcessWorkerFactory(handle: (msg: never) => Promise<unknown>) {
  return () => {
    const w = new EventEmitter() as EventEmitter & { postMessage: (m: unknown) => void; terminate: () => Promise<number> };
    let done = false;
    w.postMessage = (m: unknown) => {
      void handle(m as never).then((res) => {
        if (!done) w.emit("message", res);
      });
    };
    w.terminate = async () => {
      done = true;
      return 0;
    };
    return w;
  };
}
