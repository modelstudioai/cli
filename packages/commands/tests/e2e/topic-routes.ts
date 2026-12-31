/**
 * 各 topic E2E 的最小路由（path → bailian-cli-commands export 名）。
 * 仅包含该 topic 测试会调用的 path，不维护全量产品 map。
 */
export type E2eRouteExports = Record<string, string>;
export const CONNECTOR_ROUTES: E2eRouteExports = {
  "connector tools": "connectorTools",
  "connector schema": "connectorSchema",
  "connector call": "connectorCall",
};

export const AUTH_ROUTES: E2eRouteExports = {
  "auth login": "authLogin",
  "auth status": "authStatus",
  "auth logout": "authLogout",
};

export const UPDATE_ROUTES: E2eRouteExports = {
  update: "update",
};

export const TEXT_CHAT_ROUTES: E2eRouteExports = { "text chat": "textChat" };

export const TEXT_TRANSLATE_ROUTES: E2eRouteExports = {
  "text translate": "textTranslate",
  "text chat": "textChat",
};

export const EMBEDDING_ROUTES: E2eRouteExports = {
  "embedding create": "embeddingCreate",
};

export const RERANK_ROUTES: E2eRouteExports = {
  rerank: "rerank",
};

export const BATCH_ROUTES: E2eRouteExports = {
  "batch convert": "batchConvert",
  "batch create": "batchCreate",
  "batch list": "batchList",
  "batch get": "batchGet",
  "batch cancel": "batchCancel",
  "batch download": "batchDownload",
};

export const DECISION_ROUTES: E2eRouteExports = { decision: "decisionPredict" };

export const PARSEX_ROUTES: E2eRouteExports = {
  "parsex parse submit": "parsexParseSubmit",
  "parsex parse result": "parsexParseResult",
  "parsex extract submit": "parsexExtractSubmit",
  "parsex extract result": "parsexExtractResult",
};

export const CONFIG_ROUTES: E2eRouteExports = {
  "config show": "configShow",
  "config set": "configSet",
  "config list": "configList",
  "config use": "configUse",
  "config ui": "configUi",
  "config agent": "configAgent",
};

export const MEMORY_MANAGEMENT_ROUTES: E2eRouteExports = {
  "memory library create": "memoryLibraryCreate",
  "memory library list": "memoryLibraryList",
  "memory library get": "memoryLibraryGet",
  "memory library update": "memoryLibraryUpdate",
  "memory rule create": "memoryRuleCreate",
  "memory rule list": "memoryRuleList",
  "memory rule get": "memoryRuleGet",
  "memory rule update": "memoryRuleUpdate",
  "memory rule delete": "memoryRuleDelete",
  "memory entity list": "memoryEntityList",
  "memory entity get": "memoryEntityGet",
};

export const MEMORY_ADD_ROUTES: E2eRouteExports = {
  "memory add": "memoryAdd",
};

export const MEMORY_SEARCH_ROUTES: E2eRouteExports = {
  "memory search": "memorySearch",
};

export const MEMORY_LIST_ROUTES: E2eRouteExports = {
  "memory list": "memoryList",
};

export const MEMORY_UPDATE_ROUTES: E2eRouteExports = {
  "memory update": "memoryUpdate",
};

export const MEMORY_DELETE_ROUTES: E2eRouteExports = {
  "memory delete": "memoryDelete",
  "memory add": "memoryAdd", // live self-cleaning chain
  "memory list": "memoryList", // live: resolve the node id add just produced
  "memory search": "memorySearch", // live: verify the node is retrievable
  "memory update": "memoryUpdate", // live update step in the chain
  "memory node show": "memoryNodeShow", // live: verify node detail after update
  "memory skill export": "memorySkillExport", // live: verify exported skill metadata
};

export const MEMORY_NODE_SHOW_ROUTES: E2eRouteExports = {
  "memory node show": "memoryNodeShow",
};

export const MEMORY_SKILL_EXPORT_ROUTES: E2eRouteExports = {
  "memory skill export": "memorySkillExport",
};

export const MEMORY_PROFILE_CREATE_ROUTES: E2eRouteExports = {
  "memory profile create": "memoryProfileCreate",
};

export const MEMORY_PROFILE_LIST_ROUTES: E2eRouteExports = {
  "memory profile list": "memoryProfileList",
};

export const MEMORY_PROFILE_SHOW_ROUTES: E2eRouteExports = {
  "memory profile show": "memoryProfileShow",
};

export const MEMORY_PROFILE_UPDATE_ROUTES: E2eRouteExports = {
  "memory profile update": "memoryProfileUpdate",
};

export const MEMORY_PROFILE_GET_ROUTES: E2eRouteExports = {
  "memory profile get": "memoryProfileGet",
};

export const MEMORY_PROFILE_DELETE_ROUTES: E2eRouteExports = {
  "memory profile delete": "memoryProfileDelete",
  "memory profile create": "memoryProfileCreate", // live self-cleaning chain
  "memory profile list": "memoryProfileList", // live: the new schema shows up in the list
  "memory profile show": "memoryProfileShow", // live: attribute_id handles for update
  "memory profile update": "memoryProfileUpdate", // live update step in the chain
  "memory profile get": "memoryProfileGet", // live: user profile reachable through the schema
};

export const KNOWLEDGE_SEARCH_ROUTES: E2eRouteExports = {
  "knowledge search": "knowledgeSearch",
};

