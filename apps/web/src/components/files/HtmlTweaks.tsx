import { useAtomValue } from "@effect/atom-react";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  type AtomCommandResult,
  executeAtomQuery,
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { type HtmlTweak, readHtmlTweaks } from "@t3tools/shared/htmlTweaks";
import * as Schema from "effect/Schema";
import { getMessages, msg, T, useGT } from "gt-react";
import { ChevronDownIcon, SlidersHorizontalIcon } from "lucide-react";
import { type CSSProperties, type ReactNode, useState } from "react";

import { ThemeColorPicker } from "~/components/settings/ThemeColorPicker";
import { Button } from "~/components/ui/button";
import { Collapsible, CollapsiblePanel, CollapsibleTrigger } from "~/components/ui/collapsible";
import { toastManager } from "~/components/ui/toast";
import { Toggle, ToggleGroup } from "~/components/ui/toggle-group";
import { useLocalStorage } from "~/hooks/useLocalStorage";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { projectEnvironment } from "~/state/projects";
import { themeColorToHex } from "~/themePalette";

import type { FileSaveTarget } from "./fileSaveSessions";
import { createHtmlTweakEdits, htmlTweakResets } from "./htmlTweakEdits";
import { HtmlTweakValuesContext } from "./htmlTweakValuesContext";
import {
  confirmProjectFileQueryData,
  getProjectFileQueryAtom,
  getUnsavedProjectFileQueryData,
  setProjectFileQueryData,
} from "./projectFilesQueryState";

function reportSaveFailure(
  { relativePath }: FileSaveTarget,
  result: AtomCommandResult<unknown, unknown>,
) {
  if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
  void getMessages().then((m) =>
    toastManager.add({
      id: `html-tweaks-save:${relativePath}`,
      type: "error",
      title: m(msg("Could not save file")),
      description:
        thrownErrorMessage(squashAtomCommandFailure(result), m) ?? m(msg("Please try again.")),
    }),
  );
}

const tweakEdits = createHtmlTweakEdits({
  registry: appAtomRegistry,
  debounceMs: 300,
  read: async (target) => {
    const { environmentId, cwd, relativePath } = target;
    const unsaved = getUnsavedProjectFileQueryData(environmentId, cwd, relativePath);
    if (unsaved !== null) return unsaved.contents;
    const result = await executeAtomQuery(
      appAtomRegistry,
      getProjectFileQueryAtom(environmentId, cwd, relativePath),
      { label: "html-tweaks:read", refresh: true },
    );
    if (result._tag === "Success") return result.value.contents;
    reportSaveFailure(target, result);
    return null;
  },
  write: async (target, contents) => {
    const { environmentId, cwd, relativePath } = target;
    const result = await runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
      environmentId,
      input: { cwd, relativePath, contents },
    });
    if (result._tag === "Success") {
      setProjectFileQueryData(environmentId, cwd, relativePath, contents);
      confirmProjectFileQueryData(environmentId, cwd, relativePath, contents);
      return true;
    }
    reportSaveFailure(target, result);
    return false;
  },
});

/**
 * Controls for the values an HTML file marks as tweaks, below its preview. The preview shows a
 * change at once, and the file gets it when the user pauses.
 */
export function HtmlTweaks(props: {
  readonly target: FileSaveTarget;
  /** The file's text, or null while it cannot be edited. */
  readonly contents: string | null;
  readonly children: ReactNode;
}) {
  const { target, contents } = props;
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
  return (
    <HtmlTweakValuesContext value={values}>
      {props.children}
      {values === null ? null : (
        <HtmlTweakPanel
          tweaks={tweaks.map((tweak) => ({ ...tweak, value: values[tweak.name] ?? tweak.value }))}
          onChange={(name, value) => tweakEdits.change(target, { [name]: value })}
          onReset={
            Object.keys(resets).length === 0 ? null : () => tweakEdits.change(target, resets)
          }
        />
      )}
    </HtmlTweakValuesContext>
  );
}

function HtmlTweakPanel(props: {
  readonly tweaks: ReadonlyArray<HtmlTweak>;
  readonly onChange: (name: string, value: string) => void;
  readonly onReset: (() => void) | null;
}) {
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
        <Button
          type="button"
          size="compact"
          variant="ghost-muted"
          disabled={props.onReset === null}
          onClick={() => props.onReset?.()}
        >
          <T>Reset</T>
        </Button>
      </div>
      <CollapsiblePanel animate={false} className="min-h-0 overflow-y-auto">
        <div className="grid grid-cols-[repeat(auto-fill,minmax(12rem,1fr))] gap-x-6 gap-y-2 px-3 pb-3">
          {props.tweaks.map((tweak) => (
            <HtmlTweakControl
              key={tweak.name}
              tweak={tweak}
              onChange={(value) => props.onChange(tweak.name, value)}
            />
          ))}
        </div>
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
