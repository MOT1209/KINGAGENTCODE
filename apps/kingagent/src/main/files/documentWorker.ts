/**
 * Worker-thread entry for document parsing (built by electron-vite through the `?nodeWorker`
 * import in documentRunner.ts). One request per worker: the runner starts a fresh worker for
 * every file and terminates it afterwards, so memory a hostile file took is always returned.
 */
import { parentPort } from "node:worker_threads";
import { parseDocument, type ParseRequest } from "./parseDocument";

export const handle = parseDocument;

if (parentPort) {
  const port = parentPort;
  port.once("message", (req: ParseRequest) => {
    void parseDocument(req).then((res) => port.postMessage(res));
  });
}