export const KNOWLEDGE_CHAT_ROUTES: E2eRouteExports = {
  "knowledge chat": "knowledgeChat",
};

export const IMAGE_ROUTES: E2eRouteExports = {
  "image generate": "imageGenerate",
  "image edit": "imageEdit",
  "image task": "imageTask",
  "image translate": "imageTranslate",
};

export const IMAGE_TRANSLATE_ROUTES: E2eRouteExports = {
  "image translate": "imageTranslate",
  "video task get": "videoTaskGet",
  "task get": "taskGet",
};

export const TASK_ROUTES: E2eRouteExports = {
  "task get": "taskGet",
  "task download": "taskDownload",
  "video task get": "videoTaskGet",
};

export const VIDEO_ROUTES: E2eRouteExports = {
  "image generate": "imageGenerate",
  "video generate": "videoGenerate",
  "video edit": "videoEdit",
  "video ref": "videoRef",
  "video retalk": "videoRetalk",
  "video style": "videoStyle",
  "video task get": "videoTaskGet",
  "video download": "videoDownload",
  "speech synthesize": "speechSynthesize",
};

export const VIDEO_RETALK_ROUTES: E2eRouteExports = {
  "video retalk": "videoRetalk",
  "video task get": "videoTaskGet",
  "video download": "videoDownload",
};

export const VIDEO_STYLE_ROUTES: E2eRouteExports = {
  "video style": "videoStyle",
  "video task get": "videoTaskGet",
  "video download": "videoDownload",
};

export const VISION_ROUTES: E2eRouteExports = {
  "vision describe": "visionDescribe",
};

export const SPEECH_ROUTES: E2eRouteExports = {
  "speech synthesize": "speechSynthesize",
  "speech recognize": "speechRecognize",
  "speech generate": "speechGenerate",
  "speech vocabulary create": "speechVocabularyCreate",
  "speech vocabulary list": "speechVocabularyList",
  "speech vocabulary get": "speechVocabularyGet",
  "speech vocabulary update": "speechVocabularyUpdate",
  "speech vocabulary delete": "speechVocabularyDelete",
  "speech voice clone": "speechVoiceClone",
  "speech voice design": "speechVoiceDesign",
  "speech voice list": "speechVoiceList",
  "speech voice get": "speechVoiceGet",
  "speech voice update": "speechVoiceUpdate",
  "speech voice delete": "speechVoiceDelete",
  "speech voice preview": "speechVoicePreview",
};

export const SPEECH_VOICE_ROUTES: E2eRouteExports = {
  "speech voice clone": "speechVoiceClone",
  "speech voice design": "speechVoiceDesign",
  "speech voice list": "speechVoiceList",
  "speech voice get": "speechVoiceGet",
  "speech voice update": "speechVoiceUpdate",
  "speech voice delete": "speechVoiceDelete",
  "speech voice preview": "speechVoicePreview",
  "speech synthesize": "speechSynthesize",
  // Live Omni clone → same-model audio: `omni --model <target> --voice <id>`
  omni: "textOmni",
};

export const SPEECH_GENERATE_ROUTES: E2eRouteExports = {
  "speech generate": "speechGenerate",
};

export const MCP_ROUTES: E2eRouteExports = {
  "mcp activate": "mcpActivate",
  "mcp call": "mcpCall",
  "mcp connect": "mcpConnect",
  "mcp create": "mcpCreate",
  "mcp deactivate": "mcpDeactivate",
  "mcp delete": "mcpDelete",
  "mcp disconnect": "mcpDisconnect",
  "mcp get": "mcpGet",
  "mcp list": "mcpList",
  "mcp tools": "mcpTools",
  "mcp tool call": "mcpToolCall",
  "mcp tool list": "mcpToolList",
  "mcp tool search": "mcpToolSearch",
  "mcp update": "mcpUpdate",
};

export const SEARCH_WEB_ROUTES: E2eRouteExports = { "search web": "searchWeb" };

export const SECURITY_ROUTES: E2eRouteExports = {
  "agents security overview": "securityOverview",
  "agents security alerts": "securityAlerts",
};

export const PIPELINE_ROUTES: E2eRouteExports = {
  "pipeline run": "pipelineRun",
  "pipeline validate": "pipelineValidate",
};

export const OMNI_ROUTES: E2eRouteExports = {
  omni: "textOmni",
  "omni translate": "omniTranslate",
  "speech synthesize": "speechSynthesize",
};

export const OMNI_TRANSLATE_ROUTES: E2eRouteExports = {
  omni: "textOmni",
  "omni translate": "omniTranslate",
  "video task get": "videoTaskGet",
  "task get": "taskGet",
};

export const FILE_UPLOAD_ROUTES: E2eRouteExports = {
  "file upload": "fileUpload",
};

export const CONSOLE_READ_ROUTES: E2eRouteExports = {
  "dataset version": "datasetVersion",
  "file url": "fileUrl",
  "deploy instances": "deployInstances",
  "deploy price": "deployPrice",
  "dataset groups": "datasetGroups",
};

export const APP_CONTROL_ROUTES: E2eRouteExports = {
  "app call": "appCall",
  "app list": "appList",
};

