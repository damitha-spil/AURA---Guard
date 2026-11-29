// The one dialog for actions that leave REO or change something outside it. It shows what and where, plain text.
import * as React from "react";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { setConfirmAsker, type ConfirmAsk } from "@/lib/confirmed-post";

export function ConfirmSendDialog() {
  const [open, setOpen] = React.useState<{ ask: ConfirmAsk; done: (yes: boolean) => void } | null>(null);
  React.useEffect(() => {
    setConfirmAsker((ask) => new Promise<boolean>((done) => setOpen((prev) => { prev?.done(false); return { ask, done }; })));
    return () => setConfirmAsker(null);
  }, []);
  const answer = (yes: boolean) => {
    open?.done(yes);
    setOpen(null);
  };
  return (
    <AlertDialog open={open !== null} onOpenChange={(o) => !o && answer(false)}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{open?.ask.what}</AlertDialogTitle>
          <AlertDialogDescription className="break-all">To: {open?.ask.where}</AlertDialogDescription>
        </AlertDialogHeader>
        <div>
          <p className="mb-1 text-xs font-medium">What will be sent (private values are masked)</p>
          <pre className="bg-muted max-h-56 overflow-auto rounded-md p-2 text-[11px] break-all whitespace-pre-wrap">{open?.ask.sends}</pre>
        </div>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction onClick={() => answer(true)}>Confirm and run</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
