/**
 * Read-only command implementations backing the diagnostic tool whitelist.
 * Keyed by the product-independent command path from DOCTOR_TOOL_MANIFEST;
 * the runtime tool host dispatches these in process (never via subprocess).
 */
import type { AnyCommand } from "bailian-cli-core";
import authStatus from "../auth/status.ts";
import configShow from "../config/show.ts";
import deployCapacityGet from "../deploy/capacity-get.ts";
import deployCapacityList from "../deploy/capacity-list.ts";
import deployGet from "../deploy/get.ts";
import deployInstances from "../deploy/instances.ts";
import deployList from "../deploy/list.ts";
import logInferenceGet from "../log/inference-get.ts";
import logInferenceList from "../log/inference-list.ts";
import logStatus from "../log/status.ts";
import modelList from "../model/list.ts";
import modelSearch from "../model/search.ts";
import monitorDeliveryStatus from "../monitor/delivery-status.ts";
import monitorErrors from "../monitor/errors.ts";
import monitorMetrics from "../monitor/metrics.ts";
import monitorModels from "../monitor/models.ts";
import monitorOverview from "../monitor/overview.ts";
import quotaCheck from "../quota/check.ts";
import quotaList from "../quota/list.ts";
import searchWeb from "../search/web.ts";
import skillList from "../skill/list.ts";
import usageCodingPlan from "../usage/coding-plan.ts";
import usageFree from "../usage/free.ts";
import usageTokenPlan from "../usage/token-plan.ts";

export const DOCTOR_TOOL_COMMANDS: Record<string, AnyCommand> = {
  "monitor overview": monitorOverview,
  "monitor errors": monitorErrors,
  "monitor metrics": monitorMetrics,
  "monitor models": monitorModels,
  "monitor delivery status": monitorDeliveryStatus,
  "monitor quota list": quotaList,
  "monitor quota check": quotaCheck,
  "usage free": usageFree,
  "usage token-plan": usageTokenPlan,
  "usage coding-plan": usageCodingPlan,
  "monitor log status": logStatus,
  "monitor log inference list": logInferenceList,
  "monitor log inference get": logInferenceGet,
  "model list": modelList,
  "model search": modelSearch,
  "deploy list": deployList,
  "deploy get": deployGet,
  "deploy instances": deployInstances,
  "deploy capacity get": deployCapacityGet,
  "deploy capacity list": deployCapacityList,
  "auth status": authStatus,
  "config show": configShow,
  "skill list": skillList,
  "search web": searchWeb,
};
