import fs from "node:fs";

const state = globalThis as typeof globalThis & { __abortOnWrite?: () => void };
const prototype = fs.WriteStream.prototype;
const originalWrite = prototype._write;

prototype._write = function (this: fs.WriteStream, chunk, encoding, callback) {
  originalWrite.call(this, chunk, encoding, (error?: Error | null) => {
    if (error) {
      callback(error);
      return;
    }
    state.__abortOnWrite?.();
    callback(Object.assign(new Error("injected write ENOSPC"), { code: "ENOSPC" }));
  });
};
