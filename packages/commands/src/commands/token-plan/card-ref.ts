import { createHash } from "node:crypto";
export function cardRef(cardNo: string) {
  return createHash("sha256").update(cardNo).digest("hex").slice(0, 16);
}
