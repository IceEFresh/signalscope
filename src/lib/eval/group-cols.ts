/** 23o: the group context CSV columns (constants only, so funnel-report doesn't import the tagger). See group-context.ts. */
import { TF_KEYS, TFS } from "./htf-features";

export const GRP_PREFIX = "grp";
export const EW_COLS = ["sec_ew_twin", "sec_ew_state", "ind_ew_twin", "ind_ew_state", "mkt_spy_ew_state", "mkt_qqq_ew_state"] as const;
export const SMALL_COLS = ["small_state", "small_ratio_dist"] as const;

/** Every 23o column, in CSV order. */
export const GROUP_COLS: readonly string[] = [
  "grp_industry",
  "grp_members",
  ...TFS.flatMap((tf) => [...TF_KEYS.map((k) => `${GRP_PREFIX}_${tf}_${k}`), `${GRP_PREFIX}_${tf}_rs_spy_nh`]),
  ...EW_COLS,
  ...SMALL_COLS,
];
