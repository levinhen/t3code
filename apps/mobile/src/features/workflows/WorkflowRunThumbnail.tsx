import type { WorkflowRunNode, WorkflowRunTone } from "@t3tools/client-runtime/workflows";
import { workflowRunThumbnail } from "@t3tools/client-runtime/workflowRunThumbnail";
import { View } from "react-native";
import Svg, { Circle, Line } from "react-native-svg";

import { usePalette, type Palette } from "./WorkflowTimeline";

const BOX = { width: 88, height: 56 };

function markColor(tone: WorkflowRunTone, palette: Palette) {
  switch (tone) {
    case "working":
      return palette.working;
    case "input":
      return palette.input;
    case "failed":
      return palette.failed;
    default:
      return palette.muted;
  }
}

/** The run's flow in miniature, as its row's thumbnail. The row's words say the same in text. */
export function WorkflowRunThumbnail(props: { readonly node: WorkflowRunNode }) {
  const palette = usePalette();
  const { marks, rail, stacks, cutAt, goesOnFrom } = workflowRunThumbnail(props.node, BOX);
  const y = BOX.height / 2;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className="h-14 w-22 overflow-hidden rounded-md border border-border bg-screen"
    >
      <Svg width="100%" height="100%" viewBox={`0 0 ${BOX.width} ${BOX.height}`}>
        {cutAt === null ? null : (
          <Line
            x1={0}
            x2={cutAt}
            y1={y}
            y2={y}
            stroke={palette.rail}
            strokeWidth={1.75}
            strokeDasharray="2 2"
          />
        )}
        {rail === null ? null : (
          <Line
            x1={rail.from}
            x2={rail.to}
            y1={rail.y}
            y2={rail.y}
            stroke={palette.rail}
            strokeWidth={1.75}
          />
        )}
        {goesOnFrom === null ? null : (
          <Line
            x1={goesOnFrom}
            x2={BOX.width}
            y1={y}
            y2={y}
            stroke={palette.rail}
            strokeWidth={1.75}
            strokeDasharray="2 2"
          />
        )}
        {stacks.map((stack) => (
          <Line
            key={stack.x}
            x1={stack.x}
            x2={stack.x}
            y1={stack.top}
            y2={stack.bottom}
            stroke={palette.rail}
            strokeWidth={1.75}
          />
        ))}
        {marks.map((mark) => (
          <Circle
            key={`${mark.x}:${mark.y}`}
            cx={mark.x}
            cy={mark.y}
            r={mark.quick ? 2.25 : 3.75}
            fill={mark.tone === "quiet" ? palette.screen : markColor(mark.tone, palette)}
            fillOpacity={mark.tone === "done" ? 0.45 : 1}
            stroke={mark.tone === "quiet" ? palette.muted : "none"}
            strokeWidth={1.5}
          />
        ))}
      </Svg>
    </View>
  );
}
