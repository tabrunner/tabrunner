import { Checkbox as BaseCheckbox } from "@base-ui-components/react";
import { CheckIcon } from "./Icon";

export function Checkbox({
  label,
  checked,
  disabled,
  onCheckedChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onCheckedChange: (checked: boolean) => void;
}) {
  return (
    <BaseCheckbox.Root
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onCheckedChange={onCheckedChange}
      className="group inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded focus-visible:ring-2 focus-visible:ring-brand-500 focus-visible:outline-none data-[disabled]:cursor-not-allowed data-[disabled]:opacity-50"
    >
      <span className="grid size-4 place-items-center rounded-full border border-neutral-500 text-brand-950 group-hover:border-brand-700 group-active:bg-brand-200 group-data-[checked]:border-brand-700 group-data-[checked]:bg-brand-500 dark:border-neutral-400 dark:group-hover:border-brand-300 dark:group-active:bg-brand-800 dark:group-data-[checked]:border-brand-400">
        <BaseCheckbox.Indicator>
          <CheckIcon />
        </BaseCheckbox.Indicator>
      </span>
    </BaseCheckbox.Root>
  );
}