export const EVAL_ROUTES: E2eRouteExports = {
  "eval target list": "evalTargetList",
  "eval target get": "evalTargetGet",
  "eval benchmark list": "evalBenchmarkList",
  "eval benchmark get": "evalBenchmarkGet",
  "eval dimension list": "evalDimensionList",
  "eval dimension get": "evalDimensionGet",
  "eval dimension create": "evalDimensionCreate",
  "eval dimension update": "evalDimensionUpdate",
  "eval dimension copy": "evalDimensionCopy",
  "eval dimension publish": "evalDimensionPublish",
  "eval dimension delete": "evalDimensionDelete",
  "eval dimension optimize": "evalDimensionOptimize",
  "eval dimension test": "evalDimensionTest",
  "eval dimension template list": "evalDimensionTemplateList",
  "eval dimension template get": "evalDimensionTemplateGet",
  "eval dimension version list": "evalDimensionVersionList",
  "eval dimension version get": "evalDimensionVersionGet",
  "eval dimension version update": "evalDimensionVersionUpdate",
  "eval dimension version restore": "evalDimensionVersionRestore",
  "eval task list": "evalTaskList",
  "eval task get": "evalTaskGet",
  "eval task create": "evalTaskCreate",
  "eval task rename": "evalTaskRename",
  "eval task abort": "evalTaskAbort",
  "eval task delete": "evalTaskDelete",
  "eval task dimension add": "evalTaskDimensionAdd",
  "eval task dimension remove": "evalTaskDimensionRemove",
  "eval baseline create": "evalBaselineCreate",
  "eval report get": "evalReportGet",
  "eval report compare": "evalReportCompare",
  "eval case list": "evalCaseList",
  "eval case get": "evalCaseGet",
  "eval case export": "evalCaseExport",
  "eval case save-dataset": "evalCaseSaveDataset",
  "eval annotation set": "evalAnnotationSet",
  "eval annotation import": "evalAnnotationImport",
  "eval bucket apply": "evalBucketApply",
  "eval bucket clear": "evalBucketClear",
  "eval ranking list": "evalRankingList",
  "eval ranking get": "evalRankingGet",
  "eval ranking create": "evalRankingCreate",
  "eval ranking delete": "evalRankingDelete",
  "eval ranking task add": "evalRankingTaskAdd",
  "eval ranking task remove": "evalRankingTaskRemove",
};

/** Evaluation-set lifecycle around bl eval: create → version --follow → publish. */
export const DATASET_EVAL_ROUTES: E2eRouteExports = {
  "dataset create": "datasetCreate",
  "dataset publish": "datasetPublish",
  "dataset groups": "datasetGroups",
  "dataset version": "datasetVersion",
  "dataset validate": "datasetValidate",
};

export const FLOW_AGENT_ROUTES: E2eRouteExports = {
  "flow-agent call": "appCall",
  "flow-agent list": "appList",
  "flow-agent create": "appCreate",
  "flow-agent get": "appGet",
  "flow-agent update": "appUpdate",
  "flow-agent publish": "appPublish",
  "flow-agent delete": "appDelete",
  "flow-agent copy": "appCopy",
  "flow-agent versions": "appVersions",
  "flow-agent workflow get": "appWorkflowGet",
  "flow-agent workflow save": "appWorkflowSave",
  "flow-agent workflow publish": "appWorkflowPublish",
  "flow-agent workflow export": "appWorkflowExport",
};

export const ADVISOR_ROUTES: E2eRouteExports = {
  "advisor recommend": "advisorRecommend",
};

export const DOCTOR_ROUTES: E2eRouteExports = {
  doctor: "doctor",
  "doctor agent": "doctorAgent",
  "doctor auth": "doctorAuth",
  "doctor account": "doctorAccount",
  "doctor ask": "doctorAsk",
  "doctor export": "doctorExport",
};

export const MODEL_ROUTES: E2eRouteExports = {
  "model list": "modelList",
  "model search": "modelSearch",
  "model code": "modelCode",
};

export const CMODEL_ROUTES: E2eRouteExports = {
  "cmodel import": "cmodelImport",
  "cmodel get": "cmodelGet",
  "cmodel list": "cmodelList",
  "cmodel watch": "cmodelWatch",
  "cmodel delete": "cmodelDelete",
  "cmodel base-models": "cmodelBaseModels",
};

export const QUOTA_ROUTES: E2eRouteExports = {
  "monitor quota list": "quotaList",
  "monitor quota update": "quotaUpdate",
  "monitor quota delete": "quotaDelete",
  // Backward-compatible alias of "quota update".
  "monitor quota request": "quotaUpdate",
  "monitor quota history": "quotaHistory",
  "monitor quota check": "quotaCheck",
};

export const MONITOR_ROUTES: E2eRouteExports = {
  "monitor overview": "monitorOverview",
  "monitor models": "monitorModels",
  "monitor metrics": "monitorMetrics",
  "monitor errors": "monitorErrors",
  "monitor summary": "monitorSummary",
  "monitor delivery status": "monitorDeliveryStatus",
  "monitor delivery enable": "monitorDeliveryEnable",
  "monitor delivery disable": "monitorDeliveryDisable",
};

export const LOG_ROUTES: E2eRouteExports = {
  "monitor log status": "logStatus",
  "monitor log audit list": "logAuditList",
  "monitor log audit get": "logAuditGet",
  "monitor log audit count": "logAuditCount",
  "monitor log audit enable": "logAuditEnable",
  "monitor log audit disable": "logAuditDisable",
  "monitor log inference list": "logInferenceList",
  "monitor log inference get": "logInferenceGet",
  "monitor log inference count": "logInferenceCount",
  "monitor log inference enable": "logInferenceEnable",
  "monitor log inference disable": "logInferenceDisable",
  "monitor log trace list": "logTraceList",
  "monitor log trace get": "logTraceGet",
  "monitor log trace stats": "logTraceStats",
};

