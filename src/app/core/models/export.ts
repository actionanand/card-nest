export type ExportPeriod = 'MONTH' | 'THREE' | 'SIX' | 'YEAR' | 'ALL';

export type ExportFormat = 'PDF' | 'CSV';

export interface ExportSummaryItem {
  readonly label: string;
  readonly value: string;
}

export interface ExportRow {
  readonly state?: 'normal' | 'credit' | 'warning';
  readonly cells: readonly string[];
}

export interface ExportSection {
  readonly title: string;
  readonly stats?: readonly ExportSummaryItem[];
  readonly headers: readonly string[];
  readonly rows: readonly ExportRow[];
}

export interface ExportChart {
  readonly title: string;
  readonly kind: 'line' | 'column' | 'bar' | 'pie' | 'comparison';
  readonly labels: readonly string[];
  readonly datasets: readonly {
    readonly label: string;
    readonly values: readonly number[];
    readonly colour: string;
    readonly dashed?: boolean;
  }[];
  readonly segmentColours?: readonly string[];
  readonly currency: string;
  readonly image?: string;
}

export interface ExportDocument {
  readonly title: string;
  readonly subtitle: string;
  readonly generatedOn: string;
  readonly summary: readonly ExportSummaryItem[];
  readonly sections: readonly ExportSection[];
  readonly charts?: readonly ExportChart[];
}
