import { Avatar, AvatarFallback, AvatarImage } from "@/components/ui/avatar";
import { cn } from "@/lib/utils";

/** The SPIL REO app icon. Shows "SR" if the image cannot be loaded. */
export function BrandAvatar({ className }: { className?: string }) {
  return (
    <Avatar className={cn("size-8 shrink-0 rounded-lg after:hidden", className)}>
      <AvatarImage src="/logo.png" alt="" className="rounded-lg" />
      <AvatarFallback className="rounded-lg text-xs font-semibold">SR</AvatarFallback>
    </Avatar>
  );
}

/** Dark-mode chat bot icon: orange rounded badge (#E8853D), dark bot head/antenna (#1C1C1E), warm-white eyes (#F4EEE6). */
export function AssistantAvatarDark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-8", className)} aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="15" fill="#E8853D" />
      <line x1="16" y1="6" x2="16" y2="10.5" stroke="#1C1C1E" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="16" cy="6" r="1.9" fill="#1C1C1E" />
      <rect x="7" y="10.5" width="18" height="13.5" rx="4.5" fill="#1C1C1E" />
      <circle cx="12.4" cy="17.2" r="2.3" fill="#F4EEE6" />
      <circle cx="19.6" cy="17.2" r="2.3" fill="#F4EEE6" />
    </svg>
  );
}

/** Light-mode chat bot icon: orange rounded badge (#E8853D), dark bot head/antenna (#1C1C1E), warm-white eyes (#F4EEE6). */
export function AssistantAvatarLight({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 32 32" className={cn("size-8", className)} aria-hidden="true">
      <rect x="1" y="1" width="30" height="30" rx="15" fill="#E8853D" />
      <line x1="16" y1="6" x2="16" y2="10.5" stroke="#1C1C1E" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="16" cy="6" r="1.9" fill="#1C1C1E" />
      <rect x="7" y="10.5" width="18" height="13.5" rx="4.5" fill="#1C1C1E" />
      <circle cx="12.4" cy="17.2" r="2.3" fill="#F4EEE6" />
      <circle cx="19.6" cy="17.2" r="2.3" fill="#F4EEE6" />
    </svg>
  );
}

/** The chat bot avatar: automatically switches between light and dark mode icons. */
export function AssistantAvatar({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={cn("flex size-8 shrink-0 items-center justify-center", className)}>
      <AssistantAvatarLight className="block dark:hidden" />
      <AssistantAvatarDark className="hidden dark:block" />
    </div>
  );
}
