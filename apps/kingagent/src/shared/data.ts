/** Shared Phase 4 data/productivity types. */
export type CellValue = string | number | boolean | null;
export type ColumnType = "number" | "boolean" | "date" | "string" | "null";
export interface DataColumn { name: string; type: ColumnType }
export interface Dataset {
  name: string; columns: DataColumn[]; rows: Record<string, CellValue>[];
  source: string; history: string[]; warnings: string[];
}
export interface ColumnProfile {
  name: string; type: ColumnType; count: number; missing: number; distinct: number;
  min?: number; max?: number; mean?: number; median?: number; topValues: { value: string; count: number }[];
}
export interface DatasetProfile {
  name: string; rowCount: number; columnCount: number; duplicateRows: number;
  columns: ColumnProfile[]; warnings: string[];
}
export type ChartType = "bar" | "line" | "pie" | "scatter" | "histogram";
export interface ChartSpec {
  type: ChartType; title: string; dataset: string; xColumn: string; yColumn?: string;
  aggregation: string; filters: string[]; units?: string; limitations: string[];
  points: { x: string | number; y: number }[];
}
export interface ActionPreview {
  id: string; provider: string; actionType: string; targetAccount: string;
  intendedChanges: string[]; dataToTransmit: string[]; requiredPermissions: string[];
  consequences: string[]; approvalState: "pending" | "approved" | "rejected" | "executed" | "failed";
  payload: Record<string, unknown>;
}
