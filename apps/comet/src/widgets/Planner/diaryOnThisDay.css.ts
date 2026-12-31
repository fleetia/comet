import { style } from "@vanilla-extract/css";
import { tokens } from "@comet/token";

export const panel = style({
  minWidth: 0,
  borderTop: `1px solid ${tokens["color/divider"]}`,
});
export const summary = style({
  cursor: "pointer",
  color: tokens["color/ink"],
  paddingBlock: tokens["spacing/space-12"],
});
export const list = style({ display: "grid", gap: tokens["spacing/space-6"] });
export const row = style({
  height: "auto",
  minWidth: 0,
  textAlign: "start",
  paddingBlock: tokens["spacing/space-8"],
});
export const year = style({
  display: "block",
  color: tokens["color/ink-2"],
  fontSize: tokens["typography/sans/caption/fontSize"],
});
export const text = style({ display: "block", overflowWrap: "anywhere", whiteSpace: "pre-wrap" });
