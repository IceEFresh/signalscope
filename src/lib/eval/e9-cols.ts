/** 23n E9: the per-trade column names (a leaf module so the CSV writer needs no explore code). */
/** Per-trade E9 columns at D (log only). Booleans are null when the history is too short to judge. */
export interface E9Cols {
  m_open_dist_pct: number | null;
  w_open_dist_pct: number | null;
  m_open_dist_atr: number | null;
  w_open_dist_atr: number | null;
  perf_1w_pct: number | null;
  perf_1m_pct: number | null;
  e9_1: boolean | null;
  e9_2: boolean | null;
  e9_3: boolean | null;
  e9_4: boolean | null;
  e9_5: boolean | null;
  e9_6: boolean | null;
  e9_7: boolean | null;
}
export const E9_COLS: ReadonlyArray<keyof E9Cols> = ["m_open_dist_pct", "w_open_dist_pct", "m_open_dist_atr", "w_open_dist_atr", "perf_1w_pct", "perf_1m_pct", "e9_1", "e9_2", "e9_3", "e9_4", "e9_5", "e9_6", "e9_7"];

