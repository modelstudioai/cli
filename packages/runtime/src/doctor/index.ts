/**
 * Runtime support for the diagnostic (doctor) commands: in-process command
 * invocation with a capturing reporter and the manifest-governed tool host.
 */
export {
  invokeCommandInProcess,
  serializeToolArgs,
  type InvokeCommandOptions,
  type InvokedCommandResult,
  type InvokedCommandError,
} from "./invoke.ts";
export { createDoctorToolHost, type DoctorToolHostOptions } from "./tool-host.ts";
