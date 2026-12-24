export type Cell = string | number | null;
export type Row = Record<string, Cell>;

export type Column = {
  name: string;
  original: string;
  type: "integer" | "numeric" | "date" | "boolean" | "text";
  note?: string;
};

export const MAX_FILES = 5;

// One uploaded file.
export type Table = {
  name: string;
  fileName: string;
  rowCount: number;
  columns: Column[];
  sample: Row[];
  cleaning: string[];
};

// A likely join, e.g. orders.customer_id → customers.id. `to` is unique in its table;
// match is the % of distinct `from` values found there. cast: one side is integer, the other text.
export type Link = { from: string; to: string; match: number; cast?: boolean };

export type Dataset = {
  id: string;
  name: string; // the file names, for display
  tables: Table[];
  links: Link[];
};

export type ChartSpec = {
  type: "bar" | "line";
  title: string;
  x: string;
  y: string[];
  rows: Row[];
};

export type Step =
  | {
      tool: "run_sql";
      reason: string;
      sql: string;
      rows?: Row[];
      rowCount?: number;
      // More rows existed than the runner's cap; rowCount is the cap, not the total.
      truncated?: boolean;
      ms?: number;
      error?: string;
    }
  | { tool: "column_stats"; reason: string; column: string; stats: Row }
  | { tool: "find_values"; reason: string; column: string; search: string; values: Row[] }
  | { tool: "show_chart"; reason: string; chart: ChartSpec };

export type Message =
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string;
      steps: Step[];
      chart?: ChartSpec;
      suggestions?: string[];
      unverified?: string[]; // numbers in the answer not found in any tool result
      error?: string;
      stopped?: boolean;
      pending?: boolean;
    };

