import { style } from "@vanilla-extract/css";
import { tokens } from "@comet/token";

export const panel = style({
  minWidth: 0,
  marginBottom: tokens["spacing/space-12"],
});
export const summary = style({
  cursor: "pointer",
  color: tokens["color/ink"],
  paddingBlock: tokens["spacing/space-12"],
});
export const list = style({ display: "grid", gap: tokens["spacing/space-6"] });
export const row = style({
  selectors: {
    [`${list} > &`]: {
      width: "100%",
      height: "auto",
      minWidth: 0,
      textAlign: "start",
      paddingBlock: tokens["spacing/space-8"],
    },
  },
});
export const year = style({
  display: "block",
  color: tokens["color/ink-2"],
  fontSize: tokens["typography/sans/caption/fontSize"],
});
export const text = style({
  display: "-webkit-box",
  WebkitBoxOrient: "vertical",
  WebkitLineClamp: 4,
  overflow: "hidden",
  overflowWrap: "anywhere",
  whiteSpace: "pre-wrap",
});