export const ALERT_ROUTES: E2eRouteExports = {
  "monitor alert metrics": "alertMetrics",
  "monitor alert template list": "alertTemplateList",
  "monitor alert template create": "alertTemplateCreate",
  "monitor alert template update": "alertTemplateUpdate",
  "monitor alert template delete": "alertTemplateDelete",
  "monitor alert list": "alertList",
  "monitor alert create": "alertCreate",
  "monitor alert update": "alertUpdate",
  "monitor alert delete": "alertDelete",
  "monitor alert enable": "alertEnable",
  "monitor alert disable": "alertDisable",
  "monitor alert history": "alertHistory",
};

export const PERMISSION_ROUTES: E2eRouteExports = {
  "permission list": "permissionList",
  "permission grant": "permissionGrant",
  "permission revoke": "permissionRevoke",
};

export const USAGE_ROUTES: E2eRouteExports = {
  "usage free": "usageFree",
  "usage freetier": "usageFreetier",
  "usage stats": "usageStats",
  "usage summary": "usageSummary",
  "usage trend": "usageTrend",
  "usage dimensions": "usageDimensions",
  "usage overview": "usageOverview",
  "usage analyze": "usageAnalyze",
  "usage models": "usageModels",
  "usage breakdown": "usageBreakdown",
  "benefit free-tier": "benefitFreeTier",
  "benefit free-tier free-quota-only": "benefitFreeQuotaOnly",
  "usage token-plan": "usageTokenPlan",
  "usage coding-plan": "usageCodingPlan",
  "billing overview": "billingOverview",
  "billing analyze": "billingAnalyze",
  "billing trend": "billingTrend",
  "billing details": "billingDetails",
  "billing export": "billingExport",
  "billing export get": "billingExportGet",
  "billing export list": "billingExportList",
  "billing breakdown": "billingBreakdown",
  "billing dimensions": "billingDimensions",
};

export const DEPLOY_ROUTES: E2eRouteExports = {
  "deploy text create": "deployTextCreate",
  "deploy audio create": "deployAudioCreate",
  "deploy image create": "deployImageCreate",
  "deploy list": "deployList",
  "deploy get": "deployGet",
  "deploy capacity list": "deployCapacityList",
  "deploy capacity get": "deployCapacityGet",
  "deploy capacity create": "deployCapacityCreate",
  "deploy capacity scale": "deployCapacityScale",
  "deploy capacity renew": "deployCapacityRenew",
  "deploy capacity auto-renew enable": "deployCapacityAutoRenewEnable",
  "deploy capacity auto-renew disable": "deployCapacityAutoRenewDisable",
  "deploy capacity delete": "deployCapacityDelete",
  "deploy capacity unsubscribe": "deployCapacityUnsubscribe",
  "deploy overflow": "deployOverflow",
  "deploy operation get": "deployOperationGet",
  "deploy operation wait": "deployOperationWait",
  "deploy models": "deployModels",
  "deploy scale": "deployScale",
  "deploy update": "deployUpdate",
  "deploy delete": "deployDelete",
};

export const DEPLOY_ROUTER_ROUTES: E2eRouteExports = {
  "deploy router versions": "deployRouterVersions",
  "deploy router create": "deployRouterCreate",
  "deploy router list": "deployRouterList",
  "deploy router get": "deployRouterGet",
  "deploy router update": "deployRouterUpdate",
  "deploy router delete": "deployRouterDelete",
};

export const DATASET_ROUTES: E2eRouteExports = {
  "dataset upload": "datasetUpload",
  "dataset list": "datasetList",
  "dataset get": "datasetGet",
  "dataset delete": "datasetDelete",
  "dataset validate": "datasetValidate",
  "dataset split": "datasetSplit",
  "dataset generate": "datasetGenerate",
};

