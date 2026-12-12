export interface AppEnvironment {
  readonly smsPageSize: number;
  readonly rescanOnParserUpgrade: boolean;
  readonly maxWallets: number;
  readonly parkingHistoryLimit: number;
  /** Only eligible first-run initialization may consume this flag. Never a reset. */
  readonly seedDemoData: boolean;
}
