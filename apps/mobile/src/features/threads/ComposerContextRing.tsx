import { contextWindowTone } from "@t3tools/client-runtime/state/context-usage";
import { StyleSheet, View } from "react-native";
import { Circle, Svg } from "react-native-svg";
import { withUniwind } from "uniwind";

import { useAndroidControlSizing } from "../../components/ui/useAndroidControlSizing";

const ThemedSvg = withUniwind(Svg);
const STROKE_WIDTH = 1.5;

/**
 * A ring filled clockwise by the context used, drawn over the row's trailing send or stop button.
 * It sits on the button's slot without wrapping it, so touches and the button's views are untouched.
 */
export function ComposerContextRing(props: {
  readonly usedPercent: number | null;
  readonly size: "regular" | "large";
}) {
  const { usedPercent } = props;
  const { scale } = useAndroidControlSizing();
  if (usedPercent === null) return null;
  // ComposerActionButton's slot and circle, plus a hairline gap around the circle.
  const slotWidth = props.size === "large" ? 62 : 44;
  const diameter = Math.round((props.size === "large" ? 44 : 30) * scale) + 6;
  const center = diameter / 2;
  const radius = (diameter - STROKE_WIDTH) / 2;
  const circumference = 2 * Math.PI * radius;
  const tone = contextWindowTone(usedPercent);
  return (
    <View
      pointerEvents="none"
      className="absolute top-0 right-0 bottom-0 items-center justify-center"
      style={{ width: slotWidth }}
    >
      <ThemedSvg
        width={diameter}
        height={diameter}
        colorClassName="accent-foreground-muted"
        accessible={false}
      >
        <Circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.25}
          strokeWidth={STROKE_WIDTH}
        />
      </ThemedSvg>
      {usedPercent > 0 ? (
        <View style={StyleSheet.absoluteFill} className="items-center justify-center">
          <ThemedSvg
            width={diameter}
            height={diameter}
            colorClassName={
              tone === "error"
                ? "accent-danger-foreground"
                : tone === "warning"
                  ? "accent-warning-foreground"
                  : "accent-foreground-muted"
            }
            accessible={false}
          >
            <Circle
              cx={center}
              cy={center}
              r={radius}
              fill="none"
              stroke="currentColor"
              strokeWidth={STROKE_WIDTH}
              strokeLinecap="round"
              strokeDasharray={`${(circumference * usedPercent) / 100} ${circumference}`}
              transform={`rotate(-90 ${center} ${center})`}
            />
          </ThemedSvg>
        </View>
      ) : null}
    </View>
  );
}
