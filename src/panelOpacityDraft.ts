// A small input buffer: preview never writes NavData; flush uses the existing updater.
export function createPanelOpacityDraft(initial: number | undefined, options: {
  preview: (value: number | undefined) => void;
  commit: (value: number | undefined) => void;
  schedule?: (callback: () => void) => ReturnType<typeof setTimeout>;
  cancel?: (timer: ReturnType<typeof setTimeout>) => void;
}) {
  let saved = initial, value = initial, pending = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => { if (timer !== undefined) (options.cancel ?? clearTimeout)(timer); timer = undefined; };
  const flush = () => {
    cancel();
    if (!pending) return;
    pending = false;
    if (saved === value) return;
    saved = value;
    options.commit(value);
  };
  return {
    change(next: number | undefined) {
      if (next === value) return;
      value = next; options.preview(next); cancel();
      pending = value !== saved;
      if (pending) timer = options.schedule ? options.schedule(flush) : setTimeout(flush, 200);
    },
    receive(next: number | undefined) { saved = next; if (!pending) { value = next; options.preview(next); } },
    flush,
  };
}
