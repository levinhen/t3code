import { create } from "zustand";

export type SnoozeChoice = { readonly snoozedUntil: string };
/** Words for a dialog that picks a time for something other than a snooze. */
export type CustomSnoozeCopy = {
  readonly title: string;
  readonly description: string;
  readonly durationLabel: string;
  readonly confirm: string;
};
type Request = {
  readonly resolve: (choice: SnoozeChoice | null) => void;
  readonly copy?: CustomSnoozeCopy;
};

export const useCustomSnoozeRequest = create<{ request: Request | null }>(() => ({
  request: null,
}));

export function requestCustomSnooze(copy?: CustomSnoozeCopy): Promise<SnoozeChoice | null> {
  useCustomSnoozeRequest.getState().request?.resolve(null);
  return new Promise((resolve) =>
    useCustomSnoozeRequest.setState({ request: copy ? { resolve, copy } : { resolve } }),
  );
}

export function finishCustomSnooze(choice: SnoozeChoice | null) {
  const request = useCustomSnoozeRequest.getState().request;
  useCustomSnoozeRequest.setState({ request: null });
  request?.resolve(choice);
}
