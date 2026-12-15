import { useRef, type ReactNode } from "react";
import { Menu } from "@base-ui-components/react";
import { buttonClasses } from "./Button";
import { Icon } from "./Icon";
import { overlayCard, overlayMotion } from "./chrome";

export function ActionMenu({
  label,
  disabled,
  items,
  focusOnSelect,
}: {
  label: string;
  disabled?: boolean;
  items: { label: string; icon: ReactNode; onClick: () => void }[];
  focusOnSelect?: () => HTMLElement | null;
}) {
  // Escape gives focus back to the trigger. Only a choice can move it elsewhere.
  const selected = useRef(false);
  return (
    <Menu.Root
      disabled={disabled}
      onOpenChange={(_, details) => {
        selected.current = details.reason === "item-press";
      }}
    >
      <Menu.Trigger
        className={`${buttonClasses("ghost", "icon")} shrink-0 data-[popup-open]:bg-neutral-100 dark:data-[popup-open]:bg-neutral-800`}
        title={label}
        aria-label={label}
      >
        <Icon size={16}>
          <path d="M4 12h.01M12 12h.01M20 12h.01" strokeWidth="3.5" />
        </Icon>
      </Menu.Trigger>
      <Menu.Portal>
        <Menu.Positioner align="end" sideOffset={4} className="z-50">
          <Menu.Popup
            finalFocus={() => (selected.current ? (focusOnSelect?.() ?? true) : true)}
            className={`${overlayCard} ${overlayMotion} min-w-32 origin-[var(--transform-origin)] p-1 text-xs text-neutral-800 dark:text-neutral-100`}
          >
            {items.map((item) => (
              <Menu.Item
                key={item.label}
                disabled={disabled}
                onClick={item.onClick}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2 py-2 outline-none select-none active:bg-neutral-200 data-[highlighted]:bg-neutral-100 dark:active:bg-neutral-700 dark:data-[highlighted]:bg-neutral-800"
              >
                {item.icon}
                {item.label}
              </Menu.Item>
            ))}
          </Menu.Popup>
        </Menu.Positioner>
      </Menu.Portal>
    </Menu.Root>
  );
}
