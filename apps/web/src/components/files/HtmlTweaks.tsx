import { useAtomValue } from "@effect/atom-react";
import { type HtmlTweak, readHtmlTweaks } from "@t3tools/shared/htmlTweaks";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { ChevronDownIcon, SlidersHorizontalIcon, XIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";

import { ThemeColorPicker } from "~/components/settings/ThemeColorPicker";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { themeColorToHex } from "~/themePalette";

import { tweakEdits } from "./designFile";
import type { FileSaveTarget } from "./fileSaveSessions";
import { htmlTweakResets } from "./htmlTweakEdits";
import { HtmlTweakValuesContext } from "./htmlTweakValuesContext";

interface HtmlTweakSide {
  readonly open: boolean;
  readonly disabled: boolean;
  readonly onClose: () => void;
}

/**
 * Controls for the values an HTML file marks as tweaks, below its preview or, with `side`, beside
 * it in a wide `@container` row. The preview shows a change at once, and the file gets it when the
 * user pauses.
 */
export function HtmlTweaks(props: {
  readonly target: FileSaveTarget;
  /** The file's text, or null while it cannot be edited. */
  readonly contents: string | null;
  readonly side?: HtmlTweakSide;
  readonly children: ReactNode;
}) {
  const { target, contents, side } = props;
  const edits = useAtomValue(tweakEdits.editsAtom(target));
  const tweaks = (contents === null ? [] : readHtmlTweaks(contents)).filter(
    ({ control, value }) => control.type !== "color" || themeColorToHex(value) !== null,
  );
  const fileValues = Object.fromEntries(tweaks.map(({ name, value }) => [name, value]));
  const values =
    tweaks.length === 0
      ? null
      : Object.fromEntries(
          tweaks.map(({ name, value }) => [name, edits.unsaved[name] ?? value] as const),
        );
  const resets = htmlTweakResets(edits, fileValues);
  const panel: HtmlTweakPanelProps | null = values && {
    tweaks: tweaks.map((tweak) => ({ ...tweak, value: values[tweak.name] ?? tweak.value })),
    onChange: (name, value) => tweakEdits.change(target, { [name]: value }),
    onReset: Object.keys(resets).length === 0 ? null : () => tweakEdits.change(target, resets),
  };
  return (
    <HtmlTweakValuesContext value={values}>
      {props.children}
      {panel === null ? null : side ? (
        side.open && <HtmlTweakSidePanel {...panel} side={side} />
      ) : (
        <HtmlTweakPanel {...panel} />
      )}
    </HtmlTweakValuesContext>
  );
}

interface HtmlTweakPanelProps {
  readonly tweaks: ReadonlyArray<HtmlTweak>;
  readonly onChange: (name: string, value: string) => void;
  readonly onReset: (() => void) | null;
}

function HtmlTweakResetButton({ onReset }: Pick<HtmlTweakPanelProps, "onReset">) {
  return (
    <Button
      type="button"
      size="compact"
      variant="ghost-muted"
      disabled={onReset === null}
      onClick={() => onReset?.()}
    >
      <T>Reset</T>
    </Button>
  );
}

function HtmlTweakControls({ tweaks, onChange }: Omit<HtmlTweakPanelProps, "onReset">) {
  return (
    <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-x-6 gap-y-2 px-3 pb-3">
      {tweaks.map((tweak) => (
        <HtmlTweakControl
          key={tweak.name}
          tweak={tweak}
          onChange={(value) => onChange(tweak.name, value)}
        />
      ))}
    </div>
  );
}

function HtmlTweakSidePanel(props: HtmlTweakPanelProps & { readonly side: HtmlTweakSide }) {
  const { side } = props;
  const gt = useGT();
  return (
    <section
      aria-label={gt`Adjust design`}
      className="flex max-h-2/5 shrink-0 flex-col border-t border-border/60 @3xl:max-h-none @3xl:w-64 @3xl:border-t-0 @3xl:border-l"
    >
      <div className="flex h-11 shrink-0 items-center gap-1 pr-2 pl-3 text-xs font-medium">
        <span className="min-w-0 flex-1 truncate">
          <T>Adjust design</T>
        </span>
        <HtmlTweakResetButton onReset={side.disabled ? null : props.onReset} />
        <Button size="icon-xs" variant="ghost-muted" aria-label={gt`Close`} onClick={side.onClose}>
          <XIcon />
        </Button>
      </div>
      <div inert={side.disabled} className="min-h-0 overflow-y-auto inert:opacity-64">
        <p className="px-3 pb-2 text-xs text-muted-foreground">
          <T>Changes show at once and cost no agent turn</T>
        </p>
        <HtmlTweakControls tweaks={props.tweaks} onChange={props.onChange} />
      </div>
    </section>
  );
}

function HtmlTweakPanel(props: HtmlTweakPanelProps) {
  const gt = useGT();
  const [open, setOpen] = useLocalStorage("t3code.htmlTweaksOpen", true, Schema.Boolean);
  return (
    <Collapsible
      open={open}
      onOpenChange={setOpen}
      render={<section aria-label={gt`Adjust design`} />}
      className="flex max-h-1/2 shrink-0 flex-col border-t border-border/60 bg-background"
    >
      <div className="flex h-9 shrink-0 items-center gap-2 pr-2 pl-3">
        <CollapsibleTrigger className="group flex min-w-0 flex-1 items-center gap-2 rounded-md text-left text-xs font-medium text-foreground outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring">
          <SlidersHorizontalIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate">
            <T>Adjust design</T>
          </span>
          <ChevronDownIcon
            className="size-3.5 shrink-0 -rotate-90 text-muted-foreground group-data-panel-open:rotate-0"
            aria-hidden
          />
        </CollapsibleTrigger>
        <HtmlTweakResetButton onReset={props.onReset} />
      </div>
      <CollapsiblePanel animate={false} className="min-h-0 overflow-y-auto">
        <HtmlTweakControls tweaks={props.tweaks} onChange={props.onChange} />
      </CollapsiblePanel>
    </Collapsible>
  );
}

function HtmlTweakControl(props: {
  readonly tweak: HtmlTweak;
  readonly onChange: (value: string) => void;
}) {
  const { label, value, control } = props.tweak;
  const [valueBeforePicking, setValueBeforePicking] = useState(value);
  const name = <span className="min-w-0 flex-1 truncate text-muted-foreground">{label}</span>;
  if (control.type === "color") {
    const color = themeColorToHex(value) ?? value;
    return (
      <div className="flex min-h-10 items-center gap-2 text-xs">
        {name}
        <span className="font-mono text-foreground">{color}</span>
        <ThemeColorPicker
          label={label}
          value={color}
          onChange={props.onChange}
          onEditStart={() => setValueBeforePicking(value)}
          onEditCancel={() => props.onChange(valueBeforePicking)}
        />
      </div>
    );
  }
  if (control.type === "options") {
    return (
      <div className="flex min-h-10 flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        {name}
        <ToggleGroup
          aria-label={label}
          className="max-w-full flex-wrap"
          value={[value]}
          onValueChange={([next]) => {
            if (next !== undefined) props.onChange(next);
          }}
        >
          {control.options.map((option) => (
            <Toggle key={option} value={option}>
              {option}
            </Toggle>
          ))}
        </ToggleGroup>
      </div>
    );
  }
  const current = Number.parseFloat(value);
  const min = Math.min(control.min, current);
  const max = Math.max(control.max, current);
  const ratio = (current - min) / (max - min);
  const sliderStyle: CSSProperties & Record<`--${string}`, string> = {
    "--settings-slider-progress": `${ratio * 100}%`,
    "--settings-slider-fill-offset": `${0.5 - ratio}rem`,
  };
  return (
    <label className="flex min-h-10 flex-col justify-center text-xs">
      <span className="flex items-baseline gap-2">
        {name}
        <span className="text-foreground tabular-nums">{value}</span>
      </span>
      <input
        type="range"
        min={min}
        max={max}
        step={control.step}
        value={current}
        aria-label={label}
        aria-valuetext={value}
        className="settings-slider w-full"
        style={sliderStyle}
        onChange={(event) => props.onChange(`${event.currentTarget.value}${control.unit}`)}
      />
    </label>
  );
}
