// Read-only operator preflight. Print only the attestation digest on success.
import { execFileSync } from "node:child_process";
import { attestLog, checkJob } from "./resume-413.mjs";
const job = "repos/modelstudioai/cli/actions/jobs/152655202287";
function download(path) {
  try {
    return execFileSync("gh", ["api", "--method", "GET", path], {
      stdio: ["ignore", "pipe", "pipe"],
    });
  } catch {
    throw Error("Unable to read original job evidence. Do not dispatch.");
  }
}
checkJob(JSON.parse(download(job)));
console.log(attestLog(download(job + "/logs")));
