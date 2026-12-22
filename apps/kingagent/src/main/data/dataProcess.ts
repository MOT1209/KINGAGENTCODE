/** Child-process entry for data jobs (built by electron-vite through `?modulePath` in dataRunner.ts). One job per process. */
import { handle, type DataJob } from "./dataJob";

process.once("message", (job: DataJob) => {
  process.send!(handle(job), () => process.exit(0));
});