export const FINETUNE_ROUTES: E2eRouteExports = {
  "finetune text create": "finetuneTextCreate",
  "finetune audio create": "finetuneAudioCreate",
  "finetune image create": "finetuneImageCreate",
  "finetune video create": "finetuneVideoCreate",
  "finetune decision create": "finetuneDecisionCreate",
  "finetune list": "finetuneList",
  "finetune get": "finetuneGet",
  "finetune cancel": "finetuneCancel",
  "finetune delete": "finetuneDelete",
  "finetune logs": "finetuneLogs",
  "finetune checkpoints": "finetuneCheckpoints",
  "finetune export": "finetuneExport",
  "finetune watch": "finetuneWatch",
  "finetune capability": "finetuneCapability",
  "finetune params": "finetuneParams",
  "finetune price": "finetunePrice",
  "finetune train-options": "finetuneTrainOptions",
  "finetune preset-datasets": "finetunePresetDatasets",
  "finetune metrics": "finetuneMetrics",
  "finetune compress templates": "finetuneCompressTemplates",
  "finetune compress create": "finetuneCompressCreate",
  "finetune compress list": "finetuneCompressList",
  "finetune compress get": "finetuneCompressGet",
  "finetune compress watch": "finetuneCompressWatch",
  "finetune compress logs": "finetuneCompressLogs",
  "finetune compress cancel": "finetuneCompressCancel",
  "finetune compress delete": "finetuneCompressDelete",
  "finetune mtu specs": "finetuneMtuSpecs",
  "finetune mtu instances list": "finetuneMtuInstancesList",
  "finetune mtu instances get": "finetuneMtuInstancesGet",
  "finetune mtu instances purchase": "finetuneMtuInstancesPurchase",
  "finetune mtu instances scale": "finetuneMtuInstancesScale",
  "finetune mtu instances renew": "finetuneMtuInstancesRenew",
  "finetune mtu instances unsubscribe": "finetuneMtuInstancesUnsubscribe",
  "finetune mtu usage records": "finetuneMtuUsageRecords",
  "finetune mtu usage total": "finetuneMtuUsageTotal",
  "finetune mtu usage summary": "finetuneMtuUsageSummary",
  "finetune rl authorize": "finetuneRlAuthorize",
  "finetune rl run": "finetuneRlRun",
  "finetune rl get": "finetuneRlGet",
  "finetune rl list": "finetuneRlList",
  "finetune rl watch": "finetuneRlWatch",
  "finetune rl logs": "finetuneRlLogs",
  "finetune rl cancel": "finetuneRlCancel",
  "finetune rl delete": "finetuneRlDelete",
  "finetune opd authorize": "finetuneOpdAuthorize",
  "finetune opd run": "finetuneOpdRun",
  "finetune opd params": "finetuneOpdParams",
  "finetune opd get": "finetuneOpdGet",
  "finetune opd watch": "finetuneOpdWatch",
  "finetune opd logs": "finetuneOpdLogs",
  "finetune opd cancel": "finetuneOpdCancel",
  "finetune opd delete": "finetuneOpdDelete",
  "finetune runtime prepare": "finetuneRuntimePrepare",
  "finetune runtime doctor": "finetuneRuntimeDoctor",
  "finetune runtime clean": "finetuneRuntimeClean",
};

export const CONSOLE_FLAGS_DRY_RUN_ROUTES: E2eRouteExports = {
  "auth login": "authLogin",
  "console call": "consoleCall",
  "mcp list": "mcpList",
  "monitor quota check": "quotaCheck",
};

export const TOKEN_PLAN_ROUTES: E2eRouteExports = {
  "token-plan key get": "tokenPlanKeyGet",
  "token-plan key create": "tokenPlanKeyCreate",
  "token-plan key reset": "tokenPlanKeyReset",
  "token-plan invite link get": "tokenPlanInviteLinkGet",
  "token-plan invite link create": "tokenPlanInviteLinkCreate",
  "token-plan invite link revoke": "tokenPlanInviteLinkRevoke",
  "token-plan payment get": "tokenPlanPaymentGet",
  "token-plan payment unbind": "tokenPlanPaymentUnbind",
  "token-plan autorenew periods": "tokenPlanAutorenewPeriods",
  "token-plan autorenew set": "tokenPlanAutorenewSet",
  "token-plan revoke-seats": "tokenPlanRevokeSeats",
  "token-plan connect": "tokenPlanConnect",
  "token-plan autorenew get": "tokenPlanAutorenewGet",
  "token-plan account get": "tokenPlanAccountGet",
  "token-plan org get": "tokenPlanOrgGet",
  "token-plan catalog": "tokenPlanCatalog",
  "token-plan status": "tokenPlanStatus",
  "token-plan list-seats": "tokenPlanListSeats",
  "token-plan create-key": "tokenPlanCreateKey",
  "token-plan assign-seats": "tokenPlanAssignSeats",
  "token-plan add-member": "tokenPlanAddMember",
  "token-plan harness-quota": "tokenPlanHarnessQuota",
};

export const TICKET_ROUTES: E2eRouteExports = {
  "ticket list": "ticketList",
  "ticket get": "ticketGet",
  "ticket notes": "ticketNotes",
  "ticket product": "ticketProduct",
  "ticket category": "ticketCategory",
  "ticket create": "ticketCreate",
  "ticket reply": "ticketReply",
  "ticket reopen": "ticketReopen",
  "ticket close": "ticketClose",
  "ticket evaluate": "ticketEvaluate",
};

export const SKILL_ROUTES: E2eRouteExports = {
  "skill add": "skillAdd",
  "skill search": "skillSearch",
  "skill get": "skillGet",
  "skill update": "skillUpdate",
  "skill remove": "skillRemove",
  "skill list": "skillList",
  "skill init": "skillInit",
};

export const SANDBOX_ROUTES: E2eRouteExports = {
  "sandbox create": "sandboxCreate",
  "sandbox official-images": "sandboxOfficialImages",
  "sandbox file upload": "sandboxFileUpload",
  "sandbox list": "sandboxList",
  "sandbox get": "sandboxGet",
  "sandbox connect": "sandboxConnect",
  "sandbox pause": "sandboxPause",
  "sandbox resume": "sandboxResume",
  "sandbox delete": "sandboxDelete",
  "sandbox template create": "sandboxTemplateCreate",
  "sandbox template list": "sandboxTemplateList",
  "sandbox template get": "sandboxTemplateGet",
  "sandbox template update": "sandboxTemplateUpdate",
  "sandbox template build-status": "sandboxTemplateBuildStatus",
  "sandbox template delete": "sandboxTemplateDelete",
};

