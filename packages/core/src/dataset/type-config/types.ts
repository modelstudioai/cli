/**
 * Dataset type configuration contract (`datasetTypeConfig`).
 *
 * The backend returns a flat `types` array; each record describes one dataset
 * type: identity (numCode / name), upload rules (fileLayout, dataSourceConfig)
 * and a detection rule used by the CLI to recognize a file's type from its
 * first record. The CLI consumes a subset — it never interprets `kind`,
 * `separateValidationFormat` or training/validation formats, and never
 * produces `isValid` (the server does).
 */

/** Recognition condition for one type: a priority plus a standard JSON Schema. */
export interface DatasetTypeDetectionRule {
  /** Higher numbers are checked first; omitted = 0. */
  priority?: number;
  /** Standard JSON Schema matched against the first record of the main file. */
  jsonSchema: Record<string, unknown>;
}

/** One logical file of a type (single file: the input; multi file: a ZIP entry). */
export interface DatasetTypeFileRule {
  /** Entry path inside a multi-file dataset, e.g. "data.jsonl". */
  path?: string;
  /** Whether the file must be present (default: true). */
  required?: boolean;
  /** Public JSON Schema applied to every record of this file. */
  jsonSchema?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface DatasetTypeFileLayout {
  /** JSONL input → singleFile; ZIP input → multiFile. */
  type: "singleFile" | "multiFile";
  files?: DatasetTypeFileRule[];
}

/** Per import-source rules keyed by source id ("0" OSS, "1" ..., "2" local upload). */
export interface DatasetTypeDataSourceRule {
  enabled?: boolean;
  /** Effective single-file cap for this upload, with unit, e.g. "2GB". */
  max_size?: string;
  max_file_number?: number;
  extension?: string[];
  [key: string]: unknown;
}

export interface DatasetTypeConfigEntry {
  numCode: number;
  name: string;
  kind?: string;
  forbidUpload?: boolean;
  displayScene?: string;
  description?: string;
  trainingType?: string;
  separateValidationFormat?: boolean;
  detectionRule?: DatasetTypeDetectionRule;
  fileLayout?: DatasetTypeFileLayout;
  dataSourceConfig?: Record<string, DatasetTypeDataSourceRule>;
  examples?: unknown[];
  [key: string]: unknown;
}

export interface DatasetTypeConfig {
  types: DatasetTypeConfigEntry[];
}

/** Local snapshot of the configuration with the time it was fetched. */
export interface DatasetTypeConfigSnapshot {
  fetchedAt: string;
  config: DatasetTypeConfig;
}

export interface DatasetTypeConfigResolution {
  config: DatasetTypeConfig;
  snapshot: DatasetTypeConfigSnapshot;
  /** "cache": served from the local snapshot; "network": fetched now. */
  source: "cache" | "network";
  /** The snapshot was kept because a refresh failed. */
  stale?: boolean;
  staleReason?: string;
}
