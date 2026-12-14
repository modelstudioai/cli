/** Only omitted filters may default to the full visible scope. */
export function validateQueryFilters(flags: Record<string, unknown>) {
  for (const key of [
    "workspaceId",
    "days",
    "start",
    "end",
    "billMonth",
    "currency",
    "nextToken",
    "apiKeyId",
    "model",
    "modelCategory",
    "businessRegion",
    "serviceSite",
    "callSource",
    "baseModel",
    "articleCode",
    "resCode",
    "amountType",
    "contextLength",
    "quantityUnit",
  ]) {
    const value = flags[key];
    if (typeof value === "string" && !/[^,\s]/.test(value)) {
      const flag = "--" + key.replace(/[A-Z]/g, (letter) => "-" + letter.toLowerCase());
      return {
        "en-US": `${flag} requires a non-empty value.`,
        "zh-CN": `${flag} 需要非空的参数值。`,
      };
    }
  }
}