export const MANAGED_AGENT_USAGE_ROUTES: E2eRouteExports = {
  "managed-agent usage summary": "managedAgentUsageSummary",
  "managed-agent usage trend": "managedAgentUsageTrend",
};

export const MANAGED_AGENT_WEBHOOK_ROUTES: E2eRouteExports = {
  "managed-agent webhook create": "managedAgentWebhookCreate",
  "managed-agent webhook list": "managedAgentWebhookList",
  "managed-agent webhook get": "managedAgentWebhookGet",
  "managed-agent webhook update": "managedAgentWebhookUpdate",
  "managed-agent webhook delete": "managedAgentWebhookDelete",
  "managed-agent webhook enable": "managedAgentWebhookEnable",
  "managed-agent webhook disable": "managedAgentWebhookDisable",
  "managed-agent webhook test": "managedAgentWebhookTest",
  "managed-agent webhook reset-secret": "managedAgentWebhookResetSecret",
  "managed-agent webhook events": "managedAgentWebhookEvents",
};

export const MANAGED_AGENT_ROUTES: E2eRouteExports = {
  "managed-agent init": "managedAgentInit",
  "managed-agent validate": "managedAgentValidate",
  "managed-agent plan": "managedAgentPlan",
  "managed-agent apply": "managedAgentApply",
  "managed-agent destroy": "managedAgentDestroy",
  "managed-agent playground": "managedAgentPlayground",
  "managed-agent project init": "managedAgentProjectInit",
  "managed-agent project validate": "managedAgentProjectValidate",
  "managed-agent project build": "managedAgentProjectBuild",
  "managed-agent project publish": "managedAgentProjectPublish",
  "managed-agent project workbench": "managedAgentProjectWorkbench",
  "managed-agent project version enable": "managedAgentProjectVersionEnable",
  "managed-agent project version disable": "managedAgentProjectVersionDisable",
  "managed-agent project version status": "managedAgentProjectVersionStatus",
  "managed-agent project version list": "managedAgentProjectVersionList",
  "managed-agent project version preview": "managedAgentProjectVersionPreview",
  "managed-agent project version restore": "managedAgentProjectVersionRestore",
  "managed-agent state list": "managedAgentStateList",
  "managed-agent state rm": "managedAgentStateRm",
  "managed-agent state import": "managedAgentStateImport",
  "managed-agent session create": "managedAgentSessionCreate",
  "managed-agent session get": "managedAgentSessionGet",
  "managed-agent session delete": "managedAgentSessionDelete",
  "managed-agent session run": "managedAgentSessionRun",
  "managed-agent session send": "managedAgentSessionSend",
  "managed-agent session list": "managedAgentSessionList",
  "managed-agent session events": "managedAgentSessionEvents",
  "managed-agent skill-list": "managedAgentSkillList",
  "managed-agent agent create": "managedAgentAgentCreate",
  "managed-agent agent list": "managedAgentAgentList",
  "managed-agent agent get": "managedAgentAgentGet",
  "managed-agent agent search": "managedAgentAgentSearch",
  "managed-agent agent versions": "managedAgentAgentVersions",
  "managed-agent environment create": "managedAgentEnvironmentCreate",
  "managed-agent environment list": "managedAgentEnvironmentList",
  "managed-agent environment get": "managedAgentEnvironmentGet",
  "managed-agent environment search": "managedAgentEnvironmentSearch",
  "managed-agent skill create": "managedAgentSkillCreate",
  "managed-agent skill list": "managedAgentSkillList",
  "managed-agent skill get": "managedAgentSkillGet",
  "managed-agent skill search": "managedAgentSkillSearch",
  "managed-agent skill versions": "managedAgentSkillVersions",
  "managed-agent skill download": "managedAgentSkillDownload",
  "managed-agent vault create": "managedAgentVaultCreate",
  "managed-agent vault credential create": "managedAgentVaultCredentialCreate",
  "managed-agent vault list": "managedAgentVaultList",
  "managed-agent vault get": "managedAgentVaultGet",
  "managed-agent vault search": "managedAgentVaultSearch",
  "managed-agent deployment create": "managedAgentDeploymentCreate",
  "managed-agent deployment list": "managedAgentDeploymentList",
  "managed-agent deployment get": "managedAgentDeploymentGet",
  "managed-agent deployment search": "managedAgentDeploymentSearch",
  "managed-agent deployment runs list": "managedAgentDeploymentRunsList",
  "managed-agent deployment runs get": "managedAgentDeploymentRunsGet",
  "managed-agent deployment run": "managedAgentDeploymentRun",
  "managed-agent deployment pause": "managedAgentDeploymentPause",
  "managed-agent deployment unpause": "managedAgentDeploymentUnpause",
  "managed-agent session search": "managedAgentSessionSearch",
  "managed-agent session update": "managedAgentSessionUpdate",
  "managed-agent session archive": "managedAgentSessionArchive",
  "managed-agent session event list": "managedAgentSessionEventList",
  "managed-agent session event send": "managedAgentSessionEventSend",
  "managed-agent session event stream": "managedAgentSessionEventStream",
  "managed-agent session debug": "managedAgentSessionDebug",
  "managed-agent session export": "managedAgentSessionExport",
  "managed-agent file upload": "managedAgentFileUpload",
  "managed-agent file list": "managedAgentFileList",
  "managed-agent file get": "managedAgentFileGet",
  "managed-agent file search": "managedAgentFileSearch",
  "managed-agent file download": "managedAgentFileDownload",
  "managed-agent file delete": "managedAgentFileDelete",
};

