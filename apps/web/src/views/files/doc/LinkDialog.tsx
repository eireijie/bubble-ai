import { useState, type FormEvent } from "react";
import { Button, Input, Modal } from "../../../components/ui.tsx";

export function LinkDialog({ initial, onClose, onApply }: { initial: string; onClose: () => void; onApply: (href: string) => void }) {
  const [url, setUrl] = useState(initial);
  const done = (href: string) => {
    onClose();
    // after the dialog has handed focus back to the doc
    setTimeout(() => onApply(href), 0);
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (url.trim() || initial) done(url);
  };
  return (
    <Modal title="Link" onClose={onClose}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="Web address" aria-label="Web address" autoFocus inputMode="url" enterKeyHint="done" autoCapitalize="none" autoCorrect="off" />
        <div className="flex justify-end gap-2">
          {initial && (
            <Button type="button" variant="ghost" onClick={() => done("")} className="mr-auto max-md:h-11">
              Remove link
            </Button>
          )}
          <Button type="button" variant="ghost" onClick={onClose} className="max-md:h-11">
            Cancel
          </Button>
          <Button variant="primary" type="submit" disabled={!url.trim()} className="max-md:h-11">
            Done
          </Button>
        </div>
      </form>
    </Modal>
  );
}