export const KNOWLEDGE_KB_LIST_ROUTES: E2eRouteExports = {
  "knowledge list": "knowledgeKbList",
};

export const KNOWLEDGE_INIT_ROUTES: E2eRouteExports = {
  "knowledge init": "knowledgeInit",
  "knowledge delete": "knowledgeKbDelete",
  "knowledge service delete": "knowledgeServiceDelete",
  "knowledge file delete": "knowledgeFileDelete",
  "knowledge search": "knowledgeSearch",
};

export const KNOWLEDGE_SYNC_CONTRACT_ROUTES: E2eRouteExports = {
  "knowledge create": "knowledgeKbCreate",
  "knowledge delete": "knowledgeKbDelete",
  "knowledge doc upload": "knowledgeDocUpload",
  "knowledge doc import": "knowledgeDocImport",
  "knowledge doc status": "knowledgeDocStatus",
  "knowledge doc list": "knowledgeDocList",
  "knowledge doc delete": "knowledgeDocDelete",
  "knowledge file get": "knowledgeFileGet",
  "knowledge file list": "knowledgeFileList",
  "knowledge file delete": "knowledgeFileDelete",
};

export const KNOWLEDGE_KB_INFO_ROUTES: E2eRouteExports = {
  "knowledge info": "knowledgeKbInfo",
  "knowledge list": "knowledgeKbList", // live cases list first to grab a real id
};

export const KNOWLEDGE_DOC_LIST_ROUTES: E2eRouteExports = {
  "knowledge doc list": "knowledgeDocList",
  "knowledge list": "knowledgeKbList", // live cases grab a real index id first
};

export const KNOWLEDGE_DOC_STATUS_ROUTES: E2eRouteExports = {
  "knowledge doc status": "knowledgeDocStatus",
  "knowledge doc upload": "knowledgeDocUpload", // live: produce a real job_id
  "knowledge create": "knowledgeKbCreate", // live: create a throwaway base
  "knowledge delete": "knowledgeKbDelete", // live: cleanup the throwaway base
  "knowledge file delete": "knowledgeFileDelete", // live: cleanup data-center files
};

export const KNOWLEDGE_DOC_UPLOAD_ROUTES: E2eRouteExports = {
  "knowledge doc upload": "knowledgeDocUpload",
  "knowledge file delete": "knowledgeFileDelete", // live cleanup of data-center files
  "knowledge list": "knowledgeKbList", // live: grab a real index id for --index-id --wait
};

export const KNOWLEDGE_KB_CREATE_ROUTES: E2eRouteExports = {
  "knowledge create": "knowledgeKbCreate",
};

export const KNOWLEDGE_KB_UPDATE_ROUTES: E2eRouteExports = {
  "knowledge update": "knowledgeKbUpdate",
};

export const KNOWLEDGE_KB_DELETE_ROUTES: E2eRouteExports = {
  "knowledge delete": "knowledgeKbDelete",
  "knowledge create": "knowledgeKbCreate", // live self-cleaning chain
  "knowledge update": "knowledgeKbUpdate", // live update step in the chain
  "knowledge info": "knowledgeKbInfo", // live: verify update landed on the server
  "knowledge list": "knowledgeKbList",
  "knowledge doc upload": "knowledgeDocUpload",
  "knowledge doc list": "knowledgeDocList", // live: verify imported file is visible in the KB
  "knowledge file delete": "knowledgeFileDelete", // live cleanup of data-center files
};

export const KNOWLEDGE_DOC_DELETE_ROUTES: E2eRouteExports = {
  "knowledge doc delete": "knowledgeDocDelete",
};

export const KNOWLEDGE_DOC_TAG_ROUTES: E2eRouteExports = {
  "knowledge doc tag": "knowledgeDocTag",
  "knowledge doc upload": "knowledgeDocUpload", // live uploads first to grab a real fileId
  "knowledge file get": "knowledgeFileGet", // live: verify tags landed on the server
  "knowledge file delete": "knowledgeFileDelete", // live cleanup of data-center files
};

export const KNOWLEDGE_KB_STATS_ROUTES: E2eRouteExports = {
  "knowledge stats": "knowledgeKbStats",
};

export const KNOWLEDGE_SERVICE_ROUTES: E2eRouteExports = {
  "knowledge service list": "knowledgeServiceList",
  "knowledge service get": "knowledgeServiceGet",
  "knowledge service create": "knowledgeServiceCreate",
  "knowledge service update": "knowledgeServiceUpdate",
  "knowledge service deploy": "knowledgeServiceDeploy",
  "knowledge service delete": "knowledgeServiceDelete",
  "knowledge service copy": "knowledgeServiceCopy",
  "knowledge search": "knowledgeSearch", // beta verification chain smoke
};

export const KNOWLEDGE_CHUNK_CATEGORY_FILE_ROUTES: E2eRouteExports = {
  "knowledge chunk add": "knowledgeChunkAdd",
  "knowledge chunk list": "knowledgeChunkList",
  "knowledge chunk update": "knowledgeChunkUpdate",
  "knowledge chunk delete": "knowledgeChunkDelete",
  "knowledge stats": "knowledgeKbStats",
  "knowledge category list": "knowledgeCategoryList",
  "knowledge category add": "knowledgeCategoryAdd",
  "knowledge category delete": "knowledgeCategoryDelete",
  "knowledge file list": "knowledgeFileList",
  "knowledge file get": "knowledgeFileGet",
  "knowledge file delete": "knowledgeFileDelete",
  "knowledge collection create": "knowledgeCollectionCreate",
  "knowledge collection get": "knowledgeCollectionGet",
  "knowledge doc import-oss": "knowledgeDocImportOss",
  "knowledge list": "knowledgeKbList", // live grabs a real index id
  "knowledge doc list": "knowledgeDocList", // table fixture: resolve the document-level dataId
  "knowledge doc upload": "knowledgeDocUpload", // live produces a fileId
  "knowledge doc delete": "knowledgeDocDelete", // live verifies document-level delete semantics
};

// ---- Journey-level routes (full user-journey chains, see journeys/README.md) ----

/** Minimal create/cleanup routes shared by J1–J4 */
const JOURNEY_KB_BASE_ROUTES: E2eRouteExports = {
  "knowledge doc upload": "knowledgeDocUpload",
  "knowledge create": "knowledgeKbCreate",
  "knowledge delete": "knowledgeKbDelete",
  "knowledge file delete": "knowledgeFileDelete", // clean up data-center files
};

export const JOURNEY_J1_ROUTES: E2eRouteExports = {
  ...JOURNEY_KB_BASE_ROUTES,
  "knowledge service create": "knowledgeServiceCreate",
  "knowledge service get": "knowledgeServiceGet", // search-service retrieval-parameter backfill chain
  "knowledge service update": "knowledgeServiceUpdate",
  "knowledge service delete": "knowledgeServiceDelete",
  "knowledge search": "knowledgeSearch",
  "knowledge chat": "knowledgeChat",
};

export const JOURNEY_J2_ROUTES: E2eRouteExports = {
  "knowledge service create": "knowledgeServiceCreate",
  "knowledge service get": "knowledgeServiceGet",
  "knowledge service update": "knowledgeServiceUpdate",
  "knowledge service delete": "knowledgeServiceDelete",
  "knowledge search": "knowledgeSearch",
  ...JOURNEY_KB_BASE_ROUTES,
  "knowledge doc list": "knowledgeDocList",
  "knowledge doc status": "knowledgeDocStatus",
  "knowledge doc tag": "knowledgeDocTag",
  "knowledge doc delete": "knowledgeDocDelete",
  "knowledge stats": "knowledgeKbStats",
};

export const JOURNEY_J3_ROUTES: E2eRouteExports = {
  ...JOURNEY_KB_BASE_ROUTES,
  "knowledge chunk list": "knowledgeChunkList",
  "knowledge chunk update": "knowledgeChunkUpdate",
  "knowledge chunk delete": "knowledgeChunkDelete", // negative branch: delete an unknown chunk id
};

export const JOURNEY_J4_ROUTES: E2eRouteExports = {
  ...JOURNEY_KB_BASE_ROUTES,
  "knowledge service create": "knowledgeServiceCreate",
  "knowledge service update": "knowledgeServiceUpdate",
  "knowledge service get": "knowledgeServiceGet",
  "knowledge service deploy": "knowledgeServiceDeploy",
  "knowledge service delete": "knowledgeServiceDelete",
  "knowledge search": "knowledgeSearch",
};

export const JOURNEY_J5_ROUTES: E2eRouteExports = {
  "knowledge collection create": "knowledgeCollectionCreate",
  "knowledge collection get": "knowledgeCollectionGet",
  "knowledge category add": "knowledgeCategoryAdd",
  "knowledge category list": "knowledgeCategoryList",
  "knowledge category delete": "knowledgeCategoryDelete",
  "knowledge file list": "knowledgeFileList",
  "knowledge file get": "knowledgeFileGet",
  "knowledge file delete": "knowledgeFileDelete",
  "knowledge doc upload": "knowledgeDocUpload",
};

export const KNOWLEDGE_DOC_IMPORT_ROUTES: E2eRouteExports = {
  "knowledge doc import": "knowledgeDocImport",
};

export const MANAGED_AGENT_MEMORY_ROUTES: E2eRouteExports = {
  "managed-agent memory-store create": "managedAgentMemoryStoreCreate",
  "managed-agent memory-store list": "managedAgentMemoryStoreList",
  "managed-agent memory-store get": "managedAgentMemoryStoreGet",
  "managed-agent memory-store memories create": "managedAgentMemoryCreate",
  "managed-agent memory-store memories list": "managedAgentMemoryList",
  "managed-agent memory-store memories get": "managedAgentMemoryGet",
  "managed-agent memory-store memories update": "managedAgentMemoryUpdate",
  "managed-agent memory-store memories delete": "managedAgentMemoryDelete",
  "managed-agent memory-store versions list": "managedAgentMemoryVersionList",
  "managed-agent memory-store versions get": "managedAgentMemoryVersionGet",
  "managed-agent memory-store versions redact": "managedAgentMemoryVersionRedact",
  "managed-agent session create": "managedAgentSessionCreate",
  "managed-agent session run": "managedAgentSessionRun",
};

export const MUSIC_ROUTES: E2eRouteExports = {
  "music generate": "musicGenerate",
  "music ref": "musicRef",
  "music edit": "musicEdit",
  "music task get": "musicTaskGet",
};
